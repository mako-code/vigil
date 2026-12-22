/**
 * The security policy's calls (policy.ts holds the record and what enforces it), for admins:
 *
 *   GetSecurityPolicy                   the policy, the limits it may be set within, and the address Core sees you at
 *   PreviewSecurityPolicy {policy}      what a save would do, before it is saved: who must enrol two-step, which keys
 *                                       are over the limit or idle, how many sessions would end, whether your own
 *                                       address is inside the admin networks
 *   UpdateSecurityPolicy {policy}       save it (refused when it would shut you out, or while the environment locks it)
 *   CapApiKeysToPolicy {days?}          give every key that is over the policy an expiry (never done silently)
 *   UnlockUser {user}                   lift a lockout: wrong tries counted against the account are forgotten
 *   GetApiKeyPolicy                     what a new key must be (anyone signed in: the key dialog reads it)
 *   EnableApiKey {key}                  turn a key on again (its owner, or an admin)
 *   UpdateApiKeyNetworks {key, allowed_cidrs}   where requests with the key may come from
 *
 * And the job that turns off keys nobody has used for the policy's `idle_days` (`disableIdleKeys`, hourly).
 */
import type { ResourceTarget, SecurityPolicy, SecurityPolicyPreview, SecurityPolicyView, User } from '@vigil/shared';
import { ipInCidrs, normalIp, twoStepStatus, TWO_STEP_COUNTS } from '@vigil/shared';
import { read, write } from '../api.ts';
import { audit } from '../audit.ts';
import { core } from '../core.ts';
import { json } from '../db.ts';
import { refuseLimitedKey } from '../key-scope.ts';
import { unlockAccount } from '../lockout.ts';
import { requireAdmin } from '../permissions.ts';
import {
  cleanPolicy,
  keyOverPolicy,
  policyChanges,
  policyLimits,
  policyLocked,
  policyShown,
  policyOf,
  securityPolicy,
  selfLockout,
  storePolicy,
  twoStepCounts,
  twoStepStateOf,
  twoStepWidened,
} from '../policy.ts';
import { groupIdsOf } from '../roles.ts';
import { trustedProxies } from '../server.ts';
import { recordWrite } from '../updates.ts';
import { getUser, hasTwoStep, HttpError, noteTwoStepCover, rowToUser, sessionsOlderThan, twoStepFrom, type UserRow } from '../users.ts';
import { keyNetworks } from './key-params.ts';
import { findUser } from './users-admin.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const DAY = 86_400_000;

const groupId = (ref: string) => core.db.get<{ id: string }>('SELECT id FROM user_groups WHERE id = ? OR name = ?', ref, ref)?.id;
/** The policy a call sent, laid over the one in force and checked. */
const proposed = (p: { policy?: unknown }): SecurityPolicy =>
  cleanPolicy(p?.policy ?? {}, policyOf(securityPolicy()), { groupExists: groupId });

interface KeyRow {
  key: string;
  name: string;
  user_id: string;
  created_at: number;
  expires: number;
  last_used_at: number | null;
  disabled_at: number | null;
}
const liveKeys = () =>
  core.db
    .all<KeyRow>('SELECT key, name, user_id, created_at, expires, last_used_at, disabled_at FROM api_keys WHERE disabled_at IS NULL')
    .filter((k) => !k.expires || k.expires > Date.now());
const usernameOf = (id: string) => core.db.get<{ username: string }>('SELECT username FROM users WHERE id = ?', id)?.username ?? id;
/** A key's id as it may be shown and logged: its first characters (the whole id is half of what signs a request in). */
const shortKey = (key: string) => `${key.slice(0, 8)}…`;

