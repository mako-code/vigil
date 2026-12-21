/**
 * The CI body path against an app, and what an unsigned caller can tell apart. A Core with no
 * agent (nothing is deployed); requests go to loopback only.
 *
 *   VIGIL_TEST_PORT_BASE=23200 VIGIL_TEST_PORT_COUNT=50 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-sf14- \
 *     node --test --test-concurrency=1 packages/core/test/ci-body-apps.test.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startCore, type Vigil } from './helpers.ts';

const SECRET = 'sr14b-app-own-secret';
const CORE_SECRET = 'sr14b-core-shared-secret';
let v: Vigil;
before(async () => {
  v = await startCore({ port: 23203, env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_WEBHOOK_SECRET: CORE_SECRET } });
});
after(async () => {
  await v?.stop();
});
const ciSign = (secret: string, body: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const ghSign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const post = (path: string, body: string, headers: Record<string, string>) =>
  fetch(`${v.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }).then(async (r) => ({
    status: r.status,
    body: (await r.json()) as any,
  }));

test('a CI body deploys an app only with "A signed request from CI" on; a tags-only app no longer deploys its branch head on one', async () => {
  const srv = await v.write('CreateServer', { name: 'sr14b-nowhere', config: { address: '' } });
  const s = await v.write('CreateApp', {
    name: 'sr14b-tags-only',
    config: { server_id: srv.id, repo: 'acme/app', branch: 'main', deploy_on: { tags: ['v*'] }, webhook_secret: SECRET },
  });
  assert.equal(s.config.deploy_on.ci, false, 'off unless turned on');
  // the git host's push to main is not a tag: ignored, as deploy_on says
  const push = JSON.stringify({
    ref: 'refs/heads/main',
    after: 'c'.repeat(40),
    repository: { full_name: 'acme/app', pushed_at: Math.floor(Date.now() / 1000) },
  });
  const p = await post(`/listener/github/app/${s.id}/deploy`, push, {
    'x-hub-signature-256': ghSign(SECRET, push),
    'x-github-event': 'push',
  });
  assert.equal(p.body.ignored, true, JSON.stringify(p.body));
  // the same secret on a CI body: refused, and it says which switch takes it
  const body = JSON.stringify({});
  const c = await post(`/listener/custom/app/${s.id}/deploy`, body, { 'x-vigil-signature': ciSign(SECRET, body) });
  assert.equal(c.status, 403, JSON.stringify(c.body));
  assert.match(
    c.body.error,
    /does not take signed requests from CI: turn on "A signed request from CI" in its Settings, under When to deploy$/,
  );
  // and its webhook page gives no CI address while it is off
  assert.equal((await v.read('GetWebhookUrls', { target: { type: 'App', id: s.id } })).ci, undefined);
  // turned on: the next one is taken (a refused one was not taken, so it may come again), and the page says so
  await v.write('UpdateApp', { app: s.id, config: { deploy_on: { ci: true } } });
  const urls = await v.read('GetWebhookUrls', { target: { type: 'App', id: s.id } });
  assert.match(urls.ci.url, new RegExp(`/listener/custom/app/${s.id}/deploy$`));
  assert.match(urls.summary, /A signed request from CI deploys it too\./);
  const again = await post(`/listener/custom/app/${s.id}/deploy`, body, { 'x-vigil-signature': ciSign(SECRET, body) });
  assert.equal(again.status, 202, JSON.stringify(again.body));
  assert.equal(again.body.operation, 'DeployApp');
  // an image app the same way
  const d = await v.write('CreateApp', {
    name: 'sr14b-dep-ci',
    config: { source: 'image', service: { image: 'localhost:1/sr14b:1' }, webhook_secret: SECRET },
  });
  const b2 = JSON.stringify({ image: 'v2' });
  const r = await post(`/listener/custom/app/${d.id}/deploy`, b2, { 'x-vigil-signature': ciSign(SECRET, b2) });
  assert.equal(r.status, 403);
  assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, 'localhost:1/sr14b:1');
});

test('a rename holds to the rule a new name does', async () => {
  // control characters, for any type
  const s = await v.write('CreateApp', { name: 'sr14b-rename-app', config: {} });
  await assert.rejects(v.write('RenameApp', { app: s.id, name: 'a\u0007b' }), /400/);
  assert.equal((await v.write('RenameApp', { app: s.id, name: 'Sr14b with spaces' })).name, 'Sr14b with spaces', 'an app may hold spaces');
});

test('unknown, secretless and badly signed resources answer alike (body and status)', async () => {
  const s = await v.write('CreateApp', { name: 'sr14b-no-secret', config: {} });
  const d = await v.write('CreateApp', {
    name: 'sr14b-dep-secret',
    config: { source: 'image', service: { image: 'localhost:1/sr14b:1' }, webhook_secret: 'sr14b-d', deploy_on: { ci: true } },
  });
  const b = JSON.stringify({ image: 'v1' });
  const sig = ciSign('wrong', b);
  const answers = await Promise.all([
    post('/listener/custom/app/does-not-exist/deploy', b, { 'x-vigil-signature': sig }),
    post(`/listener/custom/app/${s.id}/deploy`, b, { 'x-vigil-signature': ciSign(CORE_SECRET, b) }),
    post(`/listener/custom/app/${d.id}/deploy`, b, { 'x-vigil-signature': sig }),
    post(`/listener/custom/app/${d.id}/deploy`, b, { 'x-vigil-signature': 'garbage' }),
  ]);
  const shapes = answers.map((a) => `${a.status} ${a.body.error.replace(/X-Vigil-Signature/, 'H')}`);
  assert.equal(new Set(shapes).size, 1, JSON.stringify([...new Set(shapes)]));
});

test('a refused CI body names the section its switch is in, as the Settings tab shows it', async () => {
  const { ciOffError } = await import('../src/webhooks.ts');
  const r = (config: object) => ({ name: 'web', config }) as never;
  assert.match(ciOffError('app', r({ source: 'git', repo: 'acme/app' })), /under When to deploy$/);
  assert.match(ciOffError('app', r({})), /under Webhooks$/, 'written in the app');
  assert.match(ciOffError('app', r({ repo: 'acme/app', source: 'host' })), /under Webhooks$/, 'read from the host');
  assert.match(ciOffError('app', r({ source: 'image' })), /under Webhooks$/, 'an image app');
});
