/**
 * The security policy, account lifecycle and live roles, in this process (policy.ts, lockout.ts, lifecycle.ts,
 * roles.ts, and what users.ts enforces of them). Each test is one a naive implementation would fail: the gate that is
 * only at one door, the count that lives in memory, the header a client typed, the role that was copied.
 *
 * The same against a running Core, over HTTP and the sockets: policy-api.test.ts. SCIM: scim.test.ts.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanCidrs, ipInCidrs, normalIp, parseCidr, RoleDocSchema } from '@vigil/shared';
import type { User } from '@vigil/shared';
import { listAuditEvents } from '../src/audit.ts';
import { bus } from '../src/bus.ts';
import { core, initCore } from '../src/core.ts';
import { newId } from '../src/db.ts';
import { storedHash } from './stored-hash.ts';
import {
  acceptInvitation,
  createInvitation,
  deactivateUser,
  holdingsOf,
  makeInvitedLocal,
  openInvitation,
  reactivateUser,
  revokeInvitation,
  transferHoldings,
} from '../src/lifecycle.ts';
import {
  accountKey,
  accountLockedUntil,
  addressKey,
  failed,
  lockedSeconds,
  passed,
  signInTries,
  throttle,
  unlockAccount,
} from '../src/lockout.ts';
import { disableIdleKeys } from '../src/modules/policy.ts';
import { can } from '../src/permissions.ts';
import {
  amrSaysSecondFactor,
  builtinPolicy,
  checkKeyExpiry,
  checkPassword,
  cleanPolicy,
  forgetPolicyCache,
  keyOverPolicy,
  policyOf,
  refuseWhilePolicyNames,
  securityPolicy,
  selfLockout,
  storePolicy,
} from '../src/policy.ts';
import {
  applyRoleDocs,
  bindRole,
  capabilitiesOf,
  cleanRole,
  createRole,
  findRole,
  roleToDoc,
  unbindRole,
  updateRole,
} from '../src/roles.ts';
import { grant, grantFor } from '../src/secrets-lock.ts';
import { clientAddress, trustedProxies } from '../src/server.ts';
import {
  createApiKey,
  createUser,
  getUser,
  noteTwoStepCover,
  twoStepStatusOf,
  listApiKeys,
  listSessions,
  sessionToken,
  updateStored,
  userForKey,
  userFromApiKey,
  userFromSession,
} from '../src/users.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 5, 1, 12);

let dir = '';
/** A fresh Core in this process with one admin (the first account) and nobody else. */
function freshCore(over: Record<string, unknown> = {}): User {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(join(tmpdir(), 'vigil-pol-unit-'));
  forgetPolicyCache();
  initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1', ...over });
  return createUser({ username: 'root', password_hash: storedHash('root-password-1') });
}
const person = (username: string, o: { admin?: boolean } = {}): User => {
  const u = createUser({ username, password_hash: storedHash(`${username}-password-1`), enabled: true });
  return o.admin ? updateStored(u.id, (d) => (d.admin = true)) : u;
};
const group = (name: string, users: string[], everyone = false): string => {
  const id = newId();
  core.db.run(
    'INSERT INTO user_groups (id, name, data) VALUES (?, ?, ?)',
    id,
    name,
    JSON.stringify({ everyone, users, all: {}, updated_at: Date.now() }),
  );
  return id;
};
const resource = (type: string, name: string, saved_by = ''): string => {
  const id = newId();
  core.db.run(
    'INSERT INTO resources (id, type, name, config, info, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    type,
    name,
    '{}',
    JSON.stringify(saved_by ? { saved_by, last_saved_by: saved_by } : {}),
    Date.now(),
    Date.now(),
  );
  return id;
};
const setPolicy = (part: object, by: User) => storePolicy(cleanPolicy(part, policyOf(securityPolicy())), by);
const enrol = (u: User) => updateStored(u.id, (d) => (d.totp_enabled = true));
const actions = () =>
  listAuditEvents({ limit: 500 })
    .events.reverse()
    .map((e) => e.action);
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code ?? `threw ${(e as Error).message}`;
  }
  return 'nothing thrown';
};

// ================================================================== addresses
test('networks: a range holds its addresses, in IPv4, IPv6 and the IPv4-mapped form; anything unreadable is inside nothing', () => {
  assert.equal(parseCidr('10.1.2.3/8')!.text, '10.0.0.0/8', 'host bits are dropped');
  assert.equal(parseCidr('192.168.1.7')!.text, '192.168.1.7/32');
  assert.equal(parseCidr('2001:DB8::1/32')!.text, '2001:db8::/32');
  for (const bad of [
    '',
    '10.0.0.0/33',
    '10.0.0/8',
    '256.1.1.1',
    '10.0.0.0/-1',
    '10.0.0.0/8/8',
    'office',
    '2001:db8::/129',
    '1.2.3.4/abc',
    '01.2.3.4',
  ])
    assert.equal(parseCidr(bad), null, `"${bad}" is no range`);
  assert.ok(ipInCidrs('10.200.3.4', ['10.0.0.0/8']));
  assert.ok(!ipInCidrs('11.0.0.1', ['10.0.0.0/8']));
  assert.ok(ipInCidrs('::ffff:10.200.3.4', ['10.0.0.0/8']), 'an IPv4 range holds the mapped form of its addresses');
  assert.ok(ipInCidrs('2001:db8:1::5', ['2001:db8::/32']) && !ipInCidrs('2001:db9::5', ['2001:db8::/32']));
  assert.ok(ipInCidrs('203.0.113.9', ['10.0.0.0/8', '203.0.113.0/24']));
  // no ranges: no restriction. An address Core does not know, or cannot read, is inside no range
  assert.ok(ipInCidrs('8.8.8.8', []));
  assert.ok(
    !ipInCidrs(undefined, ['10.0.0.0/8']) && !ipInCidrs('unknown', ['10.0.0.0/8']) && !ipInCidrs('10.0.0.1, 8.8.8.8', ['10.0.0.0/8']),
  );
  // 0.0.0.0/0 is every IPv4 address and no IPv6 one
  assert.ok(ipInCidrs('8.8.8.8', ['0.0.0.0/0']) && !ipInCidrs('2001:db8::1', ['0.0.0.0/0']));
  assert.equal(normalIp('::ffff:192.0.2.1'), '192.0.2.1');
  assert.deepEqual(cleanCidrs('10.0.0.5/8, 10.0.0.0/8\nnope'), { cidrs: ['10.0.0.0/8'], bad: ['nope'] });
});

