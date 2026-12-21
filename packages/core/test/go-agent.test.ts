/**
 * The Go agent (agent/) against a real Core: built here, started as an inbound agent Core dials
 * and as an outbound one that enrols with an onboarding key, with Docker on (the dind, containers of this file's own
 * prefix) and with VIGIL_DOCKER=off. Core connects, its monitor lists the agent's containers, it reads stats and
 * system info, and with Docker off it is told so. Skipped when there is no Go toolchain.
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, testPort, type Vigil } from './helpers.ts';
import { ensure } from './images.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PREFIX = `goa-${RUN}`;
const hasGo = (() => {
  try {
    execFileSync('go', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const dind = (...args: string[]) => execFileSync('docker', ['-H', DIND, ...args], { encoding: 'utf8' }).trim();

let v: Vigil;
let bin = '';
let core = '';
const work = mkdtempSync(join(tmpdir(), 'go-agent-'));
const agents: { proc: ChildProcess; out: () => string }[] = [];

before(async () => {
  if (!hasGo) return;
  bin = join(work, 'vigil-agent');
  execFileSync('go', ['build', '-o', bin, './cmd/vigil-agent'], { cwd: join(ROOT, 'agent'), stdio: 'inherit' });
  v = await startCore({});
  core = (await v.read<{ public_key: string }>('GetCoreInfo')).public_key;
  ensure('busybox:1.37');
  try {
    dind('rm', '-f', `${PREFIX}-c1`);
  } catch {}
  dind('run', '-d', '--name', `${PREFIX}-c1`, '--label', `vigil.test=${PREFIX}`, 'busybox:1.37', 'sleep', '600');
});
after(async () => {
  for (const a of agents) a.proc.kill('SIGKILL');
  try {
    dind('rm', '-f', `${PREFIX}-c1`);
  } catch {}
  await v?.stop();
  rmSync(work, { recursive: true, force: true });
});

function startAgent(name: string, env: Record<string, string>) {
  let out = '';
  const proc = spawn(bin, [], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: join(work, name),
      VIGIL_PING_SECONDS: '2',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const a = { proc, out: () => out };
  agents.push(a);
  return a;
}
async function until<T>(fn: () => Promise<T | undefined | false | null>, ms: number, what: () => string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what()}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
const server = (name: string) => async () => (await v.read<any[]>('ListServers')).find((s) => s.name === name && s.state === 'Ok');

/** what every connected Go agent must give Core: stats, system info, and its containers (or Docker off) */
async function proves(name: string, docker: boolean, a: { out: () => string }) {
  const stats = await v.read<any>('GetServerStats', { server: name });
  assert.ok(stats.mem_total_gb > 0, `stats: ${JSON.stringify(stats).slice(0, 200)}`);
  assert.ok(Array.isArray(stats.disks) && stats.disks.length > 0, 'disks');
  const info = await v.read<any>('GetServerSystem', { server: name });
  assert.equal(info.docker, docker, JSON.stringify(info));
  assert.ok(info.logical_core_count > 0 && info.total_mem_gb > 0, JSON.stringify(info));
  const s = await server(name)();
  assert.equal(s.info.docker, docker ? undefined : false);
  assert.match(String(s.info.version), /^\d+\.\d+\.\d+/);
  if (docker) {
    assert.ok(info.docker_version, 'the engine version');
    // Core's monitor asks the agent for docker.containers on its own: the dind's container of this file shows up
    const c = await until(
      async () => (await v.read<any[]>('ListContainers', { server: name })).find((x) => x.name === `${PREFIX}-c1`),
      20_000,
      () => `${PREFIX}-c1 on ${name}:\n${a.out()}`,
    );
    assert.equal(c.state, 'running');
    assert.equal(c.image, 'busybox:1.37');
    assert.equal(c.labels['vigil.test'], PREFIX);
  } else {
    assert.deepEqual(await v.read<any[]>('ListContainers', { server: name }), []);
    // a Docker read Core passes straight to the agent is refused with docker_off, in words
    await assert.rejects(v.read('InspectNetwork', { server: name, network: 'bridge' }), /Docker is off|docker/i);
  }
}

