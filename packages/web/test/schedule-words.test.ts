// A schedule said one way everywhere: the list's "Coming up" in the Schedules page's words (lib/schedule-words, which
// says lib/schedule-read's readings in the person's language). The readings are the shared describeCron's, as data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCron, toCron } from '@vigil/shared';
import { readCron, readSchedule, zoneToSay, type Reading } from '../src/lib/schedule-read.ts';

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
    case 'hourAt':
      return `Every hour at ${r.at.join(', ')}`;
    case 'dayAt':
      return `Every day at ${r.at.join(', ')}`;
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
    '0 */45 * * * *',
    '0 0 */7 * * *',
    '0 20 */6 * * *',
    '0 */15 * * * 1-5',
    '*/30 0 3 * * *',
    '*/7 * * * * *',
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

test('a step that does not fit its hour or day is said by its times, and one on some days only is not "every"', () => {
  assert.deepEqual(readSchedule('English', 'every 45 minutes'), { k: 'hourAt', at: [':00', ':45'] });
  assert.deepEqual(readSchedule('English', 'every 7 hours'), { k: 'dayAt', at: ['00:00', '07:00', '14:00', '21:00'] });
  assert.deepEqual(readCron('0 */15 * * * 1-5'), { k: 'raw', text: '0 */15 * * * 1-5' });
});

test('an interval longer than its hour or day is the next unit where it can be, and refused with the reason where not', () => {
  for (const [said, cron] of [
    ['every 60 minutes', '0 0 */1 * * *'],
    ['every 120 minutes', '0 0 */2 * * *'],
    ['every 24 hours', '0 0 0 * * *'],
    ['every 300 seconds', '0 */5 * * * *'],
  ])
    assert.equal(toCron('English', said!), cron, said);
  for (const said of ['every 90 minutes', 'every 36 hours', 'every 90 seconds', 'every 0 minutes'])
    assert.throws(() => toCron('English', said), /cannot be counted/, said);
});

test('a schedule of another zone than the reader’s names it, where its words hold a time of the day', () => {
  const at = Date.UTC(2026, 11, 23, 2);
  const daily = readCron('0 0 3 * * *');
  assert.equal(zoneToSay(daily, 'Europe/Berlin', at, 'America/New_York'), 'Europe/Berlin');
  assert.equal(zoneToSay(daily, 'Europe/Berlin', at, 'Europe/Berlin'), undefined);
  assert.equal(zoneToSay(daily, 'Europe/Berlin', at, 'Europe/Paris'), undefined);
  assert.equal(zoneToSay(readCron('0 */15 * * * *'), 'Europe/Berlin', at, 'America/New_York'), undefined);
  assert.equal(zoneToSay(undefined, 'Europe/Berlin', at, 'America/New_York'), undefined);
});
