/**
 * Followed tags and registries, attacked, against a real Core (embedded agent on the sandboxed dind, and in-process
 * agents that record what Core asks them), with local listeners standing for a hostile registry, a token realm on an
 * internal service and a registry that drips its answer (never a real registry). Docker objects are named
 * sr14a-<run>-* (P) and removed.
 *
 *   VIGIL_TEST_PORT_BASE=23200 VIGIL_TEST_PORT_COUNT=50 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-sf14- \
 *     node --test --test-concurrency=1 packages/core/test/followed-tags-attacks.test.ts
 */
import { DIND as DOCKER_HOST } from './dind.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { recordingAgent as goRecordingAgent } from './go-recorder.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { fakeRegistry, type FakeRegistry } from './fake-registry.ts';

const docker = (...a: string[]) => {
  try {
    return execFileSync('docker', a, { env: { ...process.env, DOCKER_HOST }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// its Docker names carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const P = `sr14a-${RUN}-`;
const SECRET = 'sr14asecretq7zx';
const INTERNAL_TOKEN = 'tk_sr14a_internal_9w';

let v: Vigil;
let reg: FakeRegistry;
const madeDeployments: string[] = [];
const madeApps: string[] = [];
const madeImages: string[] = [];

interface Listener {
  port: number;
  seen: { method: string; path: string; auth?: string }[];
  server: Server;
}
async function listener(answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<Listener> {
  const l = { seen: [] } as unknown as Listener;
  l.server = createServer((req, res) => {
    l.seen.push({ method: req.method ?? '', path: req.url ?? '', auth: req.headers.authorization });
    answer(req, res);
  });
  await new Promise<void>((r) => l.server.listen(0, '127.0.0.1', () => r()));
  l.port = (l.server.address() as AddressInfo).port;
  return l;
}
const listeners: Listener[] = [];
const dripTimers: ReturnType<typeof setInterval>[] = [];

interface Recorder {
  url: string;
  seen: string[];
  close: () => void;
  dir: string;
}
/** A Go agent behind a recording proxy (go-recorder.ts): the calls Core makes to it, by name. */
async function recordingAgent(): Promise<Recorder> {
  const r = await goRecordingAgent({ env: { DOCKER_HOST } });
  return {
    get seen() {
      return r.seen.map((x) => x.method);
    },
    close: r.close,
    dir: r.dir,
    url: r.url,
  } as Recorder;
}
const recorders: Recorder[] = [];

async function userWith(
  name: string,
  grants: { type: string; id: string; level: string; specific?: string[] }[],
  base: Record<string, unknown> = {},
) {
  const pw = `${name}-password-1`;
  await v.as(name, pw);
  const u = (await v.read<any[]>('ListUsers')).find((x) => x.username === name);
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true, ...base });
  for (const g of grants)
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: u.id },
      resource_target: { type: g.type, id: g.id },
      permission: { level: g.level, specific: g.specific ?? [] },
    });
  return { ...(await v.as(name, pw)), id: u.id };
}
const deployment = async (name: string, config: Record<string, unknown>, as: { write: Vigil['write'] } = v) => {
  const d = await as.write('CreateApp', { name, config: { server_id: 'local', ...config } });
  madeDeployments.push(d.id);
  return d;
};
async function serverOk(name: string) {
  for (let i = 0; i < 150; i++) {
    const s = (await v.read<any[]>('ListServers')).find((x) => x.name === name);
    if (s?.state === 'Ok' || s?.info?.state === 'Ok') return s;
    await sleep(200);
  }
  throw new Error(`${name} never connected`);
}

let internal: Listener;
let evil: Listener;
let drip: Listener;

before(async () => {
  reg = await fakeRegistry({ repos: { 'sr14a/app': ['1.9.0', '1.9.1', '2.0.0'] }, private: { 'sr14a/secret': ['1.0.0', '1.1.0'] } });
  // an internal service on Core's host (loopback): answers any GET with a token
  internal = await listener((_q, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(`{"token":"${INTERNAL_TOKEN}"}`);
  });
  // the attacker's "registry": asks for a token from a realm on the internal service
  evil = await listener((req, res) => {
    if (req.headers.authorization) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"tags":[]}');
    }
    res.writeHead(401, {
      'www-authenticate': `Bearer realm="http://127.0.0.1:${internal.port}/v1/internal/credentials?role=admin"`,
      'content-type': 'application/json',
    });
    res.end('{}');
  });
  // a registry that starts its answer and then sends a space every two seconds, for ever
  drip = await listener((_q, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"tags":[');
    dripTimers.push(setInterval(() => res.write(' '), 2_000));
  });
  listeners.push(internal, evil, drip);
  // the fake registry and the drip are the operator's LAN registries; the evil one is listed nowhere
  v = await startCore({
    port: 23201,
    env: {
      VIGIL_REGISTRY_CACHE_S: '1',
      VIGIL_RESOURCE_POLL_INTERVAL_S: '3600',
      VIGIL_CARE_ONLY: P,
      VIGIL_REGISTRY_ALLOW: `${reg.host},127.0.0.1:${drip.port}`,
    },
  });
  await v.write('CreateSecret', { name: 'SR14A_SECRET', value: SECRET, is_secret: true });
});

