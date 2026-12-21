/**
 * Weakening a protection, and CI trust's edges, on real Cores:
 *
 *   Weakening a protection is itself protected (approval policies, protected secret environments)
 *   CI trust has no audience until this Core was told its public URL
 *   A CI job that asks again finds the request that waits
 *   GitLab's `ref_protected` as a rule's condition
 *   An issuer's keys are believed at most 24 hours after they were last read
 *
 *   node --test packages/core/test/protection-weakening.test.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ApprovalPolicy, ApprovalRequest, ApprovalRequestDetail, AuditEvent, CiTrustRule } from '@vigil/shared';
import { sealText } from '@vigil/shared/node/sealed-box';
import { FakeGithub } from './fake-github.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `p30-${RUN}`;
const SLUG = `p30${RUN.replace(/\W/g, '').toLowerCase()}`;
const REPO = 'acme/api30';
const COMPOSE = 'services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n';
/** how long this file's Core believes keys it cannot read again (the shipped 24 hours, shortened) */
const KEEP_S = 4;

let v: Vigil;
/** a Core nobody told its public URL */
let bare: Vigil;
const fake = new FakeGithub();
let gitlab: Server;
let gitlabUrl = '';
let nowhere: string;

type C = Pick<Vigil, 'read' | 'write' | 'execute'>;
type Held = { approval_request?: { id: string; status: string }; code?: string; message?: string };
async function person(name: string, o: { admin?: boolean } = {}) {
  const username = `${P}-${name}`;
  const password = `${name}-Pw-${RUN}-9!x`;
  const u = await v.write<any>('CreateLocalUser', { username, password });
  if (o.admin) await v.write('UpdateUserAdmin', { user: u.id, admin: true });
  return { id: u.id as string, username, password, c: (await v.as(username, password)) as C };
}
const grant = (user: string, type: string, id: string, permission: string) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: user }, resource_target: { type, id }, permission });
const status = async (p: Promise<unknown>): Promise<number> =>
  p.then(
    () => 200,
    (e: { status?: number }) => e.status ?? 0,
  );
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T>(f: () => Promise<T | undefined | false>, what: string, ms = 20_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const x = await f();
    if (x) return x;
    if (Date.now() > end) assert.fail(`${what}: not within ${ms} ms`);
    await sleep(150);
  }
};
const audits = async (action: string) =>
  (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: [action], limit: 300 })).events;
const appTarget = (id: string) => ({ type: 'App', id });
const envTarget = (id: string) => ({ type: 'SecretEnvironment', id });
const policyOf = async (target: object) =>
  (await v.read<{ policy: ApprovalPolicy | null; protected: boolean; waiting: string | null }>('GetApprovalPolicy', { target })).policy;
const newApp = async (name: string) =>
  (await v.write<any>('CreateApp', { name: `${P}-${name}`, config: { server_id: nowhere, compose: COMPOSE } })) as {
    id: string;
    name: string;
  };
/** a call that must have made a request instead of the change: the request's id */
function held(r: unknown, what: string): string {
  const id = (r as Held)?.approval_request?.id;
  assert.ok(id, `${what}: the change was made at once, by whoever asked, with nobody else deciding it`);
  return id;
}
/** a call that must have been made at once */
function made<T>(r: T, what: string): T {
  assert.equal((r as Held)?.approval_request, undefined, `${what}: it waits for approval, though it weakens nothing`);
  return r;
}

let group: string;
let ada: Awaited<ReturnType<typeof person>>;
let ben: Awaited<ReturnType<typeof person>>;
let cy: Awaited<ReturnType<typeof person>>;

