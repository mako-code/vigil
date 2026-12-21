/**
 * The connection's protocol: the fingerprint people compare, pings that must be answered, what an agent's answer may weigh, and the protocol, whose number and version
 * are signed, with no key in a hello and no other protocol spoken.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as handshake from '../src/node/handshake.ts';
import { fingerprint, generateIdentity, nonce } from '../src/node/keys.ts';
import { PROTOCOL_VERSION } from '../src/protocol.ts';
import * as rpc from '../src/rpc.ts';

type Fake = EventEmitter & {
  readyState: number;
  peer: Fake;
  send(d: string): void;
  close(code?: number, reason?: string): void;
  sent: string[];
  change?: (d: string) => string;
};
/** two sockets in memory; `change` on one rewrites what it sends on the way (someone between the two) */
function pair(): [Fake, Fake] {
  const mk = () =>
    Object.assign(new EventEmitter(), {
      readyState: 1,
      peer: null as unknown as Fake,
      sent: [] as string[],
      change: undefined as ((d: string) => string) | undefined,
      send(this: Fake, d: string) {
        this.sent.push(d);
        const out = this.change ? this.change(d) : d;
        queueMicrotask(() => this.peer.emit('message', out, false));
      },
      close(this: Fake, code?: number, reason?: string) {
        if (this.readyState === 3) return;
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
const { keepAlive } = handshake;
const { answerMax } = rpc;
const eph = () => generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const both = (a: Fake, c: Fake, o: { agentVersion?: string; protocol?: number } = {}) => {
  const core = generateIdentity();
  const agent = generateIdentity();
  const coreSide = listen(c as never, core, { role: 'core', version: '1.0.0', admit: async () => ({ ok: true, handlers: {} }) });
  const agentSide = dial(a as never, agent, {
    role: 'agent',
    version: o.agentVersion ?? '1.0.0',
    trust: () => true,
    handlers: {},
    ...(o.protocol ? { protocol: o.protocol } : {}),
  } as never);
  return { coreSide, agentSide };
};

test('the fingerprint is the first 16 bytes of SHA-256 over the raw key, in eight groups, whatever the spelling', () => {
  const id = generateIdentity();
  const raw = Buffer.from(id.publicKey.export({ format: 'jwk' }).x!, 'base64url');
  assert.equal(raw.length, 32);
  const want = createHash('sha256').update(raw).digest('hex').slice(0, 32).match(/.{4}/g)!.join(':');
  assert.equal(fingerprint(id.pub), want);
  assert.match(fingerprint(id.pub), /^([0-9a-f]{4}:){7}[0-9a-f]{4}$/, 'eight groups of four: 128 bits, not 64');
  // the same key without its base64 padding is the same key
  assert.equal(fingerprint(id.pub.replace(/=+$/, '')), want);
  assert.notEqual(fingerprint(generateIdentity().pub), want);
  // what is no key still gets a mark, never a throw from a log line
  assert.match(fingerprint('not a key'), /^([0-9a-f]{4}:){7}[0-9a-f]{4}$/);
});

test('a version changed on the way fails the handshake (each side signs what both said)', async () => {
  // untouched, the two shake hands
  {
    const [a, c] = pair();
    const { coreSide, agentSide } = both(a, c);
    const [cs, as] = await Promise.all([coreSide, agentSide]);
    assert.equal(cs.peerHello.protocol, PROTOCOL_VERSION);
    assert.equal(as.peerHello.protocol, PROTOCOL_VERSION);
  }
  // someone between them rewrites the agent's version in its hello: Core would store and show a version the agent never said
  {
    const [a, c] = pair();
    a.change = (d) => (d.includes('"t":"hello"') ? d.replace('"version":"1.0.0"', '"version":"9.9.9"') : d);
    const { coreSide, agentSide } = both(a, c);
    const r = await Promise.allSettled([coreSide, agentSide]);
    assert.equal(r[0].status, 'rejected', 'Core admitted a hello whose version was changed on the way');
    assert.match(String((r[0] as PromiseRejectedResult).reason?.message), /bad signature/);
    assert.equal(r[1].status, 'rejected');
  }
  // and Core's version, on its way to the agent
  {
    const [a, c] = pair();
    // (a listener says its version in `ready`, which it signs)
    c.change = (d) => (d.includes('"t":"ready"') ? d.replace('"version":"1.0.0"', '"version":"0.0.1"') : d);
    const { coreSide, agentSide } = both(a, c);
    const r = await Promise.allSettled([coreSide, agentSide]);
    assert.equal(r[1].status, 'rejected', 'the agent took a Core whose version was changed on the way');
  }
});

test('one protocol is spoken: another number is refused before anything is signed, saying which side to upgrade', async () => {
  const OLD = PROTOCOL_VERSION - 1;
  const words = new RegExp(
    `The agent speaks protocol ${OLD}; this side speaks protocol ${PROTOCOL_VERSION} only: upgrade this agent to Core's version`,
  );
  // a dialer that says the protocol before (an agent of before): Core refuses in words, and signs nothing
  const [a, c] = pair();
  const coreSide = listen(c as never, generateIdentity(), {
    role: 'core',
    version: '1.0.0',
    admit: async () => ({ ok: true, handlers: {} }),
  });
  a.send(
    JSON.stringify({ t: 'hello', role: 'agent', pub: generateIdentity().pub, nonce: nonce(), eph: eph(), version: '0.1.0', protocol: OLD }),
  );
  await assert.rejects(coreSide, words);
  assert.equal(c.sent.length, 1);
  assert.equal(JSON.parse(c.sent[0]!).t, 'reject');
  assert.ok(!c.sent.some((f) => f.includes('"sig"')), 'Core signed for a peer of another protocol');
  // a listener that says the protocol before (Core dialling an agent of before): the dialer stops, in words, before it signs
  const [d, l] = pair();
  const core = dial(d as never, generateIdentity(), { role: 'core', version: '1.0.0', trust: () => true, handlers: {} });
  await new Promise((r) => setTimeout(r, 5));
  l.send(JSON.stringify({ t: 'hello', role: 'agent', pub: generateIdentity().pub, nonce: nonce(), eph: eph(), protocol: OLD }));
  await assert.rejects(core, words);
  assert.ok(!d.sent.some((f) => f.includes('"auth"')), 'the dialer signed for a peer of another protocol');
});

test('a hello that carries an onboarding key (in clear) is refused; nothing reads one there', async () => {
  const [a, c] = pair();
  let asked = false;
  const coreSide = listen(c as never, generateIdentity(), {
    role: 'core',
    version: '1.0.0',
    admit: async () => {
      asked = true;
      return { ok: true, handlers: {} };
    },
  });
  a.send(
    JSON.stringify({
      t: 'hello',
      role: 'agent',
      pub: generateIdentity().pub,
      nonce: nonce(),
      eph: eph(),
      version: '1.0.0',
      protocol: PROTOCOL_VERSION,
      name: 'x',
      onboarding_key: 'ob_1.secret',
    }),
  );
  await assert.rejects(coreSide, /Malformed hello/);
  assert.equal(asked, false);
});

test('a connection whose pings go unanswered is ended within three intervals; one that answers stays', async () => {
  const mk = (answers: boolean) => {
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      pings: 0,
      ended: 0,
      ping(this: any) {
        this.pings++;
        if (answers) setTimeout(() => this.emit('pong'), 2);
      },
      terminate(this: any) {
        this.ended = Date.now();
        this.readyState = 3;
        this.emit('close');
      },
    });
    return ws;
  };
  const dead = mk(false);
  const live = mk(true);
  const t0 = Date.now();
  let said = 0;
  keepAlive(dead as never, { every: 40, within: 80, onDead: (ms) => (said = ms) });
  const stop = keepAlive(live as never, { every: 40, within: 80 });
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(dead.ended, 'a connection that never answered a ping is still open');
  assert.ok(dead.ended - t0 <= 40 * 3 + 60, `ended after ${dead.ended - t0} ms`);
  assert.ok(said > 80);
  assert.ok(dead.pings >= 1 && dead.pings <= 3);
  assert.equal(live.ended, 0, 'a connection that answers was ended');
  assert.ok(live.pings >= 5);
  stop();
});

test('an answer or an event over what its call may weigh is dropped: the call fails, the callee is told to stop', async () => {
  assert.equal(answerMax('system.stats'), 8 * 1024 * 1024);
  assert.equal(answerMax('compose.deploy'), 32 * 1024 * 1024);
  assert.equal(answerMax('docker.container.logs'), 32 * 1024 * 1024);
  assert.equal(answerMax('constructor'), 8 * 1024 * 1024);
  const sent: any[] = [];
  const caps: number[] = [];
  const core = new rpc.RpcPeer((t) => sent.push(JSON.parse(t)));
  core.capAnswers((bytes) => caps.push(bytes));
  // nothing waiting: the default
  assert.equal(caps.at(-1), 8 * 1024 * 1024);
  const small = core.call('system.stats', {} as never, { timeout: 0 });
  const req = sent.find((f) => f.t === 'req');
  // a compromised agent answers a small call with 9 MiB
  core.receive(JSON.stringify({ t: 'res', id: req.id, ok: true, r: 'x'.repeat(9 * 1024 * 1024) }));
  await assert.rejects(small, (e: Error & { code?: string }) => e.code === 'too_large' && /system\.stats/.test(e.message));
  assert.ok(sent.some((f) => f.t === 'cancel' && f.id === req.id));
  // while a run waits the socket may take its answer; once it is done, the default again
  const events: unknown[] = [];
  const run = core.call('compose.deploy', {} as never, { timeout: 0, onEvent: (d) => events.push(d) });
  assert.equal(caps.at(-1), 32 * 1024 * 1024);
  const id = sent.filter((f) => f.t === 'req').at(-1).id;
  core.receive(JSON.stringify({ t: 'evt', id, d: { kind: 'out', text: 'ok' } }));
  assert.equal(events.length, 1);
  // an event of 3 MiB (a log line is not that)
  core.receive(JSON.stringify({ t: 'evt', id, d: { kind: 'out', text: 'y'.repeat(3 * 1024 * 1024) } }));
  await assert.rejects(run, (e: Error & { code?: string }) => e.code === 'too_large');
  assert.equal(events.length, 1, 'the oversized event reached its listener');
  assert.equal(caps.at(-1), 8 * 1024 * 1024);
  // a peer that is not capped (an agent, taking a deploy's files from Core) is as before
  const agent = new rpc.RpcPeer(() => {});
  const big = agent.call('x', {}, { timeout: 0 });
  agent.receive(JSON.stringify({ t: 'res', id: 1, ok: true, r: 'x'.repeat(9 * 1024 * 1024) }));
  assert.equal(((await big) as string).length, 9 * 1024 * 1024);
});
