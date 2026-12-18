import { execFileSync } from 'node:child_process';
import type { BrowserContext, Page } from '@playwright/test';

// The API package writes straight into DATABASE_URL, like the API tests: own rows only, removed again
const bun = (code: string) =>
  execFileSync('bun', ['-e', `import { createDb, projects, sessions, users } from '@music-hub/db';\nconst db = createDb(process.env.DATABASE_URL);\n${code}\nprocess.exit(0);`], {
    cwd: new URL('../../api', import.meta.url).pathname,
  })
    .toString()
    .trim()
    .split('\n')
    .at(-1)!;

// A fresh user, logged in for the context
export async function logIn(context: BrowserContext, baseURL: string, name = 'Testperson', email = `test-${crypto.randomUUID()}@example.com`) {
  const { id, token } = JSON.parse(
    bun(`
      import { generateToken, hashToken } from './src/middleware/auth.ts';
      const [u] = await db.insert(users).values({ email: ${JSON.stringify(email)}, name: ${JSON.stringify(name)} }).returning();
      const token = generateToken();
      await db.insert(sessions).values({ userId: u.id, tokenHash: await hashToken(token), expiresAt: new Date(Date.now() + 3600_000) });
      console.log(JSON.stringify({ id: u.id, token }));
    `),
  );
  await context.addCookies([{ name: 'session', value: token, url: baseURL }]);
  return id as string;
}

export function removeUser(id: string) {
  bun(`
    import { eq } from 'drizzle-orm';
    await db.delete(projects).where(eq(projects.createdById, ${JSON.stringify(id)}));
    await db.delete(users).where(eq(users.id, ${JSON.stringify(id)}));
  `);
}

// A version the worker gave up on: ready, but without duration, stream or waveform
export function addUnprocessedVersion(trackId: string, userId: string) {
  bun(`
    import { versions } from '@music-hub/db';
    await db.insert(versions).values({ trackId: ${JSON.stringify(trackId)}, versionNumber: 1, status: 'ready', label: 'kaputt', originalFileName: 'kaputt.wav', mimeType: 'audio/wav', fileSize: 7, originalFileKey: 'test/' + crypto.randomUUID() + '/kaputt.wav', createdById: ${JSON.stringify(userId)} });
  `);
}

// A version as it comes from the upload; returns its id
export function addVersion(trackId: string, userId: string, status: 'processing' | 'ready', versionNumber = 1, fileSize = 7) {
  return bun(`
    import { versions } from '@music-hub/db';
    const [v] = await db.insert(versions).values({ trackId: ${JSON.stringify(trackId)}, versionNumber: ${versionNumber}, status: ${JSON.stringify(status)}, duration: ${status === 'ready' ? 180 : null}, originalFileName: 'mix.wav', mimeType: 'audio/wav', fileSize: ${fileSize}, originalFileKey: 'test/' + crypto.randomUUID() + '/mix.wav', createdById: ${JSON.stringify(userId)} }).returning();
    console.log(v.id);
  `);
}

// What the worker does when it is done: the version is ready and every open track page hears it
export function finishProcessing(trackId: string, versionId: string) {
  bun(`
    import { eq } from 'drizzle-orm';
    import { versions } from '@music-hub/db';
    await db.update(versions).set({ status: 'ready', duration: 180, streamFileKey: 'test/stream/audio.mp3' }).where(eq(versions.id, ${JSON.stringify(versionId)}));
    await db.$client.notify('track_events', JSON.stringify({ trackId: ${JSON.stringify(trackId)}, type: 'version:status', data: { versionId: ${JSON.stringify(versionId)}, status: 'ready' } }));
  `);
}

// People invited by a test get an account of their own
export function removeEmail(email: string) {
  bun(`
    import { eq } from 'drizzle-orm';
    import { magicLinks } from '@music-hub/db';
    await db.delete(magicLinks).where(eq(magicLinks.email, ${JSON.stringify(email)}));
    await db.delete(users).where(eq(users.email, ${JSON.stringify(email)}));
  `);
}

