/** A call made with a signal that already fired never reaches the other side; one that ended lets go of its signal. */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { loopback } from '../src/rpc.ts';

test('a call made after its run was cancelled is not started', async () => {
  let started = 0;
  const [core] = loopback({ 'x.deploy': () => void started++ });
  const run = new AbortController();
  run.abort();
  await assert.rejects(core.call('x.deploy', {}, { signal: run.signal, timeout: 0 }), { code: 'cancelled' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(started, 0, 'the step did not run');
});

test('a call cancelled while it runs stops on the other side', async () => {
  let stopped = false;
  const [core] = loopback({
    'x.wait': (_p, ctx) => new Promise((res) => ctx.signal.addEventListener('abort', () => ((stopped = true), res(null)))),
  });
  const run = new AbortController();
  const call = core.call('x.wait', {}, { signal: run.signal, timeout: 0 });
  setTimeout(() => run.abort(), 20);
  await assert.rejects(call, { code: 'cancelled' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(stopped);
});

test('a finished call leaves no listener on its run’s signal', async () => {
  const [core] = loopback({ 'x.step': () => 1 });
  const run = new AbortController();
  for (let i = 0; i < 20; i++) await core.call('x.step', {}, { signal: run.signal });
  assert.equal(getEventListeners(run.signal, 'abort').length, 0);
});
