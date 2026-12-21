/**
 * The notification of an approval request (an ApprovalRequested alert), against a running Core: a request that waits
 * tells its approvers through the notification channels and in Vigil's alerts, and nobody else; it respects a
 * channel's filters and maintenance window like any alert; it closes with the request; and it never carries a value.
 * Each test is one a naive implementation fails (an alert to everyone, one the requester sees, one with the params).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { VigilClient, type VigilEvent } from '../../client/src/index.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `apn-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const COMPOSE = 'services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n';
type C = Pick<Vigil, 'read' | 'write' | 'execute'>;

let v: Vigil;
let sink: Server;
let SINK = '';
const got: { path: string; body: any }[] = [];
let nowhere = '';
let group = '';
const people: Record<string, { c: C; id: string; username: string }> = {};

async function person(name: string) {
  const username = `${P}${name}`;
  const password = `${name}-Pw-${RUN}-9!x`;
  const u = await v.write('CreateLocalUser', { username, password });
  return { c: await v.as(username, password), id: u.id as string, username };
}
const refusal = async (p: Promise<unknown>): Promise<number> =>
  p.then(
    () => 200,
    (e: { status?: number }) => e.status ?? 0,
  );
/** a channel posting to its own path on the sink */
const channel = (name: string, config: object = {}) =>
  v.write<{ id: string }>('CreateNotificationChannel', {
    name: `${P}${name}`,
    config: { enabled: true, endpoint: { type: 'Custom', params: { url: `${SINK}/${name}` } }, ...config },
  });
