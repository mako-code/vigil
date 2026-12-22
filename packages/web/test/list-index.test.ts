import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepLists, keepRows, rowAfter, rowsById } from '../src/lib/list-index.ts';
import type { ListItem } from '../src/lib/store';

const row = (id: string): ListItem => ({
  id,
  name: id,
  type: 'Server',
  description: '',
  tags: [],
  template: false,
  state: 'Ok',
  info: { docker: true },
  updated_at: 1,
  permission_level: 'View',
  can_terminal: false,
  can_attach: false,
});

test('unchanged refreshes preserve the list and its lookups', () => {
  const before = [row('alpha'), row('beta')];
  const index = rowsById(before);
  const same = keepRows(before, structuredClone(before));
  assert.equal(same, before);
  assert.equal(rowsById(same), index);
  const next = keepRows(same, [row('beta'), row('gamma'), row('alpha')]);
  assert.deepEqual(
    next.map((r) => r.id),
    ['beta', 'gamma', 'alpha'],
  );
  assert.equal(next[0], before[1]);
  assert.equal(next[2], before[0]);
  assert.equal(rowsById(next).get('gamma'), next[1]);
  const after = keepRows(next, [row('beta')]);
  assert.equal(after[0], before[1]);
  assert.equal(rowsById(after).has('alpha'), false);
  assert.equal(keepRows(after, []).length, 0);
});

test('a change in access replaces just that server, even if its own update time did not move', () => {
  const before = [row('one'), row('two')];
  const next = keepRows(before, [row('one'), { ...row('two'), can_terminal: true, permission_level: 'Operate' as const }]);
  assert.equal(next[0], before[0]);
  assert.notEqual(next[1], before[1]);
  assert.equal(rowsById(next).get('two')?.can_terminal, true);
  assert.equal(rowsById(before).get('two')?.can_terminal, false);
});

test('a bulk refresh keeps unchanged kinds and replaces only the changed rows', () => {
  const before = { Server: [{ id: 'one', region: 'west' }], App: [{ id: 'web', services: ['api'] }] };
  assert.equal(keepLists(before, structuredClone(before)), before);
  const updated = structuredClone(before);
  updated.App[0]!.services.push('worker');
  const next = keepLists(before, updated);
  assert.notEqual(next, before);
  assert.equal(next.Server, before.Server);
  assert.deepEqual(next.App[0]!.services, ['api', 'worker']);
  assert.equal(next.Server[0]!.region, 'west');
});

test('a fact that is no longer true goes from the row, whatever kind it is', () => {
  const was = { ...row('swarm'), state: 'Unknown', info: { err: 'No manager answers', nodes: 0, server_name: 'one' } };
  // as the socket carries it: a field with nothing in it is not in the text
  const e = JSON.parse(JSON.stringify({ state: 'Healthy', info: { err: undefined, nodes: 1, server_name: 'one' } }));
  assert.deepEqual(rowAfter(was, e).info, { nodes: 1, server_name: 'one' });
  assert.equal(rowAfter(was, e).state, 'Healthy');
  // an event that says nothing of the facts leaves them, and a meta write changes what it names
  const named = rowAfter(was, { state: 'Ok', meta: { name: 'new', tags: undefined, description: '' } });
  assert.deepEqual([named.info, named.name, named.tags, named.state], [was.info, 'new', [], 'Ok']);
});
