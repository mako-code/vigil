/**
 * Schedules in plain English or six-field cron (with seconds), and maintenance windows. English is turned
 * into cron here (the browser shows the reading as you type; Core runs it with croner).
 */
import { Cron } from 'croner';
import type { Coded } from './i18n/core.ts';
import type { ScheduleFormat } from './common.ts';
import type { MaintenanceWindow } from './common-schema.ts';

/**
 * How every schedule a person writes is read: day of month or weekday (cron's own rule), and a step that starts at a
 * number (`5/15`: 5, 20, 35, 50). The same option would also read a step with no start (`/10`) as one from the field's
 * first value; `toCron` refuses that first, as the docs never offer it.
 */
export const CRON_READING = { legacyMode: true, sloppyRanges: true } as const;

const DAYS: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parseTime(s: string): { h: number; m: number; sec: number } | null {
  const t = s.trim().toLowerCase().replace(/\./g, '');
  if (t === 'midnight') return { h: 0, m: 0, sec: 0 };
  if (t === 'noon' || t === 'midday') return { h: 12, m: 0, sec: 0 };
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const sec = Number(m[3] ?? 0);
  if (m[4] === 'pm' && h < 12) h += 12;
  if (m[4] === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59 || sec > 59) return null;
  return { h, m: min, sec };
}

function ordinalDay(s: string): number | null {
  const m = s.match(/^(\d{1,2})(st|nd|rd|th)?$/);
  if (!m) return null;
  const d = Number(m[1]);
  return d >= 1 && d <= 31 ? d : null;
}

/**
 * Why a schedule cannot be read: its code (`err.schedule.*`) and the same in English. The English stands here too, or
 * the pages that list schedules would load every message Core has.
 */
class Unread extends Error {
  said: Coded;
  constructor(code: string, english: string, params?: Record<string, unknown>) {
    super(english);
    this.said = params ? { code, params } : { code };
  }
}
const unread = (e: unknown): { error: string; said?: Coded } =>
  e instanceof Unread ? { error: e.message, said: e.said } : { error: (e as Error).message };

/**
 * "Every N seconds, minutes, hours" as cron, which counts from the start of the minute, the hour or the day: 60 minutes
 * are an hour, 24 hours a day, and what cron cannot count (90 minutes) is refused with that as the reason.
 */
function every(n: number, unit: 'seconds' | 'minutes' | 'hours', input: string, minute = 0): string {
  if (unit === 'seconds' && n >= 60 && n % 60 === 0) return every(n / 60, 'minutes', input);
  if (unit === 'minutes' && n >= 60 && n % 60 === 0) return every(n / 60, 'hours', input);
  const most = unit === 'hours' ? 24 : 59;
  if (n < 1 || n > most)
    throw new Unread(
      'err.schedule.every',
      `"${input}" cannot be counted: a schedule starts again with every ${unit === 'seconds' ? 'minute' : unit === 'minutes' ? 'hour' : 'day'}. Write 1 to ${most} ${unit}, or several schedules.`,
      { input, unit, most },
    );
  if (unit === 'seconds') return `*/${n} * * * * *`;
  if (unit === 'minutes') return `0 */${n} * * * *`;
  return n === 24 ? `0 ${minute} 0 * * *` : `0 ${minute} */${n} * * *`;
}

/**
 * English to six-field cron ("sec min hour dom month dow"). Understands: every N seconds/minutes/hours,
 * hourly/daily/weekly/monthly, every day at T, every <weekday>[, <weekday> and <weekday>] at T, weekdays,
 * weekends, every month on the Nth at T, at T (daily), with times like 03:00, 3am, 3:30 pm, noon, midnight.
 */
