/** How often a schedule runs in a stretch of time, counted by the hour: one every few seconds is not listed run by run. */
import { nextRuns } from '@vigil/shared';

const HOUR = 3_600_000;

/** the values of a cron field from 0 to 59; undefined for a form not read here */
function values(field: string): number[] | undefined {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return undefined;
    const from = Number(m[1] ?? 0);
    // `5/15` goes on to the end, `5` is itself
    const to = m[1] === undefined || (m[2] === undefined && m[3]) ? 59 : Number(m[2] ?? from);
    for (let i = from; i <= to; i += Number(m[3] ?? 1) || 1) out.add(i);
  }
  return [...out];
}

/** The runs of a six-field cron in each stretch (`[from, to)`, in ms), in the order given. */
export function countRuns(cron: string, zone: string, stretches: { from: number; to: number }[]): number[] {
  const counts = stretches.map(() => 0);
  const first = Math.min(...stretches.map((x) => x.from));
  const last = Math.max(...stretches.map((x) => x.to));
  const [sec, min, ...rest] = cron.split(' ');
  const secs = values(sec ?? '');
  const mins = values(min ?? '');
  const add = (from: number, to: number, runs: () => number[], n: number) =>
    stretches.forEach((x, i) => {
      if (from >= x.from && to <= x.to) counts[i]! += n;
      else if (to > x.from && from < x.to) counts[i]! += runs().filter((at) => at >= x.from && at < x.to).length;
    });
  if (!secs || !mins) {
    for (const r of nextRuns('Cron', cron, zone, 1000, new Date(first - 1)).runs) add(r.getTime(), r.getTime(), () => [r.getTime()], 1);
    return counts;
  }
  // each hour it runs in, by its first moment: every one of them holds the same runs
  const hours = Math.ceil((last - first) / HOUR) + 2;
  for (const r of nextRuns('Cron', ['0', '0', ...rest].join(' '), zone, hours, new Date(first - HOUR)).runs) {
    const at = r.getTime();
    if (at >= last) break;
    add(at, at + HOUR, () => mins.flatMap((m) => secs.map((s) => at + m * 60_000 + s * 1000)), mins.length * secs.length);
  }
  return counts;
}
