/**
 * Signed CI bodies for one busy deployment start in the order they were signed: one CI body waits per resource (a
 * newer one takes its place), and one signed before the newest taken is refused, so the image a CI sent first can
 * never run last. Runs on the sandboxed Docker (tcp://127.0.0.1:23750) with images tagged
 * localhost:1/sr14b-<run>-app from busybox.
 *
 *   VIGIL_TEST_PORT_BASE=23200 VIGIL_TEST_PORT_COUNT=50 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-sf14- \
 *     node --test --test-concurrency=1 packages/core/test/ci-body-queue.test.ts
 */
import { DIND } from './dind.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { RUN, startCore, type Vigil } from './helpers.ts';

const DOCKER = ['-H', DIND];
// its image and container on the shared dind carry the run's tag (helpers.ts RUN): another run's suite never meets them
const REPO = `localhost:1/sr14b-${RUN}-app`;
const NAME = `sr14b-${RUN}-q`;
const TAGS = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9'];
const SECRET = 'sr14b-deployment-secret-q';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sign = (body: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
let v: Vigil;
let id = '';

before(async () => {
  for (const t of TAGS) execFileSync('docker', [...DOCKER, 'tag', 'busybox:1.37', `${REPO}:${t}`]);
  v = await startCore({});
  for (let i = 0; i < 100; i++) {
    const s = (await v.read<any[]>('ListServers')).find((x) => x.name === 'local');
    if (s?.info?.state === 'Ok' || s?.state === 'Ok') break;
    await sleep(300);
  }
  const d = await v.write('CreateApp', {
    name: NAME,
    config: {
      server_id: 'local',
      source: 'image',
      service: { image: `${REPO}:v1`, networks: 'bridge', command: 'sleep 3600', stop_timeout_s: 1 },
      verify_s: 3,
      webhook_secret: SECRET,
      deploy_on: { ci: true },
    },
  });
  id = d.id;
});
after(async () => {
  await v?.run('DestroyApp', { app: id }, 60_000).catch(() => {});
  await v?.stop();
  for (const t of TAGS) {
    try {
      execFileSync('docker', [...DOCKER, 'rmi', `${REPO}:${t}`], { stdio: 'ignore' });
    } catch {}
  }
});

const ci = (image: string, t?: number) => {
  const body = JSON.stringify({ image, n: Math.random() });
  return fetch(`${v.url}/listener/custom/app/${id}/deploy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vigil-signature': sign(body, t) },
    body,
  }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
};
const imageNow = async () => (await v.read('GetApp', { app: id })).config.service.image as string;
async function idle() {
  for (let i = 0; i < 200; i++) {
    const ups = (await v.read<any[]>('ListActivity', { query: { target: { type: 'App', id }, operation: 'DeployApp' } })) ?? [];
    const list = Array.isArray(ups) ? ups : ((ups as any).updates ?? []);
    if (list.length && list.every((u: any) => u.status === 'Complete')) return;
    await sleep(500);
  }
  assert.fail('Timed out waiting for the queued deployments to finish');
}

test(
  'pass 14 B-L1: two CI bodies for a busy image app: the newer takes the place of the one waiting, and the app ends on it',
  { timeout: 300_000 },
  async () => {
    const outcomes: string[] = [];
    for (let trial = 0; trial < 3; trial++) {
      const older = TAGS[1 + trial * 2]!;
      const newer = TAGS[2 + trial * 2]!;
      // something deploys it now (a person, or a CI body before these two)
      await v.execute('DeployApp', { app: id });
      await sleep(400);
      const a = await ci(older);
      await sleep(400);
      const b = await ci(newer);
      assert.equal(a.body.queued, true, JSON.stringify(a));
      assert.equal(b.body.queued, true, JSON.stringify(b));
      assert.equal(b.body.replaced, true, `the newer took the older's place: ${JSON.stringify(b)}`);
      await sleep(2000);
      await idle();
      await sleep(1500);
      await idle();
      const last = await imageNow();
      outcomes.push(`sent ${older} then ${newer} → runs ${last.split(':').pop()}`);
    }
    assert.ok(
      outcomes.every((o) => /sent v\d then (v\d) → runs \1$/.test(o)),
      `an older image ran last: ${outcomes.join('; ')}`,
    );
  },
);

test('a CI body signed before the newest one taken is refused (409), whatever it carries', async () => {
  await idle();
  const now = Math.floor(Date.now() / 1000);
  const n = await ci('v9', now);
  assert.equal(n.status, 202, JSON.stringify(n));
  await idle();
  const old = await ci('v3', now - 30);
  assert.equal(old.status, 409, JSON.stringify(old));
  assert.match(
    old.body.error,
    new RegExp(`signed at .*, before one ${NAME} already took .*: an older build is not deployed over a newer one`),
  );
  await sleep(1000);
  assert.ok((await imageNow()).endsWith(':v9'), 'the image stays the newer one');
});