test('the client address: X-Forwarded-For counts only from a trusted proxy, and then its last hop, never what the client typed first', () => {
  const was = process.env.VIGIL_TRUSTED_PROXIES;
  try {
    // no trusted proxy: the header is anybody's words
    delete process.env.VIGIL_TRUSTED_PROXIES;
    assert.equal(clientAddress('203.0.113.9', '10.0.0.5'), '203.0.113.9');
    process.env.VIGIL_TRUSTED_PROXIES = '127.0.0.1';
    // not from the proxy: still the socket's
    assert.equal(clientAddress('203.0.113.9', '10.0.0.5'), '203.0.113.9');
    // through the proxy: the hop it appended
    assert.equal(clientAddress('127.0.0.1', '198.51.100.7'), '198.51.100.7');
    assert.equal(clientAddress('::ffff:127.0.0.1', '198.51.100.7'), '198.51.100.7');
    // the client sent "X-Forwarded-For: 10.0.0.5" itself and the proxy appended the address it saw: the client's is the last
    assert.equal(clientAddress('127.0.0.1', '10.0.0.5, 198.51.100.7'), '198.51.100.7');
    // two trusted proxies in a row: the first hop neither of them is
    process.env.VIGIL_TRUSTED_PROXIES = '127.0.0.1, 172.16.0.0/12';
    assert.equal(clientAddress('127.0.0.1', '10.0.0.5, 198.51.100.7, 172.16.0.3'), '198.51.100.7');
    // a hop that is no address ends the walk: nothing left of it is believed
    assert.equal(clientAddress('127.0.0.1', '10.0.0.5, evil, 172.16.0.3'), '172.16.0.3');
    assert.equal(clientAddress('127.0.0.1', undefined), '127.0.0.1');
    process.env.VIGIL_TRUSTED_PROXIES = 'loopback';
    assert.equal(clientAddress('::1', '198.51.100.7'), '198.51.100.7');
    // a Core that starts Tailscale Serve in front of itself trusts loopback without being told, beside
    // whatever it was told; the Tailscale container beside Core (sidecar) and no Serve at all change nothing
    freshCore();
    const serve = core.config.tailscale_serve;
    try {
      delete process.env.VIGIL_TRUSTED_PROXIES;
      core.config.tailscale_serve = 443;
      assert.deepEqual(trustedProxies(), ['loopback']);
      assert.equal(clientAddress('127.0.0.1', '100.64.0.7'), '100.64.0.7');
      // Serve sets the header to the one address it saw; anything else on the socket is still its own address
      assert.equal(clientAddress('203.0.113.9', '100.64.0.7'), '203.0.113.9');
      process.env.VIGIL_TRUSTED_PROXIES = '172.16.0.0/12';
      assert.deepEqual(trustedProxies(), ['172.16.0.0/12', 'loopback']);
      assert.equal(clientAddress('127.0.0.1', '10.0.0.5, 198.51.100.7, 172.16.0.3'), '198.51.100.7');
      process.env.VIGIL_TRUSTED_PROXIES = 'loopback';
      assert.deepEqual(trustedProxies(), ['loopback']);
      for (const other of ['sidecar', 'off'] as const) {
        core.config.tailscale_serve = other;
        delete process.env.VIGIL_TRUSTED_PROXIES;
        assert.deepEqual(trustedProxies(), []);
        assert.equal(clientAddress('127.0.0.1', '100.64.0.7'), '127.0.0.1');
      }
    } finally {
      core.config.tailscale_serve = serve;
    }
  } finally {
    if (was === undefined) delete process.env.VIGIL_TRUSTED_PROXIES;
    else process.env.VIGIL_TRUSTED_PROXIES = was;
  }
});

// ================================================================== the record
test('the policy: safe defaults, checked bounds, and a typo is refused instead of meaning "off"', () => {
  const root = freshCore();
  const p = securityPolicy();
  assert.equal(p.accounts.sign_up, 'off', 'a fresh install takes no sign-ups');
  assert.deepEqual(
    [p.two_step.required, p.password.block_common, p.lockout.attempts, p.sessions.idle_min, p.sessions.absolute_hours, p.version],
    ['off', true, 5, 720, 168, 0],
  );
  const base = builtinPolicy();
  assert.equal(
    code(() => cleanPolicy({ two_step: { requried: 'everyone' } }, base)),
    'err.policy.unknownField',
  );
  assert.equal(
    code(() => cleanPolicy({ twostep: {} }, base)),
    'err.policy.unknownField',
  );
  assert.equal(
    code(() => cleanPolicy({ two_step: { required: 'all' } }, base)),
    'err.policy.notOneOf',
  );
  assert.equal(
    code(() => cleanPolicy({ two_step: { required: 'groups', groups: [] } }, base)),
    'err.policy.nameAGroup',
  );
  assert.equal(
    code(() => cleanPolicy({ lockout: { attempts: 1 } }, base)),
    'err.policy.aNumberOutOfRange',
  );
  assert.equal(
    code(() => cleanPolicy({ lockout: { notify_admins: 'yes' } }, base)),
    'err.policy.notYesOrNo',
  );
  assert.equal(
    code(() => cleanPolicy({ networks: { admin_cidrs: ['10.0.0.0/8', 'office'] } }, base)),
    'err.policy.notANetwork',
  );
  // sessions only tighten what the environment sets: longer than its limits is refused
  assert.equal(
    code(() => cleanPolicy({ sessions: { absolute_hours: 169 } }, base)),
    'err.policy.aNumberOutOfRange',
  );
  assert.equal(
    code(() => cleanPolicy({ sessions: { idle_min: 721 } }, base)),
    'err.policy.aNumberOutOfRange',
  );
  assert.equal(
    code(() => cleanPolicy({ password: { min_length: 6 } }, base)),
    'err.policy.aNumberOutOfRange',
  );
  // a save: the version counts up, only what was sent changes, and what changed is said
  const r = setPolicy({ lockout: { attempts: 3 }, networks: { admin_cidrs: ['10.1.2.3/8'] } }, root);
  assert.deepEqual(
    [r.record.version, r.record.lockout.attempts, r.record.lockout.lock_min, r.record.networks.admin_cidrs],
    [1, 3, 15, ['10.0.0.0/8']],
  );
  assert.deepEqual(r.changes, ['lockout.attempts: 5 → 3', 'networks.admin_cidrs: none → 10.0.0.0/8']);
  assert.equal(securityPolicy().lockout.attempts, 3);
});

test('the self-lockout guard: admin networks that do not hold the address a save comes from are refused', () => {
  freshCore();
  const next = cleanPolicy({ networks: { admin_cidrs: ['10.0.0.0/8'] } }, builtinPolicy());
  assert.equal(selfLockout(next, '203.0.113.9')?.code, 'err.policy.yourAddressIsOutside');
  assert.equal(selfLockout(next, undefined)?.code, 'err.policy.yourAddressIsOutside', 'an address Core was not told is outside');
  assert.equal(selfLockout(next, '10.9.9.9'), undefined);
  assert.equal(selfLockout(builtinPolicy(), '203.0.113.9'), undefined, 'no networks: nobody is outside');
});

