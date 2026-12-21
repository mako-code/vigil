import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appServer, appSwarm, isAppHostOffline } from '../src/lib/destinations.ts';

const ready = { id: 'a', name: 'first', state: 'Ok', info: {}, can_attach: true };
const other = { ...ready, id: 'b', name: 'second', state: 'Unreachable' };

test('both app forms prefer a ready server with Attach and Docker', () => {
  const blocked = [
    { ...ready, can_attach: false },
    { ...ready, can_attach: undefined },
    { ...ready, state: 'Disabled' },
    { ...ready, info: { docker: false } },
  ];
  assert.equal(appServer(blocked, ''), undefined);
  assert.equal(appServer([...blocked, other], ''), other);
  assert.equal(appServer([other, ready], ''), ready);
  assert.equal(appServer([other, ready], other.id), other);
  assert.equal(appServer([other, ready], other.name), other);
  for (const unavailable of blocked) assert.equal(appServer([unavailable, other], ready.id), undefined);
  assert.equal(appServer([other], ready.id), undefined);
});

test('a swarm with View alone is neither a choice nor an implicit fallback', () => {
  const restricted = { ...ready, can_attach: false };
  assert.deepEqual(appSwarm([restricted, other], ''), { available: [other], swarm: other });
  assert.equal(appSwarm([other, { ...ready, state: 'Healthy' }], '').swarm?.id, ready.id);
  assert.equal(appSwarm([restricted, other], ready.id).swarm, undefined);
  assert.equal(appSwarm([other], ready.id).swarm, undefined);
});

test('actions wait for an offline, disabled or Docker-free host, but a hidden host reveals nothing', () => {
  assert.equal(isAppHostOffline(ready), false);
  assert.equal(isAppHostOffline(other), true);
  assert.equal(isAppHostOffline({ ...ready, state: 'Disabled' }), true);
  assert.equal(isAppHostOffline({ ...ready, info: { docker: false } }), true);
  assert.equal(isAppHostOffline(undefined), false);
});
