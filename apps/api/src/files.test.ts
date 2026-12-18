import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { Hono } from 'hono';
import { eq, inArray, like } from 'drizzle-orm';
import { createDb, logicUploads, rateLimits, migrateDb, projectFiles, projectMembers, projects, sessions, stemMixJobs, stemRevisions, stems, tracks, users, versions } from '@music-hub/db';
import { generateToken, hashToken } from './middleware/auth.js';
import { fileRoutes } from './routes/files.js';
import { stemRoutes } from './routes/stems.js';
import { trashRoutes } from './routes/trash.js';
import { versionRoutes } from './routes/versions.js';
import { expireLogicUploads } from './lib/logic.js';
import { storageOf, storageSummary } from './lib/storage.js';
import { keysInUse } from './lib/files.js';
import type { AppEnv } from './types.js';

// Files of a project and stems from the project's upload URL. Runs against DATABASE_URL with rows of its own, which go again at the end.
const storage = { ...await import('./storage/s3.js') };
const db = createDb(process.env.DATABASE_URL!);
const app = new Hono<AppEnv>()
  .use('*', async (c, next) => { c.set('db', db); await next(); })
  .route('/files', fileRoutes)
  .route('/stems', stemRoutes)
  .route('/trash', trashRoutes)
  .route('/versions', versionRoutes);
const run = crypto.randomUUID();
const userIds: string[] = [];
type Person = { id: string; headers: Record<string, string> };
let owner: Person, producer: Person, viewer: Person;
let projectId: string, otherProjectId: string, trackId: string;

const call = (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  app.request(path, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...init.headers },
    body: init.body === undefined ? null : JSON.stringify(init.body),
  });
const user = async (name: string): Promise<Person> => {
  const [u] = await db.insert(users).values({ email: `test-${run}-${crypto.randomUUID()}@example.com`, name }).returning();
  userIds.push(u.id);
  const token = generateToken();
  await db.insert(sessions).values({ userId: u.id, tokenHash: await hashToken(token), expiresAt: new Date(Date.now() + 300_000) });
  return { id: u.id, headers: { authorization: `Bearer ${token}` } };
};
const uploadKey = async (p: Person, fileName: string, mimeType = 'audio/wav', project = projectId) => {
  const res = await call(`/files/project/${project}/upload-url`, { method: 'POST', body: { fileName, mimeType, fileSize: 100 }, headers: p.headers });
  expect(res.status).toBe(200);
  return ((await res.json()) as { fileKey: string }).fileKey;
};
const register = (p: Person, fileKey: string, originalFileName: string, mimeType = 'audio/wav') =>
  call(`/files/project/${projectId}`, { method: 'POST', body: { fileKey, originalFileName, mimeType }, headers: p.headers });

const assembled = new Set<string>();
let onFinish: (() => Promise<void>) | undefined;
const finished: unknown[] = [];
const discarded: string[] = [];
beforeAll(async () => {
  await migrateDb(process.env.DATABASE_URL!);
  mock.module('./storage/s3.js', () => ({
    ...storage,
    createUploadUrl: async (key: string) => `https://bucket.test/${key}?upload`,
    createDownloadUrl: async (key: string, _expiresIn?: number, downloadName?: string) => `https://bucket.test/${key}${downloadName ? '?download' : ''}`,
    getObjectSize: async (key: string) => key.startsWith('logic/') || key.endsWith('oversize.zip') ? archive().fileSize : 100,
    beginMultipart: async () => 'opaque-s3-id',
    partUrl: async (_key: string, _id: string, n: number, size: number) => `https://bucket.test/${n}/${size}`,
    finishMultipart: async (...args: unknown[]) => { finished.push(args.slice(0, 3)); },
    finishArchive: async (key: string) => {
      const ready = assembled.has(key);
      await onFinish?.();
      return ready;
    },
    discardMultipart: async (key: string) => { discarded.push(key); assembled.delete(key); },
  }));
  [owner, producer, viewer] = await Promise.all([user('Robin'), user('Kai'), user('Lea')]);
  const [project] = await db.insert(projects).values({ name: 'Werbespot', createdById: owner.id }).returning();
  const [other] = await db.insert(projects).values({ name: 'Anderes', createdById: owner.id }).returning();
  projectId = project.id;
  otherProjectId = other.id;
  await db.insert(projectMembers).values([
    { projectId, userId: owner.id, role: 'owner', canDownload: true, canInvite: true, canUpload: true, canComment: true, canApprove: true },
    { projectId, userId: producer.id, role: 'producer', canDownload: true, canUpload: true, canComment: true, canApprove: false },
    { projectId, userId: viewer.id, role: 'viewer', canUpload: false, canComment: false, canApprove: false },
    { projectId: otherProjectId, userId: owner.id, role: 'owner', canDownload: true, canInvite: true, canUpload: true, canComment: true, canApprove: true },
  ]);
  const [track] = await db.insert(tracks).values({ projectId, name: 'Roller', createdById: owner.id }).returning();
  trackId = track.id;
});

