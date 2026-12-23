/**
 * Drafts: what a person has typed and not yet saved. Three rules hold for every one of them.
 *
 *   - A draft stays until it is saved or discarded. The record under it is read again every few seconds; a read
 *     that brings nothing new changes nothing, a change to what the person did not touch is taken in quietly, and a
 *     change to what they did touch is never written over their words: the draft says it is in conflict and the
 *     save bar asks "Keep mine" or "Take theirs" (`draft-state`, `useTextDraft`, ConfigForm's `useDraft`).
 *   - What was sent becomes the base: a save runs in `saving()`, which tells every draft what it holds as it starts, so
 *     words typed while it is under way stay a draft over what was saved, never a conflict with it.
 *   - Leaving with a draft asks first: every draft that can be lost registers here (`useTrackDraft`; `SaveBar` and
 *     `useDraft` do it themselves), the router asks `mayLeave()` before a page change, and a reload or a closed tab
 *     gets the browser's own question (`beforeunload`). The question is one dialog ("Leave without saving?"),
 *     `components/LeaveGuard.tsx`, mounted once in the shell.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { send, stableText, takeIn, type DraftState } from './draft-state';
import { signal, useValue } from './signal';

export { stableText, takeIn, type DraftState };

// ---------------------------------------------------------------- the open drafts

/** each mounted draft's dirtiness, by its owner, and what is typed in it as text */
const open = new Map<object, { dirty: boolean; words?: () => string; codes?: boolean }>();
/** counts up when a draft starts, ends or changes its dirtiness */
const draftsVersion = signal(0);

/**
 * Count `dirty` as an unsaved draft while the calling component lives; `words` is what is typed in it, to copy. `codes`:
 * it is recovery codes on screen, shown this once, and the question says so.
 */
export function useTrackDraft(dirty: boolean, words?: () => string, codes = false) {
  const owner = useMemo(() => ({}), []);
  const latest = useRef(words);
  latest.current = words;
  useEffect(() => {
    if (open.get(owner)?.dirty === dirty) return;
    open.set(owner, { dirty, words: () => latest.current?.() ?? '', codes });
    draftsVersion.set((n) => n + 1);
  }, [owner, dirty, codes]);
  useEffect(
    () => () => {
      open.delete(owner);
      draftsVersion.set((n) => n + 1);
    },
    [owner],
  );
}

// ---------------------------------------------------------------- a save under way

const senders = new Set<() => void>();
/** `onSend` is called as a save starts, while the calling component lives (each draft hook has one) */
export function useOnSend(onSend: () => void) {
  const latest = useRef(onSend);
  latest.current = onSend;
  useEffect(() => {
    const it = () => latest.current();
    senders.add(it);
    return () => void senders.delete(it);
  }, []);
}
/** Run a save: every draft first notes what it holds, which is what the save sends. */
export function saving<T>(save: () => Promise<T>): Promise<T> {
  for (const it of senders) it();
  return save();
}

/** some draft on the page is not saved */
export const anyDirty = () => [...open.values()].some((x) => x.dirty);
const dirtyCount = () => [...open.values()].filter((x) => x.dirty).length;
/**
 * Everything typed on the page and not saved, as text (a page whose resource is gone offers it to copy), in a component
 * that draws again as drafts come and go.
 */
export function useDraftWords(): string {
  useValue(draftsVersion);
  return [...open.values()]
    .filter((x) => x.dirty)
    .map((x) => x.words?.())
    .filter(Boolean)
    .join('\n\n');
}

// ---------------------------------------------------------------- the question

interface LeaveAsk {
  count: number;
  /** recovery codes on screen would go */
  codes: boolean;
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
      codes: [...open.values()].some((x) => x.dirty && x.codes),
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
/** The person said to leave (`mayLeave`) and the page goes for good (a sign-out): nothing asks a second time. */
export const force = () => void (forced = true);

window.addEventListener('beforeunload', (e) => {
  if (forced || !anyDirty()) return;
  e.preventDefault();
  // older engines want a string here before they ask
  e.returnValue = '';
});

// ---------------------------------------------------------------- a text draft (an editor's file, an env)

/**
 * A draft of a value kept as text (`saved`, undefined while it loads): follows the saved text while untouched, and
 * says it is in conflict when the saved text changes under the person's own change.
 */
export function useValueDraft<V>(saved: string | undefined, parse: (s: string) => V, text: (v: V) => string, o: { track?: boolean } = {}) {
  const norm = (s: string | undefined) => text(parse(s ?? ''));
  const [value, setValue] = useState<V>(() => parse(saved ?? ''));
  const savedText = useMemo(() => norm(saved), [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  // the text the draft stands over, as a record of one field (lib/draft-state)
  const [st, setSt] = useState<DraftState<{ text: string }>>(() => {
    const at = { text: savedText };
    return { key: at.text, base: at, draft: at, conflict: [] };
  });
  // a new read of the saved text, taken in before this draw shows anything (React draws again at once)
  const mine = text(value);
  let now = { ...st, draft: { text: mine } };
  const read = saved === undefined ? st.key! : savedText;
  let shown = value;
  if (read !== st.key) {
    now = takeIn(now, { text: read }, read);
    setSt(now);
    if (now.draft.text !== mine) {
      shown = parse(saved!);
      setValue(() => shown);
    }
  }
  useOnSend(() => setSt((s) => send({ ...s, draft: { text: mine } })));
  const dirty = now.draft.text !== savedText;
  useTrackDraft(o.track !== false && dirty, () => now.draft.text);
  const reset = () => {
    const at = { text: savedText };
    setSt({ key: at.text, base: at, draft: at, conflict: [] });
    setValue(() => parse(saved ?? ''));
  };
  const keepMine = () => setSt((s) => ({ ...s, conflict: [] }));
  const conflict = dirty && now.conflict.length > 0;
  return {
    value: shown,
    set: (v: V) => setValue(() => v),
    dirty,
    conflict,
    keepMine,
    takeTheirs: reset,
    reset,
    /** the conflict as the save bar takes it (`<SaveBar conflict={…}>`) */
    conflictBar: conflict ? { keep: keepMine, take: reset } : undefined,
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
