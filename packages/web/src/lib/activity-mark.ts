/** Let quick edits and config saves speak through their own controls. Executions get a mark immediately. */
import { EXECUTIONS } from '@vigil/shared';

export const SLOW_WRITE_MS = 1000;

type U = { id: string; operation: string; target: { type: string }; start_ts: number; end_ts?: number; status: string };

/** an execution, not a write */
const isExecution = (op: string) => Object.hasOwn(EXECUTIONS, op);
/** UpdateServer on a server, UpdateSwarm on a swarm…: a saved config */
const isConfigSave = (u: Pick<U, 'operation' | 'target'>) => u.operation === `Update${u.target.type}`;

/**
 * Whether the Activity button signals `u` at `now` (this window's clock). `seen` holds when this window first saw each write
 * still going: its second is counted from then (Core's clock and this one's may differ); an ended write is judged by
 * Core's own start and end.
 */
export function showActivityMark(u: U, now: number, seen: Map<string, number>): boolean {
  if (isConfigSave(u)) return false;
  if (isExecution(u.operation)) return true;
  if (u.status === 'Complete') {
    seen.delete(u.id);
    return (u.end_ts ?? u.start_ts) - u.start_ts >= SLOW_WRITE_MS;
  }
  if (!seen.has(u.id)) seen.set(u.id, now);
  return now - seen.get(u.id)! >= SLOW_WRITE_MS;
}
