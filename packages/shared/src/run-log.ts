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

/** A step of a run as a `run` event says it: without its output, but how much each stream has printed so far (UTF-16 code units). */
export type RunEventStep = Omit<Log, 'stdout' | 'stderr' | 'cut'> & { out: number; err: number };

/** How much a step's stream has printed, what was left out of its start included. */
export const printed = (log: Log, stream: 'out' | 'err') => (log.cut?.[stream] ?? 0) + log[stream === 'out' ? 'stdout' : 'stderr'].length;

/** What a run keeps of each stream of a step: its end, as the agent keeps of a step it answers whole. */
export const LOG_KEPT = 4 * 1024 * 1024;

/** Adds to a step's output. Past a quarter over LOG_KEPT its start goes, noted in `cut` so offsets still count from the first character. */
export function addLogText(log: Log, stream: 'out' | 'err', text: string) {
  const field = stream === 'out' ? 'stdout' : 'stderr';
  log[field] += text;
  const over = log[field].length - LOG_KEPT;
  if (over <= LOG_KEPT / 4) return;
  log[field] = log[field].slice(over);
  log.cut = { ...log.cut, [stream]: (log.cut?.[stream] ?? 0) + over };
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
    const more = newLogText(printed(log, event.stream), event.text ?? '', event.offset);
    if (!more) return logs;
    addLogText(log, event.stream, more);
  } else if (event.stream === 'end') {
    log.success = event.success ?? true;
    log.end_ts = Date.now();
  }
  const next = logs.slice();
  next[index] = log;
  return next;
}
