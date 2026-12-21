/**
 * Compose's dollar escapes: `$$NAME` is a dollar written out, not a variable a compose file needs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCompose } from '../src/index.ts';

test('$$NAME is compose escaping a dollar, not a variable', () => {
  const s = readCompose(
    [
      'services:',
      '  app:',
      '    image: busybox:1.36',
      '    command: ["sh", "-c", "echo pw=$$DB_PASSWORD greet=$${GREETING} cost=$$5"]',
      '    environment:',
      '      REAL: ${REAL_ONE}',
      '      PLAIN: $PLAIN_ONE',
      '      AFTER_ESCAPE: $$$AFTER',
      '',
    ].join('\n'),
  );
  assert.equal(s.error, undefined);
  const names = s.variables.map((v) => v.name).sort();
  // $$$AFTER is an escaped dollar followed by the variable AFTER (compose reads it so)
  assert.deepEqual(names, ['AFTER', 'PLAIN_ONE', 'REAL_ONE']);
  assert.ok(!names.includes('DB_PASSWORD'));
  assert.ok(!names.includes('GREETING'));
});

test('a compose file with only escaped dollars requires nothing', () => {
  const s = readCompose('services:\n  a:\n    image: busybox\n    command: ["sh","-c","echo $$HOME $${USER}"]\n');
  assert.deepEqual(s.variables, []);
});
