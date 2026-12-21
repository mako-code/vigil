/**
 * Protected environments, approvals, break-glass, provisioning connections and blueprints on Core's own server, on a
 * real Core.
 *
 *   node --test packages/core/test/protected-environments.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ApprovalRequest, ApprovalRequestDetail, AuditEvent, BreakGlass } from '@vigil/shared';
import { RUN, startCore } from './helpers.ts';

const P = `p28-${RUN}`;
const HOOK_SECRET = `${P}-hook-secret-of-its-own`;
const v = await startCore({});
after(async () => {
  await v.stop();
});

type C = Pick<typeof v, 'read' | 'write' | 'execute'>;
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
const COMPOSE = 'services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n';
const nowhere = (await v.write<any>('CreateServer', { name: `${P}-nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id as string;
const pendingOn = (id: string) => v.read<ApprovalRequest[]>('ListApprovalRequests', { target: { type: 'App', id }, status: 'pending' });
const until = async <T>(f: () => Promise<T | undefined | false>, what: string, ms = 20_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const x = await f();
    if (x) return x;
    if (Date.now() > end) assert.fail(`${what}: not within ${ms} ms`);
    await sleep(150);
  }
};
/** a push as GitHub signs it, to a workflow's listener */
async function push(workflow: string) {
  const body = JSON.stringify({
    ref: 'refs/heads/main',
    after: 'abc123',
    repository: { full_name: 'acme/app' },
    delivery: Math.random().toString(36).slice(2),
  });
  const r = await fetch(`${v.url}/listener/github/workflow/${workflow}/__ANY__`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': `${P}-${Math.random().toString(36).slice(2)}`,
      'x-hub-signature-256': `sha256=${createHmac('sha256', HOOK_SECRET).update(body).digest('hex')}`,
    },
    body,
  });
  return { status: r.status, json: (await r.json()) as any };
}

test("a protected environment's value is the one a deploy gets: a value in the base environment (a nearer folder's, a server's own) never takes its place", async () => {
  const env = `${P}-prod`;
  await v.write('CreateSecretEnvironment', { name: env, slug: env, protected: true });
  const server = (await v.write<any>('CreateServer', { name: `${P}-prod-server`, config: { address: 'wss://127.0.0.1:1' } })).id as string;
  // production's value, approved by someone else: the admin asks in a break-glass window so the test needs no second admin
  await v.write('StartBreakGlass', { reason: 'pass 28 sets the approved value', minutes: 2, password: 'test-admin-pw' });
  await v.write('SetSecrets', { env, changes: [{ path: `/${P}`, name: 'DB_URL', value: 'approved-production-value' }] });
  await v.write('EndBreakGlass', {});
  // what a process of an app in production, in the folder /<P>/web, on that server gets
  const got = async () =>
    (await v.write<any>('ExportSecrets', { env, path: `/${P}/web`, target: { type: 'Server', id: server }, format: 'json' })).values
      .DB_URL as string;
  assert.equal(await got(), 'approved-production-value');

  // mal manages the folder everywhere but in production (the catch-all does not reach a protected environment)
  const mal = await person('mal');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: mal.id }, pattern: `*:/${P}/**`, level: 'Manage' });
  assert.equal(
    (
      await mal.c
        .write<any>('SetSecrets', { env, changes: [{ path: `/${P}`, name: 'DB_URL', value: 'x' }] })
        .catch((e) => ({ status: e.status }))
    ).status,
    403,
    'mal writes in production',
  );

  // a nearer folder's value in the base environment: applied at once, nobody approves it
  const near = await mal.c.write<any>('SetSecrets', {
    env: 'base',
    changes: [{ path: `/${P}/web`, name: 'DB_URL', value: 'mal-nearer-folder' }],
  });
  assert.equal(near.status, 'applied');
  assert.equal(
    await got(),
    'approved-production-value',
    "a value in a nearer folder of the base environment took the place of production's approved value",
  );

  // the server's own value (an override lives in the base environment): mal manages that server
  await grant(mal.id, 'Server', server, 'Manage');
  const over = await mal.c.write<any>('SetSecrets', {
    env: 'base',
    target: { type: 'Server', id: server },
    changes: [{ path: `/${P}`, name: 'DB_URL', value: 'mal-server-override' }],
  });
  assert.equal(over.status, 'applied');
  assert.equal(
    await got(),
    'approved-production-value',
    "a server's own value in the base environment took the place of production's approved value",
  );

  // what production does not set still comes from the base environment, the nearest first, a server's own before it
  await mal.c.write('SetSecrets', {
    env: 'base',
    changes: [
      { path: `/${P}`, name: 'ONLY_BASE', value: 'base-far' },
      { path: `/${P}/web`, name: 'ONLY_BASE', value: 'base-near' },
    ],
  });
  const all = (await v.write<any>('ExportSecrets', { env, path: `/${P}/web`, target: { type: 'Server', id: server }, format: 'json' }))
    .values;
  assert.equal(all.ONLY_BASE, 'base-near');
  // and an unprotected environment reads as before: the server's own value first
  const dev = `${P}-dev`;
  await v.write('CreateSecretEnvironment', { name: dev, slug: dev });
  await v.write('SetSecrets', { env: dev, changes: [{ path: `/${P}`, name: 'DB_URL', value: 'dev-value' }] });
  const inDev = async (target?: object) =>
    (await v.write<any>('ExportSecrets', { env: dev, path: `/${P}`, ...(target ? { target } : {}), format: 'json' })).values.DB_URL;
  assert.equal(await inDev(), 'dev-value');
  assert.equal(await inDev({ type: 'Server', id: server }), 'mal-server-override');
});

