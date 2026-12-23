import { cronSteps, toCron } from '@vigil/shared';

/**
 * What a schedule says, read once (no words: lib/schedule-words says it in the person's language): the shared
 * describeCron's readings ("Every day at 03:00", "Every 15 minutes"), as data. A cron it cannot read is `raw`.
 */
export type Reading =
  | { k: 'minutes' | 'seconds' | 'hours'; n: number }
  | { k: 'hour' }
  /** a step that does not fit its hour or day: the times it runs at */
  | { k: 'hourAt' | 'dayAt'; at: string[] }
  | { k: 'day' | 'weekdays'; time: string }
  | { k: 'days'; days: number[]; time: string }
  | { k: 'monthly'; day: string; time: string }
  | { k: 'raw'; text: string };

export function readCron(cron: string): Reading {
  const p = cron.trim().split(/\s+/);
  if (p.length !== 6) return { k: 'raw', text: cron };
  const [sec, min, hour, dom, mon, dow] = p as [string, string, string, string, string, string];
  const time =
    /^\d+$/.test(hour) && /^\d+$/.test(min)
      ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}${sec !== '0' ? `:${sec.padStart(2, '0')}` : ''}`
      : null;
  const daily = dom === '*' && mon === '*' && dow === '*';
  const step = daily ? cronSteps(sec, min, hour) : undefined;
  if (step?.even) return { k: step.unit, n: step.n };
  if (step && step.unit !== 'seconds') return { k: step.unit === 'hours' ? 'dayAt' : 'hourAt', at: step.at };
  if (step || (!daily && hour.includes('*'))) return { k: 'raw', text: cron };
  if (min === '0' && hour === '*' && sec === '0') return { k: 'hour' };
  if (!time) return { k: 'raw', text: cron };
  if (dom === '*' && mon === '*' && dow === '*') return { k: 'day', time };
  if (dom === '*' && mon === '*' && dow === '1-5') return { k: 'weekdays', time };
  if (dom === '*' && mon === '*' && /^[0-6](,[0-6])*$/.test(dow)) return { k: 'days', days: dow.split(',').map(Number), time };
  if (/^\d+$/.test(dom) && mon === '*' && dow === '*') return { k: 'monthly', day: dom, time };
  return { k: 'raw', text: cron };
}

/** a schedule as written (English or cron) read; nothing for none, as written when it cannot be read */
export function readSchedule(format: string | undefined, schedule: string | undefined): Reading | undefined {
  if (!schedule) return undefined;
  try {
    return readCron(toCron(format === 'Cron' ? 'Cron' : 'English', schedule));
  } catch {
    return { k: 'raw', text: schedule };
  }
}

const clockIn = (zone: string | undefined, at: number) =>
  new Date(at).toLocaleString('en', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' });
/**
 * The zone to say beside a schedule's words: its own, when a clock there shows another time than one here does at `at`
 * (the run's moment is said in the person's own time, the words are in the schedule's). None for a schedule that names
 * no time of the day (every 15 minutes).
 */
export function zoneToSay(r: Reading | undefined, zone: string, at: number, here?: string): string | undefined {
  if (!r || ['minutes', 'seconds', 'hours', 'hour', 'hourAt'].includes(r.k)) return undefined;
  try {
    return clockIn(zone, at) === clockIn(here, at) ? undefined : zone;
  } catch {
    // a zone this browser does not know
    return zone;
  }
}
