import { pgTable, integer, uuid, varchar, text, bigint, boolean, real, jsonb, timestamp, index, uniqueIndex, check } from 'drizzle-orm/pg-core';
import type { Measurements } from '@music-hub/shared';
import { sql } from 'drizzle-orm';
import { users } from './users.js';
import { projects } from './projects.js';
import { tracks } from './tracks.js';

// Any file in a project that is no version and no stem: a sound, a DAW session, MIDI, lyrics.
// trackId only files it next to a song; the file stays when the song goes.
export const projectFiles = pgTable('project_files', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  trackId: uuid('track_id').references(() => tracks.id, { onDelete: 'set null' }),
  originalFileName: varchar('original_file_name', { length: 500 }).notNull(),
  mimeType: varchar('mime_type', { length: 100 }).notNull(),
  fileSize: bigint('file_size', { mode: 'number' }).notNull(),
  fileKey: text('file_key').notNull().unique(),
  createdById: uuid('created_by_id')
    .references(() => users.id)
    .notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),
  deletedById: uuid('deleted_by_id').references(() => users.id),
  discardedAt: timestamp('discarded_at'),
  // The project's reference track, that every version is compared with (at most one per project). The worker
  // measures it like a version (measurementsSchema in shared) with its own integrated loudness in LUFS, null for
  // silence; measuredAt: when it took the file for that.
  reference: boolean('reference').default(false).notNull(),
  measurements: jsonb('measurements').$type<Measurements>(),
  integratedLufs: real('integrated_lufs'),
  measuredAt: timestamp('measured_at'),
}, (t) => [
  index().on(t.projectId),
  index().on(t.createdById),
  uniqueIndex('project_files_one_reference').on(t.projectId).where(sql`${t.reference}`),
  check('project_file_size_nonnegative', sql`${t.fileSize} >= 0`),
]);

// Cleanup must still know the bucket key and upload ID after a project, track or account is gone.
export const logicUploads = pgTable('logic_uploads', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  projectId: uuid('project_id').notNull(),
  trackId: uuid('track_id').notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  fileSize: bigint('file_size', { mode: 'number' }).notNull(),
  partSize: integer('part_size').default(64 * 1024 ** 2).notNull(),
  multipartId: text('multipart_id'),
  completedDigest: text('completed_digest'),
  expiresAt: timestamp('expires_at').notNull(),
}, (t) => [
  index().on(t.userId),
  index().on(t.expiresAt),
  check('logic_part_size', sql`${t.partSize} IN (33554432, 67108864)`),
  check('logic_upload_size', sql`${t.fileSize} > 524288000 AND ${t.fileSize} <= 8589934592`),
]);
