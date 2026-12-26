import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSeries } from '../src/pages/server/load-series.ts';

const now = Date.parse('2026-03-01T04:30:00Z');
const sample = (seconds: number, cpu: number) => ({
  ts: now - seconds * 1000,
  cpu,
  mem: 100 - cpu,
  rx: cpu * 1024,
  tx: cpu * 2048,
});

test('each server reading contributes once to the summary, even within a busy interval', () => {
  const rows = [sample(121, 20), sample(0, 2), sample(10, 98)];
  const series = loadSeries('local', '1h', rows, now);
  assert.equal(series.samples, 3);
  assert.deepEqual(series.cpu, { average: 40, peak: 98, latest: 2 });
  assert.deepEqual(series.mem, { average: 60, peak: 98, latest: 98 });
  assert.equal(series.rx.average, 40 * 1024);
  assert.equal(series.tx.peak, 98 * 2048);
  assert.equal(series.data.length, 60);
  assert.equal(series.data.at(-1)?.cpu, 50);
  assert.equal(series.data.at(-2)?.cpu, null);
  assert.equal(series.data.at(-3)?.cpu, 20);
});

test('live readings include both endpoints and preserve empty intervals', () => {
  const rows = [sample(601, 99), sample(600, 0), sample(0, 1), sample(-1, 95)];
  const live = loadSeries('node-a', 'live', rows, now);
  assert.equal(live.samples, 2);
  assert.equal(live.cpu.latest, 1);
  assert.equal(live.cpu.peak, 1);
  assert.equal(live.data.length, 40);
  assert.equal(live.data[0]?.cpu, 0);
  assert.equal(live.data.at(-1)?.at, now);
  assert.equal(live.data.at(-1)?.cpu, 1);
  const old = loadSeries('node-b', '7d', [sample(8 * 86400, 30)], now);
  assert.equal(old.samples, 0);
  assert.equal(old.data.length, 60);
  assert.ok(old.data.every((d) => d.mem === null && d.cpu === null));
});