afterAll(async () => {
  mock.module('./storage/s3.js', () => storage);
  await db.delete(logicUploads).where(inArray(logicUploads.userId, userIds));
  await db.delete(projects).where(inArray(projects.createdById, userIds));
  await db.delete(users).where(like(users.email, `%${run}%`));
  await db.$client.end();
});

test('any file goes into the project once, counts towards the uploader and is listed for every member', async () => {
  const forbidden = await call(`/files/project/${projectId}/upload-url`, { method: 'POST', body: { fileName: 'a.wav', mimeType: 'audio/wav', fileSize: 100 }, headers: viewer.headers });
  expect(forbidden.status).toBe(403);

  const sound = await uploadKey(producer, 'Vespa_Hupe.wav');
  const session = await uploadKey(producer, 'Roller.als', 'application/octet-stream');
  expect(sound.startsWith(`projects/${projectId}/uploads/`)).toBe(true);
  expect((await register(producer, sound, 'Vespa_Hupe.wav')).status).toBe(201);
  expect((await register(producer, sound, 'Vespa_Hupe.wav')).status).toBe(403);
  // Anything but audio goes to file/, which no version or stem takes, even if registered as audio
  expect(session).toContain('/file/');
  expect((await call(`/stems/track/${trackId}`, {
    method: 'POST', body: { fileKey: session, name: 'Roller', originalFileName: 'Roller.wav', mimeType: 'audio/wav', fileSize: 100 }, headers: producer.headers,
  })).status).toBe(403);
  expect((await register(producer, session, 'Roller.als', 'application/octet-stream')).status).toBe(201);
  // A key of another project or a made-up one is refused
  expect((await register(owner, await uploadKey(owner, 'x.wav', 'audio/wav', otherProjectId), 'x.wav')).status).toBe(403);
  expect((await register(owner, `projects/${projectId}/uploads/whatever.wav`, 'x.wav')).status).toBe(403);

  expect((await storageOf(db, producer.id)).used).toBe(200);
  expect(await storageSummary(db, producer.id)).toMatchObject({ usedBytes: 200, fileBytes: 200 });

  const list = (await (await call(`/files/project/${projectId}`, { headers: viewer.headers })).json()) as {
    files: { id: string; originalFileName: string; playable: boolean; canChange: boolean }[];
    canDownload: boolean;
  };
  expect(list.canDownload).toBe(false);
  const byName = Object.fromEntries(list.files.map((f) => [f.originalFileName, f]));
  expect(byName['Vespa_Hupe.wav']).toMatchObject({ playable: false, canChange: false });
  expect(byName['Roller.als']).toMatchObject({ playable: false, canChange: false });

  // The stream is the original itself, so it needs the right to download too
  expect((await call(`/files/${byName['Vespa_Hupe.wav'].id}/stream-url`, { headers: viewer.headers })).status).toBe(403);
  expect((await call(`/files/${byName['Vespa_Hupe.wav'].id}/stream-url`, { headers: producer.headers })).status).toBe(200);
  expect((await call(`/files/${byName['Roller.als'].id}/stream-url`, { headers: producer.headers })).status).toBe(404);
  expect((await call(`/files/${byName['Roller.als'].id}/download-url`, { headers: viewer.headers })).status).toBe(403);
  expect((await call(`/files/${byName['Roller.als'].id}/download-url`, { headers: owner.headers })).status).toBe(200);
});

