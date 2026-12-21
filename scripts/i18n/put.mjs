#!/usr/bin/env node
/**
 * Writes German into an area: `node scripts/i18n/put.mjs <area> < lines` with lines `n|Deutsch` (n from show.mjs).
 * Keeps what the area has, replaces the numbers given, writes de/<area>.ts in the English order.
 */
import fs from 'node:fs';
import { entries, writeDe } from './io.mjs';
const [area] = process.argv.slice(2);
const { en, de } = await entries(area);
const input = fs
  .readFileSync(0, 'utf8')
  .split('\n')
  .filter((l) => l.trim());
let n = 0;
for (const line of input) {
  const m = /^(\d+)\|(.*)$/.exec(line);
  if (!m) throw new Error(`not "n|text": ${line}`);
  const e = en[+m[1] - 1];
  if (!e) throw new Error(`no ${m[1]} in ${area}`);
  de[e[0]] = m[2].replace(/\\(n|\\)/g, (_, c) => (c === 'n' ? '\n' : '\\'));
  n++;
}
writeDe(area, en, de);
console.log(`${area}: ${n} written, ${Object.keys(de).length}/${en.length} in German`);
