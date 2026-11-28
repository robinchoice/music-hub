import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { comments, createDb, imports as importRows, stems, deliveryTracks, magicLinks, migrateDb, payments, projectFiles, projectMembers, projects, reviews, sessions, tracks, users, versions } from '@music-hub/db';
import { DELIVERY_ERRORS, formatEuro, rightsOfRoles } from '@music-hub/shared';
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { MAX_USERS } from '../../api/src/lib/users';
import { generateToken, hashToken } from '../../api/src/middleware/auth';
import { authRoutes } from '../../api/src/routes/auth';
import { deliveryRoutes } from '../../api/src/routes/deliveries';
import { deviceRoutes } from '../../api/src/routes/device';
import { projectRoutes } from '../../api/src/routes/projects';
import { importRoutes } from '../../api/src/routes/imports';
import { billingRoutes } from '../../api/src/routes/billing';
import { commentRoutes } from '../../api/src/routes/comments';
import { shareRoutes } from '../../api/src/routes/share';
import { stemRoutes } from '../../api/src/routes/stems';
import { trackRoutes } from '../../api/src/routes/tracks';
import { versionRoutes } from '../../api/src/routes/versions';
import { fileRoutes } from '../../api/src/routes/files';
import { studioBrandRoutes } from '../../api/src/routes/studio-brand';
import { uploadRoutes } from '../../api/src/routes/uploads';
import type { AppEnv } from '../../api/src/types';
import { drainBackground } from '../../api/src/lib/background';
import { run } from './cli';
import { SLUG, sessionFile, VERSION } from './config';
import { texts } from './texts';

// The bucket in memory: presigned URLs point at /bucket/<key> of the test server. It notes every
// authorization header it sees, since the token of the CLI must never reach the bucket.
const bucket = new Map<string, Uint8Array<ArrayBuffer>>();
const bucketAuthorization: string[] = [];
const s3 = await import('../../api/src/storage/s3');
const bucketUrl = (key: string) => `${url}/bucket/${encodeURIComponent(key)}`;
mock.module('../../api/src/storage/s3', () => ({
  ...s3,
  createUploadUrl: async (key: string) => bucketUrl(key),
  createDownloadUrl: async (key: string) => bucketUrl(key),
  getObjectSize: async (key: string) => bucket.get(key)?.byteLength ?? null,
  deleteObject: async (key: string) => {
    bucket.delete(key);
  },
  getObjectStream: async (key: string) => new Blob([bucket.get(key)!]).stream(),
}));
async function bucketFetch(req: Request) {
  const key = decodeURIComponent(new URL(req.url).pathname.slice('/bucket/'.length));
  const auth = req.headers.get('authorization');
  if (auth) bucketAuthorization.push(auth);
  if (req.method === 'PUT') {
    const type = req.headers.get('content-type') ?? '';
    if (!type.startsWith('audio/') && !type.startsWith('image/')) return new Response(null, { status: 403 });
    bucket.set(key, new Uint8Array(await req.arrayBuffer()));
    return new Response(null, { status: 200 });
  }
  const bytes = bucket.get(key);
  return bytes ? new Response(bytes) : new Response(null, { status: 404 });
}

// The CLI runs in-process against the API routes it uses on a free port, with the test database
const db = createDb(process.env.DATABASE_URL!);
const app = new Hono<AppEnv>()
  .use('*', async (c, next) => {
    c.set('db', db);
    await next();
  })
  .basePath('/api/v1')
  .route('/auth', authRoutes)
  .route('/auth/device', deviceRoutes)
  .route('/projects', projectRoutes)
  .route('/tracks', trackRoutes)
  .route('/versions', versionRoutes)
  .route('/files', fileRoutes)
  .route('/comments', commentRoutes)
  .route('/share', shareRoutes)
  .route('/stems', stemRoutes)
  .route('/deliveries', deliveryRoutes)
  .route('/billing', billingRoutes)
  .route('/imports', importRoutes)
  .route('/uploads', uploadRoutes)
  .route('/studio-brand', studioBrandRoutes);
let server: ReturnType<typeof Bun.serve>;
let url = '';

beforeAll(async () => {
  await migrateDb(process.env.DATABASE_URL!);
  server = Bun.serve({ port: 0, fetch: (req) => (new URL(req.url).pathname.startsWith('/bucket/') ? bucketFetch(req) : app.fetch(req)) });
  url = server.url.origin;
});
afterAll(async () => {
  await server.stop(true);
  await db.$client.end();
});

const storedSchema = z.object({ token: z.string() });

// An account with a browser session, as someone logged into the web
async function person(name = 'Ada') {
  const [user] = await db.insert(users).values({ email: `cli-${crypto.randomUUID()}@example.com`, name }).returning();
  const browser = generateToken();
  await db.insert(sessions).values({ userId: user!.id, tokenHash: await hashToken(browser), expiresAt: new Date(Date.now() + 300_000) });
  return { ...user!, browser };
}

// A login link as login-link.ts prints it
async function loginLink(email: string) {
  const token = generateToken();
  await db.insert(magicLinks).values({ email, token: await hashToken(token), expiresAt: new Date(Date.now() + 15 * 60 * 1000) });
  return `${url}/auth/verify?token=${token}`;
}

// One device: its own config folder, so its own token. `approveAs` confirms the
// code of the device login in the browser of that person while the CLI waits.
async function device() {
  const env = { XDG_CONFIG_HOME: await mkdtemp(join(tmpdir(), 'cli-')) };
  // Adds --url of the test API unless raw or the call names one
  const cli = async (args: string[], { stdin = '', raw = false, approveAs = '' } = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(raw || args.length === 0 || args.includes('--url') ? args : [...args, '--url', url], {
      env,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      stdin: async () => stdin,
      sleep: async () => {
        const userCode = err.at(-1)?.match(/code (\S+)\.$/)?.[1];
        if (!approveAs || !userCode) return;
        await fetch(`${url}/api/v1/auth/device/approve`, {
          method: 'POST',
          headers: { authorization: `Bearer ${approveAs}`, 'content-type': 'application/json' },
          body: JSON.stringify({ userCode }),
        });
      },
    });
    return { code, out: out.join('\n'), err: err.join('\n'), json: () => JSON.parse(out.join('\n')) };
  };
  const token = async () => storedSchema.parse(JSON.parse(await readFile(sessionFile(env), 'utf8'))).token;
  return { cli, token, env };
}

const sessionOf = async (token: string) =>
  (await db.select({ client: sessions.client }).from(sessions).where(eq(sessions.tokenHash, await hashToken(token))))[0];

