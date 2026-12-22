/**
 * Connections to agents, one per server: Core's own agent (a child process, local-agent.ts), inbound agents Core dials at
 * their address, and outbound agents that dial Core (admitted by a pinned key or an onboarding key). Each is an
 * RpcPeer; `agent(server)` hands back the live one or says why there is none.
 */
import WebSocket from 'ws';
import { guardHost } from './probe.ts';
import type { Resource, ServerConfig } from '@vigil/shared';
import { DOCKER_OFF, RpcPeer, ServerConfigSchema } from '@vigil/shared';
import { dial, keepAlive, type Session, type WsLike } from '@vigil/shared/node/handshake';
import { fingerprint } from '@vigil/shared/node/keys';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { bus } from './bus.ts';
import { core } from './core.ts';
import { json } from './db.ts';
import { allResources, createResource, findResource, getResource, updateInfo, stateOf } from './resources.ts';
import { HttpError, SYSTEM_USER } from './users.ts';
import { recordWrite } from './updates.ts';
import { configForDb } from './at-rest.ts';
import { agentBinary, startLocalAgentProcess } from './local-agent.ts';
import { log } from './log.ts';

export interface Connection {
  peer: RpcPeer;
  kind: 'local' | 'inbound' | 'outbound';
  since: number;
  version?: string;
  ws?: WebSocket;
}

const conns = new Map<string, Connection>();
const errors = new Map<string, string>();
/** when each server's live connection was lost (its card says "last seen"), since Core started */
const lostAt = new Map<string, number>();
const dialers = new Map<string, { stop: () => void; address: string; insecure_tls: boolean }>();

/** A version an agent says of itself: kept and shown only when it reads like one. */
const saidVersion = (v: unknown) => (typeof v === 'string' && /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/.test(v) ? v : undefined);

export const connection = (server_id: string) => conns.get(server_id);
export const connectionError = (server_id: string) => errors.get(server_id);
export const isConnected = (server_id: string) => !!conns.get(server_id) && !conns.get(server_id)!.peer.isClosed;
/** The server whose live connection this peer is (none for a build machine's peer or a closed one). */
export function serverOfPeer(peer: object): string | undefined {
  for (const [id, c] of conns) if (c.peer === peer && !c.peer.isClosed) return id;
  return undefined;
}

/** The live agent for a server, or a clear error. */
export function agent(serverIdOrName: string): RpcPeer {
  const s = findResource('Server', serverIdOrName);
  if (!s) throw new HttpError(404, { code: 'err.agents.noServerNamedServeridorname', params: { serverIdOrName } });
  if (!s.config.enabled) throw new HttpError(409, { code: 'err.agents.nameIsDisabled', params: { name: s.name } });
  const c = conns.get(s.id);
  if (!c || c.peer.isClosed)
    throw new HttpError(503, {
      code: 'err.agents.nameIsNotConnectedV',
      params: { name: s.name, v: errors.get(s.id) ? `: ${errors.get(s.id)}` : '' },
    });
  return c.peer;
}

function setConnected(server: Resource<'Server'>, c: Connection | null, err?: string) {
  const prev = conns.get(server.id);
  if (prev && prev !== c && !prev.peer.isClosed) {
    // what the calls it still had are told: a run that ended with it says why
    prev.peer.close(c ? 'Replaced by a newer connection' : (err ?? 'The agent disconnected'));
    prev.ws?.close();
  }
  if (c) {
    conns.set(server.id, c);
    errors.delete(server.id);
  } else {
    if (prev) lostAt.set(server.id, Date.now());
    conns.delete(server.id);
    if (err) errors.set(server.id, err);
  }
  const fresh = findResource('Server', server.id);
  if (!fresh) return;
  if (c) {
    updateInfo('Server', server.id, { connection: c.kind, last_seen: Date.now(), version: c.version });
    void learnDocker(server.id, c.peer);
    // Core's own agent too: it is an agent like any other, and a key Core retired opens none of them
    void retireCoreKeysOn(server.id, c.peer);
  } else {
    bus.emit({ type: 'resource', target: { type: 'Server', id: server.id }, state: stateOf(fresh) });
  }
}

