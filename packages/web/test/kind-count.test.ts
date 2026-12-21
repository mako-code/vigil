// A count of a resource type says its plural ("2 workflows", "2 Benachrichtigungskanäle"): for every type kind.count
// names, in both languages, the count of two differs from the count of one, unless the word is the same in both
// numbers (German "Server", and Core).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMessage } from '@vigil/shared/i18n/message';
import en from '../src/i18n/en/kind.ts';
import de from '../src/i18n/de/kind.ts';

/** the types a select names, read from the message itself */
const typesIn = (src: string) => [...new Set([...src.matchAll(/([A-Z][A-Za-z]+) \{/g)].map((m) => m[1]!))];
const SAME: Record<string, string[]> = { en: ['System'], de: ['Server', 'System'] };

for (const [lang, cat] of [
  ['en', en],
  ['de', de],
] as const) {
  test(`kind.count in ${lang}: two of a type is its plural`, () => {
    const src = cat['kind.count'];
    const types = typesIn(src);
    assert.ok(types.length >= 8, `found the types in ${lang}`);
    for (const type of types) {
      const one = formatMessage(src, { n: 1, type }, lang).replace(/^1 /, '');
      const two = formatMessage(src, { n: 2, type }, lang).replace(/^2 /, '');
      if (SAME[lang]!.includes(type)) continue;
      assert.notEqual(two, one, `${lang} ${type}: "2 ${two}" repeats the singular`);
    }
  });
}