test('login confirmed in the browser stores a token only the user can read', async () => {
  const ada = await person();
  const { cli, token, env } = await device();

  const login = await cli(['login', '--json'], { approveAs: ada.browser });
  expect(login.code).toBe(0);
  expect(login.json()).toMatchObject({ user: { email: ada.email } });
  expect(login.err).toMatch(/Open .*\/device\?code=\S+ and confirm the code \S+\./);
  expect((await stat(sessionFile(env))).mode & 0o777).toBe(0o600);
  // A session of its own, which the admin pages don't count as plugin
  expect(await sessionOf(await token())).toEqual({ client: 'cli' });

  expect(await cli(['whoami'])).toMatchObject({ code: 0, out: `Ada <${ada.email}>` });
  expect((await cli(['whoami', '--json'])).json()).toMatchObject({ user: { email: ada.email, isAdmin: false } });
});

test('imports lists the started imports, not the scans', async () => {
  const ada = await person();
  const { cli } = await device();
  await cli(['login'], { approveAs: ada.browser });
  expect(await cli(['imports'])).toMatchObject({ code: 0, out: texts.noImports });
  await db.insert(importRows).values([
    { userId: ada.id, rootPath: '/Studio/Album', entries: [], status: 'done', createdAt: new Date('2026-11-05T09:30:00Z') },
    { userId: ada.id, rootPath: '/Studio/Neu', entries: [], status: 'scanned' },
  ]);
  expect((await cli(['imports'])).out).toBe('2026-11-05 09:30 · /Studio/Album · done');
  expect((await cli(['imports', '--json'])).json()).toMatchObject({ imports: [{ rootPath: '/Studio/Album', status: 'done' }] });
});

test('projects lists the own projects with roles and tracks', async () => {
  const ada = await person();
  const { cli } = await device();
  expect(await cli(['projects'])).toMatchObject({ code: 3, err: texts.notLoggedIn(SLUG) });
  await cli(['login'], { approveAs: ada.browser });
  expect(await cli(['projects'])).toMatchObject({ code: 0, out: texts.noProjects });

  const [fernlicht] = await db.insert(projects).values({ name: 'Fernlicht', artist: 'Ada', createdById: ada.id }).returning();
  const [old] = await db.insert(projects).values({ name: 'Altbau', createdById: ada.id, isArchived: true }).returning();
  await db.insert(projectMembers).values([
    { projectId: fernlicht!.id, userId: ada.id, role: 'owner', extraRoles: ['producer'] },
    { projectId: old!.id, userId: ada.id, role: 'viewer' },
  ]);

  expect((await cli(['projects'])).out).toBe('Fernlicht – Ada · Owner, Production · 0 tracks');
  expect((await cli(['projects', '--json'])).json()).toEqual({
    projects: [{ id: fernlicht!.id, name: 'Fernlicht', artist: 'Ada', roles: ['owner', 'producer'], trackCount: 0 }],
  });
  expect((await cli(['projects', '--archived'])).out).toBe('Altbau · Listen only · 0 tracks');
});

test('members lists roles and rights, the owner allows and denies single rights', async () => {
  const [ada, ben] = [await person('Ada'), await person('Ben')];
  const owner = await device();
  const other = await device();
  await owner.cli(['login'], { approveAs: ada.browser });
  await other.cli(['login'], { approveAs: ben.browser });
  const [fernlicht] = await db.insert(projects).values({ name: 'Fernlicht', createdById: ada.id }).returning();
  await db.insert(projectMembers).values([
    { projectId: fernlicht!.id, userId: ada.id, role: 'owner', ...rightsOfRoles(['owner']) },
    { projectId: fernlicht!.id, userId: ben.id, role: 'label', ...rightsOfRoles(['label']) },
  ]);

  expect((await owner.cli(['members', '--project', 'Fernlicht'])).out).toBe(
    [`Ada <${ada.email}> · Owner · upload, download, comment, approve, invite`, `Ben <${ben.email}> · Label · comment, approve`].join('\n'),
  );
  const set = await owner.cli(['members', 'set', ben.email, '--project', 'Fernlicht', '--allow', 'download', '--deny', 'approve,comment', '--json']);
  expect(set.code).toBe(0);
  expect(set.json()).toMatchObject({ member: { roles: ['label'], canDownload: true, canApprove: false, canComment: false } });
  expect((await other.cli(['members', 'set', ada.email, '--project', 'Fernlicht', '--deny', 'download'])).code).toBe(1);
  expect((await owner.cli(['members', 'set', ben.email, '--project', 'Fernlicht', '--allow', 'fly'])).code).toBe(2);
  expect(await owner.cli(['members', 'set', 'nobody@example.com', '--project', 'Fernlicht', '--allow', 'upload'])).toMatchObject({
    code: 1,
    err: texts.noSuchMember('nobody@example.com', 'Fernlicht'),
  });
});

test('share prints the own link of a project, found by name or ID', async () => {
  const ada = await person();
  const { cli } = await device();
  await cli(['login'], { approveAs: ada.browser });
  const [nachtbus] = await db.insert(projects).values({ name: 'Nachtbus EP', createdById: ada.id }).returning();
  await db.insert(projectMembers).values({ projectId: nachtbus!.id, userId: ada.id, role: 'owner' });

  const byName = await cli(['share', '--project', 'nachtbus ep']);
  expect(byName.code).toBe(0);
  expect(byName.out).toMatch(new RegExp(`^${url}/album/[\\w-]+$`));
  const byId = (await cli(['share', '--project', nachtbus!.id, '--json'])).json();
  expect(byId).toMatchObject({ project: { id: nachtbus!.id }, url: byName.out, link: { follows: 'latest', allowComments: true } });

  expect(await cli(['share', '--project', 'Altbau'])).toMatchObject({ code: 1, err: texts.noSuchProject('Altbau', SLUG) });
  expect((await cli(['share'])).code).toBe(2);
});

test('every device has its own token, logout revokes only that one', async () => {
  const ada = await person();
  const laptop = await device();
  const server = await device();
  await laptop.cli(['login'], { approveAs: ada.browser });
  await server.cli(['login', '--link', '-'], { stdin: await loginLink(ada.email) });
  const laptopToken = await laptop.token();
  expect(laptopToken).not.toBe(await server.token());

  expect(await laptop.cli(['logout'])).toMatchObject({ code: 0, out: texts.loggedOut });
  expect(await sessionOf(laptopToken)).toBeUndefined();
  expect(await laptop.cli(['whoami'])).toMatchObject({ code: 3, err: texts.notLoggedIn(SLUG) });
  expect((await laptop.cli(['whoami', '--json'])).json()).toEqual({ error: texts.notLoggedIn(SLUG) });

  expect((await server.cli(['whoami'])).code).toBe(0);

  // Logging in again replaces the token of the device and revokes the old one
  const oldToken = await server.token();
  await server.cli(['login'], { approveAs: ada.browser });
  expect(await sessionOf(oldToken)).toBeUndefined();
  expect(await sessionOf(await server.token())).toEqual({ client: 'cli' });
});

