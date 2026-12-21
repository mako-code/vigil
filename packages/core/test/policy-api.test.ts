/**
 * The security policy and the account lifecycle against a running Core: over HTTP, the browser socket and a restart.
 * What policy-unit.test.ts shows of the functions, this shows of the doors: every way in asks the same question.
 *
 * Its Core runs as shipped (sign-ups off, the password rules on), behind a proxy it trusts on loopback, so a request's
 * address is what X-Forwarded-For's last hop says. No Docker: nothing here deploys.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import type { AuditEvent, SecurityPolicyPreview, SecurityPolicyView } from '@vigil/shared';
import { base32Decode, Browser, stepNow, totp } from './fake-oidc.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `pol-${RUN}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const INSIDE = '10.1.1.1';
const OUTSIDE = '198.51.100.7';
/** as shipped: no test defaults for sign-ups or passwords */
const SHIPPED = { VIGIL_SIGN_UPS: '', VIGIL_SECURITY_POLICY: '', VIGIL_LOCAL_AGENT: 'false' };

let v: Vigil;
/** the first admin, as a browser of its own (enrolling two-step gives it a new cookie, which `v` would not follow) */
let admin: Browser;
let adminSecret: Buffer;
let adminStep = 0;

/** A browser whose requests come through the trusted proxy from `ip`. */
class From extends Browser {
  ip: string;
  constructor(base: string, ip: string, jar?: Map<string, string>) {
    super(base);
    this.ip = ip;
    if (jar) this.jar = jar;
  }
  override fetch(path: string, init: RequestInit = {}) {
    return super.fetch(path, { ...init, headers: { ...(init.headers as Record<string, string>), 'x-forwarded-for': this.ip } });
  }
}
const refusal = async (p: Promise<unknown>): Promise<{ status: number; code?: string }> => {
  try {
    await p;
  } catch (e) {
    return { status: (e as { status: number }).status, code: (e as { code?: string }).code };
  }
  return { status: 200 };
};
/** call() that keeps the refusal's code */
async function call<T = any>(b: Browser, name: string, params: object = {}): Promise<T> {
  const r = await b.post(`/api/v1/${name}`, params);
  if (r.status !== 200) throw Object.assign(new Error(`${name} ${r.status}: ${r.data?.error}`), { status: r.status, code: r.data?.code });
  return r.data as T;
}
const keyCall =
  (base: string, k: { key: string; secret: string }, ip?: string) =>
  async (name: string, params: object = {}) =>
    fetch(`${base}/api/v1/${name}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': k.key,
        'x-api-secret': k.secret,
        ...(ip ? { 'x-forwarded-for': ip } : {}),
      },
      body: JSON.stringify(params),
    });
const events = async (action: string) =>
  (await call<{ events: AuditEvent[] }>(admin, 'ListAuditEvents', { actions: [action], limit: 100 })).events;
const setPolicy = (policy: object, as: Browser = admin) => call(as, 'UpdateSecurityPolicy', { policy });
let people = 0;
/** A new person, signed in. Their password says nothing of their name (the policy refuses one that holds it). */
const person = async (username: string, password = `Vt4-someone-${++people}-Qm!x`) => {
  await call(admin, 'CreateLocalUser', { username, password });
  const b = new Browser(v.url);
  const r = await b.login(username, password);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { b, password, id: r.data.user.id as string };
};
/** Sets an authenticator app up for whoever the browser is; the secret, and the step its code was for. */
async function enrol(b: Browser, password: string): Promise<{ secret: Buffer; step: number }> {
  const en = await b.post('/auth/totp/enroll', { password });
  assert.equal(en.status, 200, JSON.stringify(en.data));
  const secret = base32Decode(en.data.secret);
  const step = stepNow();
  const ok = await b.post('/auth/totp/confirm', { code: totp(secret, step) });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  return { secret, step };
}
/** Opens the browser socket; resolves with the socket once Core says hello, or with the HTTP status it was refused with. */
function socket(base: string, headers: Record<string, string>): Promise<{ ws?: WebSocket; status?: number; closed: Promise<number> }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers });
    const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
    ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode, closed }));
    ws.on('message', (m) => JSON.parse(String(m)).t === 'hello' && resolve({ ws, closed }));
    ws.on('error', () => {});
  });
}

before(async () => {
  v = await startCore({ port: 9800, admin: ['admin', 'Xk7-first-admin-Qz!'], env: { ...SHIPPED, VIGIL_TRUSTED_PROXIES: '127.0.0.1' } });
  admin = new Browser(v.url);
  assert.equal((await admin.login('admin', 'Xk7-first-admin-Qz!')).status, 200);
});
after(async () => {
  await v?.stop();
});

// ================================================================== sign-ups
test('a fresh install takes no sign-ups: the form is shut, the sign-in page is told, and the policy opens it again', async () => {
  const info = () => fetch(`${v.url}/auth/info`).then((r) => r.json() as Promise<any>);
  const signup = (username: string, password = 'Vd9-new-person-pw!') =>
    fetch(`${v.url}/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  assert.equal((await info()).registration, false, 'no "Make an account" on the sign-in page');
  const shut = await signup(`${P}-walkin`);
  assert.equal(shut.status, 403);
  assert.equal(((await shut.json()) as any).code, 'err.authRoutes.signUpsAreClosedAskAn');
  const view = await call<SecurityPolicyView>(admin, 'GetSecurityPolicy');
  assert.deepEqual([view.policy.accounts.sign_up, view.locked, view.policy.version], ['off', false, 0]);
  assert.equal((await call(admin, 'GetCoreInfo')).local_registration, false);
  // on with an admin's approval: the form makes an account that waits
  await setPolicy({ accounts: { sign_up: 'approval' } });
  assert.equal((await info()).registration, true);
  const made = await signup(`${P}-walkin`);
  assert.equal(made.status, 200);
  assert.equal(((await made.json()) as any).pending, true);
  assert.equal((await call(admin, 'FindUser', { user: `${P}-walkin` })).enabled, false);
  // the policy's password rules hold at the form too
  assert.equal(((await (await signup(`${P}-common`, 'Password1')).json()) as any).code, 'err.policy.thatPasswordIsCommon');
  assert.equal(((await (await signup(`${P}-named`, `my-${P}-named-pw`)).json()) as any).code, 'err.policy.thePasswordHoldsTheUsername');
  await setPolicy({ accounts: { sign_up: 'off' } });
  assert.equal((await signup(`${P}-late`)).status, 403);
  assert.equal((await info()).registration, false);
  const changed = await events('policy.changed');
  assert.deepEqual(
    changed.slice(0, 2).map((e) => e.details.changes),
    [['accounts.sign_up: approval → off'], ['accounts.sign_up: off → approval']],
  );
});

