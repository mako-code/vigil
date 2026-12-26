/**
 * A real Core and real agents: an agent that stops answering is shown as unreachable within three ping intervals and
 * comes back by itself, the fingerprints Core shows, an admitted agent's oversized answers, and what Core refuses at
 * the door: another protocol, a key in a hello.
 *
 * Agents run with VIGIL_DOCKER=off on loopback and temp roots; nothing is made on the dind.
 *
 *   node --test packages/core/test/agent-liveness-and-protocol.test.ts
 */
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { dial } from '@vigil/shared/node/handshake';
import { generateIdentity, importPub, nonce } from '@vigil/shared/node/keys';
import { startCore, agentBin } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// Keep unrelated monitor RPCs off the fake agents. Only the test should ask for oversized stats.
// pings every second: the bound under test is three intervals, whatever the interval
const v = await startCore({ env: { VIGIL_PING_SECONDS: '1', VIGIL_MONITORING_INTERVAL_S: '3600' } });
const agents: { proc: ChildProcess; dir: string; out: () => string }[] = [];
const closers: (() => void)[] = [];
after(async () => {
  for (const c of closers) c();
  for (const a of agents) {
    a.proc.kill('SIGKILL');
    rmSync(a.dir, { recursive: true, force: true });
  }
  await v.stop();
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
function startAgent(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'p23-agent-'));
  let out = '';
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      VIGIL_ROOT_DIR: dir,
      VIGIL_PORT: '0',
      VIGIL_DOCKER: 'off',
      VIGIL_MSB_BIN: '/nonexistent/msb',
      MSB_HOME: join(dir, 'msb'),
      VIGIL_PING_SECONDS: '1',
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
  fn: () => Promise<T | undefined | false | null>,
  ms: number,
  what: string | (() => string),
): Promise<{ value: T; took: number }> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return { value: r, took: Date.now() - t0 };
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${typeof what === 'string' ? what : what()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const server = (name: string, state?: (s: string) => boolean) => async () =>
  (await v.read<any[]>('ListServers')).find((s) => s.name === name && (!state || state(s.state)));
const alive = async () => (await v.read<any>('GetCoreInfo')).public_key as string;
const open = (url: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('error', () => {});
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
const FP = /^([0-9a-f]{4}:){7}[0-9a-f]{4}$/;
const sha = (pub: string) =>
  createHash('sha256')
    .update(Buffer.from(importPub(pub).export({ format: 'jwk' }).x!, 'base64url'))
    .digest('hex')
    .slice(0, 32)
    .match(/.{4}/g)!
    .join(':');

/** a path that can go dead without closing: bytes stop both ways, with no FIN and no RST (a pulled cable, a NAT that forgot) */
async function deadablePath(to: number) {
  const port = await freePort();
  const state = { frozen: false };
  const socks: net.Socket[] = [];
  const relay = net
    .createServer((down) => {
      const up = net.connect(to, '127.0.0.1');
      // a connection made while the path is dead goes nowhere either
      const dead = state.frozen;
      down.on('data', (d) => !state.frozen && !dead && up.write(d));
      up.on('data', (d) => !state.frozen && !dead && down.write(d));
      down.on('error', () => {});
      up.on('error', () => {});
      // a dead path carries no close either: one end giving up is never seen at the other
      down.on('close', () => !state.frozen && !dead && up.destroy());
      up.on('close', () => !state.frozen && !dead && down.destroy());
      socks.push(down, up);
    })
    .listen(port, '127.0.0.1');
  closers.push(() => {
    relay.close();
    for (const s of socks) s.destroy();
  });
  return { port, state };
}

test('Core sends a single ping per interval to newly enrolled and returning agents', async () => {
  const core = await alive();
  const { key } = await v.write<{ key: string }>('CreateOnboardingKey', { name: 'heartbeat', tags: [] });
  const me = generateIdentity();
  for (const onboarding_key of [key, undefined]) {
    const ws = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
    try {
      let pings = 0;
      ws.on('ping', () => pings++);
      await dial(ws as never, me, {
        role: 'agent',
        version: '1.0.0',
        name: 'heartbeat',
        onboarding_key,
        trust: (pub) => pub === core,
        handlers: { 'system.info': () => ({}) },
      });
      const phase = onboarding_key ? 'after enrollment' : 'on reconnect';
      await until(
        async () => pings > 0,
        5000,
        () => `the first ping ${phase} (socket state ${ws.readyState})`,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(pings, 1, phase);
    } finally {
      if (ws.readyState !== WebSocket.CLOSED) {
        const closed = once(ws, 'close', { signal: AbortSignal.timeout(5000) });
        ws.close();
        await closed;
      }
    }
    // A returning agent has disconnected first. Don't race the previous connection's teardown.
    if (onboarding_key)
      await until(
        async () => (await v.read<any>('GetServerState', { server: 'heartbeat' })).connected === false,
        5000,
        'Core to record the disconnect',
      );
  }
});

test('a server whose agent stopped answering (half-open) is shown as unreachable within three ping intervals, and comes back by itself', async () => {
  const core = await alive();
  const key = await v.write<any>('CreateOnboardingKey', { name: 'p23-m2', tags: [] });
  const path = await deadablePath(v.port);
  const a = startAgent({
    VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${path.port}`,
    VIGIL_ONBOARDING_KEY: key.key,
    VIGIL_CONNECT_AS: 'p23-m2',
    VIGIL_CORE_PUBLIC_KEYS: core,
  });
  await until(
    server('p23-m2', (s) => s === 'Ok'),
    20_000,
    () => `p23-m2 to connect:\n${a.out()}`,
  );
  // answered pings keep it: several intervals on it is still Ok
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal((await server('p23-m2')())!.state, 'Ok');
  path.state.frozen = true;
  // nothing closed: only pings that go unanswered say so
  const gone = await until(
    server('p23-m2', (s) => s !== 'Ok'),
    8000,
    () => `Core to notice the dead connection (it still shows ${JSON.stringify(v.read('ListServers'))})`,
  );
  assert.ok(gone.took <= 4800, `noticed after ${gone.took} ms with 1 s pings: three intervals at most`);
  assert.equal(gone.value.state, 'NotOk');
  const conn = await v.read<any>('GetServerState', { server: 'p23-m2' });
  assert.equal(conn.connected, false);
  assert.match(String(conn.error ?? ''), /The agent has not answered for \d+ s/, JSON.stringify(conn));
  // the agent's end goes too (its own pings, or the close Core's end made), and it dials again; the path heals, and
  // the server is back with nobody touching it
  await until(
    async () => /Core has not answered for \d+ s|Lost Core; reconnecting/.test(a.out()),
    8000,
    () => `the agent to notice:\n${a.out().slice(-400)}`,
  );
  path.state.frozen = false;
  await until(
    server('p23-m2', (s) => s === 'Ok'),
    45_000,
    () => `p23-m2 to come back:\n${a.out().slice(-600)}`,
  );
  assert.ok((await v.read<any>('GetServerStats', { server: 'p23-m2' })).mem_total_gb > 0);
});

test("every fingerprint Core shows is the SHA-256 one: Core's own, a server's, and the name a new server is given", async () => {
  const info = await v.read<any>('GetCoreInfo');
  assert.match(info.fingerprint, FP, `Core's fingerprint is ${info.fingerprint}`);
  assert.equal(info.fingerprint, sha(info.public_key));
  const s = await until(server('p23-m2'), 5000, 'the server');
  assert.match(s.value.info.fingerprint, FP);
  const full = await v.read<any>('GetServer', { server: 'p23-m2' });
  assert.equal(s.value.info.fingerprint, sha(full.config.public_key));
  // an agent that gives no name is named after its fingerprint's first eight digits
  const key = await v.write<any>('CreateOnboardingKey', { name: 'p23-l1', tags: [] });
  const me = generateIdentity();
  const ws = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
  const session = await dial(ws as never, me, {
    role: 'agent',
    version: '1.0.0',
    onboarding_key: key.key,
    trust: (pub) => pub === info.public_key,
    handlers: { 'system.info': () => ({}) },
  });
  assert.equal(session.ready.server_id, `server-${sha(me.pub).replace(/:/g, '').slice(0, 8)}`);
  ws.close();
});

test("an admitted agent's oversized answer is dropped and its call fails in words; a frame over what any waiting call may take ends the connection; Core lives", async () => {
  const core = await alive();
  const key = await v.write<any>('CreateOnboardingKey', { name: 'p23-m3', tags: [] });
  const ws = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
  let closed = false;
  ws.on('close', () => (closed = true));
  let stats: () => unknown = () => ({ junk: 'x'.repeat(9 * 1024 * 1024) });
  await dial(ws as never, generateIdentity(), {
    role: 'agent',
    version: '1.0.0',
    name: 'p23-m3-agent',
    onboarding_key: key.key,
    trust: (pub) => pub === core,
    handlers: { 'system.info': () => ({}), 'system.stats': () => stats() },
  });
  await until(server('p23-m3-agent'), 10_000, 'the server');
  // 9 MiB to a call that answers in a kilobyte
  await assert.rejects(
    v.read('GetServerStats', { server: 'p23-m3-agent' }),
    /The agent's answer to system\.stats is 9\.0 MiB, more than the 8\.0 MiB that call may take/,
  );
  assert.equal(closed, false);
  // 20 MiB while no call that may take it is waiting: the socket itself refuses it
  stats = () => ({ junk: 'x'.repeat(20 * 1024 * 1024) });
  await assert.rejects(v.read('GetServerStats', { server: 'p23-m3-agent' }));
  await until(async () => closed, 5000, 'the connection to end');
  assert.ok(await alive(), `Core ended:\n${v.output().slice(-500)}`);
});

test('Core speaks one protocol only and reads no onboarding key from a hello: both are refused in words before anything is signed', async () => {
  const eph = () => generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const key = await v.write<any>('CreateOnboardingKey', { name: 'p23-i1', tags: [] });
  const say = async (hello: object) => {
    const ws = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
    const got = new Promise<any>((resolve) => {
      ws.once('message', (d) => resolve(JSON.parse(String(d))));
      ws.once('close', () => resolve({ t: 'closed' }));
    });
    ws.send(JSON.stringify(hello));
    const f = await got;
    ws.close();
    return f;
  };
  const base = () => ({
    t: 'hello',
    role: 'agent',
    pub: generateIdentity().pub,
    nonce: nonce(),
    eph: eph(),
    version: '0.1.0',
    name: 'p23-i1-agent',
  });
  const old = await say({ ...base(), protocol: 3, onboarding_key: key.key });
  assert.equal(old.t, 'reject');
  assert.match(old.reason, /The agent speaks protocol 3; this side speaks protocol 4 only: upgrade this agent to Core's version/);
  const clear = await say({ ...base(), protocol: 4, onboarding_key: key.key });
  assert.deepEqual(clear, { t: 'reject', reason: 'Malformed hello' });
  assert.equal(await server('p23-i1-agent')(), undefined, 'a key sent in clear onboarded a server');
});
