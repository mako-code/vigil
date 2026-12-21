/**
 * Approvals and break-glass against a running Core: every door a deploy, a destroy or a config change of a protected
 * app, or a change in a protected secret environment, could take without its approval. Each test is one a naive
 * implementation fails.
 *
 * Two Cores: `v` as shipped, `fast` with an hour and a minute of 1.5 s for what ends at its time. Most apps sit on a
 * server that is nowhere (a run of one starts, says who it ran as and what it carries, and fails at once); one deploy
 * on the dind at the end.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ApprovalRequest, ApprovalRequestDetail, AuditEvent, BreakGlass } from '@vigil/shared';
import { base32Decode, Browser, stepNow, totp } from './fake-oidc.ts';
import { dind } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { ensure } from './images.ts';

const P = `apr-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WEBHOOK_SECRET = 'apr-webhook-secret-of-its-own';
const TICK = 1500;
const COMPOSE = (cmd = 'sleep 1d') => `services:\n  app:\n    image: busybox:1.37\n    command: ${cmd}\n`;
type C = Pick<Vigil, 'read' | 'write' | 'execute' | 'cookie'>;
type Key = { key: string; secret: string };

let v: Vigil;
let fast: Vigil;
let nowhere: string;
let sink: Server;
const got: { path: string; body: any }[] = [];
let SINK = '';

const users: Record<string, { c: C; id: string; password: string; username: string }> = {};
/** A person made by the admin and signed in. */
async function person(core: Vigil, name: string) {
  const username = `${P}${name}`;
  const password = `${name}-Pw-${RUN}-9!x`;
  const u = await core.write('CreateLocalUser', { username, password });
  return { c: await core.as(username, password), id: u.id as string, password, username };
}
const audits = async (core: Vigil, action: string) =>
  (await core.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: [action], limit: 200 })).events;
const refusal = async (p: Promise<unknown>): Promise<number> =>
  p.then(
    () => 200,
    (e: { status?: number }) => e.status ?? 0,
  );
const give = (core: Vigil, user_id: string, id: string, level = 'Operate') =>
  core.write('GrantOnResource', { user_target: { type: 'User', id: user_id }, resource_target: { type: 'App', id }, permission: level });
const runsOf = (core: Vigil, id: string, operation = 'DeployApp') =>
  core.read<any[]>('ListActivity', { target: { type: 'App', id }, operation });