// ------------------------------------------------------------------ an agent without Docker
/**
 * Whether a server's agent runs with Docker off (VIGIL_DOCKER=off: sandboxes, host terminals and stats only). Read
 * from its `system.info` each time it connects and kept in `info.docker` (false: off; nothing said is on), so a server that is away keeps what its agent last said.
 */
export const dockerOff = (server_id: string) => findResource('Server', server_id)?.info.docker === false;

/** The agent refused a call because its Docker is off (an RpcError with the code DOCKER_OFF). */
export const isDockerOff = (e: unknown) => (e as { code?: string } | null)?.code === DOCKER_OFF;

/** Note what a server's agent says of its Docker (and tell the UI when that changed). */
export function noteDocker(server_id: string, docker: boolean) {
  const s = findResource('Server', server_id);
  if (!s || s.info.docker === docker) return;
  updateInfo('Server', server_id, { docker });
}

async function learnDocker(server_id: string, peer: RpcPeer) {
  try {
    const info = await peer.call('system.info', {}, { timeout: 30_000 });
    if (conns.get(server_id)?.peer !== peer) return;
    noteDocker(server_id, info?.docker !== false);
  } catch {
    // an agent that cannot say: what it last said stands (a Docker call it refuses says it again)
  }
}

// ------------------------------------------------------------------ Core keys Core no longer uses
/**
 * A Core key rotated away from is one every agent stops trusting, so rotating a leaked key locks out whoever holds it.
 * Core remembers the keys it retired (the last eight) and asks each agent to forget them: at the rotation, and when an
 * agent that was away connects again.
 */
const RETIRED = 'core_keys_retired';
const acked = (server_id: string) => `core_keys_retired_ack:${server_id}`;
const retiredCoreKeys = () =>
  (core.db.kvGet<string[]>(RETIRED) ?? []).filter((k) => typeof k === 'string' && keyBytes(k) !== keyBytes(core.identity.pub));
