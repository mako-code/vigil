import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnseenActivity } from '../src/lib/unseen-activity.ts';

const me = { id: 'm', unseen_activity: 4, unseen_activity_as_of: 10, last_activity_view: 3 };
const run = (start_ts: number, id = String(start_ts)) => ({ id, start_ts, operator: 'other' });
const ack = (last_activity_view: number) => ({ ok: true as const, last_activity_view });
const count = (as_of: number, last_activity_view: number, count: number) => ({ as_of, last_activity_view, count, cap: 99 });
const disconnected = () => Promise.reject(new Error('offline'));

test('a stream adds each new run once and keeps arrivals after a delayed mark', async () => {
  const write = Promise.withResolvers<ReturnType<typeof ack>>();
  const badge = createUnseenActivity(disconnected, () => write.promise);
  badge.reset(me);
  badge.receive(run(10));
  badge.receive({ ...run(11), operator: me.id });
  assert.equal(badge.count(), 4);
  const saved = badge.mark();
  for (const ts of [12, 12, 14, 14]) badge.receive(run(ts));
  assert.equal(badge.count(), 6);
  write.resolve(ack(12));
  await saved;
  badge.receive(run(12));
  badge.receive(run(14));
  assert.equal(badge.since(), 12);
  assert.equal(badge.count(), 1);
});

test('a reconnect counts missed work and retains newer events in either reply order', async () => {
  const older = Promise.withResolvers<ReturnType<typeof count>>();
  const later = Promise.withResolvers<ReturnType<typeof count>>();
  const requests = [older, later];
  const badge = createUnseenActivity(() => requests.shift()!.promise, disconnected);
  badge.reset(me);
  const first = badge.refresh();
  badge.receive(run(15));
  const second = badge.refresh();
  badge.receive(run(21));
  later.resolve(count(20, 7, 9));
  await second;
  assert.equal(badge.count(), 10);
  older.resolve(count(15, 3, 5));
  await first;
  assert.equal(badge.count(), 10);
  assert.equal(badge.since(), 7);
});

test('delayed replies cannot revive an earlier count or mark a new session as read', async () => {
  const read = Promise.withResolvers<ReturnType<typeof count>>();
  const save = Promise.withResolvers<ReturnType<typeof ack>>();
  const badge = createUnseenActivity(
    () => read.promise,
    () => save.promise,
  );
  badge.reset(me);
  const pending = badge.refresh();
  const writing = badge.mark();
  badge.reset(null);
  assert.equal(badge.count(), 0);
  badge.reset({ ...me, id: 'another' });
  save.resolve(ack(20));
  read.resolve(count(30, 20, 3));
  await Promise.all([pending, writing]);
  assert.equal(badge.count(), 4);
  assert.equal(badge.since(), 3);
});

test('a failed refresh or mark leaves the last known count intact', async () => {
  const badge = createUnseenActivity(disconnected, disconnected);
  badge.reset(me);
  badge.receive(run(20));
  await Promise.all([badge.refresh(), badge.mark()]);
  assert.equal(badge.count(), 5);
  assert.equal(badge.since(), 3);
});

test('a busy feed recovers the right exact count after displaying 99+', async () => {
  const badge = createUnseenActivity(disconnected, async () => ack(248));
  badge.reset(me);
  for (let ts = 250; ts > 10; ts--) badge.receive(run(ts));
  assert.equal(badge.count(), 100);
  await badge.mark();
  assert.equal(badge.count(), 2);
});
