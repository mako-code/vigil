/** Maintenance windows on the days the clocks change, and a run's log held to its end while it streams. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Log, MaintenanceWindow } from '../src/index.ts';
import { addLogText, applyLogEvent, inMaintenance, LOG_KEPT, nextWindowStart } from '../src/index.ts';

const w = (o: Partial<MaintenanceWindow>): MaintenanceWindow =>
  ({
    enabled: true,
    schedule_type: 'Daily',
    day_of_week: 'Sunday',
    date: '',
    hour: 2,
    minute: 30,
    duration_minutes: 60,
    timezone: 'Europe/Berlin',
    ...o,
  }) as MaintenanceWindow;
const minutesOpen = (x: MaintenanceWindow, day: string) => {
  const from = Date.parse(`${day}T00:00:00Z`) - 3 * 3_600_000;
  let n = 0;
  for (let i = 0; i < 27 * 60; i++) if (inMaintenance(x, new Date(from + i * 60_000))) n++;
  return n;
};

test('a window opens once, for its whole length, on the days the clocks change too', () => {
  for (const day of ['2027-03-27', '2027-03-28', '2026-10-25', '2026-10-26']) assert.equal(minutesOpen(w({}), day), 60, day);
  assert.equal(minutesOpen(w({ duration_minutes: 15 }), '2026-10-25'), 15);
  assert.equal(minutesOpen(w({ schedule_type: 'OneTime', date: '2027-03-28' }), '2027-03-28'), 60);
  assert.equal(minutesOpen(w({ schedule_type: 'Weekly' }), '2027-03-28'), 60);
  assert.equal(minutesOpen(w({ schedule_type: 'Weekly' }), '2027-03-30'), 0);
});

test('it is open at the start nextWindowStart tells, until its length is over', () => {
  for (const from of ['2027-03-27T12:00:00Z', '2026-10-24T12:00:00Z', '2026-06-01T12:00:00Z']) {
    const at = nextWindowStart([w({})], new Date(from))!;
    assert.ok(!inMaintenance(w({}), new Date(at.getTime() - 1000)));
    assert.ok(inMaintenance(w({}), at));
    assert.ok(inMaintenance(w({}), new Date(at.getTime() + 60 * 60_000 - 1000)));
    assert.ok(!inMaintenance(w({}), new Date(at.getTime() + 60 * 60_000)));
  }
});

test('a one-off window is its own year’s; a long one spans midnight; a zone nobody knows never opens', () => {
  const once = w({ schedule_type: 'OneTime', date: '2027-05-01' });
  assert.equal(nextWindowStart([once], new Date('2025-01-01T00:00:00Z'))?.toISOString(), '2027-05-01T00:30:00.000Z');
  assert.equal(nextWindowStart([once], new Date('2027-05-02T00:00:00Z')), undefined);
  assert.ok(!inMaintenance(once, new Date('2028-05-01T00:45:00Z')));
  assert.ok(
    inMaintenance(w({ schedule_type: 'OneTime', date: '2026-12-31', duration_minutes: 3 * 1440 }), new Date('2027-01-02T12:00:00Z')),
  );
  assert.ok(!inMaintenance(w({ timezone: 'Nowhere/None' })));
});

test('a step keeps the end of what it streams, and a viewer places the next text right', () => {
  const log = (): Log => ({ stage: 'Build', command: '', stdout: '', stderr: '', success: true, start_ts: 1, end_ts: 0 });
  const core = log();
  let viewer = [log()];
  const line = 'x'.repeat(1023) + '\n';
  for (let i = 0; i < 10 * 1024; i++) {
    const text = i === 10 * 1024 - 1 ? 'the end\n' : line;
    const offset = (core.cut?.out ?? 0) + core.stdout.length;
    addLogText(core, 'out', text);
    viewer = applyLogEvent(viewer, {
      type: 'update_log',
      id: 'r',
      target: { type: 'App', id: 'a' },
      stage: 'Build',
      stream: 'out',
      text,
      log_index: 0,
      offset,
    });
  }
  assert.ok(core.stdout.length <= LOG_KEPT * 1.25);
  assert.ok(core.stdout.endsWith('the end\n'));
  assert.deepEqual([viewer[0]!.stdout, viewer[0]!.cut], [core.stdout, core.cut]);
  // someone who joins now has the snapshot, and what comes next is added to it once
  const text = 'and on\n';
  const offset = core.cut!.out! + core.stdout.length;
  const joined = applyLogEvent([structuredClone(core)], {
    type: 'update_log',
    id: 'r',
    target: { type: 'App', id: 'a' },
    stage: 'Build',
    stream: 'out',
    text,
    log_index: 0,
    offset,
  });
  assert.ok(joined[0]!.stdout.endsWith('the end\nand on\n'));
});
