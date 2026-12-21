/**
 * Values handed to one run (a CI job's, sealed to Core's receive key and opened for this run): held for the run and
 * nowhere else. `withRunValues` runs an execution with them; the Interpolator (secrets.ts `interpolatorFor`) reads
 * `runValues(resource)` as its overlay, above every stored value, and adds each to what the run's output is redacted
 * of. They are never written anywhere: not to the run, not to Activity, not to the audit log.
 *
 * They are the run's target's alone, and gone when the run ends. The store travels with everything the
 * run starts (a timer, a socket's callbacks, a run under it), for as long as that lives: read by name alone, a
 * job's `DB_URL` would fill another app's `${{ secrets.DB_URL }}` from inside that context, at any later time.
 * So a reader says which resource it fills for (only the run's own gets them), and `endRunValues` empties them.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export type RunValues = Map<string, { value: string; is_secret: boolean }>;
interface Held {
  target: { type: string; id: string };
  values: RunValues;
}

const store = new AsyncLocalStorage<Held>();
export const withRunValues = <T>(values: RunValues | undefined, target: { type: string; id: string }, fn: () => T): T =>
  values?.size ? store.run({ target, values }, fn) : fn();
/** The values of the run this is inside of, for the resource the run is about; nothing for any other. */
export function runValues(of: { id: string }): RunValues | undefined {
  const h = store.getStore();
  return h && h.values.size && h.target.id === of.id ? h.values : undefined;
}
/** The run ended: what it was handed is forgotten, whatever still holds its context. */
export const endRunValues = (values: RunValues | undefined) => void values?.clear();
