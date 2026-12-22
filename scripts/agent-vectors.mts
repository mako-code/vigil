#!/usr/bin/env node
/**
 * Golden vectors for the Go agent (agent/testdata/vectors.json), made BY Core's TypeScript implementation: the real
 * dial/listen of packages/shared/src/node/handshake.ts and the real RpcPeer, run over an in-memory socket that records
 * every frame, with node:crypto's randomness replaced by fixed bytes (module.syncBuiltinESMExports, before the shared
 * code is imported); and what the agent must say exactly as Core does: redaction, compose interpolation, SigV4 and the
 * backup format. Nothing here re-implements the protocol except to check itself: the channel keys this script derives
 * must open every sealed frame the TypeScript code sent, or it stops. The list of calls and the ones an agent without
 * Docker keeps are the Go agent's own (agent/internal/protocol), read from its source.
 *
 *   node scripts/agent-vectors.mts            write agent/testdata/vectors.json
 *   node scripts/agent-vectors.mts --check    fail when the file is not what the TypeScript code makes now
 */
import { fileURLToPath } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const crypto = require('node:crypto') as typeof import('node:crypto');
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT = join(ROOT, 'agent/testdata/vectors.json');

// ------------------------------------------------------------------ fixed randomness
const hex = (b: Buffer | Uint8Array) => Buffer.from(b).toString('hex');
const fixed = (label: string, n = 32) => crypto.createHash('sha256').update(`vigil-vectors:${label}`).digest().subarray(0, n);
/** what randomBytes hands out next: queued by each scenario (the nonces) */
const randomQueue: Buffer[] = [];
/** the X25519 private keys generateKeyPairSync('x25519') hands out next */
const ephQueue: Buffer[] = [];
const realRandom = crypto.randomBytes;
const realGen = crypto.generateKeyPairSync;
const X25519_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
(crypto as any).randomBytes = (n: number, cb?: unknown) => {
  if (cb) throw new Error('vectors: async randomBytes is not expected');
  const b = randomQueue.shift();
  if (!b) throw new Error(`vectors: randomBytes(${n}) with nothing queued`);
  if (b.length !== n) throw new Error(`vectors: randomBytes(${n}) but ${b.length} queued`);
  return Buffer.from(b);
};
(crypto as any).generateKeyPairSync = (type: string, o?: unknown) => {
  if (type !== 'x25519') return (realGen as any)(type, o);
  const raw = ephQueue.shift();
  if (!raw) throw new Error('vectors: an ephemeral key with nothing queued');
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8, raw]), format: 'der', type: 'pkcs8' });
  return { privateKey, publicKey: crypto.createPublicKey(privateKey) };
};
syncBuiltinESMExports();

const { dial, listen, protocolRefusal, plainWords, pingEvery, HANDSHAKE_FRAME_MAX, HANDSHAKE_PAYLOAD_MAX } =
  await import('../packages/shared/src/node/handshake.ts');
const keys = await import('../packages/shared/src/node/keys.ts');
const { answerMax, ANSWER_MAX, EVENT_MAX, RpcPeer } = await import('../packages/shared/src/rpc.ts');
const { PROTOCOL_VERSION } = await import('../packages/shared/src/protocol.ts');
const { DOCKER_OFF } = await import('../packages/shared/src/protocol.ts');

// ------------------------------------------------------------------ identities from fixed seeds
function identity(label: string) {
  const seed = fixed(`identity:${label}`);
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, seed]), format: 'der', type: 'pkcs8' });
  const id = keys.identityFromPem(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  return { id, seed: hex(seed), pem: keys.identityToPem(id), pub: id.pub, fingerprint: keys.fingerprint(id.pub) };
}
const CORE = identity('core');
const AGENT = identity('agent');
const STRANGER = identity('stranger');

// ------------------------------------------------------------------ an in-memory socket pair that records the wire
interface Wire {
  /** who sent it: the dialer (d) or the listener (l) */
  from: 'd' | 'l';
  data?: string;
  close?: { code?: number; reason?: string };
}
function pair() {
  const wire: Wire[] = [];
  const make = (me: 'd' | 'l') => {
    const ls: Record<string, ((...a: any[]) => void)[]> = {};
    const sock: any = {
      readyState: 1,
      other: null as any,
      on(ev: string, cb: (...a: any[]) => void) {
        (ls[ev] ??= []).push(cb);
        return sock;
      },
      removeListener(ev: string, cb: (...a: any[]) => void) {
        ls[ev] = (ls[ev] ?? []).filter((x) => x !== cb);
        return sock;
      },
      removeAllListeners(ev?: string) {
        if (ev) delete ls[ev];
        else for (const k of Object.keys(ls)) delete ls[k];
        return sock;
      },
      emit(ev: string, ...a: unknown[]) {
        for (const cb of [...(ls[ev] ?? [])]) cb(...a);
      },
      send(data: string) {
        if (sock.readyState !== 1) return;
        wire.push({ from: me, data });
        const to = sock.other;
        setImmediate(() => to.readyState === 1 && to.emit('message', data, false));
      },
      close(code?: number, reason?: string) {
        if (sock.readyState !== 1) return;
        wire.push({ from: me, close: { code, reason } });
        sock.readyState = 3;
        const to = sock.other;
        setImmediate(() => {
          sock.emit('close', code ?? 1005, Buffer.from(reason ?? ''));
          if (to.readyState === 1) {
            to.readyState = 3;
            to.emit('close', code ?? 1005, Buffer.from(reason ?? ''));
          }
        });
      },
      terminate() {
        sock.close();
      },
    };
    return sock;
  };
  const d = make('d');
  const l = make('l');
  d.other = l;
  l.other = d;
  return { d, l, wire, inject: (to: 'd' | 'l', data: string) => (to === 'd' ? d : l).emit('message', data, false) };
}
const tick = (n = 5) =>
  new Promise<void>((r) => {
    let i = 0;
    const step = () => (++i >= n ? r() : setImmediate(step));
    setImmediate(step);
  });

