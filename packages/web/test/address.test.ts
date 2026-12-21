/**
 * A webhook address is cut in the middle (components/WebhookUrls.tsx HookRow): splitAddress keeps the last two path
 * segments (the id and the action) as the tail, and the two pieces joined are always the address.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { splitAddress } = await import('../src/lib/address.ts');

test('a git webhook keeps its id and its action in the tail', () => {
  assert.deepEqual(splitAddress('http://localhost:9380/listener/github/repo/wmc-repo/pull'), [
    'http://localhost:9380/listener/github/repo',
    '/wmc-repo/pull',
  ]);
  assert.deepEqual(splitAddress('https://vigil.example.com/listener/custom/app/66a1f0c2e4/deploy'), [
    'https://vigil.example.com/listener/custom/app',
    '/66a1f0c2e4/deploy',
  ]);
});

test('an address with one or two segments keeps its whole path in the tail', () => {
  assert.deepEqual(splitAddress('http://localhost:9380/listener/github-app'), ['http://localhost:9380', '/listener/github-app']);
  assert.deepEqual(splitAddress('http://localhost:9380/setup'), ['http://localhost:9380', '/setup']);
  assert.deepEqual(splitAddress('http://localhost:9380'), ['http://localhost:9380', '']);
});

test('a query or a trailing slash stays in the tail and nothing is lost', () => {
  for (const u of ['https://h/a/b/c/d?x=1/2', 'https://h/a/b/c/', 'https://h/settings?section=github#x', 'h/a/b/c', '']) {
    assert.equal(splitAddress(u).join(''), u);
  }
  assert.deepEqual(splitAddress('https://h/a/b/c/d?x=1/2'), ['https://h/a/b', '/c/d?x=1/2']);
  assert.deepEqual(splitAddress('https://h/a/b/c/'), ['https://h/a', '/b/c/']);
});