test('what a workflow asks for when the platform runs it is also whoever saved the workflow: an admin does not approve the deploy their own workflow asked for (a call step, a script step)', async () => {
  const group = (await v.write<any>('CreateUserGroup', { name: `${P}-approvers` })).id as string;
  const ada = await person('ada', { admin: true });
  const ben = await person('ben');
  for (const u of [ada, ben]) await v.write('AddUserToUserGroup', { user_group: group, user: u.id });
  const protect = async (name: string) => {
    // the first admin saves the app: it is not ada's
    const s = await v.write<any>('CreateApp', { name: `${P}-${name}`, config: { server_id: nowhere, compose: COMPOSE } });
    await v.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, approver_groups: [group], required: 1 });
    await grant(ben.id, 'App', s.id, 'Operate');
    return s.id as string;
  };

  // a call step, the workflow run by a push: it runs as the platform
  const byCall = await protect('by-call');
  const wf = await ada.c.write<any>('CreateWorkflow', {
    name: `${P}-wf-call`,
    config: { webhook_enabled: true, webhook_secret: HOOK_SECRET, steps: [{ kind: 'call', call: 'DeployApp', params: { app: byCall } }] },
  });
  const r = await push(wf.id);
  assert.equal(r.status, 202, JSON.stringify(r.json));
  await v.waitUpdate(r.json.run_id);
  const viaCall = (await pendingOn(byCall))[0]!;
  assert.ok(viaCall, 'the workflow made no request');
  assert.equal(viaCall.origin, 'webhook');
  assert.equal(
    await status(ada.c.write('ApproveRequest', { id: viaCall.id })),
    403,
    'the admin who saved the workflow approved the deploy it asked for',
  );
  assert.equal((await ada.c.read<ApprovalRequestDetail>('GetApprovalRequest', { id: viaCall.id })).why_not, 'own');

  // a script step that calls Core itself: the call comes with the step's key, and is still the workflow's
  const byScript = await protect('by-script');
  const wf2 = await ada.c.write<any>('CreateWorkflow', {
    name: `${P}-wf-script`,
    config: {
      webhook_enabled: true,
      webhook_secret: HOOK_SECRET,
      steps: [{ kind: 'script', source: `await vigil.execute('DeployApp', { app: ${JSON.stringify(byScript)} });\n` }],
    },
  });
  const r2 = await push(wf2.id);
  assert.equal(r2.status, 202, JSON.stringify(r2.json));
  const run2 = await v.waitUpdate(r2.json.run_id);
  const viaScript = (await pendingOn(byScript))[0]!;
  assert.ok(viaScript, `the script made no request: ${v.logsOf(run2)}`);
  assert.notEqual(viaScript.origin, 'manual', 'a deploy a script step asked for reads as asked by hand');
  assert.equal(
    await status(ada.c.write('ApproveRequest', { id: viaScript.id })),
    403,
    'the admin who saved the workflow approved the deploy its script asked for',
  );

  // someone else still decides both
  for (const q of [viaCall, viaScript])
    assert.equal((await ben.c.write<{ request: ApprovalRequest }>('ApproveRequest', { id: q.id })).request.status, 'approved');
});

