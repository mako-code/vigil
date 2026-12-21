/**
 * Vigil: an app template source, the JSON document an admin points Core at (docs/site/deploying/templates.md):
 *
 *   { "vigil_templates": 1, "name": "Acme", "templates": [ { "id", "name", "description", "category", "icon",
 *     "compose" or "compose_url", "env", "docs" } ] }
 *
 * Everything in it is someone else's text: names and descriptions are shown as text, a compose file is only ever put in
 * the editor for a person to read before it deploys, links are http(s) only, and icons are Vigil glyph names (an
 * `icon_url` is read and dropped: the browser loads nothing from a source's hosts).
 */
import { z } from 'zod';

export const TEMPLATE_SOURCE_VERSION = 1;
/** at most this many templates in one source */
export const TEMPLATE_SOURCE_MAX_TEMPLATES = 200;
/** one compose file, written in the document or read from compose_url */
export const TEMPLATE_COMPOSE_MAX_BYTES = 256 * 1024;

const webUrl = z
  .string()
  .max(2048)
  .regex(/^https?:\/\/[^\s/]+/i, 'an http(s) address');

export const SourceTemplateSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'letters, digits, dots, dashes and underscores, at most 64'),
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(''),
    category: z.string().trim().max(40).default(''),
    /** a Vigil glyph name (`globe`, `v-volume`); anything else shows the app glyph */
    icon: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/, 'a Vigil glyph name')
      .optional(),
    /** accepted for other tools' sake, never shown: the browser loads nothing from a source's hosts */
    icon_url: z.string().max(2048).optional(),
    compose: z.string().max(TEMPLATE_COMPOSE_MAX_BYTES, 'a compose file is at most 256 KiB').optional(),
    compose_url: webUrl.optional(),
    /** KEY=value lines: defaults for the variables the compose file reads */
    env: z.string().max(65_536).default(''),
    docs: webUrl.optional(),
  })
  .refine((t) => (t.compose === undefined) !== (t.compose_url === undefined), 'give compose or compose_url, one of them');
export type SourceTemplate = z.infer<typeof SourceTemplateSchema>;

export const TemplateSourceDocSchema = z.object({
  vigil_templates: z.literal(TEMPLATE_SOURCE_VERSION, { message: 'vigil_templates is 1 (the format’s version)' }),
  name: z.string().trim().max(80).optional(),
  templates: z.array(z.unknown()).max(TEMPLATE_SOURCE_MAX_TEMPLATES, `at most ${TEMPLATE_SOURCE_MAX_TEMPLATES} templates in one source`),
});

/**
 * Why a value was not taken, in words that never quote it: the schema's own message, or for the kinds
 * whose message would name what was received, a fixed word.
 */
function issueWords(i: z.core.$ZodIssue | { code: string; message: string }): string {
  if (
    [
      'invalid_value',
      'invalid_literal',
      'invalid_enum_value',
      'unrecognized_keys',
      'invalid_union',
      'invalid_key',
      'invalid_element',
    ].includes(i.code)
  )
    return 'is not a value it takes';
  return i.message.length > 120 ? `${i.message.slice(0, 120)}…` : i.message;
}

/**
 * A source document read into its templates: the valid ones, and how many were left out and why (the first few).
 * Throws with a plain reason when the document itself is not one. Pure.
 */
export function readTemplateSource(text: string): { name?: string; templates: SourceTemplate[]; skipped: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // never a word of what was read (the parser's message quotes the text: an internal answer behind an
    // allowed host would show in Settings)
    throw new Error(`It is not JSON (${text.length} characters that do not parse)`);
  }
  const doc = TemplateSourceDocSchema.safeParse(raw);
  // the schema's own words and the path of numbers and its own keys only, never a value from the document
  if (!doc.success)
    throw new Error(
      `It is not a Vigil template source: ${doc.error.issues
        .map((i) => `${i.path.join('.') || 'the document'}: ${issueWords(i)}`)
        .slice(0, 3)
        .join('; ')}`,
    );
  const templates: SourceTemplate[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  doc.data.templates.forEach((t, i) => {
    const r = SourceTemplateSchema.safeParse(t);
    if (!r.success)
      return void skipped.push(
        `templates.${i}: ${r.error.issues
          .map((x) => `${x.path.join('.') || 'it'} ${issueWords(x)}`)
          .slice(0, 2)
          .join('; ')}`,
      );
    if (seen.has(r.data.id)) return void skipped.push(`templates.${i}: the id ${r.data.id} is used twice`);
    seen.add(r.data.id);
    templates.push(r.data);
  });
  return { name: doc.data.name || undefined, templates, skipped };
}
