/**
 * The words on screen, in the person's language (docs/i18n/GLOSSARY.de.md for the German; docs/site Language).
 *
 * - `t('apps.deploy')`, `t('apps.services', { n })`: a message from the catalogs (`i18n/en`, `i18n/de`; English is
 *   the source, every key is in both, `scripts/i18n-check.mjs` holds it). Messages are ICU (`@vigil/shared/i18n/message`):
 *   plurals, select, `<b>` parts.
 * - `<Msg k="…" values={{ link: (inner) => <A href="…">{inner}</A> }} />` for a message with parts that are elements.
 * - `fmt()`: numbers, sizes, durations, times and lists in the language (`@vigil/shared/i18n/format`, `Intl` only).
 *
 * The language is a signal (lib/signal.ts): the app's root reads it and the catalogs' version (`useWords`, i18n/index.tsx),
 * so a switch, or an area's words arriving, draws the whole window again in place (switches are instant; two languages
 * are never on screen at once). Which: the
 * person's choice kept in Core (`SetUserLanguage`, so it follows them to any browser), else this browser's copy of it,
 * else the browser's languages. `<html lang>` follows.
 */
import { signal } from '../lib/signal';
import { formatMessage, type Values } from '@vigil/shared/i18n/message';
import { formatters, type Formatters } from '@vigil/shared/i18n/format';
import { isLocale, LOCALES, pickLocale, type Locale } from '@vigil/shared/i18n/locales';
import type { Key } from './en/index';

export type { Key, Locale };
export { LOCALES };

/*
 * The English comes with the code that says it: the build adds, to every module that names message keys (a literal
 * 'apps.deploy', the start of one built at run time, an `i18n-dynamic: op.` comment), an import that hands the English
 * of exactly those keys to `addWords` (packages/web/i18n-areas.mjs). So the first download has the words of the window
 * and the dashboard, a page's chunk brings its own, and `t()` stays synchronous: a module's words are here before its
 * code runs. Core returns the English with its error codes. Pages that receive just a code bring its words too.
 * For a key the build did not see, asking for it fetches its area, and the words are drawn again when it arrives.
 *
 * Another language comes area by area (i18n/de/<area>.ts), as chunks of their own fetched only when it is worn: the
 * areas of the words here, before the first paint (main.tsx waits for `wordsReady()`), before a switch to it, and
 * before a page whose chunk brought words of a new area is drawn (lib/router's `page()` waits too). Until a language's
 * words are here it is not worn (the words stay in the one before), and a word not here yet is said in English, then
 * again once it arrives.
 */
type Messages = Record<string, string>;
type Loader = () => Promise<{ default: Messages }>;
const CATALOGS: Record<Locale, Partial<Record<Key, string>>> = { en: {}, de: {} };
const areaOf = (key: string) => (/^(alert|err|gh|hook)\./.test(key) ? 'core' : key.slice(0, key.indexOf('.')));
/** every area's English, as a chunk: a key whose words are not here yet (one the build could not see) fetches it */
const EN_AREAS: Record<string, Loader> = Object.fromEntries(
  Object.entries(import.meta.glob<{ default: Messages }>(['./en/*.ts', '!./en/index.ts'])).map(([f, l]) => [f.slice(5, -3), l]),
);
EN_AREAS.core = () => import('@vigil/shared/i18n/core/en').then((m) => ({ default: m.CORE_EN as Messages }));
const OTHER_AREAS: Record<Exclude<Locale, 'en'>, Record<string, Loader>> = {
  de: {
    ...Object.fromEntries(Object.entries(import.meta.glob<{ default: Messages }>('./de/*.ts')).map(([f, l]) => [f.slice(5, -3), l])),
    core: () => import('@vigil/shared/i18n/core/de').then((m) => ({ default: m.CORE_DE as Messages })),
  },
};
/** the areas some of whose English is here ('core': Core's messages) */
const used = new Set<string>(['core']);
/** the areas each language has here whole */
const here: Record<Locale, Set<string>> = { en: new Set(), de: new Set() };
/** areas a word was asked of before they were here: their arrival redraws the words (else nothing is redrawn) */
const missed: Record<Locale, Set<string>> = { en: new Set(), de: new Set() };
/** a catalog arrived that words on screen were waiting for: every `t()` and what reads whole catalogs reads again */
export const catalogs = signal(0);
function arrived(l: Locale, area: string, m: Messages) {
  if (here[l].has(area)) return;
  Object.assign(CATALOGS[l], m);
  here[l].add(area);
  if (l === 'en') used.add(area);
  if (missed[l].delete(area)) catalogs.set((n) => n + 1);
}
/**
 * English words, with the code that says them (the build calls this; see above).
 * @public the module i18n-areas.mjs makes imports it
 */
export function addWords(m: Messages) {
  Object.assign(CATALOGS.en, m);
  for (const k in m) {
    const area = areaOf(k);
    if (used.has(area)) continue;
    used.add(area);
    if (wanted !== 'en') void loadArea(wanted, area);
    if (locale() !== 'en' && locale() !== wanted) void loadArea(locale(), area);
  }
}
const loading = new Map<string, Promise<void>>();
function loadArea(l: Locale, area: string): Promise<void> {
  if (here[l].has(area)) return Promise.resolve();
  const loaders = l === 'en' ? EN_AREAS : OTHER_AREAS[l];
  if (!Object.hasOwn(loaders, area)) return Promise.resolve();
  const load = loaders[area];
  if (!load) return Promise.resolve();
  const k = `${l}:${area}`;
  let p = loading.get(k);
  if (!p) {
    p = load()
      .then((m) => arrived(l, area, m.default))
      .catch(() => {
        loading.delete(k);
      });
    loading.set(k, p);
  }
  return p;
}
/** every area of the words here, in language `l` */
const ensure = (l: Locale): Promise<void> =>
  l === 'en' ? Promise.resolve() : Promise.all([...used].map((a) => loadArea(l, a))).then(() => {});
