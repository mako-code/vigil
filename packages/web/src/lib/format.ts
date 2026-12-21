/** Numbers and times said the house way: tabular, short, exact where it matters. */
import { signal } from './signal';
import { fmt, has, tk } from '../i18n';

/**
 * A clock every relative time follows (`ago`), ticking every 15 s: a component that says one reads `useValue(tick)` (or
 * `useNow()`), so "just now" becomes "1 minute ago" on its own, on every page, without each one keeping a timer.
 */
export const tick = signal(Date.now());
setInterval(() => tick.set(Date.now()), 15_000);
export const now = () => Date.now();

/** sizes, numbers and times in the person's language: `@vigil/shared/i18n/format` (Intl) through `fmt()` */
export const bytes = (n: number | undefined, digits = 1): string => fmt().bytes(n, digits);
export const num = (n: number | undefined, d?: { min?: number; max?: number }): string => fmt().number(n, d);
export const list = (items: string[], kind?: 'and' | 'or'): string => fmt().list(items, kind);

/** A chart's ceiling: the smallest 1, 2 or 4 × 10ⁿ at or over v, so the axis ticks end on it (0 / ½ / 1, 0 / 1 / 2,
 * 0 / 2 / 4) and no tick is drawn over the plot. */
export function niceCeil(v: number, floor = 1): number {
  const x = Math.max(v, floor);
  if (!Number.isFinite(x) || x <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(x));
  const f = x / mag;
  return Number(((f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : 10) * mag).toPrecision(6));
}
export const rate = (bps: number | undefined) => fmt().rate(bps);
export const gb = (n: number | undefined) => fmt().gb(n);
export const pct = (n: number | undefined, digits = 0) => fmt().pct(n, digits);
export const duration = (ms: number | undefined): string => fmt().duration(ms);
export const uptime = (seconds: number | undefined): string => fmt().uptime(seconds);
/** a time against now in words ("5 minutes ago", "vor 5 Minuten"), following the 15 s clock */
export const ago = (ts: number | undefined, at?: number): string => fmt().ago(ts, at ?? now());
export const clock = (ts: number) => fmt().clock(ts);
export const dateTime = (ts: number) => fmt().dateTime(ts);

/** "DeployApp" → "Deploy app" */
/** a run's or change's name in words, in the person's language (`op.<Name>`), else the English made from its name. i18n-dynamic: op. */
export function opWords(op: string): string {
  return tk(`op.${op}`, undefined, opEnglish(op));
}
function opEnglish(op: string): string {
  const w = op.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
  // the names that keep their capitals ("Create API key", not "Create api key")
  const keep: Record<string, string> = { api: 'API', aws: 'AWS', toml: 'TOML', ssh: 'SSH', github: 'GitHub', ldap: 'LDAP' };
  return (w.charAt(0) + w.slice(1).toLowerCase()).replace(/\b(api|aws|toml|ssh|github|ldap)\b/g, (m) => keep[m] ?? m);
}

/**
 * a step of a run in the person's language (`stage.<its English name>`); an API name (DeployApp) in words. A name
 * Vigil has no words for (a workflow's step a person named "Wait") is said as written: every `stage.` word comes with
 * this module, so one not here is none of Vigil's, and asking for it would only fetch the area again. i18n-dynamic: stage.
 */
export const stageWords = (stage: string): string =>
  /^[A-Z][a-z]+[A-Z][A-Za-z]*$/.test(stage) ? opWords(stage) : has(`stage.${stage}`) ? tk(`stage.${stage}`, undefined, stage) : stage;

export const short = (s: string | undefined, n = 8) => (s ? s.replace(/^sha256:/, '').slice(0, n) : '');

/** A link someone typed, as an href only when it is http(s): anything else (javascript:, data:) is shown as text. */
export function webHref(url: string | undefined): string | undefined {
  try {
    const u = new URL(String(url ?? ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Why a server can't be reached, and a sentence that ends in a raw network error, in plain words: shared with Core,
 * which writes alert bodies with the same words (`@vigil/shared` text.ts). */
import { plainError as plainErrorIn, reachWords as reachWordsIn } from '@vigil/shared';
import { locale } from '../i18n';
export const plainError = (text: string | undefined): string => plainErrorIn(text, locale());
export const reachWords = (error: unknown): string => reachWordsIn(error, locale());
