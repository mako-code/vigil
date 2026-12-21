/**
 * Schedules in plain English or six-field cron (with seconds), and maintenance windows. English is turned
 * into cron here (the browser shows the reading as you type; Core runs it with croner).
 */
import { Cron } from 'croner';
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
 * English to six-field cron ("sec min hour dom month dow"). Understands: every N seconds/minutes/hours,
 * hourly/daily/weekly/monthly, every day at T, every <weekday>[, <weekday> and <weekday>] at T, weekdays,
 * weekends, every month on the Nth at T, at T (daily), with times like 03:00, 3am, 3:30 pm, noon, midnight.
 */
export function englishToCron(input: string): string {
  let s = input.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^run /, '');
  if (!s) throw new Error('The schedule is empty');
  s = s.replace(/^every day/, 'daily').replace(/^each /, 'every ');
  let m: RegExpMatchArray | null;

  if ((m = s.match(/^every (\d+) ?(s|sec|secs|second|seconds)$/))) return `*/${Number(m[1])} * * * * *`;
  if (s === 'every second') return '* * * * * *';
  if ((m = s.match(/^every (\d+) ?(m|min|mins|minute|minutes)$/))) return `0 */${Number(m[1])} * * * *`;
  if (s === 'every minute') return '0 * * * * *';
  if ((m = s.match(/^every (\d+) ?(h|hr|hrs|hour|hours)(?: at :?(\d{1,2}))?$/))) return `0 ${Number(m[3] ?? 0)} */${Number(m[1])} * * *`;
  if (s === 'every hour' || s === 'hourly') return '0 0 * * * *';
  if ((m = s.match(/^(?:every hour|hourly) at :?(\d{1,2})$/))) return `0 ${Number(m[1])} * * * *`;

  const atPart = (rest: string | undefined) => {
    if (!rest) return { h: 0, m: 0, sec: 0 };
    const t = parseTime(rest);
    if (!t) throw new Error(`I couldn't read the time "${rest}"`);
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
    if (d === null) throw new Error(`I couldn't read the day "${m[1]}"`);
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
  throw new Error(`I couldn't read "${input}". Try "every day at 03:00", "every monday at 9am" or "every 15 minutes".`);
}

/** Each cron field's name and the values a step may start at (a weekday step starts at 0 to 6: Sunday is 0). */
const FIELDS: [string, number, number][] = [
  ['seconds', 0, 59],
  ['minutes', 0, 59],
  ['hours', 0, 23],
  ['day of the month', 1, 31],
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
  if (parts.length !== 5 && parts.length !== 6) throw new Error('Cron needs six fields: second minute hour day month weekday');
  const six = parts.length === 5 ? ['0', ...parts] : parts;
  six.forEach((field, i) => {
    // a weekday's leading + (croner's "day and weekday") is read past, so it hides neither problem below
    for (const item of field.split(',').map((x) => x.replace(/^\+/, ''))) {
      if (item.startsWith('/')) throw new Error(`A step needs a start: write *${item}, not ${item}`);
      const start = /^(\d+)\//.exec(item);
      const [name, min, max] = FIELDS[i];
      if (start && (Number(start[1]) < min || Number(start[1]) > max))
        throw new Error(`The step ${item} starts outside the ${name} (${min} to ${max})`);
    }
  });
  return six.join(' ');
}

/** The next n runs, or the error in words. */
export function nextRuns(
  format: ScheduleFormat,
  schedule: string,
  timezone = '',
  n = 3,
  from = new Date(),
): { runs: Date[]; cron?: string; error?: string } {
  try {
    const cron = toCron(format, schedule);
    const job = new Cron(cron, { timezone: timezone || undefined, paused: true, ...CRON_READING });
    const runs = job.nextRuns(n, from);
    job.stop();
    // a schedule no date matches (31 February) reads, and would never run
    if (!runs.length) return { runs, cron, error: 'no date ever matches it, so it would never run' };
    return { runs, cron };
  } catch (e) {
    return { runs: [], error: (e as Error).message };
  }
}

/** Is `at` inside the window? Windows are read in their own zone (or Core's). */
export function inMaintenance(w: MaintenanceWindow, at = new Date(), coreZone?: string): boolean {
  if (!w.enabled) return false;
  const zone = w.timezone || coreZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'long',
    hourCycle: 'h23',
  });
  // Look back over the window's length: a window that started earlier (even yesterday) may still be open.
  const startsWithin = (probe: Date) => {
    const parts = Object.fromEntries(fmt.formatToParts(probe).map((p) => [p.type, p.value]));
    if (Number(parts.hour) !== w.hour || Number(parts.minute) !== w.minute) return false;
    if (w.schedule_type === 'Daily') return true;
    if (w.schedule_type === 'Weekly') return parts.weekday?.toLowerCase() === w.day_of_week.toLowerCase();
    return `${parts.year}-${parts.month}-${parts.day}` === w.date;
  };
  const minute = 60_000;
  const start = Math.floor(at.getTime() / minute) * minute;
  for (let back = 0; back < w.duration_minutes; back++) {
    if (startsWithin(new Date(start - back * minute))) return true;
  }
  return false;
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
    if (!w.enabled) continue;
    const zone = w.timezone || coreZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    let cron: string;
    if (w.schedule_type === 'Daily') cron = `0 ${w.minute} ${w.hour} * * *`;
    else if (w.schedule_type === 'Weekly') {
      const d = DAYS[w.day_of_week.toLowerCase()];
      if (d === undefined) continue;
      cron = `0 ${w.minute} ${w.hour} * * ${d}`;
    } else {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w.date);
      if (!m) continue;
      cron = `0 ${w.minute} ${w.hour} ${Number(m[3])} ${Number(m[2])} *`;
    }
    try {
      const job = new Cron(cron, { timezone: zone, paused: true, ...CRON_READING });
      const at = job.nextRun(from);
      job.stop();
      // a one-off window's date is in one year only: a later year's run of the same day is no window
      if (!at || (w.schedule_type === 'OneTime' && !inMaintenance(w, at, coreZone))) continue;
      if (!best || at < best) best = at;
    } catch {
      // a zone the runtime does not know: that window never opens
    }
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

/** "Every day at 03:00" for a cron the UI shows next to raw cron. */
export function describeCron(cron: string): string {
  const p = cron.trim().split(/\s+/);
  if (p.length !== 6) return cron;
  const [sec, min, hour, dom, mon, dow] = p;
  const time =
    /^\d+$/.test(hour) && /^\d+$/.test(min)
      ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}${sec !== '0' ? `:${sec.padStart(2, '0')}` : ''}`
      : null;
  if (min.startsWith('*/') && hour === '*' && sec === '0') return `Every ${min.slice(2)} minutes`;
  if (sec.startsWith('*/')) return `Every ${sec.slice(2)} seconds`;
  if (hour.startsWith('*/') && time === null) return `Every ${hour.slice(2)} hours`;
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
