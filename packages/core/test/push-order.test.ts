/**
 * Work that waits for a busy app starts in the order it came: two tags pushed while the app deploys never leave the
 * older one running, whatever else asked meanwhile. Signed pushes from a git host of the test's own, on the dind.
 *
 *   node --test packages/core/test/push-order.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIND } from './dind.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const NAME = `por-${RUN}-app`;
const SECRET = 'por-webhook-secret-0123456789';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// a deploy takes a few seconds: what is pushed meanwhile waits
const files = (release: string) => ({
  'compose.yaml': `services:\n  web:\n    image: busybox:1.37\n    command: sleep 3600\n    network_mode: none\n    stop_grace_period: 0s\n    labels: { rel: "${release}" }\n`,
});
let v: Vigil;
let host: GitHost;
let id = '';
// Core's clock, which a test moves on by minutes (its timers stay as they are)
const clock = mkdtempSync(join(tmpdir(), 'vigil-por-clock-'));
const minute = (n: number) => writeFileSync(join(clock, 'minutes'), String(n));

before(async () => {
  host = await gitHost();
  host.repo('por/shop', { main: files('main') });
  minute(0);
  writeFileSync(
    join(clock, 'clock.mjs'),
    `import { readFileSync } from 'node:fs';
const real = Date.now.bind(Date);
Date.now = () => real() + Number(readFileSync(${JSON.stringify(join(clock, 'minutes'))}, 'utf8')) * 60_000;\n`,
  );
  v = await startCore({ env: { NODE_OPTIONS: `--import ${join(clock, 'clock.mjs')}` } });
  const s = await v.write('CreateApp', {
    name: NAME,
    config: {
      server_id: 'local',
      source: 'git',
      git_provider: `127.0.0.1:${host.port}`,
      git_https: false,
      repo: 'por/shop',
      branch: 'main',
      pull: false,
      verify_s: 0,
      after_deploy: { path: '', command: 'sleep 3', shell_mode: true },
      webhook_secret: SECRET,
      deploy_on: { tags: ['v*'] },
    },
  });
  id = s.id;
});
after(async () => {
  await v?.write('DeleteApp', { app: id }).catch(() => {});
  await v?.stop();
  await host?.close();
  rmSync(clock, { recursive: true, force: true });
});

async function push(ref: string, sha: string) {
  const body = JSON.stringify({
    ref,
    before: '1'.repeat(40),
    after: sha,
    repository: { full_name: 'por/shop' },
    head_commit: { id: sha },
  });
  const r = await fetch(`${v.url}/listener/github/app/${id}/deploy`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
    },
    body,
  });
  assert.equal(r.status, 202, await r.clone().text());
  return (await r.json()) as { queued?: boolean; coalesced?: boolean };
}
const release = (tag: string) => {
  const sha = host.commit('por/shop', 'main', files(tag));
  host.tag('por/shop', tag);
  return () => push(`refs/tags/${tag}`, sha);
};
const deploys = () => v.read<any[]>('ListActivity', { operation: 'DeployApp', target: { type: 'App', id }, limit: 60 });
const refOf = (u: any) => JSON.parse(u.other_data || '{}').ref?.name ?? 'main';
/** the refs deployed since, oldest first, once nothing waits or runs */
async function ran(since: Set<string>, n: number): Promise<string[]> {
  for (let i = 0; i < 900; i++) {
    const all = (await deploys()).filter((u) => !since.has(u.id));
    if (all.length >= n && all.every((u) => u.status === 'Complete')) {
      await sleep(1_500);
      const again = (await deploys()).filter((u) => !since.has(u.id));
      if (again.length === all.length) return again.sort((a, b) => a.start_ts - b.start_ts).map(refOf);
    }
    await sleep(300);
  }
  throw new Error(`waited too long: ${JSON.stringify((await deploys()).map((u) => [refOf(u), u.status]))}`);
}
const running = () =>
  execFileSync('docker', ['-H', DIND, 'inspect', '-f', '{{index .Config.Labels "rel"}}', `${NAME}-web-1`], { encoding: 'utf8' }).trim();

test('tags pushed while the app deploys run in the order they came', { timeout: 900_000 }, async () => {
  let n = 0;
  for (let trial = 0; trial < 3; trial++) {
    const since = new Set((await deploys()).map((u) => u.id));
    const tags = Array.from({ length: 4 }, () => `v1.${++n}`);
    assert.ok(!(await release(tags[0]!)()).queued);
    // (made first, so that all of them are pushed while the first deploys)
    const rest = tags.slice(1).map(release);
    for (const [i, go] of rest.entries()) {
      assert.equal((await go()).queued, true);
      await sleep(130 + 90 * i);
    }
    assert.deepEqual(await ran(since, 4), tags);
    assert.equal(running(), tags[3]);
  }
});

test('a ref pushed again goes last, and a push never goes past the ones that wait', { timeout: 600_000 }, async () => {
  const since = new Set((await deploys()).map((u) => u.id));
  await release('v2.0')();
  const [one, two] = ['v2.1', 'v2.2'].map(release);
  assert.equal((await one!()).queued, true);
  assert.equal((await two!()).queued, true);
  // the same tag once more (its webhook and a redelivery, moved by hand)
  const sha = host.commit('por/shop', 'main', files('v2.1'));
  assert.equal((await push('refs/tags/v2.1', sha)).coalesced, true);
  // pushes keep coming in while the app is free for a moment between two deploys
  const late: string[] = [];
  for (let i = 3; i < 9; i++) {
    const tag = `v2.${i}`;
    await release(tag)();
    late.push(tag);
    await sleep(900);
  }
  // (what was pushed last runs last: v2.2 is older than the v2.1 that moved)
  assert.deepEqual(await ran(since, 9), ['v2.0', 'v2.2', 'v2.1', ...late]);
  assert.equal(running(), 'v2.8');
});

test('each waits an hour of its own: one that came late is not dropped with the one before it', { timeout: 300_000 }, async () => {
  const since = new Set((await deploys()).map((u) => u.id));
  await v.write('UpdateApp', { app: id, config: { after_deploy: { path: '', command: 'sleep 20', shell_mode: true } } });
  await release('v3.0')();
  assert.equal((await release('v3.1')()).queued, true);
  await sleep(1_000);
  minute(58);
  assert.equal((await release('v3.2')()).queued, true);
  await sleep(1_500);
  // the first has waited its hour, the second three minutes
  minute(61);
  await sleep(3_000);
  assert.match(v.output(), /queued DeployApp on \S+ failed to start/);
  assert.deepEqual(await ran(since, 2), ['v3.0', 'v3.2']);
  assert.equal(running(), 'v3.2');
});
