import { and, eq, lte, sql } from 'drizzle-orm';
import { logicUploads, type Database } from '@music-hub/db';
import { discardMultipart } from '../storage/s3.js';

export const logicKey = (id: string) => `logic/${id}.logicx.zip`;

// Abort, expiration and registration serialize on the same row. Keep the row on S3 failure for the worker.
export async function discardLogic(db: Database, id: string, owner?: { userId: string; projectId: string }) {
  await db.transaction(async (tx) => {
    const [upload] = await tx.select().from(logicUploads).where(and(
      eq(logicUploads.id, id),
      owner ? and(eq(logicUploads.userId, owner.userId), eq(logicUploads.projectId, owner.projectId)) : lte(logicUploads.expiresAt, sql`now()`),
    )).for('update');
    if (!upload || (owner && upload.completedDigest)) return;
    if (!upload.completedDigest) await discardMultipart(logicKey(id), upload.multipartId);
    await tx.delete(logicUploads).where(eq(logicUploads.id, id));
  });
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
