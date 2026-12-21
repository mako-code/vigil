// Seed a Core for the Watch pages (e2e/watch.mjs): runs and changes of every kind, failed ones, a workflow run with
// steps (Activity and the run page), open alerts of each level and a history (Alerts), and notification channels of
// several kinds with deliveries that went well and ones that failed, filters and a maintenance window (the Channels tab
// and a channel's page).
//   node e2e/watch-seed.mjs [base=http://localhost:8487] [user=admin] [pass=vigil-admin-pw] [prefix=watch-] [--down]
// On the dind the Core uses it makes one compose project, `<prefix>web` (busybox:1.37, which the suite keeps there),
// with `network_mode: none`, so it makes no network. A webhook channel posts to `<prefix>hook`'s address: a receiver this
// script does not start (pass its URL as VIGIL_WATCH_HOOK: http://127.0.0.1:18487/hook is the one e2e/watch.mjs
// answers while it runs; else the channel points at a port nothing answers and its deliveries fail, which the pages
// show too). `--down` removes everything it made.
import { signIn } from './first-admin.mjs';

const base = process.argv[2] ?? 'http://localhost:8487';
const user = process.argv[3] ?? 'admin';
const pass = process.argv[4] ?? 'vigil-admin-pw';
const P = process.argv[5] && !process.argv[5].startsWith('--') ? process.argv[5] : 'watch-';
const down = process.argv.includes('--down');
const hook = process.env.VIGIL_WATCH_HOOK ?? 'http://127.0.0.1:9/never';

const { cookie } = await signIn(base, user, pass);
const call = async (name, params = {}) => {
  const r = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: base },
    body: JSON.stringify(params),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${name}: ${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
};
const quiet = (p) => p.catch((e) => console.log(`  (${e.message.slice(0, 160)})`));
const wait = async (u) => {
  for (let i = 0; i < 300; i++) {
    const x = await call('GetRun', { id: u.id });
    if (x.status === 'Complete') return x;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`${u.operation} never ended`);
};
const all = (await call('ListAllResources')) ?? {};
// the server it deploys on: Core's own, else the first that answers (a Core whose servers are containers)
const servers = (await call('ListServers')) ?? [];
const SERVER =
  (servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0])?.name ?? 'local';
const find = (type, name) => (all[type] ?? []).find((r) => r.name === name);
const made = async (type, name, create, params) => find(type, name) ?? (await call(create, { name, ...params }));

const MADE = [
  ['App', `${P}web`, 'DeleteApp'],
  ['App', `${P}broken`, 'DeleteApp'],
  ['Server', `${P}gone`, 'DeleteServer'],
  ['Blueprint', `${P}sync`, 'DeleteBlueprint'],
  ['Workflow', `${P}fails`, 'DeleteWorkflow'],
  ['Workflow', `${P}nightly`, 'DeleteWorkflow'],
  ['NotificationChannel', `${P}hook`, 'DeleteNotificationChannel'],
  ['NotificationChannel', `${P}down`, 'DeleteNotificationChannel'],
  ['NotificationChannel', `${P}browser`, 'DeleteNotificationChannel'],
  ['NotificationChannel', `${P}slack`, 'DeleteNotificationChannel'],
];
const PARAM = { App: 'app', Server: 'server', Blueprint: 'blueprint', Workflow: 'workflow', NotificationChannel: 'channel' };

if (down) {
  const web = find('App', `${P}web`);
  if (web) await quiet(call('DestroyApp', { app: web.id }).then(wait));
  for (const [type, name, del] of MADE) {
    const r = find(type, name);
    if (r) await quiet(call(del, { [PARAM[type]]: r.id }));
  }
  console.log('watch-seed: removed');
  process.exit(0);
}

// a server nothing answers for: ServerUnreachable stays open (critical)
await made('Server', `${P}gone`, 'CreateServer', { config: { address: 'http://127.0.0.1:9449', enabled: true } });

// an app whose compose file is not YAML: its deploy fails (a failed run, AppDeployFailed)
const broken = await made('App', `${P}broken`, 'CreateApp', {
  config: { server_id: SERVER, compose: 'services:\n  app:\n    image: busybox:1.37\n  - this is not yaml\n' },
});
await quiet(call('DeployApp', { app: broken.id }).then(wait));

// an app that runs, on no network, with a check nothing answers: Docker events, a deploy's log, CheckFailing
const web = await made('App', `${P}web`, 'CreateApp', {
  config: {
    server_id: SERVER,
    compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    network_mode: none\n',
    verify_s: 0,
    checks: [{ name: 'web', kind: 'tcp', host: '127.0.0.1', port: 9, interval_s: 5, timeout_s: 1, retries: 0 }],
  },
});
await quiet(call('DeployApp', { app: web.id }).then(wait));
await quiet(call('RestartApp', { app: web.id }).then(wait));

