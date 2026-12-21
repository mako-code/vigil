/**
 * Numbers, sizes, times and lists in a locale, through `Intl` only: the digits, separators, plural rules, relative
 * times, dates and list joins are the browser's (or Node's) own for the locale. What `Intl` has no short form for in
 * the house style (a duration's unit symbols, "just now") comes from the small table below, per locale.
 *
 * A number and its unit are kept together by a no-break space (U+00A0): "2,4 MB" never breaks at the space.
 */
import type { Locale } from './locales.ts';

export const NBSP = ' ';

interface Words {
  ms: string;
  s: string;
  min: string;
  h: string;
  d: string;
  justNow: string;
  never: string;
  none: string;
}

const WORDS: Record<Locale, Words> = {
  en: { ms: 'ms', s: 's', min: 'min', h: 'h', d: 'd', justNow: 'just now', never: 'never', none: '—' },
  de: { ms: 'ms', s: 's', min: 'Min.', h: 'Std.', d: 'Tg.', justNow: 'gerade eben', never: 'nie', none: '—' },
};

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export interface Formatters {
  locale: Locale;
  /** 1234.5 → "1,234.5" / "1.234,5" */
  number(n: number | undefined, digits?: { min?: number; max?: number }): string;
  /** a whole number with grouping */
  int(n: number | undefined): string;
  /** 12.3 (a percent, not a fraction) → "12%" / "12 %" */
  pct(n: number | undefined, digits?: number): string;
  /** 2_516_582 → "2.4 MB" / "2,4 MB" (powers of 1024) */
  bytes(n: number | undefined, digits?: number): string;
  /** bytes per second → "2.4 MB/s" */
  rate(bps: number | undefined): string;
  /** gigabytes as a number → "12.5 GB" */
  gb(n: number | undefined): string;
  /** milliseconds → "340 ms", "4.0 s", "1 min 5 s", "1 h 12 min" / "1 Std. 12 Min." */
  duration(ms: number | undefined): string;
  /** a span of seconds, whole units: "29 s", "4 min", "3 h 12 min", "2 d 5 h" / "3 Std. 12 Min." */
  span(seconds: number): string;
  /** seconds a thing has been up → "2 d 3 h" / "2 Tg. 3 Std." */
  uptime(seconds: number | undefined): string;
  /** a time against now → "just now", "5 minutes ago", "in 2 hours" / "vor 5 Minuten"; a week on, its date */
  ago(ts: number | undefined, now?: number): string;
  /** "18:40:12" / "6:40:12 PM" */
  clock(ts: number): string;
  /** "23 Nov, 18:40" / "23. Nov., 18:40" */
  dateTime(ts: number): string;
  /** "11/23/2026, 6:40 PM" / "23.11.2026, 18:40" */
  dateTimeFull(ts: number): string;
  /** "Nov 23, 2026" / "23. Nov. 2026" */
  date(ts: number): string;
  /** ["A","B","C"] → "A, B, and C" / "A, B und C"; `or` for a choice */
  list(items: string[], kind?: 'and' | 'or'): string;
  /** the plural category of a count ("one", "other", …) */
  plural(n: number): Intl.LDMLPluralRule;
}

const cache = new Map<string, Formatters>();

