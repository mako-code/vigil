/**
 * The per-type grants grid (users and groups) has a row for every resource type, each once.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { TYPE_GROUP_TYPES } = await import('../src/pages/settings/type-groups.ts');
const { RESOURCE_TYPES } = await import('../../shared/src/common.ts');

test('every resource type has its row in the per-type grants, once', () => {
  const rows = TYPE_GROUP_TYPES.flatMap((g: { types: string[] }) => g.types);
  assert.deepEqual([...rows].sort(), [...RESOURCE_TYPES].sort());
  assert.ok(rows.includes('Sandbox'));
});