export function noteRetiredCoreKey(pub: string) {
  core.db.kvSet(RETIRED, [...new Set([...(core.db.kvGet<string[]>(RETIRED) ?? []), pub])].slice(-8));
}
/** Ask one agent to forget every retired Core key it has not said it forgot. Answers what happened, a line a key. */
export async function retireCoreKeysOn(server_id: string, peer: RpcPeer): Promise<{ ok: boolean; text: string }[]> {
  const out: { ok: boolean; text: string }[] = [];
  const done = new Set(core.db.kvGet<string[]>(acked(server_id)) ?? []);
  for (const k of retiredCoreKeys()) {
    if (done.has(k)) continue;
    try {
      const r = await peer.call('keys.retire_core', { public_key: k }, { timeout: 15_000 });
      done.add(k);
      core.db.kvSet(acked(server_id), [...done].slice(-8));
      out.push({
        ok: true,
        text: `No longer trusts the old key ${fingerprint(k)}${r?.in_setting && conns.get(server_id)?.kind !== 'local' ? '. Its VIGIL_CORE_PUBLIC_KEYS still names that key: take it out there' : ''}`,
      });
    } catch (e) {
      out.push({
        ok: false,
        text: `Still trusts the old key ${fingerprint(k)}: ${String((e as Error).message).slice(0, 300)}. It is asked again when it connects`,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ the local agent
/**
 * Core's own host is the server record Core remembers (`kv`), never whichever server's config says
 * `local` (anyone who may save a server could say that). Work meant for Core's host asks `coreHostServer()`, which
 * answers only the server the in-process agent serves.
 */
const LOCAL_KEY = 'local_server_id';

/** The id of the server Core runs on, as Core remembered it when it made (or first bound) it. */
export function localServerId(): string | undefined {
  const id = core.db.kvGet<string>(LOCAL_KEY);
  return id && findResource('Server', id) ? id : undefined;
}

/** Core's own host: the enabled server whose connection is the in-process agent; none when there is no such server. */
export function coreHostServer(): Resource<'Server'> | undefined {
  for (const [id, c] of conns) {
    if (c.kind !== 'local' || c.peer.isClosed) continue;
    const s = findResource('Server', id);
    if (s?.config.enabled) return s;
  }
  return undefined;
}

/**
 * The remembered record, or (a store from before Core remembered it) the one the flag most likely belongs to: the
 * record the platform saved and nobody was granted as its creator, then the oldest. The flag alone decides nothing.
 */
function rememberedLocalServer(): Resource<'Server'> | undefined {
  const id = core.db.kvGet<string>(LOCAL_KEY);
  if (id !== undefined) return findResource('Server', id);
  const creatorGrant = (rid: string) =>
    !!core.db.get(
      "SELECT 1 FROM permissions WHERE user_type = 'User' AND resource_type = 'Server' AND resource_id = ? AND level = 'Manage' AND specific LIKE '%Attach%' AND specific LIKE '%Processes%'",
      rid,
    );
  const rank = (s: Resource<'Server'>) => ((s.info as { saved_by?: string }).saved_by === 'System' ? 0 : 1) + (creatorGrant(s.id) ? 2 : 0);
  return allResources('Server')
    .filter((s) => s.config.local)
    .sort((a, b) => rank(a) - rank(b) || a.created_at - b.created_at || a.id.localeCompare(b.id))[0];
}

/** Only the remembered server carries `local` (written here directly: no save may change the flag). */
function settleLocalFlags(id: string | undefined) {
  for (const s of allResources('Server')) {
    const want = s.id === id;
    if (!!s.config.local === want) continue;
    core.db.run('UPDATE resources SET config = ? WHERE id = ?', configForDb('Server', s.id, { ...s.config, local: want }), s.id);
    if (!want) log.warn(`Cleared the local flag on ${s.name}: it is not the server Core runs on`);
  }
}

export async function startLocalAgent() {
  let server = rememberedLocalServer();
  if (!core.config.local_agent) {
    if (server) core.db.kvSet(LOCAL_KEY, server.id);
    settleLocalFlags(server?.id);
    return;
  }
  if (!server) {
    const name = findResource('Server', core.config.local_server_name)
      ? `${core.config.local_server_name}-${Date.now().toString(36)}`
      : core.config.local_server_name;
    server = await createResource(
      'Server',
      { name, description: 'This host: Core manages its own Docker through its own agent.', config: { address: '' } },
      SYSTEM_USER,
    );
  }
  core.db.kvSet(LOCAL_KEY, server.id);
  settleLocalFlags(server.id);
  const id = server.id;
  localAgent?.stop();
  // Core's own agent: the Go agent as a child process, on a socket only this user reaches, keys pinned both ways
  const first = new Promise<void>((resolve) => {
    localAgent = startLocalAgentProcess({
      root: join(core.config.data_dir, 'agent'),
      core: () => ({ identity: core.identity, version: core.config.version }),
      onConnection: (c, why, gone) => {
        const s = findResource('Server', id);
        if (!s) return;
        if (c) {
          const ws = c.ws;
          settleLocalKey(s, c.session.peerPub);
          const version = saidVersion(c.version);
          // a checkout's agent binary built from older code (npm run agent:go not run since a pull) is said, not run silently
          if (version && version !== core.config.version)
            log.warn(
              `Core ${core.config.version} runs its own agent ${version} (${agentBinary()}): rebuild it with npm run agent:go, or set VIGIL_AGENT_BIN`,
            );
          setConnected(s, { peer: c.peer, kind: 'local', since: Date.now(), version, ws });
          resolve();
        } else if (gone && conns.get(id)?.peer === gone) setConnected(s, null, why);
      },
    });
  });
  // the first connection is waited for (a while): what runs next asks this host's agent
  await Promise.race([first, new Promise((r) => setTimeout(r, 15_000))]);
}

/**
 * Core's own agent proved a key (the one in its keys folder, the only one Core takes from it). A rotation of this
 * server's key whose switch went unanswered left a pin the agent may not hold and a previous key waiting to be
 * settled: what the record says is what the agent proved.
 */
function settleLocalKey(s: Resource<'Server'>, proven: string) {
  const pinned = s.config.public_key;
  if (!pinned && !previousKey(s)) return;
  if (keyBytes(pinned) === keyBytes(proven) && !previousKey(s) && s.info.public_key_seen === pinned) return;
  if (keyBytes(pinned) !== keyBytes(proven)) {
    core.db.run(
      'UPDATE resources SET config = ? WHERE id = ?',
      configForDb('Server', s.id, { ...getResource('Server', s.id).config, public_key: proven }),
      s.id,
    );
    log.info(
      `${s.name} (this host) proved the key ${fingerprint(proven)}: pinned in place of ${fingerprint(pinned)}, which its agent does not hold`,
    );
  }
  updateInfo('Server', s.id, { public_key_seen: proven, public_key_previous: null });
}

let localAgent: { stop: () => void } | null = null;
/** Stop Core's own agent (Core is stopping). */
export function stopLocalAgent() {
  localAgent?.stop();
  localAgent = null;
}

// ------------------------------------------------------------------ inbound: Core dials the agent
/**
 * What already has this agent key pinned (a server other than `except`, or a Url builder), as "the server X" /
 * "the builder X": one agent is one server, so whoever adds a second record never drives the first one's host.
 */
/** a key as its bytes (base64 has more than one spelling of the same key) */
export const keyBytes = (pub: string | undefined) => {
  try {
    return pub ? Buffer.from(pub.trim(), 'base64').toString('base64') : '';
  } catch {
    return '';
  }
};
export function serverWithKey(pub: string, except?: string): { name: string } | undefined {
  const k = keyBytes(pub);
  if (!k) return undefined;
  // a server's previous key, while a rotation's switch is unconfirmed, is still that server's
  const s = allResources('Server').find((x) => x.id !== except && (keyBytes(x.config.public_key) === k || keyBytes(previousKey(x)) === k));
  if (s) return { name: `the server ${s.name}` };
  // a build machine's pinned key (Settings › Build machines; `except` is its name there)
  const m = core.db
    .all<{ name: string; config: string }>('SELECT name, config FROM build_machines')
    .find((x) => x.name !== except && keyBytes(json<{ public_key?: string }>(x.config, {}).public_key) === k);
  return m ? { name: `the build machine ${m.name}` } : undefined;
}
/**
 * The key a server had before a rotation whose switch is not settled. It
 * stays this server's until the rotation is settled, however long that takes: nobody else may pin it. An agent that
 * connects with it is never registered as the server (nothing is ever sent to it): Core asks it, on that connection, to
 * switch to the key it proposed. Only the agent that proposed that key holds it, so the real agent switches and
 * connects again with its new key, and anyone else holding the old key is refused (`settlePrevious`).
 */
const previousKey = (s: Resource<'Server'>) => s.info.public_key_previous || undefined;
const isPrevious = (s: Resource<'Server'>, pub: string) =>
  !!previousKey(s) && keyBytes(previousKey(s)) === keyBytes(pub) && keyBytes(s.config.public_key) !== keyBytes(pub);

/** A connection proven with a server's previous key: finish the rotation on it, or refuse it. Never used for anything else. */
async function settlePrevious(server_id: string, peer: RpcPeer, close: () => void) {
  const s = getResource('Server', server_id);
  const pinned = s.config.public_key;
  try {
    await peer.call('keys.commit', { public_key: pinned }, { timeout: 15_000 });
    updateInfo('Server', s.id, { public_key_previous: null });
    errors.delete(s.id);
    recordWrite(
      'RotateServerKeys',
      { type: 'Server', id: s.id },
      SYSTEM_USER,
      `${s.name}'s agent finished switching to its new key ${fingerprint(pinned)} when it connected again`,
    );
  } catch (e) {
    const why = `An agent connected with ${s.name}'s previous key and does not hold the key it proposed: refused. If it is the real host, an admin pins the key it prints at start.`;
    errors.set(s.id, why);
    recordWrite('RotateServerKeys', { type: 'Server', id: s.id }, SYSTEM_USER, `${why} (${(e as Error).message})`);
  } finally {
    close();
  }
}
/** Drop a server's connection, so its agent shakes hands again at once and proves the key it holds. */
export function dropConnection(server_id: string) {
  const c = conns.get(server_id);
  if (!c || c.kind === 'local') return;
  c.peer.close('Reconnecting to prove the agent key');
  c.ws?.close();
}
export const isPublicKey = (pub: unknown): pub is string => typeof pub === 'string' && /^[A-Za-z0-9+/]{40,120}={0,2}$/.test(pub.trim());

function trustServerKey(server_id: string, refused: (why: string) => void) {
  return (pub: string) => {
    const s = getResource('Server', server_id);
    if (!keyBytes(s.config.public_key)) {
      // an agent already pinned on another server is never pinned on a second one (whoever added the
      // second record would drive the first one's host with their own grants)
      const other = serverWithKey(pub, s.id);
      if (other) {
        refused(`That agent is already ${other.name}; one agent is one server`);
        return false;
      }
      // trust on first use, pinned from now on (proven once this handshake completes); bound by whoever chose the
      // address it was found at
      pinServerKey(s, pub);
      updateInfo('Server', s.id, { key_bound_by_admin: s.info.address_by_admin === true });
      return true;
    }
    // the previous key is let in only to settle the rotation (startDialer never registers that connection)
    return keyBytes(s.config.public_key) === keyBytes(pub) || isPrevious(s, pub);
  };
}

/**
 * The one way a server's key is written, outside a save: first use, rotation, onboarding. A key pinned on
 * another server or build machine is refused (one agent is one server), and so is anything that is not a key. Pinning is not
 * proof: `info.public_key_seen` is set only when a handshake proves the agent holds that key (`keyProven`).
 */
export function pinServerKey(s: Resource<'Server'>, pub: unknown) {
  if (!isPublicKey(pub)) throw new HttpError(502, { code: 'err.agents.nameSAgentDidNotAnswer', params: { name: s.name } });
  const key = pub.trim();
  const other = serverWithKey(key, s.id);
  if (other) throw new HttpError(409, { code: 'err.agents.thatKeyIsTheAgentOf', params: { name: other.name } });
  const cur = getResource('Server', s.id);
  core.db.run('UPDATE resources SET config = ? WHERE id = ?', configForDb('Server', s.id, { ...cur.config, public_key: key }), s.id);
  log.info(`Pinned ${s.name}'s key ${fingerprint(key)}`);
}
/** a handshake on this server's connection (or a signed rotation answer on it) proved the agent holds this key */
export function keyProven(server_id: string, pub: string) {
  const s = findResource('Server', server_id);
  const pinned = s?.config.public_key;
  // the pinned key, proven: any previous one is settled (a previous key is never pinned back)
  if (s && pinned && keyBytes(pinned) === keyBytes(pub))
    updateInfo('Server', server_id, { public_key_seen: pinned, ...(previousKey(s) ? { public_key_previous: null } : {}) });
}

/**
 * A socket to an agent at an address someone typed (a server's, a build machine's), not yet open. The address is
 * checked like every address Core fetches (guardHost): an agent may live on a private or loopback address, never on a
 * link-local or cloud metadata one. The name is resolved here and the connection goes to the address that was checked,
 * so a name that answers differently a moment later is not followed. Throws, in words, when the address is refused.
 */
export async function agentSocket(url: string, o: { insecure_tls?: boolean }): Promise<WebSocket> {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error(`${url} is not an address Core can connect to`);
  }
  const target = await guardHost(host).catch((e: Error & { code?: string }) => {
    throw new Error(
      e.code ? `Core cannot find ${host} (${e.code})` : `Core does not connect to ${host.replace(/^\[|\]$/g, '')}: it is ${e.message}`,
    );
  });
  // `followRedirects` stays off (ws's default): an address is dialled as written, never where its answer points
  const ws = new WebSocket(url, {
    rejectUnauthorized: !o.insecure_tls,
    maxPayload: 64 * 1024 * 1024,
    handshakeTimeout: 10_000,
    lookup: ((_host: string, lo: { all?: boolean }, cb: (...a: unknown[]) => void) =>
      lo?.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)) as never,
  });
  // heard for the socket's whole life: a socket closed before it connects (a dialer stopped meanwhile) says so as an
  // 'error', and one nobody hears would stop Core
  ws.on('error', () => {});
  return ws;
}

function startDialer(server: Resource<'Server'>) {
  stopDialer(server.id);
  const address = server.config.address.replace(/(?<!\/)\/+$/, '');
  let stopped = false;
  let delay = 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ws: WebSocket | null = null;
  const url = /^wss?:\/\//.test(address) ? address : /^https?:\/\//.test(address) ? address.replace(/^http/, 'ws') : `ws://${address}`;
  const again = () => {
    if (stopped) return;
    timer = setTimeout(attempt, delay);
    delay = Math.min(delay * 2, 30_000);
  };
  const attempt = () => {
    if (stopped) return;
    agentSocket(url, { insecure_tls: server.config.insecure_tls }).then(open, (e: Error) => {
      errors.set(server.id, e.message);
      again();
    });
  };
  const open = (socket: WebSocket) => {
    ws = socket;
    // a stop while the address was being checked: this socket is nobody's
    if (stopped) return void socket.close();
    let session: Session | null = null;
    let refusal = '';
    let silent = '';
    ws.on('open', async () => {
      try {
        session = await dial(ws as unknown as WsLike, core.identity, {
          role: 'core',
          version: core.config.version,
          trust: trustServerKey(server.id, (why) => (refusal = why)),
          handlers: {},
        });
        delay = 1000;
        const s = getResource('Server', server.id);
        if (isPrevious(s, session.peerPub)) {
          const sess = session;
          session = null;
          await settlePrevious(server.id, sess.peer, () => {
            sess.peer.close('Connect again with the new key');
            ws?.close();
          });
          return;
        }
        keyProven(server.id, session.peerPub);
        setConnected(server, {
          peer: session.peer,
          kind: 'inbound',
          since: Date.now(),
          version: saidVersion(session.peerVersion),
          ws: ws!,
        });
        // an agent that stops answering pings is not connected, whatever TCP still believes
        keepAlive(ws!, { onDead: (ms) => (silent = `The agent has not answered for ${Math.round(ms / 1000)} s`) });
      } catch (e) {
        errors.set(server.id, refusal || (e as Error).message);
        ws?.close();
      }
    });
    ws.on('error', (e) => errors.set(server.id, e.message));
    ws.on('close', () => {
      if (session && conns.get(server.id)?.peer === session.peer) setConnected(server, null, silent || 'Connection lost');
      again();
    });
  };
  attempt();
  dialers.set(server.id, {
    address,
    insecure_tls: !!server.config.insecure_tls,
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    },
  });
}

function stopDialer(id: string) {
  dialers.get(id)?.stop();
  dialers.delete(id);
}

/** Bring connections in line with the servers' configs (call after a server is created, changed or deleted). */
export function reconcileServer(id: string) {
  const s = findResource('Server', id);
  if (!s || !s.config.enabled) {
    stopDialer(id);
    const c = conns.get(id);
    if (c && c.kind !== 'local') {
      c.peer.close('Server disabled');
      c.ws?.close();
      conns.delete(id);
    }
    if (s) bus.emit({ type: 'resource', target: { type: 'Server', id }, state: stateOf(s) });
    return;
  }
  // Core's own host is served in process, whatever its config says
  if (s.id === localServerId() || conns.get(id)?.kind === 'local') return;
  if (s.config.address) {
    const d = dialers.get(id);
    if (!d || d.address !== s.config.address.replace(/(?<!\/)\/+$/, '') || d.insecure_tls !== !!s.config.insecure_tls) startDialer(s);
  } else stopDialer(id);
}

export function reconcileAll() {
  for (const s of allResources('Server')) reconcileServer(s.id);
}

// ------------------------------------------------------------------ outbound: the agent dials Core
export function hashOnboardingSecret(secret: string) {
  return createHmac('sha256', core.jwt_secret).update(`onboarding:${secret}`).digest('base64');
}

interface OnboardingRow {
  id: string;
  secret_hash: string;
  data: string;
}

/** Decide whether a dialing agent is admitted, and as which server (creating it with an onboarding key). */
export async function admitAgent(
  hello: { pub: string; name?: string; enroll?: boolean },
  onboarding_key?: string,
): Promise<{ ok: true; server: Resource<'Server'> } | { ok: false; reason: string; enroll?: boolean }> {
  // an agent holds its onboarding key back until Core has proven its key and the channel is sealed;
  // `enroll` says it has one, and `onboarding_key` is what it then sent sealed (never read from a hello).
  // Everything decided before the key is read treats `enroll` as the key being there.
  const onboarding = !!onboarding_key || hello.enroll === true;
  const holders = allResources('Server').filter(
    (s) =>
      (!!s.config.public_key && keyBytes(s.config.public_key) === keyBytes(hello.pub)) ||
      (!!previousKey(s) && keyBytes(previousKey(s)) === keyBytes(hello.pub)),
  );
  // two records with one key is never decided by order
  if (holders.length > 1)
    return {
      ok: false,
      reason: `This agent's key is pinned on ${holders.map((s) => s.name).join(' and ')}: one agent is one server. Ask an admin to remove the key from all but one.`,
    };
  const byKey = holders[0];
  // an agent an admin onboards (it sends an onboarding key) never lands in a record a non-admin pinned its
  // key on first: whoever learnt the key would get the host. The refusal names the record so an admin can remove it.
  if (byKey && onboarding && byKey.info.key_bound_by_admin !== true) {
    // the cure depends on who added the record. An admin's: bind its key again. Anyone else's
    // (whoever learnt this agent's key pinned it first): remove it; binding it would hand them this host.
    if (byKey.info.created_by_admin === true) {
      return {
        ok: false,
        reason: `This agent's key is pinned on ${byKey.name}, but no admin has bound it to its agent. Ask an admin to bind it (${byKey.name}'s Rotate keys dialog: Bind key), then connect again.`,
      };
    }
    return {
      ok: false,
      reason: `This agent's key is already pinned on ${byKey.name}, which someone who is not an admin added. Ask an admin to remove ${byKey.name}, then connect again.`,
    };
  }
  if (byKey) {
    if (!byKey.config.enabled) return { ok: false, reason: `${byKey.name} is disabled` };
    // the previous key never takes the place of a connection the server has now
    if (keyBytes(byKey.config.public_key) !== keyBytes(hello.pub) && conns.has(byKey.id))
      return { ok: false, reason: `${byKey.name} is connected with its current key; its previous key is not accepted while it is` };
    if (byKey.id === localServerId() || conns.get(byKey.id)?.kind === 'local')
      return { ok: false, reason: "Core's own host is served in process; no agent may connect as it" };
    if (byKey.config.address) return { ok: false, reason: `${byKey.name} is dialled by Core at its address; it does not connect itself` };
    return { ok: true, server: byKey };
  }
  let key: (OnboardingRow & { parsed: Record<string, any> }) | undefined;
  if (onboarding_key) {
    const [id, secret] = onboarding_key.split('.');
    const row = core.db.get<OnboardingRow>('SELECT * FROM onboarding_keys WHERE id = ?', id ?? '');
    if (row && secret) {
      const a = Buffer.from(row.secret_hash);
      const b = Buffer.from(hashOnboardingSecret(secret));
      if (a.length === b.length && timingSafeEqual(a, b)) key = { ...row, parsed: json(row.data, {}) };
    }
    if (!key) return { ok: false, reason: 'The onboarding key is not valid' };
    if (!key.parsed.enabled) return { ok: false, reason: 'The onboarding key is disabled' };
    if (key.parsed.expires && key.parsed.expires < Date.now()) return { ok: false, reason: 'The onboarding key has expired' };
  }
  // a key that is not pinned is admitted only with a valid onboarding key: never by naming a server
  if (!key && hello.enroll === true && !onboarding_key)
    return { ok: false, enroll: true, reason: 'Unknown agent key: send the onboarding key over the sealed connection' };
  if (!key) return { ok: false, reason: 'Unknown agent key. Connect with an onboarding key, or pin this key on a server first.' };
  const name = hello.name?.trim();
  const existing = name ? findResource('Server', name) : undefined;
  if (existing) {
    if (existing.id === localServerId() || conns.get(existing.id)?.kind === 'local')
      return { ok: false, reason: "Core's own host cannot be taken over by an agent" };
    if (existing.config.address) return { ok: false, reason: `${existing.name} is dialled by Core at its address` };
    // an onboarding key is an admin's; it lands an agent only in a record an admin (or the platform) set up.
    // Otherwise whoever may create a server pre-creates the name an admin's agent will connect as, and gets its host.
    // A non-admin's own agent is admitted by pinning its key on their server instead.
    // the advice is never to pin or bind the key there (that hands the host to whoever made the record)
    if (existing.info.created_by_admin !== true)
      return {
        ok: false,
        reason: `${existing.name} is not known to be set up by an admin: ask an admin to remove it (or to mark it as set up by an admin, if it is theirs), or connect under another name`,
      };
    // a server made ahead of its agent (no key yet) is claimed with a key; replacing a pinned key needs a privileged one
    if (!keyBytes(existing.config.public_key) || key.parsed.privileged) {
      try {
        pinServerKey(existing, hello.pub);
      } catch (e) {
        return { ok: false, reason: (e as Error).message };
      }
      // an admin's onboarding key bound it, and says so in the key's list (as for a server it creates); a
      // rotation's previous key ends with it
      updateInfo('Server', existing.id, { key_bound_by_admin: true, public_key_previous: null });
      if (!(key.parsed.onboarded ?? []).includes(existing.id)) {
        key.parsed.onboarded = [...(key.parsed.onboarded ?? []), existing.id];
        core.db.run('UPDATE onboarding_keys SET data = ? WHERE id = ?', JSON.stringify(key.parsed), key.id);
      }
      return { ok: true, server: getResource('Server', existing.id) };
    }
    return { ok: false, reason: `${existing.name} expects a different key; use a privileged onboarding key to replace it` };
  }
  const base: Partial<ServerConfig> = key.parsed.copy_settings_of
    ? { ...(findResource('Server', key.parsed.copy_settings_of)?.config ?? {}) }
    : {};
  const server = await createResource(
    'Server',
    {
      name: name || `server-${fingerprint(hello.pub).replace(/:/g, '').slice(0, 8)}`,
      tags: key.parsed.tags ?? [],
      config: ServerConfigSchema.parse({ ...base, address: '', local: false, public_key: hello.pub }),
    },
    SYSTEM_USER,
  );
  key.parsed.onboarded = [...(key.parsed.onboarded ?? []), server.id];
  core.db.run('UPDATE onboarding_keys SET data = ? WHERE id = ?', JSON.stringify(key.parsed), key.id);
  return { ok: true, server };
}

export function acceptOutbound(server: Resource<'Server'>, session: Session, ws: WebSocket) {
  // never in place of the in-process agent or a server Core dials itself
  const cur = conns.get(server.id);
  if (server.id === localServerId() || cur?.kind === 'local' || server.config.address) {
    session.peer.close('Refused');
    ws.close(4003, 'refused');
    return;
  }
  if (isPrevious(getResource('Server', server.id), session.peerPub)) {
    void settlePrevious(server.id, session.peer, () => {
      session.peer.close('Connect again with the new key');
      ws.close(4001, 'connect again with the new key');
    });
    return;
  }
  stopDialer(server.id);
  keyProven(server.id, session.peerPub);
  const c: Connection = { peer: session.peer, kind: 'outbound', since: Date.now(), version: saidVersion(session.peerVersion), ws };
  setConnected(server, c);
  let silent = '';
  // an agent that stops answering pings is not connected, whatever TCP still believes
  keepAlive(ws, { onDead: (ms) => (silent = `The agent has not answered for ${Math.round(ms / 1000)} s`) });
  ws.on('close', () => {
    if (conns.get(server.id) === c) setConnected(server, null, silent || 'The agent disconnected');
  });
}

export function connectionSummary(id: string) {
  const c = conns.get(id);
  return c && !c.peer.isClosed
    ? { connected: true, kind: c.kind, since: c.since, version: c.version }
    : { connected: false, error: errors.get(id), lost_at: lostAt.get(id) };
}

/** Dial an inbound server again at once (its backoff starts over): an upgraded agent is back in seconds. */
export function redial(id: string) {
  const s = findResource('Server', id);
  if (!s?.config.enabled || !s.config.address || s.id === localServerId() || conns.get(id)?.kind === 'local') return;
  if (conns.get(id) && !conns.get(id)!.peer.isClosed) return;
  startDialer(s);
}
