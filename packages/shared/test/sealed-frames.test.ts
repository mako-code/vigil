/**
 * The sealed channel: a sealed frame's counter is exactly the next one, everything `ready` says is signed, a channel that refused a frame reads
 * nothing more, a listener says its version only to a dialer it admitted, the transcript is length-prefixed
 * and each direction's key has its own HKDF info.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, sign, verify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { dial, listen } from '../src/node/handshake.ts';
import { generateIdentity, importPub } from '../src/node/keys.ts';
import { PROTOCOL_VERSION } from '../src/protocol.ts';

type Fake = EventEmitter & {
  readyState: number;
  peer: Fake;
  send(d: string): void;
  close(code?: number, reason?: string): void;
  sent: string[];
  closed?: { code?: number; reason?: string };
  change?: (d: string) => string | null;
};
/**
 * Two sockets in memory. `change` on one is someone between the two: it rewrites what that side sends, or drops it
 * (null). As a real socket does, one that is closing still hands over what was already on its way.
 */
function pair(): [Fake, Fake] {
  const mk = () =>
    Object.assign(new EventEmitter(), {
      readyState: 1,
      peer: null as unknown as Fake,
      sent: [] as string[],
      closed: undefined as Fake['closed'],
      change: undefined as Fake['change'],
      send(this: Fake, d: string) {
        this.sent.push(d);
        const out = this.change ? this.change(d) : d;
        if (out === null) return;
        queueMicrotask(() => this.peer.emit('message', out, false));
      },
      close(this: Fake, code?: number, reason?: string) {
        if (this.readyState === 3) return;
        this.closed = { code, reason };
        this.readyState = 3;
        this.emit('close', code ?? 1000, reason ?? '');
        this.peer.readyState = 3;
        this.peer.emit('close', code ?? 1000, reason ?? '');
      },
    }) as Fake;
  const a = mk();
  const b = mk();
  a.peer = b;
  b.peer = a;
  return [a, b];
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const isPlain = (d: string) => d.startsWith('{');

test('a sealed frame dropped on the way ends the connection: a cancel that never arrived is not passed over', async () => {
  const [c, a] = pair();
  const core = generateIdentity();
  const agent = generateIdentity();
  let aborted = false;
  let served = 0;
  const handlers = {
    hold: async (_p: unknown, ctx: { signal: AbortSignal }) => {
      await new Promise<void>((r) => ctx.signal.addEventListener('abort', () => ((aborted = true), r())));
      return { stopped: true };
    },
    next: () => (served++, { ok: true }),
  };
  const [cs, as] = await Promise.all([
    dial(c as never, core, { role: 'core', version: '1.0.0', trust: () => true, handlers: {} }),
    listen(a as never, agent, { role: 'agent', version: '1.0.0', admit: async () => ({ ok: true, handlers }) }),
  ]);
  const h = cs.peer.open('hold', {});
  h.result.catch(() => {});
  await tick();
  // someone on the path removes Core's next sealed frame, whole: the cancel of a run someone stopped
  let dropped = 0;
  c.change = (d) => (!isPlain(d) && dropped++ === 0 ? null : d);
  h.cancel();
  await tick();
  assert.equal(dropped, 1);
  // Core's next frame is the one after the missing one: the agent must not take it
  const after = cs.peer.call('next', {}, { timeout: 500 }).then(
    () => 'answered',
    (e: Error & { code?: string }) => e.code ?? e.message,
  );
  assert.notEqual(await after, 'answered', 'the frame after a dropped one was served: nobody noticed the cancel never arrived');
  assert.equal(served, 0);
  assert.deepEqual(a.closed, { code: 4004, reason: 'bad frame' });
  assert.equal(as.peer.isClosed, true);
  assert.equal(cs.peer.isClosed, true);
  // and what the dropped cancel was to stop is stopped by the connection ending
  assert.equal(aborted, true);
});

test('the same on the dialing side: an answer dropped on its way to Core ends the connection', async () => {
  const [c, a] = pair();
  const [cs] = await Promise.all([
    dial(c as never, generateIdentity(), { role: 'core', version: '1.0.0', trust: () => true, handlers: {} }),
    listen(a as never, generateIdentity(), {
      role: 'agent',
      version: '1.0.0',
      admit: async () => ({ ok: true, handlers: { one: () => 1, two: () => 2 } }),
    }),
  ]);
  let dropped = 0;
  a.change = (d) => (!isPlain(d) && dropped++ === 0 ? null : d);
  const first = cs.peer.call('one', {}, { timeout: 400 }).then(
    () => 'answered',
    (e: Error & { code?: string }) => e.code,
  );
  await tick();
  const second = cs.peer.call('two', {}, { timeout: 400 }).then(
    () => 'answered',
    (e: Error & { code?: string }) => e.code,
  );
  assert.equal(await second, 'disconnected', 'Core took the answer after one that never arrived');
  assert.equal(await first, 'disconnected');
  assert.deepEqual(c.closed, { code: 4004, reason: 'bad frame' });
});

test('after a frame that does not open, nothing more is read from that connection', async () => {
  const [c, a] = pair();
  let served = 0;
  const [cs] = await Promise.all([
    dial(c as never, generateIdentity(), { role: 'core', version: '1.0.0', trust: () => true, handlers: {} }),
    listen(a as never, generateIdentity(), {
      role: 'agent',
      version: '1.0.0',
      admit: async () => ({ ok: true, handlers: { run: () => (served++, { ok: true }) } }),
    }),
  ]);
  // a frame that is no frame, then a good one right behind it (already on its way when the close is sent)
  cs.peer.call('run', {}, { timeout: 300 }).catch(() => {});
  a.emit('message', Buffer.alloc(40, 7).toString('base64'), false);
  await tick(30);
  assert.deepEqual(a.closed, { code: 4004, reason: 'bad frame' });
  assert.equal(served, 0, 'a call was served on a connection that had already refused a frame');
});

test('what ready says is signed: a server name, an enrolment or a version changed on the way fails the handshake', async () => {
  const run = async (change: (d: string) => string, o: { onboarding_key?: string; enroll?: boolean } = {}) => {
    const [a, c] = pair();
    const coreId = generateIdentity();
    let enrolled = false;
    c.change = (d) => (d.includes('"t":"ready"') ? change(d) : d);
    const coreSide = listen(c as never, coreId, {
      role: 'core',
      version: '1.0.0',
      admit: async () =>
        o.enroll
          ? { ok: true, enroll: true, handlers: { 'agent.enroll': () => ((enrolled = true), { server_id: 'web-1' }) } }
          : { ok: true, server_id: 'web-1', handlers: {} },
    });
    coreSide.catch(() => {});
    const agentSide = dial(a as never, generateIdentity(), {
      role: 'agent',
      version: '1.0.0',
      onboarding_key: o.onboarding_key,
      trust: (pub) => pub === coreId.pub,
      handlers: {},
    });
    const r = await agentSide.then(
      (s) => ({ ok: true as const, server_id: s.ready.server_id }),
      (e: Error) => ({ ok: false as const, why: e.message }),
    );
    return { r, enrolled, close: a.closed };
  };
  // untouched: the agent is told the server it is, by Core
  const plain = await run((d) => d);
  assert.deepEqual(plain.r, { ok: true, server_id: 'web-1' });
  // another name on the way: before, the agent logged it was connected as a server it is not
  const named = await run((d) => d.replace('"server_id":"web-1"', '"server_id":"db-9"'));
  assert.equal(named.r.ok, false, 'the agent took a server name Core never said');
  assert.match((named.r as { why: string }).why, /failed to prove its key/);
  assert.equal(named.close?.code, 4001);
  // the name taken out
  assert.equal((await run((d) => d.replace('"server_id":"web-1",', ''))).r.ok, false);
  // `enroll` taken out: before, an agent holding an onboarding key was quietly never enrolled
  const untouched = await run((d) => d, { enroll: true, onboarding_key: 'ok_a.b' });
  assert.equal(untouched.enrolled, true);
  const stripped = await run((d) => d.replace('"enroll":true,', ''), { enroll: true, onboarding_key: 'ok_a.b' });
  assert.equal(stripped.r.ok, false, 'an enrolment someone removed on the way went unnoticed');
  assert.equal(stripped.enrolled, false);
  // `enroll` put in where Core never asked: the onboarding key is not sent to a call Core does not serve
  assert.equal((await run((d) => d.replace('"t":"ready",', '"t":"ready","enroll":true,'), { onboarding_key: 'ok_a.b' })).r.ok, false);
  // the listener's version
  assert.equal(
    (await run((d) => d.replace('"version":"1.0.0"', '"version":"0.0.1"'))).r.ok,
    false,
    'a listener version changed on the way was taken',
  );
  // and a ready whose words are not plain text is no ready at all
  assert.equal((await run((d) => d.replace('"server_id":"web-1"', '"server_id":"web\\u0000-1"'))).r.ok, false);
});

test('a listener says its version only in ready, to a dialer it admitted: its hello, which anyone gets, has none', async () => {
  const [d, l] = pair();
  const agent = generateIdentity();
  const side = listen(l as never, agent, {
    role: 'agent',
    version: '1.2.3',
    admit: async () => ({ ok: false, reason: 'This agent does not trust that Core key' }),
  });
  side.catch(() => {});
  // a stranger with a key of their own: a well-formed hello, a valid signature, never admitted
  const out = dial(d as never, generateIdentity(), { role: 'core', version: '9.9.9', trust: () => true, handlers: {} }).then(
    () => 'in',
    (e: Error) => e.message,
  );
  assert.notEqual(await out, 'in');
  assert.ok(l.sent.length >= 1);
  for (const f of l.sent) assert.ok(!f.includes('1.2.3'), `the listener told a dialer it never admitted its version: ${f}`);
  assert.equal('version' in JSON.parse(l.sent[0]!), false);
  // a listener's hello that says a version is not this protocol's: the dialer stops before it signs
  const [d2, l2] = pair();
  const core = dial(d2 as never, generateIdentity(), { role: 'core', version: '1.0.0', trust: () => true, handlers: {} });
  await tick(5);
  const eph = generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  l2.send(
    JSON.stringify({
      t: 'hello',
      role: 'agent',
      pub: generateIdentity().pub,
      nonce: Buffer.alloc(32, 1).toString('base64'),
      eph,
      version: '1.0.0',
      protocol: PROTOCOL_VERSION,
    }),
  );
  await assert.rejects(core, /Unexpected handshake frame/);
  assert.ok(!d2.sent.some((f) => f.includes('"auth"')));
});

// the transcript and the keys as docs/AGENT_PROTOCOL.md writes them down, made here from the page alone
const field = (v: string) => {
  const b = Buffer.from(v, 'utf8');
  const n = Buffer.alloc(4);
  n.writeUInt32BE(b.length);
  return Buffer.concat([n, b]);
};
type H = { role: string; pub: string; nonce: string; eph: string; protocol: number; version?: string; name?: string; enroll?: boolean };
const T = (side: 'dialer' | 'listener', D: H, L: H, ready?: { server_id?: string; enroll?: boolean; version?: string }) => {
  const said = (h: H) => [h.role, h.pub, h.nonce, h.eph, String(h.protocol), h.version ?? ''];
  const parts = ['vigil-handshake-v4', side, ...said(D), D.name ?? '', D.enroll === true ? '1' : '0', ...said(L)];
  if (side === 'listener') parts.push(ready?.server_id ?? '', ready?.enroll === true ? '1' : '0', ready?.version ?? '');
  return createHash('sha256')
    .update(Buffer.concat(parts.map(field)))
    .digest();
};

test('the transcript is length-prefixed: both signatures verify over the encoding the protocol page writes down', async () => {
  const [a, c] = pair();
  const core = generateIdentity();
  const agent = generateIdentity();
  await Promise.all([
    listen(c as never, core, { role: 'core', version: '1.0.0', admit: async () => ({ ok: true, server_id: 'web-1', handlers: {} }) }),
    dial(a as never, agent, { role: 'agent', version: '1.0.1', name: 'web-1', trust: () => true, handlers: {} }),
  ]);
  const D = JSON.parse(a.sent[0]!) as H;
  const L = JSON.parse(c.sent[0]!) as H;
  const auth = JSON.parse(a.sent[1]!) as { sig: string };
  const ready = JSON.parse(c.sent[1]!) as { sig: string; server_id?: string; enroll?: boolean; version?: string };
  assert.ok(verify(null, T('dialer', D, L), importPub(agent.pub), Buffer.from(auth.sig, 'base64')), 'the dialer signed something else');
  assert.ok(
    verify(null, T('listener', D, L, ready), importPub(core.pub), Buffer.from(ready.sig, 'base64')),
    'the listener signed something else',
  );
  // a signature is for its side only
  assert.equal(verify(null, T('listener', D, L, ready), importPub(agent.pub), Buffer.from(auth.sig, 'base64')), false);
});

test("each direction has its own key from its own HKDF info: a frame opens with its direction's key and not the other's", async () => {
  const [c, a] = pair();
  const [cs] = await Promise.all([
    dial(c as never, generateIdentity(), { role: 'core', version: '1.0.0', trust: () => true, handlers: {} }),
    listen(a as never, generateIdentity(), {
      role: 'agent',
      version: '1.0.0',
      admit: async () => ({ ok: true, handlers: { echo: (p: unknown) => p } }),
    }),
  ]);
  assert.deepEqual(await cs.peer.call('echo', { v: 1 }), { v: 1 });
  // the two directions' first frames carry the same counter (1): under one key that would be one nonce used twice,
  // so the keys must differ, which shows as: neither side's frame opens with what opens the other's
  const fromCore = Buffer.from(
    c.sent.find((f) => !isPlain(f))!,
    'base64',
  );
  const fromAgent = Buffer.from(
    a.sent.find((f) => !isPlain(f))!,
    'base64',
  );
  assert.deepEqual(fromCore.subarray(0, 12), fromAgent.subarray(0, 12), 'both first frames are counter 1');
  const open = (key: Buffer, raw: Buffer) => {
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
  };
  // a second exchange with ephemeral keys this test holds, speaking the page's protocol by hand to a real listener
  const [d2, l2] = pair();
  const id = generateIdentity();
  const eph = generateKeyPairSync('x25519');
  const side = listen(l2 as never, generateIdentity(), {
    role: 'agent',
    version: '1.0.0',
    admit: async () => ({ ok: true, handlers: { echo: (p: unknown) => p } }),
  });
  const mine: H = {
    role: 'core',
    pub: id.pub,
    nonce: Buffer.alloc(32, 9).toString('base64'),
    eph: eph.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    version: '1.0.0',
    protocol: PROTOCOL_VERSION,
  };
  d2.send(JSON.stringify({ t: 'hello', ...mine }));
  await tick();
  const theirs = JSON.parse(l2.sent[0]!) as H;
  d2.send(JSON.stringify({ t: 'auth', sig: sign(null, T('dialer', mine, theirs), id.privateKey).toString('base64') }));
  const session = await side;
  const shared = diffieHellman({
    privateKey: eph.privateKey,
    publicKey: createPublicKey({ key: Buffer.from(theirs.eph, 'base64'), format: 'der', type: 'spki' }),
  });
  // made from the page: HKDF-SHA256(shared, salt T(dialer), info "<label> d2l" | "<label> l2d", 32)
  const [d2l, l2d] = ['d2l', 'l2d'].map((dir) =>
    Buffer.from(hkdfSync('sha256', shared, T('dialer', mine, theirs), `vigil-handshake-v4 ${dir}`, 32)),
  );
  session.peer.call('anything', {}, { timeout: 200 }).catch(() => {});
  await tick();
  const sealed = Buffer.from(
    l2.sent.find((f) => !isPlain(f))!,
    'base64',
  );
  assert.match(open(l2d!, sealed), /"m":"anything"/, "the listener's frame does not open with the key the page derives for its direction");
  assert.throws(() => open(d2l!, sealed), "the listener's frame opened with the dialer's key: one key both ways");
  assert.notDeepEqual(d2l, l2d);
});
