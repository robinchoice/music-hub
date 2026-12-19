import type { Database } from '@music-hub/db';
import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { deleteCookie, getCookie } from 'hono/cookie';
import { and, eq, inArray, isNull, isNotNull, gt, lt, sql } from 'drizzle-orm';
import {
  magicLinkSchema,
  verifyCodeSchema,
  loginTexts,
  verifyTokenSchema,
  registerSchema,
  loginSchema,
  updateMeSchema,
  safeNextPath,
  switchAccountSchema,
} from '@music-hub/shared';
import { users, magicLinks, referrals, sessions } from '@music-hub/db';
import {
  generateToken,
  hashToken,
  bearerToken,
  markSeen,
  renewSession,
  requireAuth,
  SESSION_DAYS,
  setSessionCookie,
} from '../middleware/auth.js';
import { isAdminEmail } from '../lib/admin.js';
import { MAX_ACCOUNTS, parkedTokens, setParkedTokens, signedIn } from '../lib/accounts.js';
import { locale, statedLocale, t } from '../lib/i18n.js';
import { createAccount, findUserByEmail, registrationOpen } from '../lib/users.js';
import { mayJoinBeyondLimit, referrerOf } from '../lib/referrals.js';
import { clientIp, rateLimit, tooManyRequests } from '../lib/rate-limit.js';
import { captureException } from '../monitoring.js';
import { sendMagicLinkEmail, sendRegistrationEmail } from '../services/email.js';
import type { AppEnv } from '../types.js';

const MINUTE = 60 * 1000;
// Failed password logins per IP and per account. Each attempt counts before the
// password check, so parallel requests can't overshoot; a success takes it back.
const failedLogins = rateLimit('failed-logins', 10, 15 * MINUTE);
// Magic link and registration emails
const mailsPerAddress = rateLimit('mails-per-address', 5, 60 * MINUTE);
const mailsPerIp = rateLimit('mails-per-ip', 20, 60 * MINUTE);
const linkChecksPerIp = rateLimit('link-checks-per-ip', 60, 15 * MINUTE);
const codeChecksPerIp = rateLimit('code-checks-per-ip', 30, 15 * MINUTE);

const smtpTimeout = z.object({
  code: z.literal('ETIMEDOUT'),
  timeoutType: z.enum(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT', 'SOCKET_TIMEOUT']),
});

// The user as every auth route returns it
const userColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  avatarUrl: users.avatarUrl,
  versionMails: users.versionMails,
  updatesConsentAt: users.updatesConsentAt,
  locale: users.locale,
};
type UserRow = { id: string; email: string; name: string; avatarUrl: string | null; versionMails: boolean; updatesConsentAt: Date | null; locale: string };
export const toUser = ({ id, email, name, avatarUrl, versionMails, updatesConsentAt }: UserRow) => ({
  id,
  email,
  name,
  avatarUrl,
  versionMails,
  // Since when the account gets update mails, null = off
  updatesSince: updatesConsentAt?.toISOString() ?? null,
  isAdmin: isAdminEmail(email),
});

// Below MAX_USERS anyone may sign up, beyond it only through a referral link that still lets people in (lib/referrals.ts)
async function signupOpen(db: Database, referrer: { id: string } | null) {
  if (await registrationOpen(db)) return true;
  return !!referrer && (await mayJoinBeyondLimit(db, referrer.id));
}

// Switching update mails on keeps the time of the first consent as proof
const consentNow = sql`coalesce(${users.updatesConsentAt}, now())`;

// Sets the cookie for the web; the CLI passes cookie = false and takes the returned token
export async function createSession(c: Context<AppEnv>, db: Pick<Database, 'insert' | 'update'>, userId: string, client = 'web', cookie = true) {
  const sessionToken = generateToken();
  const tokenHash = await hashToken(sessionToken);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(sessions).values({ userId, tokenHash, expiresAt, client });
  // Mails and pushes follow the language of the last login in the browser; the CLI always speaks English
  const locale = cookie ? statedLocale(c) : null;
  if (locale) await db.update(users).set({ locale }).where(eq(users.id, userId));
  if (cookie) setSessionCookie(c, sessionToken);
  return sessionToken;
}

