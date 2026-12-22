import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Run } from '@vigil/shared';
import { createActivity, lacksOutput } from '../src/lib/activity.ts';

function open(t: TestContext, getRun: (id: string) => Promise<Run> = async () => assert.fail('unexpected GetRun')) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50_000 });
  return createActivity(getRun);
}

const deploy: Run = {
  id: 'release',
  operation: 'DeployApp',
  status: 'InProgress',
  operator: 'System',
  start_ts: 5000,
  success: false,
  target: { type: 'App', id: 'service' },
  logs: [],
};
const done: Run = { ...deploy, status: 'Complete', success: true, end_ts: 5001 };
const error = { stage: 'Verify', command: '', stdout: '', stderr: 'Service exited', success: false, start_ts: 5000, end_ts: 5100 };
const failed = { ...done, success: false, logs: [error], prev_yaml: 'old', current_yaml: 'new' };

test('waiters get the final error, while neither output nor YAML stays in the activity list', async (t) => {
  const activity = open(t);
  activity.receive(deploy);
  const end = activity.finished(deploy.id);
  activity.receive(failed);
  assert.equal((await end).logs[0]?.stderr, error.stderr);
  assert.equal(activity.active(), 0);
  assert.equal(activity.outcome()?.success, false);
  assert.equal(activity.updates()[0]?.logs[0]?.stderr, '');
  assert.equal(activity.updates()[0]?.prev_yaml, undefined);
  assert.equal(activity.updates()[0]?.current_yaml, undefined);
  t.mock.timers.tick(6000);
  assert.equal(activity.outcome(), undefined);
  assert.deepEqual(activity.running(), {});
});

test('out-of-order startup reads and old socket messages cannot replace a finished run', async (t) => {
  const activity = open(t);
  const first = Promise.withResolvers<Run[]>();
  const before = activity.refresh(first.promise);
  const after = activity.refresh(Promise.resolve([deploy]));
  activity.receive(done);
  await after;
  first.resolve([]);
  await before;
  activity.receive(deploy);
  assert.deepEqual(activity.updates(), [done]);
  assert.equal(activity.active(), 0);
});

test('on reconnect, a missed failure replaces the live record and supplies the failing step to the waiting control', async (t) => {
  let reads = 0;
  const activity = open(t, async () => {
    reads++;
    return failed;
  });
  activity.receive(deploy);
  const end = activity.finished(deploy.id);
  await activity.refresh(Promise.resolve([{ ...done, success: false }]));
  assert.equal((await end).logs[0]?.stderr, error.stderr);
  assert.equal(activity.active(), 0);
  assert.equal(activity.running()[deploy.id], undefined);
  t.mock.timers.tick(60_000);
  assert.equal(reads, 1);
});

test('long runs survive a full history and can finish off the first page', async (t) => {
  const requests: string[] = [];
  const activity = open(t, async (id) => {
    requests.push(id);
    return done;
  });
  await activity.refresh(Promise.resolve([deploy]));
  assert.equal(activity.active(), 1);
  const end = activity.finished(deploy.id);
  const later = Array.from({ length: 205 }, (_, i) => ({ ...done, id: String(i), start_ts: 6000 + i }));
  for (const run of later) activity.receive(run);
  assert.equal(activity.active(), 1);
  await activity.refresh(Promise.resolve(later.slice(-60)));
  assert.equal((await end).success, true);
  assert.equal(activity.active(), 0);
  assert.deepEqual(requests, [deploy.id]);
  assert.equal(activity.outcome()?.id, deploy.id);
});

test('a late detail response cannot undo a cancellation that arrived over the socket', async (t) => {
  const read = Promise.withResolvers<Run>();
  const activity = open(t, () => read.promise);
  activity.receive(deploy);
  const end = activity.finished(deploy.id);
  const refreshed = activity.refresh(Promise.resolve([]));
  await Promise.resolve();
  activity.receive({ ...done, cancelled: true, success: false });
  read.resolve(deploy);
  await refreshed;
  assert.equal((await end).cancelled, true);
  assert.equal(activity.active(), 0);
  assert.equal(activity.outcome()?.cancelled, true);
});

test('a missed execution gets one shared recovery read, even if several controls are waiting', async (t) => {
  let reads = 0;
  const activity = open(t, async () => {
    reads++;
    return done;
  });
  const ends = [activity.finished(deploy.id), activity.finished(deploy.id)];
  t.mock.timers.tick(30_000);
  assert.deepEqual(await Promise.all(ends), [done, done]);
  t.mock.timers.tick(60_000);
  assert.equal(reads, 1);
});

