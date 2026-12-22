/** A large store is backed up and cleaned up while Core goes on answering. In process, no Docker. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { core, initCore } from '../src/core.ts';
import { prune } from '../src/monitor.ts';

const dir = mkdtempSync(join(tmpdir(), 'vigil-large-'));
const DAY = 86_400_000;
const RUNS = 20_000;
before(() => {
  initCore({ data_dir: dir, keep_runs_for_days: 30 });
  const data = JSON.stringify({ logs: [{ stage: 'x', stdout: 'x'.repeat(12_000), stderr: '' }] });
  core.db.tx(() => {
    for (let i = 0; i < RUNS; i++)
      core.db.run(
        "INSERT INTO runs (id, operation, start_ts, success, status, operator, target_type, target_id, data) VALUES (?, 'DeployApp', ?, 1, ?, 'u', 'App', 'a', ?)",
        `r${i}`,
        Date.now() - (i % 2 ? 60 : 1) * DAY,
        i === 1 ? 'InProgress' : 'Complete',
        data,
      );
  });
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** the longest the event loop stood still while `work` went on, in ms */
async function longestStop(work: () => Promise<unknown>) {
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  await work();
  clearInterval(timer);
  return Math.max(longest, performance.now() - last);
}
const count = (db: { prepare: DatabaseSync['prepare'] }) => db.prepare('SELECT COUNT(*) AS n FROM runs').get()!.n as number;

test('a backup is whole, private, and made while Core goes on', { timeout: 60_000 }, async () => {
  const file = join(dir, "it's a copy.db");
  const stop = await longestStop(async () => {
    const copy = core.db.backup(file);
    // writing goes on meanwhile
    core.db.kvSet('meanwhile', 1);
    await copy;
  });
  assert.ok(stop < 300, `Core stood still for ${Math.round(stop)} ms`);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const db = new DatabaseSync(file, { readOnly: true });
  assert.equal(count(db), RUNS);
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
  db.close();
  await assert.rejects(core.db.backup(join(dir, 'no', 'such.db')), /ENOENT/);
});

test('old runs are deleted a few at a time; one still going and the newer ones stay', { timeout: 60_000 }, async () => {
  const stop = await longestStop(prune);
  assert.ok(stop < 300, `Core stood still for ${Math.round(stop)} ms`);
  assert.equal(count(core.db.sql), RUNS / 2 + 1);
});