test('Logic archives on one track keep separate downloads and count towards storage', async () => {
  const before = (await storageOf(db, producer.id)).used;
  const mimeType = 'application/zip';
  const names = ['Roller-1.logicx.zip', 'Roller-2.logicx.zip'];
  for (const originalFileName of names) {
    const fileKey = await uploadKey(producer, originalFileName, mimeType);
    const res = await call(`/files/project/${projectId}`, {
      method: 'POST', headers: producer.headers, body: { fileKey, originalFileName, mimeType, trackId },
    });
    expect(res.status).toBe(201);
    const { file } = await res.json() as { file: { id: string } };
    const path = `/files/${file.id}/download-url`;
    expect((await call(path, { headers: viewer.headers })).status).toBe(403);
    expect((await call(`/files/${file.id}/stream-url`, { headers: owner.headers })).status).toBe(404);
    expect(await (await call(path, { headers: owner.headers })).json()).toEqual({ url: `https://bucket.test/${fileKey}?download` });
  }
  const list = await call(`/files/project/${projectId}`, { headers: owner.headers });
  const { files } = await list.json() as { files: { trackId: string | null; originalFileName: string }[] };
  expect(files.filter((f) => f.trackId === trackId).map((f) => f.originalFileName)).toEqual([...names].reverse());
  expect((await storageOf(db, producer.id)).used).toBe(before + 200);
});

test('project upload URLs accept exactly 500 MiB and reject larger ZIPs and audio', async () => {
  const limit = 500 * 1024 * 1024;
  const request = (fileName: string, mimeType: string, fileSize: number) =>
    call(`/files/project/${projectId}/upload-url`, { method: 'POST', headers: producer.headers, body: { fileName, mimeType, fileSize } });
  expect((await request('Roller.logicx.zip', 'application/zip', limit)).status).toBe(200);
  expect((await request('Roller.logicx.zip', 'application/zip', limit + 1)).status).toBe(400);
  expect((await request('Roller.wav', 'audio/wav', limit + 1)).status).toBe(400);
});

test('a file goes into the trash and comes back', async () => {
  const key = await uploadKey(producer, 'Notizen.pdf', 'application/pdf');
  const { file } = (await (await register(producer, key, 'Notizen.pdf', 'application/pdf')).json()) as { file: { id: string } };
  expect((await call(`/files/${file.id}`, { method: 'DELETE', headers: viewer.headers })).status).toBe(403);
  expect((await call(`/files/${file.id}`, { method: 'DELETE', headers: owner.headers })).status).toBe(200);
  expect((await call(`/files/${file.id}/download-url`, { headers: owner.headers })).status).toBe(404);

  const trash = (await (await call(`/trash/project/${projectId}`, { headers: producer.headers })).json()) as { entries: { kind: string; id: string }[] };
  expect(trash.entries).toContainEqual(expect.objectContaining({ kind: 'file', id: file.id }));
  expect((await call(`/trash/file/${file.id}/restore`, { method: 'POST', headers: producer.headers })).status).toBe(200);
  expect((await call(`/files/${file.id}/download-url`, { headers: owner.headers })).status).toBe(200);
});

test('a file becomes a stem with the same object and the same payer, and stems without a mix stay unmixed', async () => {
  const key = await uploadKey(producer, 'Vespa_Leerlauf.wav');
  const { file } = (await (await register(producer, key, 'Vespa_Leerlauf.wav')).json()) as { file: { id: string } };
  const before = (await storageOf(db, producer.id)).used;
  const pdfKey = await uploadKey(producer, 'Text.pdf', 'application/pdf');
  const { file: pdf } = (await (await register(producer, pdfKey, 'Text.pdf', 'application/pdf')).json()) as { file: { id: string } };
  expect((await call(`/files/${pdf.id}/stem`, { method: 'POST', body: { trackId }, headers: producer.headers })).status).toBe(400);
  // A DAW session arrives as application/octet-stream and must not become a stem either
  const alsKey = await uploadKey(producer, 'Roller2.als', 'application/octet-stream');
  const { file: als } = (await (await register(producer, alsKey, 'Roller2.als', 'application/octet-stream')).json()) as { file: { id: string } };
  expect((await call(`/files/${als.id}/stem`, { method: 'POST', body: { trackId }, headers: producer.headers })).status).toBe(400);

  const res = await call(`/files/${file.id}/stem`, { method: 'POST', body: { trackId, mix: false }, headers: producer.headers });
  expect(res.status).toBe(201);
  const [stem] = await db.select().from(stems).where(eq(stems.fileKey, key));
  expect(stem).toMatchObject({ trackId, createdById: producer.id, name: 'Vespa_Leerlauf' });
  expect(await db.select().from(projectFiles).where(eq(projectFiles.id, file.id))).toHaveLength(0);
  expect((await storageOf(db, producer.id)).used).toBe(before + 200);
  expect((await db.select().from(tracks).where(eq(tracks.id, trackId)))[0].stemMix).toBe(false);
  expect(await db.select().from(stemMixJobs).where(eq(stemMixJobs.trackId, trackId))).toHaveLength(0);

  // A stem straight from the project's upload URL; asking for a mix turns mixing back on
  const stemKey = await uploadKey(owner, 'Kick.wav');
  const created = await call(`/stems/track/${trackId}`, {
    method: 'POST',
    body: { fileKey: stemKey, name: 'Kick', originalFileName: 'Kick.wav', mimeType: 'audio/wav', fileSize: 100, mix: true },
    headers: owner.headers,
  });
  expect(created.status).toBe(201);
  expect((await db.select().from(tracks).where(eq(tracks.id, trackId)))[0].stemMix).toBe(true);
  expect(await db.select().from(stemMixJobs).where(eq(stemMixJobs.trackId, trackId))).toHaveLength(1);
  // The same upload can't also become a file
  expect((await register(owner, stemKey, 'Kick.wav')).status).toBe(403);
});

