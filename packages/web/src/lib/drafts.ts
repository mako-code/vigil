/**
 * Drafts: what a person has typed and not yet saved. Two rules hold for every one of them.
 *
 *   - A draft stays until it is saved or discarded. The record under it is read again every few seconds; a read
 *     that brings nothing new changes nothing, a change to what the person did not touch is taken in quietly, and a
 *     change to what they did touch is never written over their words: the draft says it is in conflict and the
 *     save bar asks "Keep mine" or "Take theirs" (`mergeSaved`, `useTextDraft`, ConfigForm's `useDraft`).
 *   - Leaving with a draft asks first: every draft that can be lost registers here (`useTrackDraft`; `SaveBar` and
 *     `useDraft` do it themselves), the router asks `mayLeave()` before a page change, and a reload or a closed tab
 *     gets the browser's own question (`beforeunload`). The question is one dialog ("Leave without saving?"),
 *     `components/LeaveGuard.tsx`, mounted once in the shell.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { signal } from './signal';

// ---------------------------------------------------------------- the open drafts

/** each mounted draft's dirtiness, by its owner */
const open = new Map<object, boolean>();
/** counts up when a draft starts, ends or changes its dirtiness */
const draftsVersion = signal(0);

/** Count `dirty` as an unsaved draft while the calling component lives. */
export function useTrackDraft(dirty: boolean) {
  const owner = useMemo(() => ({}), []);
  useEffect(() => {
    if (open.get(owner) === dirty) return;
    open.set(owner, dirty);
    draftsVersion.set((n) => n + 1);
  }, [owner, dirty]);
  useEffect(
    () => () => {
      open.delete(owner);
      draftsVersion.set((n) => n + 1);
    },
    [owner],
  );
}

/** some draft on the page is not saved */
export const anyDirty = () => [...open.values()].some(Boolean);
const dirtyCount = () => [...open.values()].filter(Boolean).length;

// ---------------------------------------------------------------- the question

interface LeaveAsk {
  count: number;
  answer: (leave: boolean) => void;
}
/** the question on screen now (LeaveGuard draws it) */
export const asking = signal<LeaveAsk | null>(null);

let waiting: Promise<boolean> | null = null;
/** Ask before leaving a page with unsaved drafts: true to leave (nothing unsaved, or the person said so). */
export function mayLeave(): Promise<boolean> {
  if (!anyDirty()) return Promise.resolve(true);
  if (waiting) return waiting;
  waiting = new Promise<boolean>((resolve) => {
    asking.set({
      count: dirtyCount(),
      answer: (leave) => {
        asking.set(null);
        waiting = null;
        resolve(leave);
      },
    });
  });
  return waiting;
}

let forced = false;
export const isForced = () => forced;

window.addEventListener('beforeunload', (e) => {
  if (!anyDirty()) return;
  e.preventDefault();
  // older engines want a string here before they ask
  e.returnValue = '';
});

// ---------------------------------------------------------------- merging a record read again into a draft

/**
 * A value as text with every object's keys in order, so two configs that differ only in the order of their keys (a
 * draft built in another order than Core answers) are the same config.
 */
export const stableText = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x as object)
            .sort()
            .map((k) => [k, (x as Record<string, unknown>)[k]]),
        )
      : x,
  );
const same = (a: unknown, b: unknown) => stableText(a) === stableText(b);

/**
 * A record read again under a draft: which fields to take in (nobody here changed them) and which conflict (both
 * changed them, differently). `base` is what the draft started from, `draft` what the person has, `next` what was read.
 */
export function mergeSaved(base: Record<string, unknown>, draft: Record<string, unknown>, next: Record<string, unknown>) {
  const take: string[] = [];
  const conflicts: string[] = [];
  for (const k of new Set([...Object.keys(base), ...Object.keys(next), ...Object.keys(draft)])) {
    if (same(next[k], base[k])) continue; // nobody else changed it
    if (same(draft[k], base[k]))
      take.push(k); // only they changed it: take it
    else if (!same(draft[k], next[k])) conflicts.push(k); // both changed it, differently
  }
  return { take, conflicts };
}

// ---------------------------------------------------------------- a text draft (an editor's file, an env)

/**
 * A draft of a value kept as text (`saved`, undefined while it loads): follows the saved text while untouched, and
 * says it is in conflict when the saved text changes under the person's own change.
 */
export function useValueDraft<V>(saved: string | undefined, parse: (s: string) => V, text: (v: V) => string, o: { track?: boolean } = {}) {
  const norm = (s: string | undefined) => text(parse(s ?? ''));
  const [value, setValue] = useState<V>(() => parse(saved ?? ''));
  // the saved text the draft started from (or last took in)
  const base = useRef(norm(saved));
  const [conflict, setConflict] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    if (saved === undefined) return;
    const now = norm(saved);
    if (now === base.current) return; // the same text read again
    const mine = text(value);
    if (mine === base.current)
      setValue(parse(saved)); // untouched: follow it
    else if (mine === now)
      setConflict(false); // saved as written (here or elsewhere)
    else setConflict(true);
    base.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const dirty = text(value) !== norm(saved);
  useTrackDraft(o.track !== false && dirty);
  const reset = () => {
    setConflict(false);
    base.current = norm(saved);
    setValue(parse(saved ?? ''));
  };
  const keepMine = () => setConflict(false);
  return {
    value,
    set: (v: V) => setValue(() => v),
    dirty,
    conflict: conflict && dirty,
    keepMine,
    takeTheirs: reset,
    reset,
    /** the conflict as the save bar takes it (`<SaveBar conflict={…}>`) */
    conflictBar: conflict && dirty ? { keep: keepMine, take: reset } : undefined,
  };
}

/** A text draft (`useValueDraft` over plain text). */
export function useTextDraft(saved: string | undefined, o: { track?: boolean } = {}) {
  return useValueDraft<string>(
    saved,
    (s) => s,
    (s) => s,
    o,
  );
}
