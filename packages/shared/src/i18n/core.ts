/**
 * Core's own words a person reads (refusals, alert titles and bodies, run titles), by a stable code with values:
 * Core answers the English (`coreText`), and the UI, or an alerter set to another language, writes the same code in
 * the person's language (`coreText(code, params, 'de')`).
 */
import { formatMessage } from './message.ts';
import { CORE_EN } from './core/en.ts';
import { CORE_DE } from './core/de.ts';
import type { Locale } from './locales.ts';

type CoreKey = keyof typeof CORE_EN;
export interface Coded {
  code: CoreKey | (string & {});
  params?: Record<string, unknown>;
}

const CATALOGS: Record<Locale, Partial<Record<string, string>>> = { en: CORE_EN, de: CORE_DE };

/** a code's message in a language (English when the language lacks it; the code itself when no catalog has it) */
export function coreText(code: string, params: Record<string, unknown> = {}, locale: Locale = 'en'): string {
  const src = CATALOGS[locale][code] ?? CATALOGS.en[code];
  return src === undefined ? code : formatMessage(src, params, locale);
}

export const hasCoreText = (code: string): boolean => code in CORE_EN;