// Someone else in the project; removeUser takes them out again
export function addMember(projectId: string, name = 'Lena', canApprove = false) {
  return bun(`
    import { projectMembers } from '@music-hub/db';
    const [u] = await db.insert(users).values({ email: 'test-' + crypto.randomUUID() + '@example.com', name: ${JSON.stringify(name)} }).returning();
    await db.insert(projectMembers).values({ projectId: ${JSON.stringify(projectId)}, userId: u.id, role: 'artist', canApprove: ${canApprove} });
    console.log(u.id);
  `);
}

// A stem with as many earlier files as given; returns its id
export function addStem(trackId: string, userId: string, name: string, earlier = 0) {
  return bun(`
    import { stems, stemRevisions } from '@music-hub/db';
    const file = (n) => ({ originalFileName: n + '.wav', mimeType: 'audio/wav', fileSize: 7, fileKey: 'test/' + crypto.randomUUID() + '/' + n + '.wav', createdById: ${JSON.stringify(userId)} });
    const [s] = await db.insert(stems).values({ trackId: ${JSON.stringify(trackId)}, name: ${JSON.stringify(name)}, ...file(${JSON.stringify(name)}) }).returning();
    for (let i = 1; i <= ${earlier}; i++) await db.insert(stemRevisions).values({ stemId: s.id, ...file(${JSON.stringify(name)} + '-take' + i), createdAt: new Date(Date.now() - (${earlier} - i + 2) * 60000), replacedAt: new Date(Date.now() - (${earlier} - i + 1) * 60000) });
    console.log(s.id);
  `);
}

// A file of the project, filed next to a track when trackId is given
export function addFile(projectId: string, trackId: string | null, userId: string, name: string, mimeType = 'application/octet-stream') {
  return bun(`
    import { projectFiles } from '@music-hub/db';
    const [f] = await db.insert(projectFiles).values({ projectId: ${JSON.stringify(projectId)}, trackId: ${JSON.stringify(trackId)}, originalFileName: ${JSON.stringify(name)}, mimeType: ${JSON.stringify(mimeType)}, fileSize: 7, fileKey: 'test/' + crypto.randomUUID() + '/' + ${JSON.stringify(name)}, createdById: ${JSON.stringify(userId)} }).returning();
    console.log(f.id);
  `);
}

// What the worker's measurement stores: every band at one level, for a version or a project file
export function addMeasurements(table: 'versions' | 'projectFiles', id: string, level: number, integratedLufs: number) {
  bun(`
    import { eq } from 'drizzle-orm';
    import { ${table} as rows } from '@music-hub/db';
    const measurements = { bands: Array(31).fill(${level}), correlation: 0.9, width: 0.2, monoLossLu: 0.3, monoLossBands: Array(31).fill(0.3) };
    await db.update(rows).set({ measurements, integratedLufs: ${integratedLufs}, measuredAt: new Date() }).where(eq(rows.id, ${JSON.stringify(id)}));
  `);
}

// The token behind the unsubscribe link in the user's mails
export function mailTokenOf(userId: string) {
  return bun(`
    import { eq } from 'drizzle-orm';
    const [u] = await db.select({ mailToken: users.mailToken }).from(users).where(eq(users.id, ${JSON.stringify(userId)}));
    console.log(u.mailToken);
  `);
}

// Address and update-mail state of a user: consent and the opt-in of the last login link
export function updatesOf(userId: string) {
  return JSON.parse(
    bun(`
      import { desc, eq } from 'drizzle-orm';
      import { magicLinks } from '@music-hub/db';
      const [u] = await db.select().from(users).where(eq(users.id, ${JSON.stringify(userId)}));
      const [link] = await db.select().from(magicLinks).where(eq(magicLinks.email, u.email)).orderBy(desc(magicLinks.createdAt)).limit(1);
      console.log(JSON.stringify({ email: u.email, consent: u.updatesConsentAt, optIn: link?.updatesOptIn ?? null }));
    `),
  ) as { email: string; consent: string | null; optIn: boolean | null };
}

