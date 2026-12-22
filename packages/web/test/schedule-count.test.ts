/** How often a schedule runs in a day (lib/schedule-count), against every run listed one by one. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextRuns } from '@vigil/shared';
import { countRuns } from '../src/lib/schedule-count.ts';

test('days, counted by the hour, is what listing every run comes to', () => {
  // over the end of summer time, from the middle of an hour
  const from = Date.parse('2026-10-23T10:17:30Z');
  const days = Array.from({ length: 4 }, (_, i) => ({ from: from + i * 86_400_000, to: from + (i + 1) * 86_400_000 }));
  for (const zone of ['UTC', 'Europe/Berlin', 'Asia/Kolkata'])
    for (const cron of [
      '0 */5 * * * *',
      '0 * * * * *',
      '0 */45 9-17 * * 1-5',
      '0 0 3 * * *',
      '30 7,37 */6 1,25 * 0',
      '0 10-50/20 * * * *',
    ]) {
      const listed = nextRuns('Cron', cron, zone, 6000, new Date(from - 1)).runs.map((r) => r.getTime());
      const want = days.map((d) => listed.filter((at) => at >= d.from && at < d.to).length);
      assert.deepEqual(countRuns(cron, zone, days), want, `${cron} in ${zone}`);
    }
});
test('every second of a week', () => {
  assert.deepEqual(countRuns('* * * * * *', 'UTC', [{ from: 0, to: 7 * 86_400_000 }]), [604_800]);
});
