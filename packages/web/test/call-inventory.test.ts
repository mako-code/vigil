import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { routeInventory } from '../../../scripts/route-inventory.mjs';

test('piped call inventory is complete JSON and contains every route', () => {
  const script = fileURLToPath(new URL('../../../scripts/call-inventory.mjs', import.meta.url));
  const result = JSON.parse(execFileSync(process.execPath, [script], { encoding: 'utf8', timeout: 60_000 }));
  assert.ok(result._meta.registered > 0);
  for (const { pattern } of routeInventory()) {
    assert.ok(Array.isArray(result[pattern]?.calls), pattern);
  }
});