test('the environment: VIGIL_SECURITY_POLICY sets the defaults, a bad one stops Core, and locked means locked', () => {
  const was = { p: process.env.VIGIL_SECURITY_POLICY, l: process.env.VIGIL_SECURITY_POLICY_LOCKED, s: process.env.VIGIL_SIGN_UPS };
  try {
    process.env.VIGIL_SECURITY_POLICY = JSON.stringify({ two_step: { required: 'everyone', grace_days: 0 }, lockout: { attempts: 4 } });
    process.env.VIGIL_SIGN_UPS = 'approval';
    const root = freshCore();
    assert.deepEqual(
      [securityPolicy().two_step.required, securityPolicy().lockout.attempts, securityPolicy().accounts.sign_up],
      ['everyone', 4, 'approval'],
    );
    // a saved policy is laid over the environment's
    setPolicy({ lockout: { attempts: 6 } }, root);
    assert.deepEqual([securityPolicy().lockout.attempts, securityPolicy().two_step.required], [6, 'everyone']);
    // locked: the environment's policy is the policy, and a save is refused
    process.env.VIGIL_SECURITY_POLICY_LOCKED = '1';
    forgetPolicyCache();
    assert.equal(securityPolicy().lockout.attempts, 4);
    assert.equal(
      code(() => setPolicy({ lockout: { attempts: 9 } }, root)),
      'err.policy.lockedByTheEnvironment',
    );
    delete process.env.VIGIL_SECURITY_POLICY_LOCKED;
    process.env.VIGIL_SECURITY_POLICY = '{"two_step":{"required":"sometimes"}}';
    forgetPolicyCache();
    assert.throws(() => securityPolicy(), /VIGIL_SECURITY_POLICY/);
    process.env.VIGIL_SECURITY_POLICY = 'not json';
    forgetPolicyCache();
    assert.throws(() => securityPolicy(), /not JSON/);
  } finally {
    for (const [k, v] of [
      ['VIGIL_SECURITY_POLICY', was.p],
      ['VIGIL_SECURITY_POLICY_LOCKED', was.l],
      ['VIGIL_SIGN_UPS', was.s],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    forgetPolicyCache();
  }
});

// ================================================================== passwords
test('passwords: length by characters, the common list (any case), the account name inside, and no composition rules', () => {
  const root = freshCore();
  assert.equal(
    code(() => checkPassword('short')),
    'err.users.passwordsAreAtLeastNCharacters',
  );
  // the bundled list: thousands of the most used passwords of eight characters or more
  for (const common of ['password', 'PASSWORD', 'Password1', '12345678', 'qwertyuiop', 'iloveyou1', 'Football1'])
    assert.equal(
      code(() => checkPassword(common)),
      'err.policy.thatPasswordIsCommon',
      common,
    );
  assert.equal(
    code(() => checkPassword('xk-ada.lovelace-77', { username: 'ada.lovelace' })),
    'err.policy.thePasswordHoldsTheUsername',
  );
  assert.equal(
    code(() => checkPassword('my-ADA.lovelace-pw', { username: 'ada.lovelace@example.com' })),
    'err.policy.thePasswordHoldsTheUsername',
    'the part before the @ counts too',
  );
  // a three-letter name is in too many good passwords to refuse them for it
  assert.equal(
    code(() => checkPassword('the bob stays here', { username: 'bob' })),
    'nothing thrown',
  );
  // NIST: no rules about which characters. All lowercase, all digits (uncommon), spaces and other scripts are fine
  for (const fine of ['correct horse battery', '8471930265847193', 'pässwörter sind gut', 'только буквы'])
    assert.equal(
      code(() => checkPassword(fine, { username: 'ada.lovelace' })),
      'nothing thrown',
      fine,
    );
  assert.equal(
    code(() => checkPassword('x'.repeat(129))),
    'err.policy.passwordsAreAtMostNCharacters',
  );
  // eight characters that are four emoji pairs are eight characters, not sixteen
  assert.equal(
    code(() => checkPassword('🙂🙃🙂🙃🙂🙃🙂')),
    'err.users.passwordsAreAtLeastNCharacters',
  );
  setPolicy({ password: { min_length: 14, block_common: false, block_username: false } }, root);
  assert.equal(
    code(() => checkPassword('thirteen-char')),
    'err.users.passwordsAreAtLeastNCharacters',
  );
  assert.equal(
    code(() => checkPassword('Password1')),
    'err.users.passwordsAreAtLeastNCharacters',
  );
  assert.equal(
    code(() => checkPassword('ada.lovelace-password', { username: 'ada.lovelace' })),
    'nothing thrown',
  );
});

// ================================================================== lockout
test('lockout: counted in the database, so a restart forgets none; the window, the doubling, and what clears it', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    freshCore();
    const ada = person('ada');
    const key = accountKey('ada', ada.id);
    for (let i = 1; i <= 4; i++) assert.equal(failed(key), 0, `try ${i} does not lock`);
    assert.equal(lockedSeconds(key), 0);
    // a restart between the fourth and the fifth try: the same data dir, a new process's view of it
    forgetPolicyCache();
    initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
    assert.equal(failed(key), 15 * 60, 'the fifth try locks, counted across the restart');
    assert.equal(
      code(() => throttle(key)),
      'err.authRoutes.tooManyAttemptsTryAgainIn',
    );
    assert.equal(accountLockedUntil(ada.id), T0 + 15 * 60_000);
    // another restart: still locked
    forgetPolicyCache();
    initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
    assert.equal(lockedSeconds(key), 15 * 60);
    // a try while it waits does not make it wait longer
    assert.equal(failed(key), 0);
    assert.equal(lockedSeconds(key), 15 * 60);
    // the lock runs out; five more wrong tries lock it for twice as long
    mock.timers.setTime(T0 + 15 * 60_000 + 1000);
    assert.equal(lockedSeconds(key), 0);
    for (let i = 1; i <= 4; i++) failed(key);
    assert.equal(failed(key), 30 * 60);
    // an admin's unlock forgets everything; the next lock is the first again
    assert.equal(unlockAccount(ada.id), true);
    assert.equal(lockedSeconds(key), 0);
    for (let i = 1; i <= 4; i++) failed(key);
    assert.equal(failed(key), 15 * 60);
    passed(key);
    assert.equal(lockedSeconds(key), 0);
    // tries older than the window count for nothing
    for (let i = 1; i <= 4; i++) failed(key);
    mock.timers.setTime(Date.now() + 16 * 60_000);
    assert.equal(failed(key), 0, 'four old tries and one new are one try');
    // a name no account has waits the same way (the answer does not say which names exist), under a hash of the name
    const ghost = accountKey('Nobody-Here');
    assert.equal(ghost, accountKey('nobody-here'));
    assert.ok(!ghost.includes('nobody'), 'a typed name (it may be a password) is not stored');
    for (let i = 1; i <= 4; i++) failed(ghost);
    assert.equal(failed(ghost), 15 * 60);
    // an address has its own count and threshold
    for (let i = 1; i < 20; i++) assert.equal(failed(addressKey('198.51.100.7'), { threshold: 20 }), 0);
    assert.ok(failed(addressKey('198.51.100.7'), { threshold: 20 }) > 0);
  } finally {
    mock.timers.reset();
  }
});

test('lockout: wrong passwords from one address never shut the account for another; many addresses still do', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    const ada = person('ada');
    const MINUTE = 60_000;
    const waits = (t: ReturnType<typeof signInTries>) => code(() => t.throttle()) === 'err.authRoutes.tooManyAttemptsTryAgainIn';
    const attacker = signInTries('ada', ada.id, '198.51.100.7');
    const owner = signInTries('ADA', ada.id, '203.0.113.9');
    // five wrong passwords from one address: that address waits, at that account only
    for (let i = 1; i <= 4; i++) assert.deepEqual(attacker.wrong(), { account_address: 0, account: 0, address: 0 }, `try ${i}`);
    assert.deepEqual(attacker.wrong(), { account_address: 15 * 60, account: 0, address: 0 });
    assert.equal(waits(attacker), true);
    assert.equal(waits(owner), false, 'the right password from another address is still looked at');
    assert.equal(waits(signInTries('root', root.id, '198.51.100.7')), false, 'and the address may still sign in to another account');
    assert.equal(accountLockedUntil(ada.id), T0 + 15 * MINUTE, 'the users list says a sign-in to the account waits');
    // the owner signing in forgets their own tries, never the attacker's
    owner.wrong();
    owner.right();
    assert.equal(waits(attacker), true);
    // an admin's unlock forgets every address's tries at the account
    assert.equal(unlockAccount(ada.id), true);
    assert.equal(waits(attacker), false);
    assert.equal(accountLockedUntil(ada.id), 0);

    // the policy that lets one address try most often (three tries, a one minute lock, a day's window): two days of
    // trying whenever it may, and the account never waits for anyone else
    setPolicy({ lockout: { attempts: 3, window_min: 1440, lock_min: 1 } }, root);
    let tries = 0;
    for (let minute = 0; minute < 2 * 1440; minute++) {
      mock.timers.setTime(T0 + minute * MINUTE);
      while (!waits(attacker)) {
        attacker.wrong();
        tries++;
      }
      assert.equal(waits(owner), false, `after ${tries} wrong tries from one address, minute ${minute}`);
    }
    assert.ok(tries >= 30, `the address did try: ${tries}`);

    // tries spread over many addresses are still counted for the account: twenty times the policy's count shut it for
    // everyone, so guessing from a thousand addresses is no faster than from twenty
    unlockAccount(ada.id);
    setPolicy({ lockout: { attempts: 5, window_min: 15, lock_min: 15 } }, root);
    mock.timers.setTime(T0 + 10 * 1440 * MINUTE);
    let shut = 0;
    let guesses = 0;
    for (let a = 1; a <= 200 && !shut; a++) {
      const one = signInTries('ada', ada.id, `192.0.2.${a}`);
      for (let i = 0; i < 4 && !shut; i++) {
        shut = one.wrong().account;
        guesses++;
      }
    }
    assert.deepEqual([guesses, shut], [100, 15 * 60]);
    assert.equal(waits(owner), true);
    assert.equal(waits(signInTries('ada', ada.id, '192.0.2.250')), true, 'a new address gets no new guesses');
    assert.equal(waits(signInTries('root', root.id, '203.0.113.9')), false);

    // one IPv6 host has a whole /64: its addresses are one, another network is another
    unlockAccount(ada.id);
    for (let i = 1; i <= 5; i++) signInTries('ada', ada.id, `2001:db8:1:2::${i}`).wrong();
    assert.equal(waits(signInTries('ada', ada.id, '2001:db8:1:2:aaaa:bbbb:cccc:dddd')), true);
    assert.equal(waits(signInTries('ada', ada.id, '2001:db8:1:3::1')), false);
    assert.equal(addressKey('2001:db8:1:2::9'), addressKey('2001:db8:1:2:ffff::1'));
    assert.notEqual(addressKey('198.51.100.7'), addressKey('198.51.100.8'));

    // a name no account has is counted the same way, so the answers do not say which names exist
    const ghost = signInTries('nobody-here', undefined, '198.51.100.7');
    for (let i = 1; i <= 4; i++) assert.equal(ghost.wrong().account_address, 0);
    assert.equal(ghost.wrong().account_address, 15 * 60);
    assert.equal(waits(signInTries('Nobody-Here', undefined, '203.0.113.9')), false);
  } finally {
    mock.timers.reset();
  }
});

