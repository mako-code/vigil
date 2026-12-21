/**
 * Lockout: wrong tries are counted in the database (`auth_failures`), so a restart forgets none of them.
 *
 * A key names what is being guessed at: an account's password (`acct:<user id>`, or `name:<hash>` for a name no
 * account has, so an unknown name waits exactly as a real one does), an address whatever names it tries
 * (`addr:<source>`), an account's second factor (`2fa:<user id>`), and the other secrets a caller sends (the metrics
 * token, the secrets password, an invitation's or a SCIM token: whatever key their caller gives).
 *
 * The policy's `lockout` says when a key waits: `attempts` wrong tries within `window_min` minutes, then `lock_min`
 * minutes, doubling with each lock that follows (at most a day) until a right answer or an admin's UnlockUser clears
 * it. Tries older than the window count for nothing.
 *
 * A sign-in's wrong passwords are counted three ways (`signInTries`): against the account from that address
 * (`acct:<user id>@<source>`, the policy's count), so the person who guesses waits and the account's owner, somewhere
 * else, does not; against the account from anywhere (`acct:<user id>`, twenty times the count), so guesses spread
 * over many addresses still run out; and against the address whatever it names (four times the count).
 */
import { createHmac } from 'node:crypto';
import { normalIp, parseCidr } from '@vigil/shared';
import { core } from './core.ts';
import { securityPolicy } from './policy.ts';
import { HttpError } from './users.ts';

interface Row {
  key: string;
  n: number;
  first_ts: number;
  last_ts: number;
  locked_until: number;
  locks: number;
}
const MAX_LOCK_MS = 24 * 3_600_000;
const row = (key: string) => core.db.get<Row>('SELECT * FROM auth_failures WHERE key = ?', key);

/** The key for a sign-in's password tries: the account's when one has the name, else the name's hash. */
export function accountKey(username: unknown, user_id?: string): string {
  if (user_id) return `acct:${user_id}`;
  const name = typeof username === 'string' ? username.toLowerCase().slice(0, 256) : '';
  return `name:${createHmac('sha256', core.jwt_secret).update(`lockout-name:${name}`).digest('base64url').slice(0, 32)}`;
}
/**
 * Where tries come from, as they are counted: an IPv4 address as it is, an IPv6 address as its /64 (one host is handed
 * a whole /64, so each of its addresses would otherwise start a count of its own).
 */
function source(ip: string): string {
  const one = normalIp(ip);
  return one.includes(':') ? (parseCidr(`${one}/64`)?.text ?? one) : one;
}
export const addressKey = (ip: string) => `addr:${source(ip)}`;
export const secondFactorKey = (user_id: string) => `2fa:${user_id}`;

/** How long the key still waits, in seconds (0: it does not). */
export function lockedSeconds(key: string, now = Date.now()): number {
  const r = row(key);
  return r && r.locked_until > now ? Math.ceil((r.locked_until - now) / 1000) : 0;
}

/** Refuses (429) while the key waits. */
export function throttle(key: string, code = 'err.authRoutes.tooManyAttemptsTryAgainIn') {
  const s = lockedSeconds(key);
  if (s) throw new HttpError(429, { code, params: { Math: s } });
}

/**
 * Counts a wrong try. Answers how long the key waits now, in seconds, when this try is the one that locked it (0
 * otherwise, also while it was locked already). `threshold` is how many tries lock it (the policy's `attempts` unless
 * given).
 */
export function failed(key: string, o: { threshold?: number; now?: number } = {}): number {
  const p = securityPolicy().lockout;
  const now = o.now ?? Date.now();
  const threshold = o.threshold ?? p.attempts;
  return core.db.tx(() => {
    const r = row(key) ?? { key, n: 0, first_ts: now, last_ts: now, locked_until: 0, locks: 0 };
    // tries from before the window count for nothing; locks from more than a day ago no longer double the next
    if (now - r.first_ts > p.window_min * 60_000) {
      r.n = 0;
      r.first_ts = now;
    }
    if (r.locks && now - r.last_ts > MAX_LOCK_MS) r.locks = 0;
    r.n++;
    r.last_ts = now;
    let seconds = 0;
    if (r.n >= threshold && r.locked_until <= now) {
      const ms = Math.min(p.lock_min * 60_000 * 2 ** Math.min(r.locks, 12), MAX_LOCK_MS);
      r.locked_until = now + ms;
      r.locks++;
      r.n = 0;
      r.first_ts = now;
      seconds = Math.ceil(ms / 1000);
    }
    core.db.run(
      `INSERT INTO auth_failures (key, n, first_ts, last_ts, locked_until, locks) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET n = excluded.n, first_ts = excluded.first_ts, last_ts = excluded.last_ts, locked_until = excluded.locked_until, locks = excluded.locks`,
      key,
      r.n,
      r.first_ts,
      r.last_ts,
      r.locked_until,
      r.locks,
    );
    return seconds;
  });
}