after(async () => {
  for (const id of madeDeployments) {
    await v.run('DestroyApp', { app: id }).catch(() => {});
    await v.write('DeleteApp', { app: id }).catch(() => {});
  }
  for (const id of madeApps) {
    await v.run('DestroyApp', { app: id }).catch(() => {});
    await v.write('DeleteApp', { app: id }).catch(() => {});
  }
  await v?.stop();
  for (const t of dripTimers) clearInterval(t);
  for (const l of listeners) {
    l.server.closeAllConnections();
    l.server.close();
  }
  for (const r of recorders) r.close();
  for (const i of madeImages) docker('rmi', i);
  await reg?.close();
});

test(
  'pass 14 A-H1: Manage on an image app without Attach: the update check is held, nothing goes to a registry or the server',
  { timeout: 120_000 },
  async () => {
    const rec = await recordingAgent();
    recorders.push(rec);
    await v.write('CreateServer', { name: `${P}srv`, config: { address: rec.url } });
    const srv = await serverOk(`${P}srv`);
    const d = await deployment(`${P}dep-secret`, { server_id: srv.id, source: 'image', service: { image: 'busybox:1.37' } });
    // Manage on the app only: nothing on any server (no Attach), so its deploys are refused
    const w = await userWith(`${P}w`, [{ type: 'App', id: d.id, level: 'Manage' }]);
    await w.write('UpdateApp', {
      app: d.id,
      config: {
        service: { ...d.config.service, image: `127.0.0.1:${evil.port}/\${{ secrets.SR14A_SECRET }}/app:1.0.0` },
        follow_tags: '*=stable',
        check_updates: true,
      },
    });
    rec.seen.length = 0;
    const r = await w.write('CheckAppForUpdate', { app: d.id });
    assert.match(r.held ?? '', new RegExp(`${P}w, who last saved ${P}dep-secret, no longer has Attach on ${P}srv`), JSON.stringify(r));
    assert.equal(evil.seen.length, 0, `the registry was asked: ${JSON.stringify(evil.seen)}`);
    assert.equal(internal.seen.length, 0, `the internal service was asked: ${JSON.stringify(internal.seen)}`);
    assert.ok(!rec.seen.includes('docker.image.check_update'), `the server's Docker was asked: ${rec.seen.join(', ')}`);
    // the poller holds it the same way, and the page says so
    assert.ok((await v.run('RunAutoUpdates', {})).success);
    assert.equal(evil.seen.length, 0);
    assert.ok(!rec.seen.includes('docker.image.check_update'));
    const item = (await v.read<any[]>('ListApps')).find((x) => x.id === d.id);
    assert.match(item.info.update_held, new RegExp(`no longer has Attach on ${P}srv`));
    // a deploy by the same user is refused too (the control)
    const dep = await w
      .execute('DeployApp', { app: d.id })
      .then((u: any) => v.waitUpdate(u.id))
      .catch((e: Error) => e);
    assert.ok(dep instanceof Error || dep.success === false, 'a deploy by the same user is refused');

    // with Attach on the server the check runs and the server is asked, and the registry still is not: it is a loopback
    // address no admin listed, and the error says how to allow a LAN registry
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: w.id },
      resource_target: { type: 'Server', id: srv.id },
      permission: { level: 'View', specific: ['Attach'] },
    });
    const a = await w.write('CheckAppForUpdate', { app: d.id });
    assert.equal(a.held, undefined, JSON.stringify(a));
    assert.ok(rec.seen.includes('docker.image.check_update'), 'the server is asked once the hold is lifted');
    assert.ok(!JSON.stringify(a).includes(SECRET));
    assert.equal(evil.seen.length, 0, 'an address no admin trusts is never asked');
    assert.equal(internal.seen.length, 0);
    assert.equal((await v.read<any[]>('ListApps')).find((x) => x.id === d.id).info.update_held, undefined);
  },
);

test('an app: DeployApp { follow } refuses a tag found before its rule was saved again', { timeout: 180_000 }, async () => {
  const IMG = `${reg.host}/sr14a/app`;
  // the image it runs: busybox under the fake registry's name (the dind cannot reach that registry; pull is off)
  docker('tag', 'busybox:1.37', `${IMG}:1.9.0`);
  madeImages.push(`${IMG}:1.9.0`);
  const compose = `services:\n  app:\n    image: ${IMG}:1.9.0\n    command: sleep 3600\n`;
  const s = await v.write('CreateApp', {
    name: `${P}follow-app`,
    config: { server_id: 'local', compose: compose, follow_tags: 'app=stable', pull: false },
  });
  madeApps.push(s.id);
  const up = await v.run('DeployApp', { app: s.id });
  assert.ok(up.success, v.logsOf(up));
  await sleep(1100);
  assert.deepEqual((await v.write('CheckAppForUpdate', { app: s.id })).services, ['app']);
  assert.equal((await v.read('GetApp', { app: s.id })).info.tag_updates[0].to, '2.0.0');
  await v.write('UpdateApp', { app: s.id, config: { follow_tags: 'app=1.9.x' } });
  assert.deepEqual((await v.read('GetApp', { app: s.id })).info.tag_updates, [], 'the save dropped the tag found under the old rule');
  const bad = await v.run('DeployApp', { app: s.id, services: ['app'], follow: ['app'] });
  assert.equal(bad.success, false);
  assert.match(v.logsOf(bad), /app has no newer tag Vigil can set/);
  assert.equal((await v.read('GetApp', { app: s.id })).config.compose, compose, 'the compose text stays');
  // control: under the rule as saved, 1.9.1
  await sleep(1100);
  await v.write('CheckAppForUpdate', { app: s.id });
  const t = (await v.read('GetApp', { app: s.id })).info.tag_updates[0];
  assert.deepEqual([t.to, t.rule], ['1.9.1', '1.9.x']);
});