// ================================================================== sessions
test('session limits: the policy tightens them, also for sessions that are open already', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    const ada = person('ada');
    const old = sessionToken(ada, { method: 'password' });
    mock.timers.setTime(T0 + 3 * HOUR);
    assert.equal(userFromSession(old)?.id, ada.id);
    // the absolute limit is tightened to two hours: a session three hours old ends now
    setPolicy({ sessions: { absolute_hours: 2, idle_min: 10 } }, root);
    assert.equal(userFromSession(old), null);
    const fresh = sessionToken(ada, { method: 'password' });
    assert.equal(listSessions(ada.id)[0]!.expires_at, Date.now() + 2 * HOUR);
    mock.timers.setTime(Date.now() + 9 * 60_000);
    assert.equal(userFromSession(fresh)?.id, ada.id);
    mock.timers.setTime(Date.now() + 11 * 60_000);
    assert.equal(userFromSession(fresh), null, 'ten idle minutes');
  } finally {
    mock.timers.reset();
  }
});

// ================================================================== two-step
test('required two-step: past the grace a session may only enrol, at every door, and the moment the policy says so', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    const ada = person('ada');
    const bea = enrol(person('bea'));
    const token = sessionToken(ada, { method: 'password' });
    const beas = sessionToken(bea, { method: 'password', second_factor: 'totp' });
    const { key, secret } = createApiKey(ada.id, 'ci');
    assert.equal(userFromSession(token)?.id, ada.id);
    // the policy asks everyone, with three days of grace: ada's open session carries on, with a deadline
    setPolicy({ two_step: { required: 'everyone', grace_days: 3 } }, root);
    assert.equal(userFromSession(token)?.id, ada.id, 'within the grace');
    assert.equal(userFromApiKey(key, secret, '127.0.0.1')?.id, ada.id);
    // used through the grace (so it never goes idle), it is a full session until the last moment of it
    for (let h = 6; h < 72; h += 6) {
      mock.timers.setTime(T0 + h * HOUR);
      assert.equal(userFromSession(token)?.id, ada.id, `+${h} h`);
      userFromSession(beas);
    }
    // the grace is over: the session that was open before is nobody now, without signing in again
    mock.timers.setTime(T0 + 3 * DAY + 1000);
    assert.equal(userFromSession(token), null, 'the default door is shut');
    assert.equal(userFromSession(token, { touch: false }), null, "the socket's door too");
    const enrolling = userFromSession(token, { restricted: true });
    assert.deepEqual([enrolling?.id, enrolling?.restricted], [ada.id, 'enroll_two_step'], 'only the routes that ask for it get the person');
    assert.equal(listSessions(ada.id)[0]!.restricted, 'enroll_two_step');
    // nor does an API key made during the grace keep working
    assert.equal(userFromApiKey(key, secret, '127.0.0.1'), null);
    assert.equal(userForKey(key), null);
    // someone enrolled is untouched, and a new session of ada's is restricted from its first moment
    assert.equal(userFromSession(beas)?.id, bea.id);
    assert.equal(userFromSession(sessionToken(getUser(ada.id)!, { method: 'password' })), null);
    // enrolling lifts it at once, for the session that was restricted
    enrol(ada);
    assert.equal(userFromSession(token)?.restricted, undefined);
    assert.equal(userFromSession(token)?.id, ada.id);
    assert.equal(userFromApiKey(key, secret, '127.0.0.1')?.id, ada.id);
    // the first admin is asked like everyone; a service user never is
    assert.equal(userFromSession(sessionToken(root, { method: 'password' })), null);
    const svc = createUser({ username: 'deploy-bot', service: true });
    const sk = createApiKey(svc.id, 'bot');
    assert.equal(userFromApiKey(sk.key, sk.secret, '127.0.0.1')?.id, svc.id);
  } finally {
    mock.timers.reset();
  }
});

test('required two-step for groups and for admins: only who is covered, and joining a group covers at once', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = enrol(freshCore());
    const ada = person('ada');
    const bea = person('bea');
    const cy = person('cy', { admin: true });
    const ops = group('ops', [ada.id]);
    group('others', [bea.id]);
    const t = (u: User) => userFromSession(sessionToken(getUser(u.id)!, { method: 'password' }));
    setPolicy({ two_step: { required: 'groups', groups: [ops], grace_days: 0 } }, root);
    assert.equal(t(ada), null, 'in the group: must enrol');
    assert.equal(t(bea)?.id, bea.id, 'in another group: not asked');
    assert.equal(t(cy)?.id, cy.id, 'an admin outside the group: not asked');
    // bea joins the group: covered at the next request, with no sign-in between
    const beas = sessionToken(bea, { method: 'password' });
    assert.equal(userFromSession(beas)?.id, bea.id);
    core.db.run(
      'UPDATE user_groups SET data = ? WHERE id = ?',
      JSON.stringify({ everyone: false, users: [ada.id, bea.id], all: {}, updated_at: Date.now() }),
      ops,
    );
    assert.equal(userFromSession(beas), null);
    // admins only: the admin is asked, the others no longer are
    setPolicy({ two_step: { required: 'admins', grace_days: 0 } }, root);
    assert.equal(t(cy), null);
    assert.equal(t(ada)?.id, ada.id);
    // an "everyone" group covers everyone
    const all = group('all', [], true);
    setPolicy({ two_step: { required: 'groups', groups: [all], grace_days: 0 } }, root);
    assert.equal(t(ada), null);
    // off: nobody is asked
    setPolicy({ two_step: { required: 'off' } }, root);
    assert.equal(t(ada)?.id, ada.id);
  } finally {
    mock.timers.reset();
  }
});

test("the provider's second factor: its amr is read strictly, and counts only while the policy trusts it", () => {
  // RFC 8176: mfa, otp, hwk, swk say more than a password was asked
  for (const yes of [['pwd', 'mfa'], ['otp'], ['hwk'], ['swk'], ['PWD', 'MFA']])
    assert.equal(amrSaysSecondFactor(yes), true, JSON.stringify(yes));
  for (const no of [['pwd'], [], undefined, null, 'mfa', 'pwd mfa', { mfa: true }, [['mfa']], [1], ['mfax'], ['sms-ish']])
    assert.equal(amrSaysSecondFactor(no), false, JSON.stringify(no));
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = enrol(freshCore());
    const ada = person('ada');
    setPolicy({ two_step: { required: 'everyone', grace_days: 0, trust_provider_mfa: true } }, root);
    // a single sign-on session the provider vouched for is a full session; a plain one is not
    const vouched = sessionToken(ada, { method: 'oidc', second_factor: 'provider' });
    assert.equal(userFromSession(vouched)?.id, ada.id);
    assert.equal(userFromSession(sessionToken(ada, { method: 'oidc' })), null);
    // the policy stops trusting the provider: the session that leaned on it may only enrol, at once
    setPolicy({ two_step: { trust_provider_mfa: false } }, root);
    assert.equal(userFromSession(vouched), null);
  } finally {
    mock.timers.reset();
  }
});