/** a call with an API key: its status and its answer */
const withKey = async (core: Vigil, k: Key, name: string, params: object) => {
  const r = await fetch(`${core.url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
    body: JSON.stringify(params),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

/** An app on a server that is nowhere, protected when `group` (or `covers`) is given. */
async function app(
  core: Vigil,
  name: string,
  o: { group?: string | null; required?: number; covers?: string[]; config?: object; server?: string } = {},
) {
  const s = await core.write('CreateApp', {
    name: `${P}${name}`,
    config: { server_id: o.server ?? nowhere, compose: COMPOSE(), ...o.config },
  });
  if (o.group !== undefined || o.covers)
    await core.write('SetApprovalPolicy', {
      target: { type: 'App', id: s.id },
      approver_groups: o.group ? [o.group] : [],
      required: o.required ?? 1,
      ...(o.covers ? { covers: o.covers } : {}),
    });
  return s as { id: string; name: string };
}
/** Ask for something a protected app holds: the answer is a request, never a run. */
async function ask(c: C, id: string, params: object = {}, call = 'DeployApp'): Promise<string> {
  const r = await c.execute<any>(call, { app: id, ...params });
  assert.ok(r?.approval_request?.id, `${call} of a protected app answered ${JSON.stringify(r)}`);
  assert.deepEqual(Object.keys(r.approval_request).sort(), ['id', 'status']);
  assert.equal(r.approval_request.status, 'pending');
  assert.equal(typeof r.message, 'string');
  assert.equal(r.id, undefined, 'a run started');
  return r.approval_request.id;
}
const detail = (c: C, id: string) => c.read<ApprovalRequestDetail>('GetApprovalRequest', { id });

let group: string;
before(async () => {
  sink = createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      try {
        got.push({ path: req.url ?? '', body: JSON.parse(b) });
      } catch {}
      res.writeHead(200).end('ok');
    });
  });
  await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
  SINK = `http://127.0.0.1:${(sink.address() as { port: number }).port}`;
  [v, fast] = await Promise.all([
    startCore({ env: { VIGIL_WEBHOOK_SECRET: 'apr-core-secret' } }),
    startCore({ env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_APPROVAL_HOUR_MS: String(TICK), VIGIL_BREAK_GLASS_MINUTE_MS: String(TICK) } }),
  ]);
  nowhere = (await v.write('CreateServer', { name: `${P}nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id;
  for (const n of ['ana', 'ben', 'cy', 'dee', 'eve']) users[n] = await person(v, n);
  group = (await v.write('CreateUserGroup', { name: `${P}approvers` })).id;
  // ana asks and is in the group; ben and eve approve; cy is in the group without Operate; dee has Operate and no group
  for (const n of ['ana', 'ben', 'cy', 'eve']) await v.write('AddUserToUserGroup', { user_group: group, user: users[n].id });
});
after(async () => {
  for (const name of dind('ps', '-aq', '--filter', `name=${P}`).split('\n').filter(Boolean)) dind('rm', '-f', name);
  for (const net of dind('network', 'ls', '-q', '--filter', `name=${P}`).split('\n').filter(Boolean)) dind('network', 'rm', net);
  await Promise.all([v?.stop(), fast?.stop()]);
  sink?.close();
});

test('a deploy of a protected app starts no run: it makes a request, and whoever asked never approves it (a second session, their own API key)', async () => {
  const s = await app(v, 'self', { group });
  for (const n of ['ana', 'ben', 'dee', 'eve']) await give(v, users[n].id, s.id);
  assert.equal((await v.read('GetApprovalPolicy', { target: { type: 'App', id: s.id } })).protected, true);
  const id = await ask(users.ana.c, s.id);
  assert.deepEqual(await runsOf(v, s.id), [], 'the deploy ran without approval');
  const mine = await detail(users.ana.c, id);
  assert.deepEqual(
    [mine.status, mine.kind, mine.origin, mine.operation, mine.may_decide, mine.why_not, mine.may_withdraw],
    ['pending', 'deploy', 'manual', 'DeployApp', false, 'own', true],
  );
  assert.deepEqual(mine.params, { app: s.id });
  // the same thing asked again while it waits is the same request
  assert.equal(await ask(users.ana.c, s.id), id);

  // herself: refused, though she is in the group and has Operate
  assert.equal(await refusal(users.ana.c.write('ApproveRequest', { id })), 403);
  // herself in a second session
  const again = await v.as(users.ana.username, users.ana.password);
  assert.notEqual(again.cookie, users.ana.c.cookie);
  assert.equal(await refusal(again.write('ApproveRequest', { id })), 403, 'a second session of whoever asked approved');
  // herself through an API key of her own, whole as she is
  const own = await users.ana.c.write<Key>('CreateApiKey', { name: `${P}ana-whole` });
  assert.equal((await withKey(v, own, 'ApproveRequest', { id })).status, 403, 'an API key of whoever asked approved');
  // an admin who is not in the group; a member without Operate; Operate without the group
  assert.equal(await refusal(v.write('ApproveRequest', { id })), 403);
  assert.equal(await refusal(users.cy.c.write('ApproveRequest', { id })), 404, 'someone who may not see the app does not see its request');
  await give(v, users.cy.id, s.id, 'View');
  assert.equal(await refusal(users.cy.c.write('ApproveRequest', { id })), 403);
  assert.equal((await detail(users.cy.c, id)).why_not, 'no_permission');
  assert.equal(await refusal(users.dee.c.write('ApproveRequest', { id })), 403);
  assert.equal((await detail(users.dee.c, id)).why_not, 'not_approver');
  assert.deepEqual(await runsOf(v, s.id), []);

  // ben: in the group, Operate, not whoever asked. The run starts as ana, and says who approved it.
  assert.equal(
    (await users.ben.c.read<ApprovalRequest[]>('ListApprovalRequests', { decidable: true })).some((r) => r.id === id),
    true,
  );
  const done = await users.ben.c.write<{ request: ApprovalRequest; run_id: string }>('ApproveRequest', { id, comment: 'looks right' });
  assert.equal(done.request.status, 'approved');
  const u = await v.waitUpdate(done.run_id);
  assert.equal(u.operator, users.ana.id, 'the run is whoever asked, not whoever approved');
  assert.equal(u.approval_request, id);
  assert.deepEqual(u.approved_by, [{ id: users.ben.id, username: users.ben.username }]);
  assert.equal((await detail(v, id)).run_id, done.run_id);
  // replay: decided once, not again, by anyone; and no second run comes of it
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id })), 409);
  assert.equal(await refusal(users.eve.c.write('ApproveRequest', { id })), 409);
  assert.equal(await refusal(users.eve.c.write('RejectRequest', { id })), 409);
  assert.equal((await runsOf(v, s.id)).length, 1);
  // the approval is of that one run: the next deploy asks again
  assert.notEqual(await ask(users.ana.c, s.id), id);
  assert.equal((await runsOf(v, s.id)).length, 1);

  const asked = (await audits(v, 'approval.requested')).find((e) => e.details.request_id === id)!;
  assert.deepEqual(
    [asked.actor_id, asked.target_id, asked.details.trigger, asked.details.operation],
    [users.ana.id, s.id, 'manual', 'DeployApp'],
  );
  const ok = (await audits(v, 'approval.approved')).find((e) => e.details.request_id === id)!;
  assert.deepEqual([ok.actor_id, ok.details.status, ok.run_id], [users.ben.id, 'approved', done.run_id]);
});

test('with two approvals needed, an approver counts once, and a role change between request and decision buys nothing', async () => {
  const s = await app(v, 'two', { group, required: 2 });
  for (const n of ['ana', 'ben', 'eve', 'dee']) await give(v, users[n].id, s.id);
  // dee asks while she is no approver, and is made one afterwards: it is still her own request
  const hers = await ask(users.dee.c, s.id, { services: ['app'] });
  await v.write('AddUserToUserGroup', { user_group: group, user: users.dee.id });
  assert.equal(
    await refusal(users.dee.c.write('ApproveRequest', { id: hers })),
    403,
    'whoever asked approved after being made an approver',
  );
  assert.equal((await detail(users.dee.c, hers)).why_not, 'own');
  await v.write('RemoveUserFromUserGroup', { user_group: group, user: users.dee.id });

  const id = await ask(users.ana.c, s.id);
  const first = await users.ben.c.write<{ request: ApprovalRequest; run_id?: string }>('ApproveRequest', { id });
  assert.deepEqual([first.request.status, first.request.approvals, first.request.required, first.run_id], ['pending', 1, 2, undefined]);
  // one approval and the requester's own would be two
  assert.equal(await refusal(users.ana.c.write('ApproveRequest', { id })), 403);
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id })), 409, 'the same approver counted twice');
  assert.deepEqual(await runsOf(v, s.id), []);
  // an approver who leaves the group no longer counts: eve's approval alone is one, not two
  await v.write('RemoveUserFromUserGroup', { user_group: group, user: users.ben.id });
  const second = await users.eve.c.write<{ request: ApprovalRequest; run_id?: string }>('ApproveRequest', { id });
  assert.deepEqual([second.request.status, second.request.approvals, second.run_id], ['pending', 1, undefined]);
  assert.deepEqual(await runsOf(v, s.id), [], 'an approval of someone who is no approver any more was counted');
  // back in the group, it counts again
  await v.write('AddUserToUserGroup', { user_group: group, user: users.ben.id });
  assert.equal((await detail(v, id)).approvals, 2);
  // a rejection closes it for good
  await users.ben.c.write('RejectRequest', { id: hers, comment: 'not on a Friday' });
  assert.equal(await refusal(users.eve.c.write('ApproveRequest', { id: hers })), 409);
  assert.equal(
    (await audits(v, 'approval.rejected')).some((e) => e.details.request_id === hers && e.actor_id === users.ben.id),
    true,
  );
  assert.deepEqual(await runsOf(v, s.id), []);
});

test("a service user decides nothing, and what it asks for is its maker's: they do not approve it", async () => {
  const s = await app(v, 'svc', { group });
  await give(v, users.ben.id, s.id);
  const su = await v.write('CreateServiceUser', { username: `${P}robot`, description: 'asks for deploys' });
  await give(v, su.id, s.id);
  const key = await v.write<Key>('CreateApiKeyForServiceUser', { user: su.id, name: `${P}robot-key` });
  // the admin made the service user, and is an approver here
  const me = (await v.read<any>('GetUser')).id;
  await v.write('AddUserToUserGroup', { user_group: group, user: me });
  await v.write('AddUserToUserGroup', { user_group: group, user: su.id });
  const r = await withKey(v, key, 'DeployApp', { app: s.id });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  const id = r.body.approval_request.id as string;
  assert.equal(await refusal(v.write('ApproveRequest', { id })), 403, 'the maker of a service user approved what it asked for');
  assert.equal((await detail(v, id)).why_not, 'own');
  // a request of a person: the service user in the group is no approver, key or not
  const other = await ask(users.ana.c, s.id, { services: ['app'] }).catch(async () => {
    await give(v, users.ana.id, s.id);
    return ask(users.ana.c, s.id, { services: ['app'] });
  });
  const viaSu = await withKey(v, key, 'ApproveRequest', { id: other });
  assert.equal(viaSu.status, 403, JSON.stringify(viaSu.body));
  assert.deepEqual(await runsOf(v, s.id), []);
  // someone else approves the service user's request: it runs as the service user
  const done = await users.ben.c.write<{ run_id: string }>('ApproveRequest', { id });
  assert.equal((await v.waitUpdate(done.run_id)).operator, su.id);
  await v.write('RemoveUserFromUserGroup', { user_group: group, user: me });
  await v.write('RemoveUserFromUserGroup', { user_group: group, user: su.id });
});

test('a config changed after the request is not what was approved: the approval is refused and the request closes as stale', async () => {
  const s = await app(v, 'moved', { group, config: { webhook_secret: WEBHOOK_SECRET } });
  for (const n of ['ana', 'ben']) await give(v, users[n].id, s.id);
  await give(v, users.ana.id, s.id, 'Manage');
  const id = await ask(users.ana.c, s.id);
  const seen = await detail(users.ben.c, id);
  assert.equal(seen.changed, false);
  assert.match(seen.after ?? '', /sleep 1d/);
  // the preview never carries the app's webhook secret, and the digest is no plain hash of the config
  assert.ok(!JSON.stringify(seen).includes(WEBHOOK_SECRET), 'the preview carries the webhook secret');
  assert.match(seen.digest, /^[0-9a-f]{64}$/);
  // ana swaps the command once ben has looked
  await users.ana.c.write('UpdateApp', { app: s.id, config: { compose: COMPOSE('sleep 2d') } });
  const now = await detail(users.ben.c, id);
  assert.deepEqual([now.changed, now.may_decide, now.why_not], [true, false, 'changed']);
  assert.match(now.current ?? '', /sleep 2d/);
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id })), 409);
  assert.deepEqual(await runsOf(v, s.id), [], 'the changed config was deployed on an approval of the old one');
  const closed = await detail(v, id);
  assert.deepEqual([closed.status, closed.closed_reason], ['stale', 'config_changed']);
  assert.equal(
    (await audits(v, 'approval.stale')).some((e) => e.details.request_id === id && e.details.reason === 'config_changed'),
    true,
  );
  // changed back: still closed. It is asked for again.
  await users.ana.c.write('UpdateApp', { app: s.id, config: { compose: COMPOSE() } });
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id })), 409);
  const again = await ask(users.ana.c, s.id);
  assert.notEqual(again, id);
  assert.equal((await users.ben.c.write<{ request: ApprovalRequest }>('ApproveRequest', { id: again })).request.status, 'approved');
});

test('an approval racing a config save: the run is of the approved config, or there is no run', async () => {
  const s = await app(v, 'race', { group });
  for (const n of ['ana', 'ben']) await give(v, users[n].id, s.id);
  await give(v, users.dee.id, s.id, 'Manage');
  let approved = 0;
  let refused = 0;
  for (let i = 0; i < 12; i++) {
    const id = await ask(users.ana.c, s.id);
    const save = () =>
      users.dee.c.write<any>('UpdateApp', { app: s.id, config: { compose: COMPOSE(`sleep ${i + 2}d`) } }).then(
        (x) => ({ ok: true, x }),
        (e: { status: number }) => ({ ok: false, x: e.status }),
      );
    const approve = () =>
      users.ben.c.write<any>('ApproveRequest', { id }).then(
        (x) => ({ ok: true, x }),
        (e: { status: number }) => ({ ok: false, x: e.status }),
      );
    const [a, w] = i % 2 ? await Promise.all([approve(), save()]) : (await Promise.all([save(), approve()])).reverse();
    const req = await detail(v, id);
    if (a.ok) {
      approved++;
      const u = await v.waitUpdate(a.x.run_id);
      // approved, so the save came after the run had started (or was refused while the run held the config)
      if (w.ok) {
        const saved = (await runsOf(v, s.id, 'UpdateApp'))[0];
        assert.ok(
          saved.start_ts >= u.start_ts,
          `round ${i}: the config was saved (${saved.start_ts}) before the approved run started (${u.start_ts})`,
        );
      } else assert.equal(w.x, 409, `round ${i}: the save was refused with ${w.x}`);
      assert.equal(req.status, 'approved');
    } else {
      refused++;
      assert.equal(a.x, 409, `round ${i}: the approval was refused with ${a.x}`);
      assert.equal(w.ok, true, `round ${i}: neither the save nor the approval went through`);
      assert.equal(req.status, 'stale');
      assert.equal(req.run_id, null);
    }
    // settle: no run is going when the next round asks
    for (let k = 0; k < 40 && (await runsOf(v, s.id)).some((x) => x.status !== 'Complete'); k++) await sleep(100);
  }
  assert.equal((await runsOf(v, s.id)).length, approved, 'a run started without its approval');
  assert.equal(approved + refused, 12);
});

test('a request made with an API key runs as that key: revoked since, nothing runs and the approval is not kept', async () => {
  const s = await app(v, 'held', { group });
  for (const n of ['ana', 'ben']) await give(v, users[n].id, s.id);
  const key = await users.ana.c.write<Key>('CreateApiKey', { name: `${P}ana-run`, access: 'Operate' });
  const r = await withKey(v, key, 'DeployApp', { app: s.id });
  assert.equal(r.status, 202);
  assert.ok(r.body.approval_request?.id, JSON.stringify(r.body));
  await users.ana.c.write('DeleteApiKey', { key: key.key });
  assert.equal(
    await refusal(users.ben.c.write('ApproveRequest', { id: r.body.approval_request.id })),
    409,
    'a request ran as a key that was revoked since',
  );
  const still = await detail(v, r.body.approval_request.id);
  assert.deepEqual([still.status, still.approvals], ['pending', 0], 'an approval that started nothing was kept');
  assert.deepEqual(await runsOf(v, s.id), []);
});

test('a CI webhook cannot skip: it makes a request in the name of whoever last saved the app, and nothing is queued to run by itself', async () => {
  const s = await app(v, 'hook', { group, config: { webhook_secret: WEBHOOK_SECRET, webhook_enabled: true, deploy_on: { ci: true } } });
  await give(v, users.ben.id, s.id);
  const me = (await v.read<any>('GetUser')).id;
  await v.write('AddUserToUserGroup', { user_group: group, user: me });
  const push = async (body = '{}') => {
    const t = Math.floor(Date.now() / 1000);
    const res = await fetch(`${v.url}/listener/custom/app/${s.id}/deploy`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-vigil-signature': `t=${t},v1=${createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex')}`,
      },
      body,
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const first = await push();
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.ok(first.body.approval_request, JSON.stringify(first.body));
  assert.equal(first.body.run_id, undefined);
  assert.equal(first.body.queued, undefined, 'a request that waits for approval was queued to run by itself');
  assert.deepEqual(await runsOf(v, s.id), []);
  const req = await detail(v, first.body.approval_request);
  // traced to whoever last saved it (the admin): they do not approve their own webhook's deploy
  assert.deepEqual([req.origin, req.why_not], ['ci', 'own']);
  assert.equal(await refusal(v.write('ApproveRequest', { id: req.id })), 403);
  await sleep(1200);
  assert.deepEqual(await runsOf(v, s.id), [], "the webhook's deploy ran once the app was free");
  // ben approves: it runs as the webhook would have, marked as approved
  const done = await users.ben.c.write<{ run_id: string }>('ApproveRequest', { id: req.id });
  const u = await v.waitUpdate(done.run_id);
  assert.deepEqual([u.approval_request, u.approved_by.map((a: any) => a.id)], [req.id, [users.ben.id]]);
  assert.match(String(u.other_data), /webhook:custom/);
  // there is no exemption to set
  assert.equal(await refusal(v.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, covers: [] })), 400);
  await v.write('RemoveUserFromUserGroup', { user_group: group, user: me });
});

