/**
 * Key rotation end to end with the Go agent, in every way an agent is connected: Core's own (a child on a unix
 * socket), inbound (Core dials) and outbound (the agent dials). A server's key, every server's keys, and Core's own
 * key.
 */
import { fileURLToPath } from 'node:url';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { dial } from '@vigil/shared/node/handshake';
import { fingerprint, generateIdentity, identityFromPem, type Identity } from '@vigil/shared/node/keys';
import type { RpcPeer } from '@vigil/shared';
import { startLocalAgentProcess } from '../src/local-agent.ts';
import { startCore, agentBin, freePort } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
process.env.VIGIL_AGENT_BIN = agentBin();
const v = await startCore({});
const agents: { proc: ChildProcess; dir: string; out: () => string }[] = [];
const stops: (() => void)[] = [];
after(async () => {
  for (const s of stops) s();
  for (const a of agents) {
    a.proc.kill('SIGKILL');
    rmSync(a.dir, { recursive: true, force: true });
  }
  await v.stop();
});

function startAgent(env: Record<string, string>, dir = mkdtempSync(join(tmpdir(), 'p24-agent-'))) {
  let out = '';
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    // Docker off: these agents touch no Docker
    env: {
      ...process.env,
      VIGIL_ROOT_DIR: dir,
      VIGIL_PORT: '0',
      VIGIL_DOCKER: 'off',
      VIGIL_MSB_BIN: '/nonexistent/msb',
      MSB_HOME: join(dir, 'msb'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const a = { proc, dir, out: () => out };
  agents.push(a);
  return a;
}
async function until<T>(
  fn: () => Promise<T | undefined | false | null> | T | undefined | false | null,
  ms = 20_000,
  what: string | (() => string) = 'condition',
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    let r: T | undefined | false | null;
    try {
      r = await fn();
    } catch {}
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${typeof what === 'string' ? what : what()}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const servers = () => v.read<any[]>('ListServers');
const server = (name: string, state?: string) => async () =>
  (await servers()).find((s) => s.name === name && (!state || s.state === state));
const full = (name: string) => v.read<any>('GetServer', { server: name });
const coreKey = () => identityFromPem(readFileSync(join(v.dataDir, 'keys', 'core.pem'), 'utf8'));
const agentKey = (dir: string) => identityFromPem(readFileSync(join(dir, 'keys', 'agent.pem'), 'utf8')).pub;
const stats = async (name: string) => (await v.read<any>('GetServerStats', { server: name })).mem_total_gb > 0;
const open = (url: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
/** Does an agent that listens at `url` take a Core that holds this key? */
async function opens(url: string, key: Identity): Promise<string> {
  const ws = await open(url);
  ws.on('error', () => {});
  try {
    await dial(ws as never, key, { role: 'core', version: 't', trust: () => true, handlers: {} });
    return 'admitted';
  } catch (e) {
    return (e as Error).message;
  } finally {
    ws.close();
  }
}
/** Core's own agent: its socket (as it said when it last started to listen) and its process. */
const localSocket = () => `ws+unix://${[...v.output().matchAll(/Listening for Core on (\S+a\.sock)/g)].at(-1)![1]}:/`;
const localAgentPid = () =>
  Number(
    execFileSync('pgrep', ['-P', String(v.proc.pid), '-f', 'vigil-agent'], { encoding: 'utf8' })
      .trim()
      .split('\n')[0],
  );

let inbound: ReturnType<typeof startAgent>;
let outbound: ReturnType<typeof startAgent>;
let inPort = 0;

test("key rotation: a server's key rotates on an inbound, an outbound and Core's own agent, and each connects again with its new key", async () => {
  inPort = freePort();
  inbound = startAgent({ VIGIL_PORT: String(inPort), VIGIL_BIND: '127.0.0.1', VIGIL_CORE_PUBLIC_KEYS: coreKey().pub });
  await until(
    () => /Listening for Core/.test(inbound.out()),
    15_000,
    () => `the inbound agent to listen:\n${inbound.out()}`,
  );
  await v.write('CreateServer', { name: 'p24-in', config: { address: `ws://127.0.0.1:${inPort}` } });
  const key = await v.write<any>('CreateOnboardingKey', { name: 'p24-out', tags: [] });
  outbound = startAgent({
    VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
    VIGIL_CONNECT_AS: 'p24-out',
    VIGIL_ONBOARDING_KEY: key.key,
    VIGIL_CORE_PUBLIC_KEYS: coreKey().pub,
  });
  await until(server('p24-in', 'Ok'), 20_000, () => `p24-in:\n${inbound.out()}`);
  await until(server('p24-out', 'Ok'), 20_000, () => `p24-out:\n${outbound.out()}`);

  for (const [name, dir] of [
    ['p24-in', inbound.dir],
    ['p24-out', outbound.dir],
    ['local', join(v.dataDir, 'agent')],
  ] as const) {
    const before = agentKey(dir);
    const r = await v.write<any>('RotateServerKeys', { server: name });
    assert.notEqual(r.public_key, before, `${name}: the same key`);
    assert.equal(agentKey(dir), r.public_key, `${name}: the agent's key file is not the key Core pinned`);
    assert.equal((await full(name)).config.public_key, r.public_key);
    assert.equal(r.fingerprint, fingerprint(r.public_key));
    assert.ok(await stats(name), `${name} does not answer after its key rotated`);
  }
  // each agent, started again, proves the new key and is the same server
  inbound.proc.kill('SIGKILL');
  outbound.proc.kill('SIGKILL');
  process.kill(localAgentPid(), 'SIGKILL');
  await sleep(600);
  inbound = startAgent({ VIGIL_PORT: String(inPort), VIGIL_BIND: '127.0.0.1', VIGIL_CORE_PUBLIC_KEYS: coreKey().pub }, inbound.dir);
  outbound = startAgent(
    { VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`, VIGIL_CONNECT_AS: 'p24-out', VIGIL_CORE_PUBLIC_KEYS: coreKey().pub },
    outbound.dir,
  );
  for (const name of ['p24-in', 'p24-out', 'local']) {
    await until(
      async () => (await server(name, 'Ok')()) && (await stats(name)),
      40_000,
      () => `${name} to connect again with its new key:\n${v.output().slice(-800)}`,
    );
  }
  assert.equal((await servers()).length, 3, 'a rotated agent came back as another server');
  // an agent that holds p24-out's key of before is not p24-out (the rotation is settled: that key is nobody's)
  const all = await v.run('RotateAllServerKeys', {});
  assert.ok(all.success, v.logsOf(all));
  for (const name of ['p24-in', 'p24-out', 'local'])
    assert.match(v.logsOf(all), new RegExp(`\\[ok\\] ${name}: keys\\.rotate\\nNew key `), v.logsOf(all));
  for (const name of ['p24-in', 'p24-out', 'local']) assert.ok(await stats(name));
});

test("rotating Core's key: every agent, Core's own too, trusts the new key and no longer the old; each connects again after a restart", async () => {
  const old = coreKey();
  assert.equal(await opens(localSocket(), old), 'admitted', 'before the rotation the old key is Core, to its own agent');
  assert.equal(await opens(`ws://127.0.0.1:${inPort}`, old), 'admitted');
  const u = await v.run('RotateCoreKeys', {});
  assert.ok(u.success, v.logsOf(u));
  const now = coreKey();
  assert.notEqual(now.pub, old.pub);
  for (const name of ['local', 'p24-in', 'p24-out']) {
    assert.ok(
      u.logs.find((l: any) => l.stage === name && l.command === 'trust new core key')?.success,
      `${name} was not told the new key:\n${v.logsOf(u)}`,
    );
    const retired = u.logs.find((l: any) => l.stage === name && l.command === 'retire old core key');
    assert.ok(retired?.success, `${name} was not asked to forget Core's old key:\n${v.logsOf(u)}`);
    assert.match(retired.stdout, new RegExp(`No longer trusts the old key ${fingerprint(old.pub)}`));
  }
  // Core's own agent is told nothing about a setting a person cannot change
  assert.doesNotMatch(u.logs.find((l: any) => l.stage === 'local' && l.command === 'retire old core key').stdout, /VIGIL_CORE_PUBLIC_KEYS/);
  // whoever holds the old key (a copy of the data folder from before) is Core to nobody
  assert.match(await opens(localSocket(), old), /does not trust that Core key/, "Core's old key still opens Core's own agent");
  assert.match(await opens(`ws://127.0.0.1:${inPort}`, old), /does not trust that Core key/);
  assert.equal(await opens(`ws://127.0.0.1:${inPort}`, now), 'admitted');
  for (const name of ['local', 'p24-in', 'p24-out']) assert.ok(await stats(name), `${name} after Core's key rotated`);

  // every agent started again: each still trusts the new key (the remote ones from their trusted_core_keys, their
  // setting still naming the old one; Core's own is started with the new key) and Core connects with it
  inbound.proc.kill('SIGKILL');
  outbound.proc.kill('SIGKILL');
  process.kill(localAgentPid(), 'SIGKILL');
  await sleep(600);
  inbound = startAgent({ VIGIL_PORT: String(inPort), VIGIL_BIND: '127.0.0.1', VIGIL_CORE_PUBLIC_KEYS: old.pub }, inbound.dir);
  outbound = startAgent(
    { VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`, VIGIL_CONNECT_AS: 'p24-out', VIGIL_CORE_PUBLIC_KEYS: old.pub },
    outbound.dir,
  );
  for (const name of ['p24-in', 'p24-out', 'local']) {
    await until(
      async () => (await server(name, 'Ok')()) && (await stats(name)),
      40_000,
      () => `${name} to connect again after Core's key rotated:\n${v.output().slice(-800)}`,
    );
  }
  assert.match(await opens(localSocket(), old), /does not trust that Core key/, "Core's own agent, started again, takes Core's old key");
  assert.match(await opens(`ws://127.0.0.1:${inPort}`, old), /does not trust that Core key/);
  // Core dialled its own agent with the key it has now
  assert.ok(
    v
      .output()
      .split('\n')
      .some((l) => l.includes('Core connected') && l.includes(fingerprint(now.pub))),
    'Core did not dial its own agent with its new key',
  );
});

test("the key pinned on Core's own host is the one its agent proved, whatever a save or an unanswered switch left there", async () => {
  const real = agentKey(join(v.dataDir, 'agent'));
  const stray = generateIdentity().pub;
  await v.write('UpdateServerPublicKey', { server: 'local', public_key: stray });
  assert.equal((await full('local')).config.public_key, stray);
  process.kill(localAgentPid(), 'SIGKILL');
  await sleep(300);
  await until(async () => (await server('local', 'Ok')()) && (await stats('local')), 30_000, "Core's own agent to come back");
  assert.equal((await full('local')).config.public_key, real, "this host's record names a key its agent does not hold");
});

test("an own agent that was away when Core's key changed is started again with the new key (never left refusing Core)", async () => {
  // straight at local-agent.ts: Core's key changes while the connection is down, so the agent was never told
  const root = mkdtempSync(join(tmpdir(), 'p24-own-'));
  let me = generateIdentity();
  const next = generateIdentity();
  const seen: { peer: RpcPeer; ws: WebSocket }[] = [];
  let log = '';
  const a = startLocalAgentProcess({
    root,
    core: () => ({ identity: me, version: '1.0.0' }),
    onConnection: (c: { peer: RpcPeer; ws: WebSocket } | null) => {
      if (c) seen.push(c);
    },
    log: (l: string) => (log += `${l}\n`),
  } as never);
  stops.push(() => (a.stop(), rmSync(root, { recursive: true, force: true })));
  await until(
    () => seen.length === 1,
    15_000,
    () => `the first connection:\n${log}`,
  );
  me = next;
  seen[0]!.ws.terminate();
  await until(
    () => seen.length === 2,
    30_000,
    () => `Core to reach its own agent with its new key:\n${log}`,
  );
  assert.match(log, /started with Core's previous key: starting it again with the new one/);
  assert.ok((await seen[1]!.peer.call('agent.version', {})).version);
  assert.ok(log.split('\n').some((l) => l.includes('Core connected') && l.includes(fingerprint(next.pub))));
});