// ------------------------------------------------------------------ the channel, derived here only to check the TS frames
const LABEL = 'vigil-handshake-v4';
const field = (v: string) => {
  const b = Buffer.from(v, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
};
function transcriptOf(side: 'dialer' | 'listener', a: any, b: any, ready?: any) {
  const said = (h: any) => [h.role, h.pub, h.nonce, h.eph ?? '', String(h.protocol), h.version ?? ''];
  const parts = [LABEL, side, ...said(a), a.name ?? '', a.enroll === true ? '1' : '0', ...said(b)];
  if (side === 'listener') parts.push(ready?.server_id ?? '', ready?.enroll === true ? '1' : '0', ready?.version ?? '');
  return crypto
    .createHash('sha256')
    .update(Buffer.concat(parts.map(field)))
    .digest();
}
function derive(dialerEphPriv: Buffer, listenerHello: any, dialerHello: any) {
  const priv = crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8, dialerEphPriv]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey({ key: Buffer.from(listenerHello.eph, 'base64'), format: 'der', type: 'spki' });
  const shared = crypto.diffieHellman({ privateKey: priv, publicKey: pub });
  const t = transcriptOf('dialer', dialerHello, listenerHello);
  const key = (dir: string) => Buffer.from(crypto.hkdfSync('sha256', shared, t, `${LABEL} ${dir}`, 32));
  return { shared: hex(shared), salt: hex(t), d2l: key('d2l'), l2d: key('l2d') };
}
function openFrame(key: Buffer, text: string) {
  const raw = Buffer.from(text, 'base64');
  const iv = raw.subarray(0, 12);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(raw.subarray(raw.length - 16));
  return {
    counter: Number(iv.readBigUInt64BE(4)),
    plain: Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8'),
  };
}
function sealFrame(key: Buffer, counter: number, plain: string) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(BigInt(counter), 4);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64');
}

/** The recorded wire, with the plain text of every sealed frame (opened with the keys derived above, which proves them). */
function annotate(wire: Wire[], ch?: { d2l: Buffer; l2d: Buffer }) {
  const out: any[] = [];
  let plainFrames = 0;
  for (const w of wire) {
    if (w.close) {
      out.push({ from: w.from, close: w.close });
      continue;
    }
    let isPlain = false;
    try {
      const j = JSON.parse(w.data!);
      isPlain = !!j && typeof j === 'object' && typeof j.t === 'string';
    } catch {}
    if (isPlain || !ch) {
      out.push({ from: w.from, data: w.data });
      plainFrames++;
      continue;
    }
    const o = openFrame(w.from === 'd' ? ch.d2l : ch.l2d, w.data!);
    out.push({ from: w.from, data: w.data, sealed: o });
  }
  return { frames: out, plain_frames: plainFrames };
}

const VERSION = '1.0.0-vectors';
interface Scenario {
  name: string;
  [k: string]: unknown;
}
const scenarios: Scenario[] = [];

// ------------------------------------------------------------------ 1. inbound: Core dials an agent, RPC over the channel
async function inbound() {
  const p = pair();
  const coreEph = fixed('eph:inbound:core');
  const agentEph = fixed('eph:inbound:agent');
  const coreNonce = fixed('nonce:inbound:core');
  const agentNonce = fixed('nonce:inbound:agent');
  // the dialer (Core) makes its ephemeral key and nonce first; the listener (agent) when the hello arrives
  ephQueue.push(coreEph, agentEph);
  randomQueue.push(coreNonce, agentNonce);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const inputs: unknown[] = [];
  const agentHandlers = {
    'agent.version': () => ({ version: VERSION, protocol: PROTOCOL_VERSION }),
    'vectors.stream': async (_p: unknown, ctx: any) => {
      ctx.emit({ kind: 'stage', stage: 'one' });
      ctx.emit({ kind: 'out', text: 'a line' });
      return { ok: true };
    },
    'vectors.hold': async (_p: unknown, ctx: any) => {
      ctx.onInput((d: unknown) => inputs.push(d));
      await new Promise<void>((r) => ctx.signal.addEventListener('abort', () => r()));
      release();
      return { stopped: true };
    },
    'vectors.fail': () => {
      throw Object.assign(new Error('It failed on purpose'), { code: 'on_purpose' });
    },
  };
  const [cs, as] = await Promise.all([
    dial(p.d, CORE.id, { role: 'core', version: VERSION, trust: (pub: string) => pub === AGENT.pub, handlers: {} }),
    listen(p.l, AGENT.id, { role: 'agent', version: VERSION, admit: async () => ({ ok: true, handlers: agentHandlers }) }),
  ]);
  // the RPC: a call, a streamed call, a failing call, an unknown method, input and cancel, a ping
  const r1 = await cs.peer.call('agent.version', {});
  const events: unknown[] = [];
  const r2 = await cs.peer.call('vectors.stream', { n: 2 }, { onEvent: (d: unknown) => events.push(d) });
  const r3 = await cs.peer.call('vectors.fail', {}).catch((e: any) => ({ message: e.message, code: e.code }));
  const r4 = await cs.peer.call('constructor', {}).catch((e: any) => ({ message: e.message, code: e.code }));
  const h = cs.peer.open('vectors.hold', {});
  h.result.catch(() => {});
  await tick();
  h.input({ data: 'ls\r' });
  await tick();
  h.cancel();
  await held;
  await tick();
  // a ping frame (the RPC's own, not the WebSocket's) from the agent's side: Core's peer answers pong
  (as.peer as any).write({ t: 'ping' });
  await tick();
  const hello = JSON.parse(p.wire[0].data!);
  const lhello = JSON.parse(p.wire[1].data!);
  const ch = derive(coreEph, lhello, hello);
  scenarios.push({
    name: 'inbound',
    what: 'Core dials an inbound agent (Core is the dialer, the agent listens); then RPC over the sealed channel',
    dialer: { role: 'core', identity: 'core', eph_private: hex(coreEph), nonce: coreNonce.toString('base64'), version: VERSION },
    listener: { role: 'agent', identity: 'agent', eph_private: hex(agentEph), nonce: agentNonce.toString('base64'), version: VERSION },
    transcript_dialer: hex(transcriptOf('dialer', hello, lhello)),
    transcript_listener: hex(transcriptOf('listener', hello, lhello, JSON.parse(p.wire[3].data!))),
    shared_secret: ch.shared,
    key_d2l: hex(ch.d2l),
    key_l2d: hex(ch.l2d),
    results: { 'agent.version': r1, 'vectors.stream': r2, events, 'vectors.fail': r3, constructor: r4, inputs },
    ...annotate(p.wire, ch),
  });
  return { p, ch };
}

