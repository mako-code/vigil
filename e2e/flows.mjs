#!/usr/bin/env node
// The flows area against a running Core (e2e/README.md): Deploy an app and its image form
// (flows-apps.mjs), Builds (flows-builds.mjs) and Sandboxes (flows-sandboxes.mjs), one after the other,
// each with its frames in a folder of its own under <out dir>. Exits 1 when any of them fails. The Core runs on this
// machine (the builds' agent clones from 127.0.0.1) with the stand-in msb for sandboxes (packages/core/test/fake-msb.ts,
// VIGIL_MSB_BIN and VIGIL_MSB_HYPERVISOR=assume).
//   node e2e/flows.mjs <core> [<out dir>]
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const core = process.argv[2] ?? 'http://127.0.0.1:8482';
const out = process.argv[3] ?? fileURLToPath(new URL('.artifacts/flows', import.meta.url));
const failed = [];
for (const part of ['apps', 'builds', 'sandboxes']) {
  console.log(`\n${part}`);
  const r = spawnSync(process.execPath, [fileURLToPath(new URL(`flows-${part}.mjs`, import.meta.url)), core, join(out, part)], {
    stdio: 'inherit',
  });
  if (r.status !== 0) failed.push(part);
}
console.log(failed.length ? `\nfailed: ${failed.join(', ')}` : '\nevery flow passed');
process.exit(failed.length ? 1 : 0);