test('a session revoked on the server logs the CLI out', async () => {
  const ada = await person();
  const { cli, token } = await device();
  await cli(['login'], { approveAs: ada.browser });
  await db.delete(sessions).where(eq(sessions.tokenHash, await hashToken(await token())));
  expect((await cli(['whoami'])).code).toBe(3);
  expect(await cli(['projects', '--json'])).toMatchObject({ code: 3 });
});

test('agents log in with a login link from stdin', async () => {
  const ada = await person();
  const link = await loginLink(ada.email);
  const { cli, token } = await device();

  expect((await cli(['login', '--link', '-'], { stdin: `${link}\n` })).code).toBe(0);
  expect((await cli(['whoami', '--json'])).json()).toMatchObject({ user: { email: ada.email } });
  expect(await sessionOf(await token())).toEqual({ client: 'cli' });

  const again = await device();
  expect(await again.cli(['login', '--link', link])).toMatchObject({ code: 1, err: 'The link has expired or has already been used.' });
  expect(await again.cli(['login', '--link', 'https://example.com/'])).toMatchObject({ code: 2, err: texts.linkIncomplete });
});

test('the token only goes to the address it was issued for', async () => {
  const seen: (string | null)[] = [];
  const other = Bun.serve({
    port: 0,
    fetch: (req) => {
      seen.push(req.headers.get('authorization'));
      return Response.json({ error: 'nope' }, { status: 401 });
    },
  });
  try {
    const ada = await person();
    const { cli } = await device();
    await cli(['login'], { approveAs: ada.browser });
    expect((await cli(['whoami', '--url', other.url.origin])).code).toBe(3);
    expect((await cli(['projects', '--url', other.url.origin])).code).toBe(3);
    expect(seen).toEqual([]);
    // The stored session stays for its own address, which later calls take without --url
    expect((await cli(['logout', '--url', other.url.origin])).code).toBe(0);
    expect((await cli(['whoami'], { raw: true })).code).toBe(0);
  } finally {
    await other.stop(true);
  }
});

test('a token whose address no longer answers blocks login and logout until logout --forget drops it', async () => {
  const ada = await person();
  const other = Bun.serve({ port: 0, fetch: app.fetch });
  const gone = other.url.origin;
  const { cli, token, env } = await device();
  try {
    expect((await cli(['login', '--link', '-', '--url', gone], { stdin: await loginLink(ada.email) })).code).toBe(0);
  } finally {
    await other.stop(true);
  }
  const oldToken = await token();
  const stuck = { code: 1, err: `${texts.unreachable(gone)} ${texts.forgetHint(SLUG)}` };
  expect(await cli(['login', '--link', '-'], { raw: true, stdin: await loginLink(ada.email) })).toMatchObject(stuck);
  expect(await cli(['logout', '--url', gone])).toMatchObject(stuck);
  expect(await token()).toBe(oldToken);

  expect(await cli(['logout', '--forget'])).toMatchObject({ code: 0, out: texts.forgotten(gone) });
  expect(await Bun.file(sessionFile(env)).exists()).toBe(false);
  // Not revoked, as the message says
  expect(await sessionOf(oldToken)).toEqual({ client: 'cli' });
  expect((await cli(['logout', '--forget', '--json'])).json()).toEqual({ ok: true });
  expect((await cli(['login', '--link', '-'], { stdin: await loginLink(ada.email) })).code).toBe(0);
  expect((await cli(['whoami', '--json'])).json()).toMatchObject({ user: { email: ada.email } });
});

test('help, wrong usage and an unreachable app', async () => {
  const { cli } = await device();
  const helpText = await cli([]);
  expect(helpText.code).toBe(0);
  expect(helpText.out).toContain(`${texts.commands}:`);
  expect(helpText.out).toContain('projects [--archived]');

  expect((await cli(['whoami', '--help', '--json'])).json()).toMatchObject({
    commands: expect.arrayContaining([{ usage: 'whoami', text: texts.whoamiHelp }]),
    exitCodes: { loggedOut: 3 },
  });

  expect(await cli(['--version'])).toMatchObject({ code: 0, out: `${SLUG} ${VERSION}` });
  expect((await cli(['--version', '--json'])).json()).toEqual({ version: VERSION });

  expect(await cli(['frobnicate'])).toMatchObject({ code: 2, err: texts.unknownCommand('frobnicate', SLUG) });
  expect((await cli(['frobnicate', '--json'])).json()).toEqual({ error: texts.unknownCommand('frobnicate', SLUG) });
  expect((await cli(['whoami', '--nope'])).code).toBe(2);
  expect(await cli(['login', '--url', 'http://127.0.0.1:1'])).toMatchObject({
    code: 1,
    err: texts.unreachable('http://127.0.0.1:1'),
  });
});

test('an unwritable config folder ends with an error, not a crash', async () => {
  const ada = await person();
  const blocked = join(await mkdtemp(join(tmpdir(), 'cli-')), 'file');
  await Bun.write(blocked, '');
  const out: string[] = [];
  const code = await run(['login', '--link', await loginLink(ada.email), '--url', url, '--json'], {
    env: { XDG_CONFIG_HOME: blocked },
    out: (text) => out.push(text),
    err: () => {},
    stdin: async () => '',
    sleep: async () => {},
  });
  expect(code).toBe(1);
  expect(JSON.parse(out.join(''))).toEqual({ error: expect.any(String) });
});

test('the entry point passes the exit code to the shell', async () => {
  const env = { ...process.env, XDG_CONFIG_HOME: await mkdtemp(join(tmpdir(), 'cli-')) };
  const main = join(import.meta.dir, 'main.ts');
  // Async, so the API in this process keeps answering
  const whoami = Bun.spawn(['bun', main, 'whoami', '--json', '--url', url], { env, stdout: 'pipe' });
  expect(await whoami.exited).toBe(3);
  expect(JSON.parse(await new Response(whoami.stdout).text())).toEqual({ error: texts.notLoggedIn(SLUG) });
  expect(await Bun.spawn(['bun', main, '--help'], { env, stdout: 'ignore' }).exited).toBe(0);
});

// A project of its owner with songs, in this order
async function projectWithTracks(owner: { id: string }, name: string, songs: string[]) {
  const [project] = await db.insert(projects).values({ name, createdById: owner.id }).returning();
  await db.insert(projectMembers).values({ projectId: project!.id, userId: owner.id, role: 'owner', ...rightsOfRoles(['owner']) });
  const rows = await db
    .insert(tracks)
    .values(songs.map((song, i) => ({ projectId: project!.id, name: song, sortOrder: i, createdById: owner.id })))
    .returning();
  return { project: project!, tracks: rows };
}

