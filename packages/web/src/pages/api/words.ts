import { t } from '../../i18n';
import { example, type Call } from './calls';

/** What a call takes, in one line: its required params, then its optional ones (marked ?), the first five. */
export function paramLine(c: Call): string {
  const props = Object.keys(c.schema.properties ?? {});
  if (!props.length) return c.documented ? t('apiref.noParams') : '';
  const req = new Set(c.schema.required ?? []);
  const xs = [...props.filter((k) => req.has(k)), ...props.filter((k) => !req.has(k)).map((k) => `${k}?`)];
  return xs.length > 5 ? t('apiref.joinAndNMore', { join: xs.slice(0, 5).join(', '), n: xs.length - 5 }) : xs.join(', ');
}

/** Try it's params as typed: a JSON object, or what is wrong with them. */
export function parseParams(text: string): { ok: true; value: object } | { ok: false; error: string } {
  let v: unknown;
  try {
    v = JSON.parse(text || '{}');
  } catch (e) {
    return { ok: false, error: t('apiref.notJson', { detail: (e as Error).message }) };
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? { ok: true, value: v } : { ok: false, error: t('apiref.paramsAreAnObject') };
}

/** A curl example with placeholders for the API key. */
export function curlOf(c: Call, origin: string): string {
  return [
    t('apiref.curlXPostOrigin', { origin, name: c.name }),
    `  -H 'X-Api-Key: K-…' -H 'X-Api-Secret: S-…' \\`,
    `  -H 'content-type: application/json' \\`,
    `  -d '${JSON.stringify(example(c.schema))}'`,
  ].join('\n');
}