test('a workflow, a call for several apps and a blueprint do not carry a deploy or a change past its approval', async () => {
  const s = await app(v, 'nested', { group, covers: ['deploy', 'destroy', 'config'] });
  await give(v, users.ana.id, s.id);
  const wf = await v.write('CreateWorkflow', {
    name: `${P}wf`,
    config: { steps: [{ kind: 'call', call: 'DeployApp', params: { app: s.id } }] },
  });
  const u = await v.run('RunWorkflow', { workflow: wf.id });
  assert.equal(u.success, false, 'a workflow deployed a protected app');
  assert.match(JSON.stringify(u), /waits for approval/);
  const b = await v.run('DeployApp', { pattern: s.name });
  assert.match(v.logsOf(b), /waits for approval/);
  assert.deepEqual(await runsOf(v, s.id), []);
  const waiting = await v.read<ApprovalRequest[]>('ListApprovalRequests', { target: { type: 'App', id: s.id }, status: 'pending' });
  assert.deepEqual(waiting.map((r) => r.origin).sort(), ['manual', 'workflow']);
  // the workflow's request is traced to whoever started the workflow: the admin does not approve it
  const viaWf = waiting.find((r) => r.origin === 'workflow')!;
  const me = (await v.read<any>('GetUser')).id;
  await v.write('AddUserToUserGroup', { user_group: group, user: me });
  assert.equal(await refusal(v.write('ApproveRequest', { id: viaWf.id })), 403, 'whoever started the workflow approved its deploy');
  await v.write('RemoveUserFromUserGroup', { user_group: group, user: me });

  // a blueprint that changes the protected app's config: the change is not made, a request waits
  const yaml = `kind: App\nname: ${s.name}\nconfig:\n  server: ${P}nowhere\n  compose: |\n    services:\n      app:\n        image: busybox:1.37\n        command: sleep 9d\n`;
  const bp = await v.write('CreateBlueprint', { name: `${P}bp`, config: { file_contents: yaml } });
  const applied = await v.run('ApplyBlueprint', { blueprint: bp.id });
  assert.match(v.logsOf(applied) + JSON.stringify(applied), /waits for approval/);
  assert.match(
    (await v.read<any>('GetApp', { app: s.id })).config.compose,
    /sleep 1d/,
    'a blueprint changed a protected app without approval',
  );
  assert.equal(
    (await v.read<ApprovalRequest[]>('ListApprovalRequests', { target: { type: 'App', id: s.id }, status: 'pending' })).some(
      (r) => r.operation === 'UpdateApp' && r.origin === 'blueprint',
    ),
    true,
  );
  assert.deepEqual(await runsOf(v, s.id), []);
});

