/**
 * The Core ↔ agent handshake: a real exchange works and its channel is sealed; the signing-oracle
 * attack on it fails; tampered and replayed frames end the connection.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { dial, listen } from '../src/node/handshake.ts';
import { generateIdentity } from '../src/node/keys.ts';
import { PROTOCOL_VERSION } from '../src/protocol.ts';

type Fake = EventEmitter & {
  readyState: number;
  peer: Fake;
  send(d: string): void;
  close(): void;
  sent: string[];
  tap?: (d: string) => string | null;
};
function pair(): [Fake, Fake] {
  const mk = () =>
    Object.assign(new EventEmitter(), {
      readyState: 1,
      peer: null as unknown as Fake,
      sent: [] as string[],
      tap: undefined as ((d: string) => string | null) | undefined,
      send(this: Fake, d: string) {
        this.sent.push(d);
        const out = this.tap ? this.tap(d) : d;
        if (out !== null) queueMicrotask(() => this.peer.emit('message', out, false));
      },
      close(this: Fake) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.emit('close', 1000, '');
        this.peer.readyState = 3;
        this.peer.emit('close', 1000, '');
      },
    }) as Fake;
  const a = mk();
  const b = mk();
  a.peer = b;
  b.peer = a;
  return [a, b];
}
const recv = (ws: Fake) => new Promise<any>((r) => ws.once('message', (d: string) => r(JSON.parse(d))));

test('a real handshake admits, and the channel carries calls sealed', async () => {
  const core = generateIdentity();
  const agent = generateIdentity();
  const [c, a] = pair();
  const agentSide = listen(a as never, agent, {
    role: 'agent',
    version: 't',
    admit: async (h) =>
      h.pub === core.pub ? { ok: true, handlers: { echo: (p: { x: string }) => ({ y: p.x }) } } : { ok: false, reason: 'no' },
  });
  const coreSide = await dial(c as never, core, { role: 'core', version: 't', trust: (pub) => pub === agent.pub, handlers: {} });
  await agentSide;
  const r = await coreSide.peer.call('echo', { x: 'secret-payload-123' });
  assert.deepEqual(r, { y: 'secret-payload-123' });
  // nothing after the handshake travels in clear
  assert.ok(!c.sent.slice(2).some((f) => f.includes('secret-payload-123')), 'the channel is not sealed');
});

test('a signature from the real Core cannot be replayed to an agent', async () => {
  const core = generateIdentity();
  const agent = generateIdentity();
  const attacker = generateIdentity();
  let ran = false;
  // the real agent, trusting only Core's key
  const [agentSock, toAgent] = pair();
  const agentSession = listen(agentSock as never, agent, {
    role: 'agent',
    version: 'x',
    admit: async (h) =>
      h.role === 'core' && h.pub === core.pub
        ? { ok: true, handlers: { 'command.run': () => ((ran = true), { ok: true }) } }
        : { ok: false, reason: 'untrusted' },
  }).catch((e: Error) => e);
  // the real Core, listening for agents
  const [coreSock, toCore] = pair();
  const coreSession = listen(coreSock as never, core, {
    role: 'core',
    version: 'x',
    admit: async () => ({ ok: false, reason: 'unknown' }),
  }).catch((e: Error) => e);
  // the attacker claims to be Core to the agent, and relays the agent's challenge to Core as an agent
  const nonce = Buffer.alloc(32, 7).toString('base64');
  toAgent.send(JSON.stringify({ t: 'hello', role: 'core', pub: core.pub, nonce, eph: 'x', version: 'x', protocol: PROTOCOL_VERSION }));
  const agentHello = await recv(toAgent);
  assert.equal(agentHello.sig, undefined, 'the listener signed before the dialer proved anything');
  toCore.send(
    JSON.stringify({
      t: 'hello',
      role: 'agent',
      pub: attacker.pub,
      nonce: agentHello.nonce,
      eph: agentHello.eph,
      version: 'x',
      protocol: PROTOCOL_VERSION,
    }),
  );
  const coreHello = await recv(toCore);
  assert.equal(coreHello.sig, undefined, 'Core signed for an unauthenticated dialer');
  // whatever the attacker has, it is not Core's signature over the agent's transcript
  toAgent.send(JSON.stringify({ t: 'auth', sig: Buffer.alloc(64, 1).toString('base64') }));
  const out = await agentSession;
  assert.ok(out instanceof Error, 'the agent admitted the attacker');
  assert.equal(ran, false);
  toCore.close();
  await coreSession;
});

test('a tampered or replayed frame ends the connection', async () => {
  const core = generateIdentity();
  const agent = generateIdentity();
  const [c, a] = pair();
  const agentSide = listen(a as never, agent, {
    role: 'agent',
    version: 't',
    admit: async () => ({ ok: true, handlers: { ping2: () => 'pong' } }),
  });
  const s = await dial(c as never, core, { role: 'core', version: 't', trust: () => true, handlers: {} });
  await agentSide;
  assert.equal(await s.peer.call('ping2', {}), 'pong');
  // replay the last frame Core sent
  const last = c.sent[c.sent.length - 1];
  let closed = false;
  a.once('close', () => (closed = true));
  c.peer.emit('message', last, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(closed, 'a replayed frame was accepted');
});
