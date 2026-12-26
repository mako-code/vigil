/**
 * What was rolled back stays away: an auto update starts neither the image (by digest) nor the tag an app was rolled back
 * from, also when it updates another service; the version that failed does not stay in what the app names; and the next
 * good one is taken. A registry of its own on the dind for images that move under a tag, and a stand-in that lists tags.
 *
 *   node --test packages/core/test/rolled-back-images.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { buildTestImage, DIND, ensureSwarmManager, SWARM_VERIFY_S } from './dind.ts';
import { fakeRegistry, type FakeRegistry } from './fake-registry.ts';
import { RUN, runPort, startCore, type Vigil } from './helpers.ts';

const P = `rbi-${RUN}-`;
const REG = `127.0.0.1:${runPort(43100)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) =>
  execFileSync('docker', ['-H', DIND, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quietly = (...args: string[]) => {
  try {
    return docker(...args);
  } catch {
    return '';
  }
};
const images = new Set<string>();
/** an image of its own under this name; answers its id */
function image(ref: string, cmd = 'exec sleep 3600'): string {
  const id = buildTestImage(ref, `CMD ["sh","-c",${JSON.stringify(cmd)}]`);
  images.add(id);
  return id;
}
function pushed(ref: string, cmd?: string): string {
  const id = image(ref, cmd);
  docker('push', '-q', ref);
  return id;
}
const BAD = 'exit 3';
const runs = (name: string) => quietly('inspect', '-f', '{{.State.Status}} {{.Image}}', `${P}${name}`);
const started = (name: string) => quietly('inspect', '-f', '{{.State.StartedAt}}', `${P}${name}`);
const service = (name: string, ref: string, more = '') =>
  `  ${name}:\n    image: ${ref}\n    network_mode: none\n    stop_grace_period: 0s\n${more}`;

let v: Vigil;
let tags: FakeRegistry;
const apps: string[] = [];
async function app(name: string, config: Record<string, unknown>): Promise<string> {
  const s = await v.write('CreateApp', {
    name: `${P}${name}`,
    config: { server_id: 'local', source: 'vigil', verify_s: 2, auto_update: true, ...config },
  });
  apps.push(s.id);
  return s.id;
}
const ok = (u: any) => assert.ok(u?.success, u ? v.logsOf(u) : 'nothing ran');
const deploys = (id: string) => v.read<any[]>('ListActivity', { operation: 'DeployApp', target: { type: 'App', id }, limit: 40 });
const get = (id: string) => v.read('GetApp', { app: id });
/** A pass starts all eligible deploys before returning. Wait for each one, including sibling apps. */
async function autoUpdate(...ids: string[]): Promise<any[]> {
  const runs = async () => (await Promise.all(ids.map(deploys))).flat();
  const before = new Set((await runs()).map((x) => x.id));
  ok(await v.run('RunAutoUpdates', {}));
  return Promise.all((await runs()).filter((x) => !before.has(x.id)).map((x) => v.waitUpdate(x.id)));
}
async function rollBack(id: string, n = 1) {
  const h = await v.read<any[]>('ListAppDeployHistory', { app: id });
  ok(await v.run('RollbackApp', { app: id, history_id: h[n].id }));
}

before(async () => {
  docker('run', '-d', '--name', `${P}reg`, '-p', `${REG.split(':')[1]}:5000`, 'registry:2');
  tags = await fakeRegistry({ repos: {} });
  await sleep(1_500);
  v = await startCore({
    env: {
      VIGIL_PULL_POLICY: 'always',
      VIGIL_RESOURCE_POLL_INTERVAL_S: '3600',
      VIGIL_REGISTRY_CACHE_S: '1',
      VIGIL_REGISTRY_ALLOW: tags.host,
      VIGIL_CARE_ONLY: P,
    },
  });
});
after(async () => {
  for (const id of apps) await v?.write('DeleteApp', { app: id }).catch(() => {});
  await v?.stop();
  await tags?.close();
  quietly('rm', '-fv', `${P}reg`);
  for (const id of images) quietly('rmi', '-f', id);
});

