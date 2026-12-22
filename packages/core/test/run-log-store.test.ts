/** A run whose record cannot be written (a full disk) goes on, and is written once it can be. In process, no Docker. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOG_KEPT, type User } from '@vigil/shared';
import { core, initCore } from '../src/core.ts';
import { getUpdate, UpdateLog } from '../src/updates.ts';

test('a full disk does not end Core or lose a run’s end', { timeout: 30_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-run-log-'));
  initCore({ data_dir: dir });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pages = (n: number) => core.db.sql.exec(`PRAGMA max_page_count = ${n}`);
  const run = new UpdateLog('DeployApp', { type: 'System', id: '' }, { id: 'u', username: 'u' } as User);
  run.stage('Build');
  pages(1); // SQLite takes no more pages than it has now
  for (let i = 0; i < 6 * 1024; i++) run.out('x'.repeat(1023));
  await new Promise((r) => setTimeout(r, 1200));
  run.end(true);
  run.finish(true);
  assert.equal(getUpdate(run.id)?.status, 'Complete', 'its end is known while it waits to be written');
  const stored = () => core.db.get<{ status: string; data: string }>('SELECT status, data FROM runs WHERE id = ?', run.id)!;
  assert.equal(stored().status, 'InProgress');
  pages(1_000_000);
  for (let i = 0; i < 80 && stored().status !== 'Complete'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(stored().status, 'Complete');
  const [log] = JSON.parse(stored().data).logs;
  assert.ok(log.stdout.length <= LOG_KEPT * 1.25 && log.cut.out > 0, 'and it holds the end of its output only');
});