const at = (path: string) => got.filter((g) => g.path === `/${path}`);
async function waitFor(f: () => boolean, what: string) {
  for (let i = 0; i < 60 && !f(); i++) await sleep(100);
  assert.ok(f(), `${what}: the sink got ${JSON.stringify(got.map((g) => [g.path, g.body?.type, g.body?.title]))}`);
}
const alertsOf = async (c: C, request_id: string, resolved?: boolean) =>
  (await c.read<any[]>('ListAlerts', { query: { type: 'ApprovalRequested', ...(resolved === undefined ? {} : { resolved }) } })).filter(
    (a) => a.data.request_id === request_id,
  );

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
  // Custom channels post to the sink on loopback: this Core may send to private addresses
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
  nowhere = (await v.write('CreateServer', { name: `${P}nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id;
  for (const n of ['ana', 'ben', 'dee']) people[n] = await person(n);
  group = (await v.write('CreateUserGroup', { name: `${P}approvers` })).id;
  // ana asks (and is in the group), ben approves, dee may read the app and approves nothing
  for (const n of ['ana', 'ben']) await v.write('AddUserToUserGroup', { user_group: group, user: people[n].id });
});
after(async () => {
  await v?.stop();
  sink?.close();
});

/** an app protected from the start (weakening a policy later waits for approval itself): by the group, or with none by whoever manages it */
async function protectedApp(name: string, o: { groups?: string[]; covers?: string[] } = {}) {
  const s = await v.write<{ id: string; name: string }>('CreateApp', {
    name: `${P}${name}`,
    config: { server_id: nowhere, compose: COMPOSE },
  });
  await v.write('SetApprovalPolicy', {
    target: { type: 'App', id: s.id },
    approver_groups: o.groups ?? [group],
    required: 1,
    covers: o.covers ?? ['deploy', 'destroy', 'config'],
  });
  for (const [n, level] of [
    ['ana', 'Operate'],
    ['ben', 'Operate'],
    ['dee', 'View'],
  ] as const)
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: people[n].id },
      resource_target: { type: 'App', id: s.id },
      permission: level,
    });
  return s;
}

test('a request tells its approvers: a channel gets it with its link and words, only an approver sees it in Vigil, never whoever asked', async (t) => {
  const s = await protectedApp('shop');
  const key = await people.ben.c.write('CreateApiKey', { name: 'live-alerts' });
  const client = new VigilClient({ url: v.url, key: key.key, secret: key.secret });
  const events: VigilEvent[] = [];
  const sub = client.subscribe((e) => {
    if (e.type === 'alert') events.push(e);
  });
  t.after(() => sub.close());
  await sub.ready;
  const all = await channel('all');
  const comment = `apn-comment-${RUN}-not-in-the-alert`;
  const r = await people.ana.c.execute<any>('DeployApp', { app: s.id, approval_comment: comment });
  const id = r.approval_request.id as string;

  // the channel: the request's link, who asked and what, at Warning
  await waitFor(() => at('all').some((g) => g.body?.type === 'ApprovalRequested' && !g.body.resolved), 'the channel was not told');
  const sent = at('all').find((g) => g.body?.type === 'ApprovalRequested')!.body;
  assert.equal(sent.level, 'Warning');
  assert.ok(String(sent.link).endsWith(`/approvals/${id}`), `the link is ${sent.link}`);
  assert.match(sent.title, new RegExp(`${people.ana.username} asks to deploy ${s.name}`));
  // a Custom channel's body: the title, then the words under it
  assert.match(sent.message, /needs 1 approval/);
  // the params and the comment stay with the request: not in what the channel got
  assert.ok(!JSON.stringify(sent).includes(comment), 'the alert carries the comment');
  assert.ok(!JSON.stringify(sent).includes('busybox'), 'the alert carries the config');

  // in Vigil: ben (an approver) sees it and counts it; ana (who asked) and dee (no approver) do not, even by its id
  const mine = await alertsOf(people.ben.c, id, false);
  assert.equal(mine.length, 1, 'the approver does not see it');
  const live = () => events.find((e) => e.type === 'alert' && e.alert.id === mine[0].id);
  await waitFor(() => !!live(), 'live alert for the approver');
  assert.deepEqual(live(), { type: 'alert', alert: mine[0] }, 'the live alert includes the same words as the list');
  assert.ok((await people.ben.c.read<any>('CountAlerts')).open >= 1);
  for (const n of ['ana', 'dee']) {
    assert.equal((await alertsOf(people[n].c, id)).length, 0, `${n} sees it`);
    assert.equal(await refusal(people[n].c.read('GetAlert', { id: mine[0].id })), 403, `${n} reads it by its id`);
  }
  // an admin who is no approver of this app (not in its group) is not asked either
  assert.equal((await alertsOf(v, id, false)).length, 0, 'an admin outside the group is asked');

  // decided: the alert closes, the channel that had it is told, and ben no longer has it open
  await people.ben.c.write('ApproveRequest', { id });
  await waitFor(() => at('all').some((g) => g.body?.type === 'ApprovalRequested' && g.body.resolved), 'the channel was not told it closed');
  assert.match(at('all').find((g) => g.body?.type === 'ApprovalRequested' && g.body.resolved)!.body.title, /^Approved: /);
  assert.equal((await alertsOf(people.ben.c, id, false)).length, 0, 'the alert stays open after the decision');
  // once closed, whoever may read the request reads it in the history (ana asked; dee reads the app)
  assert.equal((await alertsOf(people.ana.c, id, true)).length, 1);
  await v.write('DeleteNotificationChannel', { channel: all.id });
});

test("a channel's type filter and maintenance window hold a request's alert like any other; with no group, whoever manages the app is asked; weakening the protection tells them too", async () => {
  const s = await protectedApp('filters', { groups: [], covers: ['deploy'] });
  const other = await channel('other-types', { alert_types: ['ServerCpu'] });
  const wanted = await channel('wanted', { alert_types: ['ApprovalRequested'] });
  const start = new Date(Date.now() - 5 * 60_000);
  const held = await channel('held', {
    maintenance_windows: [
      {
        name: 'now',
        schedule_type: 'Daily',
        hour: start.getUTCHours(),
        minute: start.getUTCMinutes(),
        duration_minutes: 60,
        timezone: 'UTC',
        enabled: true,
      },
    ],
  });
  // with no group, whoever holds Manage approves: ben gets Manage, dee keeps View
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: people.ben.id },
    resource_target: { type: 'App', id: s.id },
    permission: 'Manage',
  });
  const r = await people.ana.c.execute<any>('DeployApp', { app: s.id });
  const id = r.approval_request.id as string;
  await waitFor(() => at('wanted').some((g) => g.body?.data?.request_id === id), 'the channel that asked for it was not told');
  await sleep(600);
  assert.equal(at('other-types').length, 0, 'a channel filtering other types got it');
  assert.equal(at('held').length, 0, 'a channel in its maintenance window got it');
  // the admin holds Manage: an approver here, and sees it
  const open = await alertsOf(v, id, false);
  assert.equal(open.length, 1);
  assert.equal((await alertsOf(people.ben.c, id, false)).length, 1);
  // nobody closes it by hand while the request waits, not even an admin: it closes with the request
  assert.equal(await refusal(v.write('CloseAlert', { id: open[0].id })), 409, "a waiting request's alert was closed by hand");
  assert.equal((await alertsOf(people.dee.c, id, false)).length, 0);
  await people.ana.c.write('WithdrawApprovalRequest', { id });
  await waitFor(() => at('wanted').some((g) => g.body?.data?.request_id === id && g.body.resolved), 'the withdrawal was not told');
  assert.match(at('wanted').find((g) => g.body?.data?.request_id === id && g.body.resolved)!.body.title, /^Withdrawn: /);
  // weakening the protection itself waits for approval: its request tells the approvers the same way
  const asked = await v.write<any>('DeleteApprovalPolicy', { target: { type: 'App', id: s.id } }).catch((e) => e.body ?? e);
  const pid = (asked?.approval_request?.id ??
    (await v.read<any[]>('ListApprovalRequests', { status: 'pending' })).find((x) => x.kind === 'protection' && x.target.id === s.id)
      ?.id) as string;
  assert.ok(pid, `removing the policy made no request: ${JSON.stringify(asked)}`);
  await waitFor(() => at('wanted').some((g) => g.body?.data?.request_id === pid), 'the protection request was not told');
  assert.match(
    at('wanted').find((g) => g.body?.data?.request_id === pid)!.body.title,
    new RegExp(`asks to remove the protection of ${s.name}`),
  );
  assert.equal((await alertsOf(people.ben.c, pid, false)).length, 1, 'the approver does not see the protection request');
  assert.equal((await alertsOf(v, pid, false)).length, 0, 'whoever asked sees their own protection request');
  await v.write('WithdrawApprovalRequest', { id: pid });
  for (const c of [other, wanted, held]) await v.write('DeleteNotificationChannel', { channel: c.id });
});

test("a protected secret change's alert names how many secrets and where, never a name or a value, and closes when it is rejected", async () => {
  const env = `${P}prod`;
  const value = `apn-value-${RUN}-never-sent`;
  const secretName = `APN_TOKEN_${RUN.replace(/\W/g, '_').toUpperCase()}`;
  await v.write('CreateSecretEnvironment', { name: `${P}Production`, slug: env, protected: true });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: people.ana.id }, pattern: `${env}:/apn/**`, level: 'Manage' });
  const ch = await channel('secrets', { alert_types: ['ApprovalRequested'] });
  const r = await people.ana.c.write<any>('SetSecrets', { env, changes: [{ path: '/apn', name: secretName, value }], comment: 'rotated' });
  const id = r.change.approval_id as string;
  await waitFor(() => at('secrets').some((g) => g.body?.data?.request_id === id), 'the channel was not told');
  const sent = at('secrets').find((g) => g.body?.data?.request_id === id)!.body;
  assert.match(sent.title, new RegExp(`${people.ana.username} asks to change 1 secret in ${P}Production`));
  const text = JSON.stringify(sent);
  assert.ok(!text.includes(value), 'the alert carries the value');
  assert.ok(!text.includes(secretName), 'the alert names the secret');
  // no policy: the admins decide, so the admin sees it; ana, who asked, does not
  assert.equal((await alertsOf(v, id, false)).length, 1);
  assert.equal((await alertsOf(people.ana.c, id, false)).length, 0);
  // nor does the list of alerts carry the value anywhere
  assert.ok(!JSON.stringify(await v.read('ListAlerts', {})).includes(value));
  await v.write('RejectRequest', { id });
  await waitFor(() => at('secrets').some((g) => g.body?.data?.request_id === id && g.body.resolved), 'the rejection was not told');
  assert.match(at('secrets').find((g) => g.body?.data?.request_id === id && g.body.resolved)!.body.title, /^Rejected: /);
  await v.write('DeleteNotificationChannel', { channel: ch.id });
});
