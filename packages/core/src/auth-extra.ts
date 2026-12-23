/**
 * Second factors, and what follows a first step.
 *
 *   TOTP        RFC 6238 over node:crypto (HMAC-SHA1, 30 s steps, ±1 step, a step is never accepted twice), ten
 *               single-use recovery codes kept as hashes. The secret lives in users.totp_secret, never in the
 *               user's data (which is what the API returns).
 *   Passkeys    WebAuthn via @simplewebauthn/server: a second factor after the password, and a sign-in of their
 *               own (discoverable credentials). rpID and origin come from public_url.
 *   Providers   a sign-in through a provider (sso-routes.ts) passes its first step there and comes here for Vigil's
 *               second one (`firstStepPassed`), so a provider never weakens it; the one exception is the security
 *               policy's `trust_provider_mfa`: an OIDC sign-in whose ID token's `amr` says the provider asked for a
 *               second factor (mfa, otp, hwk, swk) counts as two-step, for that session. Nobody chooses this for
 *               themselves.
 *
 * A password sign-in that needs a second factor gets a ticket (5 min, single use, 5 tries); the second step
 * trades it for a session. Wrong answers also count per account in the database (lockout.ts: 8, or the policy's
 * count when that is more, then a lock that doubles), so signing in again for a fresh ticket does not buy fresh
 * guesses and a restart forgets none. Challenges and used tickets are kept in memory: they live for minutes.
 */
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { credentialCounts } from '@vigil/shared';
import type { CredentialKind, ResourceTarget, User } from '@vigil/shared';
import type { ApiContext } from './api.ts';
import { core } from './core.ts';
import { identitiesOf, requirePasswordSignIn } from './sign-in.ts';
import { json } from './db.ts';
import { authenticate, issueSession, reissueSession, sessionBefore, sessionIdOfRequest } from './server.ts';
import { audit } from './audit.ts';
import { recordWrite } from './updates.ts';
import {
  directoryRefused,
  getUser,
  getUserRow,
  hashSecret,
  HttpError,
  revokeAllSessions,
  signToken,
  storedData,
  updateStored,
  FRESH_SIGN_IN_MS,
  secondStepRule,
  twoStepStatusOf,
  sessionIdOf,
  signedInJustNow,
  verifyPassword,
  verifyToken,
  type StoredUser,
} from './users.ts';
import { directoryConfirm, directoryStillAllows, DirectoryUnreachable, isLdapUser, ldapOn } from './ldap.ts';
import { openValue, sealValue, totpPurpose } from './at-rest.ts';
import { storedOpens } from './vault.ts';
import { refuseLimitedKey } from './key-scope.ts';
import { failed, lockedSeconds, passed, secondFactorKey, throttle } from './lockout.ts';
import { securityPolicy } from './policy.ts';
import { noteLocked } from './auth-routes.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const MFA_COOKIE = 'vigil_mfa';

// ================================================================== the login hook

/**
 * Which second factors the account must pass after its password ("totp", "passkey": a passkey or a security key).
 * Called by the password sign-in once the password is right; when nothing more is needed the sign-in is complete, so
 * it is noted.
 */
export function secondFactorRequired(user_id: string): string[] {
  const row = getUserRow(user_id);
  const user = getUser(user_id);
  if (!row || !user) return [];
  const d = json<Partial<StoredUser>>(row.data, {});
  // what a sign-in asks of this person today, from the one answer every page reads too (users.ts `twoStepStatusOf`)
  const status = twoStepStatusOf(user);
  const app = !!(d.totp_enabled && row.totp_secret);
  const out: string[] = [];
  if (app && status.asks.includes('totp')) out.push('totp');
  if (status.asks.some((s) => s !== 'totp')) out.push('passkey');
  // the policy asks this person for their key, and they have one: the page is told only what will be taken, a
  // credential that counts, and a recovery code when they have any left (their codes come with the authenticator)
  if (status.only_key && app && d.recovery_codes?.length) out.push('recovery_code');
  if (!out.length) noteSignIn(user_id);
  return out;
}

/**
 * The security policy's "what counts", held at sign-in (shared `signInTakesOnlyTheKey`, the rule that decides
 * enrolment too): for someone the policy names who has a credential that meets it, a code from an authenticator app is
 * no second step, and neither is a credential that does not count (a synced passkey where a key bound to one device
 * is asked). Refused with words that say what is asked and that a recovery code works when the key is lost; in the
 * audit log as denied. It is no wrong guess (nothing secret was looked at), so it counts against nobody.
 */
function refuseUnlessItCounts(user: User, given: 'code' | { device_type?: string }, how: { method: string; second?: boolean }) {
  const rule = secondStepRule(user);
  if (!rule.only_key) return;
  if (given !== 'code' && credentialCounts(given, rule.counts)) return;
  const e = new HttpError(403, {
    code:
      given !== 'code'
        ? 'err.authExtra.policyAsksNotASyncedPasskey'
        : rule.counts === 'device_bound'
          ? 'err.authExtra.policyAsksForYourDeviceKey'
          : 'err.authExtra.policyAsksForYourKey',
  });
  if (how.second)
    audit({
      action: 'auth.second_factor.failed',
      outcome: 'denied',
      actor: null,
      target: { type: 'User', id: user.id, name: user.username },
      reason: e,
      details: { method: how.method, second_factor: given === 'code' ? 'totp' : 'passkey', policy: rule.counts },
    });
  throw e;
}

/** When the user last signed in (any way), for the users table. */
export function lastSignIn(user_id: string): number | undefined {
  return core.db.kvGet<number>(`last_login:${user_id}`);
}
function noteSignIn(user_id: string) {
  core.db.kvSet(`last_login:${user_id}`, Date.now());
}

