import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMessage, formatParts, placeholders, MessageSyntaxError } from '../src/i18n/message.ts';
import { formatters, NBSP } from '../src/i18n/format.ts';
import { pickLocale } from '../src/i18n/locales.ts';

const sp = (s: string) => s.replace(/[  ]/g, ' ');

test('messages: values, numbers, quotes', () => {
  assert.equal(formatMessage('Hello {name}', { name: 'Ada' }), 'Hello Ada');
  assert.equal(formatMessage('{n} bytes', { n: 1234.5 }, 'en'), '1,234.5 bytes');
  assert.equal(formatMessage('{n} Byte', { n: 1234.5 }, 'de'), '1.234,5 Byte');
  assert.equal(formatMessage("Use '{name}' here, it''s fine"), "Use {name} here, it's fine");
  assert.equal(formatMessage('{missing}!'), '!');
});

test('messages: plurals for 0, 1, 2 and many in both locales', () => {
  const en = '{n, plural, =0 {no containers} one {# container} other {# containers}}';
  const de = '{n, plural, =0 {keine Container} one {# Container} other {# Container}}';
  assert.deepEqual(
    [0, 1, 2, 1500].map((n) => formatMessage(en, { n }, 'en')),
    ['no containers', '1 container', '2 containers', '1,500 containers'],
  );
  assert.deepEqual(
    [0, 1, 2, 1500].map((n) => formatMessage(de, { n }, 'de')),
    ['keine Container', '1 Container', '2 Container', '1.500 Container'],
  );
  const de2 = '{n, plural, one {# App läuft} other {# Apps laufen}}';
  assert.equal(formatMessage(de2, { n: 1 }, 'de'), '1 App läuft');
  assert.equal(formatMessage(de2, { n: 3 }, 'de'), '3 Apps laufen');
});

test('messages: select (states and kinds), nested in a plural', () => {
  const m = '{state, select, running {Läuft} stopped {Gestoppt} other {Unbekannt}}';
  assert.equal(formatMessage(m, { state: 'running' }, 'de'), 'Läuft');
  assert.equal(formatMessage(m, { state: 'weird' }, 'de'), 'Unbekannt');
  const n = '{kind, select, app {{n, plural, one {# App} other {# Apps}}} other {{n, plural, one {# Ding} other {# Dinge}}}}';
  assert.equal(formatMessage(n, { kind: 'app', n: 2 }, 'de'), '2 Apps');
  assert.equal(formatMessage(n, { kind: 'x', n: 1 }, 'de'), '1 Ding');
});

test('messages: rich parts are given to functions, not glued', () => {
  const parts = formatParts('Read <link>the guide</link> and <b>{name}</b>.', {
    name: 'Ada',
    link: (inner: unknown) => ({ a: inner }),
    b: (inner: unknown) => ({ b: inner }),
  });
  assert.deepEqual(parts, ['Read ', { a: 'the guide' }, ' and ', { b: 'Ada' }, '.']);
  assert.equal(formatMessage('Read <link>the guide</link>.'), 'Read the guide.');
  assert.equal(formatParts('plain {x}', { x: 1 }), 'plain 1');
});

test('messages: placeholders, and what is refused', () => {
  assert.deepEqual(placeholders('<b>{a}</b> {n, plural, one {# {b}} other {#}} {c, select, x {} other {{d}}}'), [
    '<b>',
    'a',
    'b',
    'c',
    'd',
    'n',
  ]);
  assert.throws(() => formatMessage('{n, plural, one {x}}'), MessageSyntaxError);
  assert.throws(() => formatMessage('<b>open'), MessageSyntaxError);
  assert.throws(() => formatMessage('a } b'), MessageSyntaxError);
  assert.throws(() => formatMessage('{n, date}'), MessageSyntaxError);
});

test('formatters: numbers, percents, bytes', () => {
  const en = formatters('en');
  const de = formatters('de');
  assert.equal(en.number(1234.5), '1,234.5');
  assert.equal(de.number(1234.5), '1.234,5');
  assert.equal(en.pct(12), '12%');
  assert.equal(sp(de.pct(0.4, 1)), '0,4 %');
  assert.equal(en.pct(undefined), '—');
  assert.equal(en.bytes(2.4 * 1024 * 1024), `2.4${NBSP}MB`);
  assert.equal(de.bytes(2.4 * 1024 * 1024), `2,4${NBSP}MB`);
  assert.equal(sp(de.bytes(0)), '0 B');
  assert.equal(sp(de.bytes(150 * 1024 ** 3)), '150 GB');
  assert.equal(sp(de.rate(1536)), '1,5 KB/s');
  assert.equal(sp(de.gb(12.25)), '12,3 GB');
});

