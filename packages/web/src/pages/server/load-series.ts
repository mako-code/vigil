import type { StatsPoint } from '../../lib/store';

export type LoadRange = 'live' | '1h' | '6h' | '24h' | '7d';
export const HOURS: Record<LoadRange, number> = { live: 1 / 6, '1h': 1, '6h': 6, '24h': 24, '7d': 168 };

/** Use every reading for the figures. Only the plotted lines are reduced to even time intervals. */
export function loadSeries(server: string, range: LoadRange, rows: StatsPoint[], now = Date.now()) {
  // At the normal 15s cadence there are 40 readings in the ten-minute live window.
  const count = range === 'live' ? 40 : 60;
  const duration = HOURS[range] * 3_600_000;
  const from = now - duration;
  const step = duration / count;
  const buckets = Array.from({ length: count }, () => ({ n: 0, cpu: 0, mem: 0 }));
  const samples = rows.filter((r) => r.ts >= from && r.ts <= now);
  let latest: StatsPoint | undefined;
  for (const sample of samples) {
    if (!latest || sample.ts >= latest.ts) latest = sample;
    const i = Math.min(count - 1, Math.floor((sample.ts - from) / step));
    const bucket = buckets[i]!;
    bucket.n++;
    bucket.cpu += sample.cpu;
    bucket.mem += sample.mem;
  }
  const summary = (key: 'cpu' | 'mem' | 'rx' | 'tx') => {
    let peak = 0;
    let sum = 0;
    for (const sample of samples) {
      peak = Math.max(peak, sample[key]);
      sum += sample[key];
    }
    return { peak, average: samples.length ? sum / samples.length : 0, latest: latest?.[key] ?? 0 };
  };
  return {
    server,
    range,
    samples: samples.length,
    cpu: summary('cpu'),
    mem: summary('mem'),
    rx: summary('rx'),
    tx: summary('tx'),
    data: buckets.map((b, i) => ({
      at: from + (i + 1) * step,
      cpu: b.n ? b.cpu / b.n : null,
      mem: b.n ? b.mem / b.n : null,
    })),
  };
}