/** A sign-in is complete: the session, and its record. `method` is how they proved who they are, `second_factor` what they added. */
function signIn(c: Context, user: User, how: { method: string; second_factor?: string }) {
  const fresh = getUser(user.id);
  try {
    if (!fresh?.enabled) throw new HttpError(403, { code: 'err.authRoutes.thisAccountIsNotEnabledAsk' });
    // a directory user the directory no longer lets in (ldap.ts) has no session, whatever the way in
    if (directoryRefused(fresh)) throw new HttpError(403, { code: 'err.authExtra.theDirectoryNoLongerLetsThis' });
  } catch (e) {
    audit({
      action: 'auth.sign_in.failed',
      outcome: 'denied',
      actor: null,
      target: { type: 'User', id: user.id, name: user.username },
      reason: e,
      details: { method: how.method },
    });
    // said here: a provider's callback that hands this on does not say it again
    (e as { audited?: boolean }).audited = true;
    throw e;
  }
  noteSignIn(user.id);
  issueSession(c, fresh, { ...how, sign_in: true });
  return fresh;
}

// ================================================================== TOTP

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
/** RFC 4226 HOTP, six digits. */
export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const off = h[h.length - 1] & 0xf;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
export const totpStep = (t = Date.now()) => Math.floor(t / 30_000);
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
/** The step a code belongs to, within one step either side of now, or null. */
function totpMatch(secretB32: string, code: string, at = Date.now()): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const secret = base32Decode(secretB32);
  const now = totpStep(at);
  for (const s of [now, now - 1, now + 1]) if (same(hotp(secret, s), c)) return s;
  return null;
}
/** A code is good once: the step must be newer than the last one accepted for this user. */
function useTotp(user_id: string, secret: string, code: string): boolean {
  const step = totpMatch(secret, code);
  if (step === null) return false;
  const last = core.db.kvGet<number>(`totp_step:${user_id}`) ?? -1;
  if (step <= last) return false;
  core.db.kvSet(`totp_step:${user_id}`, step);
  return true;
}