const deliveryJson = z.object({
  delivery: z.looseObject({ id: z.string(), linkToken: z.string(), status: z.string() }),
  url: z.string(),
});

test('deliveries: a studio with the Solo plan creates, lists and shows a delivery and confirms the transfer', async () => {
  const ada = await person();
  const { cli } = await device();
  await cli(['login'], { approveAs: ada.browser });
  const { tracks: songs } = await projectWithTracks(ada, 'Klanglabor Album', ['Morgenrot', 'Abendrot']);
  const create = ['deliveries', 'create', '--project', 'klanglabor album', '--client', 'Kim', '--price', '120'];

  expect(await cli(create)).toMatchObject({ code: 1, err: DELIVERY_ERRORS.en.plan_required });
  await db.update(users).set({ plan: 'solo' }).where(eq(users.id, ada.id));

  expect((await cli([...create.slice(0, -1), '12.345'])).code).toBe(2);
  expect((await cli([...create, '--rounds', '21'])).code).toBe(2);
  expect((await cli(create.filter((arg) => arg !== '--client' && arg !== 'Kim'))).code).toBe(2);
  expect(await cli([...create, '--track', 'Mittag'])).toMatchObject({ code: 1, err: texts.noSuchTrack('Mittag') });

  const created = await cli([
    ...create,
    ...['--extra', '40,5', '--rounds', '3', '--reference', 'KL-7', '--email', 'kim@example.com', '--no-stems', '--track', 'Morgenrot', '--json'],
  ]);
  expect(created.code).toBe(0);
  const { delivery, url: albumUrl } = deliveryJson.parse(created.json());
  expect(albumUrl).toBe(`${url}/album/${delivery.linkToken}`);
  expect(delivery).toMatchObject({
    status: 'open',
    clientName: 'Kim',
    clientEmail: 'kim@example.com',
    reference: 'KL-7',
    includedRounds: 3,
    extraRoundCents: 4050,
    includeStems: false,
    tracks: [{ trackId: songs[0]!.id, name: 'Morgenrot', priceCents: 12000, roundsUsed: 0, roundsIncluded: 3 }],
    totals: { totalCents: 12000, trackCount: 1, approvedCount: 0 },
  });
  expect(await cli(create)).toMatchObject({ code: 1, err: DELIVERY_ERRORS.en.delivery_exists });

  const line = [delivery.id, 'Klanglabor Album', 'Kim', 'open', '0/1 approved', formatEuro(12000, 'en')].join(' · ');
  expect(await cli(['deliveries', 'list'])).toMatchObject({ code: 0, out: line });
  expect((await cli(['deliveries', 'list', '--project', 'Klanglabor Album', '--json'])).json()).toMatchObject({
    deliveries: [{ id: delivery.id }],
  });
  const shown = await cli(['deliveries', 'show', delivery.id]);
  expect(shown.code).toBe(0);
  expect(shown.out).toContain('Order for Kim · open');
  expect(shown.out).toContain(`Link: ${albumUrl}`);
  expect(shown.out).toContain('Reference: KL-7');
  expect(shown.out).toContain(`  Morgenrot · ${formatEuro(12000, 'en')} · `);
  expect(shown.out).toContain(`Total: ${formatEuro(12000, 'en')}`);

  // The client approved V1 and said "Ich habe überwiesen", the studio confirms the money arrived
  expect(await cli(['deliveries', 'confirm-payment', delivery.id])).toMatchObject({ code: 1, err: texts.noOpenTransfer });
  const [v1] = await db
    .insert(versions)
    .values({ trackId: songs[0]!.id, versionNumber: 1, status: 'ready', originalFileName: 'mix.wav', mimeType: 'audio/wav', fileSize: 10, originalFileKey: `test/${crypto.randomUUID()}`, createdById: ada.id })
    .returning();
  await db.update(deliveryTracks).set({ approvedVersionId: v1!.id, approvedAt: new Date(), approvedByName: 'Kim' }).where(eq(deliveryTracks.deliveryId, delivery.id));
  await db.insert(payments).values({ deliveryId: delivery.id, method: 'transfer', amountCents: 12000, status: 'announced' });
  expect(await cli(['deliveries', 'confirm-payment', delivery.id])).toMatchObject({
    code: 0,
    out: texts.paymentConfirmed(formatEuro(12000, 'en')),
  });
  expect((await cli(['deliveries', 'show', delivery.id, '--json'])).json()).toMatchObject({
    delivery: { status: 'paid', payments: [{ method: 'transfer', status: 'paid', confirmedByName: 'Ada' }] },
  });
  expect(await cli(['deliveries', 'confirm-payment', delivery.id])).toMatchObject({ code: 1, err: texts.noOpenTransfer });
  expect(await cli(['deliveries', 'cancel', delivery.id])).toMatchObject({ code: 1, err: DELIVERY_ERRORS.en.not_open });
});

test('deliveries: cancelling frees the link for a new one, others in the project only see their refusal', async () => {
  const ada = await person();
  const bob = await person('Bob');
  await db.update(users).set({ plan: 'solo' }).where(eq(users.id, ada.id));
  const studio = await device();
  const guest = await device();
  await studio.cli(['login'], { approveAs: ada.browser });
  await guest.cli(['login'], { approveAs: bob.browser });
  const { project } = await projectWithTracks(ada, 'Nachtfahrt', ['Tunnel', 'Brücke']);
  await db.insert(projectMembers).values({ projectId: project.id, userId: bob.id, role: 'producer' });
  const create = ['deliveries', 'create', '--project', project.id, '--client', 'Lea', '--price', '80', '--json'];

  const first = deliveryJson.parse((await studio.cli(create)).json()).delivery;
  expect(first).toMatchObject({ tracks: [{ name: 'Tunnel' }, { name: 'Brücke' }], totals: { totalCents: 16000 }, includeStems: true });

  expect(await guest.cli(['deliveries', 'list'])).toMatchObject({ code: 0, out: texts.noDeliveries });
  expect(await guest.cli(['deliveries', 'create', '--project', 'Nachtfahrt', '--client', 'Lea', '--price', '80'])).toMatchObject({
    code: 1,
    err: texts.notOwner('Nachtfahrt'),
  });
  expect((await guest.cli(['deliveries', 'cancel', first.id])).code).toBe(1);

  const cancelled = await studio.cli(['deliveries', 'cancel', first.id]);
  expect(cancelled.code).toBe(0);
  expect(cancelled.out).toContain('Order for Lea · canceled');

  const second = deliveryJson.parse((await studio.cli(create)).json()).delivery;
  expect(second.linkToken).toBe(first.linkToken);
  expect((await studio.cli(['deliveries', 'list', '--json'])).json()).toEqual({ deliveries: [expect.objectContaining({ id: second.id, status: 'open' })] });

  expect((await studio.cli(['deliveries'])).code).toBe(2);
  expect((await studio.cli(['deliveries', 'show'])).code).toBe(2);
  expect((await studio.cli(['deliveries', 'frobnicate'])).code).toBe(2);
  expect((await studio.cli(['--help'])).out).toContain('deliveries confirm-payment <ID>');
});

