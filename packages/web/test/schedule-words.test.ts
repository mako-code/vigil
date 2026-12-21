// A schedule said one way everywhere: the list's "Coming up" in the Schedules page's words (lib/schedule-words, which
// says lib/schedule-read's readings in the person's language). The readings are the shared describeCron's, as data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCron, toCron } from '@vigil/shared';
import { readCron, readSchedule, type Reading } from '../src/lib/schedule-read.ts';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** a reading in describeCron's English, to hold the two to the same readings */
const english = (r: Reading | undefined): string => {
  if (!r) return '';
  switch (r.k) {
    case 'minutes':
      return `Every ${r.n} minutes`;
    case 'seconds':
      return `Every ${r.n} seconds`;
    case 'hours':
      return `Every ${r.n} hours`;
    case 'hour':
      return 'Every hour';
    case 'day':
      return `Every day at ${r.time}`;
    case 'weekdays':
      return `Weekdays at ${r.time}`;
    case 'days':
      return `Every ${r.days.map((d) => DAYS[d]).join(', ')} at ${r.time}`;
    case 'monthly':
      return `Monthly on day ${r.day} at ${r.time}`;
    default:
      return r.text;
  }
};

test('an English schedule is read as the Schedules page says it, whatever its case', () => {
  assert.equal(english(readSchedule('English', 'every day at 04:30')), describeCron(toCron('English', 'every day at 04:30')));
  assert.deepEqual(readSchedule('English', 'every day at 04:30'), readSchedule('English', 'Every day at 04:30'));
});

test('every reading is the one describeCron says', () => {
  for (const c of [
    '0 */15 * * * *',
    '*/30 * * * * *',
    '0 0 */6 * * *',
    '0 0 * * * *',
    '0 30 4 * * *',
    '0 0 9 * * 1-5',
    '0 0 9 * * 1,3',
    '0 0 3 1 * *',
    '0 0 3 1 2 *',
  ])
    assert.equal(english(readCron(c)), describeCron(c), c);
});

test('a cron schedule is read in words, not as its fields', () => {
  assert.deepEqual(readSchedule('Cron', '0 */15 * * * *'), { k: 'minutes', n: 15 });
});

test('what cannot be read is shown as written, and nothing says nothing', () => {
  assert.deepEqual(readSchedule('Cron', 'not a cron'), { k: 'raw', text: 'not a cron' });
  assert.equal(readSchedule('English', undefined), undefined);
});