const normCode = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function newRecoveryCodes(): { plain: string[]; hashed: string[] } {
  const alpha = 'abcdefghjkmnpqrstuvwxyz23456789';
  const plain = Array.from({ length: 10 }, () => {
    const s = Array.from({ length: 10 }, () => alpha[randomInt(alpha.length)]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
  return { plain, hashed: plain.map((p) => hashSecret(`recovery:${normCode(p)}`)) };
}
/** Spend a recovery code: true once per code. */
function useRecoveryCode(user_id: string, code: string): boolean {
  const n = normCode(code);
  if (n.length !== 10) return false;
  const h = hashSecret(`recovery:${n}`);
  const d = storedData(user_id);
  const i = (d.recovery_codes ?? []).findIndex((x) => same(x, h));
  if (i < 0) return false;
  updateStored(user_id, (s) => (s.recovery_codes = (s.recovery_codes ?? []).filter((_, j) => j !== i)));
  return true;
}
/** A TOTP code or a recovery code. */
function secondFactorCode(user_id: string, code: string): boolean {
  const row = getUserRow(user_id);
  if (!row?.totp_secret) return false;
  const c = code.trim();
  // kept sealed (at-rest.ts); opened for this check only
  if (/^\d{3}\s?\d{3}$/.test(c))
    return (
      storedOpens(row.totp_secret, totpPurpose(user_id)) &&
      useTotp(user_id, openValue(row.totp_secret, totpPurpose(user_id)), c.replace(/\s/g, ''))
    );
  return useRecoveryCode(user_id, c);
}
/**
 * Why a code was refused. Where Core cannot open the account's authenticator (a backup restored without its vault key)
 * no code is ever right: the person is told that, and what to do, not to try again.
 */
function codeRefused(user: User): { code: string; params?: Record<string, string> } {
  const sealed = getUserRow(user.id)?.totp_secret;
  if (!sealed || storedOpens(sealed, totpPurpose(user.id))) return { code: 'err.authExtra.thatCodeIsNotRight' };
  return { code: 'err.authExtra.authenticatorKeyIsGone', params: { username: user.username } };
}

/**
 * For an account with nothing to type (no password, no code: it signs in through a provider, or with a passkey
 * alone), the proof that it is still the account holder is the sign-in itself: `session` must be a live session of
 * theirs whose sign-in is at most ten minutes old (users.ts `signedInJustNow`, from the session's row). Otherwise the
 * change is refused, and the page offers to sign in again. An API key is no session, so it never passes here; nor
 * does a session alone, however old.
 */
function requireRecentSignIn(user: User, session: string | undefined) {
  if (signedInJustNow(session, user.id)) return;
  throw new HttpError(403, { code: 'err.authExtra.signInAgainFirst', params: { minutes: FRESH_SIGN_IN_MS / 60_000 } });
}

/**
 * Proves it is still the account holder: the password, or a code. A directory user's password is their directory
 * password, checked by a bind: they always have one. An account with neither proves it
 * with a sign-in of the last ten minutes (`requireRecentSignIn`): `session` is the id of the session the request is
 * signed in with (server.ts `sessionIdOfRequest`, or `sessionIdOf(ctx.credential)` for an API call).
 */
export async function reauth(user: User, p: { password?: string; code?: string; assertion?: unknown }, o: { session?: string } = {}) {
  const row = getUserRow(user.id)!;
  const directory = isLdapUser(user);
  // a touch of one of the account's own passkeys or security keys is a proof for anyone who has one: the answer to a
  // challenge Core made for this person and this purpose (`/proof/options`), good once. Someone who signs in through
  // a provider or the directory and has a key need not sign out and in again. A wrong one counts as a wrong code does.
  if (p.assertion !== undefined && p.assertion !== null) {
    accountLocked(user.id);
    try {
      await verifyAssertion(user, p.assertion, 'proof');
    } catch (e) {
      accountFailed(user.id);
      // (403, never 401: the browser reads 401 as "signed out")
      throw new HttpError(403, { code: 'err.authExtra.thatKeyDidNotProveIt', params: { error: (e as Error).message } });
    }
    passed(secondFactorKey(user.id));
    return;
  }
  if (!row.password_hash && !row.totp_secret && !directory) return requireRecentSignIn(user, o.session);
  // a session alone does not buy unlimited guesses at the password or codes
  accountLocked(user.id);
  if (p.password && row.password_hash) {
    const right = await verifyPassword(p.password, row.password_hash);
    // asked again after the check (it ran off Core's thread): tries sent together are not each a guess
    accountLocked(user.id);
    if (right) return;
  }
  if (p.code && secondFactorCode(user.id, p.code)) return;
  if (directory && p.password) {
    try {
      if (await directoryConfirm(user, p.password)) return;
    } catch (e) {
      if (e instanceof DirectoryUnreachable)
        throw new HttpError(
          503,
          row.totp_secret
            ? { code: 'err.authExtra.theDirectoryCannotBeAskedNow2' }
            : { code: 'err.authExtra.theDirectoryCannotBeAskedNow' },
        );
      throw e;
    }
  }
  accountFailed(user.id);
  // a wrong secret from someone who is signed in is a refusal (403), never 401: the browser reads 401 as "signed out"
  throw new HttpError(
    403,
    // named for what was sent: a code alone is a wrong code, also on an account with a password
    (p.password || !p.code) && (row.password_hash || directory) ? { code: 'err.authExtra.thatPasswordIsNotRight' } : codeRefused(user),
  );
}

/**
 * The proof an execution asks of whoever runs it (`proof` in EXECUTIONS: restoring Core's database), given as the
 * call is made: the password or a code among its params, as `reauth` takes them. An account with neither proves it
 * with a sign-in of the last ten minutes, which only a session can show: with an API key it is told where to go. A
 * call with nothing to check is told what to send, and counts as no wrong try.
 */
export async function proveItIsYou(name: string, p: ProofParams, ctx: ApiContext) {
  const user = getUser(ctx.user.id);
  if (!user || user.service_user) throw new HttpError(403, { code: 'err.api.proofOnlyDirect', params: { name } });
  await proofOfCall(user, p, ctx, {
    nothing: () => new HttpError(403, { code: 'err.authExtra.proofWanted', params: { name } }),
    noSession: () => new HttpError(403, { code: 'err.authExtra.proofNeedsSignIn', params: { name, minutes: FRESH_SIGN_IN_MS / 60_000 } }),
  });
}
/** the params of an API call that carry its person's proof */
type ProofParams = { password?: unknown; code?: unknown; assertion?: unknown };
/**
 * One proof for every API call that asks its person to confirm it is them as it is made (`reauth`, the same as the
 * routes that change how an account signs in): the password, or a code, or a touch of one of their own passkeys or
 * security keys (`assertion`, the answer to `/auth/proof/options`); an account with no password and no code, a
 * sign-in of the last ten minutes, which only a session can show. A call that brought nothing to check is told so
 * (`nothing`), and is no wrong try.
 */
async function proofOfCall(user: User, p: ProofParams, ctx: ApiContext, says: { nothing: () => HttpError; noSession?: () => HttpError }) {
  const session = ctx.credential?.startsWith('key:') ? undefined : sessionIdOf(ctx.credential);
  const password = typeof p.password === 'string' && p.password ? p.password : undefined;
  const code = typeof p.code === 'string' && p.code ? p.code : undefined;
  // a touch of the person's passkey or security key, from the page that asked
  const assertion = p.assertion && typeof p.assertion === 'object' ? p.assertion : undefined;
  if (assertion) return reauth(user, { assertion }, { session });
  if (hasReauthSecret(user)) {
    if (!password && !code) throw says.nothing();
  } else if (!session && says.noSession) throw says.noSession();
  await reauth(user, { password, code }, { session });
}
/**
 * The proof a write asks of its person as they make it. As everywhere else it is any one of what the account has
 * (`proofOfCall`). `strong: true` is for the two acts that put everything else aside, opening a break-glass window and
 * handing the super admin role on: those ask for everything the account has (`strongProof`).
 */
export async function confirmItIsYou(p: ProofParams, ctx: ApiContext, o: { strong?: boolean } = {}) {
  const user = getUser(ctx.user.id);
  if (!user || user.service_user) throw new HttpError(403, { code: 'err.authExtra.confirmItIsYouFirst' });
  if (o.strong) return strongProof(user, p, ctx);
  await proofOfCall(user, p, ctx, { nothing: () => new HttpError(403, { code: 'err.authExtra.confirmItIsYouFirst' }) });
}

/** what the strong proof asks of an account: the fields its dialog shows, and what `strongProof` then checks */
export type StrongProofAsks = {
  /** its password (a directory account's is the directory's) */
  password: boolean;
  /** a code from its authenticator app is a second step for it */
  code: boolean;
  /** a touch of one of its own passkeys or security keys is */
  key: boolean;
  /** it has none of them: its sign-in of the last ten minutes is the proof */
  recent: boolean;
};
/**
 * What break-glass and the super admin handover ask of this account. Where the security policy's "what counts" names
 * the person and they have a key that meets it, the second step is that key, by the rule the sign-in follows
 * (`secondStepRule`): a code from their app is no second step here either, and neither is a key that does not count.
 */
export function strongProofAsks(user: User): StrongProofAsks {
  const row = getUserRow(user.id);
  const rule = secondStepRule(user);
  const password = !!row?.password_hash || isLdapUser(user);
  const code = !rule.only_key && !!(row?.totp_secret && user.totp_enabled);
  const key = credentialsOf(user.id).some((w) => !rule.only_key || credentialCounts(w, rule.counts));
  return { password, code, key, recent: !password && !code && !key };
}
/**
 * The proof of the two highest-stakes acts in Vigil: a break-glass window lets one admin act without anyone's
 * approval, and the super admin role is the one account nobody else can take anything from. Every other proof takes
 * any one of what the account has, because it guards a change a second person or a later look can still catch. These
 * two have no second person, so one stolen thing (a password read over a shoulder, an unlocked phone, a session left
 * open) must not be enough: they ask for everything the account has, at the moment of the act.
 *
 *   a password and a second step   both: the password, and a code from the app or a touch of its own key
 *   a password, no second step     the password
 *   a second step, no password     that second step
 *   neither                        the sign-in of the last ten minutes
 *
 * A recovery code is never taken here: someone down to recovery codes has lost their second step, and that is not
 * the account to open break-glass or hand the role on with. What is missing is said before anything is looked at, so
 * it is no wrong try; what is given is then checked, each counted when wrong.
 */
async function strongProof(user: User, p: ProofParams, ctx: ApiContext) {
  const session = ctx.credential?.startsWith('key:') ? undefined : sessionIdOf(ctx.credential);
  const asks = strongProofAsks(user);
  if (asks.recent) return requireRecentSignIn(user, session);
  const refuse = (code: string) => new HttpError(403, { code });
  const password = asks.password && typeof p.password === 'string' && p.password ? p.password : undefined;
  const assertion = asks.key && p.assertion && typeof p.assertion === 'object' ? (p.assertion as { id?: unknown }) : undefined;
  const typed = typeof p.code === 'string' ? p.code.trim() : '';
  if (typed && !assertion) {
    if (!/^\d{3}\s?\d{3}$/.test(typed)) throw refuse('err.authExtra.strongTakesNoRecoveryCode');
    if (!asks.code && secondStepRule(user).only_key) throw refuse('err.authExtra.strongPolicyAsksForYourKey');
  }
  const code = asks.code && typed ? typed : undefined;
  const second = assertion ?? code;
  if (!password && !second) throw refuse('err.authExtra.confirmItIsYouFirst');
  if (asks.password && !password) throw refuse('err.authExtra.strongNeedsYourPasswordToo');
  if ((asks.code || asks.key) && !second)
    throw refuse(
      asks.code && asks.key
        ? 'err.authExtra.strongNeedsACodeOrYourKeyToo'
        : asks.code
          ? 'err.authExtra.strongNeedsACodeToo'
          : 'err.authExtra.strongNeedsYourKeyToo',
    );
  if (assertion) {
    // the key the policy asks for, not another of the account's (a synced passkey where one bound to a device counts)
    const rule = secondStepRule(user);
    const given = credentialsOf(user.id).find((w) => w.id === assertion.id);
    if (rule.only_key && given && !credentialCounts(given, rule.counts)) throw refuse('err.authExtra.strongPolicyAsksNotASyncedPasskey');
  }
  if (password) await reauth(user, { password }, { session });
  if (assertion) await reauth(user, { assertion }, { session });
  else if (code) {
    accountLocked(user.id);
    if (!secondFactorCode(user.id, code)) {
      accountFailed(user.id);
      throw new HttpError(403, codeRefused(user));
    }
  }
}

/**
 * How the account signs in changed: every other session ends, this one carries on with a fresh cookie (signed in as
 * before, and since when it was before: the new session is not a new sign-in).
 */
function restartSessions(c: Context, user: User) {
  const before = sessionBefore(c, user);
  revokeAllSessions(user.id, { by: user });
  const fresh = getUser(user.id);
  if (fresh) reissueSession(c, fresh, before);
}

const otpauthUri = (secret: string, username: string) => {
  const issuer = core.config.title || 'Vigil';
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${username}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
};

// ================================================================== tickets and challenges

const usedTickets = new Map<string, number>();
/** A ticket's own wrong answers, counted with the account's in the database (lockout.ts): five end the ticket, a restart too. */
const ticketTriesKey = (key: string) => `ticket:${key}`;
const TICKET_TRIES = 5;
/**
 * Wrong second-factor answers per account, across tickets and restarts (lockout.ts): a fresh ticket does not buy fresh
 * guesses. Eight, or the policy's count of wrong tries when that is more (a code is mistyped more often than a password).
 */
const ACCOUNT_FAILS_BEFORE_LOCK = 8;
function accountLocked(user_id: string) {
  throttle(secondFactorKey(user_id), 'err.authExtra.tooManyWrongCodesTryAgain');
}
function accountFailed(user_id: string) {
  const seconds = failed(secondFactorKey(user_id), { threshold: Math.max(securityPolicy().lockout.attempts, ACCOUNT_FAILS_BEFORE_LOCK) });
  if (seconds) noteLocked({ found: getUser(user_id), scope: 'second_factor', seconds });
}
/**
 * The WebAuthn challenges Core handed out and has not seen answered: each for one purpose (adding a credential, the
 * second step of a sign-in, a passkey's sign-in, a proof that it is still the account's person), for one person where
 * the purpose has one, good once and for five minutes. `kind` is what a registration's credential is added as.
 */
type ChallengePurpose = 'register' | 'mfa' | 'login' | 'proof';
const challenges = new Map<string, { purpose: ChallengePurpose; user_id?: string; kind?: CredentialKind; exp: number }>();
function sweep() {
  const now = Date.now();
  for (const [k, exp] of usedTickets) if (exp < now) usedTickets.delete(k);
  for (const [k, v] of challenges) if (v.exp < now) challenges.delete(k);
  for (const [k, v] of pendingGroups) if (v.exp < now) pendingGroups.delete(k);
}

interface Ticket {
  user: User;
  key: string;
  exp: number;
  /** how the first step was passed (password | ldap | oidc:<provider> | oauth2:<provider>): the session says so */
  method: string;
}
function readTicket(c: Context, given?: string): Ticket {
  sweep();
  const t = given || getCookie(c, MFA_COOKIE);
  const p = t ? verifyToken<{ sub: string; kind?: string; m?: string }>(t) : null;
  if (!t || !p || p.kind !== 'mfa') throw new HttpError(401, { code: 'err.authExtra.thatSignInTookTooLong' });
  const key = createHash('sha256').update(t).digest('base64url');
  if (usedTickets.has(key) || lockedSeconds(ticketTriesKey(key)))
    throw new HttpError(401, { code: 'err.authExtra.thatSignInWasAlreadyUsed' });
  const user = getUser(p.sub);
  if (!user?.enabled) throw new HttpError(403, { code: 'err.authRoutes.thisAccountIsNotEnabledAsk' });
  accountLocked(user.id);
  return { user, key, exp: p.exp * 1000, method: typeof p.m === 'string' ? p.m : 'password' };
}
function ticketFailed(t: Ticket, why: HttpError, factor: 'totp' | 'passkey'): never {
  audit({
    action: 'auth.second_factor.failed',
    outcome: 'failure',
    actor: null,
    target: { type: 'User', id: t.user.id, name: t.user.username },
    details: { method: t.method, second_factor: factor },
  });
  accountFailed(t.user.id);
  if (failed(ticketTriesKey(t.key), { threshold: TICKET_TRIES })) {
    usedTickets.set(t.key, t.exp);
    throw new HttpError(401, { code: 'err.authExtra.thatWasTheFifthTry' });
  }
  throw why;
}
function ticketDone(c: Context, t: Ticket, second_factor: string) {
  usedTickets.set(t.key, t.exp);
  passed(ticketTriesKey(t.key));
  passed(secondFactorKey(t.user.id));
  deleteCookie(c, MFA_COOKIE, { path: '/' });
  // the directory's groups take effect once the second factor is passed, not before
  const g = pendingGroups.get(t.key);
  pendingGroups.delete(t.key);
  if (g && g.user_id === t.user.id && g.exp > Date.now()) g.apply();
  return signIn(c, t.user, { method: t.method, second_factor });
}
/**
 * What a sign-in sets from the directory's groups, kept by its ticket's key until its
 * second factor is passed (5 min).
 */
const pendingGroups = new Map<string, { user_id: string; apply: () => void; exp: number }>();
const ticketKey = (token: string) => createHash('sha256').update(token).digest('base64url');
/** A password sign-in's group changes (the directory's), held until the ticket's second factor is passed. */
export function holdUntilSecondFactor(ticket: string, user_id: string, apply: () => void) {
  pendingGroups.set(ticketKey(ticket), { user_id, apply, exp: Date.now() + 300_000 });
}

// ================================================================== passkeys

function rp() {
  const u = new URL(core.config.public_url);
  return { rpID: u.hostname, origin: u.origin, rpName: core.config.title || 'Vigil' };
}
/**
 * The origins a passkey ceremony may come from: public_url's, and those an operator lists in VIGIL_ALLOWED_ORIGINS
 * on the same host (a dev server in front of Core). Never the request's own Origin header.
 */
function origins(): string[] {
  const out = [rp().origin];
  for (const o of (process.env.VIGIL_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)) {
    try {
      if (new URL(o).hostname === rp().rpID && !out.includes(new URL(o).origin)) out.push(new URL(o).origin);
    } catch {
      // an origin that is not a URL is not one to allow
    }
  }
  return out;
}
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
/**
 * Spends a challenge: true once, for the purpose and the person it was made for. `taken` is handed what was kept
 * with it (a registration's kind).
 */
function takeChallenge(purpose: ChallengePurpose, user_id?: string, taken?: (e: { kind?: CredentialKind }) => void) {
  return (ch: string) => {
    const e = challenges.get(ch);
    if (!e || e.purpose !== purpose || e.exp < Date.now() || (user_id && e.user_id !== user_id)) return false;
    challenges.delete(ch);
    taken?.(e);
    return true;
  };
}
/** A credential that signs in on its own: a passkey (a row from before kinds were kept is one). A security key never does. */
const signsInAlone = (w: { kind?: CredentialKind }) => w.kind !== 'security_key';
function credentialsOf(user_id: string) {
  return storedData(user_id).webauthn ?? [];
}
function userByCredential(id: string): User | undefined {
  const r = core.db.get<{ id: string }>(
    `SELECT u.id AS id FROM users u, json_each(u.data, '$.webauthn') w WHERE json_extract(w.value, '$.id') = ?`,
    id,
  );
  return r ? getUser(r.id) : undefined;
}

async function verifyAssertion(user: User, response: any, purpose: 'mfa' | 'login' | 'proof') {
  const cred = credentialsOf(user.id).find((w) => w.id === response?.id);
  if (!cred) throw new HttpError(401, { code: 'err.authExtra.thatPasskeyIsNotOnThis' });
  // a security key is the second step after a password (or a proof): it never signs anyone in by itself, whatever the
  // key can do (one with a PIN that kept a credential on itself would otherwise pass as a passkey)
  if (purpose === 'login' && !signsInAlone(cred)) throw new HttpError(401, { code: 'err.authExtra.aSecurityKeyIsASecondStep' });
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response,
      // a second step's and a proof's challenge is the person's own; a passkey sign-in's names nobody until it is answered
      expectedChallenge: takeChallenge(purpose, purpose === 'login' ? undefined : user.id),
      expectedOrigin: origins(),
      expectedRPID: rp().rpID,
      credential: {
        id: cred.id,
        publicKey: new Uint8Array(Buffer.from(cred.public_key, 'base64url')),
        counter: cred.counter,
        transports: cred.transports as never,
      },
      // a passkey alone signs in only with the device's own check (PIN, fingerprint, face): a stolen key is not enough
      requireUserVerification: purpose === 'login',
    });
  } catch (e) {
    throw new HttpError(401, { code: 'err.authExtra.thePasskeyDidNotCheckOut', params: { error: (e as Error).message } });
  }
  if (!v.verified) throw new HttpError(401, { code: 'err.authExtra.thePasskeyDidNotCheckOut2' });
  updateStored(user.id, (d) => {
    const w = d.webauthn?.find((x) => x.id === cred.id);
    if (w) {
      w.counter = v.authenticationInfo.newCounter;
      (w as { last_used_at?: number }).last_used_at = Date.now();
    }
  });
}

