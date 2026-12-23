/**
 * Docker as it is, not nearly: log lines however long, commands that end whatever they end in, a registry password with
 * any character, a swarm service that wants no task, configs and secrets rotated with a way back. On the dind.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { RUN, runPort, startCore, type Vigil } from './helpers.ts';
import { DIND, dind, ensureSwarmManager } from './dind.ts';
import { ensure } from './images.ts';
import { portsOf } from '../src/modules/docker-extra.ts';
import { dueForRestart } from '../src/modules/container-care.ts';

const P = `dx-${RUN}-`;
const BOX = 'busybox:1.37';
const S = { server: 'local' };
const tryDind = (...a: string[]) => {
  try {
    return dind(...a);
  } catch {
    return '';
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<Awaited<T>>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const r = await f();
    if (r) return r as NonNullable<Awaited<T>>;
  }
  throw new Error(`Timed out waiting for ${what}`);
}
let v: Vigil;
const sweep = () => {
  for (const id of tryDind('service', 'ls', '-q', '--filter', `name=${P}`).split('\n').filter(Boolean)) tryDind('service', 'rm', id);
  for (const id of tryDind('ps', '-aq', '--filter', `name=${P}`).split('\n').filter(Boolean)) tryDind('rm', '-f', id);
  for (const kind of ['config', 'secret', 'network'])
    for (const id of tryDind(kind, 'ls', '-q', '--filter', `name=${P}`).split('\n').filter(Boolean)) tryDind(kind, 'rm', id);
};
before(async () => {
  ensure(BOX);
  sweep();
  v = await startCore({});
});
after(async () => {
  await v?.stop();
  sweep();
  await sleep(2000);
  sweep();
});

// (plain letters: Docker's json-file log itself loses a character its 16 KB pieces cut in two)
const LONG = 'abc'.repeat(12_000);
const LINES = [LONG, '2026-01-01T00:00:00.000Z my own', '', '   indented', 'end'];
// the container prints them, then waits: what a followed log gives and what a tail gives are the same lines
const PRINT = `awk 'BEGIN{for(i=0;i<12000;i++)printf "abc";print ""}'; echo '2026-01-01T00:00:00.000Z my own'; echo; echo '   indented'; echo end; sleep 3600`;

test(
  'log lines are exact, however long: a container with and without a terminal, a compose service, a swarm service; read and followed',
  { timeout: 180_000 },
  async (t) => {
    dind('run', '-d', '--name', `${P}plain`, BOX, 'sh', '-c', PRINT);
    dind('run', '-d', '-t', '--name', `${P}tty`, BOX, 'sh', '-c', PRINT);
    const app = await v.write<any>('CreateApp', {
      name: `${P}app`,
      config: {
        server_id: 'local',
        compose: `services:\n  web:\n    image: ${BOX}\n    stop_grace_period: 1s\n    command: ["sh", "-c", ${JSON.stringify(PRINT.replaceAll('$', '$$'))}]\n`,
      },
    });
    const u = await v.run('DeployApp', { app: app.id });
    assert.ok(u.success, v.logsOf(u));
    const same = (what: string, lines: any[], stamps: boolean) => {
      assert.deepEqual(lines.map((l) => l.text.length), LINES.map((l) => l.length), what); // prettier-ignore
      assert.deepEqual(lines.map((l) => l.text), LINES, what); // prettier-ignore
      assert.ok(
        lines.every((l) => (l.ts !== undefined) === stamps),
        `${what}: times`,
      );
    };
    const follow = (kind: string, params: object) =>
      new Promise<any[]>((resolve, reject) => {
        const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: v.cookie } });
        const got: any[] = [];
        const end = setTimeout(() => (ws.close(), reject(new Error(`${kind}: ${got.length} lines`))), 30_000);
        ws.on('error', reject);
        ws.on('open', () => ws.send(JSON.stringify({ t: 'stream', id: '1', kind, params })));
        ws.on('message', (raw) => {
          const m = JSON.parse(String(raw));
          if (m.t === 'end') reject(new Error(JSON.stringify(m)));
          if (m.t !== 'data') return;
          got.push(m.d);
          if (m.d.text === 'end') (clearTimeout(end), ws.close(), resolve(got));
        });
      });
    const sid = (await v.read<any[]>('ListServers'))[0].id;
    for (const name of ['plain', 'tty']) {
      const at = { ...S, container: P + name };
      await until(name, async () => (await v.read<any[]>('GetContainerLog', at)).at(-1)?.text === 'end');
      for (const timestamps of [true, false])
        same(`${name} ${timestamps}`, await v.read('GetContainerLog', { ...at, timestamps }), timestamps);
      same(`${name} followed`, await follow('container_logs', { server: sid, container: P + name, tail: 100 }), true);
    }
    const lines = await until('the app', async () => {
      const l = await v.read<any[]>('GetAppLog', { app: app.id });
      return l.at(-1)?.text === 'end' ? l : undefined;
    });
    same('app', lines, true);
    assert.equal(lines[0].source, 'web-1');
    await v.run('DestroyApp', { app: app.id });
    await v.write('DeleteApp', { app: app.id });

    if (!ensureSwarmManager()) return t.skip('the dind is no swarm manager');
    const sw = await v.write<any>('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
    for (const tty of [false, true]) {
      const service = `${P}log-${tty}`;
      dind('service', 'create', '-d', '--name', service, ...(tty ? ['-t'] : []), '--stop-grace-period', '1s', BOX, 'sh', '-c', PRINT);
      const read = (timestamps: boolean) => v.read<any[]>('GetSwarmServiceLog', { swarm: sw.id, service, timestamps });
      await until(service, async () => (await read(true).catch(() => [])).at(-1)?.text === 'end');
      for (const timestamps of [true, false]) same(`${service} ${timestamps}`, await read(timestamps), timestamps);
    }
  },
);

test('a command in a container ends whatever it ends in', { timeout: 60_000 }, async () => {
  dind('run', '-d', '--name', `${P}cmd`, BOX, 'sleep', '3600');
  const run = (command: string) => v.write<any>('ExecuteContainerExec', { ...S, container: `${P}cmd`, command });
  for (const [command, code, out] of [
    ['echo hi # a comment', 0, 'hi'],
    ['sleep 1 &', 0, ''],
    ['echo a;', 0, 'a'],
    ["echo it's", 2, ''],
    ['echo after', 0, 'after'],
    ['X="a b"; cd /tmp', 0, ''],
    ['echo "$PWD $X"; false', 1, '/tmp a b'],
  ] as const) {
    const r = await Promise.race([run(command), sleep(8000).then(() => assert.fail(`${command} never ended`))]);
    assert.equal(r.exit_code, code, command);
    if (out) assert.match(JSON.stringify(r), new RegExp(out), command);
  }
});

test('one host port on two addresses that reach two container ports is two rows', () => {
  const at = (ip: string, to: number) => ({ ip, public_port: 20200, private_port: to, type: 'tcp' });
  const rows = portsOf({ id: 's', name: 's' } as never, [
    { name: 'a', state: 'running', labels: {}, ports: [at('127.0.0.1', 80), at('127.0.0.2', 81), at('0.0.0.0', 80)] } as never,
  ]);
  assert.deepEqual(rows.map((r) => [r.host_ips, r.container_port, r.conflicts_with]), [[['127.0.0.1', '0.0.0.0'], 80, []], [['127.0.0.2'], 81, []]]); // prettier-ignore
});

test('an unhealthy container is restarted, but never the one Vigil runs in', () => {
  const server = { id: `${P}s`, config: { autoheal: true, autoheal_after_s: 1, autoheal_max_per_hour: 3 } } as never;
  const sick = (id: string, self?: true) => ({ id, name: id, state: 'running', health: 'unhealthy', labels: {}, ports: [], self }) as never;
  const list = [sick('app'), sick('vigil', true)];
  dueForRestart(server, list, 1000);
  assert.deepEqual(dueForRestart(server, list, 5000).map((x) => x.container.name), ['app']); // prettier-ignore
});

test('an image is pulled with a registry password of any characters', { timeout: 120_000 }, async () => {
  ensure('registry:2');
  const dir = mkdtempSync(join(tmpdir(), 'vigil-dx-'));
  try {
    const password = 'a~~~???b~?~?~?x';
    const port = runPort(27_310);
    // u and that password, as `htpasswd -nbB` writes them (written out: the tool is not on every machine)
    const auth = Buffer.from('u:$2y$05$TVgi4uiEpZJ94lNY9M1R3.zhdbOIlIQjx6Xi.gNKR3Ts0ecYS/m/C\n').toString('base64');
    const env = ['REGISTRY_AUTH=htpasswd', 'REGISTRY_AUTH_HTPASSWD_REALM=r', 'REGISTRY_AUTH_HTPASSWD_PATH=/tmp/h'].flatMap((e) => [
      '-e',
      e,
    ]);
    dind(
      ...['run', '-d', '--name', `${P}reg`, '-p', `127.0.0.1:${port}:5000`, ...env, '--entrypoint', 'sh', 'registry:2'],
      '-c',
      `echo ${auth} | base64 -d > /tmp/h; exec registry serve $(ls /etc/docker/registry/config.yml /etc/distribution/config.yml 2>/dev/null | head -1)`,
    );
    const image = `127.0.0.1:${port}/${P}img:1`;
    const cli = (...a: string[]) =>
      execFileSync('docker', ['-H', DIND, ...a], {
        env: { ...process.env, DOCKER_CONFIG: dir },
        input: password,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    await until('the registry', () => {
      try {
        return cli('login', `127.0.0.1:${port}`, '-u', 'u', '--password-stdin');
      } catch {
        return '';
      }
    });
    cli('tag', BOX, image);
    cli('push', image);
    cli('rmi', image);
    await v.write('CreateRegistryAccount', { account: { domain: `127.0.0.1:${port}`, username: 'u', token: password } });
    const u = await v.run('PullImage', { ...S, image, account: 'u' });
    assert.ok(u.success, v.logsOf(u));
    tryDind('rmi', image);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a global service placed on no node wants no task: the swarm is healthy', { timeout: 60_000 }, async (t) => {
  if (!ensureSwarmManager()) return t.skip('the dind is no swarm manager');
  const sw = await v.write<any>('CreateSwarm', { name: `${P}glob`, config: { server_ids: ['local'] } });
  dind(
    'service',
    'create',
    '-d',
    '--name',
    `${P}nowhere`,
    '--mode',
    'global',
    '--constraint',
    'node.labels.vigil-none==yes',
    BOX,
    'sleep',
    '3600',
  );
  await sleep(3000);
  const s = (await v.read<any[]>('ListSwarmServices', { swarm: sw.id })).find((x) => x.name === `${P}nowhere`);
  assert.deepEqual([s.mode, s.replicas_running, s.replicas_desired], ['global', 0, 0]);
  dind('service', 'rm', `${P}nowhere`);
});

test(
  'rotating a config: a service that does not take the new data keeps the old; a rollback always has something to go back to',
  { timeout: 300_000 },
  async (t) => {
    if (!ensureSwarmManager()) return t.skip('the dind is no swarm manager');
    const sw = await v.write<any>('CreateSwarm', { name: `${P}rot`, config: { server_ids: ['local'] } });
    // a name as long as they get: the copy beside it still fits
    const config = P + 'c'.repeat(64 - P.length);
    const svc = `${P}rot`;
    const rotate = (data: string) => v.run('RotateSwarmConfig', { swarm: sw.id, config, data }, 280_000);
    await v.run('CreateSwarmConfig', { swarm: sw.id, name: config, data: 'good 1' });
    dind(
      ...[
        'service',
        'create',
        '-d',
        '--name',
        svc,
        '--config',
        `source=${config},target=/c`,
        '--update-failure-action',
        'rollback',
        '--update-monitor',
        '3s',
      ],
      ...['--stop-grace-period', '1s', '--restart-delay', '1s', BOX, 'sh', '-c', 'grep -q good /c || exit 1; exec sleep 3600'],
    );
    const reads = () => {
      const id = tryDind('ps', '-q', '--filter', `name=${svc}`).trim();
      return id && !id.includes('\n') ? tryDind('exec', id, 'cat', '/c').trim() : '';
    };
    const configs = () => dind('config', 'ls', '--format', '{{.Name}}', '--filter', `name=${P}`).trim().split('\n').sort();
    await until('the service', () => reads() === 'good 1');

    const bad = await rotate('broken');
    assert.equal(bad.success, false);
    assert.match(v.logsOf(bad), /did not take it[\s\S]*Every service uses \S+ as it was/);
    assert.match(v.logsOf(bad), /does not run with the new data, so \S+ keeps the data it had/);
    await until('the old data still', () => reads() === 'good 1');
    assert.deepEqual(configs(), [config]);

    const good = await rotate('good 2');
    assert.ok(good.success, v.logsOf(good));
    await until('the new data', () => reads() === 'good 2');
    assert.deepEqual(configs(), [config], 'the copy is gone');
    dind('service', 'rollback', '-d', svc);
    await sleep(6000);
    assert.equal(reads(), 'good 2', 'a rollback by hand finds what it goes back to');
    assert.doesNotMatch(dind('service', 'ps', '--no-trunc', '--format', '{{.Error}}', svc), /not found/);

    // what an agent before this left behind: a service that names a copy which is gone is put right by the next rotation
    dind('config', 'create', `${P}short-vigil-rotate-abc`, '/etc/hosts');
    dind('config', 'create', `${P}short`, '/etc/hosts');
    // (its data is not good: the swarm is not to roll that back while the rotation runs)
    dind(
      ...['service', 'update', '-d', '--update-failure-action', 'continue', '--config-rm', config],
      ...['--config-add', `source=${P}short-vigil-rotate-abc,target=/c`, svc],
    );
    const healed = await v.run('RotateSwarmConfig', { swarm: sw.id, config: `${P}short`, data: 'good 3' }, 280_000);
    assert.ok(healed.success, v.logsOf(healed));
    await until('the healed service', () => reads() === 'good 3');
    assert.deepEqual(configs(), [config, `${P}short`].sort());
  },
);
