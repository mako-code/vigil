#!/usr/bin/env node
// The web's typecheck: tsc with the unused checks on, which Etro's files (installed as source, never edited) are let off.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(import.meta.dirname, '../packages/web');
const tsc = fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json')));
const run = spawnSync(process.execPath, [tsc, '-p', root, '--noUnusedLocals', '--noUnusedParameters', '--pretty', 'false'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (run.error) throw run.error;

const unused = new Set(['TS6133', 'TS6192', 'TS6196', 'TS6198']);
// a diagnostic starts a line as `file(line,col): error TSnnnn: …`; the lines under it are its own
const errors = [];
let keep = true;
for (const line of `${run.stdout}${run.stderr}`.split('\n')) {
  const head = /^(.+?)\(\d+,\d+\): error (TS\d+):/.exec(line);
  if (head) keep = !(unused.has(head[2]) && head[1].replaceAll('\\', '/').startsWith('src/etro/'));
  else if (/^\S/.test(line)) keep = true;
  if (keep && line.trim()) errors.push(line);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else if (run.status !== 0 && !`${run.stdout}${run.stderr}`.includes('error TS')) {
  // tsc failed without a diagnostic: never report that as a pass
  console.error(`tsc exited with ${run.status ?? run.signal}`);
  process.exitCode = 1;
}
