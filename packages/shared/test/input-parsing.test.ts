import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimTrailing } from '../src/trim.ts';
import { parseEnv, referencedVariables, slugify, reachWords } from '../src/text.ts';
import { hostPortVariables, type ComposeService } from '../src/compose.ts';
import { englishToCron } from '../src/schedule.ts';

test('normalization preserves internal separators and ignores long trailing runs', () => {
  const slash = '/'.repeat(100_000);
  assert.equal(trimTrailing('https://host/path' + slash, '/'), 'https://host/path');
  assert.equal(trimTrailing(slash + 'a', '/'), slash + 'a');
  assert.equal(trimTrailing('AA==', '='), 'AA');
  assert.equal(slugify('-'.repeat(100_000) + 'app--a---'), 'app--a');
  assert.deepEqual(parseEnv('A=word' + ' '.repeat(100_000) + '# comment'), [{ key: 'A', value: 'word' }]);
  assert.equal(englishToCron('every monday, wednesday and friday at 9am'), '0 0 9 * * 1,3,5');
  assert.match(reachWords('ECONNREFUSED [::1]:8080'), /\[::1\]:8080/);
});

test('references distinguish complete paths, incomplete expressions and Compose defaults', () => {
  const bad = "${{ secrets['/" + 'x'.repeat(100_000);
  assert.deepEqual(referencedVariables(bad + " ${{ secrets['/shop/API.KEY'] }} ${{ secrets.NAME }}"), ['/shop/API.KEY', 'NAME']);
  const service: ComposeService = {
    name: 'web',
    volumes: [],
    depends_on: [],
    healthcheck: false,
    ports: ['${'.repeat(50_000), '${HOST:-127.0.0.1}:${PORT:-8080}:80/tcp', '$ALT:53/udp'],
  };
  assert.deepEqual(
    hostPortVariables([service]).map((v) => [v.name, v.default, v.protocol]),
    [
      ['PORT', '8080', 'tcp'],
      ['ALT', undefined, 'udp'],
    ],
  );
});
