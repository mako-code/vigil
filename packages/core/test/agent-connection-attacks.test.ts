/**
 * Attacks on agent connections, with a real Core and real agents: frames that are not WebSocket, Core's key rotation
 * retiring the old key, an onboarding key that is never sent in clear, sockets that have proven nothing, a connected
 * agent's frames, and what an agent says of itself.
 */
import { fileURLToPath } from 'node:url';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { dial } from '@vigil/shared/node/handshake';
import { generateIdentity, identityFromPem } from '@vigil/shared/node/keys';
import { startCore, agentBin } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const v = await startCore({});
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
function startAgent(env: Record<string, string>, dir = mkdtempSync(join(tmpdir(), 'p20-agent-'))) {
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
  fn: () => Promise<T | undefined | false | null>,
  ms = 20_000,
  what: string | (() => string) = 'condition',
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${typeof what === 'string' ? what : what()}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
const server = (name: string, state?: string) => async () =>
  (await v.read<any[]>('ListServers')).find((s) => s.name === name && (!state || s.state === state));
const alive = async () => (await v.read('GetCoreInfo')).public_key as string;
const upgrade = (path: string, extra = '') =>
  new Promise<{ sock: net.Socket; head: string }>((resolve, reject) => {
    const sock = net.connect(v.port, '127.0.0.1');
    let head = '';
    sock.on('error', reject);
    sock.on('data', (d) => {
      head += d.toString('latin1');
      if (head.includes('\r\n\r\n')) resolve({ sock, head });
    });
    sock.on('close', () => resolve({ sock, head }));
    sock.write(
      `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${v.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`,
    );
  });
const open = (url: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });

test('a frame that is not WebSocket does not end Core: from a stranger at /agent/ws, from a signed-in browser at /ws', async () => {
  const a = await upgrade('/agent/ws');
  assert.match(a.head, /^HTTP\/1\.1 101/);
  a.sock.write(Buffer.from([0xf1, 0x00]));
  await new Promise((r) => setTimeout(r, 800));
  a.sock.destroy();
  assert.ok(await alive(), `Core ended:\n${v.output().slice(-500)}`);
  const b = await upgrade('/ws', `Cookie: ${v.cookie}\r\nOrigin: http://127.0.0.1:${v.port}\r\n`);
  assert.match(b.head, /^HTTP\/1\.1 101/, b.head.slice(0, 60));
  b.sock.write(Buffer.from([0xf1, 0x00]));
  await new Promise((r) => setTimeout(r, 800));
  b.sock.destroy();
  assert.ok(await alive(), `Core ended:\n${v.output().slice(-500)}`);
});

