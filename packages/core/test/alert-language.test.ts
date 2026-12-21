/**
 * An alert in its reader's language: Core keeps an alert as its type and data and words it on every read, in every
 * language Vigil speaks (`words`), whatever Core's default language is when it is raised. Vigil's own English kept in
 * an alert's data (a probe's error, a workflow's failure) is said by its code; what was written before codes were
 * kept, and what a person wrote, shows as it was written. A run's failed step keeps the code of Core's own refusal.
 *   node --test packages/core/test/alert-language.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { coreText } from '@vigil/shared/i18n/core';
import { probeSaid } from '@vigil/shared/i18n/said';
import { RUN, startCore } from './helpers.ts';

// Core's default language is German: the alerts are "raised in German", and read in English and German
const v = await startCore({ env: { VIGIL_DEFAULT_LANGUAGE: 'de' } });
after(() => v.stop());

const now = Date.now();
const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
db.exec('PRAGMA busy_timeout = 5000');
const ins = db.prepare(
  'INSERT INTO alerts (id, ts, resolved, resolved_ts, level, target_type, target_id, type, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
);
const id = (s: string) => `al-${RUN}-${s}`;
ins.run(
  id('check'),
  now,
  0,
  null,
  'Critical',
  'App',
  'al-none',
  'CheckFailing',
  JSON.stringify({ name: 'shop', check: 'web', error: 'Connection refused', fails: 3, server_name: 'local' }),
);
ins.run(
  id('state'),
  now - 1,
  1,
  now - 1,
  'Warning',
  'App',
  'al-none',
  'AppStateChange',
  JSON.stringify({ name: 'shop', from: 'Running', to: 'Stopped' }),
);
ins.run(
  id('coded'),
  now - 2,
  1,
  now - 2,
  'Warning',
  'Workflow',
  'al-none',
  'WorkflowFailed',
  JSON.stringify({
    name: 'nightly',
    error: 'Step 2 (Deploy) failed: No app named shop. The steps after it did not run.',
    error_said: { code: 'err.workflow.stepFailed', params: { n: 2, step: 'Deploy', error: 'No app named shop' } },
  }),
);
// an alert from before its words had codes: the English it kept, in every language
ins.run(
  id('old'),
  now - 3,
  1,
  now - 3,
  'Warning',
  'Workflow',
  'al-none',
  'WorkflowFailed',
  JSON.stringify({ name: 'nightly', error: 'Deploy failed after 3 ms; nothing after it ran.' }),
);
// a person's words stay theirs
ins.run(
  id('custom'),
  now - 4,
  1,
  now - 4,
  'Warning',
  'System',
  '',
  'Custom',
  JSON.stringify({ message: 'Wartung um 22 Uhr', details: 'Please hold deploys.' }),
);
// a scheduled run's type in the reader's words, with its German article
ins.run(
  id('sched'),
  now - 5,
  1,
  now - 5,
  'Ok',
  'Workflow',
  'al-none',
  'ScheduleRun',
  JSON.stringify({ name: 'Rotate server keys', resource_type: 'Workflow' }),
);
db.close();

const alerts = await v.read<any[]>('ListAlerts', { limit: 50 });
const get = (k: string) => alerts.find((a) => a.id === id(k));

test('one alert, raised while Core speaks German, reads in English and in German', () => {
  const a = get('check');
  assert.ok(a, 'the alert is listed');
  // the API's own words stay English (the CLI, MCP, API clients)
  assert.equal(a.title, 'web on shop is failing');
  assert.deepEqual(a.words.en, { title: 'web on shop is failing', body: 'Connection refused. 3 failed probes in a row. On local.' });
  assert.equal(a.words.de.title, 'web auf shop schlägt fehl');
  assert.equal(a.words.de.body, 'Verbindung abgelehnt. 3 fehlgeschlagene Prüfungen in Folge. Auf local.');
  // a state in each language's words
  assert.equal(get('state').words.en.title, 'App shop is stopped (was running)');
  assert.equal(get('state').words.de.title, 'App shop ist gestoppt (war in Betrieb)');
});

test('GetAlert gives the words in every language too', async () => {
  const a = await v.read<any>('GetAlert', { id: id('check') });
  assert.equal(a.words.de.title, 'web auf shop schlägt fehl');
});

test("Vigil's own English in an alert's data is said by the code kept beside it", () => {
  const a = get('coded');
  assert.equal(a.words.en.body, 'Step 2 (Deploy) failed: No app named shop. The steps after it did not run.');
  assert.equal(a.words.de.body, coreText('err.workflow.stepFailed', { n: 2, step: 'Deploy', error: 'No app named shop' }, 'de'));
  assert.match(a.words.de.body, /^Schritt 2 \(Deploy\) ist fehlgeschlagen/);
});

test('an old alert without a code keeps its stored text; a person keeps their words', () => {
  const old = get('old');
  assert.equal(old.words.en.body, 'Deploy failed after 3 ms; nothing after it ran.');
  assert.equal(old.words.de.body, old.words.en.body);
  assert.equal(old.words.de.title, 'Workflow nightly fehlgeschlagen');
  const c = get('custom');
  assert.equal(c.words.en.title, 'Wartung um 22 Uhr');
  assert.equal(c.words.de.title, 'Wartung um 22 Uhr');
  assert.equal(c.words.de.body, 'Please hold deploys.');
});

test('a probe’s words are known by their code; anything else is not', () => {
  assert.deepEqual(probeSaid('No answer in 10 s'), { code: 'alert.probe.noAnswerIn', params: { s: 10 } });
  assert.equal(coreText('alert.probe.noAnswerIn', { s: 10 }, 'de'), 'Keine Antwort in 10 s');
  assert.deepEqual(probeSaid('Answered 503, expected 200-399'), {
    code: 'alert.probe.answered',
    params: { code: '503', expect: '200-399' },
  });
  assert.equal(probeSaid('ECONNRESET from upstream'), undefined);
});

test("a run's failed step keeps the code of Core's own words, and a workflow's step says it", async () => {
  const p = await v.write<any>('CreateWorkflow', {
    name: `al-${RUN}-wf`,
    config: { steps: [{ kind: 'call', name: 'Deploy', call: 'DeployApp', params: { app: `al-${RUN}-missing` } }] },
  });
  const u = await v.waitUpdate((await v.execute('RunWorkflow', { workflow: p.id })).id);
  assert.equal(u.success, false);
  const err = u.logs.find((l: any) => l.stage === 'Error');
  assert.equal(err.code, 'err.workflow.stepFailed');
  assert.equal(err.params.n, 1);
  assert.equal(err.params.step, 'Deploy');
  assert.match(err.params.error, /missing/);
  const x = JSON.parse(u.other_data).workflow.steps[0];
  assert.ok(x.error_said?.code?.startsWith('err.'), JSON.stringify(x));
  assert.notEqual(coreText(x.error_said.code, x.error_said.params, 'de'), x.error);
  // the failure alert carries the same code
  const al = (await v.read<any[]>('ListAlerts', { limit: 50 })).find((a) => a.type === 'WorkflowFailed' && a.target.id === p.id);
  assert.ok(al, 'the workflow raised its alert');
  assert.match(al.words.de.body, /^Schritt 1 \(Deploy\) ist fehlgeschlagen/);
  await v.write('DeleteWorkflow', { workflow: p.id });
});

test("a scheduled run's alert says the type in the reader's words", () => {
  const a = get('sched');
  assert.ok(a, 'the alert is listed');
  assert.equal(a.words.en.title, 'Scheduled run of workflow Rotate server keys started');
  assert.equal(a.words.de.title, 'Geplanter Run des Workflows Rotate server keys gestartet');
});