test('a quick edit does not displace a result, and a slow edit is visible while still running', (t) => {
  const activity = open(t);
  activity.receive(done);
  activity.receive({ ...done, id: 'rename', operation: 'RenameApp' });
  assert.equal(activity.outcome()?.id, deploy.id);
  activity.receive({ ...deploy, id: 'rename-again', operation: 'RenameApp' });
  assert.equal(activity.active(), 0);
  t.mock.timers.tick(1000);
  assert.equal(activity.active(), 1);
  activity.receive({ ...done, id: 'rename-again', end_ts: 6500, operation: 'RenameApp' });
  t.mock.timers.tick(5000);
  assert.equal(activity.active(), 0);
  assert.equal(activity.outcome()?.id, 'rename-again');
});

test('opening a running job picks up its full log for streaming, without overwriting subsequent events', async (t) => {
  const reply = Promise.withResolvers<Run>();
  let count = 0;
  const activity = open(t, async () => (++count === 1 ? deploy : reply.promise));
  await activity.refresh(Promise.resolve([deploy]));
  await activity.detail(deploy.id);
  assert.equal(activity.running()[deploy.id], deploy);
  const old = activity.detail(deploy.id);
  activity.receive(failed);
  reply.resolve(deploy);
  await old;
  assert.equal(activity.running()[deploy.id], failed);
  assert.equal(activity.active(), 0);
});

const step = { stage: 'Verify', command: '', success: true, start_ts: 5000 };
const { logs: _logs, ...ended } = done;
/** lets what waits on answers go on, then the clock */
const pass = async (t: TestContext, ms: number) => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  t.mock.timers.tick(ms);
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

test('a run’s end is read again when Core did not answer, and one that could not be read says its output may lack', async (t) => {
  const whole = { ...done, logs: [{ ...step, stdout: 'a\nb\n', stderr: '', end_ts: 5001 }] };
  for (const [fails, shown] of [
    [2, 'a\nb\n'],
    [9, 'a\n'],
  ] as const) {
    let left = 0;
    const activity = createActivity(async () => {
      if (left-- > 0) throw new Error('no answer');
      return whole;
    });
    if (!fails || fails === 2) t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50_000 });
    const here = { ...deploy, logs: [{ ...step, stdout: 'a\n', stderr: '' }] };
    activity.receive(here);
    left = 1;
    await activity.detail(deploy.id).catch(() => {});
    left = fails;
    activity.follow(ended, [{ ...step, end_ts: 5001, out: 4, err: 0 }]);
    await pass(t, 500);
    await pass(t, 1000);
    if (fails > 2) assert.equal(activity.running()[deploy.id]?.status, 'InProgress');
    await pass(t, 1500);
    const run = activity.running()[deploy.id]!;
    assert.deepEqual([run.status, run.logs[0]?.stdout, lacksOutput(run)], ['Complete', shown, fails > 2]);
  }
});

test('a run asked for again while it is read is read once more: the first answer may be from before a lost connection', async (t) => {
  const first = Promise.withResolvers<Run>();
  const now = { ...deploy, logs: [{ ...step, stdout: 'a\nb\n', stderr: '' }] };
  let reads = 0;
  const activity = open(t, async () => (++reads === 1 ? first.promise : now));
  activity.receive(deploy);
  const opened = activity.detail(deploy.id);
  const again = activity.detail(deploy.id);
  first.resolve({ ...deploy, logs: [{ ...step, stdout: 'a\n', stderr: '' }] });
  await Promise.all([opened, again]);
  await pass(t, 500);
  assert.equal(activity.running()[deploy.id]?.logs[0]?.stdout, 'a\nb\n');
  assert.equal(reads, 2);
  await pass(t, 5000);
  assert.equal(reads, 2);
});

test('historic detail reads do not announce a new result or keep the output in the live store', async (t) => {
  const activity = open(t, async () => failed);
  assert.equal(await activity.detail(failed.id), failed);
  assert.equal(activity.outcome(), undefined);
  assert.deepEqual(activity.running(), {});
});

test('when a missing job is no longer visible its live row is dropped', async (t) => {
  const activity = open(t, async () => {
    throw Object.assign(new Error('No such run'), { status: 404 });
  });
  activity.receive(deploy);
  await activity.refresh(Promise.resolve([]));
  assert.equal(activity.active(), 0);
  assert.deepEqual(activity.running(), {});
  assert.deepEqual(activity.updates(), []);
});

test('older pages begin after the last page read, never after a long run from long before it', async (t) => {
  const activity = open(t, async () => long);
  const row = (i: number): Run => ({ ...done, id: `r${i}`, start_ts: 10_000 + i });
  const long: Run = { ...deploy, id: 'long', start_ts: 1 };
  activity.receive(long);
  await activity.refresh(Promise.resolve([row(3), row(2), long]));
  assert.equal(activity.oldestRead()?.id, 'long');
  // the socket came back: the long run is no longer on the first page, and is kept
  await activity.refresh(Promise.resolve([row(9), row(8)])).catch(() => {});
  activity.receive(row(10));
  assert.ok(activity.updates().some((u) => u.id === 'long'));
  assert.equal(activity.oldestRead()?.id, 'r8');
});
