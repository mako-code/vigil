import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertWindow, createOpenAlerts, type AlertItem } from '../src/lib/alerts.ts';

function alert(n: number): AlertItem {
  const title = 'High CPU ' + n;
  return {
    id: String(n).padStart(4, '0'),
    title,
    words: { en: { title }, de: { title } },
    ts: 1,
    level: 'Critical',
    type: 'ServerCpu',
    target: { type: 'Server', id: 's' },
    data: {},
    resolved: false,
  };
}

test('open alerts keep same-time changes and resolutions that arrived between pages', async () => {
  const page = Promise.withResolvers<AlertItem[]>();
  const calls: object[] = [];
  const data = Array.from({ length: 500 }, (_, i) => alert(501 - i));
  const live = createOpenAlerts(async (p) => {
    calls.push(p);
    return p.before_id ? page.promise : data;
  });
  const first = live.refresh();
  await Promise.resolve();
  live.update({ ...alert(1), resolved: true });
  live.update({ ...alert(44), level: 'Warning' });
  live.update(alert(502));
  page.resolve([alert(1)]);
  await first;
  assert.deepEqual(calls, [
    { query: { resolved: false }, limit: 500 },
    { query: { resolved: false }, limit: 500, before: 1, before_id: alert(2).id },
  ]);
  assert.equal(live.alerts().length, 501);
  assert.equal(live.alerts()[0]?.id, alert(502).id);
  assert.equal(live.alerts().at(-1)?.id, alert(2).id);
  assert.equal(live.alerts().find((a) => a.id === alert(44).id)?.level, 'Warning');
  const same = live.alerts();
  live.update({ ...alert(503), resolved: true });
  assert.equal(live.alerts(), same, 'one-off history events do not change the open list');
});

test('a late read or failure cannot replace an alert list refreshed after reconnect', async () => {
  const early = Promise.withResolvers<AlertItem[]>();
  const later = Promise.withResolvers<AlertItem[]>();
  let count = 0;
  const live = createOpenAlerts(async () => (++count === 1 ? early.promise : count === 2 ? later.promise : [alert(2)]));
  const one = live.refresh();
  const two = live.refresh();
  await live.refresh();
  later.reject(new Error('offline'));
  early.resolve([alert(1)]);
  await Promise.all([one, two]);
  assert.deepEqual(live.alerts(), [alert(2)]);
  assert.equal(live.status().error, null);
});

test('a failed refresh leaves the previous alerts visible and a retry clears the error', async () => {
  let failed = false;
  const err = new Error('Disconnected');
  const live = createOpenAlerts(async () => {
    if (failed) throw err;
    return [alert(7)];
  });
  failed = true;
  await live.refresh();
  assert.deepEqual(live.status(), { at: 0, error: err });
  failed = false;
  await live.refresh();
  const at = live.status().at;
  assert.ok(at > 0);
  failed = true;
  await live.refresh();
  assert.deepEqual(live.status(), { at, error: err });
  assert.deepEqual(live.alerts(), [alert(7)]);
  failed = false;
  await live.refresh();
  assert.equal(live.status().error, null);
  live.reset();
  assert.deepEqual(live.status(), { at: 0, error: null });
  assert.deepEqual(live.alerts(), []);
});

test('a history refresh can keep more than 500 rows and an obsolete filter stops after the outstanding page', async () => {
  const expected = Array.from({ length: 700 }, (_, i) => alert(700 - i));
  const query = { resolved: true };
  let calls = 0;
  const get = async ({ limit = 100 }: { limit?: number | null }) => {
    const start = 500 * calls++;
    return expected.slice(start, start + (limit ?? 100));
  };
  const page = await alertWindow(get, query, () => true, 650);
  assert.equal(page?.more, true);
  assert.deepEqual(page?.items, expected.slice(0, 650));
  calls = 0;
  assert.equal(await alertWindow(get, query, () => false, 650), undefined);
  assert.equal(calls, 1);
});
