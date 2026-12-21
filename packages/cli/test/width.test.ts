/**
 * The CLI's tables pad by the columns a cell takes on screen.
 *
 *   node --test packages/cli/test/*.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayWidth } from '../src/width.ts';

test('wide characters take two columns, combining marks none, colour codes none', () => {
  assert.equal(displayWidth('rvx-web'), 7);
  assert.equal(displayWidth('名前'), 4);
  assert.equal(displayWidth('rvx-ünïcode-名前'), 16);
  assert.equal(displayWidth('ü'), 1);
  assert.equal(displayWidth('ü'), 1);
  assert.equal(displayWidth('\x1b[31mFailed\x1b[0m'), 6);
  assert.equal(displayWidth('ｗｉｄｅ'), 8);
  assert.equal(displayWidth('🚀'), 2);
});
