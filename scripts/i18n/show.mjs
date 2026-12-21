#!/usr/bin/env node
/**
 * The English of an area, numbered, for a translator: `node scripts/i18n/show.mjs <area> [from] [to] [--missing]`
 * (`core` is Core's catalog). Each line `n|English`; with --missing only the keys German lacks. put.mjs takes
 * `n|Deutsch` lines back.
 */
import { entries } from './io.mjs';
const [area, from = '1', to = '100000'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const missing = process.argv.includes('--missing');
const { en, de } = await entries(area);
en.forEach(([k, v], i) => {
  const n = i + 1;
  if (n < +from || n > +to) return;
  if (missing && k in de) return;
  console.log(`${n}|${v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`);
});
