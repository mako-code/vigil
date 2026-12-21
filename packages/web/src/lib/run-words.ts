import { t } from '../i18n';
import { duration, now } from './format';
import { runOutcome, runSaid, type RunLike } from './runs';

type TimedRun = RunLike & { start_ts: number; end_ts?: number };

/** A row already has a status mark. A chart label needs the outcome spelled out. */
export function runTiming(u: TimedRun, context: 'row' | 'chart') {
  const elapsed = u.end_ts == null ? undefined : duration(u.end_ts - u.start_ts);
  switch (runOutcome(u)) {
    case 'running':
      return context === 'row' ? t('parts.runningDuration', { duration: duration(now() - u.start_ts) }) : t('parts.runningNow2');
    case 'failed':
      return elapsed ? t('parts.failedAfterDuration2', { duration: elapsed }) : t('work.runFailed');
    case 'cancelled':
      return elapsed ? t('work.cancelledAfter', { duration: elapsed }) : t('work.runCancelled');
    case 'ok':
      if (context === 'row') return elapsed ?? '';
      return elapsed ? t('parts.wentWellInDuration', { duration: elapsed }) : runSaid(u);
  }
}

export function runLine(u: TimedRun & { operator_name?: string; operator?: string }) {
  return [u.operator_name ?? u.operator, runTiming(u, 'row')].filter(Boolean).join(' · ');
}