async function completeLink(c: Context<AppEnv>, tx: Pick<Database, 'select' | 'update' | 'insert' | 'transaction'>, link: typeof magicLinks.$inferSelect, password?: string, cookie = true) {
  const defaultName = link.email.split('@')[0];
  let registration: { name: string; passwordHash: string } | null = null;
  if (link.passwordHash && password !== undefined) {
    if (!(await Bun.password.verify(password, link.passwordHash))) {
      return c.json({ error: t(c).errors.wrongPassword }, 401);
    }
    registration = { name: link.name ?? defaultName, passwordHash: link.passwordHash };
  }

  let user = await findUserByEmail(tx, link.email);
  if (user?.blockedAt) return c.json({ error: t(c).errors.accountBlocked }, 403);
  if (!user) {
    // Music Hub may have filled up since the link went out
    const referrer = link.referralCode ? await referrerOf(tx, link.referralCode) : null;
    const beyondLimit = !!referrer && (await mayJoinBeyondLimit(tx, referrer.id));
    const created = await createAccount(tx, { email: link.email, name: defaultName, ...registration }, beyondLimit);
    if (!created) return c.json({ error: t(c).errors.full }, 403);
    if (referrer) await tx.insert(referrals).values({ referredId: created.id, referrerId: referrer.id }).onConflictDoNothing();
    user = created;
    registration = null;
  }

  await tx
    .update(magicLinks)
    .set({ usedAt: new Date() })
    .where(eq(magicLinks.id, link.id));

  // The ticked opt-in for update mails counts now that the link is opened
  const consent = link.updatesOptIn ? { updatesConsentAt: consentNow } : {};
  if (registration || link.updatesOptIn) {
    [user] = await tx
      .update(users)
      .set({ ...registration, ...consent, updatedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning();
  }

  if (!cookie) return c.json({ user: toUser(user), token: await createSession(c, tx, user.id, 'cli', false) });
  await createSession(c, tx, user.id);
  return c.json({ user: toUser(user) });
}

export const authRoutes = new Hono<AppEnv>()
  // Register with password
  .post('/register', zValidator('json', registerSchema), async (c) => {
    const { name, email, password, updates, ref } = c.req.valid('json');
    const db = c.get('db');

    if (!(await mailsPerIp.hit(db, clientIp(c)))) return tooManyRequests(c);

    const existing = await findUserByEmail(db, email);
    const referrer = !existing && ref ? await referrerOf(db, ref) : null;
    if (!existing && !(await signupOpen(db, referrer))) return c.json({ error: t(c).errors.full }, 403);
    if (existing?.blockedAt) return c.json({ error: t(c).errors.accountBlocked }, 403);
    if (existing?.passwordHash) {
      return c.json({ error: t(c).errors.emailTaken }, 409);
    }

    // Only count towards the address once a mail goes out, so 409s can't
    // block magic links for an existing account
    if (!(await mailsPerAddress.hit(db, email.toLowerCase()))) return tooManyRequests(c);

    const token = generateToken();
    await db.insert(magicLinks).values({
      email,
      token: await hashToken(token),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 h
      name,
      passwordHash: await Bun.password.hash(password),
      updatesOptIn: updates ?? false,
      referralCode: referrer?.referralCode ?? null,
    });

    await sendRegistrationEmail(email, token, updates ?? false, locale(c));

    return c.json({ user: null, verificationRequired: true }, 202);
  })

  // Login with password
  .post('/login', zValidator('json', loginSchema), async (c) => {
    const { email, password } = c.req.valid('json');
    const db = c.get('db');

    const attempt = [clientIp(c), email.toLowerCase()];
    for (const key of attempt) if (!(await failedLogins.hit(db, key))) return tooManyRequests(c);

    const user = await findUserByEmail(db, email);
    if (!user?.passwordHash || !(await Bun.password.verify(password, user.passwordHash))) {
      return c.json({ error: t(c).errors.wrongLogin }, 401);
    }
    await Promise.all(attempt.map((key) => failedLogins.undo(db, key)));
    if (user.blockedAt) return c.json({ error: t(c).errors.accountBlocked }, 403);

    await createSession(c, db, user.id);
    return c.json({ user: toUser(user) });
  })

  .post('/magic-link', zValidator('json', magicLinkSchema), async (c) => {
    const { email, next, updates, ref } = c.req.valid('json');
    const db = c.get('db');

    if (!(await mailsPerIp.hit(db, clientIp(c)))) return tooManyRequests(c);
    const user = await findUserByEmail(db, email);
    const referrer = !user && ref ? await referrerOf(db, ref) : null;
    if (!user && !(await signupOpen(db, referrer))) return c.json({ error: t(c).errors.full }, 403);
    if (user?.blockedAt) return c.json({ error: t(c).errors.accountBlocked }, 403);
    if (!(await mailsPerAddress.hit(db, email.toLowerCase()))) return tooManyRequests(c);

    const token = generateToken();
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, '0');
    const tokenHash = await hashToken(token);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 min

    await db.insert(magicLinks).values({
      email,
      token: tokenHash,
      codeHash: await hashToken(code),
      expiresAt,
      updatesOptIn: updates ?? false,
      referralCode: referrer?.referralCode ?? null,
    });

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await sendMagicLinkEmail(email, token, safeNextPath(next), updates ?? false, code, locale(c));
        break;
      } catch (err) {
        const timeout = smtpTimeout.safeParse(err).data;
        if (!timeout) throw err;
        // A socket timeout can happen after the server accepted the mail.
        if (attempt === 1 && timeout.timeoutType !== 'SOCKET_TIMEOUT') continue;
        const failure = new Error(`[Magic link] SMTP ${timeout.timeoutType}`);
        console.error(failure.message);
        captureException(failure);
        return c.json({ error: t(c).errors.loginMailTimeout }, 503);
      }
    }

    return c.json({ message: 'Magic link sent' });
  })

  .post('/verify', zValidator('json', verifyTokenSchema), async (c) => {
    const { token, password, cookie } = c.req.valid('json');
    const db = c.get('db');
    if (!(await linkChecksPerIp.hit(db, clientIp(c)))) return tooManyRequests(c);
    const tokenHash = await hashToken(token);

    return db.transaction(async (tx) => {
      const [link] = await tx
        .select()
        .from(magicLinks)
        .where(eq(magicLinks.token, tokenHash))
        .limit(1)
        .for('update');

      if (!link || link.expiresAt < new Date() || link.usedAt) {
        return c.json({ error: t(c).errors.linkUsed }, 400);
      }

      return completeLink(c, tx, link, password, cookie);
    });
  })

  .post('/code/verify', zValidator('json', verifyCodeSchema), async (c) => {
    const db = c.get('db');
    if (!(await codeChecksPerIp.hit(db, clientIp(c)))) return tooManyRequests(c);
    const { email, code } = c.req.valid('json');
    const codeHash = await hashToken(code);
    return db.transaction(async (tx) => {
      // Count each guess against every active code of this address, under row locks.
      const links = await tx.update(magicLinks)
        .set({ codeAttempts: sql`${magicLinks.codeAttempts} + 1` })
        .where(and(
          sql`lower(${magicLinks.email}) = ${email.toLowerCase()}`,
          isNotNull(magicLinks.codeHash), isNull(magicLinks.usedAt),
          gt(magicLinks.expiresAt, new Date()), lt(magicLinks.codeAttempts, 5),
        )).returning();
      const link = links.find((row) => row.codeHash === codeHash);
      if (!link) return c.json({ error: loginTexts(c.req.header('accept-language')).wrongCode }, 400);
      return completeLink(c, tx, link);
    });
  })

  // Logs out the active account; in the browser the next signed-in account takes over, with ?all every one of them
  .post('/logout', async (c) => {
    const db = c.get('db');
    const sessionToken = getCookie(c, 'session') ?? bearerToken(c);
    const parked = parkedTokens(c);
    const all = c.req.query('all') !== undefined;
    // Other sessions of the same person end too, e.g. one set aside and then signed in again
    const accounts = await signedIn(db, [sessionToken, ...parked]);
    const kept = all ? [] : accounts.filter((account) => account.token !== sessionToken);
    const ended = [sessionToken, ...parked].filter((token): token is string => !!token && !kept.some((account) => account.token === token));
    if (ended.length) {
      await db.delete(sessions).where(inArray(sessions.tokenHash, await Promise.all(ended.map(hashToken))));
    }
    const [next, ...rest] = kept;
    if (next) setSessionCookie(c, next.token);
    else deleteCookie(c, 'session');
    if (parked.length) setParkedTokens(c, rest.map((account) => account.token));
    return c.json({ message: 'Logged out', switched: !!next });
  })

  // The accounts signed in in this browser, the active one first
  .get('/accounts', async (c) => {
    const active = getCookie(c, 'session');
    const parked = parkedTokens(c);
    const accounts = await signedIn(c.get('db'), [active, ...parked]);
    const others = accounts.filter((account) => account.token !== active);
    if (others.length !== parked.length) setParkedTokens(c, others.map((account) => account.token));
    return c.json({
      accounts: accounts.map(({ userId, name, email, avatarUrl, token }) => ({ id: userId, name, email, avatarUrl, active: token === active })),
      max: MAX_ACCOUNTS,
    });
  })

  // Sets the active account aside so the login page can sign in another one
  .post('/accounts/add', async (c) => {
    const active = getCookie(c, 'session');
    const accounts = await signedIn(c.get('db'), [active, ...parkedTokens(c)]);
    if (accounts.length >= MAX_ACCOUNTS) return c.json({ error: t(c).errors.tooManyAccounts, code: 'too_many_accounts' }, 409);
    setParkedTokens(c, accounts.map((account) => account.token));
    deleteCookie(c, 'session');
    return c.json({ ok: true });
  })

  .post('/accounts/switch', zValidator('json', switchAccountSchema), async (c) => {
    const db = c.get('db');
    const { userId } = c.req.valid('json');
    const active = getCookie(c, 'session');
    const accounts = await signedIn(db, [active, ...parkedTokens(c)]);
    const target = accounts.find((account) => account.userId === userId);
    if (!target) return c.json({ error: t(c).errors.accountNotSignedIn, code: 'account_not_signed_in' }, 404);
    setSessionCookie(c, target.token);
    setParkedTokens(c, accounts.filter((account) => account !== target).map((account) => account.token));
    const [user] = await db.select(userColumns).from(users).where(eq(users.id, target.userId)).limit(1);
    return c.json({ user: toUser(user) });
  })

  .get('/me', async (c) => {
    const sessionToken = getCookie(c, 'session') ?? bearerToken(c);
    if (!sessionToken) {
      return c.json({ user: null });
    }

    const db = c.get('db');
    const tokenHash = await hashToken(sessionToken);

    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, tokenHash))
      .limit(1);

    if (!session || session.expiresAt < new Date()) {
      return c.json({ user: null });
    }

    const [user] = await db
      .select(userColumns)
      .from(users)
      .where(and(eq(users.id, session.userId), isNull(users.blockedAt)))
      .limit(1);
    if (!user) return c.json({ user: null });

    await renewSession(c, db, session, sessionToken);
    await markSeen(db, user.id);
    // The web asks on every start and after the language switch, so sessions from before keep up too.
    // Only browser sessions count, CLI and plugin use a bearer token.
    const locale = getCookie(c, 'session') ? statedLocale(c) : null;
    if (locale && locale !== user.locale) await db.update(users).set({ locale }).where(eq(users.id, user.id));
    return c.json({ user: toUser(user) });
  })

  .patch('/me', requireAuth, zValidator('json', updateMeSchema), async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');

    const { name, versionMails, updates } = c.req.valid('json');

    const [user] = await db
      .update(users)
      .set({
        name,
        versionMails,
        ...(updates !== undefined && { updatesConsentAt: updates ? consentNow : null }),
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning(userColumns);

    return c.json({ user: toUser(user) });
  });