test('every service redeployed: one that was rolled back stays on its image until its next one', { timeout: 240_000 }, async () => {
  const [web, db] = [`${REG}/rbi/w1:latest`, `${REG}/rbi/d1:latest`];
  const w1 = pushed(web);
  pushed(db);
  const id = await app('all', { auto_update_scope: 'all', compose: `services:\n${service('web', web)}${service('db', db)}` });
  ok(await v.run('DeployApp', { app: id }));
  pushed(web);
  ok((await autoUpdate(id))[0]);
  await rollBack(id);
  assert.equal(runs('all-web-1'), `running ${w1}`);
  assert.deepEqual(await autoUpdate(id), []);
  const since = started('all-web-1');
  for (let n = 0; n < 2; n++) {
    const next = pushed(db);
    const [u] = await autoUpdate(id);
    ok(u);
    assert.equal(runs('all-db-1'), `running ${next}`);
    assert.equal(runs('all-web-1'), `running ${w1}`, 'the image it was rolled back from is not started');
    assert.equal(started('all-web-1'), since, 'and it is not even restarted');
    assert.match(v.logsOf(u), /web stays on the image it runs/);
    assert.deepEqual((await get(id)).info.services_with_update, ['web'], 'and its newer image is still said to be there');
  }
  const good = pushed(web);
  ok((await autoUpdate(id))[0]);
  assert.equal(runs('all-web-1'), `running ${good}`, 'the next one is taken');
});

test('only the changed ones: a service another depends on is not brought back to it either', { timeout: 240_000 }, async () => {
  const [web, db] = [`${REG}/rbi/w2:latest`, `${REG}/rbi/d2:latest`];
  pushed(web);
  const d1 = pushed(db);
  const id = await app('dep', { compose: `services:\n${service('web', web, '    depends_on: [db]\n')}${service('db', db)}` });
  ok(await v.run('DeployApp', { app: id }));
  const bad = pushed(db);
  ok((await autoUpdate(id))[0]);
  await rollBack(id);
  let next = pushed(web);
  ok((await autoUpdate(id))[0]);
  assert.equal(runs('dep-web-1'), `running ${next}`);
  assert.equal(runs('dep-db-1'), `running ${d1}`);
  // someone's deploy of web alone is about web
  next = pushed(web);
  ok(await v.run('DeployApp', { app: id, services: ['web'] }));
  assert.equal(runs('dep-web-1'), `running ${next}`);
  assert.equal(runs('dep-db-1'), `running ${d1}`);
  // and of the whole app brings what it names, and is the end of it
  ok(await v.run('DeployApp', { app: id }));
  assert.equal(runs('dep-db-1'), `running ${bad}`);
  assert.equal((await get(id)).info.rolled_back_from, undefined);
});

test('an update that failed holds back no other service, and no earlier bad image comes back', { timeout: 240_000 }, async () => {
  const [web, db] = [`${REG}/rbi/w3:latest`, `${REG}/rbi/d3:latest`];
  const w1 = pushed(web);
  pushed(db);
  const id = await app('fail', { auto_update_scope: 'all', compose: `services:\n${service('web', web)}${service('db', db)}` });
  ok(await v.run('DeployApp', { app: id }));
  pushed(web, BAD);
  const bad = docker('image', 'inspect', '-f', '{{index .RepoDigests 0}}', web);
  assert.equal((await autoUpdate(id))[0].success, false);
  assert.equal(runs('fail-web-1'), `running ${w1}`);
  const d2 = pushed(db);
  ok((await autoUpdate(id))[0]);
  assert.equal(runs('fail-db-1'), `running ${d2}`);
  const good = pushed(web);
  ok((await autoUpdate(id))[0]);
  assert.equal(runs('fail-web-1'), `running ${good}`);
  // the tag is put back on the bad one
  docker('pull', '-q', bad);
  docker('tag', bad, web);
  docker('push', '-q', web);
  assert.deepEqual(await autoUpdate(id), []);
  assert.equal(runs('fail-web-1'), `running ${good}`);
});