test('formatters: durations and uptime', () => {
  const en = formatters('en');
  const de = formatters('de');
  assert.equal(sp(en.duration(340)), '340 ms');
  assert.equal(sp(en.duration(4000)), '4.0 s');
  assert.equal(sp(de.duration(4000)), '4,0 s');
  assert.equal(sp(en.duration(65_000)), '1 min 5 s');
  assert.equal(sp(de.duration(72 * 60_000)), '1 Std. 12 Min.');
  assert.equal(sp(en.duration(72 * 60_000)), '1 h 12 min');
  assert.equal(de.duration(-1), '—');
  assert.equal(sp(de.uptime(2 * 86400 + 3 * 3600)), '2 Tg. 3 Std.');
  assert.equal(sp(en.uptime(3 * 3600 + 120)), '3 h 2 min');
});

test('formatters: relative times', () => {
  const en = formatters('en');
  const de = formatters('de');
  const now = Date.UTC(2026, 10, 23, 17, 40);
  assert.equal(en.ago(now - 3000, now), 'just now');
  assert.equal(de.ago(now - 3000, now), 'gerade eben');
  assert.equal(en.ago(now - 5 * 60_000, now), '5 minutes ago');
  assert.equal(de.ago(now - 5 * 60_000, now), 'vor 5 Minuten');
  assert.equal(de.ago(now + 2 * 3600_000, now), 'in 2 Stunden');
  assert.equal(de.ago(now - 86400_000, now), 'gestern');
  assert.equal(de.ago(undefined, now), 'nie');
  assert.match(de.ago(now - 30 * 86400_000, now), /^24\. Okt\.?$/);
});

test('formatters: dates (24 h in every language), lists, plural categories', () => {
  const en = formatters('en');
  const de = formatters('de');
  const t = new Date(2026, 10, 23, 18, 40).getTime();
  assert.equal(de.dateTimeFull(t), '23.11.2026, 18:40');
  assert.equal(en.dateTimeFull(t), '11/23/2026, 18:40');
  assert.equal(de.dateTime(t), '23. Nov., 18:40');
  assert.equal(en.dateTime(t), 'Nov 23, 18:40');
  // a time in a zone, 24 h; a zone the browser does not know falls back to its own
  const u = Date.UTC(2026, 10, 23, 18, 40);
  assert.equal(en.zoned(u, { zone: 'UTC' }), '18:40');
  assert.equal(en.zoned(u, { zone: 'Europe/Berlin' }), '19:40');
  assert.equal(en.zoned(u, { zone: 'UTC', weekday: true }), 'Mon 18:40');
  assert.equal(de.zoned(u, { zone: 'UTC', day: true }), 'Mo., 23. Nov., 18:40');
  assert.equal(en.zoned(t, { zone: 'Nowhere/Never' }), '18:40');
  assert.equal(de.clock(t), '18:40:00');
  assert.equal(en.clock(t), '18:40:00');
  assert.equal(de.list(['A', 'B', 'C']), 'A, B und C');
  assert.equal(en.list(['A', 'B', 'C']), 'A, B, and C');
  assert.equal(de.list(['A', 'B'], 'or'), 'A oder B');
  assert.deepEqual(
    [0, 1, 2, 5].map((n) => de.plural(n)),
    ['other', 'one', 'other', 'other'],
  );
});

test("the person's language from the browser or a header", () => {
  assert.equal(pickLocale(['de-AT', 'en']), 'de');
  assert.equal(pickLocale(['fr-FR', 'en-GB']), 'en');
  assert.equal(pickLocale(['fr']), 'en');
  assert.equal(pickLocale('fr-CH, de;q=0.8, en;q=0.5'), 'de');
  assert.equal(pickLocale(undefined, 'de'), 'de');
});

test('network errors in plain words, in both languages', async () => {
  const { reachWords, plainErrorsIn } = await import('../src/text.ts');
  assert.equal(reachWords('connect ECONNREFUSED 10.0.0.5:8461'), 'Nothing answers at 10.0.0.5:8461');
  assert.equal(reachWords('connect ECONNREFUSED 10.0.0.5:8461', 'de'), 'Unter 10.0.0.5:8461 antwortet nichts');
  assert.equal(reachWords('getaddrinfo ENOTFOUND db.internal', 'de'), 'Für db.internal ist keine Adresse bekannt');
  assert.equal(
    plainErrorsIn('edge is not connected: connect ECONNREFUSED 10.0.0.5:8461', 'de'),
    'edge is not connected: Unter 10.0.0.5:8461 antwortet nichts',
  );
});
