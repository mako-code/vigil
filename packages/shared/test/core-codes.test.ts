/**
 * Core passes a code where a message needs a word (a busy state, a command, how a run started, a type), never the
 * English word itself; both languages say each code in their own words (DE3-2 of the pre-public audit: "App web ist
 * deploying", "Gestartet von api"). Each code Core passes has its own branch in English and German.
 *
 *   node --test packages/shared/test/core-codes.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreText } from '../src/i18n/core.ts';

const CODES: [string, string, string[], Record<string, unknown>][] = [
  [
    'err.api.typeNameIsConflict',
    'conflict',
    [
      'deploying',
      'pulling',
      'starting',
      'restarting',
      'stopping',
      'destroying',
      'building',
      'running',
      'applying',
      'committing',
      'testing',
      'scanning',
    ],
    { type: 'App', name: 'web' },
  ],
  ['err.api.alreadyConflict', 'conflict', ['deploying', 'pulling', 'building', 'running', 'applying', 'testing', 'scanning'], {}],
  ['err.apps.nameRunsOnASwarmWhere', 'done', ['start', 'stop', 'pause', 'unpause', 'pull'], { name: 'web' }],
  ['alert.startedByAV', 'via', ['webhook', 'schedule', 'auto-update'], {}],
  ['alert.whatNameSUpdateToImages', 'kind', ['deploy'], { what: 'App', name: 'web', images: 'nginx:1.27' }],
  ['err.secrets.youNeedLevel', 'level', ['View', 'Operate', 'Manage'], { key: 'DB_PASS', env: 'Production' }],
  ['err.secrets.changeIsNotWaiting', 'status', ['applied', 'rejected', 'withdrawn'], {}],
  ['err.sync.wrongType', 'expected', ['string', 'number', 'int', 'boolean', 'array', 'object'], { key: 'port', value: 'abc' }],
  ['err.api.paramType', 'expected', ['string', 'number', 'integer', 'boolean', 'array', 'object'], { field: 'limit' }],
];

test('every code Core passes into a message is said in its own words in English and German', () => {
  for (const [code, param, values, rest] of CODES) {
    for (const locale of ['en', 'de'] as const) {
      const other = coreText(code, { ...rest, [param]: '__none__' }, locale);
      for (const value of values) {
        const said = coreText(code, { ...rest, [param]: value }, locale);
        assert.notEqual(said, other, `${code} (${locale}) has no branch for ${param} ${value}`);
        assert.doesNotMatch(said, /[{}]|__none__/, `${code} (${locale}): ${said}`);
        if (locale === 'de') assert.ok(!said.split(/[\s:;.,]+/).includes(value), `${code}: the code ${value} is in the German: ${said}`);
      }
    }
  }
});

test('a notification channel is a Kanal in German sentences, never the API type name', () => {
  assert.equal(
    coreText('err.api.typeNameIsConflict', { type: 'NotificationChannel', name: 'ops', conflict: 'testing' }, 'de'),
    'Kanal ops wird getestet',
  );
  assert.doesNotMatch(coreText('alert.ifYouCanReadThisThe', { name: 'ops' }, 'de'), /NotificationChannel/);
  assert.equal(coreText('err.api.typeNameIsConflict', { type: 'App', name: 'web', conflict: 'deploying' }, 'de'), 'App web wird deployt');
  assert.equal(coreText('err.api.typeNameIsConflict', { type: 'App', name: 'web', conflict: 'deploying' }, 'en'), 'App web is deploying');
});