// ------------------------------------------------------------------ 2. outbound with enrolment: the agent dials Core
async function outbound(enroll: boolean) {
  const p = pair();
  const tag = enroll ? 'enroll' : 'plain';
  const agentEph = fixed(`eph:outbound-${tag}:agent`);
  const coreEph = fixed(`eph:outbound-${tag}:core`);
  const agentNonce = fixed(`nonce:outbound-${tag}:agent`);
  const coreNonce = fixed(`nonce:outbound-${tag}:core`);
  ephQueue.push(agentEph, coreEph);
  randomQueue.push(agentNonce, coreNonce);
  const ONBOARDING = 'ok_vectors1.s3cret-not-in-clear';
  let gotKey = '';
  const [as, cs] = await Promise.all([
    dial(p.d, AGENT.id, {
      role: 'agent',
      version: VERSION,
      name: 'vectors-host',
      onboarding_key: enroll ? ONBOARDING : undefined,
      trust: (pub: string) => pub === CORE.pub,
      handlers: { 'agent.version': () => ({ version: VERSION, protocol: PROTOCOL_VERSION }) },
    }),
    listen(p.l, CORE.id, {
      role: 'core',
      version: VERSION,
      admit: async () =>
        enroll
          ? {
              ok: true,
              enroll: true,
              handlers: { 'agent.enroll': (q: any) => ((gotKey = q.onboarding_key), { server_id: 'vectors-host' }) },
            }
          : { ok: true, server_id: 'vectors-host', handlers: {} },
    }),
  ]);
  if (enroll && gotKey !== ONBOARDING) throw new Error('vectors: the onboarding key did not arrive');
  cs.peer.setHandlers({});
  const r = await cs.peer.call('agent.version', {});
  await tick();
  const hello = JSON.parse(p.wire[0].data!);
  const lhello = JSON.parse(p.wire[1].data!);
  const ch = derive(agentEph, lhello, hello);
  const ann = annotate(p.wire, ch);
  for (const f of ann.frames) if (f.data?.includes('s3cret')) throw new Error('vectors: the onboarding key crossed in clear');
  scenarios.push({
    name: `outbound-${tag}`,
    what: enroll
      ? 'an outbound agent dials Core with an onboarding key: Core answers ready with enroll, the agent calls agent.enroll sealed'
      : 'an outbound agent Core already knows dials Core (a name, no enrolment)',
    dialer: {
      role: 'agent',
      identity: 'agent',
      eph_private: hex(agentEph),
      nonce: agentNonce.toString('base64'),
      version: VERSION,
      name: 'vectors-host',
      onboarding_key: enroll ? ONBOARDING : undefined,
    },
    listener: { role: 'core', identity: 'core', eph_private: hex(coreEph), nonce: coreNonce.toString('base64'), version: VERSION },
    transcript_dialer: hex(transcriptOf('dialer', hello, lhello)),
    transcript_listener: hex(transcriptOf('listener', hello, lhello, JSON.parse(p.wire[3].data!))),
    shared_secret: ch.shared,
    key_d2l: hex(ch.d2l),
    key_l2d: hex(ch.l2d),
    ready_server_id: as.ready.server_id,
    results: { 'agent.version': r },
    ...ann,
  });
}

// ------------------------------------------------------------------ 3. refusals at an agent that listens
/**
 * A dialer that says what the case says (frames given as they go on the wire), against the real listen() of an agent
 * that trusts CORE only. Each recorded: what the agent sent back and how it closed.
 */
async function refusal(
  name: string,
  what: string,
  frames: (agentHello: any) => (string | null)[],
  o: { agentEph?: Buffer; agentNonce?: Buffer; trust?: string[] } = {},
) {
  const p = pair();
  const agentEph = o.agentEph ?? fixed(`eph:refusal:${name}`);
  const agentNonce = o.agentNonce ?? fixed(`nonce:refusal:${name}`);
  ephQueue.push(agentEph);
  randomQueue.push(agentNonce);
  const trust = o.trust ?? [CORE.pub];
  let err = '';
  const done = listen(p.l, AGENT.id, {
    role: 'agent',
    version: VERSION,
    admit: async (h: any) =>
      trust.includes(h.pub) ? { ok: true, handlers: {} } : { ok: false, reason: 'This agent does not trust that Core key' },
  }).then(
    () => 'admitted',
    (e: Error) => ((err = e.message), 'refused'),
  );
  let agentHello: any = null;
  const sent: string[] = [];
  const plan = frames;
  // the first frame is the dialer's hello; later frames may depend on the agent's hello
  const first = plan(null)[0];
  if (first !== null) {
    p.d.send(first);
    sent.push(first);
  }
  await tick(10);
  const fromL = p.wire.filter((w) => w.from === 'l' && w.data);
  if (fromL[0]) {
    try {
      agentHello = JSON.parse(fromL[0].data!);
    } catch {}
  }
  for (const f of plan(agentHello).slice(1)) {
    if (f === null) continue;
    p.d.send(f);
    sent.push(f);
    await tick(10);
  }
  const outcome = await Promise.race([done, new Promise((r) => setTimeout(() => r('pending'), 300))]);
  // ephemeral or nonce left unused (refused before the listener made them)
  if (ephQueue.length && ephQueue[ephQueue.length - 1] === agentEph) ephQueue.pop();
  if (randomQueue.length && randomQueue[randomQueue.length - 1] === agentNonce) randomQueue.pop();
  scenarios.push({
    name: `refusal:${name}`,
    what,
    listener: {
      role: 'agent',
      identity: 'agent',
      eph_private: hex(agentEph),
      nonce: agentNonce.toString('base64'),
      version: VERSION,
      trusts: trust.map((k) => (k === CORE.pub ? 'core' : 'stranger')),
    },
    outcome,
    error: err,
    ...annotate(p.wire),
  });
}