// ================================================================== after a first step that was not a password
/**
 * A sign-in whose first step is done elsewhere (a sign-in provider, sso-routes.ts): Vigil's own second step when the
 * account has one, else the session. `provider_mfa` says the security policy takes the provider's word for a second
 * factor and the provider gave it (`two_step.trust_provider_mfa` and the ID token's `amr`: sign-in.ts
 * `providerSecondStepTrusted`): the session then says its second step was the provider's. That is the organisation's
 * choice, never the person's. Answers where the browser goes next.
 */
export function firstStepPassed(c: Context, user: User, method: string, o: { provider_mfa?: boolean; next?: string } = {}): string {
  const second = o.provider_mfa ? [] : secondFactorRequired(user.id);
  if (second.length) {
    const ticket = signToken({ sub: user.id, kind: 'mfa', m: method, jti: randomBytes(12).toString('base64url') }, 300);
    setCookie(c, MFA_COOKIE, ticket, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: core.config.public_url.startsWith('https://'),
      path: '/',
      maxAge: 300,
    });
    return `/?second_factor=${second.join(',')}`;
  }
  signIn(c, user, { method, ...(o.provider_mfa ? { second_factor: 'provider' } : {}) });
  return o.next || '/';
}

/**
 * Proves a password change is its person's: the current password, asked with the wrong ones counted. For the web's
 * route and the API's call alike.
 */
