import { sql } from 'drizzle-orm';
import { isAudioFile } from '@music-hub/shared';
import type { Database } from '@music-hub/db';

// Keys from the project's upload URL (/files/project/:id/upload-url): one upload, and the client decides
// afterwards whether it becomes a version, a stem or a file of the project
export const projectUploadPrefix = (projectId: string) => `projects/${projectId}/uploads/`;

// original/ holds what was uploaded as audio and may become a version or a stem. Anything else goes to file/ and
// stays a file of the project, so a type the browser would render never ends up in a player.
export function isProjectUploadKey(projectId: string, fileKey: string, folders: ('original' | 'file')[] = ['original']) {
  const prefix = projectUploadPrefix(projectId);
  const rest = fileKey.startsWith(prefix) ? fileKey.slice(prefix.length) : '';
  return folders.some((folder) => new RegExp(`^[0-9a-f-]{36}/${folder}/[^/]+$`).test(rest));
}

// An audio upload of any project: a file moved into another project keeps the key it was uploaded under
export const isAudioUploadKey = (fileKey: string) => /^projects\/[0-9a-f-]{36}\/uploads\/[0-9a-f-]{36}\/original\/[^/]+$/.test(fileKey);

// The one list of every column that points to a file in the bucket. Registering checks it so an upload counts once,
// deleting checks it so a file a row still needs stays. A new column holding keys belongs here, or its files get deleted.
// Every column has an index, so a key costs one lookup per column instead of a scan of the tables.
const KEY_COLUMNS = [
  sql`versions WHERE original_file_key`,
  sql`versions WHERE stream_file_key`,
  sql`versions WHERE waveform_data_key`,
  sql`stems WHERE file_key`,
  sql`stem_revisions WHERE file_key`,
  sql`project_files WHERE file_key`,
  sql`projects WHERE cover_image_url`,
  sql`tracks WHERE cover_image_url`,
  sql`users WHERE studio_logo_key`,
];

// One statement, so a file moving between tables in a transaction is never missed.
export async function keysInUse(db: Pick<Database, 'execute'>, keys: string[]) {
  const used = new Set<string>();
  for (let i = 0; i < keys.length; i += 1000) {
    const list = sql.join(keys.slice(i, i + 1000).map((k) => sql`${k}`), sql`, `);
    const lookups = KEY_COLUMNS.map((column) => sql`SELECT k.key FROM k WHERE EXISTS (SELECT 1 FROM ${column} = k.key)`);
    const rows = await db.execute<{ key: string }>(sql`
      WITH k AS (SELECT unnest(ARRAY[${list}]::text[]) AS key)
      ${sql.join(lookups, sql` UNION `)}
    `);
    for (const row of rows) used.add(row.key);
  }
  return used;
}

export const uploadKeyInUse = async (db: Pick<Database, 'execute'>, fileKey: string) => (await keysInUse(db, [fileKey])).has(fileKey);

export { isAudioFile };

// Audio a browser can play from the bucket; everything else is only offered as a download
export const playableInline = (mimeType: string) => /^audio\/(wav|x-wav|wave|mpeg|mp3|mp4|x-m4a|aac|ogg|flac|x-flac|webm)$/.test(mimeType);
