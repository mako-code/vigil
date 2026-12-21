// The Dashboard's words, worked out by pages/dashboard/model.ts, as a person reads them in English: the header's health
// line, what is open and in which order, and What changed (a workflow's run and what it started told as one change;
// alike changes folding as Etro's recent-activity folds them: the same kind, by the same person, to the same target).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AlertItem } from '../src/lib/alerts.ts';
import { formatMessage } from '@vigil/shared/i18n/message';
import { formatters } from '@vigil/shared/i18n/format';
import dashboard from '../src/i18n/en/dashboard.ts';
import parts from '../src/i18n/en/parts.ts';
import state from '../src/i18n/en/state.ts';
import op from '../src/i18n/en/op.ts';
import { appsFirst, attentionOf, changesOf, glance, lineWords, serverRank, type Change, type Words } from '../src/pages/dashboard/model.ts';

const EN: Record<string, string> = { ...dashboard, ...parts, ...state, ...op };
const f = formatters('en');
const w: Words = {
  t: (key, values) => formatMessage(EN[key] ?? key, values, 'en'),
  op: (o) => EN[`op.${o}`] ?? o,
  stage: (s) => s,
  duration: (ms) => f.duration(ms),
  list: (xs) => f.list(xs),
};

const item = (type: string, name: string, s: string, info: Record<string, unknown> = {}, tags: string[] = []) =>
  ({ id: `${type}-${name}`, type, name, description: '', template: false, tags, state: s, info, updated_at: 0 }) as any;
const run = (id: string, operation: string, target: string, start: number, o: Record<string, unknown> = {}) =>
  ({
    id,
    operation,
    start_ts: start,
    end_ts: start + 2000,
    success: true,
    status: 'Complete',
    operator: 'u1',
    operator_name: 'admin',
    target: { type: 'App', id: target },
    target_name: target,
    logs: [],
    ...o,
  }) as any;
/** recent-activity folds a change into the line above it when it is the same kind, by the same person, to the same target */
/** a duration as the formatter writes it (a no-break space before its unit) */
const d = (ms: number) => f.duration(ms);
const folds = (a: Change, b: Change) => a.kind === b.kind && a.actor === b.actor && a.target === b.target;

test('the health line says the fleet in numbers', () => {
  const apps = [item('App', 'web', 'Running'), item('App', 'api', 'Running'), item('App', 'db', 'Failed'), item('App', 'old', 'Stopped')];
  const servers = [item('Server', 'local', 'Ok'), item('Server', 'far', 'NotOk')];
  assert.equal(
    glance(w, apps, servers, 3, 1),
    '4 apps, 2 running, 1 failing · 2 servers, 1 unreachable · 3 open alerts · 1 waits for your decision',
  );
  assert.equal(glance(w, [], [item('Server', 'local', 'Ok')], 0), 'no apps yet · 1 server, reachable · no open alerts');
  assert.equal(glance(w, [item('App', 'web', 'Unhealthy')], [], 1), '1 app, 0 running, 1 unhealthy · no servers · 1 open alert');
  assert.equal(glance(w, [], [item('Server', 'off', 'Disabled')], undefined), 'no apps yet · 1 server, 0 reachable, 1 disabled');
  assert.equal(glance(w, [], [], undefined, 0, true), 'no matching apps · no matching servers');
});