export async function provePasswordChange(
  user: User,
  p: { current?: string; code?: string; assertion?: unknown },
  o: { session?: string },
): Promise<void> {
  const row = getUserRow(user.id);
  const target = { type: 'User', id: user.id, name: user.username };
  // a first password is a new way in: a session alone never sets one. The code or the key the account has proves it, or a
  // sign-in of the last minutes for an account with neither
  if (!row?.password_hash) {
    try {
      return await reauth(user, { code: p.code, assertion: p.assertion }, o);
    } catch (reason) {
      audit({ action: 'auth.password.changed', outcome: 'denied', actor: user, target, reason });
      throw reason;
    }
  }
  const key = `pw:${user.id}`;
  throttle(key);
  const right = await verifyPassword(p.current ?? '', row.password_hash);
  // asked again after the check (it ran off Core's thread): tries sent together are not each a guess
  throttle(key);
  if (!right) {
    failed(key);
    const reason = new HttpError(403, { code: 'err.authRoutes.theCurrentPasswordIsNotRight' });
    audit({ action: 'auth.password.changed', outcome: 'failure', actor: user, target, reason });
    throw reason;
  }
  passed(key);
}

/** Whether `reauth` asks this account for anything (a password, a code, or its directory password). */
export function hasReauthSecret(user: User): boolean {
  const row = getUserRow(user.id);
  return !!row?.password_hash || !!row?.totp_secret || isLdapUser(user);
}
/** How many passkeys the account has that sign in on their own (a security key is a second step, never a way in). */
export const passkeyCount = (user_id: string) => credentialsOf(user_id).filter(signsInAlone).length;

