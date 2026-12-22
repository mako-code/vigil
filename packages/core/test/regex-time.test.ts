/**
 * No regular expression in Core or the shared code takes more than linear time in the text it reads: Core answers
 * everyone on one thread, so one long text would stop it for all. Every literal in the source, and every expression put
 * together as the modules load, is timed on the texts that make a backtracking one slow. A new one that fails here has
 * two parts that can match the same characters (`\s*-?\s*`), or a run it looks for from each of its own characters
 * (`\s+$`: write `(?<!\s)\s+$`).
 *
 *   node --test packages/core/test/regex-time.test.ts
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from '@typescript/typescript6';

const PACKAGES = join(import.meta.dirname, '../..');
/** reads Vigil's own source, never a text from outside; and what a generator wrote */
const LEFT_OUT = /core\/src\/openapi\.ts$|api-calls|api-inferred|openapi-results/;

const found = new Map<string, { re: RegExp; at: string[] }>();
function add(re: RegExp, at: string) {
  const same = found.get(String(re));
  if (same) same.at.push(at);
  else found.set(String(re), { re, at: [at] });
}

for (const dir of ['shared/src', 'core/src'])
  for (const name of readdirSync(join(PACKAGES, dir), { recursive: true, encoding: 'utf8' })) {
    const file = join(PACKAGES, dir, name);
    if (!file.endsWith('.ts') || LEFT_OUT.test(file)) continue;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    const visit = (n: ts.Node) => {
      if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
        const text = (n as ts.RegularExpressionLiteral).text;
        const end = text.lastIndexOf('/');
        const line = source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
        add(new RegExp(text.slice(1, end), text.slice(end + 1)), `${relative(PACKAGES, file)}:${line}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(source);
  }

// those put together from parts as the shared code loads
const Real = globalThis.RegExp;
globalThis.RegExp = new Proxy(Real, {
  construct(target, args: [string | RegExp, string?]) {
    const re = new target(...args);
    add(re, 'put together in shared/src');
    return re;
  },
});
await import('@vigil/shared');
globalThis.RegExp = Real;

const PUMPS = [
  ...' \t\n\u00a0aA0-/._"\'\\$={}:#,@<[(|*&%+;!?~`^',
  ...['${', '${{', '${{ ', ' \n', '\r\n', 'a ', 'a.', 'a-', 'a/', 'a:', 'a=', '0.', '- ', '<a', 'a,', '0:', ' a', '\n ', '\n#', ' #', '//'],
  ...['http://', '://', 'a@', '://a', 'secrets.', '-----BEGIN ', 'sha256:', '%a', '\\"', "a'", '{{', '[[', '": "', ' eq ', '""', '/apps/'],
];
const AROUND: [string, string][] = [
  ['', '\u0001'],
  ['', ''],
  ['a', '\u0001'],
  ['x: ', '\u0001'],
  ['"', '\u0001'],
  ['${{', '\u0001'],
  ['\n', '\n\u0001'],
  ['a', ' b c'],
];
/** how long an expression takes on each text, all ended after a few seconds (a match in a vm can be interrupted) */
const box = vm.createContext({ now: () => performance.now() });
const timed = new vm.Script(
  'texts.map((s) => { const t = now(); re.lastIndex = 0; re.global ? s.replace(re, "") : re.test(s); return now() - t; })',
);
function times(re: RegExp, texts: string[]): number[] {
  Object.assign(box, { re, texts });
  try {
    return timed.runInContext(box, { timeout: 3000 });
  } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
    return texts.length > 1 ? texts.flatMap((s) => times(re, [s])) : [Infinity];
  }
}
const textOf = ([before, end]: [string, string], pump: string, n: number) => before + pump.repeat(Math.ceil(n / pump.length)) + end;

test('every regular expression reads a long text in linear time', { timeout: 300_000 }, () => {
  assert.ok(found.size > 500, `${found.size} expressions were found`);
  const slow: string[] = [];
  const cases = PUMPS.flatMap((pump) => AROUND.map((around) => ({ pump, around })));
  const short = cases.map(({ pump, around }) => textOf(around, pump, 4000));
  for (const { re, at } of found.values()) {
    const first = times(re, short);
    const worst = cases.find(({ pump, around }, i) => {
      if (first[i]! < 2) return false;
      // slow once may be the machine: a text eight times as long takes a quadratic one sixty times as long, every time
      const best = (n: number) => Math.min(...[1, 2, 3].map(() => times(re, [textOf(around, pump, n)])[0]!));
      return best(32_000) > 60 && best(32_000) > 20 * best(4000);
    });
    if (worst)
      slow.push(`${at.join(', ')}  ${re}  on ${JSON.stringify(worst.around[0] + worst.pump)}… and ${JSON.stringify(worst.around[1])}`);
  }
  assert.deepEqual(slow, []);
});

test('a number written as text is read as before, and a long text is not one', async () => {
  const { paramsFault } = await import('../src/params.ts');
  const reads = (v: string) => paramsFault({ type: 'number' }, v) === undefined;
  for (const ok of ['1', ' 1 ', '-1', '1.', '1.5', '.5', '1e3', '1.5E-3', '0012']) assert.ok(reads(ok), ok);
  for (const bad of ['', ' ', '.', '-', '1.2.3', 'x', '1x', '1e', '0x10', '1'.repeat(80_000), `${'1'.repeat(80_000)}x`])
    assert.ok(!reads(bad), bad.slice(0, 10));
});
