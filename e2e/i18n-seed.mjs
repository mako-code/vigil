// Seed a Core for the leak check (e2e/i18n-leaks.mjs) with what Core words itself: open alerts (a server Core cannot
// reach, a failing check, a blueprint with changes waiting), a failed deploy and a failed workflow (failed runs and their
// alerts), and a workflow on a schedule (its Triggers tab).
//   node e2e/i18n-seed.mjs [base=http://localhost:9440] [user=admin] [pass=vigil-admin-pw] [prefix=ral-]
// Env: VIGIL_DATA_DIR (a fresh Core's initial-admin-password, see first-admin.mjs). Runs on the dind the Core uses:
// it makes two compose projects, `<prefix>i18n-ok` and `<prefix>i18n-vol` (busybox:1.37, which the suite keeps there;
// the second with a named volume, `<prefix>i18n-data`, backed up once), and no network of its own beyond their default
// ones; two API keys (View only, View and operate) for the key list; `node e2e/i18n-seed.mjs … --down` removes what it made.
// It prints LEAK_PATHS for e2e/i18n-leaks.mjs (the volume's Backups tab).
import { signIn } from './first-admin.mjs';

const base = process.argv[2] ?? 'http://localhost:9440';
const user = process.argv[3] ?? 'admin';
const pass = process.argv[4] ?? 'vigil-admin-pw';
const P = process.argv[5] && !process.argv[5].startsWith('--') ? process.argv[5] : 'ral-';
const down = process.argv.includes('--down');

const { cookie } = await signIn(base, user, pass);
const call = async (kind, name, params = {}) => {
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
    const x = await call('read', 'GetRun', { id: u.id });
    if (x.status === 'Complete') return x;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`${u.operation} never ended`);
};
const all = (await call('read', 'ListAllResources')) ?? {};
const find = (type, name) => (all[type] ?? []).find((r) => r.name === name);
// the server it deploys on: Core's own, else the first that answers (a Core whose servers are containers)
const servers = ((await call('read', 'ListServers')) ?? []).filter((s) => !s.name.startsWith(P));
const server = servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0];
const SERVER = server?.id ?? 'local';

if (down) {
  const ok = find('App', `${P}i18n-ok`);
  if (ok) await quiet(call('execute', 'DestroyApp', { app: ok.id }).then(wait));
  const vol = find('App', `${P}i18n-vol`);
  if (vol) await quiet(call('execute', 'DestroyApp', { app: vol.id }).then(wait));
  for (const b of (await quiet(call('read', 'ListVolumeBackups', { server: SERVER, volume: `${P}i18n-data` }))) ?? [])
    await quiet(call('write', 'DeleteVolumeBackup', { server: SERVER, backup: b.id }));
  await quiet(call('execute', 'DeleteVolume', { server: SERVER, volume: `${P}i18n-data` }).then(wait));
  for (const k of (await quiet(call('read', 'ListApiKeys'))) ?? [])
    if (String(k.name).startsWith(`${P}i18n-key`)) await quiet(call('write', 'DeleteApiKey', { key: k.key }));
  for (const [type, name, del] of [
    ['App', `${P}i18n-ok`, 'DeleteApp'],
    ['App', `${P}i18n-broken`, 'DeleteApp'],
    ['App', `${P}i18n-vol`, 'DeleteApp'],
    ['Server', `${P}i18n-gone`, 'DeleteServer'],
    ['Blueprint', `${P}i18n-sync`, 'DeleteBlueprint'],
    ['Workflow', `${P}i18n-fails`, 'DeleteWorkflow'],
    ['Workflow', `${P}i18n-nightly`, 'DeleteWorkflow'],
  ]) {
    const r = find(type, name);
    // a delete names its resource by the type's word (DeleteApp { app }, DeleteWorkflow { workflow })
    if (r) await quiet(call('write', del, { [type.toLowerCase()]: r.id }));
  }
  console.log('i18n-seed: removed');
  process.exit(0);
}

const sleeper = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
const made = async (type, name, create, params) => find(type, name) ?? (await call('write', create, { name, ...params }));

