import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { withRegistry } from '../../../scripts/core-registry.mts';
import { core } from '../src/core.ts';
import { allResources, deleteResource } from '../src/resources.ts';
import { seedWorkflows } from '../src/modules/workflows.ts';
import { SYSTEM_USER } from '../src/users.ts';

test('registration is offline and idle, and the two default workflows are seeded only once on boot', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null));
  const timeout = t.mock.method(globalThis, 'setTimeout');
  const interval = t.mock.method(globalThis, 'setInterval');
  const names = () =>
    allResources('Workflow')
      .map((w) => w.name)
      .sort();
  const dir = await withRegistry(async ({ reads }) => {
    assert.ok(reads.has('GetCoreInfo'));
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(timeout.mock.callCount(), 0);
    assert.equal(interval.mock.callCount(), 0);
    assert.deepEqual(names(), []);
    t.mock.restoreAll();

    await seedWorkflows();
    assert.deepEqual(names(), ['Global auto update', 'Rotate server keys']);
    for (const name of names()) await deleteResource('Workflow', name, SYSTEM_USER);
    await seedWorkflows();
    assert.deepEqual(names(), [], 'a deleted schedule must stay deleted');
    return core.config.data_dir;
  });
  assert.equal(core.db.sql.isOpen, false);
  assert.equal(existsSync(dir), false);
});
