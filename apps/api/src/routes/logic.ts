import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { logicUploads, projectFiles, tracks, type Database } from '@music-hub/db';
import { MAX_FILE_SIZE } from '@music-hub/shared';
import { beginMultipart, finishArchive, finishMultipart, getObjectSize, partUrl } from '../storage/s3.js';
import { membershipOf } from '../lib/access.js';
import { discardLogic, logicKey } from '../lib/logic.js';
import { fits, lockStorage, storageFull, storageOf, takeUploadVolume, uploadVolumeExceeded } from '../lib/storage.js';
import { rateLimit, tooManyRequests } from '../lib/rate-limit.js';
import type { AppEnv } from '../types.js';

const partRequests = rateLimit('logic-parts', 512, 60 * 60_000);
const syncPartSize = 32 * 1024 ** 2;
const partSize = 64 * 1024 ** 2;
const maxSize = 8 * 1024 ** 3;
const start = z.strictObject({
  trackId: z.uuid(),
  fileName: z.string().max(255).regex(/^[^/\\\x00-\x1f\x7f]+\.logicx\.zip$/i),
  fileSize: z.int().gt(MAX_FILE_SIZE).max(maxSize),
});
const session = z.strictObject({ uploadId: z.uuid() });
const partNumber = z.int().min(1).max(maxSize / partSize);
const complete = session.extend({
  parts: z.array(z.strictObject({ partNumber, etag: z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/) })).max(maxSize / partSize),
});

type Owner = { userId: string; projectId: string };
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

async function allowed(tx: Tx, { projectId, userId, trackId }: Owner & { trackId: string }) {
  const [track] = await tx.select({ id: tracks.id }).from(tracks)
    .where(and(eq(tracks.id, trackId), eq(tracks.projectId, projectId), isNull(tracks.deletedAt), isNull(tracks.mergedIntoId)))
    .for('share');
  return track && (await membershipOf(tx, projectId, userId, true))?.canUpload;
}

async function active(tx: Tx, userId: string, id: string, projectId?: string) {
  const [upload] = await tx.select().from(logicUploads).where(and(
    eq(logicUploads.id, id), eq(logicUploads.userId, userId), gt(logicUploads.expiresAt, sql`now()`),
    eq(logicUploads.partSize, projectId ? partSize : syncPartSize),
    projectId ? eq(logicUploads.projectId, projectId) : undefined,
  )).for('update');
  return upload;
}

async function begin(c: Context<AppEnv>, input: z.infer<typeof start> & { projectId: string }, bytes: number) {
  const db = c.get('db');
  const userId = c.get('userId');
  const result = await db.transaction(async (tx) => {
    await lockStorage(tx, userId);
    if (!(await allowed(tx, { ...input, userId }))) return c.json({ error: 'Forbidden' }, 403);
    const pending = await tx.select({ size: logicUploads.fileSize }).from(logicUploads)
      .where(and(eq(logicUploads.userId, userId), isNull(logicUploads.completedDigest), gt(logicUploads.expiresAt, sql`now()`)));
    if (pending.length >= 2) return tooManyRequests(c);
    const storage = await storageOf(tx, userId);
    if (!fits(storage, input.fileSize + pending.reduce((n, p) => n + p.size, 0))) return storageFull(c, storage);
    if (!(await takeUploadVolume(tx, userId, input.fileSize))) return uploadVolumeExceeded(c);
    const [row] = await tx.insert(logicUploads).values({ ...input, userId, partSize: bytes, expiresAt: sql`now() + interval '24 hours'` }).returning();
    return row;
  });
  if (result instanceof Response) return result;
  // Persist the key before contacting S3 so the worker can recover even a lost create response.
  const multipartId = await beginMultipart(logicKey(result.id)).catch(async (error) => {
    await db.update(logicUploads).set({ expiresAt: sql`now()` }).where(eq(logicUploads.id, result.id));
    throw error;
  });
  await db.update(logicUploads).set({ multipartId }).where(eq(logicUploads.id, result.id));
  return result;
}

function signPart(c: Context<AppEnv>, id: string, number: number, projectId?: string) {
  return c.get('db').transaction(async (tx) => {
    const row = await active(tx, c.get('userId'), id, projectId);
    if (!row?.multipartId || row.completedDigest) return c.json({ error: 'Not found' }, 404);
    if (!(await allowed(tx, row))) return c.json({ error: 'Forbidden' }, 403);
    const size = Math.min(row.partSize, row.fileSize - (number - 1) * row.partSize);
    if (size <= 0) return c.json({ error: 'invalid_part' }, 400);
    if (!(await partRequests.hit(tx, row.userId))) return tooManyRequests(c);
    return c.json({ uploadUrl: await partUrl(logicKey(row.id), row.multipartId, number, size, projectId ? 600 : 900) });
  });
}