export function formatters(locale: Locale): Formatters {
  const had = cache.get(locale);
  if (had) return had;
  const w = WORDS[locale];
  const nf = new Map<string, Intl.NumberFormat>();
  const num = (min = 0, max = 3) => {
    const k = `${min}/${max}`;
    let f = nf.get(k);
    if (!f) nf.set(k, (f = new Intl.NumberFormat(locale, { minimumFractionDigits: min, maximumFractionDigits: Math.max(min, max) })));
    return f;
  };
  const pctF = new Map<number, Intl.NumberFormat>();
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const pr = new Intl.PluralRules(locale);
  const lists = { and: new Intl.ListFormat(locale, { type: 'conjunction' }), or: new Intl.ListFormat(locale, { type: 'disjunction' }) };
  // a run's and a log's clock: to the second, on the 24-hour clock in every language (as the logs' own timestamps)
  const clockF = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const dtF = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fullF = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const dateF = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const dateThisYear = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
  const unit = (v: string, u: string) => `${v}${NBSP}${u}`;
  const fixed = (n: number, d: number) => num(d, d).format(n);

  const f: Formatters = {
    locale,
    number: (n, d) => (n === undefined || !Number.isFinite(n) ? w.none : num(d?.min ?? 0, d?.max ?? 3).format(n)),
    int: (n) => (n === undefined || !Number.isFinite(n) ? w.none : num(0, 0).format(n)),
    pct(n, digits = 0) {
      if (n === undefined || !Number.isFinite(n)) return w.none;
      let p = pctF.get(digits);
      if (!p)
        pctF.set(
          digits,
          (p = new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: digits })),
        );
      return p.format(n / 100);
    },
    bytes(n, digits = 1) {
      if (n === undefined || !Number.isFinite(n) || n <= 0) return unit('0', 'B');
      if (n < 1) return unit(fixed(n, 1), 'B');
      const i = Math.max(0, Math.min(BYTE_UNITS.length - 1, Math.floor(Math.log(n) / Math.log(1024))));
      const v = n / 1024 ** i;
      return unit(v >= 100 || i === 0 ? num(0, 0).format(Math.round(v)) : fixed(v, digits), BYTE_UNITS[i]!);
    },
    rate: (bps) => `${f.bytes(bps ?? 0)}/s`,
    gb: (n) => (n === undefined ? w.none : unit(n >= 100 ? num(0, 0).format(Math.round(n)) : fixed(n, 1), 'GB')),
    duration(ms) {
      if (ms === undefined || !Number.isFinite(ms) || ms < 0) return w.none;
      if (ms < 1000) return unit(num(0, 0).format(Math.round(ms)), w.ms);
      const s = ms / 1000;
      if (s < 10) return unit(fixed(s, 1), w.s);
      // whole seconds first, so 29 min 59.6 s reads "30 min", never "29 min 60 s"
      const total = Math.round(s);
      if (total < 60) return unit(num(0, 0).format(total), w.s);
      const m = Math.floor(total / 60);
      const rs = total % 60;
      if (m < 60) return rs ? `${unit(String(m), w.min)} ${unit(String(rs), w.s)}` : unit(String(m), w.min);
      const h = Math.floor(m / 60);
      return `${unit(num(0, 0).format(h), w.h)} ${unit(String(m % 60), w.min)}`;
    },
    span(seconds) {
      const s = Math.max(0, Math.floor(seconds));
      if (s < 60) return unit(String(s), w.s);
      const m = Math.floor(s / 60);
      if (m < 60) return unit(String(m), w.min);
      const h = Math.floor(m / 60);
      if (h < 24) return m % 60 ? `${unit(String(h), w.h)} ${unit(String(m % 60), w.min)}` : unit(String(h), w.h);
      const d = Math.floor(h / 24);
      return h % 24 ? `${unit(num(0, 0).format(d), w.d)} ${unit(String(h % 24), w.h)}` : unit(num(0, 0).format(d), w.d);
    },
    uptime(seconds) {
      if (!seconds) return w.none;
      const d = Math.floor(seconds / 86400);
      const h = Math.floor((seconds % 86400) / 3600);
      const m = Math.floor((seconds % 3600) / 60);
      return d
        ? `${unit(num(0, 0).format(d), w.d)} ${unit(String(h), w.h)}`
        : h
          ? `${unit(String(h), w.h)} ${unit(String(m), w.min)}`
          : unit(String(m), w.min);
    },
    ago(ts, now = Date.now()) {
      if (!ts) return w.never;
      const s = Math.round((ts - now) / 1000);
      const a = Math.abs(s);
      if (a < 10) return w.justNow;
      if (a < 60) return rtf.format(s, 'second');
      if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
      if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
      if (a < 86400 * 7) return rtf.format(Math.round(s / 86400), 'day');
      return (new Date(ts).getFullYear() === new Date(now).getFullYear() ? dateThisYear : dateF).format(ts);
    },
    clock: (ts) => clockF.format(ts),
    dateTime: (ts) => dtF.format(ts),
    dateTimeFull: (ts) => fullF.format(ts),
    date: (ts) => dateF.format(ts),
    list: (items, kind = 'and') => lists[kind].format(items),
    plural: (n) => pr.select(n),
  };
  cache.set(locale, f);
  return f;
}