function preview(next: SecurityPolicy, user: User, ip: string | undefined): SecurityPolicyPreview {
  const was = securityPolicy();
  const now = Date.now();
  const changes = policyChanges(policyOf(was), next);
  // who the two-step requirement would cover, and who among them has none yet: as it would stand after the save
  const widened = twoStepWidened(was.two_step, next.two_step);
  const after = { ...was, ...next, two_step_since: widened ? now : next.two_step.required === 'off' ? 0 : was.two_step_since || now };
  const people = core.db
    .all<UserRow>('SELECT * FROM users ORDER BY username COLLATE NOCASE')
    .map(rowToUser)
    .filter((u) => u.enabled && !u.service_user);
  const must_enrol: SecurityPolicyPreview['two_step']['must_enrol'] = [];
  let covered = 0;
  // of the people covered, who has what each choice of "what counts" asks for: shown beside the choices, so nobody
  // picks a stronger kind without seeing how many people it sends to the enrol screen
  const meets: SecurityPolicyPreview['two_step']['meets'] = { any: 0, phishing_resistant: 0, device_bound: 0 };
  // and who will from then on sign in only with their key (or a recovery code): the same rule the sign-in asks
  let key_at_sign_in = 0;
  let code_refused = 0;
  for (const u of people) {
    const st = twoStepStateOf(u, hasTwoStep(u, twoStepCounts(after)), groupIdsOf, now, after, twoStepFrom(u.id));
    if (!st.required) continue;
    covered++;
    for (const c of TWO_STEP_COUNTS) if (hasTwoStep(u, c)) meets[c]++;
    // (the one status, as it would stand after the save: what their sign-in would ask for)
    const status = twoStepStatus(u, twoStepCounts(after), true);
    if (status.only_key) {
      key_at_sign_in++;
      if (status.has.includes('totp')) code_refused++;
    }
    if (st.enrolled) continue;
    const has_password = !!core.db.get<{ p: string | null }>('SELECT password_hash AS p FROM users WHERE id = ?', u.id)?.p;
    must_enrol.push({
      id: u.id,
      username: u.username,
      admin: !!(u.admin || u.super_admin),
      sso_only: !has_password && Object.keys(u.linked_logins ?? {}).some((k) => k !== 'Local'),
      deadline: st.deadline,
    });
  }
  const keys = liveKeys();
  const over = (k: KeyRow) => keyOverPolicy(k, next.api_keys, now);
  const idle = (k: KeyRow) => next.api_keys.idle_days > 0 && (k.last_used_at ?? k.created_at) < now - next.api_keys.idle_days * DAY;
  // admins whose newest session comes from outside the admin networks: they would be no admin from there
  const admins_outside: SecurityPolicyPreview['networks']['admins_outside'] = [];
  if (next.networks.admin_cidrs.length) {
    for (const u of people.filter((x) => x.admin || x.super_admin)) {
      const s = core.db.get<{ ip: string }>(
        'SELECT ip FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 1',
        u.id,
        now,
      );
      if (s?.ip && !ipInCidrs(s.ip, next.networks.admin_cidrs))
        admins_outside.push({ id: u.id, username: u.username, address: normalIp(s.ip) });
    }
  }
  const refusal = policyLocked() ? { code: 'err.policy.lockedByTheEnvironment' } : selfLockout(next, ip);
  return {
    changes,
    two_step: { must_enrol, covered, meets, key_at_sign_in, code_refused },
    api_keys: {
      over_limit: keys
        .filter(over)
        .map((k) => ({ key: shortKey(k.key), name: k.name, username: usernameOf(k.user_id), expires: k.expires })),
      idle: keys
        .filter(idle)
        .map((k) => ({ key: shortKey(k.key), name: k.name, username: usernameOf(k.user_id), last_used_at: k.last_used_at ?? 0 })),
    },
    sessions: {
      would_end: next.sessions.absolute_hours < was.sessions.absolute_hours ? sessionsOlderThan(next.sessions.absolute_hours, now) : 0,
    },
    networks: {
      your_address: ip ? normalIp(ip) : '',
      you_are_inside: ipInCidrs(ip, next.networks.admin_cidrs),
      admins_outside: admins_outside.filter((a) => a.id !== user.id),
      keys_restricted_by_default: next.networks.api_key_default_cidrs.length > 0,
    },
    ...(refusal ? { refusal } : {}),
  };
}

/**
 * Keys nobody has used for the policy's `idle_days` are turned off (never deleted): each is an `api_key.disabled`
 * event, and its owner or an admin turns it on again. A key never used counts from when it was made. How many.
 */
export function disableIdleKeys(now = Date.now()): number {
  const days = securityPolicy().api_keys.idle_days;
  if (!days) return 0;
  let n = 0;
  for (const k of liveKeys()) {
    if ((k.last_used_at ?? k.created_at) >= now - days * DAY) continue;
    if (
      !core.db.run("UPDATE api_keys SET disabled_at = ?, disabled_reason = 'idle' WHERE key = ? AND disabled_at IS NULL", now, k.key)
        .changes
    )
      continue;
    n++;
    audit({
      action: 'api_key.disabled',
      target: { type: 'ApiKey', id: k.key, name: k.name },
      details: {
        key_name: k.name,
        reason: 'idle',
        username: usernameOf(k.user_id),
        minutes: Math.round((now - (k.last_used_at ?? k.created_at)) / 60_000),
      },
    });
  }
  return n;
}

