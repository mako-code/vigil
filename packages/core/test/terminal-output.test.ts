import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terminalOutput } from '../src/modules/terminal-output.ts';

function capture(...chunks: string[]) {
  const sink = terminalOutput(8);
  chunks.forEach(sink.append);
  return sink.result();
}

test('buffered replies flag omitted text even if only the final chunk crosses the limit', () => {
  assert.deepEqual(capture(), { output: '', truncated: false });
  assert.deepEqual(capture('1234', '5678', ''), { output: '12345678', truncated: false });
  const expected = { output: '12345678', truncated: true };
  for (const chunks of [['123456789'], ['123456', '789'], ['12345678', '9'], ['123456', '789', 'more']]) {
    assert.deepEqual(capture(...chunks), expected);
  }
});

test('the cutoff respects a Unicode character even when its halves arrive separately', () => {
  const symbol = '🌊';
  assert.deepEqual(capture('1234567', symbol), { output: '1234567', truncated: true });
  assert.deepEqual(capture('1234567' + symbol[0], symbol[1]!), { output: '1234567', truncated: true });
  assert.deepEqual(capture('123456' + symbol[0], symbol[1]!), { output: '123456' + symbol, truncated: false });
  assert.equal(capture('123456' + symbol, '9').output, '123456' + symbol);
});
