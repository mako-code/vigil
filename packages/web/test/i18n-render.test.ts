// What German needs from a sentence built from parts (scripts/i18n/render-check.mjs, run by scripts/i18n-check.mjs):
// each check fails on a planted bad message and lets the right one through (docs/i18n/GLOSSARY.de.md › Sätze mit
// Platzhaltern, Never).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typeSelect } from '@vigil/shared/i18n/nouns';
import {
  selectProblems,
  otherGuessProblems,
  opQuoteProblems,
  kindWordSites,
  catalogArticleProblems,
  bannedMatches,
  parseBaseline,
  compareBaseline,
} from '../../../scripts/i18n/render-check.mjs';

const EN = typeSelect('en', 'No {N}');
const DE = typeSelect('de', '{Kein} {N}');
const one = (en: string, de: string) => selectProblems({ en: { 'x.k': en }, de: { 'x.k': de } });

test('a whole type select in both languages passes', () => {
  assert.deepEqual(one(EN, DE), []);
});

test('a type that falls to other fails: „Kein App“ from a guessing other', () => {
  const de = '{type, select, Server {Kein Server} Workflow {Kein Workflow} Sandbox {Keine Sandbox} other {Kein {type}}}';
  const out = one(EN, de).join('\n');
  assert.match(out, /in de has no branch for Swarm, App, Build, Blueprint, NotificationChannel/);
  assert.match(out, /„Kein App“ \(App is die\)/);
  assert.match(out, /the code NotificationChannel is shown as a word/);
});

test('a branch in one language only fails (DE2-2: `sync` in German, `blueprint` in English)', () => {
  const en = '{from, select, app {, from its webhook} blueprint {; a push refreshes it} other {}}';
  const de = '{from, select, app {, über den Webhook} sync {; ein Push aktualisiert es} other {}}';
  const out = one(en, de).join('\n');
  assert.match(out, /branch blueprint in en and not in de/);
  assert.match(out, /branch sync in de and not in en/);
});

test('a brace left in the text fails', () => {
  assert.match(one(EN, DE.replace('{Keine App}', "{Keine '{'App}")).join('\n'), /a brace is left/);
});

test('a German article that does not fit its noun fails, in a select and anywhere in the catalog', () => {
  assert.match(one(EN, DE.replace('{Kein Blueprint}', '{Keinen Blueprint}')).join('\n'), /„Keinen Blueprint“ \(Blueprint is das\)/);
  const bad = {
    a: 'Der neue App',
    b: 'Ein Service-Log folgt einem Swarm-App',
    c: 'Ziel des Benachrichtigungskanäle testen',
    d: 'Füge sie in einen neuen Blueprint ein',
  };
  assert.equal(catalogArticleProblems(bad).length, 4, catalogArticleProblems(bad).join('\n'));
  const good = {
    a: 'Die neue App',
    b: 'Der eine Service dieser App',
    c: 'Einer deiner Builds',
    d: '# Secrets, die keine App nutzt',
    e: 'Geplanter Run des Swarms web',
    f: 'auf den Servern',
  };
  assert.deepEqual(catalogArticleProblems(good), []);
});

test('a level, a state or a swarm item is a domain too: each member has its branch', () => {
  const out = one(
    '{level, select, View {View} Operate {Operate} other {{level}}}',
    '{level, select, View {Ansehen} Operate {Bedienen} other {{level}}}',
  ).join('\n');
  assert.match(out, /\(permission\) in de has no branch for Manage/);
  assert.match(
    one('{kind, select, config {New config} other {New secret}}', '{kind, select, config {Neue Config} other {Neues Secret}}').join('\n'),
    /no branch for secret/,
  );
});

test('an other that guesses a gender fails', () => {
  assert.equal(otherGuessProblems({ k: '{type, select, App {Die neue App} other {Der neue {word}}}' }).length, 1);
  assert.equal(otherGuessProblems({ k: '{type, select, App {Die neue App} other {{type}}}' }).length, 0);
});

test('an op name as a German sentence’s subject fails; quoted or a label passes', () => {
  assert.equal(opQuoteProblems({ k: '{opWords} fehlgeschlagen' }).length, 1);
  assert.equal(opQuoteProblems({ k: '{stage} fehlgeschlagen' }).length, 1);
  assert.equal(opQuoteProblems({ k: '„{opWords}“ fehlgeschlagen', l: '<nm>{name}</nm> · {opWords}', m: '{stage}: {stderr}' }).length, 0);
});

