import test from 'node:test';
import assert from 'node:assert/strict';
import { containerStart, type TimedContainer } from '../src/lib/container-start.ts';

const c: TimedContainer = { id: 'replica-1', name: 'db', state: 'running', status: 'Up 18 seconds (healthy)' };
const now = Date.parse('2026-03-01T04:30:00Z');

test('a clock tick and a coarse new reading preserve the original estimate, a restart does not', () => {
  const first = containerStart(c, undefined, now);
  assert.equal(first?.at, now - 18_000);
  const later = now + 65_000;
  assert.equal(containerStart(c, undefined, later, first), first);
  const next = containerStart({ ...c, status: 'Up About a minute' }, undefined, later, first);
  assert.equal(next?.at, first?.at);
  const restart = containerStart({ ...c, status: 'Up Less than a second' }, undefined, later, next);
  assert.equal(restart?.at, later);
});

test('inspection takes precedence while running and never counts past exit', () => {
  const inspected = '2026-03-01T04:29:55.800Z';
  const first = containerStart(c, inspected, now);
  assert.equal(first?.at, Date.parse(inspected));
  assert.equal(containerStart({ ...c, state: 'exited' }, inspected, now, first), undefined);
  for (const invalid of ['0001-01-01T00:00:00Z', '']) {
    assert.equal(containerStart(c, invalid, now)?.at, now - 18_000);
  }
  assert.equal(containerStart({ ...c, status: 'starting' }, undefined, now), undefined);
});

test('a replacement container and another host get independent clocks', () => {
  const first = containerStart(c, undefined, now);
  const later = now + 20_000;
  assert.equal(containerStart({ ...c, id: 'replica-2' }, undefined, later, first)?.at, later - 18_000);
  const row = { ...c, id: '', server_id: 'a' };
  const hostA = containerStart(row, undefined, now);
  assert.equal(containerStart({ ...row, server_id: 'b' }, undefined, later, hostA)?.at, later - 18_000);
});
