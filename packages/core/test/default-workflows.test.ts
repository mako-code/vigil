/**
 * The two workflows a fresh install has are made once, and only counted as made when they were: a first start that
 * could not make them (a timezone no schedule can be read in) leaves them to the next. In this process, no Docker.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { rmSync } from 'node:fs';
import { testDataDir } from './helpers.ts';

const dir = testDataDir(0);
after(() => rmSync(dir, { recursive: true, force: true }));

test('default workflows: missed at the first start, made at the next, and never again once deleted', async () => {
  const { initCore } = await import('../src/core.ts');
  const { registerAll } = await import('../src/modules/index.ts');
  const { seedWorkflows } = await import('../src/modules/workflows.ts');
  const { allResources, deleteResource } = await import('../src/resources.ts');
  const { SYSTEM_USER } = await import('../src/users.ts');
  const names = () =>
    allResources('Workflow')
      .map((w) => w.name)
      .sort();

  initCore({ data_dir: dir, timezone: 'Mars/Base' });
  registerAll();
  await seedWorkflows();
  assert.deepEqual(names(), []);

  initCore({ data_dir: dir, timezone: 'Europe/Berlin' });
  await seedWorkflows();
  assert.deepEqual(names(), ['Global auto update', 'Rotate server keys']);

  await deleteResource('Workflow', allResources('Workflow')[0]!.id, SYSTEM_USER);
  await seedWorkflows();
  assert.equal(names().length, 1);
});