const audits = async (action: string) =>
  (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: [action], limit: 200 })).events;

test("a break-glass window's alert is not closed by hand while the window is open: it ends with the window", async () => {
  const bg = await v.write<BreakGlass>('StartBreakGlass', {
    reason: 'pass 28 closes its own alert',
    minutes: 2,
    password: 'test-admin-pw',
  });
  const open = async () => {
    const listed = await v.read<any>('ListAlerts', { query: { type: 'BreakGlass' } });
    return ((listed.alerts ?? listed) as any[]).filter((a) => a.type === 'BreakGlass' && !a.resolved && a.data.key === bg.id);
  };
  const alert = await until(async () => (await open())[0], 'the break-glass alert');
  const closed = await status(v.write('CloseAlert', { id: alert.id }));
  const still = (await open()).length;
  await v.write('EndBreakGlass', {});
  assert.equal(closed, 409, 'the admin closed the alert of a window that is still open');
  assert.equal(still, 1);
  await until(async () => (await open()).length === 0, 'the alert closes with its window');
});

test("deleting or moving a secret that has a value in a protected environment is nobody's to do alone: an admin does it only inside a break-glass window, where it is audited", async () => {
  const env = `${P}-vault`;
  await v.write('CreateSecretEnvironment', { name: env, slug: env, protected: true });
  await v.write('StartBreakGlass', { reason: 'pass 28 sets the approved values', minutes: 2, password: 'test-admin-pw' });
  await v.write('SetSecrets', {
    env,
    changes: [
      { path: `/${P}-l3`, name: 'KEEP', value: 'approved-one' },
      { path: `/${P}-l3`, name: 'STAY', value: 'approved-two' },
    ],
  });
  await v.write('EndBreakGlass', {});
  const names = async () => (await v.read<any>('ListStoredSecrets', { path: `/${P}-l3` })).secrets.map((x: any) => x.name).sort();
  // alone, with no window: refused, and the values stay where they are
  assert.equal(
    await status(v.write('DeleteSecret', { path: `/${P}-l3`, name: 'KEEP' })),
    409,
    'an admin deleted a secret out of a protected environment alone',
  );
  assert.equal(
    await status(v.write('MoveSecret', { path: `/${P}-l3`, name: 'STAY', to_name: 'ELSEWHERE' })),
    409,
    'an admin moved a secret away under a protected environment alone',
  );
  assert.deepEqual(await names(), ['KEEP', 'STAY']);
  // in a window it goes through, counted and in the audit log with the window's id
  const bg = await v.write<BreakGlass>('StartBreakGlass', {
    reason: 'pass 28 removes a leaked credential',
    minutes: 2,
    password: 'test-admin-pw',
  });
  await v.write('DeleteSecret', { path: `/${P}-l3`, name: 'KEEP' });
  await v.write('MoveSecret', { path: `/${P}-l3`, name: 'STAY', to_name: 'ELSEWHERE' });
  const ended = await v.write<BreakGlass>('EndBreakGlass', {});
  assert.equal(ended.bypassed, 2);
  assert.deepEqual(await names(), ['ELSEWHERE']);
  const mine = (await audits('approval.bypassed')).filter((e) => e.details.break_glass_id === bg.id);
  assert.deepEqual(mine.map((e) => [e.details.operation, e.details.names]).sort(), [
    ['DeleteSecret', [`/${P}-l3/KEEP`]],
    ['MoveSecret', [`/${P}-l3/STAY`]],
  ]);
});

