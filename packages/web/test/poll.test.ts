import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pollVisible } from '../src/lib/poll.ts';

class Page extends EventTarget {
  hidden = false;
  hide(hidden: boolean) {
    this.hidden = hidden;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

test('a slow sample skips missed ticks and catches up once, then keeps its usual cadence', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const first = Promise.withResolvers<void>();
  const started: number[] = [];
  const stop = pollVisible(
    3000,
    () => {
      started.push(Date.now());
      return started.length === 1 ? first.promise : Promise.resolve();
    },
    new Page(),
  );
  t.mock.timers.tick(10_000);
  assert.deepEqual(started, [1000]);
  first.resolve();
  await first.promise;
  t.mock.timers.tick(1);
  assert.equal(started.length, 2);
  await Promise.resolve();
  t.mock.timers.tick(2998);
  assert.equal(started.length, 2);
  t.mock.timers.tick(2);
  assert.equal(started.length, 3);
  stop();
  await Promise.resolve();
  t.mock.timers.tick(60_000);
  assert.equal(started.length, 3);
});

test('a hidden page does not poll and reopening it starts one fresh read', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const page = new Page();
  page.hide(true);
  let calls = 0;
  const stop = pollVisible(
    5000,
    async () => {
      calls++;
    },
    page,
  );
  t.mock.timers.tick(30_000);
  assert.equal(calls, 0);
  page.hide(false);
  assert.equal(calls, 1);
  await Promise.resolve();
  t.mock.timers.tick(1500);
  page.hide(true);
  t.mock.timers.tick(30_000);
  assert.equal(calls, 1);
  page.hide(false);
  assert.equal(calls, 2);
  await Promise.resolve();
  stop();
  page.hide(true);
  page.hide(false);
  t.mock.timers.tick(30_000);
  assert.equal(calls, 2);
});

test('changing visibility never overlaps a read or restarts a stopped poll', async () => {
  const page = new Page();
  const pending = Promise.withResolvers<void>();
  let calls = 0;
  const stop = pollVisible(
    1000,
    () => {
      calls++;
      return pending.promise;
    },
    page,
  );
  page.hide(true);
  page.hide(false);
  stop();
  pending.resolve();
  await pending.promise;
  page.hide(true);
  page.hide(false);
  assert.equal(calls, 1);
});