/** A right answer: the key's count and its locks are forgotten. */
export const passed = (key: string) => void core.db.run('DELETE FROM auth_failures WHERE key = ?', key);

/** An address that tries many names waits at this many times the policy's count. */
const ADDRESS_FACTOR = 4;
/**
 * An account waits for everyone at this many times the policy's count, from however many addresses. One address
 * cannot get there by itself: it waits after each round of the policy's count, each wait twice the last, so even the
 * longest window the policy allows (a day) with the shortest lock (a minute) holds 11 of its rounds at most.
 */
const ACCOUNT_FACTOR = 20;

/**
 * The counts one sign-in's password is held to: `username` as typed, the account that has it (if one does), and the
 * address it comes from.
 */
export function signInTries(username: unknown, user_id: string | undefined, ip: string) {
  const account = accountKey(username, user_id);
  const here = `${account}@${source(ip)}`;
  const address = addressKey(ip);
  return {
    /** this address at this account, as a key (what a refusal is said once a minute for) */
    key: here,
    /** Refuses (429) while the address waits, whatever it names. */
    throttleAddress: () => throttle(address),
    /** Refuses (429) while this address waits at this account, or the account waits for everyone. */
    throttle() {
      throttle(here);
      throttle(account);
    },
    /** Counts a wrong password. What now waits because of it, each in seconds (0: it does not). */
    wrong(): Record<LockScope, number> {
      const attempts = securityPolicy().lockout.attempts;
      return {
        account_address: failed(here),
        account: failed(account, { threshold: attempts * ACCOUNT_FACTOR }),
        address: failed(address, { threshold: attempts * ADDRESS_FACTOR }),
      };
    },
    /** The right password: this address's tries at the account are forgotten, and the account's. Nobody else's. */
    right() {
      passed(here);
      passed(account);
    },
  };
}
/** What a wrong sign-in can make wait: one address at one account, the account for everyone, the address for every name. */
export type LockScope = 'account_address' | 'account' | 'address';

/** Every address's count at an account: its keys are `acct:<user id>@…` (`A` is the character after `@`). */
const AT_ACCOUNT = 'key >= ? AND key < ?';
const atAccount = (user_id: string) => [`${accountKey('', user_id)}@`, `${accountKey('', user_id)}A`];

/**
 * When a sign-in to the account waits until (ms; 0: none does): its password for everyone or for one address, or its
 * second factor.
 */
export function accountLockedUntil(user_id: string, now = Date.now()): number {
  const until =
    core.db.get<{ until: number | null }>(
      `SELECT MAX(locked_until) AS until FROM auth_failures WHERE key IN (?, ?) OR (${AT_ACCOUNT})`,
      accountKey('', user_id),
      secondFactorKey(user_id),
      ...atAccount(user_id),
    )?.until ?? 0;
  return until > now ? until : 0;
}

/** Everything counted against the account goes (an admin's unlock, a reset, the account's end). Whether anything was locked. */
export function unlockAccount(user_id: string): boolean {
  const was = accountLockedUntil(user_id) > 0;
  core.db.run(
    `DELETE FROM auth_failures WHERE key IN (?, ?, ?) OR (${AT_ACCOUNT})`,
    accountKey('', user_id),
    secondFactorKey(user_id),
    `pw:${user_id}`,
    ...atAccount(user_id),
  );
  return was;
}

/** Rows nobody is waiting on and nobody has tried for two days go (the daily job). */
export function sweepFailures(now = Date.now()) {
  core.db.run('DELETE FROM auth_failures WHERE locked_until < ? AND last_ts < ?', now, now - 2 * MAX_LOCK_MS);
}