function coreHello(over: Record<string, unknown> = {}, label = 'x') {
  const eph = crypto
    .createPublicKey(
      crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8, fixed(`eph:dialer:${label}`)]), format: 'der', type: 'pkcs8' }),
    )
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
  return {
    t: 'hello',
    role: 'core',
    pub: CORE.pub,
    nonce: fixed(`nonce:dialer:${label}`).toString('base64'),
    eph,
    version: VERSION,
    protocol: PROTOCOL_VERSION,
    ...over,
  };
}
const signWith = (who: typeof CORE, t: Buffer) => crypto.sign(null, t, who.id.privateKey).toString('base64');
const auth = (who: typeof CORE, hello: any, agentHello: any) =>
  agentHello ? JSON.stringify({ t: 'auth', sig: signWith(who, transcriptOf('dialer', hello, agentHello)) }) : null;

async function refusals() {
  const ok = coreHello({}, 'ok');
  await refusal('wrong-key', "the dialer says CORE's key but signs with another (a stranger's)", (ah) => [
    JSON.stringify(ok),
    auth(STRANGER, ok, ah),
  ]);
  const st = coreHello({ pub: STRANGER.pub }, 'stranger');
  await refusal('unknown-core-key', 'a Core whose key the agent does not trust, proving it holds that key', (ah) => [
    JSON.stringify(st),
    auth(STRANGER, st, ah),
  ]);
  for (const n of [PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1])
    await refusal(`protocol-${n}`, `a Core that says protocol ${n}`, () => [JSON.stringify(coreHello({ protocol: n }, `p${n}`))]);
  await refusal('protocol-missing', 'a hello without a protocol number', () => [
    JSON.stringify((({ protocol, ...h }) => h)(coreHello({}, 'pm'))),
  ]);
  await refusal('protocol-string', `a hello whose protocol is the string "${PROTOCOL_VERSION}"`, () => [
    JSON.stringify(coreHello({ protocol: String(PROTOCOL_VERSION) }, 'ps')),
  ]);
  await refusal('same-role', 'a dialer that says it is an agent too', () => [JSON.stringify(coreHello({ role: 'agent' }, 'sr'))]);
  await refusal('onboarding-key-in-hello', 'a hello that carries an onboarding key (in clear): malformed', () => [
    JSON.stringify(coreHello({ onboarding_key: 'ok_x.y' }, 'ok')),
  ]);
  await refusal('nul-in-name', 'a name with a NUL (a control character in a name)', () => [
    JSON.stringify(coreHello({ name: 'a\u0000b' }, 'nul')),
  ]);
  await refusal('short-nonce', 'a nonce of 16 bytes', () => [
    JSON.stringify(coreHello({ nonce: Buffer.alloc(16, 1).toString('base64') }, 'sn')),
  ]);
  await refusal('no-version', "a dialer's hello without a version", () => [
    JSON.stringify((({ version, ...h }) => h)(coreHello({}, 'nv'))),
  ]);
  await refusal('long-version', 'a version of 65 characters', () => [JSON.stringify(coreHello({ version: 'v'.repeat(65) }, 'lv'))]);
  await refusal('not-hello', 'an auth before any hello', () => [JSON.stringify({ t: 'auth', sig: 'AAAA' })]);
  await refusal('oversized', 'a first frame over 16 KiB', () => [JSON.stringify(coreHello({ name: 'n'.repeat(17 * 1024) }, 'big'))]);
  await refusal('bad-eph', "an ephemeral key that is no X25519 key (the dialer's Ed25519 key in its place)", (ah) => {
    const h = coreHello({ eph: CORE.pub }, 'be');
    return [JSON.stringify(h), auth(CORE, h, ah)];
  });
  await refusal('low-order-eph', 'an ephemeral X25519 key of a low order (u = 0): the shared secret would be all zeros', (ah) => {
    const h = coreHello(
      { eph: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), Buffer.alloc(32)]).toString('base64') },
      'lo',
    );
    return [JSON.stringify(h), auth(CORE, h, ah)];
  });
  await refusal('auth-wrong-side', "the dialer signs the listener's transcript instead of its own (a reflected signature)", (ah) => {
    const h = coreHello({}, 'ws');
    return [JSON.stringify(h), ah ? JSON.stringify({ t: 'auth', sig: signWith(CORE, transcriptOf('listener', h, ah)) }) : null];
  });
}