export function englishToCron(input: string): string {
  let s = input.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^run /, '');
  if (!s) throw new Unread('err.schedule.empty', 'The schedule is empty');
  s = s.replace(/^every day/, 'daily').replace(/^each /, 'every ');
  let m: RegExpMatchArray | null;

  if ((m = s.match(/^every (\d+) ?(s|sec|secs|second|seconds)$/))) return every(Number(m[1]), 'seconds', input);
  if (s === 'every second') return '* * * * * *';
  if ((m = s.match(/^every (\d+) ?(m|min|mins|minute|minutes)$/))) return every(Number(m[1]), 'minutes', input);
  if (s === 'every minute') return '0 * * * * *';
  if ((m = s.match(/^every (\d+) ?(h|hr|hrs|hour|hours)(?: at :?(\d{1,2}))?$/)))
    return every(Number(m[1]), 'hours', input, Number(m[3] ?? 0));
  if (s === 'every hour' || s === 'hourly') return '0 0 * * * *';
  if ((m = s.match(/^(?:every hour|hourly) at :?(\d{1,2})$/))) return `0 ${Number(m[1])} * * * *`;

  const atPart = (rest: string | undefined) => {
    if (!rest) return { h: 0, m: 0, sec: 0 };
    const t = parseTime(rest);
    if (!t) throw new Unread('err.schedule.time', `I couldn't read the time "${rest}"`, { rest });
    return t;
  };

  if ((m = s.match(/^(?:daily|every night|nightly)(?: at (.+))?$/)) || (m = s.match(/^at (.+)$/))) {
    const t = atPart(m[1]);
    return `${t.sec} ${t.m} ${t.h} * * *`;
  }
  if ((m = s.match(/^(?:every )?(weekdays?|workdays?)(?: at (.+))?$/))) {
    const t = atPart(m[2]);
    return `${t.sec} ${t.m} ${t.h} * * 1-5`;
  }
  if ((m = s.match(/^(?:every )?(weekends?)(?: at (.+))?$/))) {
    const t = atPart(m[2]);
    return `${t.sec} ${t.m} ${t.h} * * 0,6`;
  }
  if ((m = s.match(/^weekly(?: at (.+))?$/))) {
    const t = atPart(m[1]);
    return `${t.sec} ${t.m} ${t.h} * * 0`;
  }
  if ((m = s.match(/^(?:monthly|every month)(?: on the (\w+))?(?: at (.+))?$/))) {
    const d = m[1] ? ordinalDay(m[1]) : 1;
    if (d === null) throw new Unread('err.schedule.day', `I couldn't read the day "${m[1]}"`, { day: m[1] });
    const t = atPart(m[2]);
    return `${t.sec} ${t.m} ${t.h} ${d} * *`;
  }
  const at = s.indexOf(' at ');
  const weekdays = (at < 0 ? s : s.slice(0, at)).replace(/^(?:every |on )/, '');
  if (/^[a-z ,]+$/.test(weekdays)) {
    const names = weekdays
      .split(/,|and|&/)
      .map((x) => x.trim().replace(/s$/, ''))
      .filter(Boolean);
    const days = names.map((n) => DAYS[n] ?? DAYS[n + 's']);
    if (days.length && days.every((d) => d !== undefined)) {
      const t = atPart(at < 0 ? undefined : s.slice(at + 4));
      return `${t.sec} ${t.m} ${t.h} * * ${[...new Set(days)].sort().join(',')}`;
    }
  }
  throw new Unread(
    'err.schedule.words',
    `I couldn't read "${input}". Try "every day at 03:00", "every monday at 9am" or "every 15 minutes".`,
    { input },
  );
}

/** Each cron field's name and the values a step may start at (a weekday step starts at 0 to 6: Sunday is 0). */
const FIELDS: [string, number, number][] = [
  ['seconds', 0, 59],
  ['minutes', 0, 59],
  ['hours', 0, 23],
  ['days', 1, 31],
  ['months', 1, 12],
  ['weekdays', 0, 6],
];

/** The schedule as cron, from either format; five-field cron gains a leading 0 for seconds. */
export function toCron(format: ScheduleFormat, schedule: string): string {
  if (format === 'English') return englishToCron(schedule);
  // Quartz-style "?" means "no specific value"; croner reads it differently, so it means "*" here.
  const parts = schedule
    .trim()
    .split(/\s+/)
    .map((f) => (f === '?' ? '*' : f));
  if (parts.length !== 5 && parts.length !== 6)
    throw new Unread('err.schedule.fields', 'Cron needs six fields: second minute hour day month weekday');
  const six = parts.length === 5 ? ['0', ...parts] : parts;
  six.forEach((field, i) => {
    // a weekday's leading + (croner's "day and weekday") is read past, so it hides neither problem below
    for (const item of field.split(',').map((x) => x.replace(/^\+/, ''))) {
      if (item.startsWith('/')) throw new Unread('err.schedule.stepStart', `A step needs a start: write *${item}, not ${item}`, { item });
      const start = /^(\d+)\//.exec(item);
      const [name, min, max] = FIELDS[i];
      if (start && (Number(start[1]) < min || Number(start[1]) > max))
        throw new Unread(
          'err.schedule.stepRange',
          `The step ${item} starts outside the ${name === 'days' ? 'day of the month' : name} (${min} to ${max})`,
          {
            item,
            field: name,
            min,
            max,
          },
        );
    }
  });
  return six.join(' ');
}

