/** Reading an area's English and German, and writing the German (show.mjs, put.mjs). */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const ROOT = path.resolve(import.meta.dirname, '../..');
const WEB = path.join(ROOT, 'packages/web/src/i18n');
const CORE = path.join(ROOT, 'packages/shared/src/i18n/core');
const file = (area, l) => (area === 'core' ? path.join(CORE, `${l}.ts`) : path.join(WEB, l, `${area}.ts`));
export async function entries(area) {
  const load = async (l) => {
    const f = file(area, l);
    if (!fs.existsSync(f)) return {};
    const m = await import(`${pathToFileURL(f).href}?t=${Date.now()}`);
    return area === 'core' ? m[l === 'en' ? 'CORE_EN' : 'CORE_DE'] : m.default;
  };
  return { en: Object.entries(await load('en')), de: { ...(await load('de')) } };
}
export function writeDe(area, en, de) {
  const lines = en.filter(([k]) => k in de).map(([k]) => `  '${k}': ${JSON.stringify(de[k])},`);
  const body = lines.join('\n');
  const text =
    area === 'core'
      ? `/** Core's messages a person reads, German (docs/i18n/GLOSSARY.de.md). scripts/i18n-check.mjs holds it to every key. */\nimport type { CORE_EN } from './en.ts';\nexport const CORE_DE: Partial<Record<keyof typeof CORE_EN, string>> = {\n${body}\n};\n`
      : `/** ${area}: German (docs/i18n/GLOSSARY.de.md); every key of en/${area}.ts. */\nimport type en from '../en/${area}';\n\nexport default {\n${body}\n} satisfies Partial<Record<keyof typeof en, string>>;\n`;
  fs.writeFileSync(file(area, 'de'), text);
}