test('where config changes wait, a deploy that would write an image or a followed tag into the config waits too', async () => {
  const s = await v.write<any>('CreateApp', { name: `${P}-config-only`, config: { server_id: nowhere, compose: COMPOSE } });
  await v.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, covers: ['config'] });
  // a plain deploy is not covered: it starts
  const plain = await v.execute<any>('DeployApp', { app: s.id });
  assert.ok(plain.id && !plain.approval_request, JSON.stringify(plain));
  await v.waitUpdate(plain.id);
  for (const params of [{ images: { app: 'busybox:1.36' } }, { follow: ['app'] }]) {
    const r = await v.execute<any>('DeployApp', { app: s.id, ...params });
    assert.ok(
      r?.approval_request?.id,
      `a deploy with ${JSON.stringify(params)} changed a config that waits for approval: ${JSON.stringify(r).slice(0, 300)}`,
    );
  }
  assert.match((await v.read<any>('GetApp', { app: s.id })).config.compose, /busybox:1\.37/);
});

test('a provisioning connection lists and changes only the accounts it made, unless an admin turned on "manage every account" for it', async () => {
  const made = await v.write<any>('CreateScimConnection', { name: `${P}-hr` });
  assert.equal(made.connection.manage_all, false, 'a new connection manages every account');
  const scim = (token: string, method: string, path: string, body?: unknown) =>
    fetch(`${v.url}/scim/v2${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const hr = (method: string, path: string, body?: unknown) => scim(made.token, method, path, body);
  const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
  const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
  const off = { schemas: [PATCH], Operations: [{ op: 'replace', value: { active: false } }] };
  // an account made in Vigil, and an admin
  const local = await person('local');
  const boss = await person('boss', { admin: true });
  // the connection's own
  const own = (await (
    await hr('POST', '/Users', { schemas: [USER], userName: `${P}-hired`, emails: [{ value: 'hired@example.test', primary: true }] })
  ).json()) as any;
  assert.ok(own.id, JSON.stringify(own));

  // what it lists is what it made: no other person's name or email
  const listed = (await (await hr('GET', '/Users?count=200')).json()) as any;
  assert.deepEqual(
    listed.Resources.map((u: any) => u.userName),
    [`${P}-hired`],
    'a connection lists accounts it did not make',
  );
  const found = (await (await hr('GET', `/Users?filter=${encodeURIComponent(`userName eq "${local.username}"`)}`)).json()) as any;
  assert.equal(found.totalResults, 0);
  for (const other of [local, boss]) {
    assert.equal((await hr('GET', `/Users/${other.id}`)).status, 404);
    // it neither deactivates, renames, changes nor takes it over
    assert.equal((await hr('PATCH', `/Users/${other.id}`, off)).status, 404, 'a connection deactivated an account it did not make');
    assert.equal(
      (
        await hr('PUT', `/Users/${other.id}`, {
          schemas: [USER],
          userName: `${other.username}-renamed`,
          emails: [{ value: 'taken@example.test', primary: true }],
        })
      ).status,
      404,
    );
    assert.equal((await hr('DELETE', `/Users/${other.id}`)).status, 404);
    const now = await v.read<any>('FindUser', { user: other.id });
    assert.deepEqual(
      [now.username, now.enabled, now.managed_by ?? ''],
      [other.username, true, ''],
      'an account the connection did not make was changed',
    );
  }
  // a name that is taken is a taken name: it is not handed the account
  assert.equal((await hr('POST', '/Users', { schemas: [USER], userName: local.username })).status, 409);
  // its own account it still changes and ends
  assert.equal((await hr('PATCH', `/Users/${own.id}`, off)).status, 200);
  assert.equal((await v.read<any>('FindUser', { user: own.id })).enabled, false);

  // a second connection does not reach the first one's accounts either
  const second = await v.write<any>('CreateScimConnection', { name: `${P}-idp` });
  assert.equal((await scim(second.token, 'GET', `/Users/${own.id}`)).status, 404, "a connection reached another connection's account");

  // an admin turns "manage every account" on for it (an admin only): now it reaches them, as a directory does
  assert.equal(await status(local.c.write('UpdateScimConnection', { id: second.connection.id, manage_all: true })), 403);
  const on = await v.write<any>('UpdateScimConnection', { id: second.connection.id, manage_all: true });
  assert.equal(on.manage_all, true);
  assert.equal((await scim(second.token, 'GET', `/Users/${local.id}`)).status, 200);
  assert.equal((await scim(second.token, 'PATCH', `/Users/${local.id}`, off)).status, 200);
  assert.equal((await v.read<any>('FindUser', { user: local.id })).enabled, false);
  // the first is as it was
  assert.equal((await hr('GET', `/Users/${local.id}`)).status, 404);
  const changed = (await audits('policy.changed')).find((e) => e.details.connection === `${P}-idp`)!;
  assert.deepEqual([changed.details.policy, changed.details.scope, changed.details.was], ['scim', 'every account', 'accounts it made']);
  // and off again: nothing of what it took over is its own to change
  await v.write('UpdateScimConnection', { id: second.connection.id, manage_all: false });
  assert.equal((await scim(second.token, 'GET', `/Users/${local.id}`)).status, 404);
});

test("a blueprint's files declare nothing on Core's own server (an app, a checkout step, a call on it) and no role unless an admin turned the switch on for it; the plan says why", async () => {
  const local = (await v.read<any[]>('ListServers')).find((x) => x.name === 'local');
  assert.ok(local?.config?.local ?? local, 'this Core has no server of its own');
  const b = await v.write<any>('CreateBlueprint', { name: `${P}-host-bp`, config: { file_contents: '', manage_user_groups: true } });
  assert.equal(b.config.script_steps, false);
  const names = async (list: string) => (await v.read<any[]>(list)).map((x) => x.name);
  const roles = async () => (await v.read<any>('ListRoles')).map((x: any) => x.name);
  /** the files, planned and applied: the problem the plan names, by its code */
  const tryFiles = async (text: string) => {
    await v.write('UpdateBlueprint', { blueprint: b.id, config: { file_contents: text } });
    const r = await v.write<any>('RefreshBlueprintPlan', { blueprint: b.id });
    await v.run('ApplyBlueprint', { blueprint: b.id }).catch(() => undefined);
    return (r.info.problems as any[]).filter((p) => p.level === 'error');
  };
  const app = (name: string, server: string) =>
    `kind: App\nname: ${name}\nconfig:\n  server: ${server}\n  compose: |\n    services:\n      app:\n        image: busybox:1.37\n        command: sleep 1d\n        volumes: ["/:/host"]\n`;
  const cases: [string, string, string, () => Promise<string[]>][] = [
    ['an app on it', app(`${P}-on-core`, 'local'), 'server', () => names('ListApps')],
    [
      'a checkout step on it',
      `kind: Workflow\nname: ${P}-on-core\nconfig:\n  steps:\n    - kind: checkout\n      server: local\n      repo: acme/app\n      commands: id\n`,
      'checkout',
      () => names('ListWorkflows'),
    ],
    [
      'a call on it, inside a group',
      `kind: Workflow\nname: ${P}-on-core\nconfig:\n  steps:\n    - name: both\n      steps:\n        - call: Sleep\n          params: { ms: 1 }\n        - call: PruneImages\n          params: { server: local }\n`,
      'call',
      () => names('ListWorkflows'),
    ],
    [
      'a call on every server by pattern',
      `kind: Workflow\nname: ${P}-on-core\nconfig:\n  steps:\n    - call: PruneImages\n      targets: "*"\n`,
      'call',
      () => names('ListWorkflows'),
    ],
  ];
  for (const [what, text, why, made] of cases) {
    const errors = await tryFiles(text);
    const said = errors.find((p) => p.code === 'err.sync.coresHostIsOff');
    assert.ok(said, `${what}: the plan does not say why: ${JSON.stringify(errors)}`);
    assert.deepEqual([said.params.name, said.params.why], [`${P}-on-core`, why], what);
    assert.ok(said.line > 0, 'the problem names no line');
    assert.ok(!(await made()).includes(`${P}-on-core`), `${what}: the files made it on Core's own host with the switch off`);
  }
  // a role: Manage on everything, bound to anyone, was the files' to declare
  const role = `kind: Role\nname: ${P}-owners\nconfig:\n  all: { Server: { level: Manage, specific: [Terminal] } }\n`;
  const errors = await tryFiles(role);
  assert.ok(
    errors.some((p) => p.code === 'err.sync.rolesAreOff' && String(p.params.names).includes(`${P}-owners`)),
    `the plan does not say why: ${JSON.stringify(errors)}`,
  );
  assert.ok(!(await roles()).includes(`${P}-owners`), 'the files made a role with the switch off');

  // elsewhere it applies as before: an app on another server, a workflow that calls nothing on Core's own
  assert.deepEqual(
    await tryFiles(
      app(`${P}-elsewhere`, `${P}-nowhere`) +
        `---\nkind: Workflow\nname: ${P}-wf-elsewhere\nconfig:\n  steps:\n    - call: PruneImages\n      params: { server: ${P}-nowhere }\n`,
    ),
    [],
  );
  assert.ok((await names('ListApps')).includes(`${P}-elsewhere`));
  assert.ok((await names('ListWorkflows')).includes(`${P}-wf-elsewhere`));
  // what Vigil already holds on its own server is left alone when the files say the same, and not changed by them
  const mine = await v.write<any>('CreateApp', {
    name: `${P}-admin-made`,
    config: { server_id: local.id, compose: 'services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n' },
  });
  const same = `kind: App\nname: ${P}-admin-made\nconfig:\n  server: local\n  compose: |\n    services:\n      app:\n        image: busybox:1.37\n        command: sleep 1d\n`;
  assert.deepEqual(
    (await tryFiles(same)).filter((p) => p.code === 'err.sync.coresHostIsOff'),
    [],
    'an app the files only repeat was refused',
  );
  const changed = await tryFiles(same.replace('sleep 1d', 'sleep 2d'));
  assert.ok(
    changed.some((p) => p.code === 'err.sync.coresHostIsOff'),
    JSON.stringify(changed),
  );
  assert.match(
    (await v.read<any>('GetApp', { app: mine.id })).config.compose,
    /sleep 1d/,
    "the files changed an app on Core's own host with the switch off",
  );

  // an admin turns the switch on for this blueprint: the same files apply
  await v.write('UpdateBlueprint', { blueprint: b.id, config: { script_steps: true } });
  assert.deepEqual(await tryFiles(cases[1]![1] + '---\n' + role), []);
  assert.ok((await names('ListWorkflows')).includes(`${P}-on-core`));
  assert.ok((await roles()).includes(`${P}-owners`));
});