/** The next n runs, or why there are none: `error` in English, `said` by its code (what the scheduler itself says has none). */
export function nextRuns(
  format: ScheduleFormat,
  schedule: string,
  timezone = '',
  n = 3,
  from = new Date(),
): { runs: Date[]; cron?: string; error?: string; said?: Coded } {
  try {
    const cron = toCron(format, schedule);
    const job = new Cron(cron, { timezone: timezone || undefined, paused: true, ...CRON_READING });
    const runs = job.nextRuns(n, from);
    job.stop();
    // a schedule no date matches (31 February) reads, and would never run
    if (!runs.length) return { runs, cron, ...unread(new Unread('err.schedule.never', 'no date ever matches it, so it would never run')) };
    return { runs, cron };
  } catch (e) {
    return { runs: [], ...unread(e) };
  }
}

const windowJobs = new Map<string, Cron>();
/** The first start of a window after `from`, in its own zone (or Core's); undefined when it never starts again. */
function windowStart(w: MaintenanceWindow, from: Date, coreZone?: string): Date | undefined {
  const zone = w.timezone || coreZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let cron = `0 ${w.minute} ${w.hour} * * *`;
  let year = '';
  if (w.schedule_type === 'Weekly') {
    const d = DAYS[w.day_of_week.toLowerCase()];
    if (d === undefined) return undefined;
    cron = `0 ${w.minute} ${w.hour} * * ${d}`;
  } else if (w.schedule_type === 'OneTime') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w.date);
    if (!m) return undefined;
    year = m[1]!;
    cron = `0 ${w.minute} ${w.hour} ${Number(m[3])} ${Number(m[2])} *`;
    // its date comes round every year: looked for from just before it in its own
    const near = Date.UTC(Number(year), Number(m[2]) - 1, Number(m[3])) - 36 * 3_600_000;
    if (from.getTime() < near) from = new Date(near);
  }
  try {
    const key = `${zone}|${cron}`;
    let job = windowJobs.get(key);
    if (!job) {
      if (windowJobs.size > 500) windowJobs.clear();
      windowJobs.set(key, (job = new Cron(cron, { timezone: zone, paused: true, ...CRON_READING })));
    }
    const at = job.nextRun(from) ?? undefined;
    if (at && year && new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric' }).format(at) !== year) return undefined;
    return at;
  } catch {
    // a zone the runtime does not know: that window never opens
    return undefined;
  }
}

/**
 * Is `at` inside the window? It is when a start lies within its length before. The starts are those `nextWindowStart`
 * tells, so on a day the clocks change a window opens once, for as long as it says.
 */
export function inMaintenance(w: MaintenanceWindow, at = new Date(), coreZone?: string): boolean {
  if (!w.enabled) return false;
  const start = windowStart(w, new Date(at.getTime() - w.duration_minutes * 60_000), coreZone);
  return !!start && start <= at;
}

export function anyInMaintenance(ws: MaintenanceWindow[], at = new Date(), coreZone?: string) {
  return ws.some((w) => inMaintenance(w, at, coreZone));
}

/**
 * When the next of these windows opens after `from`, read in each window's zone (or Core's); undefined when none will
 * (none is on, or each one-off has passed). A window open now opens next at its next start, not now.
 */
export function nextWindowStart(ws: MaintenanceWindow[], from = new Date(), coreZone?: string): Date | undefined {
  let best: Date | undefined;
  for (const w of ws) {
    const at = w.enabled ? windowStart(w, from, coreZone) : undefined;
    if (at && (!best || at < best)) best = at;
  }
  return best;
}