// a server nothing answers for: ServerUnreachable stays open
await made('Server', `${P}i18n-gone`, 'CreateServer', { config: { address: 'http://127.0.0.1:9449', enabled: true } });

// an app whose compose file is not YAML: its deploy fails (a failed run, AppDeployFailed)
const broken = await made('App', `${P}i18n-broken`, 'CreateApp', {
  config: { server_id: SERVER, compose: 'services:\n  app:\n    image: busybox:1.37\n  - this is not yaml\n' },
});
await quiet(call('execute', 'DeployApp', { app: broken.id }).then(wait));

// an app that runs, with a check nothing answers: CheckFailing stays open
const ok = await made('App', `${P}i18n-ok`, 'CreateApp', {
  config: {
    server_id: SERVER,
    compose: sleeper,
    verify_s: 0,
    checks: [{ name: 'web', kind: 'tcp', host: '127.0.0.1', port: 9, interval_s: 5, timeout_s: 1, retries: 0 }],
  },
});
await quiet(call('execute', 'DeployApp', { app: ok.id }).then(wait));

// a blueprint that declares an app nobody made, on that server (script_steps lets it): BlueprintChangesPending stays open
const blueprint = await made('Blueprint', `${P}i18n-sync`, 'CreateBlueprint', {
  config: {
    file_contents: `kind: App\nname: ${P}i18n-declared\nconfig:\n  server: ${server?.name ?? 'local'}\n  compose: |\n${sleeper
      .trimEnd()
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n')}\n`,
    alert_while_pending: true,
    script_steps: true,
  },
});
await quiet(call('write', 'RefreshBlueprintPlan', { blueprint: blueprint.id }));

// a workflow whose step names a app that is not there: a failed run, WorkflowFailed
const proc = await made('Workflow', `${P}i18n-fails`, 'CreateWorkflow', {
  config: { steps: [{ kind: 'call', name: 'Deploy', call: 'DeployApp', params: { app: `${P}i18n-missing` } }] },
});
await quiet(call('execute', 'RunWorkflow', { workflow: proc.id }).then(wait));

// a workflow on a schedule, written in English: its Triggers tab and the Schedules page say it in German
const nightly = await made('Workflow', `${P}i18n-nightly`, 'CreateWorkflow', {
  config: {
    schedules: [{ format: 'English', schedule: 'every day at 03:00' }],
    steps: [{ kind: 'call', name: 'Wait', call: 'Sleep', params: { duration_ms: 100 } }],
  },
});

// an app with a named volume, backed up once: the volume's backup rows (live 4: "encrypted" was English)
const volApp = await made('App', `${P}i18n-vol`, 'CreateApp', {
  config: {
    server_id: SERVER,
    compose: `services:\n  app:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo hi > /data/a.txt; sleep 3600"]\n    volumes:\n      - data:/data\nvolumes:\n  data:\n    name: ${P}i18n-data\n`,
  },
});
await quiet(call('execute', 'DeployApp', { app: volApp.id }).then(wait));
if (!((await quiet(call('read', 'ListVolumeBackups', { server: SERVER, volume: `${P}i18n-data` }))) ?? []).length)
  await quiet(call('execute', 'BackupVolume', { server: SERVER, volume: `${P}i18n-data` }).then(wait));

// API keys of each access: the key list (live 4: "View only / View and operate / Full" were English)
const keys = (await quiet(call('read', 'ListApiKeys'))) ?? [];
for (const [n, access] of [
  ['ro', 'View'],
  ['rr', 'Operate'],
])
  if (!keys.some((k) => k.name === `${P}i18n-key-${n}`)) await quiet(call('write', 'CreateApiKey', { name: `${P}i18n-key-${n}`, access }));

// give the check a few rounds to fail
await new Promise((r) => setTimeout(r, 12_000));
const open = await call('read', 'ListAlerts', { query: { resolved: false } });
console.log(
  `LEAK_PATHS=/volumes/${SERVER}/${P}i18n-data?tab=backups,/volumes/${SERVER}/${P}i18n-data,/workflows/${nightly.id},/workflows/${nightly.id}?tab=triggers`,
);
console.log(`i18n-seed: ${open.length} open alerts (${[...new Set(open.map((a) => a.type))].join(', ')})`);
