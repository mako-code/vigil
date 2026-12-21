#!/usr/bin/env node
/**
 * Adds English messages to an area by hand: `node scripts/i18n/add.mjs <area> <key>=<English> …` (key without the
 * area's prefix). Keeps the file sorted; an existing key is replaced.
 */
import fs from 'node:fs';
import path from 'node:path';
const [area, ...pairs] = process.argv.slice(2);
const ROOT = path.resolve(import.meta.dirname, '../..');
const f =
  area === 'core' ? path.join(ROOT, 'packages/shared/src/i18n/core/en.ts') : path.join(ROOT, 'packages/web/src/i18n/en', `${area}.ts`);
const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
const cat = new Map([...text.matchAll(/^\s*'([^']+)': (".*"),$/gm)].map((m) => [m[1], JSON.parse(m[2])]));
for (const p of pairs) {
  const i = p.indexOf('=');
  const k = p.slice(0, i);
  cat.set(k.includes('.') ? k : `${area === 'core' ? 'err' : area}.${k}`, p.slice(i + 1));
}
const lines = [...cat]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`)
  .join('\n');
const head =
  area === 'core'
    ? `/** Core's messages a person reads (refusals, alerts, run titles), English: the source. Keys are stable codes\n * (scripts/i18n/core-errors.mjs adds refusals); the UI shows them in the person's language, Core answers the English. */\nexport const CORE_EN = {\n`
    : (text.match(/^\/\*\*[\s\S]*?\*\/\n/)?.[0] ?? `/** ${area}: English, the source. */\n`) + 'export default {\n';
fs.writeFileSync(f, `${head}${lines}\n};\n`);
console.log(`${area}: ${cat.size} keys`);
