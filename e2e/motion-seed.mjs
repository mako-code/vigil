// Apps, workflows and a channel to look at (the docs' screenshots, e2e/route-sweep-seed.mjs, e2e/call-sweep.mjs, any
// app for e2e/apps.mjs): two compose apps of busybox sleepers on the dind, an
// image app, a workflow on a schedule with runs, a workflow with a script and a notification channel, all named with one prefix. Idempotent.
//   DOCKER_HOST=tcp://127.0.0.1:23750 node e2e/motion-seed.mjs [core] [prefix=rm-]        seed
//   node e2e/motion-seed.mjs [core] [prefix] --clean                                     take them down and delete them
// The channel is off and points at a port nothing answers. VIGIL_SEED_HOOK=<a URL that answers 2xx> (a receiver of your
// own on loopback) turns it on, adds a Slack and a Discord channel that post there too, sends each a test, then stops
// and starts the image app for alerts of their own, so the Channels tab shows sends that went well (the docs' channels
// frame).
// Sign-in: admin / vigil-admin-pw (a fresh Core's first sign-up is the admin).
import { vigil } from './api.mjs';

const CORE = process.argv[2]?.startsWith('http') ? process.argv[2] : 'http://localhost:22290';
const P = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'rm-';
const v = await vigil(CORE, 'admin', 'vigil-admin-pw');
const get = (t, p) => v.read(t, p).catch(() => null);
// the server it deploys on: Core's own, else the first that answers (a Core whose servers are containers)
const servers = await v.read('ListServers');
const server = servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0];

if (process.argv.includes('--clean')) {
  for (const s of (await v.read('ListApps')).filter((x) => x.name.startsWith(P))) {
    await v.run('DestroyApp', { app: s.id, remove_orphans: true }).catch((e) => console.log('destroy', s.name, e.message));
    await v.write('DeleteApp', { app: s.id });
  }
  // a delete names its resource by the type's word (DeleteWorkflow { workflow }, DeleteNotificationChannel { channel })
  for (const [list, del, key] of [
    ['ListWorkflows', 'DeleteWorkflow', 'workflow'],
    ['ListNotificationChannels', 'DeleteNotificationChannel', 'channel'],
  ]) {
    for (const x of (await v.read(list)).filter((x) => x.name.startsWith(P))) await v.write(del, { [key]: x.id });
  }
  console.log('cleaned', P);
  process.exit(0);
}

const sleeper = (svc) =>
  `services:\n  ${svc}:\n    image: busybox:1.37\n    command: ["sh", "-c", "i=0; while true; do i=$$((i+1)); echo \\"${svc} tick $$i\\"; sleep 2; done"]\n`;
const apps = [];
for (const [n, svc] of [
  [`${P}web`, 'web'],
  [`${P}queue`, 'queue'],
]) {
  const s =
    (await get('GetApp', { app: n })) ??
    (await v.write('CreateApp', {
      name: n,
      description: `A ${svc} that prints a tick every 2 s`,
      config: { server_id: server.id, compose: sleeper(svc) },
    }));
  if (!s.info?.deployed_project_name) await v.run('DeployApp', { app: s.id });
  apps.push(s);
}
// an image app: one container from an image, its compose written by Vigil
const dep =
  (await get('GetApp', { app: `${P}ticker` })) ??
  (await v.write('CreateApp', {
    name: `${P}ticker`,
    description: 'A busybox ticker',
    config: {
      server_id: server.id,
      source: 'image',
      service: { name: 'ticker', image: 'busybox:1.37', command: 'sh -c "while true; do echo tick; sleep 1; done"', stop_timeout_s: 1 },
    },
  }));
if (!dep.info?.deployed_project_name) await v.run('DeployApp', { app: dep.id }).catch((e) => console.log('deploy', e.message));

const stage = (name, xs) => ({ kind: 'call', name, call: xs[0][0], params: xs[0][1] ?? {} });
const proc =
  (await get('GetWorkflow', { workflow: `${P}nightly` })) ??
  (await v.write('CreateWorkflow', {
    name: `${P}nightly`,
    description: 'Waits, then waits a little more',
    config: {
      schedules: [{ format: 'English', schedule: 'every day at 03:00' }],
      steps: [stage('Wait', [['Sleep', { duration_ms: 300 }]]), stage('Settle', [['Sleep', { duration_ms: 200 }]])],
    },
  }));
const runs = (await v.read('ListActivity', { target: { type: 'Workflow', id: proc.id } }).catch(() => [])) ?? [];
for (let i = Array.isArray(runs) ? runs.length : 0; i < 3; i++) await v.run('RunWorkflow', { workflow: proc.id });
const action =
  (await get('GetWorkflow', { workflow: `${P}report` })) ??
  (await v.write('CreateWorkflow', {
    name: `${P}report`,
    description: 'Prints every app with its state',
    config: {
      steps: [
        {
          kind: 'script',
          name: 'Report',
          source: "const apps = await vigil.read('ListApps', {});\nfor (const s of apps) log(s.name.padEnd(16), s.state);\n",
        },
      ],
    },
  }));
await v.run('RunWorkflow', { workflow: action.id }).catch(() => {});
const HOOK = process.env.VIGIL_SEED_HOOK;
const channels = HOOK
  ? [
      [`${P}hook`, 'Custom', {}],
      [`${P}ops-slack`, 'Slack', { alert_levels: ['Critical', 'Warning'] }],
      [`${P}team-discord`, 'Discord', {}],
    ]
  : [[`${P}hook`, 'Custom', {}]];
const made = [];
for (const [name, type, filters] of channels)
  made.push(
    (await get('GetNotificationChannel', { channel: name })) ??
      (await v
        .write('CreateNotificationChannel', {
          name,
          config: { enabled: !!HOOK, endpoint: { type, params: { url: HOOK ?? 'http://127.0.0.1:9/never' } }, ...filters },
        })
        .catch(() => null)),
  );
if (HOOK) {
  for (const ch of made.filter(Boolean)) await v.run('TestNotificationChannel', { channel: ch.id });
  // alerts of their own kind: the ticker stopped and started again
  const settle = () => new Promise((r) => setTimeout(r, 8000));
  await v.run('StopApp', { app: dep.id });
  await settle();
  await v.run('StartApp', { app: dep.id });
  await settle();
}
console.log(JSON.stringify({ server: server.id, apps: apps.map((s) => s.id), image_app: dep.id, workflow: proc.id, script: action.id }));
