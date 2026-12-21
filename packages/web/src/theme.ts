/**
 * What the person wears, kept in this browser (localStorage, read in a try: a private window has none):
 *
 *   theme   light, dark, or the system's (`themeChoice`, one signal every control reads and sets through `wearTheme`).
 *           Etro draws its dark theme under the `dark` class on <html> (public/boot.js puts it there before the first
 *           paint); kept under `vigil:theme`, and with none the system's is followed. The top bar's switch plays Etro's
 *           theme wash from the control that asked (ThemeToggle).
 *   pair    Etro's colour pair: what is chosen (`--mark`) and what
 *           is at work (`--signal`), drawn vivid and saturated. Vigil offers seven of Etro's vivid tier, each
 *           clearly apart from the others (Kiln, Saffron and Meadow read brown and olive in the light theme, and Orchid
 *           next to Current reads as the same purple, so they are left out); Current, Etro's lavender at full strength,
 *           is the default. Kept under `vigil:palette` (boot.js puts it on <html>
 *           before the first paint), and on the person's account (SetUserAppearance), so it follows them to any browser: the
 *           newer of the two wins. A picker chooses through `usePickPair`: the change uses Etro’s relay
 *           (EtroProvider's `transition`, as a 120 ms cross-fade under Reduce motion), and the provider hands the pair
 *           to `setPair`, which keeps it.
 *   sky     the night sky behind the pages (components/sky) on or off, kept under `vigil:sky` in this browser, and where
 *           it lies (the corner or centred), under `vigil:sky-place`.
 *   glass   translucent surfaces: the page's cards and the top bar frosted over the sky, under `vigil:glass`.
 */
import type { MouseEvent } from 'react';
import { applyDocumentTheme, type Theme } from '@/etro/ui/theme-toggle';
import { usePalette, type Palette } from '@/etro/ui/etro-provider';
import { signal } from './lib/signal';
import { store } from './lib/store';
import { write } from './lib/api';
import { sayNotSaved } from './lib/saved';
import { t } from './i18n';

/* ---------------------------------------------------------------- what is kept */

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const keep = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {}
};

/* ---------------------------------------------------------------- the theme */

export const THEME_KEY = 'vigil:theme';

export const currentTheme = (): Theme => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');

/** what the person chose: light, dark, or the system's (nothing kept: the system's is followed as it changes) */
export type ThemeChoice = Theme | 'system';
const kept = read(THEME_KEY);
/** the choice, wherever it was made (the account menu, Your account › Appearance, the top bar, ⌘⇧L, the command bar) */
export const themeChoice = signal<ThemeChoice>(kept === 'dark' || kept === 'light' ? kept : 'system');

/** wear `theme` now and keep it */
export function setTheme(theme: Theme) {
  applyDocumentTheme(theme, THEME_KEY);
  themeChoice.set(theme);
}

