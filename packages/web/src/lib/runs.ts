import { t } from '../i18n';

/**
 * A run's outcome, one way everywhere: under way, went well, cancelled by someone, or failed. A cancelled run is
 * not a failure: Core marks it `cancelled` (success is false), and every mark, word, toast and count says Cancelled,
 * in quiet ink.
 */
export type RunOutcome = 'running' | 'ok' | 'cancelled' | 'failed';
export interface RunLike {
  status: string;
  success: boolean;
  cancelled?: boolean;
}
export const runOutcome = (u: RunLike): RunOutcome =>
  u.status !== 'Complete' ? 'running' : u.success ? 'ok' : u.cancelled ? 'cancelled' : 'failed';
const RUN_STATE = { running: 'RunWorking', ok: 'RunDone', cancelled: 'Cancelled', failed: 'RunFailed' } as const;
export const runState = (u: RunLike) => RUN_STATE[runOutcome(u)];

/** finished and failed (a cancelled run is not) */
export const runFailed = (u: RunLike) => runOutcome(u) === 'failed';
/** the run's outcome in a word for a sentence: "went well", "was cancelled", "failed" */
export const runSaid = (u: RunLike) =>
  ({
    get running() {
      return t('app.runningNow');
    },
    get ok() {
      return t('app.wentWell');
    },
    get cancelled() {
      return t('app.wasCancelled');
    },
    get failed() {
      return t('app.failedWord');
    },
  })[runOutcome(u)];
