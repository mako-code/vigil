/**
 * Env files read by compose's own rules (compose-env.ts): what each case says here was asked of `docker compose config`.
 *
 *   node --test packages/shared/test/compose-env.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeEnvLine, readComposeEnv, readComposeEnvLine, secretEnvLine } from '../src/compose-env.ts';

const read = (...texts: string[]) => {
  const r = readComposeEnv(texts);
  return { ...Object.fromEntries(r.values), ...(r.unread.length ? { UNREAD: r.unread } : {}) };
};

test('an env file gives what compose gives: quotes, comments, several lines, variables from the lines above', () => {
  assert.deepEqual(read('U=shop\nP="s3cret" # the db\nURL=postgres://${U}:${P}@db/$U\n'), {
    U: 'shop',
    P: 's3cret',
    URL: 'postgres://shop:s3cret@db/shop',
  });
  assert.deepEqual(read('PEM="-----BEGIN-----\nMIIabc=\n-----END-----"\nLAST=ok\n'), {
    PEM: '-----BEGIN-----\nMIIabc=\n-----END-----',
    LAST: 'ok',
  });
  assert.deepEqual(read("\ufeffA=a #b\r\nB=a#b\r\nC= x \nD='$U #'\nE=\nexport F: 1\n"), {
    A: 'a',
    B: 'a#b',
    C: 'x',
    D: '$U #',
    E: '',
    F: '1',
  });
  assert.deepEqual(read('A="say \\"hi\\"\\n\\$x"\nB=pa$5$$w\nC=${N:-d ${B}}\nD=${A:+set}\n'), {
    A: 'say "hi"\n$x',
    B: 'pa$5$w',
    C: 'd pa$5$w',
    D: 'set',
  });
  // files one after another: a later one wins, and may name what an earlier one set
  assert.deepEqual(read('A=1\nB=1\n', 'A=${A}2\n'), { A: '12', B: '1' });
});

test('a value that cannot be told is named, never guessed', () => {
  assert.deepEqual(read('A=${NOBODY}\nB=ok\nnot a line=1\nC\nD="open\nE=1\n'), { B: 'ok', UNREAD: ['A', 'line 3', 'C', 'D'] });
  // one set again after it is known
  assert.deepEqual(read('A=$X\nA=2\n'), { A: '2' });
});

test('a value as a line, and back; as a secret in a line, or said to fit none', () => {
  for (const v of ['plain', 'a#b', '#a', 'a #b', ' lead', 'tail ', '"q"', "'q'", 'one\ntwo\n', 'a\\nb', '\\"', 'cr\r\n', ''])
    assert.deepEqual(read(`${composeEnvLine('A', v)}\nB=1\n`), { A: v, B: '1' }, JSON.stringify(v));
  assert.equal(composeEnvLine('A', 'pa$w a"b'), 'A=pa$w a"b', 'what a line says as it is stays as it is');
  assert.deepEqual(readComposeEnvLine('A="a #b"'), { key: 'A', value: 'a #b' });
  assert.equal(readComposeEnvLine("A='a'"), undefined, 'another way of writing it is not taken for this one');
  assert.equal(secretEnvLine('A', 'REF', 'x$y'), 'A=REF');
  assert.equal(secretEnvLine('A', 'REF', 'a "b" #c\\d'), "A='REF'");
  for (const v of ['a\nb', "it's", 'end #\\']) assert.equal(secretEnvLine('A', 'REF', v), undefined, v);
});
