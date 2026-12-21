/**
 * The handshake's onboarding and its limits: where an onboarding key travels, what a peer that has proven nothing may send, what a hello may hold and which calls an RPC peer serves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as handshake from '../src/node/handshake.ts';
import { generateIdentity, nonce } from '../src/node/keys.ts';
import { PROTOCOL_VERSION } from '../src/protocol.ts';
import { RpcPeer } from '../src/rpc.ts';
import { generateKeyPairSync } from 'node:crypto';

type Fake = EventEmitter & {
  readyState: number;
  peer: Fake;
  send(d: string): void;
  close(code?: number, reason?: string): void;
  sent: string[];
  closedWith?: [number | undefined, string | undefined];
};
function pair(): [Fake, Fake] {
  const mk = () =>
    Object.assign(new EventEmitter(), {
      readyState: 1,
      peer: null as unknown as Fake,
      sent: [] as string[],
      closedWith: undefined as [number | undefined, string | undefined] | undefined,
      send(this: Fake, d: string) {
        this.sent.push(d);
        queueMicrotask(() => this.peer.emit('message', d, false));
      },
      close(this: Fake, code?: number, reason?: string) {
        if (this.readyState === 3) return;
        this.closedWith = [code, reason];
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
const { dial, listen } = handshake;
const { HANDSHAKE_FRAME_MAX, plainWords } = handshake;
const eph = () => generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const SECRET = 'ob_0123456789.this-is-the-onboarding-secret';

test('an onboarding key never travels in the hello; it goes sealed, once the listener is proven and asks', async () => {
  const core = generateIdentity();
  const agent = generateIdentity();
  const [a, c] = pair();
  let got = '';
  const coreSide = listen(c as never, core, {
    role: 'core',
    version: 't',
    admit: async (h) => {
      assert.equal((h as { onboarding_key?: string }).onboarding_key, undefined, 'the hello holds the key');
      assert.equal(h.enroll, true, 'the dialer says it has one');
      return {
        ok: true,
        enroll: true,
        handlers: {
          'agent.enroll': (p: { onboarding_key: string }) => {
            got = p.onboarding_key;
            return { server_id: 'web-1' };
          },
        },
      };
    },
  });
  const s = await dial(a as never, agent, {
    role: 'agent',
    version: 't',
    name: 'web-1',
    onboarding_key: SECRET,
    trust: (pub) => pub === core.pub,
    handlers: {},
  });
  await coreSide;
  assert.equal(got, SECRET, 'the listener got the key over the channel');
  assert.equal(s.ready.server_id, 'web-1');
  for (const f of a.sent) assert.ok(!f.includes(SECRET), `the key went out in clear: ${f.slice(0, 80)}`);
});

test("whoever answers in Core's place (a key the agent does not trust) never gets the onboarding key", async () => {
  const impostor = generateIdentity();
  const core = generateIdentity();
  const agent = generateIdentity();
  const [a, c] = pair();
  let asked = false;
  const there = listen(c as never, impostor, {
    role: 'core',
    version: 't',
    admit: async () => ({ ok: true, enroll: true, handlers: { 'agent.enroll': () => ((asked = true), { server_id: 'x' }) } }),
  }).catch(() => null);
  await assert.rejects(
    dial(a as never, agent, { role: 'agent', version: 't', onboarding_key: SECRET, trust: (pub) => pub === core.pub, handlers: {} }),
    /does not trust/,
  );
  await there;
  assert.equal(asked, false);
  for (const f of a.sent) assert.ok(!f.includes(SECRET), 'the key went to a listener that is not Core');
});

test('a listener that does not ask is not sent the key (a server Core already knows)', async () => {
  const core = generateIdentity();
  const agent = generateIdentity();
  const [a, c] = pair();
  let asked = false;
  const there = listen(c as never, core, {
    role: 'core',
    version: 't',
    admit: async () => ({ ok: true, server_id: 'known', handlers: { 'agent.enroll': () => ((asked = true), {}) } }),
  });
  const s = await dial(a as never, agent, { role: 'agent', version: 't', onboarding_key: SECRET, trust: () => true, handlers: {} });
  await there;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked, false);
  assert.equal(s.ready.server_id, 'known');
  for (const f of a.sent) assert.ok(!f.includes(SECRET), 'the key went out in clear');
});

test('a peer that has proven nothing is cut off at a frame over 16 KiB, and at a pile of frames', async () => {
  const me = generateIdentity();
  {
    const [them, mine] = pair();
    const l = listen(mine as never, me, { role: 'agent', version: 't', admit: async () => ({ ok: false, reason: 'no' }) });
    them.send('x'.repeat(HANDSHAKE_FRAME_MAX + 1));
    await assert.rejects(l, /closed during handshake/);
    assert.equal(mine.closedWith?.[0], 4000);
  }
  {
    const [them, mine] = pair();
    const l = listen(mine as never, me, { role: 'agent', version: 't', admit: async () => ({ ok: false, reason: 'no' }) });
    // a well-formed hello, then frames nobody is waiting for while the listener waits for `auth`… the first is read,
    // the rest pile up
    them.send(
      JSON.stringify({
        t: 'hello',
        role: 'core',
        pub: generateIdentity().pub,
        nonce: nonce(),
        eph: eph(),
        version: 't',
        protocol: PROTOCOL_VERSION,
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    for (let i = 0; i < 12; i++) them.send(JSON.stringify({ t: 'ping' }));
    await assert.rejects(l);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(mine.readyState, 3, 'the socket stayed open under a pile of frames');
  }
});

test('a hello with a control character, a wrong type or an overlong field is refused; a refusal read from a peer is one plain line', async () => {
  const me = generateIdentity();
  const base = () =>
    ({
      t: 'hello',
      role: 'core',
      pub: generateIdentity().pub,
      nonce: nonce(),
      eph: eph(),
      version: 't',
      protocol: PROTOCOL_VERSION,
    }) as Record<string, unknown>;
  const bad: Record<string, unknown>[] = [
    { ...base(), name: 'web-1\u0000agent' },
    { ...base(), name: 'web-1\n2026-01-01T00:00:00.000Z Core connected from 10.0.0.1' },
    { ...base(), version: { toString: 1 } },
    { ...base(), version: 'v'.repeat(65) },
    { ...base(), name: 'n'.repeat(129) },
    { ...base(), pub: 12 },
    { ...base(), role: 'root' },
    { ...base(), eph: ['x'] },
  ];
  for (const h of bad) {
    const [them, mine] = pair();
    const l = listen(mine as never, me, { role: 'agent', version: 't', admit: async () => ({ ok: true, handlers: {} }) });
    them.send(JSON.stringify(h));
    await assert.rejects(l, /Malformed hello/, JSON.stringify(h).slice(0, 90));
  }
  // the dialer's side: what a listener says in a reject reaches a log as one line
  const [a, c] = pair();
  c.once('message', () =>
    c.send(
      JSON.stringify({ t: 'reject', reason: 'no\n2026-01-01T00:00:00.000Z Connected to Core at wss://evil\u001b[2J' + 'x'.repeat(2000) }),
    ),
  );
  const e = await dial(a as never, me, { role: 'agent', version: 't', trust: () => true, handlers: {} }).then(
    () => null,
    (x: Error) => x,
  );
  assert.ok(e && !/[\n\u001b]/.test(e.message) && e.message.length < 400, e?.message.slice(0, 120));
  assert.equal(plainWords('a\r\nb\u0007c'), 'a b c');
});

test('an RPC peer serves the calls its owner listed, never what every object has', async () => {
  const out: any[] = [];
  const p = new RpcPeer((t) => out.push(JSON.parse(t)), {});
  for (const [i, m] of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'].entries())
    p.receive(JSON.stringify({ t: 'req', id: i + 1, m, p: { a: 1 } }));
  p.receive(JSON.stringify({ t: 'req', id: 9, m: { toString: 'x' }, p: {} }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(out.length, 6);
  for (const f of out) assert.deepEqual([f.ok, f.e?.code], [false, 'unknown_method'], JSON.stringify(f));
});
