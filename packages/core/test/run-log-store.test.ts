/** A run whose record cannot be written (a full disk) goes on, and is written once it can be. In process, no Docker. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOG_KEPT, type User } from '@vigil/shared';
import { core, initCore } from '../src/core.ts';
import { bus } from '../src/bus.ts';
import { announceInterrupted, closeInterruptedUpdates, getUpdate, UpdateLog } from '../src/updates.ts';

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

test(
  'runs cut off that a full disk keeps from being closed are closed and announced once there is room',
  { timeout: 30_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'vigil-run-cut-'));
    initCore({ data_dir: dir });
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const ids = ['one', 'two', 'three'];
    for (const [n, id] of ids.entries())
      core.db.run(
        "INSERT INTO runs (id, operation, start_ts, status, operator, target_type, target_id, data) VALUES (?, 'RunBuild', ?, 'InProgress', 'u', 'Build', ?, ?)",
        id,
        n,
        `b${n % 2}`,
        JSON.stringify({
          logs: [{ stage: 'Build', command: '', stdout: 'x'.repeat(8000), stderr: '', success: true, start_ts: 1, end_ts: 0 }],
        }),
      );
    const said: string[] = [];
    t.after(bus.on((e) => e.type === 'run' && e.run.status === 'Complete' && said.push(e.run.id)));
    const unfinished = () => core.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runs WHERE status != 'Complete'")!.n;
    core.db.sql.exec('PRAGMA max_page_count = 1');
    closeInterruptedUpdates();
    announceInterrupted(0);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(unfinished(), 3);
    assert.deepEqual(said, []);
    core.db.sql.exec('PRAGMA max_page_count = 1000000');
    for (let i = 0; i < 80 && said.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(unfinished(), 0);
    // two of them were one build's: the newer one is the news
    assert.deepEqual(said, [ids[1], ids[2]]);
  },
);