test('board lists the tracks by stage and moves one, as far as the role allows', async () => {
  const ada = await person();
  const bob = await person('Bob');
  const studio = await device();
  const listener = await device();
  await studio.cli(['login'], { approveAs: ada.browser });
  await listener.cli(['login'], { approveAs: bob.browser });
  const { project, tracks: songs } = await projectWithTracks(ada, 'Nachtfahrt', ['Morgenrot', 'Abendrot']);
  await db.insert(projectMembers).values({ projectId: project.id, userId: bob.id, role: 'viewer' });

  expect((await studio.cli(['board'])).out).toBe('Demo (2)\n  Morgenrot · Nachtfahrt\n  Abendrot · Nachtfahrt');

  const move = ['board', 'move', 'mixing', '--project', 'nachtfahrt', '--track', 'abendrot'];
  expect(await studio.cli(move)).toMatchObject({ code: 0, out: 'Abendrot is now in Mix.' });
  expect((await db.select({ status: tracks.status }).from(tracks).where(eq(tracks.id, songs[1]!.id)))[0]).toEqual({ status: 'mixing' });
  expect((await studio.cli(['board', '--project', project.id])).out).toBe('Demo (1)\n  Morgenrot\n\nMix (1)\n  Abendrot');
  expect((await studio.cli(['board', '--json'])).json()).toEqual({
    tracks: [
      { id: songs[0]!.id, name: 'Morgenrot', status: 'sketch', projectId: project.id, project: 'Nachtfahrt' },
      { id: songs[1]!.id, name: 'Abendrot', status: 'mixing', projectId: project.id, project: 'Nachtfahrt' },
    ],
  });

  // Listening only: the API refuses, the stage stays
  expect((await listener.cli(['board', 'move', 'final', '--project', 'Nachtfahrt', '--track', 'Morgenrot'])).code).toBe(1);
  expect((await db.select({ status: tracks.status }).from(tracks).where(eq(tracks.id, songs[0]!.id)))[0]).toEqual({ status: 'sketch' });

  // in_progress only stays for tracks that have it, nothing moves there
  expect((await studio.cli([...move.slice(0, 2), 'in_progress', ...move.slice(3)])).code).toBe(2);
  expect(await studio.cli(['board', 'move', 'final', '--project', 'Nachtfahrt', '--track', 'Mittag'])).toMatchObject({ code: 1, err: texts.noSuchTrack('Mittag') });
  expect((await studio.cli(['board', 'move', 'final', '--project', 'Nachtfahrt'])).code).toBe(2);
  expect((await studio.cli(['board', 'frobnicate'])).code).toBe(2);
});