test(
  'newer tags: a broken one is rolled back, leaves no trace in what the app names, and the next is taken',
  { timeout: 300_000 },
  async () => {
    const I = `${tags.host}/rbi/app`;
    tags.repos['rbi/app'] = ['1.0.0'];
    const ids = { '1.0.0': image(`${I}:1.0.0`), '1.1.0': image(`${I}:1.1.0`, BAD), '1.2.0': image(`${I}:1.2.0`) };
    const follow = { pull: false, follow_tags: '*=1.x' };
    const all = [
      [await app('text', { ...follow, compose: `services:\n${service('web', `${I}:1.0.0`)}` }), 'text-web-1'],
      [await app('env', { ...follow, compose: `services:\n${service('web', `${I}:\${TAG}`)}`, environment: 'TAG=1.0.0' }), 'env-web-1'],
      [await app('one', { ...follow, source: 'image', service: { image: `${I}:1.0.0`, network: 'none', stop_timeout_s: 0 } }), 'one-app-1'],
    ] as const;
    const names = async (id: string) => {
      const c = (await get(id)).config;
      return /1\.\d\.0/.exec(c.source === 'image' ? c.service.image : c.environment || c.compose)![0];
    };
    for (const [id] of all) ok(await v.run('DeployApp', { app: id }));
    /** one pass of the auto updates over the three; the runs it started, finished */
    const pass = async () => {
      await sleep(1_100);
      return autoUpdate(...all.map(([id]) => id));
    };
    tags.repos['rbi/app']!.push('1.1.0');
    await pass();
    for (const [id, name] of all) {
      const [last] = await deploys(id);
      assert.equal(last.success, false);
      assert.equal(runs(name), `running ${ids['1.0.0']}`);
      assert.equal(await names(id), '1.0.0', 'the tag that failed is not what the next deploy runs');
    }
    assert.deepEqual(await pass(), [], 'the same tag is not tried again');
    tags.repos['rbi/app']!.push('1.2.0');
    await pass();
    for (const [id, name] of all) {
      assert.equal(runs(name), `running ${ids['1.2.0']}`, name);
      assert.equal(await names(id), '1.2.0');
      const u = await v.run('DeployApp', { app: id, only_if_changed: true });
      assert.match(v.logsOf(u), /Nothing changed since the last deploy/, 'the update was all there was to deploy');
    }
    // rolled back by hand: the app still names 1.2.0, and moves on from there
    for (const [id] of all) await rollBack(id);
    assert.deepEqual(await pass(), []);
    ids['1.2.0'] = image(`${I}:1.3.0`);
    tags.repos['rbi/app']!.push('1.3.0');
    await pass();
    for (const [id, name] of all) {
      assert.equal(runs(name), `running ${ids['1.2.0']}`, name);
      assert.equal(await names(id), '1.3.0');
    }
  },
);

test('a newer tag that cannot be pulled or started is tried once, and the next is taken', { timeout: 240_000 }, async () => {
  const at = (repo: string) => `${tags.host}/rbi/${repo}`;
  const all: [string, string][] = [];
  for (const repo of ['gone', 'nostart']) {
    tags.repos[`rbi/${repo}`] = ['1.0.0'];
    image(`${at(repo)}:1.0.0`);
    const id = await app(repo, { pull: false, follow_tags: '*=1.x', compose: `services:\n${service('web', `${at(repo)}:1.0.0`)}` });
    ok(await v.run('DeployApp', { app: id }));
    all.push([id, repo]);
  }
  images.add(buildTestImage(`${at('nostart')}:1.1.0`, 'ENTRYPOINT ["/not-there"]'));
  for (const [, repo] of all) tags.repos[`rbi/${repo}`]!.push('1.1.0');
  await sleep(1_100);
  const ids = all.map(([id]) => id);
  const failed = await autoUpdate(...ids);
  assert.equal(failed.length, ids.length);
  for (const [id, repo] of all) {
    const [last] = await deploys(id);
    assert.equal(last.success, false, repo);
    assert.ok((await get(id)).config.compose.includes(`${repo}:1.0.0`), 'it is not left in what the app names');
    assert.equal((await get(id)).info.rolled_back_from.web, '1.1.0');
  }
  await sleep(1_100);
  assert.deepEqual(await autoUpdate(...ids), [], 'not tried again');
  for (const [, repo] of all) {
    image(`${at(repo)}:1.2.0`);
    tags.repos[`rbi/${repo}`]!.push('1.2.0');
  }
  await sleep(1_100);
  assert.equal((await autoUpdate(...ids)).length, ids.length);
  for (const [id, repo] of all) {
    ok((await deploys(id))[0]);
    assert.ok((await get(id)).config.compose.includes(`${repo}:1.2.0`));
  }
});