before(async () => {
  await fake.start();
  await fake.rotateOidcKey('k1');
  // a self-managed GitLab's key address: the same signing keys, where GitLab publishes them
  gitlab = createServer((req, res) => {
    if (req.url === '/oauth/discovery/keys') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ keys: fake.oidcKeys.map((k) => k.jwk) }));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => gitlab.listen(0, '127.0.0.1', r));
  gitlabUrl = `http://127.0.0.1:${(gitlab.address() as AddressInfo).port}`;
  const env = {
    VIGIL_GITHUB_URL: fake.base,
    VIGIL_GITHUB_API_URL: fake.api,
    VIGIL_LOCAL_AGENT: 'false',
    VIGIL_CI_JWKS_REFETCH_S: '1',
    VIGIL_CI_JWKS_KEEP_S: String(KEEP_S),
  };
  [v, bare] = await Promise.all([startCore({ env }), startCore({ env: { ...env, VIGIL_PUBLIC_URL: '' } })]);
  nowhere = (await v.write<any>('CreateServer', { name: `${P}-nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id;
  group = (await v.write<any>('CreateUserGroup', { name: `${P}-approvers` })).id;
  ada = await person('ada', { admin: true });
  ben = await person('ben');
  cy = await person('cy');
  for (const u of [ben, cy]) await v.write('AddUserToUserGroup', { user_group: group, user: u.id });
});
after(async () => {
  await Promise.all([v?.stop(), bare?.stop()]);
  await fake.stop();
  await new Promise((r) => gitlab?.close(r));
});

test('weaken, deploy, protect again: an admin alone is stopped at the first step, whichever way they weaken (remove the policy, cover less, fewer approvals, other approvers)', async () => {
  const app = await newApp('shop');
  const t = appTarget(app.id);
  // the first policy applies at once: there is nothing to weaken
  made(
    await v.write('SetApprovalPolicy', { target: t, approver_groups: [group], required: 1, covers: ['deploy', 'destroy', 'config'] }),
    'a first policy',
  );
  await grant(ben.id, 'App', app.id, 'Operate');

  // step 1 of the attack, each of its forms
  const removal = held(await v.write('DeleteApprovalPolicy', { target: t }), 'removing the policy');
  held(await v.write('SetApprovalPolicy', { target: t, covers: ['destroy', 'config'] }), 'dropping deploy from what it covers');
  held(
    await v.write('SetApprovalPolicy', { target: t, approver_groups: [] }),
    'letting whoever manages the app approve instead of the group',
  );
  const other = (await v.write<any>('CreateUserGroup', { name: `${P}-friends` })).id as string;
  held(await v.write('SetApprovalPolicy', { target: t, approver_groups: [group, other] }), 'adding an approver group');
  held(await v.write('SetApprovalPolicy', { target: t, approver_groups: [other] }), 'swapping the approver group for another');

  // nothing changed, so step 2 (the deploy) is still a request
  const pol = await policyOf(t);
  assert.deepEqual(
    [pol?.required, pol?.covers, pol?.approver_groups.map((g) => g.id)],
    [1, ['deploy', 'destroy', 'config'], [group]],
    'the policy was weakened by whoever asked',
  );
  assert.ok((await v.execute<Held>('DeployApp', { app: app.id })).approval_request?.id, 'the deploy of a protected app ran');

  // whoever asked does not decide it, and neither does an admin who is no approver under the policy as it stands
  assert.equal(
    await status(v.write('ApproveRequest', { id: removal })),
    403,
    'whoever asked to remove the policy approved that themselves',
  );
  assert.equal(
    await status(ada.c.write('ApproveRequest', { id: removal })),
    403,
    'an admin outside the approver group approved the removal',
  );

  // the request says what it is, to those who decide it
  const seen = await ben.c.read<ApprovalRequestDetail>('GetApprovalRequest', { id: removal });
  assert.equal(seen.kind, 'protection');
  assert.equal(seen.operation, 'DeleteApprovalPolicy');
  assert.equal(seen.may_decide, true);
  assert.match(seen.before ?? '', /protected: true[\s\S]*required: 1/);
  assert.match(seen.after ?? '', /protected: false/);

  // an approver under the current policy decides: then, and only then, the policy is gone
  const done = await ben.c.write<{ request: ApprovalRequest }>('ApproveRequest', { id: removal });
  assert.equal(done.request.status, 'approved');
  assert.equal(await policyOf(t), null);
  // what else waited on the policy that is gone no longer does
  assert.deepEqual((await v.read<ApprovalRequest[]>('ListApprovalRequests', { target: t, status: 'pending' })).length, 0);

  // names and counts in the audit log: who asked for what, in what it is weaker
  const asked = (await audits('approval.requested')).filter((e) => e.target_id === app.id && e.details?.kind === 'protection');
  assert.equal(asked.length, 5);
  assert.deepEqual(asked.find((e) => e.details?.request_id === removal)?.details?.changes, ['removed']);
  assert.deepEqual(asked.map((e) => String(e.details?.changes)).sort(), ['approvers', 'approvers', 'approvers', 'covers', 'removed']);
});

test('weakening in two steps: lowering the number of approvals waits, and removing the policy afterwards waits again', async () => {
  const app = await newApp('two-step');
  const t = appTarget(app.id);
  made(await v.write('SetApprovalPolicy', { target: t, approver_groups: [group], required: 2, covers: ['deploy'] }), 'a first policy');
  for (const u of [ben, cy]) await grant(u.id, 'App', app.id, 'Operate');

  const lower = held(await v.write('SetApprovalPolicy', { target: t, required: 1 }), 'asking for one approval instead of two');
  // decided under the policy as it stands: two approvals, not the one it asks for
  const first = await ben.c.write<{ request: ApprovalRequest }>('ApproveRequest', { id: lower });
  assert.equal(first.request.status, 'pending', 'one approval was enough to ask for only one');
  assert.equal((await policyOf(t))?.required, 2);
  await cy.c.write('ApproveRequest', { id: lower });
  assert.equal((await policyOf(t))?.required, 1);

  // the second step is not free because the first was approved
  const removal = held(await v.write('DeleteApprovalPolicy', { target: t }), 'removing the policy once it asks for one approval');
  assert.ok(await policyOf(t), 'the policy is gone');
  // the same thing asked again is the request there is
  assert.equal(held(await v.write('DeleteApprovalPolicy', { target: t }), 'asking again'), removal);

  // a request to weaken a protection that was changed since is closed, never carried out against another policy
  made(await v.write('SetApprovalPolicy', { target: t, required: 2 }), 'raising the count');
  assert.equal(
    await status(ben.c.write('ApproveRequest', { id: removal })),
    409,
    'a removal asked about one policy was approved against another',
  );
  assert.equal((await v.read<ApprovalRequestDetail>('GetApprovalRequest', { id: removal })).status, 'stale');
  assert.equal((await policyOf(t))?.required, 2);
});

test('tightening applies at once: a first policy, more approvals, more covered, fewer of the same approver groups, another waiting time, protecting an environment', async () => {
  const app = await newApp('tighten');
  const t = appTarget(app.id);
  const other = (await v.write<any>('CreateUserGroup', { name: `${P}-second` })).id as string;
  made(
    await v.write('SetApprovalPolicy', { target: t, approver_groups: [group, other], required: 1, covers: ['deploy'] }),
    'a first policy',
  );
  made(await v.write('SetApprovalPolicy', { target: t, required: 2 }), 'more approvals');
  made(await v.write('SetApprovalPolicy', { target: t, covers: ['deploy', 'destroy', 'config'] }), 'more covered');
  made(await v.write('SetApprovalPolicy', { target: t, approver_groups: [group] }), 'one of the two approver groups');
  made(await v.write('SetApprovalPolicy', { target: t, expires_hours: 2 }), 'another waiting time');
  made(
    await v.write('SetApprovalPolicy', {
      target: t,
      required: 2,
      covers: ['deploy', 'destroy', 'config'],
      approver_groups: [group],
      expires_hours: 2,
    }),
    'the same policy saved again',
  );
  const pol = await policyOf(t);
  assert.deepEqual(
    [pol?.required, pol?.covers, pol?.approver_groups.map((g) => g.id), pol?.expires_hours],
    [2, ['deploy', 'destroy', 'config'], [group], 2],
  );
  assert.equal((await v.read<ApprovalRequest[]>('ListApprovalRequests', { target: t, status: 'pending' })).length, 0);

  // an environment: its policy before it is protected, and protecting it, weaken nothing
  const slug = `${SLUG}t`;
  await v.write('CreateSecretEnvironment', { name: `${P}-tighten`, slug });
  made(
    await v.write('SetApprovalPolicy', { target: envTarget(slug), approver_groups: [group], required: 1 }),
    "an unprotected environment's policy",
  );
  made(await v.write('DeleteApprovalPolicy', { target: envTarget(slug) }), "removing an unprotected environment's policy");
  made(
    await v.write('SetApprovalPolicy', { target: envTarget(slug), approver_groups: [group], required: 1 }),
    "an unprotected environment's policy, again",
  );
  const on = made(await v.write<any>('UpdateSecretEnvironment', { env: slug, protected: true }), 'protecting an environment');
  assert.equal(on.protected, true);
  made(await v.write('SetApprovalPolicy', { target: envTarget(slug), required: 2 }), 'more approvals for a protected environment');
});

test('whoever manages secret environments does not unprotect one alone, nor delete it, nor hand its approvals to other people: someone else decides, under its policy', async () => {
  const slug = `${SLUG}p`;
  await v.write('CreateSecretEnvironment', { name: `${P}-prod`, slug });
  await v.write('SetApprovalPolicy', { target: envTarget(slug), approver_groups: [group], required: 1 });
  await v.write('UpdateSecretEnvironment', { env: slug, protected: true });
  // mal holds the capability (the role an environment manager has), and Manage on every name: no admin
  const mal = await person('mal');
  const role = await v.write<any>('CreateRole', { name: `${P}-env-managers`, capabilities: ['secrets.environments.manage'] });
  await v.write('BindRole', { role: role.id, user_target: { type: 'User', id: mal.id } });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: mal.id }, pattern: `${slug}:/**`, level: 'Manage' });

  // unprotect, change, protect again: stopped at the first step. The name the same call gives is kept: it weakens nothing
  const off = held(
    await mal.c.write('UpdateSecretEnvironment', { env: slug, protected: false, name: `${P}-production` }),
    'unprotecting a protected environment',
  );
  const envs = (await v.read<any>('ListSecretEnvironments')).environments as { slug: string; name: string; protected: boolean }[];
  const now = envs.find((e) => e.slug === slug)!;
  assert.equal(now.protected, true, 'the environment is unprotected');
  assert.equal(now.name, `${P}-production`);
  const change = await mal.c.write<any>('SetSecrets', { env: slug, changes: [{ path: '/shop', name: 'DB_URL', value: 'mal-value' }] });
  assert.equal(change.status, 'pending', 'a change in a protected environment was applied');

  // the other ways to the same end
  held(
    await mal.c.write('DeleteApprovalPolicy', { target: envTarget(slug) }),
    "removing its policy (the admins' again, where the group decided)",
  );
  held(await mal.c.write('SetApprovalPolicy', { target: envTarget(slug), approver_groups: [] }), 'handing its approvals to other people');
  held(
    await mal.c.write('DeleteSecretEnvironment', { env: slug, confirm: slug }),
    'deleting it (made again under its name it is unprotected)',
  );
  assert.ok(envs.some((e) => e.slug === slug));

  // mal does not decide what mal asked for; the capability is no approver
  assert.equal(await status(mal.c.write('ApproveRequest', { id: off })), 403, 'whoever asked to unprotect the environment approved that');
  assert.equal(
    await status(ada.c.write('ApproveRequest', { id: off })),
    403,
    'an admin who is no approver of this environment unprotected it',
  );
  // an approver reads it without holding any grant on a secret: it touches no name
  const seen = await ben.c.read<ApprovalRequestDetail>('GetApprovalRequest', { id: off });
  assert.equal(seen.kind, 'protection');
  assert.equal(seen.may_decide, true);
  await ben.c.write('ApproveRequest', { id: off });
  const after_ = ((await v.read<any>('ListSecretEnvironments')).environments as { slug: string; protected: boolean }[]).find(
    (e) => e.slug === slug,
  )!;
  assert.equal(after_.protected, false);
  const said = (await audits('policy.changed')).filter(
    (e) => e.details?.operation === 'UpdateSecretEnvironment' && e.details?.env === slug,
  );
  assert.ok(
    said.some((e) => String(e.details?.changes) === 'unprotected'),
    'unprotecting an environment is not in the audit log',
  );

  // an environment with no policy of its own: the admins decide, and not the one who asked
  const bareSlug = `${SLUG}b`;
  await v.write('CreateSecretEnvironment', { name: `${P}-bare`, slug: bareSlug, protected: true });
  const off2 = held(
    await ada.c.write('UpdateSecretEnvironment', { env: bareSlug, protected: false }),
    'an admin unprotecting an environment',
  );
  assert.equal(await status(ada.c.write('ApproveRequest', { id: off2 })), 403);
  assert.equal(
    await status(ben.c.write('ApproveRequest', { id: off2 })),
    404,
    'someone who is no admin unprotected an environment the admins approve',
  );
  await v.write('ApproveRequest', { id: off2 });
  assert.equal(
    ((await v.read<any>('ListSecretEnvironments')).environments as { slug: string; protected: boolean }[]).find((e) => e.slug === bareSlug)!
      .protected,
    false,
  );
});

test('break-glass: an admin with an open window weakens a protection at once, with the alert raised and every such change in the audit log under the window; without the window it waits again', async () => {
  const app = await newApp('glass');
  const t = appTarget(app.id);
  await v.write('SetApprovalPolicy', { target: t, approver_groups: [group], required: 2, covers: ['deploy', 'destroy'] });
  const slug = `${SLUG}g`;
  await v.write('CreateSecretEnvironment', { name: `${P}-glass`, slug, protected: true });

  const bg = await v.write<any>('StartBreakGlass', {
    reason: 'pass 30 weakens a protection in an emergency',
    minutes: 2,
    password: 'test-admin-pw',
  });
  await until(async () => {
    const listed = await v.read<any>('ListAlerts', { query: { type: 'BreakGlass' } });
    return ((listed.alerts ?? listed) as any[]).some((a) => a.type === 'BreakGlass' && !a.resolved && a.data.key === bg.id);
  }, 'the break-glass alert');
  made(await v.write('SetApprovalPolicy', { target: t, required: 1, covers: ['deploy'] }), 'weakening inside a break-glass window');
  made(await v.write('UpdateSecretEnvironment', { env: slug, protected: false }), 'unprotecting inside a break-glass window');
  made(await v.write('DeleteApprovalPolicy', { target: t }), 'removing inside a break-glass window');
  assert.equal(await policyOf(t), null);

  const through = (await audits('approval.bypassed')).filter((e) => e.details?.break_glass_id === bg.id);
  assert.deepEqual(through.map((e) => `${e.details?.operation}: ${String(e.details?.changes)}`).sort(), [
    'DeleteApprovalPolicy: removed',
    'SetApprovalPolicy: required,covers',
    'UpdateSecretEnvironment: removed',
  ]);
  const ended = await v.write<any>('EndBreakGlass', {});
  assert.equal(ended.bypassed, 3);

  // the window is over: the same person, the same change, waits
  await v.write('SetApprovalPolicy', { target: t, approver_groups: [group], required: 2, covers: ['deploy', 'destroy'] });
  held(await v.write('SetApprovalPolicy', { target: t, required: 1 }), 'weakening once the window ended');
  // another admin's window is theirs alone
  await ada.c.write('StartBreakGlass', { reason: 'pass 30: a window of somebody else', minutes: 2, password: ada.password });
  held(await v.write('DeleteApprovalPolicy', { target: t }), "weakening while another admin's window is open");
  await ada.c.write('EndBreakGlass', {});
});

// ------------------------------------------------------------------ CI trust
const ruleConfig = (grants: object, match: object = {}) => {
  const ids = fake.idsOf(REPO);
  return {
    issuer: 'github',
    issuer_url: fake.issuer,
    match: { repository: REPO, repository_id: String(ids.id), owner_id: String(ids.owner_id), ...match },
    grants,
  };
};
async function exchange(core: Vigil, token: string, ruleName?: string) {
  const r = await fetch(`${core.url}/auth/ci/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, ...(ruleName ? { rule: ruleName } : {}) }),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
async function ci(bearer: string, name: string, params: object = {}) {
  const r = await fetch(`${v.url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
    body: JSON.stringify(params),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
async function seal(value: string, run_id: string) {
  const k = (await (await fetch(`${v.url}/auth/ci/key`)).json()) as { key_id: string; key: string };
  return { key_id: k.key_id, sealed: sealText(JSON.stringify({ v: value, run_id, aud: v.url }), k.key) };
}

test('a Core that was never told its public URL has no audience: no CI trust rule is saved there and no token taken, until VIGIL_PUBLIC_URL (or VIGIL_CI_AUDIENCE) is set', async () => {
  // what such a Core calls itself is what every such install calls itself
  const everyones = `http://localhost:${bare.port}`;
  const config = ruleConfig({ apps: ['*'] });
  const saved = await bare.write<CiTrustRule>('CreateCiTrustRule', { name: `${P}-bare`, config }).then(
    () => 200,
    (e: { status?: number; message?: string }) => `${e.status}: ${e.message}`,
  );
  assert.match(
    String(saved),
    /^409: .*VIGIL_PUBLIC_URL/,
    'a rule was saved on a Core whose audience is the address every install falls back to',
  );
  assert.equal((await bare.read<CiTrustRule[]>('ListCiTrustRules')).length, 0);
  // a token asked for that address is one for every install: not taken, and said why
  const token = await fake.mintOidc(fake.jobClaims(REPO), { audience: everyones });
  const got = await exchange(bare, token);
  assert.equal(got.status, 409);
  assert.match(got.body.error, /VIGIL_PUBLIC_URL/);
  assert.equal(got.body.token, undefined);
  assert.equal((await fetch(`${bare.url}/auth/ci/key`)).status, 409, 'a job is told an audience that every install shares');
  const setup = await bare.read<any>('GetCiTrustSetup');
  assert.equal(setup.audience, '');
  assert.equal(setup.audience_set, false);
  // the Core that was told: its public URL is the audience, exactly as before
  assert.equal((await v.read<any>('GetCiTrustSetup')).audience, v.url);
});

test('a CI job that asks again finds the request that waits: the same run on the same app is one request, whatever its sealed boxes look like this time', async () => {
  const app = await newApp('ci');
  await v.write('SetApprovalPolicy', { target: appTarget(app.id), approver_groups: [group], required: 1, covers: ['deploy'] });
  await v.write<CiTrustRule>('CreateCiTrustRule', {
    name: `${P}-values`,
    config: ruleConfig({ apps: [app.name], values: { names: ['MIGRATION_TOKEN'] } }),
  });
  const ask = async (run_id: string, o: { value?: string; extra?: object } = {}) => {
    const cred = await exchange(v, await fake.mintOidc(fake.jobClaims(REPO, { run_id }), { audience: v.url }), `${P}-values`);
    assert.equal(cred.status, 200, JSON.stringify(cred.body));
    const r = await ci(cred.body.token, 'DeployApp', {
      app: app.id,
      values: { MIGRATION_TOKEN: await seal(o.value ?? `token-${RUN}`, run_id) },
      ...o.extra,
    });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    return r.body.approval_request.id as string;
  };
  const first = await ask('7001');
  // the job is retried: a new credential, the value sealed again (a sealed box is never the same twice)
  assert.equal(await ask('7001'), first, 'a retry of the same run made a second request');
  assert.equal(await ask('7001'), first);
  const waiting = await v.read<ApprovalRequest[]>('ListApprovalRequests', { target: appTarget(app.id), status: 'pending' });
  assert.equal(waiting.length, 1, `${waiting.length} requests wait for one run`);
  // another run is another request, and so is the same run asking for something else
  const second = await ask('7002');
  assert.notEqual(second, first, "another run's deploy was folded into the request of the first");
  assert.notEqual(
    await ask('7001', { extra: { services: ['app'] } }),
    first,
    'a deploy of other services was folded into the request that waits',
  );
  // the request there is still carries its values to the run: approved, it starts
  await grant(ben.id, 'App', app.id, 'Operate');
  const done = await ben.c.write<{ request: ApprovalRequest; run_id?: string }>('ApproveRequest', { id: first });
  assert.ok(done.run_id, 'the approved request of a retried job started no run');
});

test('a GitLab rule takes only protected branches and tags unless it says otherwise: on for a new rule, kept when the rule is saved again, refused for GitHub', async () => {
  const app = await newApp('gl');
  const match = { repository: 'acme/shop30', repository_id: '5150', owner_id: '77' };
  const made_ = await v.write<CiTrustRule>('CreateCiTrustRule', {
    name: `${P}-gitlab`,
    config: { issuer: 'gitlab', issuer_url: gitlabUrl, match: { ...match, refs: ['refs/heads/*'] }, grants: { apps: [app.name] } },
  });
  assert.equal((made_.match as any).ref_protected, true, 'a new GitLab rule does not ask for a protected ref');
  const job = (o: { ref: string; ref_protected?: string }) =>
    fake.mintOidc(
      {
        sub: `project_path:acme/shop30:ref_type:branch:ref:${o.ref}`,
        project_path: 'acme/shop30',
        project_id: '5150',
        namespace_path: 'acme',
        namespace_id: '77',
        ref: o.ref,
        ref_type: 'branch',
        ref_path: `refs/heads/${o.ref}`,
        pipeline_source: 'push',
        job_id: String(Math.floor(Math.random() * 1e9)),
        user_login: 'dev',
        ...(o.ref_protected !== undefined ? { ref_protected: o.ref_protected } : {}),
      },
      { audience: v.url, issuer: gitlabUrl },
    );
  assert.equal((await exchange(v, await job({ ref: 'main', ref_protected: 'true' }))).status, 200);
  // a branch anyone with Developer may push to, matched by the rule's ref pattern
  assert.equal(
    (await exchange(v, await job({ ref: 'feature-x', ref_protected: 'false' }))).status,
    401,
    'a job on an unprotected branch got a credential',
  );
  assert.equal(
    (await exchange(v, await job({ ref: 'feature-y' }))).status,
    401,
    'a token that does not say whether its ref is protected got a credential',
  );
  const tested = await v.write<any>('TestCiToken', { token: await job({ ref: 'feature-z', ref_protected: 'false' }) });
  // what the job had there is the token's own value, a code both languages word ('' when the token does not say)
  assert.deepEqual([tested.ok, tested.rules[0].condition, tested.rules[0].had], [false, 'ref_protected', 'false']);
  assert.equal((await v.write<any>('TestCiToken', { token: await job({ ref: 'feature-w' }) })).rules[0].had, '');

  // saved again by a client that does not know the condition: it stays as it was
  const again = await v.write<CiTrustRule>('UpdateCiTrustRule', {
    rule: made_.id,
    config: { issuer: 'gitlab', issuer_url: gitlabUrl, match: { ...match, refs: ['refs/heads/*'] }, grants: { apps: [app.name] } },
  });
  assert.equal((again.match as any).ref_protected, true);
  // turned off on purpose: any branch the pattern names
  const off = await v.write<CiTrustRule>('UpdateCiTrustRule', {
    rule: made_.id,
    config: {
      issuer: 'gitlab',
      issuer_url: gitlabUrl,
      match: { ...match, refs: ['refs/heads/*'], ref_protected: false },
      grants: { apps: [app.name] },
    },
  });
  assert.equal((off.match as any).ref_protected, false);
  assert.equal((await exchange(v, await job({ ref: 'feature-x', ref_protected: 'false' }))).status, 200);
  // GitHub's tokens never say: a GitHub rule that asked for it would take no job, so it is refused when saved
  assert.equal(
    await status(
      v.write('CreateCiTrustRule', { name: `${P}-gh-protected`, config: ruleConfig({ apps: [app.name] }, { ref_protected: true }) }),
    ),
    400,
  );
});

test("an issuer's signing keys that cannot be read again are believed for 24 hours after they were last read, then no token of that issuer is taken, and it says why", async () => {
  const app = await newApp('keys');
  await v.write<CiTrustRule>('CreateCiTrustRule', { name: `${P}-keys`, config: ruleConfig({ apps: [app.name] }) });
  const token = () => fake.mintOidc(fake.jobClaims(REPO), { audience: v.url });
  assert.equal((await exchange(v, await token(), `${P}-keys`)).status, 200);
  const read = Date.now();
  // from now on Core cannot read the issuer's keys (the address answers a redirect, which is never followed)
  fake.jwksRedirect = `${fake.base}/elsewhere`;
  try {
    // inside the time: the kept keys still count (an issuer that is unreachable for a while stops no deploy)
    if (Date.now() - read < (KEEP_S - 2) * 1000) assert.equal((await exchange(v, await token(), `${P}-keys`)).status, 200);
    await sleep(KEEP_S * 1000 + 1500 - (Date.now() - read));
    const late = await exchange(v, await token(), `${P}-keys`);
    assert.equal(
      late.status,
      503,
      `keys last read ${Math.round((Date.now() - read) / 1000)} s ago, with ${KEEP_S} s allowed, still signed a job in`,
    );
    assert.match(late.body.error, /signing keys/);
    assert.equal(late.body.token, undefined);
    const tested = await v.write<any>('TestCiToken', { token: await token() });
    assert.deepEqual([tested.ok, tested.refused], [false, 'keys_too_old']);
  } finally {
    fake.jwksRedirect = '';
  }
  // the issuer answers again: its tokens are taken again
  await until(
    async () => (await exchange(v, await token(), `${P}-keys`)).status === 200,
    'tokens are taken once the keys are read again',
    8000,
  );
});

test("the compose file Vigil ships gives VIGIL_PUBLIC_URL no default (a default would be every install's audience)", async () => {
  const { readFileSync } = await import('node:fs');
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const line = compose.split('\n').find((l) => /^\s*VIGIL_PUBLIC_URL:/.test(l));
  assert.ok(line, 'compose.yaml passes VIGIL_PUBLIC_URL on');
  assert.match(line!, /\$\{VIGIL_PUBLIC_URL:-\}\s*$/, `compose.yaml: ${line}`);
});