test('tracks, versions, comments and reviews: a song from the upload to the verdict, as far as each role allows', async () => {
  const ada = await person();
  const bob = await person('Bob');
  const studio = await device();
  const label = await device();
  await studio.cli(['login'], { approveAs: ada.browser });
  await label.cli(['login'], { approveAs: bob.browser });
  const { project } = await projectWithTracks(ada, 'Nachtfahrt', ['Morgenrot']);
  // The label approves and comments, but gets no originals
  await db.insert(projectMembers).values({ projectId: project.id, userId: bob.id, role: 'label', canApprove: true });
  const at = ['--project', 'Nachtfahrt', '--track', 'Abendrot'];

  expect(await studio.cli(['tracks', 'create', 'Abendrot', '--project', 'nachtfahrt'])).toMatchObject({ code: 0, out: 'Created Abendrot in Nachtfahrt.' });
  expect((await label.cli(['tracks', 'create', 'Mittag', '--project', 'Nachtfahrt'])).code).toBe(1);
  expect((await studio.cli(['tracks', '--project', project.id])).out).toBe('Morgenrot · Demo · 0 versions\nAbendrot · Demo · 0 versions');
  expect(await studio.cli(['versions', ...at])).toMatchObject({ code: 0, out: texts.noVersions('Abendrot') });

  // Upload: the file straight into the bucket, then the version at the API
  const dir = await mkdtemp(join(tmpdir(), 'cli-audio-'));
  const mix = join(dir, 'Abendrot Mix 1.wav');
  await writeFile(mix, 'RIFF mix one');
  expect(await studio.cli(['versions', 'upload', mix, ...at, '--label', 'Rough'])).toMatchObject({ code: 0, out: 'Uploaded Abendrot Mix 1.wav as V1 of Abendrot.' });
  await writeFile(join(dir, 'notes.txt'), 'no audio');
  expect((await studio.cli(['versions', 'upload', join(dir, 'notes.txt'), ...at])).code).toBe(1);
  expect(await studio.cli(['versions', 'upload', join(dir, 'missing.wav'), ...at])).toMatchObject({ code: 1, err: texts.noSuchFile(join(dir, 'missing.wav')) });
  expect((await label.cli(['versions', 'upload', mix, ...at])).code).toBe(1);
  const [v1] = await db.select().from(versions).where(eq(versions.originalFileName, 'Abendrot Mix 1.wav'));
  expect(v1).toMatchObject({ versionNumber: 1, label: 'Rough', mimeType: 'audio/wav', fileSize: 12 });
  expect((await studio.cli(['versions', ...at])).out).toMatch(/^V1 Rough · uploaded · 0 open comments · \d{4}-\d{2}-\d{2}$/);
  expect((await studio.cli(['versions', ...at, '--json'])).json()).toMatchObject({ versions: [{ id: v1!.id, versionNumber: 1 }] });

  // Download: by default the newest under its file name, never over an existing file
  const out = join(dir, 'back.wav');
  expect(await studio.cli(['versions', 'download', ...at, '--version', 'V1', '--out', out])).toMatchObject({ code: 0, out: `Saved V1 of Abendrot to ${out} (0.0 MB).` });
  expect(await readFile(out, 'utf8')).toBe('RIFF mix one');
  expect(await studio.cli(['versions', 'download', ...at, '--out', out])).toMatchObject({ code: 1, err: texts.fileExists(out) });
  expect((await label.cli(['versions', 'download', ...at, '--out', join(dir, 'label.wav')])).code).toBe(1);
  expect(await studio.cli(['versions', 'download', ...at, '--version', '7', '--out', join(dir, 'v7.wav')])).toMatchObject({ code: 1, err: texts.noSuchVersion('7', 'Abendrot') });
  expect(bucketAuthorization).toEqual([]);

  // Files of the project: any sound or session, no version and no stem
  expect(await studio.cli(['files', '--project', 'Nachtfahrt'])).toMatchObject({ code: 0, out: texts.noProjectFiles('Nachtfahrt') });
  const sound = join(dir, 'Vespa Hupe.wav');
  await writeFile(sound, 'RIFF honk');
  expect(await studio.cli(['files', 'upload', sound, '--project', 'Nachtfahrt'])).toMatchObject({ code: 0, out: texts.fileUploaded('Vespa Hupe.wav', 'Nachtfahrt') });
  expect((await label.cli(['files', 'upload', sound, '--project', 'Nachtfahrt'])).code).toBe(1);
  expect((await label.cli(['files', '--project', 'Nachtfahrt'])).out).toMatch(/^Vespa Hupe\.wav · 0\.0 MB · Ada · \d{4}-\d{2}-\d{2}$/);
  // With --track a file sits next to a song, as on the "Dateien" tab of its page
  expect(await studio.cli(['files', ...at])).toMatchObject({ code: 0, out: texts.noProjectFiles('Abendrot') });
  const click = join(dir, 'Click.wav');
  await writeFile(click, 'RIFF click');
  expect(await studio.cli(['files', 'upload', click, ...at])).toMatchObject({ code: 0, out: texts.fileUploaded('Click.wav', 'Abendrot') });
  expect((await studio.cli(['files', ...at])).out).toMatch(/^Click\.wav · /);
  expect((await studio.cli(['files', '--project', 'Nachtfahrt'])).out.split('\n')).toHaveLength(2);
  const honk = join(dir, 'honk.wav');
  expect(await studio.cli(['files', 'download', 'vespa hupe.wav', '--project', 'Nachtfahrt', '--out', honk])).toMatchObject({ code: 0 });
  expect(await readFile(honk, 'utf8')).toBe('RIFF honk');
  expect((await label.cli(['files', 'download', 'Vespa Hupe.wav', '--project', 'Nachtfahrt', '--out', join(dir, 'l.wav')])).code).toBe(1);
  expect(await studio.cli(['files', 'download', 'nope', '--project', 'Nachtfahrt'])).toMatchObject({ code: 1, err: texts.noSuchProjectFile('nope', 'Nachtfahrt') });
  expect(bucketAuthorization).toEqual([]);

  // The stems as an Ableton project, a ZIP the API streams itself
  const bassKey = `test/${crypto.randomUUID()}/bass.wav`;
  bucket.set(bassKey, new TextEncoder().encode('RIFF bass'));
  await db.insert(stems).values({ trackId: v1!.trackId, name: 'Bass', originalFileName: 'bass.wav', mimeType: 'audio/wav', fileSize: 9, fileKey: bassKey, createdById: v1!.createdById });
  const zip = join(dir, 'abendrot.zip');
  expect(await studio.cli(['tracks', 'ableton', ...at, '--out', zip])).toMatchObject({ code: 0, out: expect.stringMatching(/^Saved Abendrot as an Ableton project to .*abendrot\.zip \(0\.0 MB\)\.$/) });
  // Stored uncompressed, so the names and the stem stand in the ZIP as they are
  const zipped = await readFile(zip, 'latin1');
  for (const part of ['Abendrot Project/Samples/Imported/bass.wavRIFF bass', 'Abendrot Project/Abendrot.als']) expect(zipped).toContain(part);
  expect(await studio.cli(['tracks', 'ableton', ...at, '--out', zip])).toMatchObject({ code: 1, err: texts.fileExists(zip) });
  expect(await label.cli(['tracks', 'ableton', ...at, '--out', join(dir, 'label.zip')])).toMatchObject({ code: 1, err: 'Forbidden' });

  // Comments, at a point in the song or for the whole version
  expect(await label.cli(['comments', 'add', 'Kick', 'too', 'loud', ...at, '--at', '1:23'])).toMatchObject({ code: 0, out: 'Commented on V1 of Abendrot at 1:23.' });
  expect((await label.cli(['comments', 'add', 'Lovely', ...at, '--json'])).json()).toMatchObject({ comment: { body: 'Lovely' } });
  expect((await label.cli(['comments', 'add', 'Late', ...at, '--at', 'soon'])).code).toBe(2);
  expect((await studio.cli(['comments', ...at])).out).toBe('Abendrot V1\n1:23 · Bob: Kick too loud\nBob: Lovely');
  const [kick] = await db.select().from(comments).where(eq(comments.body, 'Kick too loud'));
  expect(kick).toMatchObject({ versionId: v1!.id, timestampSeconds: 83 });

  // Reviews: Bob finishes his pass, Ada can't on her own upload
  expect((await studio.cli(['reviews', ...at])).out).toBe(['Abendrot V1', texts.noReviews, texts.waitingFor('Bob')].join('\n'));
  expect((await label.cli(['reviews', 'send', 'maybe', ...at])).code).toBe(2);
  expect(await label.cli(['reviews', 'send', 'changes', ...at, '--note', 'Less kick'])).toMatchObject({ code: 0, out: 'Done with V1 of Abendrot: Changes needed.' });
  expect((await studio.cli(['reviews', 'send', 'approve', ...at])).code).toBe(1);
  expect((await studio.cli(['reviews', ...at])).out).toBe('Abendrot V1\nBob · Changes needed · 2 comments · Less kick');
  expect((await studio.cli(['reviews', ...at, '--json'])).json()).toMatchObject({ reviews: [{ verdict: 'changes', note: 'Less kick' }], waiting: [] });
  expect(await db.select({ verdict: reviews.verdict }).from(reviews).where(eq(reviews.versionId, v1!.id))).toEqual([{ verdict: 'changes' }]);

  expect((await studio.cli(['versions', 'frobnicate', ...at])).code).toBe(2);
  expect((await studio.cli(['comments', ...at.slice(0, 2)])).code).toBe(2);
  await db.update(versions).set({ autoMix: true, label: null }).where(eq(versions.id, v1!.id));
  expect((await studio.cli(['versions', ...at])).out).toStartWith('V1 Automatic mix ·');
  expect((await studio.cli(['versions', ...at, '--json'])).json()).toMatchObject({ versions: [{ autoMix: true }] });
});