test('what is open: alerts worst first, then what is ready to apply, each with its action', () => {
  const lists = {
    App: [
      item('App', 'web', 'Running', { update_available: true, services_with_update: ['web'] }),
      item('App', 'api', 'Running', { changed: true }),
    ],
    Blueprint: [item('Blueprint', 'sync', 'Pending'), item('Blueprint', 'broken', 'Failed')],
    Server: [],
    Swarm: [],
    Build: [],
    Workflow: [],
    NotificationChannel: [],
    Sandbox: [],
  } as any;
  const common = { title: 'Alert', data: {}, words: {}, resolved: false };
  const alerts: AlertItem[] = [
    { ...common, id: 'a1', level: 'Ok', type: 'BlueprintChangesPending', target: { type: 'Blueprint', id: 'Blueprint-sync' }, ts: 5 },
    { ...common, id: 'a2', level: 'Critical', type: 'AppDeployFailed', target: { type: 'App', id: 'App-db' }, target_name: 'db', ts: 1 },
    {
      ...common,
      id: 'a3',
      level: 'Warning',
      type: 'BlueprintChangesPending',
      target: { type: 'Blueprint', id: 'Blueprint-broken' },
      ts: 9,
    },
    { ...common, id: 'a4', level: 'Critical', type: 'CoreDowngraded', target: { type: 'System', id: 'core' }, ts: 2 },
  ];
  const open = attentionOf(lists, alerts, () => true, ['App', 'Blueprint']);
  assert.deepEqual(
    open.map((a) => [a.key, a.act?.kind ?? '']),
    [
      ['alert:a4', ''],
      ['alert:a2', ''],
      // a blueprint whose last apply failed has nothing to apply from here
      ['alert:a3', ''],
      // worst first, whether alerted or not: a newer image wants the person before a notice
      ['App:App-web', 'update'],
      ['alert:a1', 'apply'],
      ['App:App-api', 'deploy'],
    ],
  );
  assert.equal(open[0]!.name, 'Core');
  // a blueprint with an alert is not offered twice
  assert.equal(open.filter((a) => a.id === 'Blueprint-sync').length, 1);
  // the chosen tags leave out what they do not hold; an alert about Vigil itself stays
  const tagged = attentionOf(lists, alerts, (r) => r.tags.includes('t1'), ['App', 'Blueprint']);
  assert.deepEqual(
    tagged.map((a) => a.key),
    ['alert:a4', 'alert:a2'],
  );
});

test('a workflow and what it started are one change, told by the workflow', () => {
  const t0 = 1_000_000;
  const cs = changesOf([
    run('w', 'RunWorkflow', 'nightly', t0, { target: { type: 'Workflow', id: 'nightly' }, target_name: 'nightly' }),
    run('d1', 'DeployApp', 'wa-api', t0 + 500),
    run('d2', 'DeployApp', 'wa-web', t0 + 900),
    // a look, not a change: not among what changed
    run('c', 'RunCheck', 'wa-api', t0 + 60_000),
  ]);
  assert.equal(cs.length, 1);
  const said = lineWords(w, cs, { now: t0 + 10_000 });
  assert.equal(said.sentence, 'Run nightly');
  assert.equal(said.note, `Done in ${d(2000)} · Deploy: wa-api, wa-web · admin`);
});

test('a run says how it ended, and one under way its step and its time', () => {
  const t0 = 2_000_000;
  const failed = changesOf([run('f', 'DeployApp', 'wa-api', t0, { success: false, end_ts: t0 + 12_000 })]);
  assert.equal(failed[0]!.kind, 'failed');
  const said = lineWords(w, failed, { now: t0 + 20_000 });
  assert.deepEqual([said.sentence, said.note], ['Deploy wa-api', `Failed after ${d(12_000)} · admin`]);
  const live = run('l', 'DeployApp', 'wa-web', t0, {
    status: 'InProgress',
    end_ts: undefined,
    logs: [
      { stage: 'Clone', end_ts: t0 + 1000, success: true },
      { stage: 'Pull images', end_ts: 0, success: true },
    ],
  });
  const working = changesOf([live]);
  assert.equal(working[0]!.kind, 'working');
  assert.equal(lineWords(w, working, { now: t0 + 42_000, live }).note, `Pull images · 1 step done · ${d(42_000)} · admin`);
  // a cancelled run is no failure
  const cancelled = changesOf([run('x', 'DeployApp', 'wa-api', t0, { success: false, cancelled: true, end_ts: t0 + 3000 })]);
  assert.equal(cancelled[0]!.kind, 'done');
  assert.equal(lineWords(w, cancelled, { now: t0 }).note, `Cancelled after ${d(3000)} · admin`);
});