export function addLoginCode(userId: string) {
  bun(`
    import { eq } from 'drizzle-orm';
    import { magicLinks } from '@music-hub/db';
    import { generateToken, hashToken } from './src/middleware/auth.ts';
    const [u] = await db.select().from(users).where(eq(users.id, ${JSON.stringify(userId)}));
    await db.insert(magicLinks).values({ email: u.email, token: await hashToken(generateToken()), codeHash: await hashToken('123456'), expiresAt: new Date(Date.now() + 600000) });
  `);
}

export function sessionClientOf(userId: string) {
  return bun(`
    import { desc, eq } from 'drizzle-orm';
    const [session] = await db.select().from(sessions).where(eq(sessions.userId, ${JSON.stringify(userId)})).orderBy(desc(sessions.createdAt)).limit(1);
    console.log(session.client);
  `);
}

// The paid plan that allows deliveries (Aufträge)
// days: the plan ends that many days from now, as a free month from an admin; without, it has no end
export function setPlan(userId: string, plan: 'solo' | null, days?: number) {
  const until = days === undefined ? 'null' : `new Date(Date.now() + ${days} * 86400000)`;
  bun(`
    import { eq } from 'drizzle-orm';
    await db.update(users).set({ plan: ${JSON.stringify(plan)}, planUntil: ${until} }).where(eq(users.id, ${JSON.stringify(userId)}));
  `);
}

// A studio logo as if uploaded through the cover upload; the test bucket holds no files
export function setStudioLogo(userId: string, key: string) {
  bun(`
    import { eq } from 'drizzle-orm';
    await db.update(users).set({ studioLogoKey: ${JSON.stringify(key)} }).where(eq(users.id, ${JSON.stringify(userId)}));
  `);
}

// A running Stripe subscription, as after a paid first invoice (lib/billing.ts)
export function setSubscription(userId: string, subscriptionId: string) {
  bun(`
    import { eq } from 'drizzle-orm';
    await db.update(users).set({ plan: 'pro', planUntil: new Date(Date.now() + 30 * 86400000), stripeSubscriptionId: ${JSON.stringify(subscriptionId)} }).where(eq(users.id, ${JSON.stringify(userId)}));
  `);
}

// Leaves someone only listening in a project, as an owner could set it in the settings
export function makeViewer(projectId: string, userId: string) {
  bun(`
    import { and, eq } from 'drizzle-orm';
    import { projectMembers } from '@music-hub/db';
    await db.update(projectMembers).set({ role: 'viewer', extraRoles: [], canUpload: false, canDownload: false, canComment: false, canApprove: false, canInvite: false }).where(and(eq(projectMembers.projectId, ${JSON.stringify(projectId)}), eq(projectMembers.userId, ${JSON.stringify(userId)})));
  `);
}

// The project header: on phones the rarer actions sit behind "⋯"
export async function projectAction(page: Page, name: 'Neuer Track' | 'Upload-Link') {
  const inBar = page.getByRole('button', { name, exact: true }).filter({ visible: true });
  const more = page.getByRole('button', { name: 'Weitere Aktionen' }).filter({ visible: true });
  // The header fills in once the project has loaded
  await inBar.or(more).first().waitFor();
  if (await inBar.count()) return inBar.first().click();
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('dialog', { name: 'Weitere Aktionen' }).getByRole('button', { name: name === 'Upload-Link' ? 'Upload-Link für Gäste' : name }).click();
}

// Feedback on the app a user sent, oldest first, with the first bytes of the screenshot
export function appFeedbackOf(userId: string) {
  return JSON.parse(
    bun(`
      import { asc, eq } from 'drizzle-orm';
      import { appFeedback } from '@music-hub/db';
      const rows = await db.select().from(appFeedback).where(eq(appFeedback.userId, ${JSON.stringify(userId)})).orderBy(asc(appFeedback.createdAt));
      console.log(JSON.stringify(rows.map((r) => ({ kind: r.kind, message: r.message, screenshot: r.screenshot ? [...r.screenshot.subarray(0, 3)] : null, context: r.context }))));
    `),
  ) as { kind: string; message: string; screenshot: number[] | null; context: Record<string, unknown> }[];
}
