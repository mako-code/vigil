/**
 * An environment's text edited as rows (lib/env-text): only the lines of the variables changed are written anew, and
 * what a deploy reads of the others (compose's own rules, `readComposeEnv`) stays the same.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readComposeEnv } from '@vigil/shared/compose-env';
import { keyValues } from '@vigil/shared';
import { readEnv, withRows, writeEnv, type EnvDoc, type EnvReader } from '../src/lib/env-text.ts';

let n = 0;
const open = (text: string, reader: EnvReader = 'compose') => readEnv(text, reader, () => `r${n++}`);
const edit = (doc: EnvDoc, key: string, value: string) =>
  writeEnv(
    withRows(
      doc,
      doc.rows.map((r) => (r.key === key ? { ...r, value } : r)),
    ),
  );
const reads = (text: string) => readComposeEnv([text]).values;

const KEY = '"-----BEGIN KEY-----\nabc+/def==\nghi\n-----END KEY-----"';
const TEXT = `# ask ops before changing\nDB_HOST=db.internal\n\nexport TOKEN='a # b'   # rotated in May\nKEY=${KEY}\nMODE=blue # or green\n`;

test('one variable changed: comments, blank lines, quotes and a value of several lines stay as written', () => {
  const doc = open(TEXT);
  assert.deepEqual(
    doc.rows.map((r) => [r.key, r.value]),
    [
      ['DB_HOST', 'db.internal'],
      ['TOKEN', "'a # b'"],
      ['KEY', KEY],
      ['MODE', 'blue'],
    ],
  );
  assert.equal(writeEnv(doc), TEXT);
  assert.equal(edit(doc, 'MODE', 'green'), TEXT.replace('MODE=blue', 'MODE=green'));
  assert.equal(reads(edit(doc, 'MODE', 'green')).get('KEY'), '-----BEGIN KEY-----\nabc+/def==\nghi\n-----END KEY-----');
});

test('what is typed is what a deploy reads, whatever is in it', () => {
  for (const value of [
    'a # b',
    ' padded ',
    'say "hi"',
    '"open',
    "it's",
    'two\nlines=1\n',
    '{\n  "k": "a\\nb"\n}',
    '',
    '#x',
    'C:\\dir\\',
    "'",
    'pa$word1',
    'a#b "c" $$x',
    "it's $x $$ y",
    'cost$',
    '$1 $ {',
    'open ${b',
    '${}',
    'dir\\$x\\',
  ])
    for (const text of ['A=1\nMODE=blue # why\nB=2', 'A=1\nMODE="blue"\nB=2']) {
      const got = reads(edit(open(text), 'MODE', value));
      assert.equal(got.get('MODE'), value, JSON.stringify([text, value]));
      assert.deepEqual([got.get('A'), got.get('B')], ['1', '2']);
    }
});

test('a $ is filled in only where it names something: a variable here, or ${NAME}', () => {
  const text = 'HOST=db\nURL=x';
  assert.equal(edit(open(text), 'URL', 'http://$HOST/a'), 'HOST=db\nURL=http://$HOST/a');
  assert.equal(edit(open(text), 'URL', '${PORT:-80}'), 'HOST=db\nURL=${PORT:-80}');
  assert.equal(edit(open(text), 'URL', '${OTHER}'), 'HOST=db\nURL=${OTHER}');
  assert.equal(edit(open(text), 'URL', 'pa$word1'), "HOST=db\nURL='pa$word1'");
  assert.equal(reads(edit(open(text), 'URL', '$HOST:pa$word1')).get('URL'), 'db:pa$word1');
  // quotes and references are the person's own, and so is a $$ that stood there before
  assert.equal(edit(open(text), 'URL', '"$HOST"'), 'HOST=db\nURL="$HOST"');
  assert.equal(edit(open(text), 'URL', '${{ secrets.A }}$x'), 'HOST=db\nURL=${{ secrets.A }}$x');
  assert.equal(edit(open('URL=pa$$word'), 'URL', 'pa$$word2'), 'URL=pa$$word2');
  assert.equal(writeEnv(open('URL=pa$word')), 'URL=pa$word');
  // a sandbox and a swarm fill nothing in
  assert.equal(edit(open(text, 'lines'), 'URL', 'pa$word1'), 'HOST=db\nURL=pa$word1');
});

test('a row added stands under the row above it, one removed takes its lines, moved rows leave the comments', () => {
  const doc = open('# one\nA=1\n# two\nB=2\n');
  const [a, b] = doc.rows as [(typeof doc.rows)[0], (typeof doc.rows)[0]];
  const c = { id: 'new', key: 'C', value: '3' };
  assert.equal(writeEnv(withRows(doc, [a, c, b])), '# one\nA=1\nC=3\n# two\nB=2\n');
  assert.equal(writeEnv(withRows(doc, [a, b, c])), '# one\nA=1\n# two\nB=2\nC=3\n');
  assert.equal(writeEnv(withRows(doc, [b])), '# one\n# two\nB=2\n');
  assert.equal(writeEnv(withRows(doc, [b, a])), '# one\nB=2\n# two\nA=1\n');
  assert.equal(writeEnv(withRows(withRows(doc, [a, c, b]), [a, b])), '# one\nA=1\n# two\nB=2\n');
  assert.equal(writeEnv(withRows(open(''), [c])), 'C=3');
  assert.equal(writeEnv(withRows(open('# note\n'), [c, { id: 'empty', key: '', value: '' }])), '# note\nC=3\n');
});

test('a line no reader takes is kept, and shown so it can be mended', () => {
  const text = 'A=1\n1 bad key=x\nB="never closed\nC=3';
  const doc = open(text);
  assert.equal(writeEnv(doc), text);
  assert.deepEqual(
    doc.rows.map((r) => r.key),
    ['A', '1 bad key', 'B', 'C'],
  );
  // two variables on one line are left alone
  const two = 'A="1" B=2\nC=3';
  assert.equal(edit(open(two), 'C', '4'), 'A="1" B=2\nC=4');
});

test('a sandbox takes one variable a line', () => {
  const text = "# box\nA='x y'\r\nURL=http://h/?a=b # c\nNAME: x\n";
  const doc = open(text, 'lines');
  assert.equal(writeEnv(doc), text);
  assert.deepEqual(keyValues(edit(doc, 'URL', 'v')), { A: 'x y', URL: 'v', 'NAME: x': '' });
});

/** a seeded generator, so a failure can be run again */
function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}
test('random texts: every other line is byte for byte the same, and the deploy reads the others the same', () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const r = random(seed);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    const word = () =>
      Array.from({ length: Math.floor(r() * 7) }, () => pick(['a', '=', ':', '#', ' ', '/', '\\', '9', 'ü', '+'])).join('');
    const values = [
      () => word().trim(),
      () => `"${word().replace(/\\/g, '\\\\')}"`,
      () => `'${word().replace(/\\/g, '')}'`,
      () => `"${word().replace(/\\/g, '')}\nX${word().replace(/\\/g, '')}=1\n# not a comment\n"`,
      () => `'\n${word().replace(/\\/g, '')}'`,
    ];
    const count = 1 + Math.floor(r() * 5);
    const at = Math.floor(r() * count);
    const pieces: string[] = [];
    let mine = -1;
    for (let i = 0; i < count; i++) {
      while (r() < 0.3) pieces.push(pick(['', '# a note', '   ', '#K0=old', '\t# x="']));
      if (i === at) mine = pieces.length;
      pieces.push(`${pick(['', 'export ', '  '])}K${i}${pick(['=', ' = ', ': '])}${pick(values)()}${pick(['', ' # why', '  ', '\r'])}`);
    }
    const text = pieces.join('\n') + pick(['', '\n', '\n\n']);
    const doc = open(text);
    assert.equal(writeEnv(doc), text, `seed ${seed}`);
    const value = pick([word(), `${word()}\n${word()}`, 'plain']);
    const row = doc.rows.find((x) => x.key === `K${at}`);
    assert.ok(row, `seed ${seed}: K${at} is a row of ${JSON.stringify(text)}`);
    if (row.value === value) continue;
    const next = edit(doc, `K${at}`, value);
    const others = (t: string) => new Map([...reads(t)].filter(([k]) => k !== `K${at}`));
    const say = `seed ${seed}\n${JSON.stringify(text)}\n${JSON.stringify(next)}`;
    const before = pieces.slice(0, mine).join('\n') + (mine ? '\n' : '');
    const after = text.slice(before.length + pieces[mine]!.length);
    assert.ok(next.startsWith(before) && next.endsWith(after), say);
    assert.deepEqual(others(next), others(text), say);
    assert.deepEqual(readComposeEnv([next]).unread, [], say);
  }
});
