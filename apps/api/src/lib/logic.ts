import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { logicUploads, type Database } from '@music-hub/db';
import { discardMultipart } from '../storage/s3.js';

export const logicKey = (id: string) => `logic/${id}.logicx.zip`;

// Expire before touching S3. This update competes with the registration lock.
// A failed cleanup stays visible to the worker, even after the account is gone.
export async function discardLogic(db: Database, id: string, owner?: { userId: string; projectId?: string; partSize: number }) {
  const [upload] = await db.update(logicUploads).set({ expiresAt: new Date(0) }).where(and(
    eq(logicUploads.id, id),
    owner ? and(eq(logicUploads.userId, owner.userId), eq(logicUploads.partSize, owner.partSize), isNull(logicUploads.completedDigest),
      owner.projectId ? eq(logicUploads.projectId, owner.projectId) : undefined) : lte(logicUploads.expiresAt, sql`now()`),
  )).returning();
  if (!upload) return false;
  if (!upload.completedDigest) await discardMultipart(logicKey(id), upload.multipartId);
  await db.delete(logicUploads).where(eq(logicUploads.id, id));
  return true;
}

export async function expireLogicUploads(db: Database) {
  const expired = await db.select({ id: logicUploads.id }).from(logicUploads).where(lte(logicUploads.expiresAt, sql`now()`));
  for (const { id } of expired) {
    try {
      await discardLogic(db, id);
    } catch (error) {
      console.error('[Uploads] Could not discard expired Logic upload', id, error);
    }
  }
}
