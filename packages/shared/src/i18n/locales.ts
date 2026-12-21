/** The languages Vigil speaks. English is the source; every key is in every catalog. */
export const LOCALES = ['en', 'de'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

/** each language named in itself, as a language picker shows it */
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', de: 'Deutsch' };

export const isLocale = (v: unknown): v is Locale => typeof v === 'string' && (LOCALES as readonly string[]).includes(v);

/**
 * The first of someone's languages Vigil speaks ("de-AT" → de), from the browser's list (`navigator.languages`) or an
 * Accept-Language header; none of them, `fallback`.
 */
export function pickLocale(wanted: readonly string[] | string | undefined | null, fallback: Locale = DEFAULT_LOCALE): Locale {
  const list =
    typeof wanted === 'string'
      ? wanted
          .split(',')
          .map((p) => p.split(';')[0]!.trim())
          .filter(Boolean)
      : [...(wanted ?? [])];
  for (const tag of list) {
    const base = tag.toLowerCase().split(/[-_]/)[0];
    if (isLocale(base)) return base;
  }
  return fallback;
}
