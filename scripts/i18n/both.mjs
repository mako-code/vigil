#!/usr/bin/env node
/**
 * Adds messages in English and German at once: `node scripts/i18n/both.mjs <area> '<key>=<English>|<German>' …` (key
 * without the area's prefix). Both files stay sorted as add.mjs and put.mjs keep them; an existing key is replaced.
 * The German follows docs/i18n/GLOSSARY.de.md (du, short, the glossary's words).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { entries, writeDe } from './io.mjs';

const [area, ...pairs] = process.argv.slice(2);
if (!area || !pairs.length) throw new Error("usage: both.mjs <area> '<key>=<English>|<German>' …");
const parsed = pairs.map((p) => {
  const i = p.indexOf('=');
  const j = p.lastIndexOf('|');
  if (i < 1 || j < i) throw new Error(`not "key=English|German": ${p}`);
  const k = p.slice(0, i);
  return { key: k.includes('.') ? k : `${area}.${k}`, en: p.slice(i + 1, j), de: p.slice(j + 1) };
});
execFileSync(process.execPath, [path.join(import.meta.dirname, 'add.mjs'), area, ...parsed.map((x) => `${x.key}=${x.en}`)], {
  stdio: 'inherit',
});
const { en, de } = await entries(area);
for (const x of parsed) de[x.key] = x.de;
writeDe(area, en, de);
console.log(`${area}: ${parsed.length} in German too`);
