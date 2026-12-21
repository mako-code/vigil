#!/usr/bin/env node
// What the Automate pages show (Workflows and their Schedules tab, a workflow's tabs, Blueprints), made on a running
// Core and named `auto-*`: a workflow on a schedule with an input and two runs, one with every kind of step (a call on
// every match, a script, a checkout, a group), events and its push webhook, one whose schedule is paused, one that
// fails; a blueprint written here that would create a workflow. Nothing here makes a container or a network.
//   node e2e/automate-seed.mjs <core> [--clean]
import { vigil } from './api.mjs';

const core = process.argv[2] ?? 'http://127.0.0.1:8485';
const clean = process.argv.includes('--clean');
const v = await vigil(core, 'admin', 'vigil-admin-pw');
const P = 'auto-';
const get = (name, params) => v.read(name, params).catch(() => undefined);

if (clean) {
  for (const w of (await v.read('ListWorkflows', {})) ?? []) if (w.name.startsWith(P)) await v.write('DeleteWorkflow', { workflow: w.id });
  for (const b of (await v.read('ListBlueprints', {})) ?? [])
    if (b.name.startsWith(P)) await v.write('DeleteBlueprint', { blueprint: b.id });
  console.log('removed');
  process.exit(0);
}

const sleep = (name, ms) => ({ kind: 'call', name, call: 'Sleep', params: { duration_ms: ms } });
const made = async (name, config, description = '') =>
  (await get('GetWorkflow', { workflow: name })) ?? (await v.write('CreateWorkflow', { name, description, config }));

const nightly = await made(
  `${P}nightly`,
  {
    inputs: [{ name: 'WAIT_MS', default: '300', description: 'How long the first step waits' }],
    schedules: [{ format: 'English', schedule: 'every day at 03:00' }],
    steps: [sleep('Wait', 300), sleep('Settle', 200)],
  },
  'Waits, then waits a little more',
);
const runs = (await v.read('ListActivity', { target: { type: 'Workflow', id: nightly.id } }).catch(() => [])) ?? [];
for (let i = runs.length; i < 2; i++) await v.run('RunWorkflow', { workflow: nightly.id });

await made(
  `${P}everything`,
  {
    schedules: [
      { format: 'Cron', schedule: '0 30 2 * * 1-5', timezone: 'Europe/Berlin' },
      { format: 'English', schedule: 'every 6 hours', enabled: false },
    ],
    events: [{ on: 'deploy_failed', type: 'App', names: 'auto-*' }],
    webhook_enabled: true,
    steps: [
      { kind: 'call', name: '', call: 'PruneImages', params: {}, targets: 'loc*' },
      {
        kind: 'parallel',
        name: 'Both at once',
        steps: [
          sleep('One', 100),
          { kind: 'script', name: 'Report', source: "const apps = await vigil.read('ListApps', {});\nlog(apps.length);\n" },
        ],
      },
      { kind: 'checkout', name: '', server: 'local', repo: 'owner/tools', branch: 'main', commands: 'make check', continue_on_error: true },
      { ...sleep('Off', 100), enabled: false },
    ],
  },
  'One of every kind of step',
);

await made(`${P}paused`, {
  schedules: [{ format: 'English', schedule: 'every monday at 9am' }],
  schedules_enabled: false,
  steps: [sleep('Wait', 100)],
});

const fails = await made(`${P}fails`, {
  steps: [{ kind: 'call', name: 'Deploy', call: 'DeployApp', params: { app: `${P}missing` } }],
});
const failed = (await v.read('ListActivity', { target: { type: 'Workflow', id: fails.id } }).catch(() => [])) ?? [];
if (!failed.length) await v.run('RunWorkflow', { workflow: fails.id }).catch(() => {});

const sync =
  (await get('GetBlueprint', { blueprint: `${P}sync` })) ??
  (await v.write('CreateBlueprint', {
    name: `${P}sync`,
    config: {
      file_contents: `kind: Workflow\nname: ${P}declared\ndescription: Declared in a blueprint\nconfig:\n  steps:\n    - { name: Wait, call: Sleep, params: { duration_ms: 100 } }\n`,
      alert_while_pending: true,
      webhook_enabled: true,
    },
  }));
await v.write('RefreshBlueprintPlan', { blueprint: sync.id }).catch(() => {});
console.log('seeded', nightly.id, sync.id);
