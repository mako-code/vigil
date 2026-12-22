/** What a paste into a value's field comes to (lib/pasted). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { hiddenEdit, isPairs, pastedText, spliced } from '../src/lib/pasted.ts';

const PEM = '-----BEGIN KEY-----\r\nabc+/def==\r\n-----END KEY-----\r\n';

test('a text of several lines keeps them all; one line leaves its own end behind', () => {
  assert.equal(pastedText(PEM), '-----BEGIN KEY-----\nabc+/def==\n-----END KEY-----\n');
  assert.equal(pastedText('token\n'), 'token');
  assert.equal(pastedText('token\r\n'), 'token');
  assert.equal(pastedText('a\n\n'), 'a\n\n');
  assert.equal(spliced('ab', 1, 1, 'x\ny'), 'ax\nyb');
});

test('a list of variables is told from one value', () => {
  assert.ok(isPairs('# mine\nexport A=1\nB=2'));
  assert.ok(isPairs('REGION=eu\nno equals sign'));
  assert.ok(!isPairs(PEM));
  assert.ok(!isPairs('{\n  "a": "b=c"\n}'));
  assert.ok(!isPairs('MIIabc\nabc=='));
});

test('dots of several lines are edited as a whole', () => {
  assert.equal(hiddenEdit('a\nb', 'abx', 'insertText'), 'a\nb');
  assert.equal(hiddenEdit('a\nb', 'x', 'insertText'), 'x');
  assert.equal(hiddenEdit('a\nb', 'a', 'deleteContentBackward'), '');
});
