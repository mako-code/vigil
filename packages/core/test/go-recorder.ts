/**
 * A real Go agent behind a recording proxy, for tests of how Core treats an agent: the proxy listens for Core as an
 * agent (with the Go agent's own key, read from its keys folder at each connection, so a key rotation is the agent's
 * own), records every call Core makes, lets a test answer a call itself (`override`), and hands every other call,
 * with its events, input and cancel, to the Go agent it started on a socket of its own. `real` calls the Go agent
 * directly (an override that does the real thing and then misbehaves).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { dial, listen } from '@vigil/shared/node/handshake';
import { generateIdentity, identityFromPem } from '@vigil/shared/node/keys';
import type { HandlerContext, RpcPeer } from '@vigil/shared';
import { agentBin } from './helpers.ts';
import { METHODS } from './agent-methods.ts';

export interface Recorder {
  url: string;
  seen: { method: string; params: unknown }[];
  override: Record<string, (p: any, ctx: HandlerContext) => unknown>;
  real: Record<string, (p: any) => Promise<any>>;
  dir: string;
  /** Core loses its connection, and dials again */
  cut: () => void;
  close: () => void;
}

const until = async (ok: () => boolean, ms: number, what: () => string) => {
  for (const t = Date.now(); !ok();) {
    if (Date.now() - t > ms) throw new Error(`Timed out: ${what()}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** A Go agent (its secrets as VIGIL_SECRET_*), behind a recording proxy Core connects to at `url`. */
export async function recordingAgent(
  o: { secrets?: Record<string, string>; keysDir?: string; env?: Record<string, string> } = {},
): Promise<Recorder> {
  const dir = mkdtempSync(join(tmpdir(), 'rec-agent-'));
  const keys = o.keysDir ?? join(dir, 'keys');
  const sock = join(dir, 'a.sock');
  const proxyId = generateIdentity();
  let out = '';
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('VIGIL_')) env[k] = v;
  for (const [k, v] of Object.entries(o.secrets ?? {})) env[`VIGIL_SECRET_${k}`] = v;
  const child: ChildProcess = spawn(agentBin(), [], {
    env: {
      ...env,
      VIGIL_PULL_POLICY: process.env.VIGIL_PULL_POLICY ?? 'missing',
      ...o.env,
      VIGIL_ROOT_DIR: dir,
      VIGIL_KEYS_DIR: keys,
      VIGIL_SOCKET: sock,
      VIGIL_CORE_PUBLIC_KEYS: proxyId.pub,
      VIGIL_PING_SECONDS: '5',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (out += d));
  await until(
    () => /Listening for Core on/.test(out) || child.exitCode !== null,
    15_000,
    () => `the Go agent to listen:\n${out}`,
  );
  if (child.exitCode !== null) throw new Error(`The Go agent stopped:\n${out}`);
  const ws = new WebSocket(`ws+unix://${sock}:/`, { maxPayload: 64 * 1024 * 1024 });
  await once(ws, 'open');
  const goPeer: RpcPeer = (await dial(ws as never, proxyId, { role: 'core', version: '0.1.0', trust: () => true, handlers: {} })).peer;
  const forward = (m: string, p: unknown, ctx?: HandlerContext) => {
    const h = goPeer.open(m, p, { timeout: 0, onEvent: (d) => ctx?.emit(d), signal: ctx?.signal });
    ctx?.onInput((d) => h.input(d));
    return h.result;
  };
  const rec: Recorder = { url: '', seen: [], override: {}, real: {}, dir, cut: () => {}, close: () => {} };
  for (const m of METHODS) rec.real[m] = (p) => forward(m, p);
  const handlers = Object.fromEntries(
    METHODS.map((m) => [
      m,
      (p: unknown, ctx: HandlerContext) => {
        rec.seen.push({ method: m, params: JSON.parse(JSON.stringify(p ?? null)) });
        return rec.override[m] ? rec.override[m](p, ctx) : forward(m, p, ctx);
      },
    ]),
  );
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 64 * 1024 * 1024 });
  await once(wss, 'listening');
  wss.on('connection', async (s) => {
    try {
      // the agent's own key, as it is now (a rotation it committed is its new key)
      const pem = join(keys, 'agent.pem');
      const id = existsSync(pem) ? identityFromPem(readFileSync(pem, 'utf8')) : proxyId;
      await listen(s as never, id, {
        role: 'agent',
        version: '0.1.0',
        admit: async (h) => (h.role === 'core' ? { ok: true, handlers: handlers as never } : { ok: false, reason: 'core only' }),
      });
    } catch {
      s.terminate();
    }
  });
  rec.url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  rec.cut = () => {
    for (const c of wss.clients) c.terminate();
  };
  rec.close = () => {
    for (const c of wss.clients) c.terminate();
    wss.close();
    goPeer.close('closed');
    ws.close();
    child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  };
  return rec;
}