/**
 * Whether an app's auto update waits for one of its windows now: it has windows (`auto_update_windows`) and none of
 * them is open. An app with none updates whenever a newer image is found.
 */
export function updateWaitsForWindow(ws: MaintenanceWindow[] | undefined, at = new Date(), coreZone?: string): boolean {
  const on = (ws ?? []).filter((w) => w.enabled);
  return on.length > 0 && !anyInMaintenance(on, at, coreZone);
}

/**
 * A step in one field of a cron that runs every day: `even` when it fits its hour or day (every 15 minutes), else the
 * times it really runs at (a step of 45 in the minutes: :00 and :45, not 45 minutes apart).
 */
export function cronSteps(
  sec: string,
  min: string,
  hour: string,
): { unit: 'seconds' | 'minutes' | 'hours'; n: number; even: boolean; at: string[] } | undefined {
  const of = (field: string, size: number) => {
    const n = /^\*\/([1-9]\d*)$/.exec(field)?.[1];
    if (n === undefined) return undefined;
    return { n: Number(n), even: size % Number(n) === 0, at: Array.from({ length: Math.ceil(size / Number(n)) }, (_, i) => i * Number(n)) };
  };
  const two = (n: number | string) => String(n).padStart(2, '0');
  const s = min === '*' && hour === '*' ? of(sec, 60) : undefined;
  if (s) return { ...s, unit: 'seconds', at: s.at.map(String) };
  const m = sec === '0' && hour === '*' ? of(min, 60) : undefined;
  if (m) return { ...m, unit: 'minutes', at: m.at.map((x) => `:${two(x)}`) };
  const h = sec === '0' && /^\d+$/.test(min) ? of(hour, 24) : undefined;
  // at a minute other than :00 the times say it
  return h && { ...h, unit: 'hours', even: h.even && min === '0', at: h.at.map((x) => `${two(x)}:${two(min)}`) };
}

const WAIT_UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
/**
 * How long a workflow's Wait step waits, in milliseconds: a number of them, or 30s, 5m, 1h; nothing, or less than none, is
 * no wait; undefined for anything else.
 */
export function waitMs(v: unknown): number | undefined {
  if (v === undefined || v === null) return 0;
  if (!['number', 'string', 'boolean'].includes(typeof v)) return undefined;
  // whatever reads as a number is one (1e3, +5, 0x10)
  const ms = Number(v);
  if (Number.isFinite(ms)) return Math.max(0, Math.round(ms));
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/i.exec(String(v).trim());
  return m ? Math.round(Number(m[1]) * WAIT_UNITS[m[2]!.toLowerCase()]!) : undefined;
}

/** "Every day at 03:00" for a cron the UI shows next to raw cron. */
export function describeCron(cron: string): string {
  const p = cron.trim().split(/\s+/);
  if (p.length !== 6) return cron;
  const [sec, min, hour, dom, mon, dow] = p;
  const time =
    /^\d+$/.test(hour) && /^\d+$/.test(min)
      ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}${sec !== '0' ? `:${sec.padStart(2, '0')}` : ''}`
      : null;
  // said short only for every day and month: a step of 15 on weekdays alone is not "every 15 minutes"
  const daily = dom === '*' && mon === '*' && dow === '*';
  const step = daily ? cronSteps(sec, min, hour) : undefined;
  if (step?.even) return `Every ${step.n} ${step.unit}`;
  if (step)
    return step.unit === 'hours'
      ? `Every day at ${step.at.join(', ')}`
      : step.unit === 'minutes'
        ? `Every hour at ${step.at.join(', ')}`
        : cron;
  if (!daily && (hour === '*' || hour.includes('*'))) return cron;
  if (min === '0' && hour === '*' && sec === '0') return 'Every hour';
  if (!time) return cron;
  if (dom === '*' && mon === '*' && dow === '*') return `Every day at ${time}`;
  if (dom === '*' && mon === '*' && dow === '1-5') return `Weekdays at ${time}`;
  if (dom === '*' && mon === '*' && /^[0-6](,[0-6])*$/.test(dow))
    return `Every ${dow
      .split(',')
      .map((d) => DAY_NAMES[Number(d)])
      .join(', ')} at ${time}`;
  if (/^\d+$/.test(dom) && mon === '*' && dow === '*') return `Monthly on day ${dom} at ${time}`;
  return cron;
}
