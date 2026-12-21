#!/usr/bin/env node
// The Dashboard and account area against running Cores (e2e/README.md): the Dashboard (e2e/dashboard-home.mjs,
// seeded with `dash-*` things and taken down after), Your account (e2e/dashboard-account.mjs) and the API reference
// (e2e/dashboard-api.mjs), one after the other, each signed in as admin / vigil-admin-pw, then the seed taken down.
// Frames go to one folder.
//   VIGIL_DATA_DIR=<core's data folder> node e2e/dashboard.mjs <core> <empty core> [<out dir>]
// <core> is the Core every script drives (Your account needs it on http://localhost:<port>: a passkey wants a host name),
// <empty core> a second Core with an empty data folder for the Dashboard's fresh install, VIGIL_DATA_DIR the first
// Core's data folder (Your account turns an API key off in it, as Core does with an idle one). Fails when any fails.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const [core, fresh, out = '/tmp/vigil-shots/dash'] = process.argv.slice(2);
if (!core || !fresh) {
  console.error('usage: node e2e/dashboard.mjs <core> <empty core> [<out dir>]');
  process.exit(2);
}
const run = (script, args) => {
  console.log(`\n== ${script}`);
  return spawnSync(process.execPath, [join(import.meta.dirname, script), ...args], { stdio: 'inherit', env: process.env }).status;
};
const results = [
  ['dashboard-home.mjs', run('dashboard-home.mjs', [core, '--fresh', fresh, '--out', out])],
  ['dashboard-account.mjs', run('dashboard-account.mjs', [core, out])],
  ['dashboard-api.mjs', run('dashboard-api.mjs', [core, out])],
];
// the Dashboard's seed leaves the shared dind: its apps (compose down), registry, networks and users
const down = run('dashboard-home.mjs', [core, '--down']);
console.log('');
for (const [script, status] of results) console.log(`${status === 0 ? '  ok  ' : '  FAIL'} ${script}`);
if (down !== 0) console.log('  FAIL taking the seed down');
process.exit(results.every(([, status]) => status === 0) && down === 0 ? 0 : 1);