test('an agent onboards over plain ws:// without its onboarding key ever crossing the wire in clear', async () => {
  const core = await alive();
  const key = await v.write('CreateOnboardingKey', { name: 'p20-m1', tags: [] });
  const secret = String(key.key).split('.')[1];
  // someone on the path: a relay that reads every frame both ways
  const seen: string[] = [];
  const port = await freePort();
  const relay = new WebSocketServer({ port, host: '127.0.0.1' });
  closers.push(() => relay.close());
  relay.on('connection', (down) => {
    const up = new WebSocket(`ws://127.0.0.1:${v.port}/agent/ws`);
    const early: string[] = [];
    down.on('message', (d) => {
      seen.push(String(d));
      up.readyState === WebSocket.OPEN ? up.send(String(d)) : early.push(String(d));
    });
    up.on('open', () => early.forEach((d) => up.send(d)));
    up.on('message', (d) => (seen.push(String(d)), down.send(String(d))));
    up.on('close', () => down.close());
    down.on('close', () => up.close());
    up.on('error', () => {});
    down.on('error', () => {});
  });
  const a = startAgent({
    VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${port}`,
    VIGIL_ONBOARDING_KEY: key.key,
    VIGIL_CONNECT_AS: 'p20-m1',
    VIGIL_CORE_PUBLIC_KEYS: core,
  });
  const s = await until(server('p20-m1', 'Ok'), 20_000, () => `p20-m1 to connect:\n${a.out()}`);
  assert.equal(s.info.connection, 'outbound');
  assert.ok((await v.read('GetServerStats', { server: 'p20-m1' })).mem_total_gb > 0, 'the channel works after enrolment');
  assert.ok(seen.length >= 4);
  for (const f of seen) assert.ok(!f.includes(secret) && !f.includes(key.key), `the onboarding key crossed in clear: ${f.slice(0, 100)}`);
  assert.match(a.out(), /Connected to Core at .* as p20-m1/);
  // and a wrong key is refused in words, over the same sealed path
  const b = startAgent({
    VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
    VIGIL_ONBOARDING_KEY: `${String(key.key).split('.')[0]}.wrong`,
    VIGIL_CONNECT_AS: 'p20-m1-wrong',
    VIGIL_CORE_PUBLIC_KEYS: core,
  });
  await until(
    async () => /Core refused: Rejected: The onboarding key is not valid/.test(b.out()),
    15_000,
    () => `the refusal:\n${b.out()}`,
  );
  assert.equal(await server('p20-m1-wrong')(), undefined);
});

test('what an agent says of itself is kept only when it reads like a version, and a hello with control characters is refused', async () => {
  const core = await alive();
  const key = await v.write('CreateOnboardingKey', { name: 'p20-l5', tags: [] });
  const odd = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
  await dial(odd as never, generateIdentity(), {
    role: 'agent',
    version: '<img src=x onerror=alert(1)>',
    name: 'p20-l5-agent',
    onboarding_key: key.key,
    trust: (pub) => pub === core,
    handlers: { 'system.info': () => ({}) },
  });
  const s = await until(server('p20-l5-agent'), 10_000, 'the server');
  assert.equal(s.info.version, undefined, `kept ${s.info.version}`);
  odd.close();
  const bad = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
  await assert.rejects(
    dial(bad as never, generateIdentity(), {
      role: 'agent',
      version: 't',
      name: 'p20-l5\nAgent admin connected (outbound)',
      onboarding_key: key.key,
      trust: (pub) => pub === core,
      handlers: {},
    }),
    /Rejected: Malformed hello/,
  );
  bad.close();
  // (Core's log lines are `time=… level=… msg="…"`: a forged one would start a line or a message)
  assert.doesNotMatch(v.output(), /^Agent admin connected|msg="Agent admin connected/m);
});

test('a connected agent cannot end Core with a frame (a method that is no string)', async () => {
  const core = await alive();
  const key = await v.write('CreateOnboardingKey', { name: 'p20-m5', tags: [] });
  const ws = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
  let raw!: (text: string) => void;
  // a real, admitted agent whose own code then misbehaves: a call no handler table can hold
  const s = await dial(ws as never, generateIdentity(), {
    role: 'agent',
    version: '0.2.0',
    name: 'p20-m5-agent',
    onboarding_key: key.key,
    trust: (pub) => pub === core,
    handlers: { 'system.info': () => ({}) },
  });
  raw = (text) => (s.peer as unknown as { send: (t: string) => void }).send(text);
  await until(server('p20-m5-agent'), 10_000, 'the server');
  raw(JSON.stringify({ t: 'req', id: 1, m: { toString: 1 }, p: {} }));
  raw(JSON.stringify({ t: 'req', id: 2, m: 'constructor', p: {} }));
  raw('null');
  raw(JSON.stringify({ t: 'res', id: 99, ok: false }));
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(await alive(), `Core ended:\n${v.output().slice(-600)}`);
  ws.close();
});

test('Core holds few sockets that have proven nothing, and takes no megabytes from one', async () => {
  const ws = await open(`ws://127.0.0.1:${v.port}/agent/ws`);
  ws.on('error', () => {});
  const closed = new Promise<number>((r) => ws.once('close', (c) => r(c)));
  ws.send('x'.repeat(4 * 1024 * 1024));
  const code = await Promise.race([closed, new Promise<number>((r) => setTimeout(() => r(-1), 5000))]);
  assert.ok(code === 1009 || code === 1006, `Core took 4 MiB from a stranger (close ${code})`);
  await new Promise((r) => setTimeout(r, 300));
  const held: net.Socket[] = [];
  for (let i = 0; i < 64; i++) {
    const u = await upgrade('/agent/ws');
    assert.match(u.head, /^HTTP\/1\.1 101/, `socket ${i}: ${u.head.slice(0, 40)}`);
    held.push(u.sock);
  }
  const over = await upgrade('/agent/ws');
  for (const s of [...held, over.sock]) s.destroy();
  assert.match(over.head, /^HTTP\/1\.1 503/, over.head.slice(0, 60));
  await new Promise((r) => setTimeout(r, 500));
  const again = await upgrade('/agent/ws');
  again.sock.destroy();
  assert.match(again.head, /^HTTP\/1\.1 101/, 'room again once they have gone');
});

test("rotating Core's key retires the old one on every connected agent: whoever holds it is refused", async () => {
  const oldPub = await alive();
  const oldKey = identityFromPem(readFileSync(join(v.dataDir, 'keys', 'core.pem'), 'utf8'));
  assert.equal(oldKey.pub, oldPub);
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), 'p20-agent-'));
  const env = { VIGIL_PORT: String(port), VIGIL_BIND: '127.0.0.1', VIGIL_CORE_PUBLIC_KEYS: oldPub };
  let a = startAgent(env, dir);
  await until(
    async () => /Listening for Core/.test(a.out()),
    15_000,
    () => `the agent to listen:\n${a.out()}`,
  );
  await v.write('CreateServer', { name: 'p20-h2', config: { address: `ws://127.0.0.1:${port}` } });
  await until(server('p20-h2', 'Ok'), 20_000, () => `p20-h2 to connect:\n${a.out()}`);
  const asOld = async () => {
    const ws = await open(`ws://127.0.0.1:${port}`);
    try {
      await dial(ws as never, oldKey, { role: 'core', version: 't', trust: () => true, handlers: {} });
      return 'admitted';
    } catch (e) {
      return (e as Error).message;
    } finally {
      ws.close();
    }
  };
  assert.equal(await asOld(), 'admitted', 'before the rotation the old key is Core');
  const u = await v.run('RotateCoreKeys', {});
  const newPub = await alive();
  assert.notEqual(newPub, oldPub);
  const line = u.logs.find((l: any) => l.stage === 'p20-h2' && l.command === 'retire old core key');
  assert.ok(line?.success, v.logsOf(u));
  assert.match(line.stdout, /No longer trusts the old key .*VIGIL_CORE_PUBLIC_KEYS still names that key/);
  assert.match(await asOld(), /does not trust that Core key/, 'the old key still opens the agent');
  // the agent restarted with its old setting: still refused, the new Core still gets in
  a.proc.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 500));
  a = startAgent(env, dir);
  await until(
    async () => /Listening for Core/.test(a.out()),
    15_000,
    () => `the agent to listen again:\n${a.out()}`,
  );
  assert.match(a.out(), /names a key Core retired/);
  assert.match(await asOld(), /does not trust that Core key/, 'the old key opens the agent after a restart');
  await until(server('p20-h2', 'Ok'), 40_000, () => `p20-h2 to connect again:\n${a.out()}`);
  assert.ok((await v.read('GetServerStats', { server: 'p20-h2' })).mem_total_gb > 0);
});
