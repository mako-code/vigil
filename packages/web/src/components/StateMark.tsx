/**
 * A Vigil state (an app's, a server's, a run's, a container's) as Etro's StatusMark: its mark and its word (`state.*`),
 * never colour alone. Running, live and done are at rest (healthy, success); what is under way works (running); amber
 * wants the person (unhealthy); red failed (failed).
 */
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { tk, t } from '../i18n';

/** each state Vigil says, as the mark Etro draws for it (a state not here is idle) */
const MARK: Record<string, MarkStatus> = {
  // at rest and alive
  Running: 'healthy',
  Ok: 'healthy',
  Healthy: 'healthy',
  Enabled: 'healthy',
  Up: 'healthy',
  running: 'healthy',
  // under way
  Deploying: 'running',
  Building: 'running',
  Cloning: 'running',
  Pulling: 'running',
  Applying: 'running',
  Restarting: 'restarting',
  Removing: 'stopping',
  Stopping: 'stopping',
  Starting: 'starting',
  Draining: 'stopping',
  RunWorking: 'running',
  restarting: 'restarting',
  removing: 'stopping',
  // quiet
  Paused: 'paused',
  paused: 'paused',
  Stopped: 'stopped',
  Exited: 'stopped',
  Created: 'stopped',
  exited: 'stopped',
  created: 'stopped',
  Down: 'idle',
  NotDeployed: 'idle',
  Disabled: 'idle',
  Unknown: 'idle',
  NotRun: 'idle',
  Cancelled: 'canceled',
  RunDone: 'success',
  // wants the person
  Pending: 'unhealthy',
  Unhealthy: 'unhealthy',
  Failing: 'unhealthy',
  Held: 'unhealthy',
  unhealthy: 'unhealthy',
  // failed
  NotOk: 'failed',
  Dead: 'failed',
  Crashed: 'failed',
  Failed: 'failed',
  RunFailed: 'failed',
  dead: 'failed',
};

export const markOf = (state: string | undefined): MarkStatus => MARK[state ?? 'Unknown'] ?? 'idle';

/** types whose state is their last run's: one that has not run yet says so, not "Unknown" */
const RUN_STATES = new Set(['Workflow']);

/** a state that no message names, in words: "NotRun" → "Not run" */
const plain = (s: string) => {
  const w = s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
};

/** A state in words, for its resource type when that changes them. i18n-dynamic: state. */
export const stateWord = (state: string | undefined, type?: string): string =>
  (state ?? 'Unknown') === 'Unknown' && type && RUN_STATES.has(type)
    ? t('state.neverRun')
    : tk(`state.${state ?? 'Unknown'}`, undefined, plain(state ?? 'Unknown'));

/**
 * The state's mark with its word: a chip in a page's header (`chip`), the mark and the word in a row, or the mark alone
 * with the word for readers only (`bare`).
 */
export function StateMark({
  state,
  type,
  chip,
  bare,
  className,
}: {
  state: string | undefined;
  type?: string;
  chip?: boolean;
  bare?: boolean;
  className?: string;
}) {
  const status = markOf(state);
  const word = stateWord(state, type);
  return (
    <StatusMark
      status={status}
      labels={{ [status]: word }}
      showLabel={!bare}
      variant={chip ? 'chip' : 'mark'}
      data-state={state}
      title={word}
      className={className}
    />
  );
}