test('a run under way, or one that ended a moment ago, stands alone', () => {
  const t0 = 3_000_000;
  const a = run('a', 'DeployApp', 'wa-api', t0);
  const b = run('b', 'DeployApp', 'wa-web', t0 + 1000);
  assert.equal(changesOf([a, b]).length, 1);
  assert.equal(changesOf([a, b], { held: (id) => id === 'b' }).length, 2);
  assert.equal(changesOf([a, { ...b, status: 'InProgress' }]).length, 2);
});

test('a schedule repeating the same deploy folds into one line', () => {
  const t0 = 4_000_000;
  const cs = changesOf([
    run('r1', 'DeployApp', 'wa-api', t0),
    run('r2', 'DeployApp', 'wa-api', t0 + 900_000),
    run('r3', 'DeployApp', 'wa-web', t0 + 1_800_000),
  ]);
  assert.equal(cs.length, 3);
  assert.ok(folds(cs[1]!, cs[2]!), 'two deploys of wa-api fold');
  assert.ok(!folds(cs[0]!, cs[1]!), 'a deploy of wa-web does not fold into them');
  const said = lineWords(w, [cs[1]!, cs[2]!], { now: t0 });
  assert.equal(said.sentence, 'Deploy wa-api');
  assert.equal(said.part(cs[2]!), `Done in ${d(2000)}`);
});

test('the same secret changed in two environments is one line that opens to both', () => {
  const secret = (id: string, env: string, env_name: string, ts: number, o: Record<string, unknown> = {}) =>
    ({ id, ts, by: 'admin', env, env_name, status: 'applied', items: [{ name: 'RS_TOKEN', kind: 'set', prev_version: 0 }], ...o }) as any;
  const cs = changesOf([], { secrets: [secret('s1', 'rs-staging', 'rs-staging', 20), secret('s2', 'base', 'Base', 10)] });
  assert.ok(folds(cs[0]!, cs[1]!));
  const both = lineWords(w, cs, { now: 30 });
  assert.equal(both.sentence, 'Added RS_TOKEN');
  assert.equal(both.note, 'rs-staging and Base · admin');
  assert.deepEqual(cs.map(both.part), ['rs-staging', 'Base']);
  assert.equal(cs[0]!.href, '/secrets/e/rs-staging');
  // alone, it says where
  assert.equal(lineWords(w, [cs[1]!], { now: 30 }).sentence, 'Added RS_TOKEN in Base');
  // one waiting for approval says so, in words and in its own kind (it does not fold into an applied one)
  const waiting = changesOf([], {
    secrets: [secret('s3', 'base', 'Base', 40, { status: 'pending', items: [{ name: 'RS_TOKEN', kind: 'set', prev_version: 2 }] })],
  });
  assert.equal(waiting[0]!.kind, 'secretWaiting');
  assert.deepEqual(
    [lineWords(w, waiting, { now: 50 }).sentence, lineWords(w, waiting, { now: 50 }).note],
    ['Changed RS_TOKEN in Base', 'admin · waits for approval'],
  );
  // withdrawn and rejected changes changed nothing
  assert.equal(changesOf([], { secrets: [secret('s4', 'base', 'Base', 60, { status: 'withdrawn' })] }).length, 0);
});

test('the apps that want a look come first, then the servers unreachable and busiest', () => {
  const apps = [
    item('App', 'calm', 'Running', { last_deployed_at: 5 }),
    item('App', 'never', 'NotDeployed'),
    item('App', 'newer', 'Running', { update_available: true }),
    item('App', 'broken', 'Failed'),
  ];
  assert.deepEqual(
    appsFirst(apps).map((r) => r.name),
    ['broken', 'newer', 'calm', 'never'],
  );
  const servers = [
    item('Server', 'quiet', 'Ok', { cpu_perc: 5 }),
    item('Server', 'off', 'Disabled'),
    item('Server', 'busy', 'Ok', { disk_perc: 91 }),
    item('Server', 'gone', 'NotOk'),
  ];
  assert.deepEqual(
    [...servers].sort((a, b) => serverRank(a) - serverRank(b)).map((s) => s.name),
    ['gone', 'busy', 'quiet', 'off'],
  );
});