// ================================================================== networks
test('admin networks: an admin outside them is no admin for that request, by session and by key; inside, they are', () => {
  const root = freshCore();
  const ada = person('ada', { admin: true });
  const app = resource('App', 'shop');
  const token = sessionToken(ada, { method: 'password' });
  const { key, secret } = createApiKey(ada.id, 'laptop');
  setPolicy({ networks: { admin_cidrs: ['10.0.0.0/8'] } }, root);
  const inside = userFromSession(token, { ip: '10.4.4.4' })!;
  assert.deepEqual([inside.admin, inside.admin_outside_network], [true, undefined]);
  assert.ok(can(inside, { type: 'App', id: app }, 'Manage'));
  const outside = userFromSession(token, { ip: '203.0.113.9' })!;
  assert.deepEqual([outside.admin, outside.super_admin, outside.admin_outside_network], [false, false, true]);
  assert.ok(!can(outside, { type: 'App', id: app }, 'View'), 'no admin, no grants: nothing');
  // a caller that passes no address is outside any network (never inside by omission)
  assert.equal(userFromSession(token)!.admin, false);
  // the super admin too
  assert.equal(userFromSession(sessionToken(root, { method: 'password' }), { ip: '203.0.113.9' })!.super_admin, false);
  // a whole API key is its person: the same rule, and a key's own "its person is an admin" mark goes too
  const viaKey = userFromApiKey(key, secret, '203.0.113.9')!;
  assert.deepEqual([viaKey.admin, viaKey.key_scope?.person_admin, viaKey.admin_outside_network], [false, false, true]);
  assert.ok(!can(viaKey, { type: 'App', id: app }, 'View'));
  assert.equal(userFromApiKey(key, secret, '10.4.4.4')!.admin, true);
  assert.equal(userForKey(key, '203.0.113.9')!.admin, false, 'asked again later from outside: still no admin');
  // someone who is no admin is the same from anywhere
  const bea = person('bea');
  assert.equal(userFromSession(sessionToken(bea, { method: 'password' }), { ip: '203.0.113.9' })!.admin_outside_network, undefined);
});

test("an API key's networks: refused from outside them (said in the audit log, once a minute), and a new key gets the policy's default", () => {
  const root = freshCore();
  const ada = person('ada');
  const k = createApiKey(ada.id, 'ci', 0, { access: 'Manage', where: {} }, ['10.0.0.0/8', '2001:db8::/32']);
  assert.equal(userFromApiKey(k.key, k.secret, '10.1.1.1')?.id, ada.id);
  assert.equal(userFromApiKey(k.key, k.secret, '2001:db8::7')?.id, ada.id);
  assert.equal(userFromApiKey(k.key, k.secret, '203.0.113.9'), null);
  assert.equal(userFromApiKey(k.key, k.secret, undefined), null, 'no address is no network');
  assert.equal(userFromApiKey(k.key, k.secret, '203.0.113.9'), null);
  const refused = listAuditEvents({ limit: 50 }).events.filter((e) => e.action === 'api_key.refused_network');
  assert.equal(refused.filter((e) => e.ip === '203.0.113.9').length, 1, 'two refusals from one address in a minute are one event');
  assert.deepEqual([refused[0]!.outcome, refused[0]!.target_name, refused[0]!.credential], ['denied', 'ci', k.key]);
  assert.ok(!JSON.stringify(refused).includes(k.secret), 'the secret is in no event');
  // a wrong secret from outside is just a wrong secret: no event tells an outsider the key exists
  const before = actions().filter((a) => a === 'api_key.refused_network').length;
  assert.equal(userFromApiKey(k.key, 'S-wrong', '198.51.100.1'), null);
  assert.equal(actions().filter((a) => a === 'api_key.refused_network').length, before);
  // the policy's default for new keys
  setPolicy({ networks: { api_key_default_cidrs: ['192.168.0.0/16'] } }, root);
  const d = createApiKey(ada.id, 'new');
  assert.deepEqual(listApiKeys(ada.id).find((x) => x.key === d.key)!.allowed_cidrs, ['192.168.0.0/16']);
  assert.equal(userFromApiKey(d.key, d.secret, '10.1.1.1'), null);
  assert.equal(userFromApiKey(d.key, d.secret, '192.168.3.3')?.id, ada.id);
});

test('required two-step: who joins a covered group, or becomes an admin, later has the full time from then; the others keep theirs', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    const ada = person('ada');
    const ben = person('ben');
    const ops = group('ops', [ada.id]);
    const due = (u: User) => twoStepStatusOf(getUser(u.id)!).deadline;
    setPolicy({ two_step: { required: 'groups', groups: [ops], grace_days: 7 } }, root);
    assert.equal(due(ada), T0 + 7 * DAY);
    assert.equal(due(ben), 0, 'nothing is asked of him');
    mock.timers.setTime(T0 + 40 * DAY);
    core.db.run('UPDATE user_groups SET data = ? WHERE id = ?', JSON.stringify({ everyone: false, users: [ada.id, ben.id], all: {} }), ops);
    noteTwoStepCover();
    mock.timers.setTime(T0 + 41 * DAY);
    assert.equal(due(ben), T0 + 47 * DAY, 'counted from when he joined');
    assert.equal(due(ada), T0 + 7 * DAY, 'hers is what it was');
    // another part of the policy saved moves nobody's date
    setPolicy({ lockout: { attempts: 6 } }, root);
    assert.deepEqual([due(ben), due(ada)], [T0 + 47 * DAY, T0 + 7 * DAY]);
    // out of it and in again: the requirement begins again
    core.db.run('UPDATE user_groups SET data = ? WHERE id = ?', JSON.stringify({ everyone: false, users: [ada.id], all: {} }), ops);
    noteTwoStepCover();
    assert.equal(due(ben), 0);
  } finally {
    mock.timers.reset();
  }
});

test('required two-step, an install from 1.1.3: everyone it asks already keeps the deadline they have', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    const ada = person('ada');
    setPolicy({ two_step: { required: 'everyone', grace_days: 7 } }, root);
    // as 1.1.3 left the store: nothing noted about anyone
    core.db.run("DELETE FROM kv WHERE key LIKE 'two_step_from%'");
    mock.timers.setTime(T0 + 3 * DAY);
    noteTwoStepCover();
    assert.equal(twoStepStatusOf(getUser(ada.id)!).deadline, T0 + 7 * DAY);
  } finally {
    mock.timers.reset();
  }
});

test('a policy that names a deleted group: other parts are saved, the group leaves with the save, and the last one stays named', () => {
  const root = freshCore();
  const ops = group('ops', []);
  const dev = group('dev', []);
  const exists = (g: string) => core.db.get<{ id: string }>('SELECT id FROM user_groups WHERE id = ?', g)?.id;
  const save = (part: object) => storePolicy(cleanPolicy(part, policyOf(securityPolicy()), { groupExists: exists }), root);
  save({ two_step: { required: 'groups', groups: [ops, dev] } });
  assert.equal(
    code(() => refuseWhilePolicyNames({ id: ops, name: 'ops' })),
    'err.policy.theGroupIsNamed',
  );
  core.db.run('DELETE FROM user_groups WHERE id = ?', ops);
  save({ lockout: { attempts: 6 } });
  assert.deepEqual(securityPolicy().two_step.groups, [dev]);
  core.db.run('DELETE FROM user_groups WHERE id = ?', dev);
  save({ lockout: { attempts: 7 } });
  assert.deepEqual([securityPolicy().two_step.required, securityPolicy().two_step.groups], ['groups', [dev]], 'never nobody, unsaid');
  assert.equal(
    code(() => save({ two_step: { groups: ['nonesuch'] } })),
    'err.policy.noSuchGroup',
  );
  save({ two_step: { required: 'off' } });
  assert.deepEqual([securityPolicy().two_step.required, securityPolicy().lockout.attempts], ['off', 7]);
});

