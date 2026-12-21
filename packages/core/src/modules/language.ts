/**
 * Languages (docs/site Language): a person's own choice of the UI's language, kept with their account so it follows
 * them to any browser (`SetUserLanguage`; null follows the browser), and Core's default language (`SetDefaultLanguage`,
 * admins; first from VIGIL_DEFAULT_LANGUAGE, else English): what alerters that name no language of their own write
 * in, and what the UI speaks to a browser whose languages Vigil does not speak.
 */
import { isLocale, LOCALES, DEFAULT_LOCALE, type Locale } from '@vigil/shared/i18n/locales';
import { read, write } from '../api.ts';
import { core } from '../core.ts';
import { requireAdmin } from '../permissions.ts';
import { recordWrite } from '../updates.ts';
import { HttpError, updateStored } from '../users.ts';

const KV = 'default_language';

/** Core's default language: the admins' choice, else VIGIL_DEFAULT_LANGUAGE, else English */
export function coreLanguage(): Locale {
  const kept = core.db.kvGet<string>(KV);
  if (isLocale(kept)) return kept;
  const env = process.env.VIGIL_DEFAULT_LANGUAGE?.trim().toLowerCase();
  return isLocale(env) ? env : DEFAULT_LOCALE;
}

export function registerLanguage() {
  write(
    'SetUserLanguage',
    (p: { language: string | null }, ctx) => {
      if (p.language !== null && !isLocale(p.language))
        throw new HttpError(400, { code: 'err.language.aLanguageIsOneOfLocales', params: { LOCALES: LOCALES.join(', ') } });
      const user = updateStored(ctx.user.id, (d) => {
        if (p.language) d.language = p.language as Locale;
        else delete d.language;
      });
      return { ok: true, language: user.language ?? null };
    },
    {
      summary:
        "The signed-in person's language for the UI (en, de), kept with their account so it follows them to any browser; null follows the browser's languages",
    },
  );

  read('GetLanguageSettings', () => ({ default_language: coreLanguage(), languages: [...LOCALES] }), {
    summary: "The languages Vigil speaks and Core's default language (what notification channels without a language of their own write in)",
  });

  write(
    'SetDefaultLanguage',
    (p: { language: string }, ctx) => {
      requireAdmin(ctx.user);
      if (!isLocale(p.language))
        throw new HttpError(400, { code: 'err.language.aLanguageIsOneOfLocales2', params: { LOCALES: LOCALES.join(', ') } });
      const was = coreLanguage();
      core.db.kvSet(KV, p.language);
      if (was !== p.language) recordWrite('SetDefaultLanguage', { type: 'System', id: '' }, ctx.user, `Default language: ${p.language}`);
      return { default_language: p.language };
    },
    { summary: "Admins: Core's default language (en, de): what notification channels without a language of their own write in" },
  );
}