test('one audio file is the reference track of the project, set by anyone who may upload', async () => {
  const add = async (name: string, mimeType = 'audio/wav') =>
    ((await (await register(producer, await uploadKey(producer, name, mimeType), name, mimeType)).json()) as { file: { id: string } }).file.id;
  const first = await add('Vorbild.wav');
  const second = await add('Vorbild_2.flac', 'audio/flac');
  const notes = await add('Mix-Notizen.pdf', 'application/pdf');
  const mark = (id: string, reference: boolean, p: Person = producer) => call(`/files/${id}/reference`, { method: 'PUT', body: { reference }, headers: p.headers });
  const referenceOfTrack = async () =>
    ((await (await call(`/versions/track/${trackId}`, { headers: viewer.headers })).json()) as { reference: { id: string; measurements: unknown } | null }).reference;

  expect(await referenceOfTrack()).toBeNull();
  expect((await mark(first, true, viewer)).status).toBe(403);
  expect((await mark(notes, true)).status).toBe(400);
  expect((await mark(first, true)).status).toBe(200);
  // Not measured yet: the worker gets to it
  expect(await referenceOfTrack()).toMatchObject({ id: first, measurements: null });

  // Marking another file takes the mark from the first
  expect((await mark(second, true)).status).toBe(200);
  const listed = (await (await call(`/files/project/${projectId}`, { headers: viewer.headers })).json()) as { files: { id: string; reference: boolean }[] };
  expect(listed.files.filter((f) => f.reference).map((f) => f.id)).toEqual([second]);
  expect((await referenceOfTrack())?.id).toBe(second);

  // In the trash it compares with nothing, back again it does
  expect((await call(`/files/${second}`, { method: 'DELETE', headers: owner.headers })).status).toBe(200);
  expect(await referenceOfTrack()).toBeNull();
  expect((await call(`/trash/file/${second}/restore`, { method: 'POST', headers: owner.headers })).status).toBe(200);
  expect((await referenceOfTrack())?.id).toBe(second);

  expect((await mark(second, false)).status).toBe(200);
  expect(await referenceOfTrack()).toBeNull();
});