// Last, since it fills Music Hub up
test('the CLI creates no account once Music Hub is full', async () => {
  const [{ count }] = await db.execute<{ count: number }>(sql`select count(*)::int as count from users`);
  for (let i = count; i < MAX_USERS; i++) await person();
  const email = `cli-${crypto.randomUUID()}@example.com`;
  const { cli } = await device();

  const login = await cli(['login', '--link', await loginLink(email), '--json']);
  expect(login.code).toBe(1);
  expect(login.json()).toEqual({ error: expect.stringContaining('Music Hub is full right now') });
  expect(await db.select({ id: users.id }).from(users).where(eq(users.email, email))).toHaveLength(0);
});

test('plan shows the plan, the storage and where to buy', async () => {
  const ada = await person();
  const { cli } = await device();
  expect(await cli(['plan'])).toMatchObject({ code: 3, err: texts.notLoggedIn(SLUG) });
  await cli(['login'], { approveAs: ada.browser });
  expect((await cli(['plan'])).out).toBe(['Free', texts.storageUsed('0.0 GB', '20.0 GB'), texts.planBuy(`${url}/account#tarif`)].join('\n'));

  await db.update(users).set({ plan: 'pro', planUntil: new Date('2099-01-31T12:00:00Z') }).where(eq(users.id, ada.id));
  expect((await cli(['plan'])).out.split('\n')[0]).toBe(texts.planUntil('Pro', '2099-01-31'));
  expect((await cli(['plan', '--json'])).json()).toMatchObject({ plan: 'pro', renews: false, payments: [] });
});

test('referral prints the own link once a plan runs', async () => {
  const ada = await person();
  const { cli } = await device();
  await cli(['login'], { approveAs: ada.browser });
  expect((await cli(['referral'])).out).toBe(texts.referralNeedsPlan(`${url}/account#tarif`));

  await db.update(users).set({ plan: 'pro', planUntil: new Date('2099-01-31T12:00:00Z') }).where(eq(users.id, ada.id));
  const json = (await cli(['referral', '--json'])).json() as { code: string; link: string };
  expect(json).toMatchObject({ joined: 0, rewarded: 0, link: `${url}/register?ref=${json.code}` });
  expect((await cli(['referral'])).out.split('\n')[0]).toBe(json.link);
});

test('versions measure: spectrum and stereo image of a version against the one before', async () => {
  const ada = await person();
  const studio = await device();
  await studio.cli(['login'], { approveAs: ada.browser });
  const { tracks: [song] } = await projectWithTracks(ada, 'Messung', ['Dämmerung']);
  const at = ['--project', 'Messung', '--track', 'Dämmerung'];
  const version = (versionNumber: number, values: Partial<typeof versions.$inferInsert>) => ({
    trackId: song!.id, createdById: ada.id, versionNumber, status: 'ready' as const,
    originalFileKey: `measure-test/${versionNumber}`, originalFileName: `v${versionNumber}.wav`, mimeType: 'audio/wav', fileSize: 1, ...values,
  });
  const measured = (level: number, width: number) => ({ bands: Array(31).fill(level), correlation: 0.8, width, monoLossLu: 0.4, monoLossBands: Array(31).fill(0.5) });
  await db.insert(versions).values(version(1, { integratedLufs: -16, truePeak: -1, measurements: measured(-30, 0.1) }));

  expect(await studio.cli(['versions', 'measure', ...at])).toMatchObject({ code: 0 });
  expect((await studio.cli(['versions', 'measure', ...at])).out.split('\n').slice(0, 3)).toEqual([
    'V1 of Dämmerung',
    'Stereo width 0.10 · correlation 0.80 · mono loss 0.4 LU',
    'Hz      V1 dB',
  ]);

  // Two dB louder and a little brighter at 10 kHz: matched in loudness only the brightness is left
  const bands = Array(31).fill(-28);
  bands[27] = -25;
  const [v2] = await db.insert(versions).values(version(2, { integratedLufs: -14, truePeak: -1, measurements: { ...measured(-28, 0.15), bands } })).returning();
  const out = (await studio.cli(['versions', 'measure', ...at])).out.split('\n');
  expect(out[2]).toBe('Hz      V2 dB    vs V1 dB');
  expect(out[3]).toBe('20      -28.0         0.0');
  expect(out[30]).toBe('10k     -25.0        +3.0');
  expect(out.at(-1)).toBe('Against V1 at equal loudness: loudness +2.0 LU · crest -2.0 dB · width +0.05');
  expect((await studio.cli(['versions', 'measure', ...at, '--json'])).json()).toMatchObject({
    version: { id: v2!.id, versionNumber: 2 },
    previous: { versionNumber: 1 },
    comparison: { lufsDiff: 2, crestDiffDb: -2 },
  });

  // A file of the project becomes the reference every version is compared with, once the worker has measured it
  const [file] = await db.insert(projectFiles).values({
    projectId: song!.projectId, originalFileName: 'Vorbild.wav', mimeType: 'audio/wav', fileSize: 1, fileKey: `measure-test/${crypto.randomUUID()}`, createdById: ada.id,
  }).returning();
  expect(await studio.cli(['files', 'reference', 'vorbild.wav', '--project', 'Messung'])).toMatchObject({ code: 0, out: texts.referenceSet('Vorbild.wav', 'Messung') });
  expect((await studio.cli(['files', '--project', 'Messung'])).out).toMatch(/^Vorbild\.wav · .* · reference$/);
  expect((await studio.cli(['versions', 'measure', ...at])).out.split('\n').at(-1)).toBe(texts.referencePending('Vorbild.wav'));
  await db.update(projectFiles).set({ measurements: measured(-30, 0.35), integratedLufs: -10 }).where(eq(projectFiles.id, file!.id));
  const withReference = (await studio.cli(['versions', 'measure', ...at])).out.split('\n');
  expect(withReference[2]).toBe('Hz      V2 dB    vs V1 dB   vs ref dB');
  // 4 dB quieter than the reference: matched, the flat bands differ by -28 + 30 + 4
  expect(withReference[3]).toBe('20      -28.0         0.0        +6.0');
  expect(withReference.at(-1)).toBe('Against the reference Vorbild.wav at equal loudness: loudness -4.0 LU · width -0.20');
  expect((await studio.cli(['versions', 'measure', ...at, '--json'])).json()).toMatchObject({ reference: { id: file!.id, measured: true }, referenceComparison: { lufsDiff: -4 } });
  expect(await studio.cli(['files', 'reference', '--none', '--project', 'Messung'])).toMatchObject({ code: 0, out: texts.referenceCleared('Messung') });
  expect((await studio.cli(['versions', 'measure', ...at, '--json'])).json()).toMatchObject({ reference: null });

  // Until the worker has measured a version there is nothing to show
  await db.insert(versions).values(version(3, {}));
  expect(await studio.cli(['versions', 'measure', ...at])).toMatchObject({ code: 0, out: texts.notMeasured(3, 'Dämmerung') });
  expect((await studio.cli(['versions', 'measure', ...at, '--json'])).json()).toMatchObject({ measurements: null });
});