/** a word not here in `l`: said in English (or as its key) now, again when its area arrives */
function miss(l: Locale, key: string) {
  const area = areaOf(key);
  // e2e/perf-words-check.mjs sets this list to see every word that was not here when it was asked for
  const seen = (globalThis as { __vigilMissedWords?: string[] }).__vigilMissedWords;
  if (l !== 'en' && OTHER_AREAS[l][area] && !here[l].has(area)) {
    seen?.push(`${l}:${key}`);
    missed[l].add(area);
    void loadArea(l, area);
  }
  if (!(key in CATALOGS.en) && EN_AREAS[area] && !here.en.has(area)) {
    seen?.push(`en:${key}`);
    missed.en.add(area);
    void loadArea('en', area);
  }
}
const STORE_KEY = 'vigil:lang';

const stored = (): Locale | null => {
  try {
    const v = localStorage.getItem(STORE_KEY);
    return isLocale(v) ? v : null;
  } catch {
    return null;
  }
};
/** Core's default language (`/auth/info`): what a browser whose languages Vigil does not speak gets */
let coreDefault: Locale = 'en';
const browser = (): Locale =>
  pickLocale(typeof navigator === 'undefined' ? [] : (navigator.languages ?? [navigator.language]), coreDefault);
/** Core said its default language: a person with no choice of their own whose browser Vigil does not speak gets it */
export function setCoreDefault(l: unknown) {
  if (!isLocale(l)) return;
  coreDefault = l;
  if (!choice()) apply(browser());
}

/** what the person chose (null: follow the browser) */
export const choice = signal<Locale | null>(stored());
export const locale = signal<Locale>(stored() ?? browser());

let wanted: Locale = locale();
function apply(l: Locale) {
  wanted = l;
  void ensure(l).then(() => {
    // a later choice won while this one's words were on their way
    if (wanted !== l) return;
    locale.set(l);
    if (typeof document !== 'undefined') document.documentElement.lang = l;
  });
}
/**
 * The words of every area here, in the language worn (and the one being put on): main.tsx waits for it before the
 * first paint, and lib/router before it draws a page whose chunk brought areas of its own.
 */
export const wordsReady = (): Promise<void> => Promise.all([ensure(locale()), ensure(wanted)]).then(() => {});
if (typeof document !== 'undefined') document.documentElement.lang = locale();

/**
 * Take the choice Core keeps for the signed-in person (`/auth/me`'s `language`). None there but one made in this
 * browser: it goes to Core, so the next browser has it too. Signed out: this browser's choice, else the browser's.
 */
export function adoptUser(user: { language?: string | null } | null | undefined) {
  const l = isLocale(user?.language) ? (user!.language as Locale) : null;
  if (l) remember(l);
  else if (user && choice()) void save?.(choice())?.catch(() => {});
  apply(l ?? choice() ?? browser());
}

function remember(l: Locale | null) {
  choice.set(l);
  try {
    if (l) localStorage.setItem(STORE_KEY, l);
    else localStorage.removeItem(STORE_KEY);
  } catch {
    /* a private window keeps nothing */
  }
}

let save: ((l: Locale | null) => Promise<unknown>) | null = null;
/** how a choice reaches Core (set by lib/api's user, so this file has no import of the API) */
export const setLanguageSaver = (fn: typeof save) => (save = fn);

/** the person picks a language (null: follow the browser): at once on screen, then kept in Core */
export function chooseLanguage(l: Locale | null) {
  remember(l);
  apply(l ?? browser());
  void save?.(l)?.catch(() => {});
}

/** a message's source in language `l` (English while `l`'s is not here; undefined when no catalog here has it) */
export function word(l: Locale, key: string): string | undefined {
  void catalogs();
  const mine = (CATALOGS[l] as Messages)[key];
  if (mine !== undefined) return mine;
  miss(l, key);
  return (CATALOGS.en as Messages)[key];
}

/** a message in the person's language */
export function t(key: Key, values?: Values): string {
  const l = locale();
  const src = word(l, key);
  if (src === undefined) return key;
  return values || src.includes("'") ? formatMessage(src, values, l) : src;
}

/** a message whose key is made at run time (a state, a kind, an error code): `fallback` when no catalog has it */
export function tk(key: string, values?: Values, fallback?: string): string {
  const l = locale();
  if (l === 'en' && fallback && areaOf(key) === 'core' && !(key in CATALOGS.en)) return fallback;
  const src = word(l, key);
  if (src === undefined) return fallback ?? key;
  return formatMessage(src, values, l);
}

export const has = (key: string): boolean => key in CATALOGS.en;

/** The names under a prefix whose words in the reader's language contain the term: Core searches by names, a person by what they read. */
export function matchingWords(prefix: string, term: string, l: Locale = locale()): string[] {
  const matches: string[] = [];
  const q = term.trim().toLowerCase();
  for (const key in CATALOGS.en) {
    if (key.startsWith(prefix) && word(l, key)?.toLowerCase().includes(q)) matches.push(key.slice(prefix.length));
  }
  return matches;
}
/** Activity sends Core the API names that match the reader's translated operation labels. */
export const matchingOperations = (l: Locale, term: string): string[] => matchingWords('op.', term, l);

/** numbers, sizes, durations, times and lists in the person's language */
export const fmt = (): Formatters => formatters(locale());

/** a word lowered for the middle of a sentence where the language writes it small (English); German nouns keep their capital */
export const lower = (s: string): string => (locale() === 'en' ? s.toLowerCase() : s);