for (const docker of [true, false]) {
  const tag = docker ? 'docker' : 'nodocker';
  test(
    `the Go agent, inbound (Core dials it), Docker ${docker ? 'on' : 'off'}: Core connects, lists, reads stats`,
    { skip: !hasGo && 'no Go toolchain' },
    async () => {
      const name = `${PREFIX}-in-${tag}`;
      const port = testPort(0);
      const a = startAgent(name, {
        VIGIL_PORT: String(port),
        VIGIL_BIND: '127.0.0.1',
        VIGIL_CORE_PUBLIC_KEYS: core,
        VIGIL_DOCKER: docker ? 'on' : 'off',
      });
      await until(
        async () => /Listening for Core/.test(a.out()),
        15_000,
        () => `the agent to listen:\n${a.out()}`,
      );
      await v.write('CreateServer', { name, config: { address: `ws://127.0.0.1:${port}` } });
      const s = await until(server(name), 20_000, () => `${name} to connect:\n${a.out()}`);
      assert.equal(s.info.connection, 'inbound');
      await proves(name, docker, a);
      assert.match(a.out(), /Core connected from 127\.0\.0\.1/);
      await v.write('DeleteServer', { server: name }).catch(() => {});
    },
  );

  test(
    `the Go agent, outbound (it dials Core and enrols sealed), Docker ${docker ? 'on' : 'off'}: Core admits it, lists, reads stats`,
    { skip: !hasGo && 'no Go toolchain' },
    async () => {
      const name = `${PREFIX}-out-${tag}`;
      const key = await v.write<any>('CreateOnboardingKey', { name, tags: [] });
      const a = startAgent(name, {
        VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
        VIGIL_ONBOARDING_KEY: key.key,
        VIGIL_CONNECT_AS: name,
        VIGIL_CORE_PUBLIC_KEYS: core,
        VIGIL_PORT: '0',
        VIGIL_DOCKER: docker ? 'on' : 'off',
      });
      const s = await until(server(name), 25_000, () => `${name} to connect:\n${a.out()}\n${v.output().slice(-800)}`);
      assert.equal(s.info.connection, 'outbound');
      assert.match(a.out(), new RegExp(`Connected to Core at .* as ${name}`));
      assert.ok(!a.out().includes(String(key.key).split('.')[1]), "the onboarding key is in the agent's log");
      await proves(name, docker, a);
      // the agent reconnects by its key alone once Core knows it: restarted without the onboarding key
      a.proc.kill('SIGTERM');
      await until(
        async () => (a.proc.exitCode !== null ? true : undefined),
        10_000,
        () => 'the agent to stop on SIGTERM',
      );
      assert.equal(a.proc.exitCode, 0, a.out());
      const b = startAgent(name, {
        VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
        VIGIL_CONNECT_AS: name,
        VIGIL_CORE_PUBLIC_KEYS: core,
        VIGIL_PORT: '0',
        VIGIL_DOCKER: docker ? 'on' : 'off',
      });
      await until(
        async () => /Connected to Core at/.test(b.out()),
        25_000,
        () => `${name} to connect again:\n${b.out()}`,
      );
      await until(server(name), 20_000, () => `${name} to be Ok again`);
      assert.ok((await v.read<any>('GetServerStats', { server: name })).mem_total_gb > 0);
    },
  );
}

test(
  'the Go agent refuses a Core it does not trust, and a wrong onboarding key is refused in words',
  { skip: !hasGo && 'no Go toolchain' },
  async () => {
    const port = testPort(0);
    // a real Ed25519 key that is not this Core's (the vectors' stranger)
    const other = 'MCowBQYDK2VwAyEA+MSQi7y3aa4eOoZKHQydGXHUS2uJMheH0vZxpGWCJMY=';
    const a = startAgent(`${PREFIX}-untrusted`, {
      VIGIL_PORT: String(port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_CORE_PUBLIC_KEYS: other,
      VIGIL_DOCKER: 'off',
    });
    await until(
      async () => /Listening for Core/.test(a.out()),
      15_000,
      () => a.out(),
    );
    await v.write('CreateServer', { name: `${PREFIX}-untrusted`, config: { address: `ws://127.0.0.1:${port}` } });
    await until(
      async () => /Refused a connection: This agent does not trust that Core key/.test(a.out()),
      15_000,
      () => a.out(),
    );
    const s = (await v.read<any[]>('ListServers')).find((x) => x.name === `${PREFIX}-untrusted`);
    assert.notEqual(s.state, 'Ok');
    await v.write('DeleteServer', { server: `${PREFIX}-untrusted` }).catch(() => {});
    const key = await v.write<any>('CreateOnboardingKey', { name: `${PREFIX}-wrong`, tags: [] });
    const b = startAgent(`${PREFIX}-wrong`, {
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
      VIGIL_ONBOARDING_KEY: `${String(key.key).split('.')[0]}.wrong`,
      VIGIL_CONNECT_AS: `${PREFIX}-wrong`,
      VIGIL_CORE_PUBLIC_KEYS: core,
      VIGIL_PORT: '0',
      VIGIL_DOCKER: 'off',
    });
    await until(
      async () => /Core refused: Rejected: The onboarding key is not valid/.test(b.out()),
      15_000,
      () => b.out(),
    );
    assert.equal(
      (await v.read<any[]>('ListServers')).find((x) => x.name === `${PREFIX}-wrong`),
      undefined,
    );
  },
);
