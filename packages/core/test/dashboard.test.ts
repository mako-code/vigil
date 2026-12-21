/**
 * The dashboard's reads: GetActivityTimeline (the fleet's runs over the last hours, fine and failed, per slice) counts
 * executions only (a config save is not a run), splits fine from failed, puts each run in the slice it started in,
 * says the median time a run took, and counts only what the reader may see.
 *
 * Runs a real Core with its agent on the dind at tcp://127.0.0.1:23750; it starts no containers.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startCore } from './helpers.ts';

const v = await startCore({ approveSignUps: true });
after(() => v.stop());

const steps = (name: string, call: string, params: object = {}) => ({ steps: [{ kind: 'call', name, call, params }] });
type Activity = {
  from: number;
  to: number;
  step_ms: number;
  buckets: { ts: number; ok: number; failed: number }[];
  runs: number;
  ok: number;
  failed: number;
  running: number;
  median_ms: number | null;
};

test('GetActivityTimeline counts runs per slice, fine and failed, executions only, as the reader may see them', async () => {
  const before = await v.read<Activity>('GetActivityTimeline', { hours: 1, buckets: 6 });
  assert.equal(before.buckets.length, 6);
  assert.equal(before.to - before.from, 3_600_000);
  assert.equal(before.step_ms, 600_000);
  assert.ok(
    before.buckets.every((b, i) => b.ts === before.from + i * 600_000),
    'the slices are even, oldest first',
  );

  const quick = await v.write('CreateWorkflow', { name: 'dash-quick', config: steps('Wait', 'Sleep', { duration_ms: 300 }) });
  const loop = await v.write('CreateWorkflow', { name: 'dash-loop', config: steps('Fail', 'DeployApp', { app: 'dash-no-such-stack' }) });
  assert.ok((await v.run('RunWorkflow', { workflow: quick.id })).success);
  assert.ok((await v.run('RunWorkflow', { workflow: quick.id })).success);
  assert.equal((await v.run('RunWorkflow', { workflow: loop.id })).success, false);
  // a config save makes an update too, but it is not a run
  await v.write('UpdateWorkflow', { workflow: quick.id, config: steps('Wait', 'Sleep', { duration_ms: 200 }) });
  assert.ok(
    (await v.read<any[]>('ListActivity', { limit: 5 })).some((u) => u.operation === 'UpdateWorkflow'),
    'the save is in the log',
  );

  const a = await v.read<Activity>('GetActivityTimeline', { hours: 1, buckets: 6 });
  assert.equal(a.ok - before.ok, 2, 'two fine runs');
  assert.equal(a.failed - before.failed, 1, 'one failed run');
  assert.equal(a.runs, a.ok + a.failed);
  assert.equal(a.running, 0);
  assert.equal(
    a.buckets.reduce((n, b) => n + b.ok + b.failed, 0),
    a.runs,
    'every run is in one slice',
  );
  const last = a.buckets.at(-1)!;
  assert.ok(last.ok >= 2 && last.failed >= 1, `the runs just made are in the newest slice: ${JSON.stringify(last)}`);
  assert.ok(typeof a.median_ms === 'number' && a.median_ms >= 0, `a median: ${a.median_ms}`);
  // the same runs, told by ListActivity: the executions among them
  const listed = (await v.read<any[]>('ListActivity', { limit: 100 })).filter(
    (u) => u.start_ts >= a.from && u.status === 'Complete' && u.operation === 'RunWorkflow',
  );
  assert.equal(listed.length, a.runs, 'it agrees with the log');

  // the range and the slices are bounded
  const wide = await v.read<Activity>('GetActivityTimeline', { hours: 10_000, buckets: 10_000 });
  assert.equal(wide.to - wide.from, 168 * 3_600_000);
  assert.equal(wide.buckets.length, 168);
  const day = await v.read<Activity>('GetActivityTimeline', {});
  assert.equal(day.buckets.length, 24, 'a day in hours by default');

  // someone who may read none of the workflows sees none of their runs
  const reader = await v.as('dash-reader', 'dash-reader-password');
  const theirs = await reader.read<Activity>('GetActivityTimeline', { hours: 1, buckets: 6 });
  assert.equal(theirs.runs, 0, `a reader with no permission sees no runs: ${JSON.stringify(theirs)}`);
  // given View on one workflow, they see that one's runs
  const users = await v.read<any[]>('ListUsers');
  const readerId = users.find((u) => u.username === 'dash-reader')?.id;
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: readerId },
    resource_target: { type: 'Workflow', id: quick.id },
    permission: 'View',
  });
  const now = await reader.read<Activity>('GetActivityTimeline', { hours: 1, buckets: 6 });
  assert.equal(now.ok, 2, 'the two runs of the workflow they may read');
  assert.equal(now.failed, 0, 'not the one they may not');

  await v.write('DeleteWorkflow', { workflow: quick.id });
  await v.write('DeleteWorkflow', { workflow: loop.id });
});

type Count = { all: number; ok: number; failed: number; running: number };
type Counts = { from: number; to: number; runs: Count; changes: Count; types: Record<string, { runs: Count; changes: Count }> };

test('GetActivityCounts counts the window, not a page of rows: runs and changes apart, failed and running, per kind, as the reader may see them', async () => {
  const from = Date.now() - 1000;
  const before = await v.read<Counts>('GetActivityCounts', { from });
  const quick = await v.write('CreateWorkflow', { name: 'count-quick', config: steps('Wait', 'Sleep', { duration_ms: 50 }) });
  const loop = await v.write('CreateWorkflow', { name: 'count-loop', config: steps('Fail', 'DeployApp', { app: 'count-no-such-stack' }) });
  for (let i = 0; i < 3; i++) assert.ok((await v.run('RunWorkflow', { workflow: quick.id })).success);
  assert.equal((await v.run('RunWorkflow', { workflow: loop.id })).success, false);
  const c = await v.read<Counts>('GetActivityCounts', { from });
  assert.equal(c.runs.all - before.runs.all, 4, 'four runs');
  assert.equal(c.runs.failed - before.runs.failed, 1, 'one failed');
  assert.equal(c.runs.ok - before.runs.ok, 3);
  assert.equal(c.changes.all - before.changes.all, 2, 'the two creations are changes, not runs');
  const t0 = before.types.Workflow ?? { runs: { all: 0, failed: 0 }, changes: { all: 0 } };
  assert.equal(c.types.Workflow!.runs.all - t0.runs.all, 4, 'per kind too');
  assert.equal(c.types.Workflow!.runs.failed - t0.runs.failed, 1);
  assert.equal(c.types.Workflow!.changes.all - t0.changes.all, 2);
  // more than a page of rows: the counts still say every one, and the Failed filter of ListActivity finds the failure
  const page = await v.read<any[]>('ListActivity', { limit: 2 });
  assert.equal(page.length, 2);
  const failed = await v.read<any[]>('ListActivity', { outcome: 'failed', limit: 50 });
  assert.ok(failed.length >= 1 && failed.every((u) => u.status === 'Complete' && !u.success), 'only failures');
  assert.ok(failed.some((u) => u.target.id === loop.id));
  // the window is bounded: a 'from' a year back reads 31 days at most
  const wide = await v.read<Counts>('GetActivityCounts', { from: 0 });
  assert.ok(wide.to - wide.from <= 31 * 86_400_000);
  // a reader who may see none of them counts none
  const reader = await v.as('count-reader', 'count-reader-password');
  const theirs = await reader.read<Counts>('GetActivityCounts', { from });
  assert.equal(theirs.types.System, undefined, 'no change to Core');
  assert.ok(theirs.runs.all <= c.runs.all - 4, `none of the four runs: ${JSON.stringify(theirs)}`);
  await v.write('DeleteWorkflow', { workflow: quick.id });
  await v.write('DeleteWorkflow', { workflow: loop.id });
});