test("another app cannot take a protected app's compose project on its server: the save is refused, so nothing deploys over it", async () => {
  await app(v, 'project', { group, covers: ['deploy', 'destroy'], config: { project_name: `${P}shared-project` } });
  // an app of one's own with the same project would replace the protected app's containers under another name
  assert.equal(
    await refusal(
      v.write('CreateApp', {
        name: `${P}project-twin`,
        config: { server_id: nowhere, compose: COMPOSE(), project_name: `${P}shared-project` },
      }),
    ),
    409,
  );
  const twin = await app(v, 'project-twin');
  await give(v, users.dee.id, twin.id, 'Manage');
  assert.equal(
    await refusal(users.dee.c.write('UpdateApp', { app: twin.id, config: { project_name: `${P}shared-project` } })),
    409,
    "an app was moved onto a protected app's project",
  );
});

test('an API key below Manage approves nothing; a whole key approves as its person, and only where it reaches', async () => {
  const s = await app(v, 'keys', { group });
  for (const n of ['ana', 'ben']) await give(v, users[n].id, s.id);
  const other = await app(v, 'keys-other');
  await give(v, users.ben.id, other.id);
  const id = await ask(users.ana.c, s.id);
  for (const access of ['View', 'Operate']) {
    const k = await users.ben.c.write<Key>('CreateApiKey', { name: `${P}ben-${access}`, access });
    assert.equal((await withKey(v, k, 'ApproveRequest', { id })).status, 403, `a ${access} key approved`);
    assert.equal((await withKey(v, k, 'RejectRequest', { id })).status, 403, `a ${access} key rejected`);
  }
  // Manage, but reaching another app only: this one is not its to decide
  const narrow = await users.ben.c.write<Key>('CreateApiKey', { name: `${P}ben-narrow`, resources: [{ type: 'App', id: other.id }] });
  assert.ok([403, 404].includes((await withKey(v, narrow, 'ApproveRequest', { id })).status), 'a key approved beyond its reach');
  assert.ok([403, 404].includes((await withKey(v, narrow, 'RejectRequest', { id })).status), 'a key rejected beyond its reach');
  assert.equal((await detail(v, id)).status, 'pending');
  assert.deepEqual(await runsOf(v, s.id), []);
  const whole = await users.ben.c.write<Key>('CreateApiKey', { name: `${P}ben-whole` });
  assert.equal((await withKey(v, whole, 'ApproveRequest', { id })).status, 200);
  assert.equal((await runsOf(v, s.id)).length, 1);
});

/** What weakens a protection is made by the admin inside a break-glass window: for the tests that need the weaker policy, not the way to it. */
async function inGlass<T>(f: () => Promise<T>): Promise<T> {
  await v.write('StartBreakGlass', { reason: 'a test needs the weaker policy', minutes: 2, password: 'test-admin-pw' });
  try {
    return await f();
  } finally {
    await v.write('EndBreakGlass', {});
  }
}

test('only an admin sets or removes a policy; removing it withdraws what waited', async () => {
  const s = await app(v, 'policy', { group });
  await give(v, users.ana.id, s.id, 'Manage');
  const t = { type: 'App', id: s.id };
  // Manage on the app is not enough to unprotect it, to narrow what is covered, or to make yourself its approver
  assert.equal(await refusal(users.ana.c.write('DeleteApprovalPolicy', { target: t })), 403);
  assert.equal(await refusal(users.ana.c.write('SetApprovalPolicy', { target: t, approver_groups: [], covers: ['config'] })), 403);
  assert.equal(await refusal(v.write('SetApprovalPolicy', { target: t, approver_groups: ['no-such-group'] })), 400);
  assert.equal(await refusal(v.write('SetApprovalPolicy', { target: t, required: 0 })), 400);
  assert.equal(await refusal(v.write('SetApprovalPolicy', { target: t, covers: ['everything'] })), 400);
  const id = await ask(users.ana.c, s.id);
  // an admin does not remove it alone either: the removal is a request an approver decides
  await give(v, users.ben.id, s.id);
  const removal = await v.write<any>('DeleteApprovalPolicy', { target: t });
  assert.ok(removal.approval_request?.id, 'the admin removed the policy alone');
  assert.equal((await v.read('GetApprovalPolicy', { target: t })).protected, true);
  await users.ben.c.write('ApproveRequest', { id: removal.approval_request.id });
  assert.deepEqual([(await detail(v, id)).status, (await v.read('GetApprovalPolicy', { target: t })).protected], ['withdrawn', false]);
  assert.equal((await audits(v, 'policy.changed')).filter((e) => e.target_id === s.id).length, 2);
  // unprotected, it deploys as before
  const u = await users.ana.c.execute<any>('DeployApp', { app: s.id });
  assert.ok(u.id && !u.approval_request);
});

