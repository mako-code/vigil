/**
 * The audit log's words: every action Core can write has its words, and no words are left for an action that is gone
 * (the audit page builds the key from the action, `audit.action.${action}`, so the i18n check cannot see either).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT_ACTIONS } from '@vigil/shared/audit';
import en from '../src/i18n/en/audit.ts';
import de from '../src/i18n/de/audit.ts';

const PREFIX = 'audit.action.';
const actions = Object.keys(AUDIT_ACTIONS).sort();

for (const [lang, words] of [
  ['en', en],
  ['de', de],
] as const) {
  test(`${lang}: every audit action has words, and every audit.action key names an action`, () => {
    const keyed = Object.keys(words)
      .filter((k) => k.startsWith(PREFIX))
      .map((k) => k.slice(PREFIX.length))
      .sort();
    assert.deepEqual(
      actions.filter((a) => !keyed.includes(a)),
      [],
      'actions without words',
    );
    assert.deepEqual(
      keyed.filter((a) => !actions.includes(a)),
      [],
      'words for no action',
    );
  });
}