// a blueprint that declares an app nobody made: BlueprintChangesPending stays open (a notice)
const blueprint = await made('Blueprint', `${P}sync`, 'CreateBlueprint', {
  config: {
    file_contents: `kind: App\nname: ${P}declared\nconfig:\n  server: ${SERVER}\n  compose: |\n    services:\n      app:\n        image: busybox:1.37\n`,
    alert_while_pending: true,
    script_steps: true,
  },
});
await quiet(call('RefreshBlueprintPlan', { blueprint: blueprint.id }));

// a workflow whose step names an app that is not there: a failed run, WorkflowFailed (history)
const fails = await made('Workflow', `${P}fails`, 'CreateWorkflow', {
  config: { steps: [{ kind: 'call', name: 'Deploy', call: 'DeployApp', params: { app: `${P}missing` } }] },
});
await quiet(call('RunWorkflow', { workflow: fails.id }).then(wait));

// a workflow with steps and a group that runs at once, on a schedule: a run with stages
const nightly = await made('Workflow', `${P}nightly`, 'CreateWorkflow', {
  config: {
    schedules: [{ format: 'English', schedule: 'every day at 03:00' }],
    steps: [
      { kind: 'call', name: 'Wait', call: 'Sleep', params: { duration_ms: 300 } },
      { kind: 'call', name: 'Wait again', call: 'Sleep', params: { duration_ms: 200 } },
    ],
  },
});
await quiet(call('RunWorkflow', { workflow: nightly.id }).then(wait));

// notification channels: a webhook (deliveries that went well when VIGIL_WATCH_HOOK answers), one nothing answers
// (failed deliveries), a browser one, and a Slack one that is off, with filters and a maintenance window
const hookCh = await made('NotificationChannel', `${P}hook`, 'CreateNotificationChannel', {
  config: { enabled: true, endpoint: { type: 'Custom', params: { url: hook } } },
});
const downCh = await made('NotificationChannel', `${P}down`, 'CreateNotificationChannel', {
  config: {
    enabled: true,
    endpoint: { type: 'Custom', params: { url: 'http://127.0.0.1:9/never' } },
    alert_levels: ['Critical', 'Warning'],
  },
});
await made('NotificationChannel', `${P}browser`, 'CreateNotificationChannel', {
  config: { enabled: true, endpoint: { type: 'Browser', params: {} }, alert_types: ['Custom', 'AppDeployFailed', 'ServerUnreachable'] },
});
await made('NotificationChannel', `${P}slack`, 'CreateNotificationChannel', {
  config: {
    enabled: false,
    endpoint: { type: 'Slack', params: { url: 'https://hooks.slack.com/services/T000/B000/XXXX' } },
    alert_levels: ['Critical'],
    alert_types: ['ServerUnreachable', 'ServerDisk', 'AppDeployFailed'],
    maintenance_windows: [{ name: 'Nightly backup', schedule_type: 'Daily', hour: 2, minute: 0, duration_minutes: 45, enabled: true }],
    language: 'de',
  },
});
for (const ch of [hookCh, downCh]) await quiet(call('TestNotificationChannel', { channel: ch.id }).then(wait));

// alerts sent by hand: one open of each level, and one dismissed with a note (the history)
for (const [level, message] of [
  ['Critical', `${P}database disk is almost full`],
  ['Warning', `${P}maintenance tonight at 02:00`],
  ['Ok', `${P}new release is out`],
  ['Warning', `${P}certificate rotated`],
])
  await quiet(call('SendAlert', { level, message, details: 'Sent by the Watch seed.' }).then(wait));
await new Promise((r) => setTimeout(r, 1500));
const open = await call('ListAlerts', { query: { resolved: false } });
const rotated = open.find(
  (a) => a.data?.message === `${P}certificate rotated` || String(a.data?.title ?? '').includes('certificate rotated'),
);
if (rotated) await quiet(call('CloseAlert', { id: rotated.id }));

// give the check a few rounds to fail
await new Promise((r) => setTimeout(r, 12_000));
const now = await call('ListAlerts', { query: { resolved: false } });
const past = await call('ListAlerts', { query: { resolved: true }, limit: 50 });
console.log(`watch-seed: ${now.length} open alerts (${[...new Set(now.map((a) => a.type))].join(', ')}), ${past.length} in the history`);
console.log(`WATCH_IDS=${JSON.stringify({ hook: hookCh.id, down: downCh.id, nightly: nightly.id, web: web.id })}`);