test('keysInUse finds a key in every column that holds one, also beyond a batch of 1000', async () => {
  const key = (name: string) => `projects/${projectId}/keys-${run}/${name}`;
  const [project] = await db.insert(projects).values({ name: 'Keys', createdById: owner.id, coverImageUrl: key('project-cover') }).returning();
  const [track] = await db.insert(tracks).values({ projectId: project.id, name: 'Keys', createdById: owner.id, coverImageUrl: key('track-cover') }).returning();
  await db.insert(versions).values({
    trackId: track.id, versionNumber: 1, originalFileName: 'a.wav', mimeType: 'audio/wav', fileSize: 1, createdById: owner.id,
    originalFileKey: key('original'), streamFileKey: key('stream'), waveformDataKey: key('waveform'),
  });
  const [stem] = await db.insert(stems).values({ trackId: track.id, name: 'Kick', originalFileName: 'k.wav', mimeType: 'audio/wav', fileSize: 1, fileKey: key('stem'), createdById: owner.id }).returning();
  await db.insert(stemRevisions).values({ stemId: stem.id, originalFileName: 'k.wav', mimeType: 'audio/wav', fileSize: 1, fileKey: key('revision'), createdById: owner.id, createdAt: new Date() });
  await db.insert(projectFiles).values({ projectId: project.id, originalFileName: 'n.pdf', mimeType: 'application/pdf', fileSize: 1, fileKey: key('file'), createdById: owner.id });
  const logo = `covers/${crypto.randomUUID()}.png`;
  await db.update(users).set({ studioLogoKey: logo }).where(eq(users.id, owner.id));

  const used = [...['project-cover', 'track-cover', 'original', 'stream', 'waveform', 'stem', 'revision', 'file'].map(key), logo];
  const unused = Array.from({ length: 1500 }, (_, i) => key(`unused-${i}`));
  // Used keys in both batches, duplicates included
  const found = await keysInUse(db, [...used.slice(0, 4), ...unused, ...used, used[0]]);
  expect([...found].sort()).toEqual([...used].sort());
  expect(await keysInUse(db, [])).toEqual(new Set());
  await db.update(users).set({ studioLogoKey: null }).where(eq(users.id, owner.id));
});

const logic = (action: string, body: unknown, p = producer, project = projectId) =>
  call(`/files/project/${project}/logic/${action}`, { method: 'POST', headers: p.headers, body });
const MiB = 1024 ** 2;
const archive = (fileSize = 512 * MiB + 1) => ({ fileSize, trackId, fileName: 'Roller.logicx.zip' });
const manifest = (uploadId: string) => ({
  uploadId, parts: Array.from({ length: 9 }, (_, i) => ({ partNumber: i + 1, etag: `"part-${i}"` })),
});
const begin = async (size?: number) => {
  const response = await logic('start', archive(size));
  expect(response.status).toBe(200);
  const result = await response.json() as { uploadId: string; partSize: number };
  expect(result.partSize).toBe(64 * MiB);
  return result.uploadId;
};

test('Logic multipart binds the archive, exact part sizes, project and uploader until a single registration', async () => {
  const max = 8 * 1024 ** 3;
  for (const body of [archive(500 * MiB), archive(max + 1), ...['mix.wav', 'mix.zip', '../mix.logicx.zip'].map(fileName => ({ ...archive(), fileName }))]) {
    expect((await logic('start', body)).status).toBe(400);
  }
  expect((await logic('start', archive(), viewer)).status).toBe(403);
  expect((await logic('start', archive(), owner, otherProjectId)).status).toBe(403);
  const large = await begin(max);
  expect((await logic('part', { uploadId: large, partNumber: 128 })).status).toBe(200);
  expect((await logic('part', { uploadId: large, partNumber: 129 })).status).toBe(400);
  expect((await syncPart(producer, large, 1)).status).toBe(404);
  await logic('abort', { uploadId: large });
  const uploadId = await begin();
  const part = { uploadId, partNumber: 1 };
  expect((await logic('part', part, owner)).status).toBe(404);
  expect((await logic('part', part, producer, otherProjectId)).status).toBe(404);
  await logic('abort', { uploadId }, owner);
  expect(await (await logic('part', part)).json()).toEqual({ uploadUrl: 'https://bucket.test/1/67108864' });
  expect(await (await logic('part', { uploadId, partNumber: 9 })).json()).toEqual({ uploadUrl: 'https://bucket.test/9/1' });
  expect((await logic('part', { uploadId, partNumber: 10 })).status).toBe(400);
  const key = `logic/${uploadId}.logicx.zip`;
  expect((await register(producer, key, 'Roller.logicx.zip')).status).toBe(403);
  const body = manifest(uploadId);
  expect((await logic('complete', body, owner)).status).toBe(404);
  expect((await logic('complete', { uploadId, parts: body.parts.slice(1) })).status).toBe(400);
  expect((await logic('complete', { uploadId, parts: body.parts.map(() => body.parts[0]) })).status).toBe(400);
  const before = await storageOf(db, producer.id);
  const results = await Promise.all([logic('complete', body), logic('complete', body)]);
  expect(results.map(r => r.status)).toEqual([200, 200]);
  expect(finished).toEqual([[key, 'opaque-s3-id', body.parts]]);
  expect((await logic('part', part)).status).toBe(404);
  body.parts[0].etag = 'changed';
  expect((await logic('complete', body)).status).toBe(409);
  await logic('abort', { uploadId });
  expect(discarded).toEqual([`logic/${large}.logicx.zip`]);
  expect((await storageOf(db, producer.id)).used).toBe(before.used + archive().fileSize);
  const files = await db.select().from(projectFiles).where(eq(projectFiles.fileKey, key));
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({ projectId, trackId, createdById: producer.id, mimeType: 'application/zip', originalFileName: archive().fileName });
});

