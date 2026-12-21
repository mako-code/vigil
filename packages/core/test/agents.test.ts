/**
 * Real agents connecting to a real Core: outbound with an onboarding key (Core's key pinned on the agent),
 * inbound by address (the agent's key pinned on Core at first contact), a stranger refused, and a deploy
 * routed to the remote agent.
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, agentBin } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const v = await startCore({ port: 9202 });
const agents: { proc: ChildProcess; dir: string; out: () => string }[] = [];
after(async () => {
  for (const a of agents) {
    a.proc.kill('SIGTERM');
    rmSync(a.dir, { recursive: true, force: true });
  }
  await v.stop();
});

function startAgent(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-agent-'));
  let out = '';
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: { ...process.env, DOCKER_HOST: DIND, VIGIL_ROOT_DIR: dir, VIGIL_PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const a = { proc, dir, out: () => out };
  agents.push(a);
  return a;
}

async function until<T>(fn: () => Promise<T | undefined | false>, ms = 20_000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

test('an outbound agent connects with an onboarding key and runs a deploy', async () => {
  const core = await v.read('GetCoreInfo');
  const key = await v.write('CreateOnboardingKey', { name: 'test', tags: [] });
  const a = startAgent({
    VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
    VIGIL_ONBOARDING_KEY: key.key,
    VIGIL_CONNECT_AS: 'edge-1',
    VIGIL_CORE_PUBLIC_KEYS: core.public_key,
  });
  const server = await until(
    async () => (await v.read<any[]>('ListServers')).find((s) => s.name === 'edge-1' && s.state === 'Ok'),
    20_000,
    `edge-1 to connect:\n${a.out()}`,
  );
  assert.equal(server.info.connection, 'outbound');
  const s = await v.write('CreateApp', {
    name: `t-agents-${RUN}-edge`,
    config: { server_id: 'edge-1', compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n' },
  });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  // it ran in the remote agent's own root, not Core's
  assert.ok(u.logs.some((l: any) => l.stage === 'Compose up'));
  assert.ok((await v.run('DestroyApp', { app: s.id })).success);
});

test('an agent refuses a Core whose key it was not given', async () => {
  const key = await v.write('CreateOnboardingKey', { name: 'test-2' });
  const a = startAgent({
    VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
    VIGIL_ONBOARDING_KEY: key.key,
    VIGIL_CONNECT_AS: 'wary',
    VIGIL_CORE_PUBLIC_KEYS: 'MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  });
  await new Promise((r) => setTimeout(r, 4000));
  const servers = await v.read<any[]>('ListServers');
  assert.ok(!servers.some((s) => s.name === 'wary' && s.state === 'Ok'), `the agent connected to a Core it does not trust:\n${a.out()}`);
});

test('an unknown agent without an onboarding key is refused', async () => {
  const a = startAgent({ VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`, VIGIL_CONNECT_AS: 'stranger' });
  await new Promise((r) => setTimeout(r, 3000));
  const servers = await v.read<any[]>('ListServers');
  assert.ok(!servers.some((s) => s.name === 'stranger'), 'a stranger was admitted');
  assert.match(a.out(), /refused|Rejected|Unknown agent key/i);
});

test('an inbound agent is dialled by address and its key pinned', async () => {
  const core = await v.read('GetCoreInfo');
  startAgent({ VIGIL_PORT: '18321', VIGIL_BIND: '127.0.0.1', VIGIL_CORE_PUBLIC_KEYS: core.public_key });
  await new Promise((r) => setTimeout(r, 800));
  await v.write('CreateServer', { name: 'inbound-1', config: { address: 'ws://127.0.0.1:18321' } });
  const s = await until(
    async () => (await v.read<any[]>('ListServers')).find((x) => x.name === 'inbound-1' && x.state === 'Ok'),
    20_000,
    'inbound-1 to connect',
  );
  assert.equal(s.info.connection, 'inbound');
  assert.ok(s.info.fingerprint, 'the key was pinned');
  const bound = await v.write('BindServerKey', { server: s.id });
  assert.equal(bound.fingerprint, s.info.fingerprint);
  assert.equal((await v.read('GetServer', { server: s.id })).info.key_bound_by_admin, true);
  const stats = await v.read('GetServerStats', { server: 'inbound-1' });
  assert.ok(stats.mem_total_gb > 0);
});

test('a dropped connection comes back by itself: Core dials an inbound agent again, an outbound agent dials Core again', async (t) => {
  const core = await v.read('GetCoreInfo');
  // inbound: the agent restarts (same key, same port); Core's dialer must reconnect without anyone touching it
  const dir = mkdtempSync(join(tmpdir(), 'vigil-agent-keep-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { VIGIL_PORT: '18322', VIGIL_BIND: '127.0.0.1', VIGIL_CORE_PUBLIC_KEYS: core.public_key, VIGIL_ROOT_DIR: dir };
  let a = startAgent(env);
  await new Promise((r) => setTimeout(r, 800));
  await v.write('CreateServer', { name: 'inbound-2', config: { address: 'ws://127.0.0.1:18322' } });
  const stateOf = async (name: string) => (await v.read<any[]>('ListServers')).find((x) => x.name === name)?.state;
  await until(async () => (await stateOf('inbound-2')) === 'Ok', 20_000, 'inbound-2 to connect');
  a.proc.kill('SIGTERM');
  await until(async () => (await stateOf('inbound-2')) !== 'Ok', 20_000, 'inbound-2 to drop');
  // its card says when it was last seen: the moment the connection was lost
  const away = (await v.read<any[]>('ListServers')).find((x) => x.name === 'inbound-2');
  assert.ok(typeof away.info.last_seen === 'number' && Date.now() - away.info.last_seen < 30_000, `last seen: ${away.info.last_seen}`);
  a = startAgent(env);
  await until(async () => (await stateOf('inbound-2')) === 'Ok', 30_000, `Core to dial inbound-2 again:\n${a.out()}`);

  // outbound: Core drops the agent (the server is disabled), then takes it back; the agent must dial again by itself
  const key = await v.write('CreateOnboardingKey', { name: 'test-redial', tags: [] });
  const o = startAgent({
    VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
    VIGIL_ONBOARDING_KEY: key.key,
    VIGIL_CONNECT_AS: 'edge-redial',
    VIGIL_CORE_PUBLIC_KEYS: core.public_key,
  });
  await until(async () => (await stateOf('edge-redial')) === 'Ok', 20_000, `edge-redial to connect:\n${o.out()}`);
  await v.write('UpdateServer', { server: 'edge-redial', config: { enabled: false } });
  await until(async () => (await stateOf('edge-redial')) !== 'Ok', 20_000, 'edge-redial to drop');
  await v.write('UpdateServer', { server: 'edge-redial', config: { enabled: true } });
  await until(async () => (await stateOf('edge-redial')) === 'Ok', 40_000, `edge-redial to dial Core again:\n${o.out()}`);
});
