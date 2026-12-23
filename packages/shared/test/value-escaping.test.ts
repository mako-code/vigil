/**
 * Values written into text: a value with a line break is never written into a compose file or an env file where a reference stands, and a value written into a script's source is text
 * in whatever it is written in (scriptEscape; the run itself is packages/core/test/script-and-checkout-injection.test.ts).
 *
 *   node --test packages/shared/test/value-escaping.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as shared from '../src/index.ts';

const { interpolateForCompose } = shared;

const vars = (o: Record<string, [string, boolean]>) =>
  new Map(Object.entries(o).map(([k, [value, is_secret]]) => [k, { value, is_secret }]));

test('a value with a line break is refused where a compose file or an env file names it: whoever may set a secret adds no line to what an app runs', () => {
  const compose = 'services:\n  web:\n    image: nginx\n    labels:\n      note: ${{ secrets.NOTE }}\n';
  for (const is_secret of [true, false]) {
    for (const value of ['x\n    privileged: true', 'x\r\n    volumes: ["/:/host"]', 'x\r    privileged: true']) {
      const v = vars({ NOTE: [value, is_secret] });
      assert.throws(
        () => interpolateForCompose(compose, v, 'compose'),
        /secrets\.NOTE.*line break/s,
        `a compose file took ${JSON.stringify(value)} (${is_secret ? 'a secret' : 'a plain value'})`,
      );
    }
  }
  // an env file: a plain value was written as it is, line break and all (a secret's was refused already)
  const env = 'TAG=${{ secrets.TAG }}\n';
  assert.throws(() => interpolateForCompose(env, vars({ TAG: ['1.0\nIMAGE=evil/image', false] }), 'env'), /secrets\.TAG.*line break/s);
  assert.throws(() => interpolateForCompose(env, vars({ TAG: ['1.0\nIMAGE=evil/image', true] }), 'env'), /line break/);
  // one line is taken as before, and a reference nobody filled is left as written
  assert.equal(
    interpolateForCompose(compose, vars({ NOTE: ['one line', true] }), 'compose').text,
    compose.replace('${{ secrets.NOTE }}', 'one line'),
  );
  assert.equal(interpolateForCompose(env, vars({ TAG: ['1.0', false] }), 'env').text, 'TAG=1.0\n');
  assert.equal(interpolateForCompose(compose, vars({ OTHER: ['a\nb', true] }), 'compose').text, compose);
});

test('a secret alone on its env line arrives whole, whatever compose reads in it; where it cannot, it is refused by name', () => {
  const fill = (text: string, value: string) => interpolateForCompose(text, vars({ S: [value, true] }), 'env').text;
  const whole = (text: string) => shared.parseEnv(text)[0]!.value;
  for (const value of ['pass #word', 'ends in a space ', ' starts with one', 'has "quotes"', 'back\\slash', '#first', 'a #b $c "d"'])
    assert.equal(whole(fill('S=${{ secrets.S }}', value)).replace(/^'(.*)'$/, '$1'), value, value);
  // nothing to protect: the line stays as it was written
  assert.equal(fill('S=${{ secrets.S }}', 'plain$1'), 'S=plain$$1');
  assert.equal(fill('S="${{ secrets.S }}"', 'pass #word'), 'S="pass #word"');
  // beside other text the line is not Vigil's to change
  assert.throws(() => fill('URL=postgres://u:${{ secrets.S }}@db', 'pass #word'), /secrets\.S.*# after a space/s);
  // single quotes hold no single quote: double ones, with what compose reads in them escaped
  assert.equal(fill('S=${{ secrets.S }}', `it's #1 "$x"`), 'S="it\'s #1 \\"$$x\\""');
  // (secrets-in-compose.test.ts reads every value back with compose itself)
  // a plain value is the text's own: it may carry a comment on purpose
  assert.equal(interpolateForCompose('S=${{ secrets.S }}', vars({ S: ['a # b', false] }), 'env').text, 'S=a # b');
});

test('a value written into a script is the same text in every string and template, and no JavaScript outside one', async () => {
  const scriptEscape = (shared as unknown as { scriptEscape: (v: string) => string }).scriptEscape;
  assert.equal(typeof scriptEscape, 'function', 'a value is written into a script as it is');
  const values = [
    "x'; boom(); '",
    'x"; boom(); "',
    'x`; boom(); `${1}',
    'a\\b\\',
    'line\nline\r\n\u2028\u2029end',
    '${process.exit(1)}',
    'tab\there\u0000nul',
    '*/ boom() /*',
    '</script>',
    'ünï-cødé 漢字 🙂',
    'plain_value.1',
  ];
  for (const value of values) {
    const e = scriptEscape(value);
    assert.ok(!/[\n\r\u2028\u2029]/.test(e), `${JSON.stringify(value)} adds a line`);
    for (const q of ["'", '"', '`']) {
      // a module of its own, as a script step is: the value arrives as it was set
      const src = `export default ${q}${e}${q};`;
      const got = (await import(`data:text/javascript,${encodeURIComponent(src)}`)).default;
      assert.equal(got, value, `in ${q}…${q}: ${src}`);
    }
    // in a comment it ends nothing, and the line after is the script's own
    const after = (await import(`data:text/javascript,${encodeURIComponent(`// ${e}\n/* ${e} */\nexport default 7;`)}`)).default;
    assert.equal(after, 7);
  }
  // outside a string, anything but a name or a number is no JavaScript at all
  for (const value of ['1; boom()', 'boom()', 'a,b', 'eval(String.fromCharCode(98))', 'x => x', '[1]', '{a:1}', 'a=1']) {
    await assert.rejects(
      import(`data:text/javascript,${encodeURIComponent(`const n = ${scriptEscape(value)};\nexport default n;`)}`),
      SyntaxError,
      `${value} read as code`,
    );
  }
});
