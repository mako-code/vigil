/**
 * Time in words, and the few numbers Etro's time language runs on. Every drawing of time has words beside it or
 * under it. Short forms are what you see; long forms are what a screen reader hears, and they never abbreviate.
 * Phrases come in parts, so a count can roll while its unit holds still. Every phrase takes an optional locale last:
 * English by default, German written as German writes time ("vor 6 Min.", "noch 2 Std."), any other through Intl.
 */
import { calendarNames, languageOf, numberFormat, relativeTimeFormat } from "@/etro/lib/etro-intl";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;

/** The share of a life left at which a wane changes tone: fresh for its first tenth, waning in its last quarter, last in its last tenth. */
export const WANE = { fresh: 0.9, waning: 0.25, last: 0.1 } as const;

/** The moments a countdown is said aloud, in ms left. Rare at first, closer near the end. */
export const SAY_AT = [DAY, HOUR, 10 * MINUTE, 5 * MINUTE, MINUTE, 10 * SECOND] as const;

/** How long a thing is fresh, and after how long time has fully settled on it. */
export const PATINA = { freshFor: 2 * MINUTE, settledAfter: 2 * DAY } as const;

/** Timed moves that are not springs, in ms. */
export const TIMED = {
  /** A replay of what was missed takes about this long, however much was missed. */
  replay: 900,
  /** The least and the most one replayed item takes. */
  replayStepMin: 28,
  replayStepMax: 110,
  /** Facets draw back once a surface has set. */
  settle: 420,
  /** A join draws on. */
  join: 448,
} as const;

/** One part of a phrase. A part rolls on its own when only it changed. */
export type Part = { id: string; text: string };

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** True for English, where every phrase below is written as it always was. */
const isEn = (locale?: string) => !locale || languageOf(locale) === "en";
const isDe = (locale?: string) => !!locale && languageOf(locale) === "de";
type Unit = "second" | "minute" | "hour" | "day";
/** A short unit as German writes it after a number: "42 s", "6 Min.", "3 Std.", "2 T.". */
const DE_SHORT: Record<Unit, string> = { second: "s", minute: "Min.", hour: "Std.", day: "T." };
/** A short unit in a locale, without its number. English keeps Etro's own: "s", "min", "h", "d". */
function shortUnit(unit: Unit, locale?: string): string {
  if (isEn(locale)) return { second: "s", minute: "min", hour: "h", day: "d" }[unit];
  if (isDe(locale)) return DE_SHORT[unit];
  const parts = numberFormat(locale!, { style: "unit", unit, unitDisplay: "short" }).formatToParts(2);
  return parts.filter((p) => p.type === "unit").map((p) => p.value).join("") || unit;
}
/** A count with its unit in full, as a screen reader says it: "2 minutes", "2 Minuten". */
function longUnits(n: number, unit: Unit, locale?: string): string {
  if (isEn(locale)) return plural(n, unit);
  return numberFormat(locale!, { style: "unit", unit, unitDisplay: "long" }).format(n);
}
/** "{count} left" in a locale: "2 h 14 min left", "noch 2 Std. 14 Min.". */
const leftPhrase = (body: string, locale?: string) => (isEn(locale) ? `${body} left` : isDe(locale) ? `noch ${body}` : body);

const formats = new Map<string, Intl.DateTimeFormat>();
/** A cached formatter for a zone's numbers only: digits read the same in every engine, where names do not. */
function fmt(options: Intl.DateTimeFormatOptions, zone?: string): Intl.DateTimeFormat {
  const key = JSON.stringify([options, zone ?? ""]);
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.DateTimeFormat("en-US", { ...options, timeZone: zone })));
  return f;
}

export const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * The names every date is written with. Dates are written from these tables, never by the browser's locale: Safari's
 * Intl writes "Sep" where Node writes "Sept", and "16 Nov" against "Nov 16" by locale, so a server's words would not
 * hydrate. Every item in the time language writes a date as "Nov 16" in English and "16. Nov." in German; other
 * languages take theirs from `calendarNames` in etro-intl.
 */
export const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
export const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** A moment's calendar and clock in a zone: month from 0, weekday from 0 for Sunday. Without a zone, the page's own. */
export type TimeParts = { year: number; month: number; day: number; weekday: number; hour: number; minute: number; second: number };