// ------------------------------------------------------------------ 4. the sealed channel's refusals (replay, tamper, short, reorder)
async function sealedCases(ch: { d2l: Buffer; l2d: Buffer }, inboundWire: any[]) {
  const out: any[] = [];
  // a sealed frame from Core to the agent, as recorded: replayed, altered, cut short, out of order; each on a fresh
  // session whose keys are the recorded ones (bindSealed is reached through a real handshake of the same case)
  const fromCore = inboundWire.filter((f) => f.from === 'd' && f.sealed);
  const first = fromCore[0];
  const second = fromCore[1];
  const tampered = (() => {
    const raw = Buffer.from(first.data, 'base64');
    raw[raw.length - 20] ^= 0x01;
    return raw.toString('base64');
  })();
  const cases: [string, string, string[]][] = [
    ['replay', 'the first sealed frame, then the same frame again', [first.data, first.data]],
    ['tampered', 'one bit of the ciphertext flipped', [tampered]],
    ['short', 'a frame shorter than counter and tag (27 bytes)', [Buffer.alloc(27).toString('base64')]],
    ['reordered', 'the second frame before the first', [second.data, first.data]],
    [
      'counter-zero',
      'a frame with counter 0 (the first is 1)',
      [sealFrame(ch.d2l, 0, JSON.stringify({ t: 'req', id: 99, m: 'agent.version', p: {} }))],
    ],
    [
      'gap',
      'counter 1 then counter 3 (2 never came: a frame dropped on the way)',
      [first.data, sealFrame(ch.d2l, 3, JSON.stringify({ t: 'req', id: 98, m: 'agent.version', p: {} }))],
    ],
    [
      'wrong-direction',
      'a frame sealed with the agent-to-Core key sent to the agent',
      [sealFrame(ch.l2d, 1, JSON.stringify({ t: 'req', id: 97, m: 'agent.version', p: {} }))],
    ],
    [
      'not-base64-json',
      'a plain JSON request after ready (no plain frame is read after ready)',
      [JSON.stringify({ t: 'req', id: 1, m: 'agent.version', p: {} })],
    ],
  ];
  for (const [name, what, frames] of cases) {
    // the inbound handshake again, with the same fixed randomness: the same keys
    const p = pair();
    ephQueue.push(fixed('eph:inbound:core'), fixed('eph:inbound:agent'));
    randomQueue.push(fixed('nonce:inbound:core'), fixed('nonce:inbound:agent'));
    const seen: string[] = [];
    const [, as] = await Promise.all([
      dial(p.d, CORE.id, { role: 'core', version: VERSION, trust: () => true, handlers: {} }),
      listen(p.l, AGENT.id, {
        role: 'agent',
        version: VERSION,
        admit: async () => ({
          ok: true,
          handlers: { 'agent.version': (_p: unknown) => (seen.push('agent.version'), { version: VERSION, protocol: PROTOCOL_VERSION }) },
        }),
      }),
    ]);
    const mark = p.wire.length;
    for (const f of frames) {
      p.inject('l', f);
      await tick();
    }
    await tick(10);
    const after = p.wire
      .slice(mark)
      .map((w) =>
        w.close
          ? { from: w.from, close: w.close }
          : { from: w.from, data: w.data, sealed: openFrame(w.from === 'l' ? ch.l2d : ch.d2l, w.data!) },
      );
    out.push({ name, what, inject: frames, served: seen.length, after, closed: as.peer.isClosed });
  }
  scenarios.push({
    name: 'sealed-refusals',
    what: 'frames injected into the agent\'s side of the inbound session (keys as in "inbound")',
    cases: out,
  });
}

// ------------------------------------------------------------------ 5. pure functions: keys, words, limits
async function pure() {
  // a Core key in the one spelling its bytes give (what the agent compares), or '' for what is no Ed25519 key
  const coreKey = (pub: unknown): string => {
    if (typeof pub !== 'string' || pub.length > 200) return '';
    try {
      const k = keys.importPub(pub.trim());
      return k.asymmetricKeyType === 'ed25519' ? keys.exportPub(k) : '';
    } catch {
      return '';
    }
  };
  // the Go agent's own table of calls and the ones it keeps with Docker off
  const goProtocol = readFileSync(join(ROOT, 'agent/internal/protocol/protocol.go'), 'utf8');
  const methods = [...readFileSync(join(ROOT, 'agent/internal/protocol/methods.go'), 'utf8').matchAll(/^\t"([a-z][\w.]*)",$/gm)]
    .map((m) => m[1]!)
    .sort();
  const keptBlock = /var kept = map\[string\]bool\{([\s\S]*?)\n\}/.exec(goProtocol)![1]!;
  const kept = new Set([...keptBlock.matchAll(/"([a-z][\w.]*)": true/g)].map((m) => m[1]!));
  const worksWithoutDocker = (m: string) => kept.has(m) || m.startsWith('msb.');
  const DOCKER_OFF_MESSAGE = /const DockerOffMessage = "([^"]+)"/.exec(goProtocol)![1]!;
  const spellings: Record<string, string> = {};
  const k = CORE.pub;
  const raw = Buffer.from(k, 'base64');
  for (const s of [
    k,
    ` ${k} `,
    k.replace(/=+$/, ''),
    raw.toString('base64url'),
    `${k}\n`,
    AGENT.pub,
    'not a key',
    '',
    'A'.repeat(201),
    crypto
      .createPublicKey(crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8, fixed('x')]), format: 'der', type: 'pkcs8' }))
      .export({ type: 'spki', format: 'der' })
      .toString('base64'),
  ]) {
    spellings[s] = coreKey(s);
  }
  const fps: Record<string, string> = {};
  for (const s of [CORE.pub, AGENT.pub, STRANGER.pub, 'not a key', '']) fps[s] = keys.fingerprint(s);
  const challenge = 'c'.repeat(16) + '-vectors-challenge';
  const words: Record<string, string> = {};
  for (const s of [
    'plain',
    'two\nlines',
    'tab\there',
    '\u0000nul',
    'c1\u0085char',
    'ls ps',
    '  trimmed  ',
    'x'.repeat(301),
    'é'.repeat(301),
    '😀'.repeat(200),
  ])
    words[s] = plainWords(s);
  const refusalsText: Record<string, string> = {};
  for (const theirs of [PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1, PROTOCOL_VERSION + 0.5, undefined, String(PROTOCOL_VERSION), null])
    for (const role of ['core', 'agent'] as const)
      refusalsText[`${JSON.stringify(theirs ?? null)}:${role}`] = protocolRefusal(theirs, role);
  const ping: Record<string, number> = {};
  const was = process.env.VIGIL_PING_SECONDS;
  for (const v of ['', '15', '1', '0', '-3', '0.5', '2.5', '300', '301', 'abc', '1e1']) {
    process.env.VIGIL_PING_SECONDS = v;
    ping[v] = pingEvery();
  }
  if (was === undefined) delete process.env.VIGIL_PING_SECONDS;
  else process.env.VIGIL_PING_SECONDS = was;
  // the close reason refuse() gives (at most 100 bytes, printable ASCII)
  const closeReason = (r: string) =>
    Buffer.from(r)
      .subarray(0, 100)
      .toString('latin1')
      .replace(/[^\x20-\x7e]/g, '?');
  const reasons: Record<string, string> = {};
  for (const r of [
    'bad signature',
    protocolRefusal(PROTOCOL_VERSION - 1, 'core'),
    'Ünïcödé reason',
    'This agent does not trust that Core key',
  ])
    reasons[r] = closeReason(r);
  const answers: Record<string, number> = {};
  for (const m of [...methods, 'agent.enroll', 'msb.anything', 'stack.deployx', 'docker.container.logs.follow']) answers[m] = answerMax(m);
  return {
    identities: { core: CORE, agent: AGENT, stranger: STRANGER },
    core_key_spellings: spellings,
    fingerprints: fps,
    rotation: { identity: 'agent', challenge, message: `vigil-key-rotation\n${challenge}`, proof: keys.signRotation(AGENT.id, challenge) },
    plain_words: words,
    protocol_refusals: refusalsText,
    ping_every_ms: ping,
    close_reasons: reasons,
    answer_max: answers,
    limits: { ANSWER_MAX, EVENT_MAX, HANDSHAKE_FRAME_MAX, HANDSHAKE_PAYLOAD_MAX, PROTOCOL_VERSION },
    docker_off: { code: DOCKER_OFF, message: DOCKER_OFF_MESSAGE, kept: methods.filter((m) => worksWithoutDocker(m)) },
    methods,
    ...(await shared()),
  };
}

