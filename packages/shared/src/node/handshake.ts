/**
 * The mutual Ed25519 handshake (protocol.ts) over any ws-like socket, then an RpcPeer bound to it. Both the
 * dialer and the listener prove they hold their private key by signing the other's fresh nonce; each decides
 * whether it trusts the other's public key (pinned, trusted on first use, or admitted by an onboarding key).
 */
import { PROTOCOL_VERSION, type Frame } from '../protocol.ts';
import { RpcPeer, type Handlers } from '../rpc.ts';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { importPub, nonce, type Identity } from './keys.ts';

export interface WsLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(ev: 'message', cb: (data: unknown, isBinary: boolean) => void): unknown;
  on(ev: 'close', cb: (code: number, reason: unknown) => void): unknown;
  on(ev: 'error', cb: (err: Error) => void): unknown;
  removeAllListeners(ev?: string): unknown;
  removeListener(ev: string, cb: (...args: any[]) => void): unknown;
  readyState: number;
}

type Hello = Extract<Frame, { t: 'hello' }>;

// ------------------------------------------------------------------ before anyone has proven anything
/** The longest plain frame a handshake reads: a hello is a few hundred bytes. */
export const HANDSHAKE_FRAME_MAX = 16 * 1024;
/** What a socket may be sent in one message while its peer has proven nothing, or is only enrolling. */
export const HANDSHAKE_PAYLOAD_MAX = 64 * 1024;
/** Plain frames a peer may have waiting: the exchange is two frames a side. */
const HANDSHAKE_QUEUE_MAX = 4;

type Limited = { _receiver?: { _maxPayload?: number } };
/**
 * Hold a ws socket to `bytes` a message (0: leave it), and hand back how to lift that again. The listener's own
 * `maxPayload` (64 MiB, for a deploy's files) would otherwise be what anyone who reaches the port may make it buffer
 * before they have proven a key. Sockets that are not ws's (the tests' in-memory pairs) are left as they are.
 */
function limitPayload(ws: unknown, bytes: number): () => void {
  const r = (ws as Limited)?._receiver;
  if (!r || typeof r._maxPayload !== 'number') return () => {};
  const was = r._maxPayload;
  if (bytes > 0 && (was === 0 || bytes < was)) r._maxPayload = bytes;
  return () => {
    r._maxPayload = was;
  };
}