test(
  'an image typed in and rolled back by hand is not brought by an update of another service, however it is written',
  {
    timeout: 400_000,
  },
  async () => {
    const [web, other, db] = [`${REG}/rbi/w6`, `${REG}/rbi/o6`, `${REG}/rbi/d6:latest`];
    const w1 = pushed(`${web}:1`);
    const w2 = pushed(`${web}:2`);
    docker('tag', `${web}:2`, `${web}:latest`);
    docker('push', '-q', `${web}:latest`);
    docker('tag', `${web}:2`, `${other}:1`);
    docker('push', '-q', `${other}:1`);
    pushed(db);
    const digest = (id: string) =>
      docker('image', 'inspect', '-f', '{{json .RepoDigests}}', id).match(/rbi\/w6@(sha256:[0-9a-f]{64})/)![1]!;
    const [d1, d2] = [digest(w1), digest(w2)];
    const ways: Record<string, [string, string, string?, string?]> = {
      typed: [`${web}:1`, `${web}:2`],
      digest: [`${web}@${d1}`, `${web}@${d2}`],
      both: [`${web}:1@${d1}`, `${web}:2@${d2}`],
      default: [`${web}:\${T:-1}`, `${web}:\${T:-2}`],
      whole: ['${WEB_IMAGE}', '${WEB_IMAGE}', `WEB_IMAGE=${web}:1`, `WEB_IMAGE=${web}:2`],
      untagged: [`${web}:1`, web],
      renamed: [`${web}:1`, `${other}:1`],
      // what the wrapper sets nobody can tell from here
      wrapped: ['${WEB_IMAGE:-x}', '${WEB_IMAGE:-y}', `WEB_IMAGE=${web}:1`, `WEB_IMAGE=${web}:2`],
    };
    const ids: Record<string, string> = {};
    for (const [name, [one, two, env1 = '', env2 = '']] of Object.entries(ways)) {
      const files = (image: string, environment: string) => ({
        compose: `services:\n${service('web', image)}${service('db', db)}`,
        environment,
      });
      const id = (ids[name] = await app(name, {
        auto_update_scope: 'all',
        ...(name === 'wrapped' ? { command_wrapper: 'env X=1 ${{ command }}' } : {}),
        ...files(one, env1),
      }));
      ok(await v.run('DeployApp', { app: id }));
      await v.write('UpdateApp', { app: id, config: files(two, env2) });
      ok(await v.run('DeployApp', { app: id }));
      assert.equal(runs(`${name}-web-1`), `running ${w2}`, name);
      await rollBack(id);
      assert.equal(runs(`${name}-web-1`), `running ${w1}`, name);
      // as 1.1 answers it: one for a service
      assert.equal((await get(id)).info.rolled_back_from.web, d2, name);
    }
    const next = pushed(db);
    await autoUpdate(ids.typed!);
    for (const [name, id] of Object.entries(ids)) {
      ok((await Promise.all((await deploys(id)).slice(0, 1).map((x) => v.waitUpdate(x.id))))[0]);
      assert.equal(runs(`${name}-db-1`), `running ${next}`, name);
      assert.equal(runs(`${name}-web-1`), `running ${w1}`, name);
    }
  },
);

test('an extra argument written with its value in one entry, as the settings page offers it', { timeout: 240_000 }, async () => {
  const at = `${REG}/rbi/w8:latest`;
  const first = pushed(at);
  const id = await app('args', {
    compose: `services:\n${service('web', at)}`,
    up_args: ['--pull always', "--scale 'web=1'", '--wait'],
    build_args: ['--build-arg', 'NOTE=two words'],
  });
  ok(await v.run('DeployApp', { app: id }));
  assert.equal(runs('args-web-1'), `running ${first}`);
  pushed(at, BAD);
  const [u] = await autoUpdate(id);
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /up -d --pull always --scale web=1 --wait/);
});

test('an update a swarm rolled back itself is not tried again', { timeout: 400_000 }, async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
  const at = `${REG}/rbi/s7:latest`;
  const first = pushed(at);
  const id = await app('swarm', {
    server_id: '',
    swarm_id: swarm.id,
    verify_s: SWARM_VERIFY_S,
    source: 'image',
    service: { image: at, stop_timeout_s: 0 },
  });
  const runningTask = async (image: string, previous?: string): Promise<string> => {
    const deadline = Date.now() + SWARM_VERIFY_S * 1000;
    for (;;) {
      const [service] = await v.read('ListAppServices', { app: id });
      const c = service?.container;
      if (c?.state === 'running' && c.image_id === image && c.id !== previous && !service.additional_containers?.length) return c.id;
      if (Date.now() >= deadline) assert.fail(`Expected a running task on ${image}, saw ${c?.state} on ${c?.image_id}`);
      await sleep(250);
    }
  };
  ok(await v.run('DeployApp', { app: id }));
  const original = await runningTask(first);
  // Hold the new task open so a check sees the new image before Swarm rolls it back.
  const bad = pushed(at, 'while [ ! -e /tmp/fail ]; do sleep 0.1; done; exit 3');
  ok(await v.run('RunAutoUpdates', {}));
  const [attempt] = await deploys(id);
  const task = await runningTask(bad);
  assert.equal((await v.write('CheckAppForUpdate', { app: id })).update_available, false);
  docker('exec', task, 'touch', '/tmp/fail');
  const u = await v.waitUpdate(attempt.id);
  assert.equal(u.success, false);
  assert.equal(JSON.parse(u.other_data).rolled_back.by, 'swarm', v.logsOf(u));
  assert.ok((await get(id)).info.rolled_back_from?.app, 'the check during deployment lost the failed image');
  // Verify can report the rollback as soon as it starts. Until Core sees the replacement,
  // the agent can compare the registry with the local tag we just pushed instead of the running image.
  await runningTask(first, original);
  assert.deepEqual(await autoUpdate(id), []);
  const next = pushed(at);
  ok((await autoUpdate(id))[0]);
  await runningTask(next);
});