/** Wear a choice: light or dark, kept; or the system's, nothing kept, followed as the system changes. */
export function wearTheme(c: ThemeChoice) {
  if (c !== 'system') return setTheme(c);
  try {
    localStorage.removeItem(THEME_KEY);
  } catch {}
  themeChoice.set('system');
  applyDocumentTheme(window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark', null);
}

/** nothing kept: follow the system's when it changes */
export function followSystemTheme() {
  const m = window.matchMedia?.('(prefers-color-scheme: dark)');
  m?.addEventListener('change', (e) => {
    if (themeChoice() === 'system') applyDocumentTheme(e.matches ? 'dark' : 'light', null);
  });
}

/* ---------------------------------------------------------------- the colour pair */

/** the pairs Vigil offers, in the order of their hues (a picker shows them so) */
export const PAIRS = ['current', 'fuchsia', 'crimson', 'jade', 'reef', 'azure', 'cobalt'] as const satisfies readonly Palette[];
export type Pair = (typeof PAIRS)[number];
/** a pair's name, in the person's language */
const NAMES: Record<Pair, () => string> = {
  current: () => t('shell.pairCurrent'),
  fuchsia: () => t('shell.pairFuchsia'),
  crimson: () => t('shell.pairCrimson'),
  jade: () => t('shell.pairJade'),
  reef: () => t('shell.pairReef'),
  azure: () => t('shell.pairAzure'),
  cobalt: () => t('shell.pairCobalt'),
};
export const pairName = (p: Pair) => NAMES[p]();
const DEFAULT_PAIR: Pair = 'current';
const isPair = (v: unknown): v is Pair => PAIRS.includes(v as Pair);
/** a pair id kept here or on the account, as the pair worn: anything Vigil does not offer is worn as the default */
const pairOf = (id: unknown): Pair => (isPair(id) ? id : DEFAULT_PAIR);

const PAIR_KEY = 'vigil:palette';
const AT_KEY = 'vigil:appearance-at';

/** the pair worn now, from this browser (main.tsx hands it to EtroProvider) */
export const pair = signal<Pair>(pairOf(read(PAIR_KEY)));

/** Wear another pair: kept here and on the person's account, chosen from a swatch. */
export function setPair(p: Pair) {
  if (p === pair()) return;
  keep(PAIR_KEY, p);
  pair.set(p);
  touched();
}

/**
 * A picker's swatch pressed: the pair, applied by Etro's provider (main.tsx), which hands it to
 * `setPair`. Asked through the provider, the change plays whatever React renders (in development a render runs twice,
 * and a pair that came only as the provider's new prop switched at once there).
 */
export function usePickPair(): (p: Pair, press: MouseEvent<HTMLElement>) => void {
  const { setPalette } = usePalette();
  return (p, press) => {
    // A second choice can arrive before the first snapshot is drawn. Relay keeps rapid choices interruptible.
    if (p !== pair()) setPalette(p, { at: press, look: 'relay' });
  };
}

/* ---------------------------------------------------------------- following the person to any browser */

let timer: ReturnType<typeof setTimeout> | undefined;
/** a change goes to the account a moment after the person stops (a run of presses sends once) */
function touched() {
  keep(AT_KEY, String(Date.now()));
  // (a session that may only set two-step up may save nothing: the pair goes to the account once it is a full one)
  const u = store.user() as { restricted?: string } | null;
  if (!u || u.restricted) return;
  clearTimeout(timer);
  timer = setTimeout(
    () =>
      void write('SetUserAppearance', {
        appearance: { scheme: pair(), at: Number(read(AT_KEY)) || Date.now() },
      }).catch(sayNotSaved),
    900,
  );
}
/** signed in: the account's pair is worn when it is newer than this browser's; this browser's goes to the account when
 * it is the newer */
let seen: string | undefined;
store.user.subscribe(() => {
  const u = store.user() as { id?: string; restricted?: string; appearance?: { scheme?: string; at?: number } } | null;
  if (!u?.id || u.restricted || u.id === seen) return;
  seen = u.id;
  const a = u.appearance;
  const here = Number(read(AT_KEY)) || 0;
  if (a && (a.at ?? 0) > here) {
    const p = pairOf(a.scheme);
    keep(PAIR_KEY, p);
    keep(AT_KEY, String(a.at));
    pair.set(p);
  } else if (here > (a?.at ?? 0)) touched();
});

/* ---------------------------------------------------------------- the night sky */

const SKY_KEY = 'vigil:sky';
/** the night sky behind the pages (components/sky), on unless the person turned it off; kept in this browser */
export const sky = signal<boolean>(read(SKY_KEY) !== 'off');
/** The night sky on or off: kept in this browser; the sky fades itself in or out. */
export function setSky(on: boolean) {
  keep(SKY_KEY, on ? 'on' : 'off');
  sky.set(on);
}

/** where the sky lies in the window: in the pane's upper right (the default), or centred behind the whole page as on
 * the sign-in page; kept in this browser under `vigil:sky-place` */
export type SkyPlace = 'corner' | 'center';
const SKY_PLACE_KEY = 'vigil:sky-place';
export const skyPlace = signal<SkyPlace>(read(SKY_PLACE_KEY) === 'center' ? 'center' : 'corner');
export function setSkyPlace(place: SkyPlace) {
  keep(SKY_PLACE_KEY, place);
  skyPlace.set(place);
}

/* ---------------------------------------------------------------- translucent surfaces */

const GLASS_KEY = 'vigil:glass';
/** the page's cards and the top bar frosted, letting the sky through (styles/glass.css): off unless the person turned it
 * on; kept in this browser, put on <html> before the first paint by boot.js */
export const glass = signal<boolean>(read(GLASS_KEY) === 'on');
export function setGlass(on: boolean) {
  keep(GLASS_KEY, on ? 'on' : 'off');
  glass.set(on);
  document.documentElement.toggleAttribute('data-vigil-glass', on);
}