/** Words a peer chose, made fit for a log line or an error someone reads: one line, no control characters, bounded. */
export function plainWords(v: unknown, max = 300): string {
  // eslint-disable-next-line no-control-regex
  const t = String(v ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !CONTROL.test(v);
const optional = (v: unknown, max: number) => v === undefined || v === null || text(v, max);
/**
 * A hello this side will work with: every field the type it says, short, and free of control characters:
 * a name or a version reaches logs, the store and the browser. (The transcript no longer depends on this: it is
 * length-prefixed since protocol 4.)
 */
function wellFormed(h: Frame, from: 'dialer' | 'listener'): h is Hello {
  if (h?.t !== 'hello') return false;
  // a listener's hello goes to whoever reaches the port, before they have proven anything: it says no
  // version (that comes in `ready`, signed, once the dialer is admitted). A dialer's says its own.
  // an onboarding key is never part of a hello (it would travel in clear); one that carries it is refused
  if ((h as { onboarding_key?: unknown }).onboarding_key !== undefined) return false;
  return (
    (h.role === 'core' || h.role === 'agent') &&
    text(h.pub, 200) &&
    h.pub.length >= 40 &&
    validNonce(h.nonce) &&
    text(h.eph, 200) &&
    optional(h.name, 128) &&
    (from === 'dialer' ? text(h.version, 64) : h.version === undefined) &&
    Number.isInteger(h.protocol) &&
    (h.enroll === undefined || typeof h.enroll === 'boolean')
  );
}

/**
 * What a side says when the other speaks another protocol. Only PROTOCOL_VERSION is spoken; the words name
 * the side to upgrade (Core first, then its agents, always to the same version).
 */
export function protocolRefusal(theirs: unknown, theirRole: 'core' | 'agent'): string {
  const n = typeof theirs === 'number' && Number.isInteger(theirs) ? theirs : NaN;
  const said = Number.isNaN(n) ? 'no protocol number' : `protocol ${n}`;
  const older = !(n > PROTOCOL_VERSION);
  const who =
    theirRole === 'agent'
      ? older
        ? "upgrade this agent to Core's version"
        : "upgrade Core to this agent's version"
      : older
        ? "upgrade Core to this agent's version"
        : "upgrade this agent to Core's version";
  return `The ${theirRole === 'agent' ? 'agent' : 'Core'} speaks ${said}; this side speaks protocol ${PROTOCOL_VERSION} only: ${who}`;
}

/**
 * The handshake's own reader of plain frames. `detach()` takes its listeners off the socket again and only them:
 * whoever owns the socket (Core's dialer reconnecting on close, say) keeps theirs.
 */
function frames(ws: WsLike) {
  const queue: Frame[] = [];
  let waiter: ((f: Frame | null) => void) | null = null;
  let closed = false;
  // ws emits 'error' for a frame that is not WebSocket (or one over the limit). With nobody listening that
  // is an uncaught exception: two bytes from anyone who reaches the port ended the process. This listener stays for the
  // socket's whole life (the close that follows is what everyone acts on).
  ws.on('error', () => {});
  // until the peer has proven a key, a message is a hello's size, not a deploy's
  const unlimit = limitPayload(ws, HANDSHAKE_PAYLOAD_MAX);
  const flood = (why: string) => {
    closed = true;
    queue.length = 0;
    try {
      ws.close(4000, why);
    } catch {}
    waiter?.(null);
  };
  const onMessage = (data: unknown) => {
    if (closed) return;
    const raw = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data : null;
    if (raw === null || raw.length > HANDSHAKE_FRAME_MAX) return flood('oversized handshake frame');
    let f: Frame;
    try {
      f = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!f || typeof f !== 'object') return;
    if (!waiter && queue.length >= HANDSHAKE_QUEUE_MAX) return flood('too many handshake frames');
    if (waiter) {
      const w = waiter;
      waiter = null;
      w(f);
    } else queue.push(f);
  };
  const onClose = () => {
    closed = true;
    waiter?.(null);
  };
  ws.on('message', onMessage);
  ws.on('close', onClose);
  const read = (timeoutMs = 10_000) =>
    new Promise<Frame>((resolve, reject) => {
      const q = queue.shift();
      if (q) return resolve(q);
      if (closed) return reject(new Error('Connection closed during handshake'));
      const timer = setTimeout(() => {
        waiter = null;
        reject(new Error('Handshake timed out'));
      }, timeoutMs);
      waiter = (f) => {
        clearTimeout(timer);
        f ? resolve(f) : reject(new Error('Connection closed during handshake'));
      };
    });
  return Object.assign(read, {
    detach: () => {
      ws.removeListener('message', onMessage);
      ws.removeListener('close', onClose);
    },
    /** the peer is who it says and is admitted: its messages may be as long as the socket's owner allows */
    unlimit,
  });
}

export interface Session {
  peer: RpcPeer;
  peerPub: string;
  peerHello: Hello;
  /** the version the other side said: a dialer's in its hello, a listener's in its `ready` (both signed) */
  peerVersion: string;
  ready: Extract<Frame, { t: 'ready' }>;
  /** lift the handshake's message limit: for a listener that opened the session for enrolment only, once it admits the dialer */
  lift: () => void;
}

// ------------------------------------------------------------------ the transcript and the channel
//
// Protocol 4. Each side signs a transcript of the whole exchange: a label, its own side, everything both
// hellos said (role, identity, nonce, ephemeral X25519 key, protocol number, version, the dialer's name and whether it
// asked to enrol) and, for the listener, everything its `ready` says (the server's name, whether it asks for the
// onboarding key, its version). A signature is therefore useless anywhere else (another peer, another
// session, the other side), nothing either side said in clear can be changed on the way, and the listener
// authenticates the dialer before it signs anything at all.
//
//   dialer   → hello { role, pub, nonce: n1, eph: E1, name?, enroll?, version, protocol }
//   listener → hello { role, pub, nonce: n2, eph: E2, protocol }             (no signature yet, no version)
//   dialer   → auth  { sig: sign(dialerKey, T('dialer')) }
//   listener   verifies, decides whether to admit the dialer, then
//   listener → ready { sig: sign(listenerKey, T('listener', ready)), server_id?, enroll?, version }
//   dialer     verifies the listener's signature and whether it trusts its key
//
// The transcript is length-prefixed (each field: its UTF-8 length as four bytes, big-endian, then its bytes), so no
// two exchanges encode alike whatever a field holds.
//
// an onboarding key is never part of the hello (which travels in clear, to a listener that has proven
// nothing yet). A dialer that holds one says `enroll`; a listener that does not know its key answers `ready` with
// `enroll`, and only then, over the sealed channel and to a listener whose key it has checked, the dialer calls
// `agent.enroll { onboarding_key }`. A hello that carries an onboarding key is refused.
//
// Both derive two AES-256-GCM keys from X25519(E1, E2) and the dialer's transcript (HKDF-SHA256), one per direction,
// each with its own info. Every frame after `ready` is sealed: base64(counter ‖ ciphertext ‖ tag), and a receiver
// takes only the counter after the last one it took (the first is 1): frames cannot be read, altered, replayed,
// reordered or dropped unnoticed, even over plain ws://.

const LABEL = 'vigil-handshake-v4';
const NONCE_BYTES = 32;

type ReadySaid = { server_id?: string; enroll?: boolean; version: string };

/** One field of the transcript: its UTF-8 length as four bytes, big-endian, then its bytes. */
function field(v: string): Buffer {
  const b = Buffer.from(v, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
}

/**
 * What a side signs. The dialer's covers both hellos; the listener's also what its `ready` says, so the name a
 * dialing agent is told, whether it is asked for its onboarding key, and the listener's version are the listener's
 * own words or the signature fails. A name or a server id that is absent is the empty text (absent and empty mean the
 * same everywhere they are read); so is the version a listener's hello does not say.
 */
function transcript(side: 'dialer' | 'listener', a: Hello, b: Hello, ready?: ReadySaid): Buffer {
  const said = (h: Hello) => [h.role, h.pub, h.nonce, h.eph ?? '', String(h.protocol), h.version ?? ''];
  const parts = [LABEL, side, ...said(a), a.name ?? '', a.enroll === true ? '1' : '0', ...said(b)];
  if (side === 'listener') parts.push(ready?.server_id ?? '', ready?.enroll === true ? '1' : '0', ready?.version ?? '');
  return createHash('sha256')
    .update(Buffer.concat(parts.map(field)))
    .digest();
}

/** A `ready` this side will work with: a version, and a server's name that is absent or short plain text. */
function readySaid(r: Frame): ReadySaid | null {
  if (r?.t !== 'ready') return null;
  const opt = (v: unknown, max: number) => v === undefined || text(v, max);
  if (!opt(r.server_id, 128) || !text(r.version, 64) || !r.version || !(r.enroll === undefined || typeof r.enroll === 'boolean'))
    return null;
  return { server_id: r.server_id, enroll: r.enroll === true, version: r.version };
}

const signT = (id: Identity, t: Buffer) => sign(null, t, id.privateKey).toString('base64');
function verifyT(pub: string, t: Buffer, sig: string | undefined): boolean {
  if (!sig) return false;
  try {
    return verify(null, t, importPub(pub), Buffer.from(sig, 'base64'));
  } catch {
    return false;
  }
}

function validNonce(n: unknown) {
  return typeof n === 'string' && Buffer.from(n, 'base64').length === NONCE_BYTES;
}

interface Ephemeral {
  pub: string;
  priv: KeyObject;
}
function ephemeral(): Ephemeral {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), priv: privateKey };
}

function channelKeys(mine: Ephemeral, peerEph: string, t: Buffer): { d2l: Buffer; l2d: Buffer } {
  const peer = createPublicKey({ key: Buffer.from(peerEph, 'base64'), format: 'der', type: 'spki' });
  const shared = diffieHellman({ privateKey: mine.priv, publicKey: peer });
  // one key per direction, each from its own info: neither is a part of the other's output
  const key = (dir: 'd2l' | 'l2d') => Buffer.from(hkdfSync('sha256', shared, t, `${LABEL} ${dir}`, 32));
  return { d2l: key('d2l'), l2d: key('l2d') };
}

/** A sealed channel over the socket: what goes out is encrypted with one key, what comes in opened with the other. */
function bindSealed(
  ws: WsLike,
  handlers: Handlers,
  sendKey: Buffer,
  recvKey: Buffer,
  handshake: { detach: () => void; unlimit: () => void },
  o: { enrolling?: boolean; capAnswers?: boolean } = {},
): RpcPeer {
  // the plain-frame reader goes; the socket owner's own listeners (a reconnect on close) stay
  handshake.detach();
  // a dialer that is only enrolling has proven a key nobody knows: its messages stay small until it is admitted
  if (!o.enrolling) handshake.unlimit();
  let outN = 0n;
  let inN = 0n;
  const seal = (text: string) => {
    const iv = Buffer.alloc(12);
    iv.writeBigUInt64BE(++outN, 4);
    const c = createCipheriv('aes-256-gcm', sendKey, iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64');
  };
  const peer = new RpcPeer((t) => ws.send(seal(t)), handlers);
  let lifted = !o.enrolling;
  if (o.capAnswers) {
    // Core holds each answer of an agent to what its call may return (rpc.ts: the call fails in words),
    // and the socket itself to a quarter over the largest answer a call that is waiting may give, so more than that is
    // never buffered at all (a sealed frame is base64: four bytes for three)
    const r = (ws as Limited)._receiver;
    // what the socket's owner allows at most (read once the handshake's own limit is lifted: an enrolling dialer's
    // socket is still held to HANDSHAKE_PAYLOAD_MAX here)
    let owner = lifted && r && typeof r._maxPayload === 'number' ? r._maxPayload : 0;
    peer.onLift = () => {
      lifted = true;
      owner = r && typeof r._maxPayload === 'number' ? r._maxPayload : 0;
      peer.recap();
    };
    peer.capAnswers((bytes) => {
      if (!r || typeof r._maxPayload !== 'number' || (o.enrolling && !lifted)) return;
      const want = Math.ceil((bytes * 1.25 * 4) / 3) + 4096;
      r._maxPayload = owner > 0 ? Math.min(owner, want) : want;
    });
  }
  let dead = false;
  ws.on('message', (data) => {
    // after a frame that did not open, nothing more is read (a socket still hands over what arrives
    // until its close completes)
    if (dead) return;
    try {
      const raw = Buffer.from(String(data), 'base64');
      if (raw.length < 28) throw new Error('short frame');
      const iv = raw.subarray(0, 12);
      const n = iv.readBigUInt64BE(4);
      // exactly the next counter. A larger one means a frame was dropped on the way (a cancel, an answer,
      // keys.retire_core): that ends the connection as a replay or a reordering does
      if (n !== inN + 1n) throw new Error('replayed, reordered or dropped frame');
      const d = createDecipheriv('aes-256-gcm', recvKey, iv);
      d.setAuthTag(raw.subarray(raw.length - 16));
      const text = Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
      inN = n;
      peer.receive(text);
    } catch {
      // a frame that does not open is an attack or a broken link: the connection ends, and so does every call on it
      dead = true;
      peer.close('The connection was ended: a frame did not open');
      ws.close(4004, 'bad frame');
    }
  });
  ws.on('close', () => peer.close());
  ws.on('error', () => {});
  return peer;
}

/** The side that opened the socket. */
export async function dial(
  ws: WsLike,
  me: Identity,
  o: {
    role: 'core' | 'agent';
    version: string;
    name?: string;
    /** sent only over the sealed channel, to a listener whose key this side trusts, and only when it asks */
    onboarding_key?: string;
    /** does this side trust the listener's key? */
    trust: (pub: string) => boolean | Promise<boolean>;
    handlers: Handlers;
    /** tests only: the protocol number this side says (what a peer of another protocol would) */
    protocol?: number;
  },
): Promise<Session> {
  const next = frames(ws);
  try {
    return await dialWith(ws, me, o, next);
  } catch (e) {
    // a failed handshake leaves no reader queueing frames from a peer that proved nothing
    next.detach();
    throw e;
  }
}
async function dialWith(ws: WsLike, me: Identity, o: Parameters<typeof dial>[2], next: ReturnType<typeof frames>): Promise<Session> {
  const eph = ephemeral();
  const mine: Hello = {
    t: 'hello',
    role: o.role,
    pub: me.pub,
    nonce: nonce(),
    eph: eph.pub,
    name: o.name,
    enroll: o.onboarding_key ? true : undefined,
    version: o.version,
    protocol: o.protocol ?? PROTOCOL_VERSION,
  };
  ws.send(JSON.stringify(mine));
  const hello = await next();
  if (hello.t === 'reject') throw new Error(`Rejected: ${plainWords(hello.reason)}`);
  if (hello.t === 'hello' && hello.protocol !== PROTOCOL_VERSION) {
    ws.close(4002, 'protocol');
    throw new Error(protocolRefusal(hello.protocol, o.role === 'core' ? 'agent' : 'core'));
  }
  if (!wellFormed(hello, 'listener')) throw new Error('Unexpected handshake frame');
  if (hello.role === o.role) throw new Error('The other side claims the same role');
  ws.send(JSON.stringify({ t: 'auth', sig: signT(me, transcript('dialer', mine, hello)) } satisfies Frame));
  const ready = await next();
  if (ready.t === 'reject') throw new Error(`Rejected: ${plainWords(ready.reason)}`);
  // what `ready` says is part of what the listener signed
  const heard = readySaid(ready);
  if (!heard || ready.t !== 'ready' || !verifyT(hello.pub, transcript('listener', mine, hello, heard), ready.sig)) {
    ws.close(4001, 'bad signature');
    throw new Error('The other side failed to prove its key');
  }
  if (!(await o.trust(hello.pub))) {
    ws.close(4003, 'untrusted key');
    throw new Error('The other side presented a key this side does not trust');
  }
  const keys = channelKeys(eph, hello.eph!, transcript('dialer', mine, hello));
  const peer = bindSealed(ws, o.handlers, keys.d2l, keys.l2d, next, { capAnswers: o.role === 'core' });
  const said: Session['ready'] = {
    t: 'ready',
    server_id: heard.server_id ? plainWords(heard.server_id, 128) : undefined,
    version: plainWords(heard.version, 64),
  };
  if (heard.enroll === true && o.onboarding_key) {
    // the listener is proven and trusted, the channel sealed: now, and only now, the onboarding key
    try {
      const r = (await peer.call('agent.enroll', { onboarding_key: o.onboarding_key }, { timeout: 20_000 })) as {
        server_id?: unknown;
      } | null;
      if (typeof r?.server_id === 'string') said.server_id = plainWords(r.server_id, 128);
    } catch (e) {
      peer.close('Not enrolled');
      ws.close(4003, 'not enrolled');
      throw new Error(`Rejected: ${plainWords((e as Error).message)}`);
    }
  }
  return {
    peer,
    peerPub: hello.pub,
    peerHello: hello,
    peerVersion: said.version!,
    ready: said,
    lift: () => (next.unlimit(), peer.onLift?.()),
  };
}

/** The side that accepted the socket. `admit` sees the dialer's proven hello and decides. */
export async function listen(
  ws: WsLike,
  me: Identity,
  o: {
    role: 'core' | 'agent';
    version: string;
    /**
     * `enroll`: the dialer's key is proven but unknown, and it says it holds an onboarding key. The session opens with
     * the handlers given (one call, `agent.enroll`) and messages held to HANDSHAKE_PAYLOAD_MAX until the owner lifts
     * that (`limitPayload`), when it admits it.
     */
    admit: (
      hello: Hello,
    ) => Promise<{ ok: true; server_id?: string; enroll?: boolean; handlers: Handlers } | { ok: false; reason: string }>;
  },
): Promise<Session> {
  const next = frames(ws);
  try {
    return await listenWith(ws, me, o, next);
  } catch (e) {
    // the same on this side (the owner of the socket closes it)
    next.detach();
    throw e;
  }
}
async function listenWith(ws: WsLike, me: Identity, o: Parameters<typeof listen>[2], next: ReturnType<typeof frames>): Promise<Session> {
  const hello = await next();
  const refuse = (code: number, reason: string) => {
    try {
      ws.send(JSON.stringify({ t: 'reject', reason } satisfies Frame));
    } catch {}
    try {
      // a close reason is 123 bytes at most
      ws.close(
        code,
        Buffer.from(reason)
          .subarray(0, 100)
          .toString('latin1')
          .replace(/[^\x20-\x7e]/g, '?'),
      );
    } catch {}
    return new Error(reason);
  };
  if (hello.t !== 'hello') throw refuse(4000, 'Expected hello');
  // one protocol is spoken. Another is refused before anything is signed, saying which side to upgrade
  if (hello.protocol !== PROTOCOL_VERSION) throw refuse(4002, protocolRefusal(hello.protocol, o.role === 'core' ? 'agent' : 'core'));
  if (!wellFormed(hello, 'dialer')) throw refuse(4000, 'Malformed hello');
  if (hello.role === o.role) throw refuse(4000, 'Same role');
  const eph = ephemeral();
  const mine: Hello = { t: 'hello', role: o.role, pub: me.pub, nonce: nonce(), eph: eph.pub, protocol: PROTOCOL_VERSION };
  ws.send(JSON.stringify(mine));
  const auth = await next();
  if (auth.t === 'reject') throw new Error(`Rejected: ${plainWords(auth.reason)}`);
  // the dialer proves itself before this side signs anything
  if (auth.t !== 'auth' || !verifyT(hello.pub, transcript('dialer', hello, mine), auth.sig)) throw refuse(4001, 'bad signature');
  const verdict = await o.admit(hello);
  if (!verdict.ok) throw refuse(4003, verdict.reason);
  // the channel's keys before `ready` goes: an ephemeral key that is no key refuses the dialer, it never leaves a
  // listener that said ready and then has no channel
  let keys: ReturnType<typeof channelKeys>;
  try {
    keys = channelKeys(eph, hello.eph!, transcript('dialer', hello, mine));
  } catch {
    throw refuse(4000, 'Malformed hello');
  }
  const says: ReadySaid = { server_id: verdict.server_id, enroll: verdict.enroll ? true : undefined, version: o.version };
  // a name this side could not sign as it would be read is not said (a server's name is plain text; this is the guard)
  if (says.server_id !== undefined && !text(says.server_id, 128)) throw refuse(4003, "The server's name cannot be said in a handshake");
  const ready: Extract<Frame, { t: 'ready' }> = { t: 'ready', sig: signT(me, transcript('listener', hello, mine, says)), ...says };
  ws.send(JSON.stringify(ready));
  const peer = bindSealed(ws, verdict.handlers, keys.l2d, keys.d2l, next, { enrolling: !!verdict.enroll, capAnswers: o.role === 'core' });
  return { peer, peerPub: hello.pub, peerHello: hello, peerVersion: hello.version!, ready, lift: () => (next.unlimit(), peer.onLift?.()) };
}

// ------------------------------------------------------------------ liveness
/**
 * How often each side pings the other (VIGIL_PING_SECONDS, 15 by default, 1 to 300). A connection that has sent
 * nothing (no pong, no frame) for twice as long is closed: a half-open one is noticed within three intervals (45 s).
 */
export function pingEvery(): number {
  const n = Number(process.env.VIGIL_PING_SECONDS);
  return (Number.isFinite(n) && n > 0 ? Math.min(300, Math.max(1, n)) : 15) * 1000;
}

interface Pingable {
  ping(): void;
  terminate(): void;
  readyState: number;
  on(ev: string, cb: (...a: any[]) => void): unknown;
}
/**
 * Keep a connection honest: ping it every `every` ms, and end it (terminate: no closing handshake a dead peer would
 * never answer) once nothing came back for `within`. TCP alone notices a peer that vanished (a pulled cable, a NAT
 * that forgot the flow, a frozen host) only when it gives up, which takes minutes to hours; until then Core would
 * show the server as connected and every call to it would hang. ws answers a ping with a pong by itself, on both ends.
 * Returns how to stop.
 */
export function keepAlive(ws: Pingable, o: { every?: number; within?: number; onDead?: (silentMs: number) => void } = {}): () => void {
  const every = o.every ?? pingEvery();
  const within = o.within ?? every * 2;
  let heard = Date.now();
  const alive = () => (heard = Date.now());
  ws.on('pong', alive);
  ws.on('message', alive);
  const timer = setInterval(() => {
    const silent = Date.now() - heard;
    if (silent > within) {
      stop();
      try {
        o.onDead?.(silent);
      } catch {}
      try {
        ws.terminate();
      } catch {}
      return;
    }
    if (ws.readyState !== 1) return;
    try {
      ws.ping();
    } catch {}
  }, every);
  timer.unref?.();
  const stop = () => clearInterval(timer);
  ws.on('close', stop);
  return stop;
}