test('Logic checks quota, rights, actual bytes, expiry and simultaneous starts', async () => {
  const starts = await Promise.all([1, 2, 3].map(() => logic('start', archive())));
  expect(starts.map(r => r.status).sort()).toEqual([200, 200, 429]);
  const [a, b] = await Promise.all(starts.filter(r => r.ok).map(r => r.json() as Promise<{ uploadId: string }>));
  await db.update(projects).set({ isArchived: true }).where(eq(projects.id, projectId));
  expect((await logic('part', { uploadId: a.uploadId, partNumber: 1 })).status).toBe(403);
  expect((await logic('complete', manifest(a.uploadId))).status).toBe(403);
  expect((await logic('abort', { uploadId: a.uploadId })).status).toBe(200);
  await db.update(projects).set({ isArchived: false }).where(eq(projects.id, projectId));
  await db.update(users).set({ storageLimit: 1 }).where(eq(users.id, producer.id));
  expect((await logic('start', archive())).status).toBe(413);
  expect((await logic('complete', manifest(b.uploadId))).status).toBe(413);
  await db.update(users).set({ storageLimit: null }).where(eq(users.id, producer.id));
  await db.update(logicUploads).set({ expiresAt: new Date(0) }).where(eq(logicUploads.id, b.uploadId));
  expect((await logic('complete', manifest(b.uploadId))).status).toBe(404);
  await expireLogicUploads(db);
  expect(discarded).toContain(`logic/${b.uploadId}.logicx.zip`);
  const wrong = await begin(512 * MiB + 2);
  expect((await logic('complete', manifest(wrong))).status).toBe(409);
  await logic('abort', { uploadId: wrong });
  expect((await register(producer, `projects/${projectId}/uploads/${crypto.randomUUID()}/file/oversize.zip`, 'oversize.zip')).status).toBe(413);
  await db.update(rateLimits).set({ count: 20 * 1024 ** 3 }).where(eq(rateLimits.key, `upload-volume:${producer.id}`));
  expect((await logic('start', archive())).status).toBe(429);
  await db.delete(rateLimits).where(eq(rateLimits.key, `upload-volume:${producer.id}`));
});

const archiveLimit = 8 * 1024 ** 3;
const startArchive = (p: Person, fileSize = archiveLimit, fileName = 'Roller.logicx.zip', project = projectId) =>
  call('/files/archives', { method: 'POST', headers: p.headers, body: { projectId: project, trackId, fileName, fileSize } });
const syncPart = (p: Person, id: string, number: number) =>
  call(`/files/archives/${id}/parts/${number}`, { method: 'POST', headers: p.headers });
const complete = (p: Person, id: string) => call(`/files/archives/${id}/complete`, { method: 'POST', headers: p.headers });
const cancel = (p: Person, id: string) => call(`/files/archives/${id}`, { method: 'DELETE', headers: p.headers });