test('code that hands a type’s word into a message fails', () => {
  const sites = kindWordSites([
    {
      name: 'planted.tsx',
      code: "const a = t('app.noNounWithThatId', { type, word: kindWord(type) });\nconst b = t('app.noNounWithThatId', { type });\nconst c = kindName(type);",
    },
  ]);
  assert.equal(sites.length, 1);
  assert.match(sites[0], /planted\.tsx:1 app\.noNounWithThatId: hands kindWord\(\)/);
  // a second call on the line is read on its own (NotFound.tsx's shape)
  const two = kindWordSites([
    {
      name: 'p.tsx',
      code: "return { title: t('app.noNounWithThatId', { type }), back: t('app.backToTolowercase', { type, words: kindWords(type) }) };",
    },
  ]);
  assert.deepEqual(two, ['p.tsx:1 app.backToTolowercase: hands kindWords() into a message: pass the type and select on it']);
});

test('each pattern of the Never list matches its planted message, and not a plain one', () => {
  const de = {
    sie: 'Sie läuft nicht',
    ihr: 'Keine: Ihre Container laufen',
    nennt: 'Die Rolle nennt eine Gruppe',
    weg: 'Weg hinein',
    leer: 'Leer sendet an alle',
    gelesen: 'Runs werden gelesen…',
    ding: 'Diese Dinge kamen herüber',
    count: '{n} laufen nicht',
    verb: 'nutzen',
    loest: 'Ein Alert, der sich auflöst',
    fine: 'Die App läuft nicht. {n, plural, one {# läuft} other {# laufen}}, # von {t} laufen, „Ihr Server“ heißt es nie',
  };
  const en = {
    made: 'The change is made',
    here: 'Written here',
    away: '1 away',
    takes: 'The field takes a URL',
    every: 'Every server',
    fine: 'It takes 5 minutes. Every backup is encrypted with its key.',
  };
  const m = bannedMatches({ en, de });
  const got = (k: string) => (m.get(k) ?? []).join(' ');
  assert.match(got('sie'), /de:sie-start/);
  assert.match(got('ihr'), /de:sie-start/);
  assert.match(got('nennt'), /de:nennt/);
  assert.match(got('weg'), /de:weg-hinein/);
  assert.match(got('leer'), /de:leer-verb/);
  assert.match(got('gelesen'), /de:gelesen/);
  assert.match(got('ding'), /de:ding/);
  assert.match(got('count'), /de:count-verb/);
  assert.match(got('verb'), /de:verb-key/);
  assert.match(got('loest'), /de:loest-sich/);
  assert.match(got('made'), /en:made/);
  assert.match(got('here'), /en:written-here/);
  assert.match(got('away'), /en:away/);
  assert.match(got('takes'), /en:takes-holds/);
  assert.match(got('every'), /en:every/);
  assert.equal(got('fine'), '', 'plain German and English pass');
});

test('the baseline: a new match fails, a fixed one must leave, and it never grows past its cap', () => {
  const base = parseBaseline('# cap 2\na.one\tde:nennt\na.two\tde:gelesen en:made\na.three\tde:count-verb # a name, not a count\n');
  const now = new Map([
    ['a.one', ['de:nennt']],
    ['a.two', ['de:gelesen']],
    ['a.three', ['de:count-verb']],
    ['a.four', ['de:sie-start']],
  ]);
  const r = compareBaseline(now, base);
  assert.deepEqual(r.fresh, ['a.four: de:sie-start'], 'a key the baseline does not have');
  assert.deepEqual(r.stale, ['a.two: en:made'], 'a match that is fixed');
  assert.equal(r.over, 0);
  assert.match(r.text, /^# cap 2\na\.one\tde:nennt\na\.three\tde:count-verb # a name, not a count\na\.two\tde:gelesen\n$/);
  // a line added by hand without a reason goes over the cap
  const grown = parseBaseline('# cap 1\na.one\tde:nennt\na.two\tde:gelesen\n');
  assert.equal(
    compareBaseline(
      new Map([
        ['a.one', ['de:nennt']],
        ['a.two', ['de:gelesen']],
      ]),
      grown,
    ).over,
    1,
  );
  // shrinking lowers the cap
  assert.match(compareBaseline(new Map([['a.one', ['de:nennt']]]), grown).text, /^# cap 1\n/);
  assert.match(compareBaseline(new Map(), grown).text, /^# cap 0\n$/);
});