test('destroy and config changes wait where the policy covers them; an approved change is made as it was asked, by whoever asked', async () => {
  // no group: whoever holds Manage on the app approves
  const s = await app(v, 'cover', { group: null, covers: ['destroy', 'config'], config: { webhook_secret: WEBHOOK_SECRET } });
  for (const n of ['ana', 'ben']) await give(v, users[n].id, s.id, 'Manage');
  await give(v, users.dee.id, s.id, 'Operate');
  const cfg = async () => (await v.read<any>('GetApp', { app: s.id })).config;
  // deploy is not covered here: it runs
  const free = await users.ana.c.execute<any>('DeployApp', { app: s.id });
  assert.ok(free.id, JSON.stringify(free));
  await v.waitUpdate(free.id);

  // a config change: 202, nothing stored
  const held = await users.ana.c.write<any>('UpdateApp', { app: s.id, config: { compose: COMPOSE('sleep 5d') } });
  assert.ok(held.approval_request?.id, JSON.stringify(held));
  assert.match((await cfg()).compose, /sleep 1d/, 'the config changed without approval');
  const req = await detail(users.ben.c, held.approval_request.id);
  assert.deepEqual([req.kind, req.operation, req.params], ['config', 'UpdateApp', undefined]);
  assert.match(req.before ?? '', /sleep 1d/);
  assert.match(req.after ?? '', /sleep 5d/);
  assert.ok(!JSON.stringify(req).includes(WEBHOOK_SECRET), 'the preview carries the webhook secret');
  // links and alert settings decide nothing about what runs: saved at once
  const quiet = await users.ana.c.write<any>('UpdateApp', { app: s.id, config: { links: ['https://cover.example.com'] } });
  assert.equal(quiet.approval_request, undefined);
  // …and that save moved the config under the waiting request: stale, asked again
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id: req.id })), 409);
  const again = await users.ana.c.write<any>('UpdateApp', { app: s.id, config: { compose: COMPOSE('sleep 5d') } });
  // Operate is no approver where there is no group; whoever asked is not either
  assert.equal(await refusal(users.dee.c.write('ApproveRequest', { id: again.approval_request.id })), 403);
  assert.equal(await refusal(users.ana.c.write('ApproveRequest', { id: again.approval_request.id })), 403);
  const done = await users.ben.c.write<{ request: ApprovalRequest; run_id?: string }>('ApproveRequest', { id: again.approval_request.id });
  assert.equal(done.request.status, 'approved');
  assert.match((await cfg()).compose, /sleep 5d/);
  const saved = (await runsOf(v, s.id, 'UpdateApp'))[0];
  assert.equal(saved.operator, users.ana.id, 'the change is whoever asked, not whoever approved');
  // replay: the approved change is not made a second time
  // (covering less is itself a change that waits: the admin makes it inside a break-glass window)
  await inGlass(() => v.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, covers: ['destroy'] }));
  await users.ana.c.write('UpdateApp', { app: s.id, config: { compose: COMPOSE('sleep 6d') } });
  await v.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, covers: ['destroy', 'config'] });
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id: again.approval_request.id })), 409);
  assert.match((await cfg()).compose, /sleep 6d/);

  // a rename, a destroy and a delete wait too
  const rn = await users.ana.c.write<any>('RenameApp', { app: s.id, name: `${P}cover-2` });
  assert.ok(rn.approval_request?.id);
  assert.equal((await v.read<any>('GetApp', { app: s.id })).name, s.name);
  await users.ana.c.write('WithdrawApprovalRequest', { id: rn.approval_request.id });
  await ask(users.ana.c, s.id, {}, 'DestroyApp');
  assert.deepEqual(await runsOf(v, s.id, 'DestroyApp'), []);
  const del = await users.ana.c.write<any>('DeleteApp', { app: s.id });
  assert.ok(del.approval_request?.id, JSON.stringify(del));
  assert.ok(await v.read<any>('GetApp', { app: s.id }), 'the app was deleted without approval');
  await users.ben.c.write('ApproveRequest', { id: del.approval_request.id });
  assert.equal(await refusal(v.read('GetApp', { app: s.id })), 404);
  // its policy and what waited on it went with it
  assert.deepEqual(
    (await v.read<any[]>('ListApprovalPolicies')).filter((p) => p.target.id === s.id),
    [],
  );
  assert.deepEqual(
    (await v.read<ApprovalRequest[]>('ListApprovalRequests', { status: 'pending' })).filter((r) => r.target.id === s.id),
    [],
  );
});

test("a deactivated requester's requests are withdrawn, and nothing of theirs runs later", async () => {
  const gone = await person(v, 'gone');
  await v.write('AddUserToUserGroup', { user_group: group, user: gone.id });
  const s = await app(v, 'gone', { group });
  for (const u of [gone, users.ben]) await give(v, u.id, s.id);
  const id = await ask(gone.c, s.id);
  await v.write('DeactivateUser', { user: gone.id, reason: 'left' });
  const r = await detail(v, id);
  assert.deepEqual([r.status, r.closed_reason], ['withdrawn', 'requester_deactivated']);
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id })), 409);
  assert.deepEqual(await runsOf(v, s.id), []);
  assert.equal(
    (await audits(v, 'approval.withdrawn')).some((e) => e.details.request_id === id && e.details.reason === 'requester_deactivated'),
    true,
  );
  await v.write('ReactivateUser', { user: gone.id });
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id })), 409);
});

test('a waiting secret change never blocks a deactivation: someone else is deactivated, then its own requester', async () => {
  const env = `${P}deact`;
  const asker = await person(v, 'asker-secret');
  const other = await person(v, 'other-secret');
  await v.write('CreateSecretEnvironment', { name: env, slug: env, protected: true });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: asker.id }, pattern: `${env}:/deact/**`, level: 'Manage' });
  const r = await asker.c.write<any>('SetSecrets', { env, changes: [{ path: '/deact', name: 'TOKEN', value: `apr-deact-${RUN}` }] });
  assert.equal(r.status, 'pending');
  // a secret change's request carries no run_as: deactivating anyone else read it and failed
  await v.write('DeactivateUser', { user: other.id, reason: 'left' });
  assert.equal((await detail(v, r.change.approval_id)).status, 'pending');
  await v.write('DeactivateUser', { user: asker.id, reason: 'left' });
  const req = await detail(v, r.change.approval_id);
  assert.deepEqual([req.status, req.closed_reason], ['withdrawn', 'requester_deactivated']);
});

