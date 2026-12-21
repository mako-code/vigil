/**
 * State that lives outside React and is read inside it: a signal holds one immutable value, `s()` reads it anywhere,
 * `s.set(v)` or `s.set((prev) => next)` changes it, and `useValue(s)` reads it in a component that draws again when it
 * changes. The store (lib/store.ts), the socket's state (lib/live.ts), the language (i18n/t.ts) and the address
 * (lib/router.tsx) are signals, so code outside components keeps reading them as plain calls.
 *
 * A value is replaced, never changed in place: a change makes a new object or array (so a component that reads it sees
 * a new reference and draws again, and one that does not is left alone).
 */
import { useSyncExternalStore } from 'react';

export interface Signal<T> {
  (): T;
  set: (next: T | ((prev: T) => T)) => void;
  subscribe: (listener: () => void) => () => void;
}

export function signal<T>(initial: T): Signal<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  const s = (() => value) as Signal<T>;
  s.set = (next) => {
    const v = typeof next === 'function' ? (next as (prev: T) => T)(value) : next;
    if (Object.is(v, value)) return;
    value = v;
    for (const l of [...listeners]) l();
  };
  s.subscribe = (l) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  return s;
}

/** A signal's value in a component, which draws again when it changes. */
export function useValue<T>(s: Signal<T>): T {
  return useSyncExternalStore(s.subscribe, s, s);
}