// ================================================================== routes

export function extraAuthRoutes() {
  const r = new Hono();
  const body = async <T>(c: Context) => (await c.req.json().catch(() => ({}))) as T;
  /**
   * The person a route about their own sign-in acts for. `enrol` is for the routes that set a second factor up: they
   * also answer a session that may do nothing else yet (the policy asks its person for two-step sign-in).
   */
  const me = (c: Context, o: { enrol?: boolean } = {}) => {
    const u = authenticate(c, { restricted: o.enrol === true });
    if (!u) throw new HttpError(401, { code: 'err.authRoutes.signInFirst' });
    if (u.service_user) throw new HttpError(403, { code: 'err.authExtra.serviceUsersHaveNoSignIn' });
    refuseLimitedKey(u, 'it cannot change how its person signs in');
    return u;
  };

  // ---------------------------------------------------------------- second step of a password sign-in
  r.post('/mfa/totp', async (c) => {
    const p = await body<{ ticket?: string; code?: string }>(c);
    const t = readTicket(c, p.ticket);
    // a code from the app where the policy asks this person for their key: refused before it is looked at (a recovery
    // code, which is no six digits, goes on: it always works, once, counted and audited as before)
    if (/^\d{3}\s?\d{3}$/.test((p.code ?? '').trim())) refuseUnlessItCounts(t.user, 'code', { method: t.method, second: true });
    if (!p.code || !secondFactorCode(t.user.id, p.code)) ticketFailed(t, new HttpError(401, codeRefused(t.user)), 'totp');
    return c.json({ user: ticketDone(c, t, /^\d{3}\s?\d{3}$/.test(p.code!.trim()) ? 'totp' : 'recovery_code') });
  });
  r.post('/mfa/passkey/options', async (c) => {
    const p = await body<{ ticket?: string }>(c);
    const t = readTicket(c, p.ticket);
    // where the policy asks this person for their key, the browser is offered only the credentials that count
    const rule = secondStepRule(t.user);
    const creds = credentialsOf(t.user.id).filter((w) => !rule.only_key || credentialCounts(w, rule.counts));
    if (!creds.length) throw new HttpError(400, { code: 'err.authExtra.thisAccountHasNoPasskey' });
    const options = await generateAuthenticationOptions({
      rpID: rp().rpID,
      allowCredentials: creds.map((w) => ({ id: w.id, transports: w.transports })),
      userVerification: 'preferred',
    });
    challenges.set(options.challenge, { purpose: 'mfa', user_id: t.user.id, exp: Date.now() + 300_000 });
    return c.json(options);
  });
  r.post('/mfa/passkey', async (c) => {
    const p = await body<{ ticket?: string; response?: any }>(c);
    const t = readTicket(c, p.ticket);
    const given = credentialsOf(t.user.id).find((w) => w.id === p.response?.id);
    if (given) refuseUnlessItCounts(t.user, given, { method: t.method, second: true });
    try {
      await verifyAssertion(t.user, p.response, 'mfa');
    } catch (e) {
      ticketFailed(t, e instanceof HttpError ? e : new HttpError(401, { code: 'err.authExtra.thePasskeyDidNotCheckOut2' }), 'passkey');
    }
    return c.json({ user: ticketDone(c, t, 'passkey') });
  });

  // ---------------------------------------------------------------- passwordless: a passkey alone
  r.post('/passkey/options', async (c) => {
    // a passkey alone is Vigil's own sign-in: it goes with password sign-in (as a second step it stays)
    requirePasswordSignIn();
    sweep();
    const options = await generateAuthenticationOptions({ rpID: rp().rpID, userVerification: 'required' });
    challenges.set(options.challenge, { purpose: 'login', exp: Date.now() + 300_000 });
    return c.json(options);
  });
  r.post('/passkey/login', async (c) => {
    const p = await body<{ response?: any }>(c);
    const user = p.response?.id ? userByCredential(p.response.id) : undefined;
    try {
      requirePasswordSignIn();
      if (!user) throw new HttpError(401, { code: 'err.authExtra.thatPasskeyIsNotKnownHere' });
      const handle = p.response?.response?.userHandle;
      if (handle && handle !== b64u(Buffer.from(user.id)))
        throw new HttpError(401, { code: 'err.authExtra.thatPasskeyBelongsToSomeoneElse' });
      if (!user.enabled) throw new HttpError(403, { code: 'err.authRoutes.thisAccountIsNotEnabledYet' });
      // the same rule as the second step: a passkey that does not count (a synced one, where the policy asks this
      // person for a key bound to one device and they have one) does not sign in on its own either
      const given = credentialsOf(user.id).find((w) => w.id === p.response?.id);
      if (given && signsInAlone(given)) refuseUnlessItCounts(user, given, { method: 'passkey' });
      await verifyAssertion(user, p.response, 'login');
      // a directory user's passkey: the directory is asked first (it may have disabled them since the last check)
      await directoryStillAllows(user);
    } catch (e) {
      const status = (e as { status?: number }).status;
      audit({
        action: 'auth.sign_in.failed',
        outcome: status === 401 ? 'failure' : 'denied',
        actor: null,
        target: user ? { type: 'User', id: user.id, name: user.username } : undefined,
        reason: e,
        details: { method: 'passkey' },
      });
      throw e;
    }
    return c.json({ user: signIn(c, user!, { method: 'passkey' }) });
  });

  // ---------------------------------------------------------------- your two-step sign-in
  r.post('/totp/enroll', async (c) => {
    const u = me(c, { enrol: true });
    if (getUserRow(u.id)?.totp_secret && storedData(u.id).totp_enabled)
      throw new HttpError(409, { code: 'err.authExtra.twoStepSignInIsAlready' });
    await reauth(u, await body(c), { session: sessionIdOfRequest(c) });
    const secret = base32Encode(randomBytes(20));
    core.db.kvSet(`totp_pending:${u.id}`, { secret: sealValue(secret, totpPurpose(u.id)), at: Date.now() });
    const uri = otpauthUri(secret, u.username);
    return c.json({ secret, uri, qr: uri });
  });
  r.post('/totp/confirm', async (c) => {
    const u = me(c, { enrol: true });
    const p = await body<{ code?: string }>(c);
    const pending = core.db.kvGet<{ secret: string; at: number }>(`totp_pending:${u.id}`);
    if (!pending || pending.at < Date.now() - 15 * 60_000) throw new HttpError(400, { code: 'err.authExtra.startAgainTheSetupExpired' });
    const secret = openValue(pending.secret, totpPurpose(u.id));
    const step = totpMatch(secret, p.code ?? '');
    if (step === null) throw new HttpError(400, { code: 'err.authExtra.thatCodeIsNotRightCheck' });
    const codes = newRecoveryCodes();
    core.db.run('UPDATE users SET totp_secret = ?, updated_at = ? WHERE id = ?', sealValue(secret, totpPurpose(u.id)), Date.now(), u.id);
    core.db.kvSet(`totp_step:${u.id}`, step);
    core.db.run('DELETE FROM kv WHERE key = ?', `totp_pending:${u.id}`);
    updateStored(u.id, (d) => {
      d.totp_enabled = true;
      d.recovery_codes = codes.hashed;
    });
    recordWrite('EnableTotp', SYS, u, `${u.username} set up an authenticator app`);
    restartSessions(c, u);
    return c.json({ recovery_codes: codes.plain });
  });
  r.post('/totp/disable', async (c) => {
    const u = me(c);
    await reauth(u, await body(c), { session: sessionIdOfRequest(c) });
    core.db.run('UPDATE users SET totp_secret = NULL, updated_at = ? WHERE id = ?', Date.now(), u.id);
    updateStored(u.id, (d) => {
      d.totp_enabled = false;
      d.recovery_codes = [];
    });
    recordWrite('DisableTotp', SYS, u, `${u.username} removed their authenticator app`);
    restartSessions(c, u);
    return c.json({ ok: true });
  });
  r.post('/totp/recovery-codes', async (c) => {
    const u = me(c);
    if (!storedData(u.id).totp_enabled) throw new HttpError(400, { code: 'err.authExtra.twoStepSignInIsOff' });
    await reauth(u, await body(c), { session: sessionIdOfRequest(c) });
    const codes = newRecoveryCodes();
    updateStored(u.id, (d) => (d.recovery_codes = codes.hashed));
    return c.json({ recovery_codes: codes.plain });
  });

  // ---------------------------------------------------------------- your passkeys
  r.get('/passkeys', (c) => {
    const u = me(c, { enrol: true });
    return c.json(
      credentialsOf(u.id).map((w) => ({
        id: w.id,
        name: w.name,
        created_at: w.created_at,
        last_used_at: w.last_used_at,
        transports: w.transports,
        // how it was added (one from before kinds were kept: a passkey), and whether it stays on one device or is
        // synced, as its authenticator said then (unknown for one from before)
        kind: w.kind ?? 'passkey',
        ...(w.device_type ? { device_type: w.device_type, backed_up: !!w.backed_up } : {}),
      })),
    );
  });
  // ---------------------------------------------------------------- proof by a touch
  /**
   * A challenge for one of the person's own passkeys or security keys, to prove it is still them where Vigil asks
   * (`reauth`: the answer goes with the change as `assertion`). It is theirs alone, for this purpose alone, good once
   * and for five minutes: a session cannot answer it without the authenticator. `strong: true` (break-glass, the super
   * admin handover) offers the browser only the keys that proof takes: where the policy asks this person for their
   * key, the ones that count.
   */
  r.post('/proof/options', async (c) => {
    const u = me(c, { enrol: true });
    const p = await body<{ strong?: boolean }>(c);
    const rule = secondStepRule(u);
    const creds = credentialsOf(u.id).filter((w) => !p.strong || !rule.only_key || credentialCounts(w, rule.counts));
    if (!creds.length) throw new HttpError(400, { code: 'err.authExtra.thisAccountHasNoPasskey' });
    accountLocked(u.id);
    sweep();
    const options = await generateAuthenticationOptions({
      rpID: rp().rpID,
      allowCredentials: creds.map((w) => ({ id: w.id, transports: w.transports as never })),
      // a touch is the proof: a key with no PIN and no fingerprint reader (U2F) gives one too
      userVerification: 'discouraged',
    });
    challenges.set(options.challenge, { purpose: 'proof', user_id: u.id, exp: Date.now() + 300_000 });
    return c.json(options);
  });
  /**
   * `kind`: what is being added. A passkey (the default, as before) is asked to keep a credential on the device and
   * to check its person, so it can sign in on its own. A security key (a hardware key that plugs in or taps) is asked
   * for neither: nothing is stored on the key (so an older key works, and none of a key's few slots is used) and no
   * PIN is needed, and it is only ever a second step or a proof.
   */
  r.post('/passkeys/register/options', async (c) => {
    const u = me(c, { enrol: true });
    const p = await body<{ password?: string; code?: string; assertion?: unknown; kind?: string }>(c);
    if (p.kind !== undefined && p.kind !== 'passkey' && p.kind !== 'security_key')
      throw new HttpError(400, { code: 'err.authExtra.passkeyOrSecurityKey' });
    const kind: CredentialKind = p.kind === 'security_key' ? 'security_key' : 'passkey';
    await reauth(u, p, { session: sessionIdOfRequest(c) });
    sweep();
    const { rpID, rpName } = rp();
    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userName: u.username,
      userID: new Uint8Array(Buffer.from(u.id)),
      attestationType: 'none',
      excludeCredentials: credentialsOf(u.id).map((w) => ({ id: w.id, transports: w.transports as never })),
      ...(kind === 'security_key'
        ? {
            // `hints: ['security-key']` and a cross-platform authenticator: the browser offers a key, not this device
            preferredAuthenticatorType: 'securityKey' as const,
            authenticatorSelection: {
              authenticatorAttachment: 'cross-platform' as const,
              residentKey: 'discouraged' as const,
              userVerification: 'discouraged' as const,
            },
          }
        : { authenticatorSelection: { residentKey: 'preferred' as const, userVerification: 'preferred' as const } }),
    });
    challenges.set(options.challenge, { purpose: 'register', user_id: u.id, kind, exp: Date.now() + 300_000 });
    return c.json(options);
  });
  r.post('/passkeys/register', async (c) => {
    const u = me(c, { enrol: true });
    const p = await body<{ name?: string; response?: any }>(c);
    let v;
    // what it is added as is what its challenge was made for (never what this request says)
    let kind = 'passkey' as CredentialKind;
    try {
      v = await verifyRegistrationResponse({
        response: p.response,
        expectedChallenge: takeChallenge('register', u.id, (e) => (kind = e.kind ?? 'passkey')),
        expectedOrigin: origins(),
        expectedRPID: rp().rpID,
        requireUserVerification: false,
      });
    } catch (e) {
      throw new HttpError(400, { code: 'err.authExtra.thePasskeyCouldNotBeAdded', params: { error: (e as Error).message } });
    }
    if (!v.verified) throw new HttpError(400, { code: 'err.authExtra.thePasskeyCouldNotBeAdded2' });
    const cred = v.registrationInfo.credential;
    if (userByCredential(cred.id)) throw new HttpError(409, { code: 'err.authExtra.thatPasskeyIsAlreadyRegistered' });
    const count = credentialsOf(u.id).filter((w) => (w.kind ?? 'passkey') === kind).length;
    const name = (p.name ?? '').trim().slice(0, 64) || `${kind === 'security_key' ? 'Security key' : 'Passkey'} ${count + 1}`;
    const transports = (cred.transports ?? p.response?.response?.transports) as string[] | undefined;
    updateStored(u.id, (d) => {
      d.webauthn = [
        ...(d.webauthn ?? []),
        {
          id: cred.id,
          name,
          public_key: b64u(cred.publicKey),
          counter: cred.counter,
          created_at: Date.now(),
          transports,
          // what the authenticator said of the credential as it was made: kept, never asked for again
          kind,
          device_type: v.registrationInfo.credentialDeviceType,
          backed_up: v.registrationInfo.credentialBackedUp,
          aaguid: v.registrationInfo.aaguid,
        },
      ];
    });
    recordWrite(
      'AddPasskey',
      SYS,
      u,
      `${u.username} added the ${kind === 'security_key' ? 'security key' : 'passkey'} ${name}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username }, details: { kind } },
    );
    restartSessions(c, u);
    return c.json({ id: cred.id, name, kind, device_type: v.registrationInfo.credentialDeviceType });
  });
  r.post('/passkeys/rename', async (c) => {
    const u = me(c);
    const p = await body<{ id: string; name: string }>(c);
    const name = (p.name ?? '').trim().slice(0, 64);
    if (!name) throw new HttpError(400, { code: 'err.authExtra.giveThePasskeyAName' });
    updateStored(u.id, (d) => {
      const w = d.webauthn?.find((x) => x.id === p.id);
      if (!w) throw new HttpError(404, { code: 'err.authExtra.noSuchPasskey' });
      w.name = name;
    });
    return c.json({ ok: true });
  });
  r.post('/passkeys/delete', async (c) => {
    const u = me(c);
    const p = await body<{ id: string; password?: string; code?: string; assertion?: unknown }>(c);
    const w = credentialsOf(u.id).find((x) => x.id === p.id);
    if (!w) throw new HttpError(404, { code: 'err.authExtra.noSuchPasskey' });
    await reauth(u, p, { session: sessionIdOfRequest(c) });
    // the last thing that signs the account in stays: a passkey, when there is no password and no provider (a
    // security key signs nobody in, so removing one never takes a way in, and it does not count as one here)
    if (
      signsInAlone(w) &&
      !getUserRow(u.id)?.password_hash &&
      !identitiesOf(u.id).length &&
      // (a directory account signs in with its directory password while the directory is on)
      !(isLdapUser(u) && ldapOn()) &&
      credentialsOf(u.id).filter(signsInAlone).length === 1
    )
      throw new HttpError(400, { code: 'err.authExtra.thisPasskeyIsYourOnlyWay' });
    updateStored(u.id, (d) => (d.webauthn = (d.webauthn ?? []).filter((x) => x.id !== p.id)));
    const kind: CredentialKind = w.kind ?? 'passkey';
    recordWrite(
      'RemovePasskey',
      SYS,
      u,
      `${u.username} removed the ${kind === 'security_key' ? 'security key' : 'passkey'} ${w.name}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username }, details: { kind } },
    );
    restartSessions(c, u);
    return c.json({ ok: true });
  });

  return r;
}
