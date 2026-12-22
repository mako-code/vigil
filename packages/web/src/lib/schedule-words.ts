import { fmt, t, locale } from '../i18n';
import { readCron, readSchedule, zoneToSay, type Reading } from './schedule-read';

/** a weekday's name in the person's language (0 = Sunday), from Intl */
const dayName = (d: number) =>
  new Intl.DateTimeFormat(locale(), { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + d)));

/** a reading in the person's language ("Every day at 03:00", „Jeden Tag um 03:00“) */
function say(r: Reading): string {
  switch (r.k) {
    case 'minutes':
      return t('schedules.everyNMinutes', { n: r.n });
    case 'seconds':
      return t('schedules.everyNSeconds', { n: r.n });
    case 'hours':
      return t('schedules.everyNHours', { n: r.n });
    case 'hourAt':
      return t('schedules.everyHourAt', { at: fmt().list(r.at) });
    case 'dayAt':
      return t('schedules.everyDayAt', { time: fmt().list(r.at) });
    case 'hour':
      return t('schedules.everyHour');
    case 'day':
      return t('schedules.everyDayAt', { time: r.time });
    case 'weekdays':
      return t('schedules.weekdaysAt', { time: r.time });
    case 'days':
      return t('schedules.everyDaysAt', { days: r.days.map(dayName).join(', '), time: r.time });
    case 'monthly':
      return t('schedules.monthlyOnDayAt', { day: r.day, time: r.time });
    default:
      return r.text;
  }
}

/** a cron in words, in the person's language; the cron as written when it is none of the readings */
export const cronWords = (cron: string): string => say(readCron(cron));

/** `words` with the schedule's zone behind them, where its times are not the person's own (`zoneToSay`) */
export function withZone(words: string, r: Reading | undefined, zone: string, at: number): string {
  const other = zoneToSay(r, zone, at);
  return other ? t('schedules.wordsInZone', { words, zone: other }) : words;
}

/**
 * A schedule in the words the Schedules page says it in ("Every day at 04:30", "Every 15 minutes"), whatever way it was
 * written; as written when it cannot be read.
 */
export function scheduleWords(format: string | undefined, schedule: string | undefined): string {
  const r = readSchedule(format, schedule);
  return r ? say(r) : '';
}
