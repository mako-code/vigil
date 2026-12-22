/** What an app's auto update leaves alone: an app someone stopped. In process, no Docker: an app of a Build, whose newer version is its update. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { core, initCore } from '../src/core.ts';
import { newId } from '../src/db.ts';
import { registerAll } from '../src/modules/index.ts';
import { pollAppsForUpdates } from '../src/modules/apps.ts';
import { createResource, updateInfo } from '../src/resources.ts';
import { SYSTEM_USER } from '../src/users.ts';

test('an app stopped on purpose is not started by an update; one that runs is updated', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-auto-update-'));
  initCore({ data_dir: dir });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  registerAll();
  const version = { major: 1, minor: 0, patch: 1 };
  const build = await createResource('Build', { name: 'site', config: { version } }, SYSTEM_USER);
  const make = async (name: string, last: string) => {
    const app = await createResource(
      'App',
      { name, config: { source: 'image', auto_update: true, service: { name: 'web', build_id: build.id } } },
      SYSTEM_USER,
    );
    updateInfo('App', app.id, { deployed_version: '1.0.0', deployed_project_name: name });
    core.db.run(
      "INSERT INTO runs (id, operation, start_ts, end_ts, success, status, operator, target_type, target_id, data) VALUES (?, ?, 1, 2, 1, 'Complete', 'System', 'App', ?, '{}')",
      newId(),
      last,
      app.id,
    );
    return app.id;
  };
  const stopped = await make('stopped', 'StopApp');
  const up = await make('up', 'DeployApp');
  await pollAppsForUpdates();
  const deploys = (id: string) =>
    core.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runs WHERE target_id = ? AND operation = 'DeployApp' AND start_ts > 2", id)!.n;
  assert.deepEqual([deploys(stopped), deploys(up)], [0, 1]);
});
