/**
 * Where the scalars of a YAML text stand (yaml-scalars.ts), beside what a YAML parser says of the same text.
 *
 *   node --test packages/shared/test/yaml-scalars.test.ts [file.yaml …]
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isScalar, parseAllDocuments, visit } from 'yaml';
import { yamlScalars } from '../src/yaml-scalars.ts';

const STYLE: Record<string, string> = {
  PLAIN: 'plain',
  QUOTE_SINGLE: 'single',
  QUOTE_DOUBLE: 'double',
  BLOCK_LITERAL: 'block',
  BLOCK_FOLDED: 'block',
};
function byParser(t: string): string[] | undefined {
  const out: [number, string][] = [];
  for (const doc of parseAllDocuments(t, { keepSourceTokens: true, uniqueKeys: false, logLevel: 'silent' }) as any[]) {
    if (doc.errors.length) return undefined;
    visit(doc, {
      Scalar(key, node) {
        if (!isScalar(node) || !node.range || node.range[0] === node.range[1]) return;
        const style = STYLE[node.type!]!;
        // a block's own lines, not its header; nothing under the header is no scalar here
        const start = style === 'block' ? t.indexOf('\n', node.range[0]) + 1 : node.range[0];
        if (style === 'block' && (!start || !String(node.value).trim())) return;
        out.push([start, `${start} ${style}${key === 'key' ? ' key' : key === 'value' ? ' value' : ''}`]);
      },
    });
  }
  return out.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
}
const mine = (t: string) =>
  yamlScalars(t)
    .filter((x) => x.style !== 'comment' && x.style !== 'other' && !(x.style === 'block' && !t.slice(x.start, x.end).trim()))
    .map((x) => `${x.start} ${x.style}${x.key ? ' key' : x.value ? ' value' : ''}`);

const DOCS = [
  `# top\nservices:\n  web:   # note\n    image: "nginx:1"\n    command: ["sh", '-c', echo a:b, {k: v, "j":w}]\n    ports:\n    - 80:80\n    - "81:81"   # x\n    environment:\n      A: one\n        two: three`.replace(
    ': three',
    ' three',
  ) + '\n      B: x\n',
  'a: |\n  text: here\n   # not a comment\n\n  more\nb: >-\n\n  folded\n  text\nc: |2\n    two\nd: |\ne: |  # why\n  x\n- z',
  'list:\n- |\n  one\n- - nested\n  - b: |-\n      deep\n    c: d\n-   k: v\n    l:\n      m\nlast: end',
  "a: 'it''s\n  long'\nb: \"x \\\" y\n\n  z\"\n'q k': v\n\"d\": e\n",
  'x-a: &a\n  k: v\nb:\n  <<: *a\n  t: !!str 12\n  r: !reset null\n  &k key: &v val\n',
  '%YAML 1.2\n---\na: b\n---\nc: d#e # f\n...\n',
  'flow: {a: [1, 2,\n  3], b: "x",\n  c: d e\n   f}\nafter: [ ]\nurl: http://x/#y\ntime: 1:2\nempty:\nnext: -1\n',
  'a:\r\n  b: c\r\n  d: |\r\n    e\r\nf: g\r\n',
];

test('the scalars of a YAML text are where a parser finds them', () => {
  for (const t of [...DOCS, ...process.argv.slice(2).map((f) => readFileSync(f, 'utf8'))]) {
    const want = byParser(t);
    if (want) assert.deepEqual(mine(t), want, t.slice(0, 2_000));
  }
  assert.ok(DOCS.filter((t) => byParser(t)).length >= 7, 'the texts here are valid ones');
});