export function registerPolicy() {
  // whom the policy asks at this start (the environment may have changed it), before anyone's deadline is read
  noteTwoStepCover();
  read(
    'GetSecurityPolicy',
    (_p, ctx): SecurityPolicyView => {
      requireAdmin(ctx.user);
      return {
        policy: policyShown(),
        locked: policyLocked(),
        limits: policyLimits(),
        your_address: ctx.ip ? normalIp(ctx.ip) : '',
        trusted_proxies: trustedProxies().length > 0,
        registration_closed: core.config.disable_user_registration,
      };
    },
    {
      summary:
        'The security policy in force, the limits the environment sets for it, and the address Core sees this request come from (admins).',
    },
  );
  read(
    'PreviewSecurityPolicy',
    (p: { policy?: unknown }, ctx) => {
      requireAdmin(ctx.user);
      return preview(proposed(p), ctx.user, ctx.ip);
    },
    {
      summary:
        'What saving this policy would do, without saving it: who must set up two-step sign-in and by when, API keys over the limit or idle, sessions that would end, and whether your own address is inside the admin networks.',
      params: { policy: 'object (any part of the policy)' },
    },
  );
  write(
    'UpdateSecurityPolicy',
    (p: { policy?: unknown }, ctx) => {
      requireAdmin(ctx.user);
      refuseLimitedKey(ctx.user, 'it does not change the security policy');
      if (policyLocked()) throw new HttpError(403, { code: 'err.policy.lockedByTheEnvironment' });
      const next = proposed(p);
      // never a policy that shuts its own author out: admin networks that do not hold the address this comes from
      const out = selfLockout(next, ctx.ip);
      if (out) throw new HttpError(409, out);
      const { record, changes } = storePolicy(next, ctx.user);
      if (!changes.length) return { policy: record, changes };
      const update = recordWrite(
        'UpdateSecurityPolicy',
        SYS,
        ctx.user,
        `Changed the security policy (version ${record.version}):\n${changes.join('\n')}`,
      );
      audit({
        action: 'policy.changed',
        actor: ctx.user,
        target: { type: 'SecurityPolicy', id: 'security_policy', name: 'Security policy' },
        details: { operation: 'UpdateSecurityPolicy', policy: 'security', version: record.version, changes },
        run_id: update.id,
      });
      return { policy: record, changes };
    },
    {
      summary:
        'Save the security policy (any part of it; the rest stays). Refused (409) when the admin networks would not hold your own address, and (403) while VIGIL_SECURITY_POLICY_LOCKED is set. Applies at once.',
      params: { policy: 'object' },
    },
  );
  write(
    'CapApiKeysToPolicy',
    (p: { days?: number }, ctx) => {
      requireAdmin(ctx.user);
      refuseLimitedKey(ctx.user, 'it does not change other keys');
      const pol = securityPolicy().api_keys;
      const days = pol.max_days || Math.floor(Number(p.days ?? 0));
      if (!Number.isInteger(days) || days < 1 || days > 3650) throw new HttpError(400, { code: 'err.policy.sayHowManyDays' });
      const now = Date.now();
      const until = now + days * DAY;
      const over = liveKeys().filter((k) => keyOverPolicy(k));
      for (const k of over) {
        core.db.run('UPDATE api_keys SET expires = ? WHERE key = ?', k.expires ? Math.min(k.expires, until) : until, k.key);
        audit({
          action: 'api_key.changed',
          actor: ctx.user,
          target: { type: 'ApiKey', id: k.key, name: k.name },
          details: {
            operation: 'CapApiKeysToPolicy',
            key_name: k.name,
            username: usernameOf(k.user_id),
            expires: k.expires ? Math.min(k.expires, until) : until,
            was: k.expires ? new Date(k.expires).toISOString() : 'never',
          },
        });
      }
      recordWrite(
        'CapApiKeysToPolicy',
        SYS,
        ctx.user,
        `${over.length} API ${over.length === 1 ? 'key' : 'keys'} now ${over.length === 1 ? 'expires' : 'expire'} within ${days} days`,
      );
      return { capped: over.length, expires: until };
    },
    {
      summary:
        "Give every API key that lasts longer than the policy allows an expiry: the policy's maximum, counted from now (days: how many, when the policy only requires an expiry).",
      params: { days: 'number?' },
    },
  );
  write(
    'UnlockUser',
    (p: { user: string }, ctx) => {
      requireAdmin(ctx.user);
      const u = findUser(p.user);
      const was = unlockAccount(u.id);
      recordWrite(
        'UnlockUser',
        SYS,
        ctx.user,
        was
          ? `Unlocked ${u.username}: they may sign in again now`
          : `Forgot the wrong sign-ins counted against ${u.username} (the account was not locked)`,
        {},
        { target: { type: 'User', id: u.id, name: u.username }, details: { was: was ? 'locked' : 'not locked' } },
      );
      return { ok: true, was_locked: was };
    },
    {
      summary: 'Lift a lockout: every wrong sign-in and wrong code counted against the account is forgotten (admins).',
      params: { user: 'string' },
    },
  );

  read(
    'GetApiKeyPolicy',
    () => {
      const p = securityPolicy();
      return {
        max_days: p.api_keys.max_days,
        require_expiry: p.api_keys.require_expiry,
        idle_days: p.api_keys.idle_days,
        default_cidrs: p.networks.api_key_default_cidrs,
      };
    },
    {
      summary:
        'What the security policy asks of a new API key: its longest lifetime in days (0: none), whether it must expire, after how many unused days a key is turned off (0: never), and the networks a new key is limited to unless it names its own.',
    },
  );

  // ---------------------------------------------------------------- one key
  const keyFor = (key: unknown, user: User) => {
    const r = core.db.get<KeyRow & { disabled_reason: string; allowed_cidrs: string }>(
      'SELECT * FROM api_keys WHERE key = ?',
      String(key ?? ''),
    );
    if (!r) throw new HttpError(404, { code: 'err.usersAdmin.noSuchKey' });
    if (r.user_id !== user.id && !(user.admin || user.super_admin)) throw new HttpError(403, { code: 'err.misc.notYourKey' });
    return r;
  };
  write(
    'EnableApiKey',
    (p: { key: string }, ctx) => {
      const r = keyFor(p.key, ctx.user);
      if (!r.disabled_at) return { ok: true, enabled: false };
      const owner = getUser(r.user_id);
      // a key acts as its person: while they are deactivated it stays off
      if (!owner?.enabled)
        throw new HttpError(409, { code: 'err.lifecycle.theKeysPersonIsDeactivated', params: { username: owner?.username ?? r.user_id } });
      // counted as used now, so the idle job does not turn it off again before anyone uses it
      core.db.run("UPDATE api_keys SET disabled_at = NULL, disabled_reason = '', last_used_at = ? WHERE key = ?", Date.now(), r.key);
      audit({
        action: 'api_key.enabled',
        actor: ctx.user,
        target: { type: 'ApiKey', id: r.key, name: r.name },
        details: { operation: 'EnableApiKey', key_name: r.name, username: owner.username, was: r.disabled_reason },
      });
      recordWrite('EnableApiKey', SYS, ctx.user, `Turned the API key ${r.name} of ${owner.username} on again`);
      return { ok: true, enabled: true };
    },
    {
      summary:
        "Turn on an API key that was turned off (its account was deactivated, or it went unused past the policy's limit): its owner, or an admin.",
      params: { key: 'string' },
    },
  );
  write(
    'UpdateApiKeyNetworks',
    (p: { key: string; allowed_cidrs: string[] }, ctx) => {
      const r = keyFor(p.key, ctx.user);
      const cidrs = keyNetworks(p.allowed_cidrs ?? []);
      const was = json<string[]>(r.allowed_cidrs, []);
      core.db.run('UPDATE api_keys SET allowed_cidrs = ? WHERE key = ?', JSON.stringify(cidrs), r.key);
      audit({
        action: 'api_key.changed',
        actor: ctx.user,
        target: { type: 'ApiKey', id: r.key, name: r.name },
        details: {
          operation: 'UpdateApiKeyNetworks',
          key_name: r.name,
          was: was.join(' ') || 'anywhere',
          to: cidrs.join(' ') || 'anywhere',
        },
      });
      recordWrite(
        'UpdateApiKeyNetworks',
        SYS,
        ctx.user,
        `The API key ${r.name} is taken from ${cidrs.length ? cidrs.join(', ') : 'any address'}`,
      );
      return { ok: true, allowed_cidrs: cidrs };
    },
    {
      summary:
        'Set the networks (CIDR ranges) requests with an API key may come from; empty: anywhere, unless the policy sets a default for keys. Its owner, or an admin.',
      params: { key: 'string', allowed_cidrs: 'string[]' },
    },
  );
}
