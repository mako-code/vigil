import { test } from 'node:test';
import assert from 'node:assert/strict';

const { showActivityMark, SLOW_WRITE_MS } = await import('../src/lib/activity-mark.ts');
const u = (operation: string, x: Record<string, unknown> = {}) => ({
  id: operation,
  operation,
  target: { type: 'Workflow', id: 'p' },
  start_ts: 5_000,
  status: 'InProgress',
  ...x,
});

test('an execution is on the Activity button at once, going and ended', () => {
  const seen = new Map();
  assert.equal(showActivityMark(u('DeployApp'), 0, seen), true);
  assert.equal(showActivityMark(u('RunWorkflow', { status: 'Complete', end_ts: 5_010 }), 0, seen), true);
});

test('a quick write never is: a rename that ended at once, or one going for less than a second', () => {
  const seen = new Map();
  assert.equal(showActivityMark(u('RenameWorkflow', { status: 'Complete', end_ts: 5_040 }), 99_999, seen), false);
  // this window's clock is far from Core's: the second counts from when the window first saw it
  assert.equal(showActivityMark(u('RenameWorkflow'), 900_000, seen), false);
  assert.equal(showActivityMark(u('RenameWorkflow'), 900_000 + SLOW_WRITE_MS - 1, seen), false);
});

test('a write still going after a second is shown, and as it ends', () => {
  const seen = new Map();
  assert.equal(showActivityMark(u('UpdateResourceDetails'), 10, seen), false);
  assert.equal(showActivityMark(u('UpdateResourceDetails'), 10 + SLOW_WRITE_MS, seen), true);
  assert.equal(showActivityMark(u('UpdateResourceDetails', { status: 'Complete', end_ts: 5_000 + 1_500 }), 2_000, seen), true);
  assert.equal(seen.size, 0, 'an ended write is forgotten');
});

test('a saved config is never on it, however long it takes', () => {
  const seen = new Map();
  assert.equal(showActivityMark(u('UpdateWorkflow'), 0, seen), false);
  assert.equal(showActivityMark(u('UpdateWorkflow'), 60_000, seen), false);
  assert.equal(showActivityMark(u('UpdateWorkflow', { status: 'Complete', end_ts: 20_000 }), 0, seen), false);
});
