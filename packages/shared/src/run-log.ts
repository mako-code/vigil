import type { Log } from './entities.ts';
import type { ResourceTarget } from './common-schema.ts';

/** One more means the Activity badge displays 99+. */
export const UNSEEN_CAP = 99;

/** A piece of a run as it streams, with where it goes in the run's logs. */
export interface RunLogEvent {
  type: 'update_log';
  id: string;
  target: ResourceTarget;
  stage: string;
  stream: 'out' | 'err' | 'stage' | 'end';
  text?: string;
  command?: string;
  success?: boolean;
  /** Zero-based index in Run.logs. Stage names can repeat. */
  log_index: number;
  /** UTF-16 code units already present in this stage's stdout or stderr before text. */
  offset?: number;
}

/** Ignore overlap with a snapshot. A gap must wait for the next snapshot. */
export const newLogText = (printed: number, text: string, offset?: number) =>
  offset === undefined ? text : offset > printed ? '' : text.slice(printed - offset);

export function applyLogEvent(logs: Log[], event: RunLogEvent): Log[] {
  const index = event.log_index;
  if (index < 0 || index > logs.length) return logs;
  const before = logs[index];
  if (before && (event.stream === 'stage' || (event.stream === 'end' && before.end_ts))) return logs;
  const log = before
    ? { ...before }
    : { stage: event.stage, command: event.command ?? '', stdout: '', stderr: '', success: true, start_ts: Date.now(), end_ts: 0 };
  if (event.stream === 'out' || event.stream === 'err') {
    const field = event.stream === 'out' ? 'stdout' : 'stderr';
    const more = newLogText(log[field].length, event.text ?? '', event.offset);
    if (!more) return logs;
    log[field] += more;
  } else if (event.stream === 'end') {
    log.success = event.success ?? true;
    log.end_ts = Date.now();
  }
  const next = logs.slice();
  next[index] = log;
  return next;
}