test('the shell clears the admin networks while Core runs: the policy in force is the stored one, whatever Core read before', () => {
  const root = freshCore();
  setPolicy({ networks: { admin_cidrs: ['10.0.0.0/8'] } }, root);
  assert.deepEqual(securityPolicy().networks.admin_cidrs, ['10.0.0.0/8']);
  // as another process leaves it
  const stored = core.db.kvGet<any>('security_policy');
  core.db.kvSet('security_policy', { ...stored, networks: { ...stored.networks, admin_cidrs: [] } });
  assert.deepEqual(securityPolicy().networks.admin_cidrs, []);
});

test("VIGIL_SECURITY_POLICY names a group by its name: its members are asked, though the group's id is Core's own", () => {
  try {
    freshCore();
    const ada = person('ada');
    group('ops', [ada.id]);
    process.env.VIGIL_SECURITY_POLICY = JSON.stringify({ two_step: { required: 'groups', groups: ['ops'] } });
    forgetPolicyCache();
    assert.equal(twoStepStatusOf(getUser(ada.id)!).required, true);
  } finally {
    delete process.env.VIGIL_SECURITY_POLICY;
    forgetPolicyCache();
  }
});

// ================================================================== API keys
test("API keys: a lifetime over the policy's maximum is refused, an expiry may be required, and old keys are listed, never changed silently", () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    const ada = person('ada');
    const forever = createApiKey(ada.id, 'forever');
    checkKeyExpiry(0);
    setPolicy({ api_keys: { max_days: 30 } }, root);
    assert.equal(
      code(() => checkKeyExpiry(0)),
      'err.policy.keysExpireWithinNDays',
      'a key that never expires outlives every maximum',
    );
    assert.equal(
      code(() => checkKeyExpiry(T0 + 31 * DAY)),
      'err.policy.keysExpireWithinNDays',
    );
    assert.equal(
      code(() => checkKeyExpiry(T0 + 30 * DAY)),
      'nothing thrown',
    );
    // the key made before still works, and is listed as over the policy
    assert.equal(userFromApiKey(forever.key, forever.secret, '127.0.0.1')?.id, ada.id);
    assert.equal(keyOverPolicy({ expires: 0 }), true);
    assert.equal(keyOverPolicy({ expires: T0 + 10 * DAY }), false);
    // an old key given the policy's longest life today is over it no more, however long ago it was made
    mock.timers.setTime(T0 + 20 * DAY);
    assert.equal(keyOverPolicy({ expires: T0 + 50 * DAY }), false, 'capped: thirty days from now');
    assert.equal(keyOverPolicy({ expires: T0 + 52 * DAY }), true);
    mock.timers.setTime(T0);
    setPolicy({ api_keys: { max_days: 0, require_expiry: true } }, root);
    assert.equal(
      code(() => checkKeyExpiry(0)),
      'err.policy.keysNeedAnExpiry',
    );
    assert.equal(
      code(() => checkKeyExpiry(T0 + 900 * DAY)),
      'nothing thrown',
    );
  } finally {
    mock.timers.reset();
  }
});

test("the idle-key job: a key nobody used for the policy's days is turned off, said in the audit log, and stays listed", () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    const ada = person('ada');
    const used = createApiKey(ada.id, 'used');
    const idle = createApiKey(ada.id, 'idle');
    const never = createApiKey(ada.id, 'never-used');
    assert.equal(disableIdleKeys(), 0, 'no limit set: nothing is turned off');
    setPolicy({ api_keys: { idle_days: 30 } }, root);
    mock.timers.setTime(T0 + 20 * DAY);
    assert.ok(userFromApiKey(used.key, used.secret, '127.0.0.1'));
    assert.ok(userFromApiKey(idle.key, idle.secret, '127.0.0.1'));
    mock.timers.setTime(T0 + 45 * DAY);
    assert.ok(userFromApiKey(used.key, used.secret, '127.0.0.1'), 'used 25 days ago, and now');
    mock.timers.setTime(T0 + 51 * DAY);
    // idle was last used 31 days ago; never-used was made 51 days ago and never used; used was used 6 days ago
    assert.equal(disableIdleKeys(), 2);
    assert.equal(userFromApiKey(idle.key, idle.secret, '127.0.0.1'), null);
    assert.equal(userFromApiKey(never.key, never.secret, '127.0.0.1'), null);
    assert.ok(userFromApiKey(used.key, used.secret, '127.0.0.1'));
    const listed = listApiKeys(ada.id);
    assert.deepEqual(
      listed
        .filter((k) => k.disabled_at)
        .map((k) => [k.name, k.disabled_reason])
        .sort(),
      [
        ['idle', 'idle'],
        ['never-used', 'idle'],
      ],
    );
    assert.equal(actions().filter((a) => a === 'api_key.disabled').length, 2);
    assert.equal(disableIdleKeys(), 0, 'a key that is off is not turned off again');
    // a refused use of a key that is off does not count as use
    assert.equal(listed.find((k) => k.name === 'idle')!.last_used_at, T0 + 20 * DAY);
  } finally {
    mock.timers.reset();
  }
});

// ================================================================== invitations
test('invitations: one account for each link; used twice, run out, revoked, or from a sender who is gone, it makes none', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const root = freshCore();
    assert.equal(securityPolicy().accounts.sign_up, 'off', 'sign-ups are closed: invitations are the way in');
    const ops = group('ops', []);
    const { invitation, token } = createInvitation({ username: 'ada', email: 'ada@example.com', groups: ['ops'], expires_hours: 24 }, root);
    assert.deepEqual([invitation.state, invitation.groups, invitation.admin], ['open', [ops], false]);
    // only the token's hash is kept
    const stored = JSON.stringify(core.db.all('SELECT * FROM invitations'));
    assert.ok(!stored.includes(token));
    assert.equal(openInvitation(token)?.username, 'ada');
    assert.equal(openInvitation(`${token}x`), undefined);
    assert.equal(
      code(() => createInvitation({ username: 'ada' }, root)),
      'err.lifecycle.alreadyInvited',
    );
    assert.equal(
      code(() => createInvitation({ username: 'root' }, root)),
      'err.users.usernameIsTaken',
    );
    assert.equal(
      code(() => createInvitation({ username: 'x', expires_hours: 169 }, root)),
      'err.lifecycle.anInvitationLastsUpTo',
    );
    // accepted: the account is enabled though sign-ups are closed, in the group, and the link is spent
    const ada = acceptInvitation(token, makeInvitedLocal('ada-password-77'), { method: 'password' });
    assert.deepEqual([ada.username, ada.enabled, ada.admin], ['ada', true, false]);
    assert.ok(JSON.parse(core.db.get<{ data: string }>('SELECT data FROM user_groups WHERE id = ?', ops)!.data).users.includes(ada.id));
    assert.equal(openInvitation(token), undefined);
    assert.equal(
      code(() => acceptInvitation(token, makeInvitedLocal('other-password-77'), { method: 'password' })),
      'err.lifecycle.thisInvitationIsOver',
      'a second use makes no second account',
    );
    assert.equal(core.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE username = 'ada'")!.n, 1);
    assert.deepEqual(
      actions().filter((a) => a.startsWith('user.invit')),
      ['user.invited', 'user.invitation_accepted'],
    );
    // run out
    const late = createInvitation({ username: 'bea', expires_hours: 1 }, root);
    mock.timers.setTime(T0 + HOUR + 1);
    assert.equal(openInvitation(late.token), undefined);
    assert.equal(
      code(() => acceptInvitation(late.token, makeInvitedLocal('bea-password-77'), { method: 'password' })),
      'err.lifecycle.thisInvitationIsOver',
    );
    assert.equal(getUser('bea'), undefined);
    // revoked
    const gone = createInvitation({ username: 'cy' }, root);
    assert.equal(revokeInvitation(gone.invitation.id, root), true);
    assert.equal(
      code(() => acceptInvitation(gone.token, makeInvitedLocal('cy-password-777'), { method: 'password' })),
      'err.lifecycle.thisInvitationIsOver',
    );
    assert.equal(revokeInvitation(gone.invitation.id, root), false);
    // an admin role is a super admin's to give
    const dee = person('dee', { admin: true });
    assert.equal(
      code(() => createInvitation({ username: 'eve', admin: true }, dee)),
      'err.usersAdmin.onlyASuperAdminCanMake',
    );
    const boss = createInvitation({ username: 'eve', admin: true }, root);
    assert.equal(acceptInvitation(boss.token, makeInvitedLocal('eve-password-77'), { method: 'password' }).admin, true);
    // the sender is deactivated before the link is used: it makes no account (a way back in is not left behind)
    const backdoor = createInvitation({ username: 'mallory' }, dee);
    deactivateUser(dee, { by: root });
    assert.equal(openInvitation(backdoor.token), undefined);
    assert.equal(
      code(() => acceptInvitation(backdoor.token, makeInvitedLocal('mal-password-77'), { method: 'password' })),
      'err.lifecycle.thisInvitationIsOver',
    );
    // a name taken between the invitation and its use leaves the invitation open (nothing half-made)
    const fay = createInvitation({ username: 'fay' }, root);
    person('fay');
    assert.equal(
      code(() => acceptInvitation(fay.token, makeInvitedLocal('fay-password-77'), { method: 'password' })),
      'err.users.usernameIsTaken',
    );
    assert.equal(openInvitation(fay.token)?.username, 'fay');
  } finally {
    mock.timers.reset();
  }
});

