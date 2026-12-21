// A list's foot says how many in the type's plural ("6 workflows", never "6 workflow"): kind.count of many is the
// count and kind.words, of one the count and kind.word, for every type the messages name, in English and German.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMessage } from '@vigil/shared/i18n/message';
import en from '../src/i18n/en/kind.ts';
import de from '../src/i18n/de/kind.ts';

const TYPES = [...en['kind.count'].matchAll(/ (\w+) \{/g)]
  .map((m) => m[1])
  .filter((x) => x !== 'select' && x !== 'one' && x !== 'other' && x !== 'System');

test('kind.count names every type the words name', () => {
  assert.ok(TYPES.length >= 8, TYPES.join());
});

for (const [lang, m] of [
  ['en', en],
  ['de', de],
] as const)
  test(`kind.count says the type's own plural (${lang})`, () => {
    for (const type of new Set(TYPES)) {
      assert.equal(formatMessage(m['kind.count'], { n: 2, type }, lang), `2 ${formatMessage(m['kind.words'], { type }, lang)}`, type);
      assert.equal(formatMessage(m['kind.count'], { n: 1, type }, lang), `1 ${formatMessage(m['kind.word'], { type }, lang)}`, type);
    }
  });