export const logicRoutes = new Hono<AppEnv>().basePath('/project/:projectId/logic')
  .use('*', zValidator('param', z.object({ projectId: z.uuid() })))
  .post('/start', zValidator('json', start), async (c) => {
    const result = await begin(c, { ...c.req.valid('json'), projectId: c.req.param('projectId') }, partSize);
    return result instanceof Response ? result : c.json({ uploadId: result.id, partSize });
  })
  .post('/part', zValidator('json', session.extend({ partNumber })), async (c) => {
    const { uploadId, partNumber } = c.req.valid('json');
    return signPart(c, uploadId, partNumber, c.req.param('projectId'));
  })
  .post('/complete', zValidator('json', complete), async (c) => {
    const { uploadId, parts } = c.req.valid('json');
    const owner = { userId: c.get('userId'), projectId: c.req.param('projectId') };
    return c.get('db').transaction(async (tx) => {
      const row = await active(tx, owner.userId, uploadId, owner.projectId);
      if (!row?.multipartId) return c.json({ error: 'Not found' }, 404);
      parts.sort((a, b) => a.partNumber - b.partNumber);
      if (parts.length !== Math.ceil(row.fileSize / partSize) || parts.some((p, i) => p.partNumber !== i + 1)) {
        return c.json({ error: 'invalid_parts' }, 400);
      }
      const digest = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
      if (row.completedDigest) {
        if (row.completedDigest !== digest) return c.json({ error: 'parts_conflict' }, 409);
        return (await allowed(tx, row)) ? c.json({ ok: true }) : c.json({ error: 'Forbidden' }, 403);
      }
      const fileKey = logicKey(row.id);
      if (!(await membershipOf(tx, row.projectId, row.userId))?.canUpload) return c.json({ error: 'Forbidden' }, 403);
      const signal = AbortSignal.timeout(45_000);
      try {
        await finishMultipart(fileKey, row.multipartId, parts, signal);
      } catch (error) {
        if (error instanceof Error && error.name === 'InvalidPart') return c.json({ error: 'invalid_parts' }, 400);
        throw error;
      }
      if (await getObjectSize(fileKey, signal) !== row.fileSize) return c.json({ error: 'invalid_size' }, 409);
      await lockStorage(tx, row.userId);
      if (!(await allowed(tx, row))) return c.json({ error: 'Forbidden' }, 403);
      const storage = await storageOf(tx, row.userId);
      if (!fits(storage, row.fileSize)) return storageFull(c, storage);
      await tx.insert(projectFiles).values({
        projectId: row.projectId, createdById: row.userId, trackId: row.trackId, originalFileName: row.fileName,
        fileSize: row.fileSize, fileKey, mimeType: 'application/zip',
      });
      await tx.update(logicUploads).set({ completedDigest: digest }).where(eq(logicUploads.id, row.id));
      return c.json({ ok: true });
    });
  })
  .post('/abort', zValidator('json', session), async (c) => {
    await discardLogic(c.get('db'), c.req.valid('json').uploadId, { partSize, userId: c.get('userId'), projectId: c.req.param('projectId') });
    return c.json({ ok: true });
  });

const archive = z.object({ id: z.uuid() });

export const archiveRoutes = new Hono<AppEnv>()
  .post('/', zValidator('json', start.extend({ projectId: z.uuid() })), async (c) => {
    const result = await begin(c, c.req.valid('json'), syncPartSize);
    if (result instanceof Response) return result;
    return c.json({ id: result.id, partSize: syncPartSize, partCount: Math.ceil(result.fileSize / syncPartSize) }, 201);
  })
  .post('/:id/parts/:number', zValidator('param', archive.extend({ number: z.coerce.number().int().positive() })), (c) => {
    const { id, number } = c.req.valid('param');
    return signPart(c, id, number);
  })
  .post('/:id/complete', zValidator('param', archive), async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const { id } = c.req.valid('param');
    const key = logicKey(id);
    const row = await db.transaction(async (tx) => {
      const upload = await active(tx, userId, id);
      if (!upload?.multipartId) return c.json({ error: 'Not found' }, 404);
      if (!(await allowed(tx, upload))) return c.json({ error: 'Forbidden' }, 403);
      if (upload.completedDigest) return c.json({ file: { id } });
      return { ...upload, multipartId: upload.multipartId };
    });
    if (row instanceof Response) return row;
    if (!(await finishArchive(key, row.multipartId, row.fileSize, row.partSize))) return c.json({ error: 'invalid_parts' }, 409);

    return db.transaction(async (tx) => {
      const upload = await active(tx, userId, id);
      if (!upload) return c.json({ error: 'Not found' }, 404);
      await lockStorage(tx, userId);
      if (!(await allowed(tx, upload))) return c.json({ error: 'Forbidden' }, 403);
      if (upload.completedDigest) return c.json({ file: { id } });
      const storage = await storageOf(tx, userId);
      if (!fits(storage, upload.fileSize)) return storageFull(c, storage);
      await tx.insert(projectFiles).values({
        id, projectId: upload.projectId, trackId: upload.trackId, createdById: userId, originalFileName: upload.fileName,
        fileSize: upload.fileSize, fileKey: key, mimeType: 'application/zip',
      });
      await tx.update(logicUploads).set({ completedDigest: 'sync' }).where(eq(logicUploads.id, id));
      return c.json({ file: { id } });
    });
  })
  .delete('/:id', zValidator('param', archive), async (c) => {
    const removed = await discardLogic(c.get('db'), c.req.valid('param').id, { userId: c.get('userId'), partSize: syncPartSize });
    return removed ? c.json({ ok: true }) : c.json({ error: 'Not found' }, 404);
  });