// ------------------------------------------------------------------ 6. what the agent says as Core does
async function shared() {
  const t = await import('../packages/shared/src/text.ts');
  const { sigv4, sha256 } = await import('../packages/shared/src/node/sigv4.ts');
  const secrets = [
    's3cr3t-value',
    'pa$$word!',
    'üñí-çødé-✓',
    'line one of a key\nline two of a key\n',
    'ab',
    'abc',
    '<b>&amp;</b>',
    'with space and/slash+plus=',
    '😀-emoji-secret',
  ];
  const samples = [
    (s: string) => `plain ${s} here`,
    (s: string) => `url ${encodeURIComponent(s)} here`,
    (s: string) => `json ${JSON.stringify({ v: s })} here`,
    (s: string) => `b64 ${Buffer.from(s).toString('base64')} and ${Buffer.from(`user:${s}`).toString('base64')}`,
    (s: string) => `hex ${Buffer.from(s).toString('hex')} upper ${Buffer.from(s).toString('hex').toUpperCase()}`,
    (s: string) => `go ${t.goQuoted(s)} end`,
  ];
  const redact: { text: string; secrets: string[]; out: string }[] = [];
  for (const s of secrets) for (const f of samples) redact.push({ text: f(s), secrets: [s], out: t.redact(f(s), [s]) });
  redact.push({
    text: 'two at once: aaa-secret-1 and bbb-secret-2',
    secrets: ['aaa-secret-1', 'bbb-secret-2'],
    out: t.redact('two at once: aaa-secret-1 and bbb-secret-2', ['aaa-secret-1', 'bbb-secret-2']),
  });
  const forms: Record<string, string[]> = {};
  const secretForms: Record<string, string[]> = {};
  for (const s of secrets) {
    forms[s] = t.redactionForms([s]);
    secretForms[s] = t.secretForms(s);
  }
  const vars = {
    DB: { value: 'p@ss$word', is_secret: true },
    PLAIN: { value: 'plain-value', is_secret: false },
    QUOTE: { value: `it's "q"`, is_secret: true },
    FOLDER: { value: 'in-a-folder', is_secret: true },
    HASH: { value: 'pass #w$rd', is_secret: true },
    ENDS: { value: ' both ends\t', is_secret: true },
    MARKS: { value: 'a "b" \\c', is_secret: true },
    BACK: { value: 'ends #in\\', is_secret: true },
    PLAIN_HASH: { value: 'plain #cut', is_secret: false },
  };
  const varMap = new Map(Object.entries(vars));
  const interp: {
    text: string;
    kind: string;
    out?: { text: string; used: string[]; missing: string[]; secrets: string[] };
    error?: string;
  }[] = [];
  for (const [text, kind] of [
    ['a: ${{ secrets.DB }} b: ${{ secrets.PLAIN }} c: ${{ secrets.NOPE }}', 'plain'],
    ['image: x\nenvironment:\n  A: "${{ secrets.DB }}"\n  B: ${{ secrets.PLAIN }}', 'compose'],
    ["A=${{ secrets.DB }}\nB='${{ secrets.DB }}'\nC=${{ secrets.PLAIN }}", 'env'],
    ["K='a' B=${{ secrets.DB }}", 'env'],
    ['Q=${{ secrets.QUOTE }}', 'env'],
    ["Q='${{ secrets.QUOTE }}'", 'env'],
    ['X="open\nY=${{ secrets.DB }}', 'env'],
    ["X=\"open\nY='${{ secrets.DB }}'", 'env'],
    ["${{ secrets['/shop/FOLDER'] }} and ${{ secrets.DB }}", 'plain'],
    ['${{secrets["FOLDER"]}} ${{ secrets . DB }} $${{ secrets.DB }} [[DB]] ${{ secrets.my-name }} ${{ github.sha }}', 'plain'],
    ["K='${{ secrets['FOLDER'] }}'\nJ=$${{ secrets.DB }}", 'env'],
    ['K=\'${{ secrets["/shop/FOLDER"] }}\' B=${{ secrets.DB }}', 'env'],
    // a secret alone on its line, which compose would cut or change: put in quotes; beside other text it is refused
    [
      'A=${{ secrets.HASH }}\nexport B: ${{ secrets.ENDS }}  \r\nC=${{ secrets.MARKS }}\nD=${{ secrets.PLAIN_HASH }}\nE=${{ secrets.DB }}',
      'env',
    ],
    ['A="${{ secrets.HASH }}"\nB=\'x ${{ secrets.HASH }}\'', 'env'],
    ['A=x${{ secrets.HASH }}', 'env'],
    ['A=${{ secrets.HASH }} # why', 'env'],
    ['A=${{ secrets.BACK }}', 'env'],
    ['X="open\nA=${{ secrets.MARKS }}', 'env'],
    ['A=${{ secrets.DB }}${{ secrets.HASH }}', 'env'],
  ] as const) {
    try {
      const r = kind === 'plain' ? t.interpolate(text, varMap) : t.interpolateForCompose(text, varMap, kind);
      interp.push({ text, kind, out: r });
    } catch (e) {
      interp.push({ text, kind, error: (e as Error).message });
    }
  }
  // each value in each place of a compose file and an env file: the same text, or the same refusal
  const NASTY = [
    ...[
      'pass #word',
      '0123',
      '1.10',
      '12',
      '1.5',
      'true',
      'Null',
      '~',
      'a: b',
      'x:',
      "it's",
      '"d"',
      `it's "$x"`,
      'back\\s',
      'ends\\',
      "it's\\",
    ],
    ...[
      ' both ',
      '\ttab',
      'a\t#b',
      'a,b',
      'a}b',
      'a?',
      '#x',
      '-',
      '- a',
      '$',
      '${X}',
      'end$',
      '|',
      'a\u0085b',
      'a\u2028',
      'bell\u0007',
      '\u00a0x',
      'é',
      '🙂 #',
    ],
    ...['two words', '', 'line\nbreak', ' #', 'a #b'],
    ...[
      '["a", "b c"]',
      '{A: b, "C": \'d\'}',
      "['it''s, ]']",
      '[a][b]',
      'sh -c "x; y"',
      'a#b `c`',
      'a;b',
      'a\\ b c',
      'a `b c` $(d)',
      '{a}',
      '{}',
      '}{',
      '\t#x',
      ' x',
    ],
  ];
  const S = '${{ secrets.S }}';
  const PLACES = {
    compose: [
      ...[
        `a: ${S}`,
        `- ${S}`,
        `- k=${S} # c`,
        `a: '${S}'`,
        `a: "x ${S}"`,
        `[a, ${S}, "${S}", x${S}]`,
        `{a: ${S}, "b":${S}}`,
        `k${S}: v`,
        `a: 0${S}`,
      ],
      ...[
        `a: |\n  ${S}\nb: ${S}`,
        `a: >-\n  one\n  ${S} two\n`,
        `a: |2\n  ${S}\n`,
        `a: "one\n  ${S}\n  two"`,
        `a: 'one\n  ${S}'`,
        `a: one\n  two ${S}\n  three`,
      ],
      ...[
        `a: ${S}\n  two`,
        `# ${S}\na: b`,
        `a: !x${S} b`,
        `a: "open ${S}`,
        `a: \${X:-${S}}`,
        `a: "\${X:-${S}}\${Y:-\${X:-${S}}}"`,
        `a: 'x''"\\ ${S}\n ${S} '`,
        `a: ${S} \${{ secrets['/x/NOPE'] }}`,
        `a:\r\n  b: ${S}\r\nc: d`,
      ],
      ...[`a: &b ${S}\nc: *b\n---\n- - |\n    ${S}\n  - k: >\n      x${S}\n    l: ${S}`, `? ${S}\n: ${S}`],
      ...[
        'run @ x',
        `run "@" '@' x@`,
        `'run "@" ''@'' @'`,
        `"run \\"@\\" '@' @"`,
        '|\n      run @\n      "@"',
        '{ command: run @, environment: { command: "@" } }',
      ].map((c) =>
        `services:\n  a:\n    image: x\n    ${c.startsWith('{') ? 'x' : 'command'}: ${c}\n    environment:\n      command: @\n`.replaceAll(
          '@',
          S,
        ),
      ),
      `services:\n  a:\n    privileged: ${S}\n    environment:\n      A: ${S}\n    labels: { b: ${S} }\n`,
      ...[
        `services: {a: {command: run ${S}, environment: {command: "${S}"}}}`,
        `services:\n  a:\n    post_start:\n    - command: run ${S}\n`,
        `services:\n  a:\n    healthcheck: { test: ${S} }\n    ports: ${S}\n    volumes:\n      - ${S}\n    environment: ${S}\n`,
        `x-c: &c\n  command: run ${S}\nx-d: &d ${S}\nx-l:\n- &l run ${S}\nservices:\n  a:\n    <<: *c\n    environment: *d\n  b: { <<: [*c], entrypoint: *l }\n`,
        `x-c: &c ${S}\nservices:\n  a:\n    command: *c\n    environment: { A: *c }\n`,
        `\ufeffservices:\n  a:\n    command: run ${S}\n`,
      ],
    ],
    env: [
      ...[
        `A=${S}`,
        `A='${S}'`,
        `A="${S}"`,
        `A=x ${S} y`,
        `A=${S} # c`,
        `A="x\\"${S}" `,
        `A="${S}" # c`,
        `A='x${S}`,
        `X="open\nA=${S}`,
        `X="open\nA='${S}'`,
      ],
      ...[`A="\${X:-${S}}"`, `A=${S}${S}`, `export A : ${S}\t\r\nB=${S}`, `${S}=x`],
      ...[
        `2FA=${S}`,
        `K[0]=x${S}`,
        `Größe: ${S}`,
        `\ufeffA=${S}`,
        `not a line ${S}`,
        `X="one\n ${S}\nk: ${S}\n" \nB=${S}`,
        `${S}${S}=${S}`,
        `A=\${X:-${S}}\${Y:-z}`,
        `A=\${X:-\${Y:-${S}}}`,
        `A=\${X:-${S}${S}}`,
      ],
    ],
  };
  const nasty: { value: string; text: string; kind: string; out?: string; error?: string }[] = [];
  for (const kind of ['compose', 'env'] as const)
    for (const text of PLACES[kind])
      for (const value of NASTY) {
        const v = new Map([['S', { value, is_secret: true }]]);
        try {
          nasty.push({ value, text, kind, out: t.interpolateForCompose(text, v, kind).text });
        } catch (e) {
          nasty.push({ value, text, kind, error: (e as Error).message });
        }
      }
  // files put together from the pieces such files are made of, whether or not they are any good: the same at every run
  let seed = 41;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const YAML_BITS =
    `services:|a:|command:|entrypoint:|environment:|ports:|x-a:|post_start:|<<:|&c|*c|&d|*d|- |? |[|]|{|}|,|: |"|'| #|\\|run|@|@|@|@|!t|!|\t|---|: >|: |-|\n|\n|\n|\n  |\n  |\n    |\n    |\n      |\r\n|\n\n|\${X:-|}|$|é`.split(
      '|',
    );
  const ENV_BITS = `A=|2B=|é:|export |K[0]=|x|@|@|@|"|'| #|#| |\t|\\|\${X:-|}|\n|\n|\n|\r\n|\u0085|=|$`.split('|');
  for (let i = 0; i < 6_000; i++) {
    const kind = i % 3 ? 'compose' : 'env';
    const bits = kind === 'env' ? ENV_BITS : YAML_BITS;
    const body = Array.from({ length: 2 + rnd(28) }, () => bits[rnd(bits.length)]!).join(kind === 'env' ? '' : [' ', ''][rnd(2)]!);
    const text = (rnd(4) || kind === 'env' ? body : `services:\n  a:\n    ${body}`).replaceAll('@', S);
    const value = NASTY[rnd(NASTY.length)]!;
    try {
      nasty.push({
        value,
        text,
        kind,
        out: t.interpolateForCompose(text, new Map([['S', { value, is_secret: true }]]), kind as 'env').text,
      });
    } catch (e) {
      nasty.push({ value, text, kind, error: (e as Error).message });
    }
  }
  const join: Record<string, string> = {};
  for (const c of ['echo a\n# comment\n\n  echo b  ', 'single', '']) join[c] = t.joinCommand(c);
  const sig = {
    method: 'PUT',
    url: 'https://s3.eu-west-1.amazonaws.com/my-bucket/volumes/srv/data%20vol/20261125T120000Z-abcd.tar.gz?partNumber=1&uploadId=x%2By',
    region: 'eu-west-1',
    service: 's3',
    headers: { 'content-type': 'application/gzip', 'x-amz-content-sha256': sha256('hello') },
    body: 'hello',
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    date: '2026-11-25T12:34:56.000Z',
  };
  return {
    text: { redact, forms, secret_forms: secretForms, interpolate: interp, nasty, join_command: join, vars },
    sigv4: { request: sig, headers: sigv4({ ...sig, date: new Date(sig.date) }) },
    backup: BACKUP,
  };
}

