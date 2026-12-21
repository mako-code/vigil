/**
 * The window's "go to" keys (src/lib/go-keys.ts): G, then a letter, goes to a place; one letter for one place; the
 * letter waits only so long; a field, a modifier or another key lets G go; every place it names is a route.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeInventory } from '../../../scripts/route-inventory.mjs';

const { follow, GO_KEYS, GO_WAIT_MS, goChord, bindingsFrom, boundKeys, conflicts, savedBindings, validKey } =
  await import('../src/lib/go-keys.ts');

test('G then a letter goes to its place, and takes both presses', () => {
  const g = follow(0, { key: 'g' }, 1000);
  assert.deepEqual(g, { armed: 1000, take: true });
  const a = follow(g.armed, { key: 'a' }, 1200);
  assert.equal(a.go?.href, '/apps');
  assert.equal(a.take, true);
  assert.equal(a.armed, 0);
  // a capital (Caps Lock) is the same letter
  assert.equal(follow(follow(0, { key: 'G' }, 100).armed, { key: 'K' }, 110).go?.href, '/secrets');
});

test('the letter waits only so long', () => {
  const r = follow(1000, { key: 'a' }, 1000 + GO_WAIT_MS + 1);
  assert.equal(r.go, undefined);
  assert.equal(r.take, false);
});

test('typing in a field, a modifier or another key lets G go and takes nothing', () => {
  assert.deepEqual(follow(0, { key: 'g', typing: true }, 0), { armed: 0, take: false });
  assert.deepEqual(follow(0, { key: 'g', meta: true }, 0), { armed: 0, take: false });
  assert.deepEqual(follow(5, { key: 'a', ctrl: true }, 6), { armed: 0, take: false });
  assert.deepEqual(follow(5, { key: '!' }, 6), { armed: 0, take: false });
  // a lone a never goes anywhere
  assert.deepEqual(follow(0, { key: 'a' }, 6), { armed: 0, take: false });
  // Shift on its way to a letter keeps it waiting
  assert.equal(follow(5, { key: 'Shift' }, 6).armed, 5);
});

test('one letter for one place, each a route the app has, said as the sheet says it', () => {
  const keys = GO_KEYS.map((g) => g.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(!keys.includes('g'), 'G G would never leave G');
  const routes = new Set(routeInventory().map((r: { pattern: string }) => r.pattern));
  for (const g of GO_KEYS) assert.ok(routes.has(g.href), `${g.href} is a route`);
  assert.equal(goChord(GO_KEYS.find((g) => g.href === '/apps')!), 'G A');
});

test('navigation can change, swap, or drop a binding and leaves the defaults intact', () => {
  const personal = boundKeys(bindingsFrom({ 'go.apps': 'x', 'go.sandboxes': 'a', 'go.alerts': '', 'go.activity': '7' }));
  const afterG = (key: string) => follow(1000, { key }, 1050, personal).go?.href;
  assert.equal(afterG('A'), '/sandboxes');
  assert.equal(afterG('X'), '/apps');
  assert.equal(afterG('l'), undefined);
  assert.equal(afterG('7'), '/activity');
  assert.equal(follow(1000, { key: 'a' }, 1100).go?.href, '/apps');
  assert.equal(follow(1000, { key: 'x' }, 1100).go?.href, '/sandboxes');
});

test('reject conflicting and malformed choices without taking a key away from another place', () => {
  assert.deepEqual(bindingsFrom({ 'go.apps': 's' }), {});
  assert.deepEqual(bindingsFrom(null), {});
  assert.deepEqual(bindingsFrom({ 'go.apps': 'a', 'go.activity': 5, 'go.unknown': 'z', 'go.alerts': 'ab' }), {});
  assert.deepEqual(bindingsFrom({ 'go.apps': '', 'go.settings': '', 'go.servers': ',' }), {
    'go.apps': '',
    'go.settings': '',
    'go.servers': ',',
  });
  assert.deepEqual([...conflicts(boundKeys({ 'go.containers': 'a', 'go.alerts': 'a' }))], ['a']);
  for (const letter of ['a', '7', ',', '', 'g']) assert.equal(validKey(letter), true);
  for (const letter of [' ', 'ab', 'Enter', '?', '/', '_']) assert.equal(validKey(letter), false);
});

test('a page outside the account menu does not reserve a letter', () => {
  const visible = GO_KEYS.filter((g) => g.href !== '/audit');
  const moved = visible.map((g) => (g.href === '/apps' ? { ...g, key: 'i' } : g));
  const updated = boundKeys(savedBindings(moved));
  assert.equal(follow(55, { key: 'i' }, 100, updated).go?.href, '/apps');
  assert.equal(conflicts(updated).size, 0);
  assert.deepEqual(savedBindings(visible), {});
});