test('a request nobody decided expires: it cannot be approved after its time', async () => {
  const srv = (await fast.write('CreateServer', { name: `${P}f-nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id;
  const ana = await person(fast, 'f-ana');
  const ben = await person(fast, 'f-ben');
  const g = (await fast.write('CreateUserGroup', { name: `${P}f-approvers` })).id;
  await fast.write('AddUserToUserGroup', { user_group: g, user: ben.id });
  const s = await app(fast, 'f-exp', { server: srv });
  // a policy's hour is 1.5 s here
  await fast.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, approver_groups: [g], expires_hours: 1 });
  for (const u of [ana, ben]) await give(fast, u.id, s.id);
  const quick = await ask(ana.c, s.id);
  assert.equal(
    (await ben.c.write<{ request: ApprovalRequest }>('ApproveRequest', { id: quick })).request.status,
    'approved',
    'in time, it is approved',
  );
  const id = await ask(ana.c, s.id, { services: ['app'] });
  const r = await detail(fast, id);
  assert.ok(r.expires_at - r.requested_at <= TICK);
  await sleep(TICK + 200);
  assert.equal(await refusal(ben.c.write('ApproveRequest', { id })), 409, 'an expired request was approved');
  assert.equal((await detail(fast, id)).status, 'expired');
  assert.equal((await runsOf(fast, s.id)).length, 1);
  assert.equal(
    (await audits(fast, 'approval.expired')).some((e) => e.details.request_id === id && e.details.reason === 'timeout'),
    true,
  );
  // the sweep closes one nobody touches
  for (let k = 0; k < 40 && (await runsOf(fast, s.id)).some((x) => x.status !== 'Complete'); k++) await sleep(100);
  const left = await ask(ana.c, s.id, { services: ['app'] });
  await sleep(TICK + 1200);
  assert.equal((await detail(fast, left)).status, 'expired');
});

test('break-glass: admins only, with a reason, proven again; it alerts every channel, each action is audited with its id, and End ends it', async () => {
  const s = await app(v, 'glass', { group, covers: ['deploy', 'destroy', 'config'] });
  await give(v, users.ana.id, s.id);
  // a channel that filters this type and level out still gets it
  const ch = await v.write('CreateNotificationChannel', {
    name: `${P}filtered`,
    config: {
      enabled: true,
      endpoint: { type: 'Custom', params: { url: `${SINK}/filtered` } },
      alert_types: ['ServerCpu'],
      alert_levels: ['Warning'],
    },
  });
  const start = (c: C, p: object) =>
    c.write<BreakGlass>('StartBreakGlass', { reason: 'production is down, the approvers are asleep', minutes: 5, ...p });

  // not an admin; an admin with no proof, a wrong password, too long; an admin's whole API key
  assert.equal(await refusal(start(users.ana.c, { password: users.ana.password })), 403);
  assert.equal(await refusal(start(v, {})), 403);
  assert.equal(await refusal(start(v, { password: 'not-the-password' })), 403);
  assert.equal(await refusal(start(v, { password: 'test-admin-pw', minutes: 61 })), 400);
  // no reason, an empty one, one of spaces, one too short: refused, with the right password
  for (const reason of [undefined, '', '            ', 'because'])
    assert.equal(
      await refusal(v.write('StartBreakGlass', { minutes: 5, password: 'test-admin-pw', ...(reason === undefined ? {} : { reason }) })),
      400,
      `break-glass started with the reason ${JSON.stringify(reason)}`,
    );
  const key = await v.write<Key>('CreateApiKey', { name: `${P}admin-whole` });
  assert.equal(
    (await withKey(v, key, 'StartBreakGlass', { reason: 'production is down, nobody is here', minutes: 5, password: 'test-admin-pw' }))
      .status,
    403,
  );
  assert.equal((await v.read('GetBreakGlass')).mine, null);
  // none of that opened a window: the admin's deploy still waits
  const waits = await ask(v, s.id);

  const bg = await start(v, { password: 'test-admin-pw' });
  assert.ok(bg.expires_at - bg.started_at === 5 * 60_000);
  assert.equal(await refusal(start(v, { password: 'test-admin-pw' })), 409, 'a second window opened beside the first');
  const started = (await audits(v, 'break_glass.started')).find((e) => e.details.break_glass_id === bg.id)!;
  assert.deepEqual(
    [started.actor_name, started.details.minutes, started.details.reason],
    ['admin', 5, 'production is down, the approvers are asleep'],
  );
  // the alert: Critical, open, and at the channel that asked for other things only
  const listed = await v.read<any>('ListAlerts', { query: { type: 'BreakGlass' } });
  const alert = (listed.alerts ?? listed).find((x: any) => x.type === 'BreakGlass' && x.data.key === bg.id);
  assert.deepEqual([alert.level, alert.resolved, alert.data.user], ['Critical', false, 'admin']);
  for (let i = 0; i < 40 && !got.some((g) => g.path === '/filtered'); i++) await sleep(100);
  assert.ok(
    got.some((g) => g.path === '/filtered' && JSON.stringify(g.body).includes('break-glass')),
    `the channel got ${JSON.stringify(got)}`,
  );
  // an auditor sees the window; someone else does not
  const aud = await person(v, 'auditor');
  await v.write('BindRole', { role: 'Auditor', user_target: { type: 'User', id: aud.id } });
  assert.equal(
    (await aud.c.read<BreakGlass[]>('ListBreakGlass')).some((x) => x.id === bg.id && x.reason.includes('production is down')),
    true,
  );
  assert.equal((await aud.c.read<any>('GetBreakGlass')).active.length, 1);
  assert.equal(await refusal(users.ana.c.read('ListBreakGlass')), 403);
  assert.ok(
    (await aud.c.read<ApprovalRequest[]>('ListApprovalRequests')).some((r) => r.id === waits),
    'an auditor does not see the requests',
  );

  // the admin's deploy and config change go through, marked; someone else's still waits
  const u = await v.execute<any>('DeployApp', { app: s.id });
  assert.ok(u.id, JSON.stringify(u));
  assert.equal((await v.waitUpdate(u.id)).break_glass, bg.id);
  const saved = await v.write<any>('UpdateApp', { app: s.id, config: { compose: COMPOSE('sleep 3d') } });
  assert.equal(saved.approval_request, undefined);
  await ask(users.ana.c, s.id);
  const bypass = (await audits(v, 'approval.bypassed')).filter((e) => e.details.break_glass_id === bg.id);
  assert.deepEqual(bypass.map((e) => [e.actor_name, e.target_id, e.details.operation]).sort(), [
    ['admin', s.id, 'DeployApp'],
    ['admin', s.id, 'UpdateApp'],
  ]);
  assert.equal(bypass.find((e) => e.details.operation === 'DeployApp')!.run_id, u.id);
  // the admin's API keys bypass nothing, whole or not; nor does the workflow the admin starts
  for (const k of [key, await v.write<Key>('CreateApiKey', { name: `${P}admin-run`, access: 'Operate' })]) {
    const r = await withKey(v, k, 'DeployApp', { app: s.id, services: ['app'] });
    assert.ok(r.body?.approval_request, `a key of the admin went through the window: ${JSON.stringify(r.body)}`);
  }

  // ended by hand: the next deploy waits again; the alert closes; the window says how much went through
  const ended = await v.write<BreakGlass>('EndBreakGlass', {});
  assert.deepEqual([ended.id, ended.ended_reason, ended.bypassed], [bg.id, 'ended', 2]);
  assert.equal((await v.read('GetBreakGlass')).mine, null);
  const after = await v.execute<any>('DeployApp', { app: s.id });
  assert.ok(after.approval_request, 'a deploy went through after the window ended');
  assert.equal(
    (await audits(v, 'break_glass.ended')).some(
      (e) => e.details.break_glass_id === bg.id && e.details.reason === 'ended' && e.details.count === 2,
    ),
    true,
  );
  assert.equal((await v.read<any>('GetAlert', { id: alert.id })).resolved, true);
  await v.write('DeleteNotificationChannel', { channel: ch.id });
});

test('break-glass asks for the second factor too where the admin has one, and ends with the admin role', async () => {
  const username = `${P}root2`;
  const password = `root2-Pw-${RUN}-9!x`;
  const made = await v.write('CreateLocalUser', { username, password });
  await v.write('UpdateUserAdmin', { user: made.id, admin: true });
  const b = new Browser(v.url);
  assert.equal((await b.login(username, password)).status, 200);
  const en = await b.post('/auth/totp/enroll', { password });
  const secret = base32Decode(en.data.secret);
  assert.equal((await b.post('/auth/totp/confirm', { code: totp(secret, stepNow()) })).status, 200);
  const start = (p: object) => b.post('/api/v1/StartBreakGlass', { reason: 'the second factor is asked for too', minutes: 1, ...p });
  const refused = async (p: object) => {
    const r = await start(p);
    return [r.status, r.data.code];
  };
  // everything the account has, together: nothing is refused (and is no wrong try), the right password alone is
  // refused, a right code alone is refused, and each of the two is checked
  assert.deepEqual(await refused({}), [403, 'err.authExtra.confirmItIsYouFirst']);
  assert.deepEqual(await refused({ password }), [403, 'err.authExtra.strongNeedsACodeToo']);
  assert.deepEqual(await refused({ code: totp(secret, stepNow() + 1) }), [403, 'err.authExtra.strongNeedsYourPasswordToo']);
  assert.deepEqual(await refused({ password: 'not-the-password-9!x', code: totp(secret, stepNow() + 1) }), [
    403,
    'err.authExtra.thatPasswordIsNotRight',
  ]);
  assert.deepEqual(await refused({ password, code: '000000' }), [403, 'err.authExtra.thatCodeIsNotRight']);
  const asks = (await b.call('GetBreakGlass')).asks;
  assert.deepEqual(asks, { password: true, code: true, key: false, recent: false });
  const ok = await start({ password, code: totp(secret, stepNow() + 1) });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  // no longer an admin: the window is nothing, at once
  const s = await app(v, 'demoted', { group });
  await v.write('UpdateUserAdmin', { user: made.id, admin: false });
  await give(v, made.id, s.id);
  const r = await b.post('/api/v1/DeployApp', { app: s.id });
  assert.ok(r.data.approval_request, JSON.stringify(r.data));
  for (let i = 0; i < 80 && (await v.read<{ active: BreakGlass[] }>('GetBreakGlass')).active.some((x) => x.id === ok.data.id); i++)
    await sleep(250);
  assert.equal(
    (await audits(v, 'break_glass.ended')).some((e) => e.details.break_glass_id === ok.data.id && e.details.reason === 'demoted'),
    true,
  );
});

test("break-glass ends at its time, and a deactivated admin's window ends with the account", async () => {
  const srv = (await fast.write('CreateServer', { name: `${P}f-nowhere-2`, config: { address: 'wss://127.0.0.1:1' } })).id;
  const g = (await fast.write('CreateUserGroup', { name: `${P}f-glass` })).id;
  const s = await app(fast, 'f-glass', { server: srv });
  await fast.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, approver_groups: [g] });
  // a minute is 1.5 s here
  const bg = await fast.write<BreakGlass>('StartBreakGlass', {
    reason: 'it ends when its time is up',
    minutes: 1,
    password: 'test-admin-pw',
  });
  const u = await fast.execute<any>('DeployApp', { app: s.id });
  assert.ok(u.id);
  await fast.waitUpdate(u.id);
  await sleep(TICK + 300);
  const late = await fast.execute<any>('DeployApp', { app: s.id });
  assert.ok(late.approval_request, `after its time the window still let a deploy through: ${JSON.stringify(late)}`);
  assert.equal((await fast.read('GetBreakGlass')).mine, null);
  const ended = (await audits(fast, 'break_glass.ended')).find((e) => e.details.break_glass_id === bg.id)!;
  assert.deepEqual([ended.details.reason, ended.details.count, ended.actor_type], ['expired', 1, 'system']);
  assert.equal((await fast.read<BreakGlass[]>('ListBreakGlass')).find((x) => x.id === bg.id)!.ended_reason, 'expired');

  // a second admin opens one and is deactivated: it ends there
  const username = `${P}f-root`;
  const password = `f-root-Pw-${RUN}-9!x`;
  const made = await fast.write('CreateLocalUser', { username, password });
  await fast.write('UpdateUserAdmin', { user: made.id, admin: true });
  const root = await fast.as(username, password);
  const open = await root.write<BreakGlass>('StartBreakGlass', { reason: 'ends with the account, not later', minutes: 10, password });
  await fast.write('DeactivateUser', { user: made.id });
  assert.equal(
    (await audits(fast, 'break_glass.ended')).some((e) => e.details.break_glass_id === open.id && e.details.reason === 'deactivated'),
    true,
  );
});

test('a protected secret change waits for someone else, is applied with the digest it was approved on, and its request never carries a value', async () => {
  const value = `apr-secret-${RUN}-first`;
  const env = `${P}prod`;
  await v.write('CreateSecretEnvironment', { name: env, slug: env, protected: true });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: users.ana.id }, pattern: `${env}:/apr/**`, level: 'Manage' });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: users.ben.id }, pattern: `${env}:/apr/**`, level: 'View' });
  const set = (c: C, name: string, val: string) => c.write<any>('SetSecrets', { env, changes: [{ path: '/apr', name, value: val }] });
  const stored = async () => (await v.read<any>('ListStoredSecrets', { path: '/apr' })).secrets.map((s: any) => s.name);

  const r = await set(users.ana.c, 'TOKEN', value);
  assert.equal(r.status, 'pending');
  assert.ok(r.change.approval_id, 'the waiting change has no request');
  assert.deepEqual(await stored(), [], 'the value is live before its approval');
  const id = r.change.approval_id as string;
  const req = await detail(users.ana.c, id);
  assert.deepEqual([req.kind, req.status, req.why_not, req.change_id], ['secret_change', 'pending', 'own', r.change_id]);
  assert.deepEqual(req.lines, [{ key: '/apr/TOKEN', kind: 'set', change: 'new', prev_version: 0 }]);
  // no value anywhere a request is read: its detail, the list, the audit log
  for (const c of [users.ana.c, users.ben.c, v]) {
    assert.ok(!JSON.stringify(await detail(c, id)).includes(value), 'a request carries the value');
    assert.ok(!JSON.stringify(await c.read('ListApprovalRequests')).includes(value), 'the list carries the value');
  }
  assert.ok(!JSON.stringify(await audits(v, 'approval.requested')).includes(value));
  // the interim calls are gone
  for (const name of ['ApplySecretChange', 'RejectSecretChange', 'WithdrawSecretChange'])
    assert.equal(await refusal(v.write(name, { id: r.change_id })), 404, name);
  // herself; someone who may see the names but is no approver (no policy: the admins decide)
  assert.equal(await refusal(users.ana.c.write('ApproveRequest', { id })), 403);
  assert.equal(await refusal(users.ben.c.write('ApproveRequest', { id })), 403);
  // an admin's key that reaches only some resources decides no secret change
  const other = await app(v, 'sec-other');
  const narrow = await v.write<Key>('CreateApiKey', { name: `${P}admin-narrow`, resources: [{ type: 'App', id: other.id }] });
  assert.ok([403, 404].includes((await withKey(v, narrow, 'ApproveRequest', { id })).status));
  assert.deepEqual(await stored(), []);

  // the draft's digest changed under the request (the store written to from outside): not what was approved
  const second = await set(users.ana.c, 'OTHER', `apr-secret-${RUN}-other`);
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.prepare('UPDATE secret_changes SET draft_digest = ? WHERE id = ?').run('f'.repeat(64), second.change_id);
  db.close();
  assert.equal(
    await refusal(v.write('ApproveRequest', { id: second.change.approval_id })),
    409,
    'a draft other than the approved one was applied',
  );
  assert.deepEqual(await stored(), []);

  const done = await v.write<{ request: ApprovalRequest }>('ApproveRequest', { id });
  assert.equal(done.request.status, 'approved');
  assert.deepEqual(await stored(), ['TOKEN']);
  const change = (await v.read<any[]>('ListSecretChanges', { env })).find((c) => c.id === r.change_id);
  assert.deepEqual([change.status, change.by, change.applied_by], ['applied', users.ana.username, 'admin']);
  assert.ok(!JSON.stringify(await audits(v, 'approval.approved')).includes(value));
  // replay: applied once
  assert.equal(await refusal(v.write('ApproveRequest', { id })), 409);

  // two changes of one name wait; the first approved moves the ground under the second
  const a = await set(users.ana.c, 'TOKEN', `apr-secret-${RUN}-a`);
  const b = await set(users.ana.c, 'TOKEN', `apr-secret-${RUN}-b`);
  await v.write('ApproveRequest', { id: a.change.approval_id });
  assert.equal((await detail(v, b.change.approval_id)).changed, true);
  assert.equal(await refusal(v.write('ApproveRequest', { id: b.change.approval_id })), 409);
  assert.equal((await detail(v, b.change.approval_id)).status, 'stale');
  // rejected and withdrawn: the sealed draft goes with the request
  const c = await set(users.ana.c, 'THIRD', `apr-secret-${RUN}-c`);
  await v.write('RejectRequest', { id: c.change.approval_id });
  const d = await set(users.ana.c, 'FOURTH', `apr-secret-${RUN}-d`);
  await users.ana.c.write('WithdrawApprovalRequest', { id: d.change.approval_id });
  const changes = await v.read<any[]>('ListSecretChanges', { env });
  assert.deepEqual(
    [changes.find((x) => x.id === c.change_id).status, changes.find((x) => x.id === d.change_id).status],
    ['rejected', 'withdrawn'],
  );
  assert.deepEqual((await stored()).sort(), ['TOKEN']);

  // a policy names who approves instead of the admins: ben's group, and then the admin is no approver
  // (handing a protected environment's approvals to other people waits: made inside a break-glass window here)
  await inGlass(() => v.write('SetApprovalPolicy', { target: { type: 'SecretEnvironment', id: env }, approver_groups: [group] }));
  const e = await set(users.ana.c, 'FIFTH', `apr-secret-${RUN}-e`);
  assert.equal(await refusal(v.write('ApproveRequest', { id: e.change.approval_id })), 403);
  assert.equal(
    (await users.ben.c.write<{ request: ApprovalRequest }>('ApproveRequest', { id: e.change.approval_id })).request.status,
    'approved',
  );
  // break-glass: the admin's own change is applied at once, and audited with the window's id and the names
  const mineWaits = await set(v, 'SIXTH', `apr-secret-${RUN}-f`);
  assert.equal(mineWaits.status, 'pending');
  const bg = await v.write<BreakGlass>('StartBreakGlass', {
    reason: 'a credential leaked and must change now',
    minutes: 2,
    password: 'test-admin-pw',
  });
  const now = await set(v, 'SEVENTH', `apr-secret-${RUN}-g`);
  assert.equal(now.status, 'applied');
  const bypass = (await audits(v, 'approval.bypassed')).find((x) => x.details.break_glass_id === bg.id)!;
  assert.deepEqual([bypass.target_type, bypass.details.names], ['SecretEnvironment', ['/apr/SEVENTH']]);
  assert.ok(!JSON.stringify(bypass).includes(`apr-secret-${RUN}-g`));
  await v.write('EndBreakGlass', {});
});

test('MCP asks and reads, it never decides: a deploy through it makes a request, an approval through it is refused', async () => {
  const s = await app(v, 'mcp', { group });
  for (const n of ['ana', 'ben']) await give(v, users[n].id, s.id);
  const connect = async (k: Key) => {
    const t = new StreamableHTTPClientTransport(new URL(`${v.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${k.key}:${k.secret}` } },
    });
    const c = new McpClient({ name: 'vigil-approvals-test', version: '1.0.0' });
    await c.connect(t);
    return c;
  };
  const text = (r: any) => String(r.content?.[0]?.text ?? '');
  const ana = await connect(await users.ana.c.write<Key>('CreateApiKey', { name: `${P}ana-mcp` }));
  const asked = await ana.callTool({ name: 'vigil_deploy', arguments: { type: 'app', name: s.name, wait: false } });
  assert.match(text(asked), /waits for approval/, text(asked));
  assert.deepEqual(await runsOf(v, s.id), [], 'a deploy through MCP ran without approval');
  const waiting = await v.read<ApprovalRequest[]>('ListApprovalRequests', { target: { type: 'App', id: s.id }, status: 'pending' });
  assert.equal(waiting.length, 1);
  const id = waiting[0].id;
  // ben is an approver: through MCP he reads the request, and decides nothing
  const ben = await connect(await users.ben.c.write<Key>('CreateApiKey', { name: `${P}ben-mcp` }));
  const read = await ben.callTool({ name: 'vigil_read', arguments: { call: 'GetApprovalRequest', params: { id } } });
  assert.match(text(read), new RegExp(id));
  for (const name of ['ApproveRequest', 'RejectRequest']) {
    const r = await ben.callTool({ name: 'vigil_write', arguments: { call: name, params: { id }, confirm: true } });
    assert.match(text(r), /never through MCP|MCP/, `${name} through MCP answered ${text(r)}`);
  }
  assert.equal((await detail(v, id)).status, 'pending', 'a request was decided through MCP');
  assert.deepEqual(await runsOf(v, s.id), []);
  // the same key outside MCP decides it
  await ana.close();
  await ben.close();
  assert.equal((await users.ben.c.write<{ request: ApprovalRequest }>('ApproveRequest', { id })).request.status, 'approved');
});

test('on a real server: the approved run deploys, and the next request shows the config since that deploy', async () => {
  ensure('busybox:1.37');
  const s = await app(v, 'real', { group, server: 'local', config: { project_name: `${P}real`, verify_s: 0 } });
  for (const n of ['ana', 'ben']) await give(v, users[n].id, s.id);
  await give(v, users.ana.id, s.id, 'Manage');
  const done = await users.ben.c.write<{ run_id: string }>('ApproveRequest', { id: await ask(users.ana.c, s.id) });
  const u = await v.waitUpdate(done.run_id);
  assert.ok(u.success, v.logsOf(u));
  await users.ana.c.write('UpdateApp', { app: s.id, config: { compose: COMPOSE('sleep 2d') } });
  const next = await detail(users.ben.c, await ask(users.ana.c, s.id));
  assert.match(next.before ?? '', /sleep 1d/);
  assert.match(next.after ?? '', /sleep 2d/);
  assert.ok(next.last_deployed_at);
  await inGlass(() => v.write('DeleteApprovalPolicy', { target: { type: 'App', id: s.id } }));
  await v.run('DestroyApp', { app: s.id });
});