// ------------------------------------------------------------------ the backup format (made with the fixed randomness)
async function backupSample() {
  const bc = await import('../packages/shared/src/node/backup-crypt.ts');
  const key = bc.keyFromPrivate(Buffer.from(fixed('backup-key')));
  const fileKey = Buffer.from(fixed('backup-file-key'));
  const plain = Buffer.alloc(64 * 1024 + 7, 'vigil ');
  ephQueue.push(fixed('backup-eph'));
  randomQueue.push(fixed('backup-salt', 16));
  const archive = await bc.encryptBuffer(key, fileKey, 'volume-archive', plain);
  ephQueue.push(fixed('backup-eph-2'));
  randomQueue.push(fixed('backup-salt-2', 16));
  const empty = await bc.encryptBuffer(key, fileKey, 'volume-manifest', Buffer.alloc(0));
  return {
    key_id: key.id,
    public: key.public.toString('base64'),
    file_key: fileKey.toString('base64'),
    plain_sha256: crypto.createHash('sha256').update(plain).digest('hex'),
    plain_size: plain.length,
    archive: archive.toString('base64'),
    empty_manifest: empty.toString('base64'),
  };
}

// ------------------------------------------------------------------ run
const { ch, p: inP } = await inbound();
await outbound(true);
await outbound(false);
await refusals();
await sealedCases(ch, (scenarios[0] as any).frames);
const BACKUP = await backupSample();
void inP;
if (ephQueue.length || randomQueue.length)
  throw new Error(`vectors: unused fixed randomness (${ephQueue.length} keys, ${randomQueue.length} nonces)`);
// the real functions back before anything else is imported
(crypto as any).randomBytes = realRandom;
(crypto as any).generateKeyPairSync = realGen;
syncBuiltinESMExports();
void RpcPeer;
const doc = {
  about:
    'Made by scripts/agent-vectors.mts from the TypeScript implementation (packages/shared/src/node/handshake.ts, rpc.ts, keys.ts). Do not edit: run the script.',
  label: LABEL,
  version: VERSION,
  ...(await pure()),
  scenarios,
};

const text = JSON.stringify(doc, null, 1) + '\n';
if (process.argv.includes('--check')) {
  let now = '';
  try {
    now = readFileSync(OUT, 'utf8');
  } catch {}
  if (now !== text) {
    console.error('agent/testdata/vectors.json is not what the TypeScript implementation makes now: run node scripts/agent-vectors.mts');
    process.exit(1);
  }
  console.log('agent vectors: up to date');
} else {
  writeFileSync(OUT, text);
  console.log(`agent vectors: ${scenarios.length} scenarios → ${OUT}`);
}
