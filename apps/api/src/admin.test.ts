import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { inArray } from 'drizzle-orm';
import { comments, createDb, magicLinks, migrateDb, projectMembers, projects, sessions, shareLinks, tracks, users, versions } from '@music-hub/db';
import { generateToken, hashToken } from './middleware/auth.js';
import { ADMIN_EMAILS } from './lib/admin.js';
import { adminRoutes } from './routes/admin.js';
import type { AppEnv } from './types.js';

// ADMIN_EMAILS is read once on import, other test files may have imported it already.
const ADMIN = `admin-${crypto.randomUUID()}@example.com`;
ADMIN_EMAILS.add(ADMIN);

// The admin pages open only for addresses in ADMIN_EMAILS. Runs against DATABASE_URL with rows of its own.
const db = createDb(process.env.DATABASE_URL!);
const app = new Hono<AppEnv>()
  .use('*', async (c, next) => { c.set('db', db); await next(); })
  .route('/admin', adminRoutes);
const userIds: string[] = [];
const session = async (email: string) => {
  const [u] = await db.insert(users).values({ email, name: 'Admin test' }).returning();
  userIds.push(u.id);
  const token = generateToken();
  await db.insert(sessions).values({ userId: u.id, tokenHash: await hashToken(token), expiresAt: new Date(Date.now() + 300_000) });
  return { id: u.id, headers: { authorization: `Bearer ${token}` } };
};
let admin: { id: string; headers: Record<string, string> }, member: { id: string; headers: Record<string, string> };

beforeAll(async () => {
  await migrateDb(process.env.DATABASE_URL!);
  admin = await session(ADMIN);
  member = await session(`test-${crypto.randomUUID()}@example.com`);
});

afterAll(async () => {
  await db.delete(projects).where(inArray(projects.createdById, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
  await db.$client.end();
});

test('the admin pages answer 401 without a session and 403 to everyone else', async () => {
  expect((await app.request('/admin/users')).status).toBe(401);
  expect((await app.request('/admin/users', { headers: member.headers })).status).toBe(403);
  expect((await app.request(`/admin/users/${admin.id}/block`, { method: 'POST', headers: member.headers })).status).toBe(403);
  expect((await app.request('/admin/overview', { headers: member.headers })).status).toBe(403);
});

test('an admin sees the people', async () => {
  const res = await app.request('/admin/users', { headers: admin.headers });
  expect(res.status).toBe(200);
  const { people } = (await res.json()) as { people: { id: string }[] };
  expect(people.map((p) => p.id)).toEqual(expect.arrayContaining([admin.id, member.id]));
});

test('the log credits a guest comment to the newest earlier link, a login to its link and an invite to its project', async () => {
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
  const guestHost = await session(`test-${crypto.randomUUID()}@example.com`);
  const [project] = await db.insert(projects).values({ name: 'Log', createdById: admin.id }).returning();
  await db.insert(projectMembers).values([
    { projectId: project.id, userId: admin.id, role: 'owner' },
    { projectId: project.id, userId: guestHost.id, role: 'producer', invitedAt: at(300) },
  ]);
  const [track] = await db.insert(tracks).values({ projectId: project.id, name: 'Log', createdById: admin.id }).returning();
  const [version] = await db.insert(versions).values({
    trackId: track.id, versionNumber: 1, originalFileName: 'a.wav', mimeType: 'audio/wav', fileSize: 1, originalFileKey: `log/${crypto.randomUUID()}`, createdById: admin.id,
  }).returning();
  const link = (createdById: string, minutesAgo: number) => ({ versionId: version.id, token: crypto.randomUUID().replaceAll('-', ''), createdById, createdAt: at(minutesAgo) });
  await db.insert(shareLinks).values([link(admin.id, 120), link(guestHost.id, 60), link(admin.id, 10)]);
  await db.insert(comments).values([
    { versionId: version.id, guestName: 'Früh', body: 'a', createdAt: at(90) },
    { versionId: version.id, guestName: 'Später', body: 'b', createdAt: at(30) },
    { versionId: version.id, guestName: 'Zu früh', body: 'c', createdAt: at(150) },
  ]);
  // A login link opened a minute before the session it made, and a second session without a link
  await db.insert(magicLinks).values({ email: ADMIN.toUpperCase(), token: crypto.randomUUID().replaceAll('-', ''), expiresAt: at(-15), createdAt: at(41), usedAt: at(40) });
  await db.insert(sessions).values([
    { userId: admin.id, tokenHash: crypto.randomUUID(), createdAt: at(39.5), expiresAt: at(-60) },
    { userId: admin.id, tokenHash: crypto.randomUUID(), createdAt: at(20), expiresAt: at(-60) },
  ]);

  const res = await app.request(`/admin/events?from=${at(200).toISOString()}&to=${at(-1).toISOString()}`, { headers: admin.headers });
  expect(res.status).toBe(200);
  const { events } = (await res.json()) as { events: { type: string; at: string; userId: string | null; guestName?: string | null; linkCreatorId?: string | null; via?: string }[] };
  const guests = Object.fromEntries(events.filter((e) => e.type === 'comment' && e.guestName).map((e) => [e.guestName, e.linkCreatorId]));
  expect(guests).toEqual({ Früh: admin.id, Später: guestHost.id, 'Zu früh': null });
  const logins = events.filter((e) => e.type === 'login' && e.userId === admin.id && e.at < at(15).toISOString()).map((e) => e.via).sort();
  expect(logins).toEqual(['magic_link', 'password']);

  const people = (await (await app.request('/admin/users', { headers: admin.headers })).json()) as { people: { id: string; projectCount: number; invitedTo: { projectId: string } | null }[] };
  const host = people.people.find((p) => p.id === guestHost.id)!;
  expect(host.projectCount).toBe(1);
  expect(host.invitedTo?.projectId).toBe(project.id);
  expect(people.people.find((p) => p.id === admin.id)?.invitedTo).toBeNull();
});