test('large Logic uploads are bounded, owned, track-specific and counted once even on concurrent completion', async () => {
  expect((await startArchive(viewer)).status).toBe(403);
  expect((await startArchive(owner, archiveLimit, 'a.logicx.zip', otherProjectId)).status).toBe(403);
  for (const name of ['Roller.wav', 'Roller.zip', '../Roller.logicx.zip']) expect((await startArchive(owner, archiveLimit, name)).status).toBe(400);
  expect((await startArchive(owner, 500 * 1024 ** 2)).status).toBe(400);
  expect((await startArchive(owner, archiveLimit + 1)).status).toBe(400);
  const before = (await storageOf(db, owner.id)).used;
  const res = await startArchive(owner);
  expect(res.status).toBe(201);
  const { id, partSize, partCount } = await res.json() as { id: string; partSize: number; partCount: number };
  expect([partSize, partCount]).toEqual([32 * 1024 ** 2, 256]);
  expect((await logic('part', { uploadId: id, partNumber: 1 }, owner)).status).toBe(404);
  expect(await (await syncPart(owner, id, 256)).json()).toEqual({ uploadUrl: 'https://bucket.test/256/33554432' });
  expect((await syncPart(owner, id, 0)).status).toBe(400);
  expect((await syncPart(owner, id, 257)).status).toBe(400);
  expect((await syncPart(producer, id, 1)).status).toBe(404);
  expect((await cancel(producer, id)).status).toBe(404);
  expect((await complete(producer, id)).status).toBe(404);
  expect((await complete(owner, id)).status).toBe(409);
  expect((await storageOf(db, owner.id)).used).toBe(before);
  const key = `logic/${id}.logicx.zip`;
  assembled.add(key);
  const results = await Promise.all([complete(owner, id), complete(owner, id)]);
  for (const result of results) expect(await result.json()).toEqual({ file: { id } });
  expect((await storageOf(db, owner.id)).used).toBe(before + archiveLimit);
  const [file] = await db.select().from(projectFiles).where(eq(projectFiles.id, id));
  expect(file).toMatchObject({ fileKey: key, trackId, projectId, mimeType: 'application/zip', originalFileName: 'Roller.logicx.zip' });
  expect((await cancel(owner, id)).status).toBe(404);
  expect((await call(`/files/${id}/download-url`, { headers: viewer.headers })).status).toBe(403);
  expect((await call(`/files/${id}/download-url`, { headers: producer.headers })).status).toBe(200);
  expect((await call(`/files/${id}/stream-url`, { headers: owner.headers })).status).toBe(404);
  expect((await call(`/files/${id}/stem`, { method: 'POST', headers: owner.headers, body: { trackId } })).status).toBe(400);
});

test('a short last part, changed rights, quota, cancellation and expired sessions', async () => {
  const size = 512 * 1024 ** 2 + 1;
  const { id } = await (await startArchive(producer, size)).json() as { id: string };
  const key = `logic/${id}.logicx.zip`;
  expect(await (await syncPart(producer, id, 17)).json()).toEqual({ uploadUrl: `https://bucket.test/17/1` });
  assembled.add(key);
  await db.update(projects).set({ isArchived: true }).where(eq(projects.id, projectId));
  expect((await syncPart(producer, id, 1)).status).toBe(403);
  expect((await complete(producer, id)).status).toBe(403);
  await db.update(projects).set({ isArchived: false }).where(eq(projects.id, projectId));
  await db.update(users).set({ storageLimit: 100 }).where(eq(users.id, producer.id));
  expect((await complete(producer, id)).status).toBe(413);
  expect((await startArchive(producer)).status).toBe(413);
  await db.update(users).set({ storageLimit: null }).where(eq(users.id, producer.id));
  expect((await cancel(producer, id)).status).toBe(200);
  expect(discarded).toContain(key);
  expect(assembled.has(key)).toBe(false);
  expect((await complete(producer, id)).status).toBe(404);
  const { id: stale } = await (await startArchive(producer)).json() as { id: string };
  await db.update(logicUploads).set({ expiresAt: new Date(0) }).where(eq(logicUploads.id, stale));
  expect((await syncPart(producer, stale, 1)).status).toBe(404);
  expect((await complete(producer, stale)).status).toBe(404);
  await expireLogicUploads(db);
  expect(discarded).toContain(`logic/${stale}.logicx.zip`);
  const { id: last } = await (await startArchive(producer)).json() as { id: string };
  expect((await cancel(producer, last)).status).toBe(200);
  expect((await startArchive(producer)).status).toBe(429);
});

test('regression: cancelling during bucket completion releases the upload without registering a missing file', async () => {
  const { id } = await (await startArchive(owner)).json() as { id: string };
  const key = `logic/${id}.logicx.zip`;
  assembled.add(key);
  onFinish = async () => {
    expect((await cancel(owner, id)).status).toBe(200);
  };
  try {
    expect((await complete(owner, id)).status).toBe(404);
    expect(assembled.has(key)).toBe(false);
    expect((await call(`/files/${id}/download-url`, { headers: owner.headers })).status).toBe(404);
  } finally {
    onFinish = undefined;
  }
});