// ================================================================== deactivation
test('deactivation ends everything at once: sessions, API keys, reveal grants; reactivating does not bring keys back', () => {
  const root = freshCore();
  const ada = person('ada', { admin: true });
  const t1 = sessionToken(ada, { method: 'password' });
  const t2 = sessionToken(ada, { method: 'passkey' });
  const k1 = createApiKey(ada.id, 'ci');
  const k2 = createApiKey(ada.id, 'laptop');
  grant(t1, ada.id);
  grant(`key:${k1.key}`, ada.id);
  assert.ok(grantFor(t1, ada.id) && grantFor(`key:${k1.key}`, ada.id));
  // what every socket of theirs listens for, session-opened or key-opened (the socket itself closing: policy-api.test.ts)
  const heard: string[] = [];
  const off = bus.on((e) => void ((e.type === 'session_revoked' || e.type === 'user_deactivated') && heard.push(e.type)));
  const r = deactivateUser(ada, { by: root, reason: 'left the company' });
  off();
  assert.deepEqual(heard, ['session_revoked', 'session_revoked', 'user_deactivated']);
  assert.deepEqual(r, { sessions: 2, keys: 2, invitations: 0 });
  assert.equal(userFromSession(t1), null);
  assert.equal(userFromSession(t2, { restricted: true }), null);
  assert.equal(userFromApiKey(k1.key, k1.secret, '127.0.0.1'), null);
  assert.equal(userForKey(k2.key), null);
  assert.equal(grantFor(t1, ada.id), undefined);
  assert.equal(grantFor(`key:${k1.key}`, ada.id), undefined, 'a grant given to an API key goes too');
  const now = getUser(ada.id)!;
  assert.deepEqual([now.enabled, now.deactivated_reason, !!now.deactivated_at], [false, 'left the company', true]);
  const ev = listAuditEvents({ limit: 20 }).events.find((e) => e.action === 'user.disabled')!;
  assert.deepEqual([ev.details.count, ev.details.keys, ev.details.reason, ev.actor_name], [2, 2, 'left the company', 'root']);
  // enabled again: they can sign in, and every key is still off until it is turned on by hand
  reactivateUser(now, { by: root });
  assert.equal(getUser(ada.id)!.enabled, true);
  assert.equal(userFromSession(t1), null, 'an old session stays dead');
  assert.equal(userFromApiKey(k1.key, k1.secret, '127.0.0.1'), null);
  assert.deepEqual(
    listApiKeys(ada.id).map((k) => k.disabled_reason),
    ['account_deactivated', 'account_deactivated'],
  );
  assert.ok(userFromSession(sessionToken(getUser(ada.id)!, { method: 'password' })));
});

test('who must stay: the super admin and the last enabled admin are never deactivated', () => {
  const root = freshCore();
  assert.equal(
    code(() => deactivateUser(root, { by: root })),
    'err.lifecycle.theSuperAdminStays',
  );
  // the super admin role handed away, the old one is an admin like any other: the last one stays
  const ada = person('ada', { admin: true });
  updateStored(root.id, (d) => (d.super_admin = false));
  updateStored(ada.id, (d) => (d.enabled = false));
  assert.equal(
    code(() => deactivateUser(getUser(root.id)!, {})),
    'err.lifecycle.theLastAdminStays',
  );
  updateStored(ada.id, (d) => (d.enabled = true));
  // a service user that is an admin is nobody to hand Vigil to: it does not count
  const bot = createUser({ username: 'bot', service: true });
  updateStored(bot.id, (d) => (d.admin = true));
  deactivateUser(getUser(root.id)!, {});
  assert.equal(
    code(() => deactivateUser(getUser(ada.id)!, {})),
    'err.lifecycle.theLastAdminStays',
  );
  assert.equal(getUser(ada.id)!.enabled, true);
});

// ================================================================== holdings
test('holdings: what runs as a person moves only where the new owner has Manage; the rest is listed back', () => {
  const root = freshCore();
  const ada = person('ada');
  const bea = person('bea');
  const shop = resource('App', 'shop', ada.id);
  const blog = resource('App', 'blog', ada.id);
  const other = resource('App', 'other', bea.id);
  core.db.run("INSERT INTO tags (id, name, owner, color) VALUES ('t1', 'prod', ?, 'Slate')", ada.id);
  const bot = createUser({ username: 'ada-bot', service: true, created_by: ada.id });
  const h = holdingsOf(ada);
  assert.deepEqual(
    [h.resources.map((r) => r.name).sort(), h.tags.map((t) => t.name), h.service_users.map((s) => s.username), h.total],
    [['blog', 'shop'], ['prod'], ['ada-bot'], 4],
  );
  // bea has Manage on shop only
  core.db.run(
    "INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level) VALUES ('p1', 'User', ?, 'App', ?, 'Manage')",
    bea.id,
    shop,
  );
  core.db.run(
    "INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level) VALUES ('p2', 'User', ?, 'App', ?, 'Operate')",
    bea.id,
    blog,
  );
  const r = transferHoldings(ada, bea, root);
  assert.deepEqual([r.transferred.map((x) => x.name), r.left.map((x) => x.name), r.tags, r.service_users], [['shop'], ['blog'], 1, 1]);
  const savedBy = (id: string) => JSON.parse(core.db.get<{ info: string }>('SELECT info FROM resources WHERE id = ?', id)!.info).saved_by;
  assert.deepEqual([savedBy(shop), savedBy(blog), savedBy(other)], [bea.id, ada.id, bea.id], 'Execute is not enough: blog stays');
  assert.equal(holdingsOf(ada).total, 1);
  assert.equal(JSON.parse(core.db.get<{ data: string }>('SELECT data FROM users WHERE id = ?', bot.id)!.data).created_by, bea.id);
  const said = listAuditEvents({ limit: 20 }).events.filter((e) => e.action === 'user.transferred');
  assert.ok(said.some((e) => e.target_name === 'shop' && e.details.to === 'bea'));
  assert.equal(
    code(() => transferHoldings(ada, ada, root)),
    'err.lifecycle.transferToSomeoneElse',
  );
  // a non-admin's save does not become an admin's by a transfer to an admin: who saved it last stays as it was
  transferHoldings(ada, root, root);
  const info = JSON.parse(core.db.get<{ info: string }>('SELECT info FROM resources WHERE id = ?', blog)!.info);
  assert.deepEqual([info.saved_by, info.last_saved_by], [root.id, ada.id]);
});

