/**
 * A button's work, the way Etro's Button shows it: `working` while it runs (a line laps the edge), then a seal round the
 * edge (done, or failed) that lets go, then back to rest. The button's words follow `status` (Save → Saving → Saved).
 *
 *   const w = useWork();
 *   <Button working={w.working} seal={w.seal} onClick={() => void w.run(save)}>{w.status === 'working' ? … : …}</Button>
 *
 * A work that ends with nothing done (`NOTHING_DONE`) leaves the button at rest: neither done nor failed.
 */
import { useEffect, useRef, useState } from 'react';

type Status = 'idle' | 'working' | 'done' | 'failed';
export type WorkResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * What a work returns when it ended with nothing done (a review the person cancelled, a dialog they closed): the button
 * goes back to rest with no done seal and no "Saved", as if never pressed.
 *   const save = async () => ((await review()) ? doSave() : NOTHING_DONE);
 */
export const NOTHING_DONE: unique symbol = Symbol('nothing done');

/** how long the seal shows, and how long the outcome's words stay, after the work ends (Etro's button holds) */
const SEAL_MS = 1200;
const WORDS_MS = 2400;

export function useWork() {
  const [st, setSt] = useState<{ status: Status; seal: 'done' | 'failed' | null }>({ status: 'idle', seal: null });
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const settle = (status: Status, seal: 'done' | 'failed' | null) => {
    setSt({ status, seal });
    timers.current.push(
      setTimeout(() => setSt((s) => ({ ...s, seal: null })), SEAL_MS),
      setTimeout(() => setSt({ status: 'idle', seal: null }), WORDS_MS),
    );
  };
  /** run `fn`; `quiet(e)` says a failure that is no failure (a change that waits for approval): back to rest, no seal */
  const run = async <T>(fn: () => Promise<T>, quiet?: (e: unknown) => boolean): Promise<WorkResult<T>> => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setSt({ status: 'working', seal: null });
    try {
      const value = await fn();
      if ((value as unknown) === NOTHING_DONE) setSt({ status: 'idle', seal: null });
      else settle('done', 'done');
      return { ok: true, value };
    } catch (error) {
      if (quiet?.(error)) setSt({ status: 'idle', seal: null });
      else settle('failed', 'failed');
      return { ok: false, error };
    }
  };
  return { status: st.status, seal: st.seal, working: st.status === 'working', run };
}