test("nobody's account is named as Core's own actions are (System, Vigil): a person does not read as Core in a run, a request or the audit log", async () => {
  const sly = await person('sly');
  for (const name of ['System', 'system', 'SYSTEM', 'Vigil']) {
    assert.equal(await status(sly.c.write('UpdateUsername', { username: name })), 409, `a person renamed themselves ${name}`);
    assert.equal(
      await status(v.write('CreateLocalUser', { username: name, password: `Pw-${RUN}-9!x-long-enough` })),
      409,
      `an account was made with the name ${name}`,
    );
    assert.equal(await status(v.write('CreateServiceUser', { username: name })), 409, `a service user was made with the name ${name}`);
  }
  assert.equal((await v.read<any>('FindUser', { user: sly.id })).username, sly.username);
  // any other name is theirs to take
  assert.equal(await status(sly.c.write('UpdateUsername', { username: `${P}-systems` })), 200);
});

// last: it cuts this Core's audit chain
test("the audit chain's beginning is removed only under an anchor Core's own key signed: one signed by another key proves nothing", async () => {
  const before = await v.read<any>('VerifyAuditChain', {});
  assert.equal(before.ok, true, JSON.stringify(before));
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.exec('DROP TRIGGER IF EXISTS audit_no_delete');
  const cut = db.prepare('SELECT seq, hash FROM audit_events ORDER BY seq LIMIT 1 OFFSET 4').get() as { seq: number; hash: string };
  // whoever writes the database signs a "pruned" anchor with a key of their own, and takes the first events away
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const ts = Date.now();
  const signature = sign(null, Buffer.from(`vigil-audit-anchor:v1\npruned\n${cut.seq}\n${ts}\n${cut.hash}`), privateKey).toString('base64');
  db.prepare('INSERT INTO audit_anchors (seq, ts, hash, kind, signature, pub) VALUES (?, ?, ?, ?, ?, ?)').run(
    cut.seq,
    ts,
    cut.hash,
    'pruned',
    signature,
    publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  );
  db.prepare('DELETE FROM audit_events WHERE seq <= ?').run(cut.seq);
  db.close();
  const after = await v.read<any>('VerifyAuditChain', {});
  assert.deepEqual(
    [after.ok, after.reason, after.broken_at],
    [false, 'start', cut.seq + 1],
    `events were removed under an anchor of somebody's own key and the chain still verifies: ${JSON.stringify(after)}`,
  );
});