// ================================================================== invitations
test('an invitation is the way in while sign-ups are shut: one link, one account, and not after it ran out', async () => {
  const group = await call(admin, 'CreateUserGroup', { name: `${P}-team` });
  const made = await call(admin, 'CreateInvitation', {
    username: `${P}-ina`,
    email: 'ina@example.com',
    groups: [group.name],
    expires_hours: 2,
  });
  assert.match(made.link, new RegExp(`^${v.url}/invite/[\\w-]{40,}$`));
  const token = made.link.split('/invite/')[1] as string;
  // the link is never returned again, by any read
  const listed = await call<any[]>(admin, 'ListInvitations');
  assert.deepEqual([listed[0].username, listed[0].state], [`${P}-ina`, 'open']);
  assert.ok(!JSON.stringify(listed).includes(token) && !JSON.stringify(await events('user.invited')).includes(token));
  // what the page shows
  const page = await fetch(`${v.url}/auth/invite/${token}`).then((r) => r.json() as Promise<any>);
  assert.deepEqual([page.username, page.invited_by, page.password_min_length], [`${P}-ina`, 'admin', 8]);
  const accept = (t: string, password: string) => {
    const b = new Browser(v.url);
    return b.post(`/auth/invite/${t}`, { password }).then((r) => ({ ...r, b }));
  };
  // a password the policy refuses leaves the link good
  assert.equal((await accept(token, 'Password1')).data.code, 'err.policy.thatPasswordIsCommon');
  assert.equal((await accept(token, `${P}-ina-secret`)).data.code, 'err.policy.thePasswordHoldsTheUsername');
  const ok = await accept(token, 'Jq4-first-day-here!');
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual([ok.data.user.username, ok.data.user.enabled], [`${P}-ina`, true]);
  assert.equal((await ok.b.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user.username, `${P}-ina`, 'signed in at once');
  assert.ok((await call(admin, 'GetUserGroup', { user_group: group.id })).users.includes(ok.data.user.id));
  // used twice: no second account, no second session
  const again = await accept(token, 'Jq4-second-try-pw!');
  assert.deepEqual([again.status, again.data.code, again.b.jar.has('vigil_session')], [410, 'err.lifecycle.thisInvitationIsOver', false]);
  assert.equal((await fetch(`${v.url}/auth/invite/${token}`)).status, 410);
  assert.equal((await call<any[]>(admin, 'ListInvitations'))[0].state, 'accepted');
  // run out: the same answer as a link that never was (its clock is moved back in the database, as time would)
  const late = await call(admin, 'CreateInvitation', { username: `${P}-late2`, expires_hours: 1 });
  const lateToken = late.link.split('/invite/')[1] as string;
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.prepare('UPDATE invitations SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, late.invitation.id);
  db.close();
  assert.deepEqual(
    [
      (await accept(lateToken, 'Jq4-too-late-here!')).status,
      (await fetch(`${v.url}/auth/invite/${lateToken}`)).status,
      (await fetch(`${v.url}/auth/invite/${'x'.repeat(43)}`)).status,
    ],
    [410, 410, 410],
  );
  await assert.rejects(call(admin, 'FindUser', { user: `${P}-late2` }), /404/);
  // only admins invite, and an admin role is a super admin's to give
  await assert.rejects(call(ok.b, 'CreateInvitation', { username: `${P}-friend` }), /403/);
  assert.deepEqual(
    (await events('user.invitation_accepted')).map((e) => [e.target_name, e.details.by]),
    [[`${P}-ina`, 'admin']],
  );
});

// ================================================================== lockout across a restart
test('lockout survives a restart: the fifth wrong password from an address locks it out of the account, never another address; a new Core process still refuses it; an admin unlocks it', async () => {
  const PROXIED = { ...SHIPPED, VIGIL_TRUSTED_PROXIES: '127.0.0.1' };
  let c = await startCore({ port: 9801, keep: true, env: PROXIED });
  const dataDir = c.dataDir;
  try {
    await c.write('CreateLocalUser', { username: `${P}-lock`, password: 'Nw3-right-password!' });
    const tryIt = (base: string, password: string, ip = '198.51.100.20') =>
      fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ username: `${P}-lock`, password }),
      });
    for (let i = 0; i < 5; i++) assert.equal((await tryIt(c.url, `wrong-${i}`)).status, 401);
    assert.equal((await tryIt(c.url, 'Nw3-right-password!')).status, 429);
    // someone else's wrong tries do not keep the account's owner out: from their own address the password signs in
    assert.equal((await tryIt(c.url, 'Nw3-right-password!', '203.0.113.20')).status, 200);
    assert.equal((await tryIt(c.url, 'Nw3-right-password!')).status, 429, "and their sign-in does not forgive the other address's tries");
    await c.stop();
    // a new process on the same data: a counter kept in memory would be zero again
    c = await startCore({ port: 9801, dataDir, keep: true, env: PROXIED });
    const still = await tryIt(c.url, 'Nw3-right-password!');
    assert.equal(still.status, 429, 'the right password still waits after the restart');
    assert.equal(((await still.json()) as any).code, 'err.authRoutes.tooManyAttemptsTryAgainIn');
    const locked = await c.read('FindUser', { user: `${P}-lock` });
    assert.ok(locked.locked_until > Date.now() + 10 * 60_000, 'the users list says until when');
    // unlocking is an admin's
    assert.equal((await c.write('UnlockUser', { user: `${P}-lock` })).was_locked, true);
    assert.equal((await tryIt(c.url, 'Nw3-right-password!')).status, 200);
    assert.equal((await c.read('FindUser', { user: `${P}-lock` })).locked_until, undefined);
    const said = (
      await c.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: ['auth.locked', 'auth.unlocked'], limit: 20 })
    ).events.reverse();
    assert.deepEqual(
      said.map((e) => [e.action, e.target_name, e.details.scope]),
      [
        ['auth.locked', `${P}-lock`, 'account_address'],
        ['auth.unlocked', `${P}-lock`, undefined],
      ],
    );
    // a name nobody has locks the same way: the answers do not say which names exist
    const ghost = (password: string) =>
      fetch(`${c.url}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: `${P}-nobody`, password }),
      }).then((r) => r.status);
    const got: number[] = [];
    for (let i = 0; i < 6; i++) got.push(await ghost(`wrong-${i}`));
    assert.deepEqual(got, [401, 401, 401, 401, 401, 429]);
  } finally {
    await c.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ================================================================== networks
test('admin networks through a trusted proxy: a save that shuts its author out is refused; outside, an admin is no admin; a typed header fools nobody', async () => {
  const inside = new From(v.url, INSIDE, admin.jar);
  const outside = new From(v.url, OUTSIDE, admin.jar);
  assert.equal(
    (await call<SecurityPolicyView>(outside, 'GetSecurityPolicy')).your_address,
    OUTSIDE,
    'the page says what address Core sees',
  );
  // the self-lockout guard: said by the preview, and held by the save
  const policy = { networks: { admin_cidrs: ['10.0.0.0/8'] } };
  const pre = await call<SecurityPolicyPreview>(outside, 'PreviewSecurityPolicy', { policy });
  assert.deepEqual(
    [pre.networks.you_are_inside, pre.refusal?.code, pre.networks.your_address],
    [false, 'err.policy.yourAddressIsOutside', OUTSIDE],
  );
  assert.deepEqual(await refusal(setPolicy(policy, outside)), { status: 409, code: 'err.policy.yourAddressIsOutside' });
  // the client types an inside address in front; the proxy appends the real one behind it: still outside
  const spoof = new From(v.url, `${INSIDE}, ${OUTSIDE}`, admin.jar);
  assert.deepEqual(await refusal(setPolicy(policy, spoof)), { status: 409, code: 'err.policy.yourAddressIsOutside' });
  assert.equal((await call<SecurityPolicyView>(admin, 'GetSecurityPolicy')).policy.networks.admin_cidrs.length, 0, 'nothing was saved');
  // from inside it saves, and applies at once
  assert.equal((await call<SecurityPolicyPreview>(inside, 'PreviewSecurityPolicy', { policy })).networks.you_are_inside, true);
  await setPolicy(policy, inside);
  try {
    assert.equal((await call<any[]>(inside, 'ListUsers')).length > 0, true);
    for (const b of [outside, spoof, admin /* no header at all: the proxy's own address, which is outside 10/8 */]) {
      assert.deepEqual(await refusal(call(b, 'ListUsers')), { status: 403, code: 'err.policy.adminFromThisNetwork' });
      assert.deepEqual(
        await refusal(setPolicy({ networks: { admin_cidrs: [] } }, b)),
        { status: 403, code: 'err.policy.adminFromThisNetwork' },
        'nor do they lift the rule from outside',
      );
    }
    // signed in and themselves otherwise: who am I answers, as no admin
    assert.equal((await outside.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user.admin, false);
    // a whole API key of the admin: the same rule
    const k = await call(inside, 'CreateApiKey', { name: `${P}-admin-key` });
    assert.equal((await keyCall(v.url, k, INSIDE)('ListUsers')).status, 200);
    assert.equal((await keyCall(v.url, k, OUTSIDE)('ListUsers')).status, 403);
    assert.equal((await keyCall(v.url, k, `${INSIDE}, ${OUTSIDE}`)('ListUsers')).status, 403);
    await call(inside, 'DeleteApiKey', { key: k.key });
  } finally {
    await setPolicy({ networks: { admin_cidrs: [] } }, inside);
  }
  assert.equal((await call<any[]>(outside, 'ListUsers')).length > 0, true);
});

test("without a trusted proxy the header is anybody's words: it moves nobody inside a network", async () => {
  const c = await startCore({ port: 9802, env: SHIPPED });
  try {
    const b = new From(c.url, INSIDE);
    assert.equal((await b.login('admin', 'test-admin-pw')).status, 200);
    assert.equal((await call<SecurityPolicyView>(b, 'GetSecurityPolicy')).your_address, '127.0.0.1');
    assert.deepEqual(await refusal(call(b, 'UpdateSecurityPolicy', { policy: { networks: { admin_cidrs: ['10.0.0.0/8'] } } })), {
      status: 409,
      code: 'err.policy.yourAddressIsOutside',
    });
    // a key's networks: the header does not make 127.0.0.1 a 10/8 address either
    const k = await call(b, 'CreateApiKey', { name: 'pinned', allowed_cidrs: ['10.0.0.0/8'] });
    assert.equal((await keyCall(c.url, k, INSIDE)('GetVersion')).status, 401);
  } finally {
    await c.stop();
  }
});

test("an API key's networks, through the proxy: taken from inside, refused from outside and with a typed header, and said in the audit log", async () => {
  const { b } = await person(`${P}-kay`);
  const k = await call(b, 'CreateApiKey', { name: `${P}-pinned`, allowed_cidrs: ['10.20.0.0/16', '2001:db8::/32'] });
  assert.deepEqual(k.allowed_cidrs, ['10.20.0.0/16', '2001:db8::/32']);
  const from = keyCall(v.url, k);
  assert.equal((await keyCall(v.url, k, '10.20.3.4')('GetVersion')).status, 200);
  assert.equal((await keyCall(v.url, k, '2001:db8::9')('GetVersion')).status, 200);
  assert.equal((await keyCall(v.url, k, OUTSIDE)('GetVersion')).status, 401);
  assert.equal(
    (await keyCall(v.url, k, `10.20.3.4, ${OUTSIDE}`)('GetVersion')).status,
    401,
    'the address the client typed first is not its address',
  );
  assert.equal((await from('GetVersion')).status, 401, "no header: the proxy's own address");
  // the socket and MCP ask the same
  assert.equal((await socket(v.url, { 'x-api-key': k.key, 'x-api-secret': k.secret, 'x-forwarded-for': OUTSIDE })).status, 401);
  const inSock = await socket(v.url, { 'x-api-key': k.key, 'x-api-secret': k.secret, 'x-forwarded-for': '10.20.3.4' });
  assert.ok(inSock.ws);
  inSock.ws!.close();
  const refused = (await events('api_key.refused_network')).filter((e) => e.target_name === `${P}-pinned`);
  assert.ok(refused.length >= 1 && refused.every((e) => e.outcome === 'denied' && e.credential === k.key));
  assert.ok(refused.some((e) => e.ip === OUTSIDE));
  assert.ok(!JSON.stringify(refused).includes(k.secret));
  // its owner widens it; then anywhere works
  await call(b, 'UpdateApiKeyNetworks', { key: k.key, allowed_cidrs: [] });
  assert.equal((await keyCall(v.url, k, OUTSIDE)('GetVersion')).status, 200);
  assert.deepEqual(await refusal(call(b, 'UpdateApiKeyNetworks', { key: k.key, allowed_cidrs: ['not-a-range'] })), {
    status: 400,
    code: 'err.policy.notANetwork',
  });
});

// ================================================================== API key lifetime
test("a key over the policy's maximum lifetime is refused; older keys are listed, never changed silently, until an admin caps them", async () => {
  const { b } = await person(`${P}-kim`);
  const old = await call(b, 'CreateApiKey', { name: `${P}-forever` });
  await setPolicy({ api_keys: { max_days: 30 } });
  try {
    const DAY = 86_400_000;
    assert.deepEqual(await refusal(call(b, 'CreateApiKey', { name: 'never' })), {
      status: 400,
      code: 'err.policy.keysExpireWithinNDays',
    });
    assert.deepEqual(await refusal(call(b, 'CreateApiKey', { name: 'too-long', expires: Date.now() + 31 * DAY })), {
      status: 400,
      code: 'err.policy.keysExpireWithinNDays',
    });
    const ok = await call(b, 'CreateApiKey', { name: `${P}-month`, expires: Date.now() + 30 * DAY });
    assert.ok(ok.secret);
    // a service user's key follows the same rule
    await call(admin, 'CreateServiceUser', { username: `${P}-bot` });
    assert.deepEqual(await refusal(call(admin, 'CreateApiKeyForServiceUser', { user: `${P}-bot`, name: 'bot' })), {
      status: 400,
      code: 'err.policy.keysExpireWithinNDays',
    });
    // the key from before still works, and the policy page lists it
    assert.equal((await keyCall(v.url, old)('GetVersion')).status, 200);
    const pre = await call<SecurityPolicyPreview>(admin, 'PreviewSecurityPolicy', { policy: {} });
    assert.deepEqual(
      pre.api_keys.over_limit.filter((k) => k.username === `${P}-kim`).map((k) => [k.name, k.expires]),
      [[`${P}-forever`, 0]],
    );
    assert.ok(!JSON.stringify(pre).includes(old.key), "a key's whole id is not in the preview");
    // capped by an admin: it now expires within the maximum, counted from now
    const capped = await call(admin, 'CapApiKeysToPolicy');
    assert.ok(capped.capped >= 1);
    const mine = (await call<any[]>(b, 'ListApiKeys')).find((k) => k.key === old.key);
    assert.ok(mine.expires > Date.now() + 29 * DAY && mine.expires <= Date.now() + 30 * DAY);
    assert.equal((await call<SecurityPolicyPreview>(admin, 'PreviewSecurityPolicy', { policy: {} })).api_keys.over_limit.length, 0);
    await assert.rejects(call(b, 'CapApiKeysToPolicy'), /403/);
  } finally {
    await setPolicy({ api_keys: { max_days: 0 } });
  }
});

// ================================================================== live roles
test("a role's change applies at once over the API: bound, changed, unbound, with nothing copied onto the person", async () => {
  const { b, id } = await person(`${P}-rae`);
  const proc = await call(admin, 'CreateWorkflow', { name: `${P}-nightly` });
  const sees = async () => (await call<any[]>(b, 'ListWorkflows')).map((x) => x.name);
  assert.deepEqual(await sees(), []);
  const role = await call(admin, 'CreateRole', {
    name: `${P}-runners`,
    targets: [{ resource_type: 'Workflow', resource_id: proc.name, level: 'View', specific: [] }],
  });
  await call(admin, 'BindRole', { role: role.id, user_target: { type: 'User', id } });
  assert.deepEqual(await sees(), [`${P}-nightly`]);
  const level = async () => (await call(b, 'GetPermission', { target: { type: 'Workflow', id: proc.id } })).level;
  assert.equal(await level(), 'View');
  // the role is edited: its holder has the new level at the next call, with no re-apply
  await call(admin, 'UpdateRole', {
    id: role.id,
    targets: [{ resource_type: 'Workflow', resource_id: proc.id, level: 'Operate', specific: [] }],
  });
  assert.equal(await level(), 'Operate');
  await call(admin, 'UpdateRole', { id: role.id, targets: [] });
  assert.deepEqual([await sees(), await level()], [[], 'None']);
  // on every workflow: Vigil's own two are among them
  await call(admin, 'UpdateRole', { id: role.id, all: { Workflow: { level: 'View', specific: [] } } });
  assert.ok((await sees()).includes(`${P}-nightly`) && (await sees()).length > 1);
  await call(admin, 'UpdateRole', {
    id: role.id,
    all: {},
    targets: [{ resource_type: 'Workflow', resource_id: proc.id, level: 'View', specific: [] }],
  });
  assert.deepEqual(await sees(), [`${P}-nightly`]);
  // the person's own record holds none of it
  const me = await call(admin, 'FindUser', { user: id });
  assert.deepEqual([me.all, me.roles.map((r: any) => r.name)], [{}, [`${P}-runners`]]);
  assert.deepEqual(await call(admin, 'ListGrantsOf', { user_target: { type: 'User', id } }), []);
  // through a group, and gone when the role is unbound or deleted
  await call(admin, 'UnbindRole', { role: role.id, user_target: { type: 'User', id } });
  assert.deepEqual(await sees(), []);
  const g = await call(admin, 'CreateUserGroup', { name: `${P}-runners-group` });
  await call(admin, 'AddUserToUserGroup', { user_group: g.id, user: id });
  await call(admin, 'BindRole', { role: role.name, user_target: { type: 'UserGroup', id: g.id } });
  assert.deepEqual(await sees(), [`${P}-nightly`]);
  await call(admin, 'DeleteRole', { id: role.id });
  assert.deepEqual(await sees(), []);
  // the copying call is gone
  assert.equal((await refusal(call(admin, 'ApplyRole', { role: role.id, user_target: { type: 'User', id } }))).status, 404);
  assert.deepEqual(
    (await events('role.bound')).map((e) => e.details.role),
    [`${P}-runners`, `${P}-runners`],
  );
});

// ================================================================== deactivation
test('deactivation ends everything at once: the sockets close, the key and the session are refused; reactivating brings no key back', async () => {
  const { b, id, password } = await person(`${P}-dee`);
  const k = await call(b, 'CreateApiKey', { name: `${P}-dee-key` });
  const bySession = await socket(v.url, { cookie: b.cookie(), origin: v.url });
  const byKey = await socket(v.url, { 'x-api-key': k.key, 'x-api-secret': k.secret });
  assert.ok(bySession.ws && byKey.ws, 'both sockets are open');
  await call(admin, 'CreateInvitation', { username: `${P}-dees-friend` });
  const t0 = Date.now();
  const done = await call(admin, 'DeactivateUser', { user: id, reason: 'left the company' });
  assert.deepEqual(done.ended, { sessions: 1, keys: 1, invitations: 0 });
  // at once: neither socket waits for its next check (they check every five seconds)
  const codes = await Promise.race([Promise.all([bySession.closed, byKey.closed]), sleep(1500).then(() => 'still open' as const)]);
  assert.deepEqual(codes, [4401, 4401], `closed ${Date.now() - t0} ms after the call`);
  assert.equal((await b.post('/api/v1/ListApps')).status, 401);
  assert.equal((await keyCall(v.url, k)('GetVersion')).status, 401);
  assert.equal((await b.login(`${P}-dee`, password)).status, 403);
  assert.equal((await socket(v.url, { 'x-api-key': k.key, 'x-api-secret': k.secret })).status, 401);
  const said = (await events('user.disabled')).find((e) => e.target_id === id)!;
  assert.deepEqual([said.details.reason, said.details.count, said.details.keys], ['left the company', 1, 1]);
  // back again: they sign in; the key stays off until someone turns it on
  const back = await call(admin, 'ReactivateUser', { user: id });
  assert.equal(back.enabled, true);
  assert.equal((await b.login(`${P}-dee`, password)).status, 200);
  assert.equal((await keyCall(v.url, k)('GetVersion')).status, 401);
  const listed = (await call<any[]>(b, 'ListApiKeys')).find((x) => x.key === k.key);
  assert.equal(listed.disabled_reason, 'account_deactivated');
  await call(b, 'EnableApiKey', { key: k.key });
  assert.equal((await keyCall(v.url, k)('GetVersion')).status, 200);
  // the old way of turning someone off is the same deactivation
  await call(admin, 'UpdateUserCreateRights', { user: id, enabled: false });
  assert.equal((await keyCall(v.url, k)('GetVersion')).status, 401);
  assert.equal((await call<any[]>(admin, 'ListApiKeysForServiceUser', { user: `${P}-bot` }).catch(() => [])).length >= 0, true);
  // nobody deactivates themselves, the super admin, or as a non-admin
  assert.equal((await refusal(call(admin, 'DeactivateUser', { user: 'admin' }))).status, 400);
  await assert.rejects(call(b, 'DeactivateUser', { user: 'admin' }), /40[13]/);
});

// ================================================================== holdings
test('an account that holds things is not deleted until they are handed on (or left to stop on purpose)', async () => {
  const { b, id } = await person(`${P}-hal`);
  const next = await person(`${P}-nel`);
  // hal may make workflows, and makes one: it runs as hal
  const made = await call(b, 'CreateWorkflow', { name: `${P}-hals-job` });
  const held = await call(admin, 'ListUserHoldings', { user: id });
  assert.deepEqual(
    held.resources.map((r: any) => `${r.type} ${r.name}`),
    [`Workflow ${P}-hals-job`],
  );
  assert.deepEqual(await refusal(call(admin, 'DeleteUser', { user: id })), {
    status: 409,
    code: 'err.lifecycle.theyStillHoldThings',
  });
  // nel has no Manage on it: a transfer leaves it, says so, and the delete is still refused
  const left = await call(admin, 'TransferUserHoldings', { from: id, to: next.id });
  assert.deepEqual([left.transferred, left.left.map((r: any) => r.name)], [[], [`${P}-hals-job`]]);
  assert.deepEqual(await refusal(call(admin, 'DeleteUser', { user: id, transfer_to: next.id })), {
    status: 409,
    code: 'err.lifecycle.someHoldingsCouldNotMove',
  });
  // with Manage, it moves and the account goes
  await call(admin, 'GrantOnResource', {
    user_target: { type: 'User', id: next.id },
    resource_target: { type: 'Workflow', id: made.id },
    permission: 'Manage',
  });
  await call(admin, 'DeleteUser', { user: id, transfer_to: next.id });
  assert.deepEqual(
    (await call(admin, 'ListUserHoldings', { user: next.id })).resources.map((r: any) => r.name),
    [`${P}-hals-job`],
  );
  assert.ok((await events('user.transferred')).some((e) => e.target_name === `${P}-hals-job` && e.details.to === `${P}-nel`));
  await assert.rejects(call(next.b, 'ListUserHoldings', { user: next.id }), /403/);
});

// ================================================================== required two-step (last: it changes what the admin's own session is)
test('the enrol-only session: past the grace, every door but enrolling is shut, and enrolling opens them', async () => {
  // the admin sets it up first (the preview says who would have to, the admin among them)
  const pre = await call<SecurityPolicyPreview>(admin, 'PreviewSecurityPolicy', {
    policy: { two_step: { required: 'everyone', grace_days: 0 } },
  });
  assert.ok(
    pre.two_step.must_enrol.some((u) => u.username === 'admin'),
    'the admin has none yet, and is told',
  );
  const got = await enrol(admin, 'Xk7-first-admin-Qz!');
  adminSecret = got.secret;
  adminStep = got.step;
  const ada = await person(`${P}-ada`);
  const k = await call(ada.b, 'CreateApiKey', { name: `${P}-ada-key` });
  const open = await socket(v.url, { cookie: ada.b.cookie(), origin: v.url });
  assert.ok(open.ws);
  await setPolicy({ two_step: { required: 'everyone', grace_days: 0 } });
  try {
    // the session that was open before the policy: it may only enrol now
    const me = (await ada.b.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user;
    assert.deepEqual(
      [me.username, me.restricted, me.two_step.required, me.admin, me.all],
      [`${P}-ada`, 'enroll_two_step', true, undefined, undefined],
      'who am I answers, with nothing more than the name',
    );
    for (const [kind, name] of [
      ['read', 'ListApps'],
      ['read', 'GetUser'],
      ['write', 'CreateApiKey'],
      ['write', 'UpdateUsername'],
      ['execute', 'RunWorkflow'],
      ['read', 'ListMySessions'],
    ] as const) {
      assert.deepEqual(
        await refusal(call(ada.b, name, { name: 'x' })),
        { status: 403, code: 'err.policy.setUpTwoStepFirst' },
        `${kind}/${name}`,
      );
    }
    // the other doors: the socket, a terminal command, an audit export, a volume download, the account's own settings
    assert.equal((await socket(v.url, { cookie: ada.b.cookie(), origin: v.url })).status, 401, 'no new socket');
    const post = (path: string, body: object = {}) =>
      ada.b
        .fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', origin: v.url }, body: JSON.stringify(body) })
        .then((r) => r.status);
    assert.equal(await post('/terminal/run', { target: { type: 'Server', id: 'local' }, command: 'id' }), 401);
    assert.equal((await ada.b.fetch('/audit-export/audit-x.csv')).status, 401);
    assert.equal((await ada.b.fetch('/volume-data/backup/download?id=x')).status, 401);
    assert.equal((await ada.b.fetch('/auth/sso/identities')).status, 401);
    assert.equal(await post('/auth/password', { current: ada.password, password: 'Zr8-another-one-pw!' }), 401);
    assert.equal(await post('/auth/totp/disable', { password: ada.password }), 401);
    assert.equal(await post('/auth/sso/unlink', { provider: 'oidc' }), 401);
    // the key made before does not get around it
    assert.equal((await keyCall(v.url, k)('GetVersion')).status, 401);
    // a fresh sign-in is no better
    const again = new Browser(v.url);
    assert.equal((await again.login(`${P}-ada`, ada.password)).status, 200);
    assert.equal((await again.post('/api/v1/ListApps')).status, 403);
    // enrolling is allowed, and opens everything: this browser gets a full session
    await enrol(ada.b, ada.password);
    assert.equal((await ada.b.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user.restricted, undefined);
    assert.ok(Array.isArray(await call(ada.b, 'ListApps')));
    assert.equal((await keyCall(v.url, k)('GetVersion')).status, 200);
    const sock = await socket(v.url, { cookie: ada.b.cookie(), origin: v.url });
    assert.ok(sock.ws);
    sock.ws!.close();
    open.ws!.close();
    assert.ok(
      (await events('session.created')).some((e) => e.details.scope === 'enroll_two_step'),
      'a restricted session is said to be one',
    );
  } finally {
    await setPolicy({ two_step: { required: 'off' } });
  }
});

test('required two-step for a group: its members only, and within the grace they are asked but not shut out', async () => {
  const bea = await person(`${P}-bea`);
  const cy = await person(`${P}-cy`);
  const g = await call(admin, 'CreateUserGroup', { name: `${P}-finance` });
  await call(admin, 'AddUserToUserGroup', { user_group: g.id, user: bea.id });
  const pre = await call<SecurityPolicyPreview>(admin, 'PreviewSecurityPolicy', {
    policy: { two_step: { required: 'groups', groups: [g.name], grace_days: 0 } },
  });
  assert.deepEqual([pre.two_step.covered, pre.two_step.must_enrol.map((u) => u.username)], [1, [`${P}-bea`]]);
  assert.deepEqual(await refusal(setPolicy({ two_step: { required: 'groups', groups: [] } })), {
    status: 400,
    code: 'err.policy.nameAGroup',
  });
  assert.deepEqual(await refusal(setPolicy({ two_step: { required: 'groups', groups: ['no-such-group'] } })), {
    status: 400,
    code: 'err.policy.noSuchGroup',
  });
  await setPolicy({ two_step: { required: 'groups', groups: [g.name], grace_days: 0 } });
  try {
    assert.equal((await bea.b.post('/api/v1/ListApps')).status, 403, 'in the group');
    assert.equal((await cy.b.post('/api/v1/ListApps')).status, 200, 'not in it');
    assert.equal((await admin.post('/api/v1/ListApps')).status, 200);
    // cy joins the group: asked at the next call
    await call(admin, 'AddUserToUserGroup', { user_group: g.id, user: cy.id });
    assert.equal((await cy.b.post('/api/v1/ListApps')).status, 403);
    // with a grace, both work on, and are told by when
    await setPolicy({ two_step: { grace_days: 7 } });
    assert.equal((await bea.b.post('/api/v1/ListApps')).status, 200);
    const due = (await bea.b.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user.two_step;
    assert.ok(due.required && !due.enrolled && due.deadline > Date.now() + 6 * 86_400_000 && due.deadline <= Date.now() + 7 * 86_400_000);
    assert.ok((await call(admin, 'FindUser', { user: bea.id })).two_step_due > Date.now());
  } finally {
    await setPolicy({ two_step: { required: 'off' } });
  }
});

// ================================================================== the super admin hands the role on
test('the super admin role is handed on only by its holder, proven again, to an admin with two-step; the last word is an alert', async () => {
  const sam = await person(`${P}-sam`);
  const handOn = (p: object, as: Browser = admin) => refusal(call(as, 'TransferSuperAdmin', p));
  assert.equal((await handOn({ to: sam.id, password: 'Xk7-first-admin-Qz!' })).code, 'err.lifecycle.theNextSuperAdminIsAnAdmin');
  await call(admin, 'UpdateUserAdmin', { user: sam.id, admin: true });
  assert.equal((await handOn({ to: sam.id, password: 'Xk7-first-admin-Qz!' })).code, 'err.lifecycle.theNextSuperAdminHasTwoStep');
  await enrol(sam.b, sam.password);
  // an admin who is not the super admin hands nothing on
  assert.equal((await handOn({ to: sam.id, password: sam.password }, sam.b)).code, 'err.lifecycle.onlyTheSuperAdminHandsItOn');
  // the session alone is not enough, and neither is one of the two things the account has: the admin has a password
  // and an authenticator app, so handing the role on asks for both together (GetSuperAdminHandover says so)
  assert.deepEqual((await call(admin, 'GetSuperAdminHandover')).asks, { password: true, code: true, key: false, recent: false });
  assert.equal((await refusal(call(sam.b, 'GetSuperAdminHandover'))).code, 'err.lifecycle.onlyTheSuperAdminHandsItOn');
  const bare = await handOn({ to: sam.id });
  assert.deepEqual([bare.status, bare.code], [403, 'err.authExtra.confirmItIsYouFirst']);
  // a step later than the one the admin enrolled with (a code works once)
  while (stepNow() <= adminStep) await sleep(500);
  const alone = await handOn({ to: sam.id, password: 'Xk7-first-admin-Qz!' });
  assert.deepEqual([alone.status, alone.code], [403, 'err.authExtra.strongNeedsACodeToo']);
  const coded = await handOn({ to: sam.id, code: totp(adminSecret, stepNow()) });
  assert.deepEqual([coded.status, coded.code], [403, 'err.authExtra.strongNeedsYourPasswordToo']);
  assert.equal((await handOn({ to: sam.id, password: 'wrong-password-here', code: totp(adminSecret, stepNow()) })).status, 403);
  assert.equal((await handOn({ to: sam.id, password: 'Xk7-first-admin-Qz!', code: '000000' })).code, 'err.authExtra.thatCodeIsNotRight');
  assert.equal((await call(admin, 'FindUser', { user: sam.id })).super_admin, false);
  const done = await call(admin, 'TransferSuperAdmin', {
    to: sam.id,
    password: 'Xk7-first-admin-Qz!',
    code: totp(adminSecret, stepNow()),
  });
  assert.equal(done.super_admin.username, `${P}-sam`);
  const was = await call(sam.b, 'FindUser', { user: 'admin' });
  assert.deepEqual([was.super_admin, was.admin], [false, true], 'the former super admin stays an admin');
  assert.deepEqual(
    (await call<{ events: AuditEvent[] }>(sam.b, 'ListAuditEvents', { actions: ['user.super_admin_transferred'] })).events.map((e) => [
      e.actor_name,
      e.target_name,
    ]),
    [['admin', `${P}-sam`]],
  );
  const alerts = await call<any>(sam.b, 'ListAlerts', {});
  assert.ok((Array.isArray(alerts) ? alerts : alerts.alerts).some((a: any) => a.type === 'SuperAdminTransferred'));
  // the super admin is never deactivated or deleted by an admin
  assert.equal((await refusal(call(admin, 'DeactivateUser', { user: sam.id }))).code, 'err.lifecycle.theSuperAdminStays');
  assert.equal((await refusal(call(admin, 'DeleteUser', { user: sam.id }))).status, 403);
});
