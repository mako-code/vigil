import type { ContainerListItem } from '@vigil/shared';

export type TimedContainer = Pick<ContainerListItem, 'name' | 'id' | 'status' | 'state' | 'server_id'>;

const UNIT: Record<string, number> = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };

/** Docker's "Up 18 seconds", "Up About a minute", "Up Less than a second", "Up 3 hours (healthy)" as seconds */
export function statusSeconds(status: string | undefined): number | undefined {
  const m = /^Up\s+(.+?)(?:\s+\(.*\))?$/i.exec(status ?? '');
  if (!m) return undefined;
  const it = m[1]!.toLowerCase();
  if (/^less than a second/.test(it)) return 0;
  const n = /^(?:about\s+)?(an?|\d+)\s+(second|minute|hour|day|week|month|year)s?/.exec(it);
  if (!n) return undefined;
  return (n[1] === 'a' || n[1] === 'an' ? 1 : Number(n[1])) * UNIT[n[2]!]!;
}

interface Start {
  key: string;
  source: string;
  at: number;
}

/** Docker retains StartedAt after exit. Only running containers have a live uptime. */
export function containerStart(
  c: TimedContainer | undefined,
  inspected: string | undefined,
  now: number,
  previous?: Start,
): Start | undefined {
  if (c?.state !== 'running') return;
  const key = c.id || `${c.server_id ?? ''}:${c.name}`;
  const prior = previous?.key === key ? previous : undefined;
  if (inspected && !inspected.startsWith('0001')) {
    if (prior?.source === inspected) return prior;
    const at = Date.parse(inspected);
    if (Number.isFinite(at)) return { key, source: inspected, at };
  }
  if (prior && prior.source === c.status) return prior;
  const seconds = statusSeconds(c.status);
  if (seconds === undefined) return;
  const age = seconds * 1000;
  let at = now - age;
  // A rounded status can move a start forward by nearly half the age. Preserve the earlier estimate
  // across that rounding, with one tick of slack. A larger jump is a new run.
  if (prior && Math.abs(prior.at - at) < Math.max(age * 0.6, 2000)) at = Math.min(prior.at, at);
  return { key, source: c.status, at };
}