// ================================================================== live roles
test('live roles: a change to a role applies at once to everyone bound to it, directly or through a group, and ends when it is unbound', () => {
  freshCore();
  const ada = person('ada');
  const bea = person('bea');
  const cy = person('cy');
  const ops = group('ops', [bea.id]);
  const shop = resource('App', 'shop');
  const db = resource('App', 'db-main');
  const on = (u: User, id: string, level: 'View' | 'Operate' | 'Manage', specific?: 'Logs' | 'Terminal') =>
    can(getUser(u.id)!, { type: 'App', id }, level, specific);
  const role = createRole({
    name: 'Deployers',
    description: '',
    ...cleanRole({ targets: [{ resource_type: 'App', resource_id: 'shop', level: 'View', specific: [] }] }, (_t, ref) =>
      ref === 'shop' ? shop : undefined,
    ),
  });
  bindRole(role.id, { type: 'User', id: ada.id }, 'root');
  bindRole(role.id, { type: 'UserGroup', id: ops }, 'root');
  assert.ok(on(ada, shop, 'View') && on(bea, shop, 'View'), 'bound directly, and through a group');
  assert.ok(!on(ada, shop, 'Operate') && !on(ada, db, 'View') && !on(cy, shop, 'View'));
  // nothing was copied onto anyone
  assert.equal(core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM permissions')!.n, 0);
  assert.deepEqual(getUser(ada.id)!.all, {});
  // the role changes: Execute with Logs on every app. Its holders have it at their next check, with nothing re-applied
  updateRole(findRole(role.id), { ...cleanRole({ all: { App: { level: 'Operate', specific: ['Logs'] } }, targets: [] }, () => undefined) });
  assert.ok(on(ada, shop, 'Operate', 'Logs') && on(bea, db, 'Operate', 'Logs'));
  assert.ok(!on(ada, shop, 'Manage') && !on(ada, shop, 'View', 'Terminal') && !on(cy, db, 'View'));
  // a pattern over names
  updateRole(findRole(role.id), {
    ...cleanRole({ targets: [{ resource_type: 'App', resource_id: '\\^db-\\', level: 'Manage', specific: [] }] }, () => undefined),
  });
  assert.ok(on(ada, db, 'Manage') && !on(ada, shop, 'View'));
  // someone joins the group, someone is unbound: at once
  core.db.run(
    'UPDATE user_groups SET data = ? WHERE id = ?',
    JSON.stringify({ everyone: false, users: [bea.id, cy.id], all: {}, updated_at: 1 }),
    ops,
  );
  assert.ok(on(cy, db, 'Manage'));
  assert.equal(unbindRole(role.id, { type: 'User', id: ada.id }), true);
  assert.ok(!on(ada, db, 'View'));
  // a role adds to what a person has, and never takes away
  core.db.run(
    "INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level) VALUES ('p1', 'User', ?, 'App', ?, 'View')",
    ada.id,
    shop,
  );
  assert.ok(on(ada, shop, 'View'));
});

test('capabilities: held through a bound role only; a limited API key and a service user have none, an admin has all', () => {
  const root = freshCore();
  const ada = person('ada');
  const ops = group('ops', [ada.id]);
  assert.deepEqual(capabilitiesOf(ada), []);
  const auditor = createRole({ name: 'Auditor', description: '', ...cleanRole({ capabilities: ['audit.read'] }, () => undefined) });
  bindRole(auditor.id, { type: 'UserGroup', id: ops }, root.id);
  assert.deepEqual(capabilitiesOf(getUser(ada.id)!), ['audit.read']);
  assert.deepEqual(capabilitiesOf(root), ['audit.read', 'secrets.environments.manage']);
  assert.equal(
    code(() => cleanRole({ capabilities: ['admin'] }, () => undefined)),
    'err.roles.noSuchCapability',
  );
  // through an API key: a whole key is its person; one that is limited has no capability
  const whole = createApiKey(ada.id, 'whole');
  const readOnly = createApiKey(ada.id, 'ro', 0, { access: 'View', where: {} });
  assert.deepEqual(capabilitiesOf(userFromApiKey(whole.key, whole.secret, '127.0.0.1')), ['audit.read']);
  assert.deepEqual(capabilitiesOf(userFromApiKey(readOnly.key, readOnly.secret, '127.0.0.1')), []);
  const bot = createUser({ username: 'bot', service: true });
  bindRole(auditor.id, { type: 'User', id: bot.id }, root.id);
  assert.deepEqual(capabilitiesOf(getUser(bot.id)!), []);
  // the capability goes with the role's change, at once
  updateRole(findRole(auditor.id), { ...cleanRole({ capabilities: [] }, () => undefined) });
  assert.deepEqual(capabilitiesOf(getUser(ada.id)!), []);
});

test('roles in the sync format: a Role document round-trips, sets holders exactly, and says what it names that is not there', () => {
  const root = freshCore();
  const ada = person('ada');
  person('bea');
  group('ops', []);
  resource('App', 'shop');
  resource('Server', 'prod-1');
  const doc = {
    kind: 'Role',
    name: 'Deployers',
    config: {
      description: 'Deploys the shop',
      all: { App: { level: 'Operate', specific: ['Logs'] } },
      targets: [
        { type: 'Server', name: 'prod-1', level: 'View', specific: ['Terminal'] },
        { type: 'App', name: 'gone', level: 'Manage' },
      ],
      capabilities: ['audit.read'],
      bindings: { users: ['ada', 'nobody'], groups: ['ops'] },
    },
  };
  assert.deepEqual(applyRoleDocs([doc], { by: root.id, dry: true }), [
    { name: 'Deployers', kind: 'Create', missing: ['App gone', 'user nobody'] },
  ]);
  assert.equal(core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM roles')!.n, 0, 'a dry run changes nothing');
  applyRoleDocs([doc], { by: root.id });
  const back = roleToDoc(findRole('Deployers'));
  assert.deepEqual(back, {
    kind: 'Role',
    name: 'Deployers',
    config: {
      description: 'Deploys the shop',
      all: { App: { level: 'Operate', specific: ['Logs'] } },
      targets: [{ type: 'Server', name: 'prod-1', level: 'View', specific: ['Terminal'] }],
      capabilities: ['audit.read'],
      bindings: { users: ['ada'], groups: ['ops'] },
    },
  });
  assert.ok(RoleDocSchema.safeParse(back).success);
  assert.ok(
    can(
      getUser(ada.id)!,
      { type: 'App', id: core.db.get<{ id: string }>("SELECT id FROM resources WHERE name = 'shop'")!.id },
      'Operate',
      'Logs',
    ),
  );
  // what it wrote, applied again, changes nothing
  assert.deepEqual(applyRoleDocs([back], { by: root.id }), []);
  // holders are set exactly: ada out, bea in
  const next = structuredClone(back);
  next.config.bindings.users = ['bea'];
  assert.deepEqual(
    applyRoleDocs([next], { by: root.id }).map((c) => c.kind),
    ['Update'],
  );
  assert.deepEqual(roleToDoc(findRole('Deployers')).config.bindings.users, ['bea']);
  // delete_others removes the roles no document names; without it they stay
  createRole({ name: 'Old', description: '', all: {}, targets: [], capabilities: [] });
  assert.deepEqual(applyRoleDocs([next], { by: root.id }), []);
  assert.deepEqual(applyRoleDocs([next], { by: root.id, delete_others: true }), [{ name: 'Old', kind: 'Delete', missing: [] }]);
  assert.equal(
    code(() => applyRoleDocs([{ kind: 'Role', name: 'X', config: { capabilities: ['root'] } }], { by: root.id })),
    'err.roles.theRoleDocumentIsNotValid',
  );
  assert.equal(
    code(() => applyRoleDocs([next, next], { by: root.id })),
    'err.roles.theRoleIsDeclaredTwice',
  );
});

test.after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});
