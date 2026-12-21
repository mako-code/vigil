/**
 * The words of one of Core's own pages (the share link's, the GitHub App hand-over), in English or German: its area
 * of the app's catalogs (i18n/en/<area>.ts, i18n/de/<area>.ts), held to the same rules by scripts/i18n-check.mjs.
 *
 * Both languages come with the page's code: nothing is fetched to say a word, and nothing is written to this browser's
 * storage. The app's own `t` (i18n/t.ts) fetches a language area by area and keeps the person's choice in Core; a page
 * outside the app does neither. Which language: the browser's languages, or (`kept`, for a page only a signed-in
 * person reaches) the one they chose in the app in this browser, read and never written.
 */
import { formatMessage } from '@vigil/shared/i18n/message';
import { isLocale, pickLocale, type Locale } from '@vigil/shared/i18n/locales';

function chosen(): Locale | null {
  try {
    const kept = localStorage.getItem('vigil:lang');
    return isLocale(kept) ? kept : null;
  } catch {
    // a private window keeps nothing
    return null;
  }
}

export function wordsOf<K extends string>(catalogs: Record<Locale, Record<K, string>>, o: { kept?: boolean } = {}) {
  const locale: Locale = (o.kept ? chosen() : null) ?? pickLocale(navigator.languages ?? [navigator.language]);
  /** a message in the visitor's language */
  const t = (key: K): string => {
    const src = catalogs[locale][key];
    return src.includes("'") ? formatMessage(src, undefined, locale) : src;
  };
  return { locale, t };
}