test('tracks: renaming, sections, moving, merging and duplicates, for agents tidying up', async () => {
  const ada = await person();
  const { cli } = await device();
  // By login link: the device logins of this file reach the rate limit of the test address
  expect((await cli(['login', '--link', '-'], { stdin: await loginLink(ada.email) })).code).toBe(0);
  const { project: band } = await projectWithTracks(ada, 'Fernlicht', ['Kreisel']);
  const { project: demos, tracks: demoSongs } = await projectWithTracks(ada, 'Fernlicht Demos', ['Kreisel (neu)', 'Neon']);
  const version = (trackId: string, versionNumber: number) => ({
    trackId,
    versionNumber,
    originalFileName: `v${versionNumber}.wav`,
    mimeType: 'audio/wav',
    fileSize: 10,
    originalFileKey: `test/${crypto.randomUUID()}.wav`,
    status: 'ready' as const,
    createdById: ada.id,
  });
  const kreisel = (await db.select().from(tracks).where(eq(tracks.projectId, band.id)))[0]!;
  await db.insert(versions).values([version(kreisel.id, 1), version(demoSongs[0]!.id, 1), version(demoSongs[0]!.id, 2)]);

  expect(await cli(['tracks', 'rename', 'Neon Lights', '--project', 'Fernlicht Demos', '--track', 'Neon'])).toMatchObject({ code: 0, out: 'Renamed Neon to Neon Lights.' });
  expect((await cli(['tracks', 'section', 'Nachtbus EP', '--project', 'Fernlicht', '--track', 'Kreisel'])).out).toBe('Kreisel is now in Fernlicht › Nachtbus EP.');
  expect((await cli(['tracks', 'section', '--project', 'Fernlicht', '--track', 'Kreisel'])).code).toBe(2);

  const duplicates = await cli(['tracks', 'duplicates', '--json']);
  expect(duplicates.json().groups).toEqual([expect.objectContaining({ reasons: ['name'] })]);

  const dry = await cli(['tracks', 'merge', '--project', 'Fernlicht Demos', '--track', 'Kreisel (neu)', '--into', 'Kreisel', '--into-project', 'Fernlicht', '--dry-run']);
  expect(dry.out).toBe(
    ['Merging Kreisel (neu) into Kreisel would do this (nothing changed yet):', '  V1 → V2', '  V2 → V3', '  Stems: 0 added, 0 as revision of a stem with the same name, 0 identical into the trash'].join('\n'),
  );
  expect((await db.select().from(tracks).where(eq(tracks.id, demoSongs[0]!.id)))[0]!.deletedAt).toBeNull();
  const merged = await cli(['tracks', 'merge', '--project', 'Fernlicht Demos', '--track', 'Kreisel (neu)', '--into', 'Kreisel', '--into-project', 'Fernlicht', '--json']);
  expect(merged.json()).toMatchObject({ dryRun: false, track: { id: kreisel.id } });
  expect((await cli(['versions', '--project', 'Fernlicht', '--track', 'Kreisel'])).out.split('\n').map((l) => l.split(' ')[0])).toEqual(['V3', 'V2', 'V1']);

  expect((await cli(['tracks', 'move', '--project', 'Fernlicht Demos', '--track', 'Neon Lights', '--to', 'Fernlicht', '--none'])).out).toBe('Neon Lights is now in Fernlicht.');
  expect((await cli(['tracks', '--project', 'Fernlicht'])).out).toBe('Kreisel · Demo · 3 versions\nNeon Lights · Demo · 0 versions');
  expect((await cli(['tracks', 'move', '--project', 'Fernlicht', '--track', 'Kreisel'])).code).toBe(2);

  const moved = await cli(['versions', 'move', '--project', 'Fernlicht', '--track', 'Kreisel', '--version', '3', '--to', 'Neon Lights']);
  expect(moved).toMatchObject({ code: 0, out: 'V3 of Kreisel is now V1 of Neon Lights.' });
  const split = await cli(['versions', 'split', '--project', 'Fernlicht', '--track', 'Kreisel', '--version', 'V2', '--name', 'Kreisel live']);
  expect(split).toMatchObject({ code: 0, out: 'V2 of Kreisel is now the track Kreisel live.' });
  expect(demos.id).not.toBe(band.id);
});

test('studio sets name, line and logo of the client page and shows them', async () => {
  const ada = await person();
  const { cli } = await device();
  // The device login is rate-limited per address, which the tests before used up
  expect((await cli(['login', '--link', '-'], { stdin: await loginLink(ada.email) })).code).toBe(0);
  expect((await cli(['studio'])).out).toBe(texts.studioNotSet);

  const dir = await mkdtemp(join(tmpdir(), 'cli-logo-'));
  const logo = join(dir, 'logo.png');
  await writeFile(logo, new Uint8Array([137, 80, 78, 71]));
  await writeFile(join(dir, 'logo.gif'), new Uint8Array([71, 73, 70]));
  expect(await cli(['studio', 'set', '--logo', join(dir, 'logo.gif')])).toMatchObject({ code: 1 });
  expect(await cli(['studio', 'set'])).toMatchObject({ code: 2 });

  const set = await cli(['studio', 'set', '--name', 'Studio Fernlicht', '--line', 'Mix und Master · Freiburg', '--logo', logo, '--json']);
  const brand = set.json() as { name: string; line: string; logoUrl: string; shown: boolean; allowed: boolean };
  expect(brand).toMatchObject({ name: 'Studio Fernlicht', line: 'Mix und Master · Freiburg', shown: false, allowed: false });
  expect(brand).not.toHaveProperty('logoKey');
  const [row] = await db.select({ key: users.studioLogoKey }).from(users).where(eq(users.id, ada.id));
  expect(row!.key).toMatch(/^covers\/[0-9a-f-]{36}\.png$/);
  expect(bucket.get(row!.key!)).toEqual(new Uint8Array([137, 80, 78, 71]));

  await db.update(users).set({ plan: 'solo' }).where(eq(users.id, ada.id));
  expect((await cli(['studio'])).out).toBe(['Studio Fernlicht · Mix und Master · Freiburg', texts.studioLogo(true), texts.studioShown(true, true)].join('\n'));

  // --clear-logo removes the logo, which leaves the bucket; an empty text clears the line
  await cli(['studio', 'set', '--clear-logo', '--line', '']);
  await drainBackground();
  expect(bucket.has(row!.key!)).toBe(false);
  expect((await cli(['studio', '--json'])).json()).toMatchObject({ name: 'Studio Fernlicht', line: null, logoUrl: null, shown: true });
});