/** The calendar and the clock at `at`, in `zone` (an IANA name) or in the page's own zone. Numbers only. */
export function partsIn(at: number, zone?: string): TimeParts {
  if (!zone) {
    const d = new Date(at);
    return { year: d.getFullYear(), month: d.getMonth(), day: d.getDate(), weekday: d.getDay(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() };
  }
  const parts = fmt({ year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }, zone).formatToParts(at);
  const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const year = n("year");
  const month = n("month") - 1;
  const day = n("day");
  return { year, month, day, weekday: new Date(Date.UTC(year, month, day)).getUTCDay(), hour: n("hour") % 24, minute: n("minute"), second: n("second") };
}

/** The time of day, on a 24-hour clock in every language: "14:32", or "14:32:07" with seconds. `zone` is an IANA time zone. */
export const clockTime = (at: number, seconds = false, zone?: string) => {
  const p = partsIn(at, zone);
  return `${pad2(p.hour)}:${pad2(p.minute)}${seconds ? `:${pad2(p.second)}` : ""}`;
};
/** A date without its year: "Dec 3", "3. Dez.". */
export const dayDate = (at: number, zone?: string, locale?: string) => {
  const p = partsIn(at, zone);
  if (isEn(locale)) return `${MONTHS_SHORT[p.month]} ${p.day}`;
  const names = calendarNames(locale!);
  return isDe(locale) ? `${p.day}. ${names.monthsShort[p.month]}` : `${p.day} ${names.monthsShort[p.month]}`;
};
/** A short weekday: "Thu", "Do.". */
export const weekday = (at: number, zone?: string, locale?: string) => {
  const w = partsIn(at, zone).weekday;
  return isEn(locale) ? WEEKDAYS_SHORT[w]! : calendarNames(locale!).weekdaysShort[w]!;
};
/** A weekday and a time: "Thu 09:12", "Do. 09:12". */
export const dayTime = (at: number, zone?: string, locale?: string) => {
  const p = partsIn(at, zone);
  return `${weekday(at, zone, locale)} ${pad2(p.hour)}:${pad2(p.minute)}`;
};
/** The exact moment, for a title and for the long form: "December 3, 2026 at 14:32", "3. Dezember 2026 um 14:32". */
export const exact = (at: number, zone?: string, locale?: string) => {
  const p = partsIn(at, zone);
  if (isEn(locale)) return `${MONTHS_LONG[p.month]} ${p.day}, ${p.year} at ${pad2(p.hour)}:${pad2(p.minute)}`;
  const month = calendarNames(locale!).monthsLong[p.month];
  return isDe(locale) ? `${p.day}. ${month} ${p.year} um ${pad2(p.hour)}:${pad2(p.minute)}` : `${p.day} ${month} ${p.year}, ${pad2(p.hour)}:${pad2(p.minute)}`;
};

/** The hour of the day in a zone, with its fraction: 21.5 is half past nine at night. */
export function hourIn(at: number, zone?: string): number {
  const p = partsIn(at, zone);
  return p.hour + p.minute / 60;
}

/** Midnight at the start of the local day that holds `at`. */
export const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** The day `at` falls on in a zone, counted in whole days from the epoch, so two moments' days compare. */
const dayNumber = (at: number, zone?: string) => {
  const p = partsIn(at, zone);
  return Math.round(Date.UTC(p.year, p.month, p.day) / DAY);
};

const capital = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/** The day of a moment as you would say it from `now`: Today, Yesterday, Tomorrow, or "Thu, Dec 3". In `zone` if given. */
export function dayWord(at: number, now: number, zone?: string, locale?: string): string {
  const days = dayNumber(at, zone) - dayNumber(now, zone);
  if (Math.abs(days) <= 1) {
    if (isEn(locale)) return days === 0 ? "Today" : days === -1 ? "Yesterday" : "Tomorrow";
    if (isDe(locale)) return days === 0 ? "Heute" : days === -1 ? "Gestern" : "Morgen";
    return capital(relativeTimeFormat(locale!, { numeric: "auto" }).format(days, "day"));
  }
  return `${weekday(at, zone, locale)}, ${dayDate(at, zone, locale)}`;
}

/** A moment as a day and a time: "Yesterday 16:20", "Gestern 16:20". In `zone` if given. */
export const stamp = (at: number, now: number, zone?: string, locale?: string) => `${dayWord(at, now, zone, locale)} ${clockTime(at, false, zone)}`;

/** The largest whole unit for a distance, and its count. */
const unitOf = (d: number): [number, Unit] => (d < MINUTE ? [Math.floor(d / SECOND), "second"] : d < HOUR ? [Math.floor(d / MINUTE), "minute"] : d < DAY ? [Math.floor(d / HOUR), "hour"] : [Math.floor(d / DAY), "day"]);

/**
 * How long ago, or how soon, in parts: the count and its unit, so the count can roll while the unit holds still.
 * "just now", "42 s ago", "6 min ago", "in 3 h", and the date past two weeks. The unit grows with the distance.
 * German reads "gerade eben", "vor 6 Min.", "in 3 Std.".
 */
export function relativeParts(at: number, now: number, locale?: string): Part[] {
  const delta = now - at;
  const d = Math.abs(delta);
  const past = delta >= 0;
  if (past && d < 5 * SECOND) return [{ id: "w", text: isEn(locale) ? "just now" : isDe(locale) ? "gerade eben" : relativeTimeFormat(locale!, { numeric: "auto" }).format(0, "second") }];
  if (d >= 14 * DAY) return [{ id: "w", text: dayDate(at, undefined, locale) }];
  const [n, unit] = unitOf(d);
  if (isEn(locale)) {
    const u = shortUnit(unit);
    return past
      ? [
          { id: "n", text: String(n) },
          { id: "u", text: ` ${u} ago` },
        ]
      : [
          { id: "p", text: "in " },
          { id: "n", text: String(Math.max(1, n)) },
          { id: "u", text: ` ${u}` },
        ];
  }
  const u = shortUnit(unit, locale);
  if (isDe(locale)) {
    return [
      { id: "p", text: past ? "vor " : "in " },
      { id: "n", text: String(past ? n : Math.max(1, n)) },
      { id: "u", text: ` ${u}` },
    ];
  }
  return [{ id: "w", text: relativeTimeFormat(locale!, { numeric: "always", style: "short" }).format(past ? -n : Math.max(1, n), unit) }];
}

/** The same, read aloud: "2 minutes ago", "in 3 hours", "vor 2 Minuten". */
export function relativeLong(at: number, now: number, locale?: string): string {
  const delta = now - at;
  const d = Math.abs(delta);
  if (isEn(locale)) {
    if (delta >= 0 && d < 5 * SECOND) return "just now";
    const words = d < MINUTE ? plural(Math.floor(d / SECOND), "second") : d < HOUR ? plural(Math.floor(d / MINUTE), "minute") : d < DAY ? plural(Math.floor(d / HOUR), "hour") : plural(Math.floor(d / DAY), "day");
    return delta >= 0 ? `${words} ago` : `in ${words}`;
  }
  if (delta >= 0 && d < 5 * SECOND) return isDe(locale) ? "gerade eben" : relativeTimeFormat(locale!, { numeric: "auto" }).format(0, "second");
  const [n, unit] = unitOf(d);
  return relativeTimeFormat(locale!, { numeric: "always", style: "long" }).format(delta >= 0 ? -n : n, unit);
}

/** Time left, in parts: two units while both matter, one near the end. "2 h 14 min left", "58 s left", or `ended`. */
export function leftParts(ms: number, ended?: string, locale?: string): Part[] {
  if (ms <= 0) return [{ id: "w", text: ended ?? (isEn(locale) ? "Expired" : isDe(locale) ? "Abgelaufen" : "—") }];
  const en = isEn(locale);
  const u = (unit: Unit) => shortUnit(unit, locale);
  // English closes with "left"; German opens with "noch". The ids stay, so the counts still roll.
  const head: Part[] = en ? [] : isDe(locale) ? [{ id: "p", text: "noch " }] : [];
  const tail = (text: string) => (en ? `${text} left` : text);
  if (ms < MINUTE) return [...head, { id: "a", text: String(Math.ceil(ms / SECOND)) }, { id: "au", text: tail(` ${u("second")}`) }];
  if (ms < HOUR) return [...head, { id: "a", text: String(Math.ceil(ms / MINUTE)) }, { id: "au", text: tail(` ${u("minute")}`) }];
  if (ms < DAY) {
    return [
      ...head,
      { id: "a", text: String(Math.floor(ms / HOUR)) },
      { id: "au", text: ` ${u("hour")} ` },
      { id: "b", text: String(Math.floor((ms % HOUR) / MINUTE)) },
      { id: "bu", text: tail(` ${u("minute")}`) },
    ];
  }
  if (ms < 14 * DAY) {
    return [
      ...head,
      { id: "a", text: String(Math.floor(ms / DAY)) },
      { id: "au", text: ` ${u("day")} ` },
      { id: "b", text: String(Math.floor((ms % DAY) / HOUR)) },
      { id: "bu", text: tail(` ${u("hour")}`) },
    ];
  }
  const days = Math.floor(ms / DAY);
  return [...head, { id: "a", text: String(days) }, { id: "au", text: en ? " days left" : ` ${longUnits(days, "day", locale).replace(/^[\d.,\s]+/, "")}` }];
}

/** Time left, read aloud, with the same units the short form shows: "2 hours 14 minutes left", "noch 2 Stunden 14 Minuten". */
export function leftLong(ms: number, ended?: string, locale?: string): string {
  if (ms <= 0) return ended ?? (isEn(locale) ? "Expired" : isDe(locale) ? "Abgelaufen" : "—");
  const l = (n: number, unit: Unit) => longUnits(n, unit, locale);
  if (ms < MINUTE) return leftPhrase(l(Math.ceil(ms / SECOND), "second"), locale);
  if (ms < HOUR) return leftPhrase(l(Math.ceil(ms / MINUTE), "minute"), locale);
  if (ms < DAY) return leftPhrase(`${l(Math.floor(ms / HOUR), "hour")} ${l(Math.floor((ms % HOUR) / MINUTE), "minute")}`, locale);
  if (ms < 14 * DAY) return leftPhrase(`${l(Math.floor(ms / DAY), "day")} ${l(Math.floor((ms % DAY) / HOUR), "hour")}`, locale);
  return leftPhrase(l(Math.floor(ms / DAY), "day"), locale);
}

/** Time gone, as a stopwatch reads it: "0:07", "12:40", "1:02:05". */
export function stopwatch(ms: number): string {
  const s = Math.max(0, Math.floor(ms / SECOND));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
}

/** Time left, as a countdown reads it: whole seconds rounded up, so it shows 0:00 only when the time is over. */
export function countdown(ms: number): string {
  return stopwatch(Math.ceil(Math.max(0, ms) / SECOND) * SECOND);
}

/** A stretch of time in one unit: "42 s", "6 min", "3 h", "2 days"; "6 Min.", "3 Std.", "2 Tage". */
export function span(ms: number, locale?: string): string {
  const d = Math.abs(ms);
  const u = (unit: Unit) => shortUnit(unit, locale);
  if (d < MINUTE) return `${Math.round(d / SECOND)} ${u("second")}`;
  if (d < HOUR) return `${Math.round(d / MINUTE)} ${u("minute")}`;
  if (d < DAY) return `${Math.round(d / HOUR)} ${u("hour")}`;
  return longUnits(Math.round(d / DAY), "day", locale);
}

/** A stretch of time in two units while both matter: "40 s", "36 min", "1 h 12 min", "2 d 4 h"; "1 Std. 12 Min.". */
export function spanShort(ms: number, locale?: string): string {
  const d = Math.abs(ms);
  const u = (unit: Unit) => shortUnit(unit, locale);
  if (d < MINUTE) return `${Math.floor(d / SECOND)} ${u("second")}`;
  if (d < HOUR) return `${Math.floor(d / MINUTE)} ${u("minute")}`;
  if (d < DAY) {
    const m = Math.floor((d % HOUR) / MINUTE);
    return m ? `${Math.floor(d / HOUR)} ${u("hour")} ${m} ${u("minute")}` : `${Math.floor(d / HOUR)} ${u("hour")}`;
  }
  const h = Math.floor((d % DAY) / HOUR);
  return h ? `${Math.floor(d / DAY)} ${u("day")} ${h} ${u("hour")}` : `${Math.floor(d / DAY)} ${u("day")}`;
}

/** The same in whole words, for a screen reader: "1 hour 12 minutes", "1 Stunde 12 Minuten". */
export function spanLong(ms: number, locale?: string): string {
  const d = Math.abs(ms);
  const l = (n: number, unit: Unit) => longUnits(n, unit, locale);
  if (d < MINUTE) return l(Math.floor(d / SECOND), "second");
  if (d < HOUR) return l(Math.floor(d / MINUTE), "minute");
  if (d < DAY) {
    const m = Math.floor((d % HOUR) / MINUTE);
    return m ? `${l(Math.floor(d / HOUR), "hour")} ${l(m, "minute")}` : l(Math.floor(d / HOUR), "hour");
  }
  const h = Math.floor((d % DAY) / HOUR);
  return h ? `${l(Math.floor(d / DAY), "day")} ${l(h, "hour")}` : l(Math.floor(d / DAY), "day");
}

// ---------------------------------------------------------------- time typed in words

/*
 * Dates, times and lengths of time typed in words, resolved as you type: "next fri 9", "end of month",
 * "tomorrow 14:30", "in 3 days", "90m", "1h 30", "until 5pm". Every part that was understood is returned as a span,
 * so a field can mark the words it read. Pure, with the clock passed in.
 */

export type SpanKind = "day" | "time" | "span" | "word" | "unknown";
export type Span = { start: number; end: number; kind: SpanKind };
export type When = { date: Date | null; spans: Span[]; timeGiven: boolean };
export type Length = { ms: number | null; end: Date | null; spans: Span[]; until: boolean };

type Tok = { text: string; w: string; start: number; end: number };

// Longer endings come first, so "90min" reads as one token and not "90m" and "in". German's units are here too.
const UNITS = "minuten|minutes|minute|mins|min|stunden|stunde|std|hours|hour|hrs|hr|tagen|tage|tag|days|day|wochen|woche|weeks|week|wks|wk|monaten|monate|monat|mo|h|m|d|w";
const TOKEN = new RegExp(`\\d+:\\d{2}(?:\\s?[ap]\\.?m\\.?)?|\\d+(?:[.,]\\d+)?(?:am|pm|st|nd|rd|th|${UNITS}|a|p)?|[a-zäöüß]+`, "gi");
const JOINED = new RegExp(`^(\\d+(?:[.,]\\d+)?)(${UNITS})$`);

/** The words of a phrase about time, each with where it sits in the input. */
export function timeTokens(input: string): Tok[] {
  return [...input.matchAll(TOKEN)].map((m) => ({ text: m[0], w: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length }));
}

const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const UNIT_MS: Record<string, number> = {
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000, minuten: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000, std: 3_600_000, stunde: 3_600_000, stunden: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000, tag: 86_400_000, tage: 86_400_000, tagen: 86_400_000,
  w: 604_800_000, wk: 604_800_000, wks: 604_800_000, week: 604_800_000, weeks: 604_800_000, woche: 604_800_000, wochen: 604_800_000,
  mo: 2_592_000_000, month: 2_592_000_000, months: 2_592_000_000, monat: 2_592_000_000, monate: 2_592_000_000, monaten: 2_592_000_000,
};
const FILLER = new Set(["at", "on", "by", "the", "for", "around", "about", "from", "now"]);

// German, typed as German writes it: "morgen 9 Uhr", "nächsten Fr", "in 2 Std.", "Ende des Monats", "1,5 h".
// Words that mean something else in English ("am", "an", "so", "do", "mo") count only under a German locale.
const DE_WEEKDAYS: Record<string, number> = { so: 0, sonntag: 0, mo: 1, montag: 1, di: 2, dienstag: 2, mi: 3, mittwoch: 3, do: 4, donnerstag: 4, fr: 5, freitag: 5, sa: 6, samstag: 6, sonnabend: 6 };
const DE_MONTHS: Record<string, number> = { januar: 0, jänner: 0, februar: 1, mär: 2, märz: 2, mai: 4, juni: 5, juli: 6, okt: 9, oktober: 9, dez: 11, dezember: 11 };
const DE_FILLER = new Set(["um", "am", "an", "ab", "gegen", "im", "zum", "zur", "der", "die", "das", "des", "den", "dem", "jetzt", "uhr", "ca"]);
const DE_NEXT = new Set(["nächste", "nächsten", "nächster", "nächstes", "kommende", "kommenden", "kommender"]);
const DE_THIS = new Set(["diese", "diesen", "dieser", "dieses"]);
const DE_UNIT_WORD: Record<string, string> = { woche: "week", monat: "month", monats: "month", tag: "day", tages: "day", quartal: "quarter", quartals: "quarter", jahr: "year", jahres: "year" };
const DE_ONE = new Set(["ein", "eine", "einen", "einer"]);
const isDeTyped = (locale?: string) => !!locale && /^de(-|$)/i.test(locale);
/** The working day ends at five, so end of day is 17:00. */
const END_HOUR = 17;
const DEFAULT_HOUR = 9;

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const atHour = (d: Date, h: number, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);

/** A time of day from one or two tokens: "9", "9am", "9 pm", "14:30", "9:30pm", "noon". */
function timeOf(toks: Tok[], i: number, dayGiven: boolean, de = false): { h: number; m: number; used: number } | null {
  const t = toks[i];
  if (!t) return null;
  if (t.w === "noon" || t.w === "midday" || t.w === "mittag" || t.w === "mittags") return { h: 12, m: 0, used: 1 };
  if (t.w === "midnight" || t.w === "mitternacht") return { h: 0, m: 0, used: 1 };
  if (t.w === "abend" || t.w === "abends") return { h: 20, m: 0, used: 1 };
  // German writes "9.30 Uhr" and "14 Uhr": the clock word makes the number a time, with no a.m. or p.m. to come.
  if (de && toks[i + 1]?.w === "uhr") {
    const g = /^(\d{1,2})(?:[.:](\d{2}))?$/.exec(t.w);
    if (g && Number(g[1]) < 24 && Number(g[2] ?? 0) < 60) return { h: Number(g[1]), m: Number(g[2] ?? 0), used: 2 };
  }
  const m = de ? /^(\d{1,2})(?::(\d{2}))?$/.exec(t.w) : /^(\d{1,2})(?::(\d{2}))?\s?(a|p|am|pm|a\.m\.|p\.m\.)?$/.exec(t.w);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  let suffix = m[3]?.[0];
  let used = 1;
  const next = toks[i + 1]?.w;
  if (!de && !suffix && (next === "am" || next === "pm" || next === "a" || next === "p")) {
    suffix = next[0];
    used = 2;
  }
  if (h > 23 || min > 59) return null;
  if (suffix === "p" && h < 12) h += 12;
  else if (suffix === "a" && h === 12) h = 0;
  // A bare hour from one to seven, on a day, means the afternoon: "fri 3" is three in the afternoon.
  else if (!suffix && !m[2] && dayGiven && h >= 1 && h <= 7) h += 12;
  // A bare small number with nothing else could be anything; only a clear time or a day makes it a time.
  else if (!suffix && !m[2] && !dayGiven && h > 12) return { h, m: min, used };
  return { h, m: min, used };
}

/** A length from tokens at `i`: "90m", "90 min", "1h30", "1h 30m", "1.5 h", "2 days", "an hour". */
function lengthOf(toks: Tok[], i: number, de = false): { ms: number; used: number } | null {
  let ms = 0;
  let j = i;
  let any = false;
  let lastUnit = 0;
  while (j < toks.length) {
    const t = toks[j]!;
    const joined = JOINED.exec(t.w);
    if (joined) {
      const unit = UNIT_MS[joined[2]!]!;
      ms += parseFloat(joined[1]!.replace(",", ".")) * unit;
      lastUnit = unit;
      any = true;
      j++;
      continue;
    }
    const num = /^\d+(?:[.,]\d+)?$/.test(t.w) ? parseFloat(t.w.replace(",", ".")) : (!de && (t.w === "a" || t.w === "an")) || DE_ONE.has(t.w) ? 1 : t.w === "half" || t.w === "halbe" || t.w === "halben" ? 0.5 : t.w === "anderthalb" ? 1.5 : null;
    if (num !== null) {
      // "eine halbe Stunde", "in einer halben Stunde": the article and the half are one number.
      if (DE_ONE.has(t.w) && (toks[j + 1]?.w === "halbe" || toks[j + 1]?.w === "halben") && UNIT_MS[toks[j + 2]?.w ?? ""]) {
        ms += 0.5 * UNIT_MS[toks[j + 2]!.w]!;
        lastUnit = UNIT_MS[toks[j + 2]!.w]!;
        any = true;
        j += 3;
        continue;
      }
      const unit = UNIT_MS[toks[j + 1]?.w ?? ""];
      if (unit) {
        ms += num * unit;
        lastUnit = unit;
        any = true;
        j += 2;
        if (toks[j]?.w === "and" || toks[j]?.w === "und") j++;
        continue;
      }
      // "1h 30": a bare number after hours is minutes.
      if (any && lastUnit === 3_600_000 && Number.isInteger(num) && num < 60) {
        ms += num * 60_000;
        any = true;
        j++;
        lastUnit = 60_000;
        continue;
      }
      if (!any && Number.isInteger(num) && j === toks.length - 1 && num > 0) {
        // A lone number reads as minutes: "45".
        ms += num * 60_000;
        any = true;
        j++;
        continue;
      }
    }
    break;
  }
  return any ? { ms, used: j - i } : null;
}

function endOf(unit: string, now: Date): Date | null {
  const today = dayStart(now);
  switch (unit) {
    case "day":
    case "today":
      return atHour(today, END_HOUR);
    case "week": {
      const toFri = (5 - today.getDay() + 7) % 7;
      return atHour(addDays(today, toFri), END_HOUR);
    }
    case "month":
      return atHour(new Date(today.getFullYear(), today.getMonth() + 1, 0), END_HOUR);
    case "quarter": {
      const q = Math.floor(today.getMonth() / 3);
      return atHour(new Date(today.getFullYear(), q * 3 + 3, 0), END_HOUR);
    }
    case "year":
      return atHour(new Date(today.getFullYear(), 11, 31), END_HOUR);
    default:
      return null;
  }
}

/** Resolves a moment typed in words, relative to `now`. */
export function parseWhen(input: string, nowAt: Date | number, locale?: string): When {
  const de = isDeTyped(locale);
  const now = new Date(nowAt);
  const toks = timeTokens(input);
  const spans: Span[] = [];
  const today = dayStart(now);
  let day: Date | null = null;
  let time: { h: number; m: number } | null = null;
  let exact: Date | null = null;
  const mark = (a: Tok, b: Tok, kind: SpanKind) => spans.push({ start: a.start, end: b.end, kind });

  for (let i = 0; i < toks.length; ) {
    const t = toks[i]!;
    const w = t.w;
    const next = toks[i + 1];
    if (FILLER.has(w) || (de && DE_FILLER.has(w))) {
      mark(t, t, "word");
      i++;
      continue;
    }
    if (w === "heute" && (next?.w === "abend" || next?.w === "nacht")) {
      day = today;
      time ??= { h: 20, m: 0 };
      mark(t, next, "day");
      i += 2;
      continue;
    }
    if (w === "übermorgen") {
      day = addDays(today, 2);
      mark(t, t, "day");
      i++;
      continue;
    }
    // "morgen früh" is tomorrow at the start of the day; "morgens" alone is the morning.
    if (w === "früh" && day) {
      time ??= { h: DEFAULT_HOUR, m: 0 };
      mark(t, t, "time");
      i++;
      continue;
    }
    if (w === "today" || w === "tod" || w === "heute") {
      day = today;
      mark(t, t, "day");
      i++;
      continue;
    }
    if (w === "tonight") {
      day = today;
      time ??= { h: 20, m: 0 };
      mark(t, t, "day");
      i++;
      continue;
    }
    if (w === "tomorrow" || w === "tmrw" || w === "tmr" || w === "tom" || w === "morgen") {
      day = addDays(today, 1);
      mark(t, t, "day");
      i++;
      continue;
    }
    const nextOrThis = w === "next" || DE_NEXT.has(w) ? "next" : w === "this" || DE_THIS.has(w) ? "this" : null;
    if (nextOrThis && next) {
      const w = nextOrThis;
      const wd = WEEKDAYS[next.w] ?? (de || next.w.length > 2 ? DE_WEEKDAYS[next.w] : undefined);
      if (wd !== undefined) {
        let ahead = (wd - today.getDay() + 7) % 7 || 7;
        // "next fri" is the Friday of next week when this week's Friday is still to come.
        if (w === "next" && ahead + today.getDay() <= 7 && today.getDay() !== 0) ahead += 7;
        if (w === "this") ahead = (wd - today.getDay() + 7) % 7;
        day = addDays(today, ahead);
        mark(t, next, "day");
        i += 2;
        continue;
      }
      if (next.w === "week" || next.w === "wk" || next.w === "woche") {
        const toMon = ((8 - today.getDay()) % 7 || 7) + (w === "this" ? -7 : 0);
        day = addDays(today, w === "this" ? Math.max(0, toMon) : toMon);
        mark(t, next, "day");
        i += 2;
        continue;
      }
      if (next.w === "month" || next.w === "monat") {
        day = w === "next" ? new Date(today.getFullYear(), today.getMonth() + 1, 1) : today;
        mark(t, next, "day");
        i += 2;
        continue;
      }
    }
    // German's full weekday names are no English word; its two-letter ones are, so they need the locale.
    const wd = WEEKDAYS[w] ?? (de || w.length > 2 ? DE_WEEKDAYS[w] : undefined);
    if (wd !== undefined) {
      day = addDays(today, (wd - today.getDay() + 7) % 7 || 7);
      mark(t, t, "day");
      i++;
      continue;
    }
    if (w === "in" && next) {
      const len = lengthOf(toks, i + 1, de);
      if (len) {
        exact = new Date(now.getTime() + len.ms);
        mark(t, toks[i + len.used]!, "span");
        i += 1 + len.used;
        continue;
      }
    }
    if ((w === "end" || w === "eo") && next?.w === "of" && toks[i + 2]) {
      const e = endOf(toks[i + 2]!.w, now);
      if (e) {
        day = dayStart(e);
        time = { h: e.getHours(), m: e.getMinutes() };
        mark(t, toks[i + 2]!, "day");
        i += 3;
        continue;
      }
    }
    // "Ende der Woche", "Ende des Monats".
    if (w === "ende" && toks[i + 1] && (toks[i + 1]!.w === "der" || toks[i + 1]!.w === "des") && toks[i + 2]) {
      const e = endOf(DE_UNIT_WORD[toks[i + 2]!.w] ?? "", now);
      if (e) {
        day = dayStart(e);
        time = { h: e.getHours(), m: e.getMinutes() };
        mark(t, toks[i + 2]!, "day");
        i += 3;
        continue;
      }
    }
    const short = { eod: "day", eow: "week", eom: "month", eoq: "quarter", eoy: "year" }[w];
    if (short) {
      const e = endOf(short, now)!;
      day = dayStart(e);
      time = { h: e.getHours(), m: e.getMinutes() };
      mark(t, t, "day");
      i++;
      continue;
    }
    const month = MONTHS[w] ?? DE_MONTHS[w];
    if (month !== undefined && next && /^\d{1,2}(st|nd|rd|th)?$/.test(next.w)) {
      day = upcoming(today, month, parseInt(next.w, 10));
      mark(t, next, "day");
      i += 2;
      continue;
    }
    // "3 Dez", and German's "3. Dezember", whose full stop the words leave out.
    if (/^\d{1,2}(st|nd|rd|th)?$/.test(w) && next && (MONTHS[next.w] ?? DE_MONTHS[next.w]) !== undefined) {
      day = upcoming(today, (MONTHS[next.w] ?? DE_MONTHS[next.w])!, parseInt(w, 10));
      mark(t, next, "day");
      i += 2;
      continue;
    }
    if (/^\d{1,2}(st|nd|rd|th)$/.test(w)) {
      const d = parseInt(w, 10);
      const thisMonth = new Date(today.getFullYear(), today.getMonth(), d);
      day = thisMonth < today ? new Date(today.getFullYear(), today.getMonth() + 1, d) : thisMonth;
      mark(t, t, "day");
      i++;
      continue;
    }
    const tm = timeOf(toks, i, day !== null, de);
    if (tm) {
      time = { h: tm.h, m: tm.m };
      mark(t, toks[i + tm.used - 1]!, "time");
      i += tm.used;
      continue;
    }
    spans.push({ start: t.start, end: t.end, kind: "unknown" });
    i++;
  }

  if (exact) return { date: exact, spans, timeGiven: true };
  if (!day && !time) return { date: null, spans, timeGiven: false };
  let date: Date;
  if (day) date = atHour(day, time?.h ?? DEFAULT_HOUR, time?.m ?? 0);
  else {
    date = atHour(today, time!.h, time!.m);
    if (date <= now) date = addDays(date, 1);
    date = atHour(date, time!.h, time!.m);
  }
  return { date, spans, timeGiven: time !== null };
}

/** The next time a month and day comes round, this year or next. */
function upcoming(today: Date, month: number, d: number): Date {
  const thisYear = new Date(today.getFullYear(), month, d);
  return thisYear < today ? new Date(today.getFullYear() + 1, month, d) : thisYear;
}

/** Resolves a length of time typed in words: a span ("90m", "1h 30") or an end ("until 5pm", "till fri"). */
export function parseLength(input: string, nowAt: Date | number, locale?: string): Length {
  const de = isDeTyped(locale);
  const now = new Date(nowAt);
  const toks = timeTokens(input);
  if (!toks.length) return { ms: null, end: null, spans: [], until: false };
  const first = toks[0]!;
  if (["until", "till", "til", "to", "through", "thru", "bis"].includes(first.w)) {
    const rest = input.slice(toks[1]?.start ?? input.length);
    const offset = toks[1]?.start ?? input.length;
    const when = parseWhen(rest, now, locale);
    const spans: Span[] = [{ start: first.start, end: first.end, kind: "word" }, ...when.spans.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset }))];
    if (!when.date) return { ms: null, end: null, spans, until: true };
    // "until 5" with no day means the next five o'clock, morning or afternoon, whichever comes first.
    let end = when.date;
    const bare = /^\s*(\d{1,2})\s*$/.exec(rest);
    if (bare && Number(bare[1]) >= 1 && Number(bare[1]) <= 11) {
      const h = Number(bare[1]);
      const today = dayStart(now);
      end = [atHour(today, h), atHour(today, h + 12), atHour(addDays(today, 1), h)].find((d) => d > now)!;
    }
    if (end <= now) end = new Date(end.getTime() + 86_400_000);
    return { ms: end.getTime() - now.getTime(), end, spans, until: true };
  }
  const spans: Span[] = [];
  let i = 0;
  if (FILLER.has(first.w) || (de && (DE_FILLER.has(first.w) || first.w === "für"))) {
    spans.push({ start: first.start, end: first.end, kind: "word" });
    i = 1;
  }
  const len = lengthOf(toks, i, de);
  if (!len) {
    for (const t of toks.slice(i)) spans.push({ start: t.start, end: t.end, kind: "unknown" });
    return { ms: null, end: null, spans, until: false };
  }
  spans.push({ start: toks[i]!.start, end: toks[i + len.used - 1]!.end, kind: "span" });
  for (const t of toks.slice(i + len.used)) spans.push({ start: t.start, end: t.end, kind: "unknown" });
  return { ms: len.ms, end: new Date(now.getTime() + len.ms), spans, until: false };
}
