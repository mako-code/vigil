// A type's words in the kind.* messages are the nouns of @vigil/shared/i18n/nouns (the table the select generator and
// the i18n check read), so a select written from that table and a word said by lib/kinds never disagree: „Kanal“ in a
// sentence, „Benachrichtigungskanal“ standing alone, the German plural in a count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMessage } from '@vigil/shared/i18n/message';
import { RESOURCE_TYPES } from '@vigil/shared';
import { TYPE_NOUNS_DE, TYPE_NOUNS_EN, phraseDe, typeSelect } from '@vigil/shared/i18n/nouns';
import en from '../src/i18n/en/kind.ts';
import de from '../src/i18n/de/kind.ts';

test('kind.word, kind.words and kind.count say the noun table’s forms, in both languages', () => {
  for (const type of RESOURCE_TYPES) {
    const d = TYPE_NOUNS_DE[type];
    const e = TYPE_NOUNS_EN[type];
    assert.equal(formatMessage(de['kind.word'], { type }, 'de'), d.sg, type);
    assert.equal(formatMessage(de['kind.words'], { type }, 'de'), d.pl, type);
    assert.equal(formatMessage(de['kind.count'], { type, n: 3 }, 'de'), `3 ${d.pl}`, type);
    assert.equal(formatMessage(de['kind.name'], { type }, 'de'), d.name, type);
    assert.equal(formatMessage(en['kind.word'], { type }, 'en'), e.sg, type);
    assert.equal(formatMessage(en['kind.words'], { type }, 'en'), e.pl, type);
  }
});

test('a select from the table puts each type under its own article and case', () => {
  const said = (tpl: string, type: string) => formatMessage(typeSelect('de', tpl), { type }, 'de');
  assert.equal(said('{Der} {adj:neu} {N:name}', 'App'), 'Die neue App');
  assert.equal(said('{Der} {adj:neu} {N:name}', 'Blueprint'), 'Das neue Blueprint');
  assert.equal(said('{Kein} {N} mit dieser ID', 'Sandbox'), 'Keine Sandbox mit dieser ID');
  assert.equal(said('auf {einen} {adj:ander} {N}', 'NotificationChannel'), 'auf einen anderen Kanal');
  assert.equal(said('{des} {N:gen}', 'Server'), 'des Servers');
  assert.equal(said('zu den {N:pl:dat}', 'Server'), 'zu den Servern');
  assert.equal(said('{adj:Neu} {N:name}', 'Workflow'), 'Neuer Workflow');
  assert.equal(phraseDe('{dieses:gen} {N:gen}', TYPE_NOUNS_DE.App), 'dieser App');
  assert.equal(formatMessage(typeSelect('en', '{A} {N} named {name}'), { type: 'App', name: 'web' }, 'en'), 'An app named web');
  // a code Vigil does not know yet has no article to guess
  assert.equal(said('{Kein} {N}', 'Gadget'), 'Gadget');
});

test('the glossary’s Nomen table and the nouns the check reads agree on gender and plural', async () => {
  const { readFileSync } = await import('node:fs');
  const { NOUNS_DE } = await import('@vigil/shared/i18n/nouns');
  const md = readFileSync(new URL('../../../docs/i18n/GLOSSARY.de.md', import.meta.url), 'utf8');
  const table = md.slice(md.indexOf('## Nomen'), md.indexOf('\n## ', md.indexOf('## Nomen') + 3));
  const rows = new Map<string, { g: string; pl: string }>();
  for (const line of table.split('\n')) {
    const c = line.split('|').map((x) => x.trim());
    if (c.length < 6 || c[3] === 'Genus' || c[3]?.startsWith('-')) continue;
    rows.set(c[2]!, { g: { der: 'm', die: 'f', das: 'n' }[c[3]!]!, pl: c[4]! });
  }
  for (const n of Object.values(NOUNS_DE)) {
    const r = rows.get(n.sg);
    assert.ok(r, `${n.sg} has a row in the glossary's Nomen table`);
    assert.equal(r.g, n.g, `${n.sg}: gender`);
    assert.equal(r.pl, n.pl, `${n.sg}: plural`);
  }
});
