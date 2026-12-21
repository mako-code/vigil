#!/usr/bin/env node
// Builds the Go agent (agent/, cmd/vigil-agent) into agent/bin/: the one Core runs for its own host in a checkout, and
// the one the tests start (npm test builds it first). The images build their own in the Dockerfile's agent-build stage.
//
//   npm run agent:go                               this machine: agent/bin/vigil-agent
//   npm run agent:go -- linux/amd64 linux/arm64    each: agent/bin/vigil-agent-<os>-<arch> (Linux ones static, no cgo)
//
// The version is VERSION of packages/shared/src/index.ts (VIGIL_VERSION overrides it when it reads like one).
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const shared = /export const VERSION = '([^']+)'/.exec(readFileSync(join(ROOT, 'packages/shared/src/index.ts'), 'utf8'))?.[1];
const v = (process.env.VIGIL_VERSION ?? '').trim().replace(/^v/, '');
const version = /^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]+)?$/.test(v) ? v : shared;
const ldflags = `-s -w -X github.com/mako-code/vigil/agent/internal/version.Version=${version}`;
const targets = process.argv.slice(2);
const build = (out, env = {}) => {
  execFileSync('go', ['build', '-trimpath', '-ldflags', ldflags, '-o', out, './cmd/vigil-agent'], {
    cwd: join(ROOT, 'agent'),
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  console.log(`agent:go ${version} → agent/${out} (${(statSync(join(ROOT, 'agent', out)).size / 1048576).toFixed(1)} MiB)`);
};
if (!targets.length) build('bin/vigil-agent');
for (const t of targets) {
  const [os, arch] = t.split('/');
  if (!os || !arch) throw new Error(`agent:go: "${t}" is not <os>/<arch> (linux/amd64)`);
  build(`bin/vigil-agent-${os}-${arch}`, { GOOS: os, GOARCH: arch, ...(os === 'linux' ? { CGO_ENABLED: '0' } : {}) });
}
