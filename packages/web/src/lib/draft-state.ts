/**
 * A draft over a saved record, without React (lib/drafts and ConfigForm hold one each). One rule for every editor and
 * form: what was sent becomes the base. A save takes the draft as it is at that moment (`sent`); when the record comes
 * back holding just that, it is ours, and words typed meanwhile stay a draft over it. Only a value that is neither what
 * the draft started from nor what was sent was saved by someone else.
 */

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

type Fields = Record<string, unknown>;

/**
 * A record read again under a draft: which fields to take in (nobody here changed them) and which conflict (both
 * changed them, differently). `base` is what the draft started from, `draft` what the person has, `next` what was read,
 * `sent` what the last save sent.
 */
function mergeSaved(base: Fields, draft: Fields, next: Fields, sent?: Fields) {
  const take: string[] = [];
  const conflicts: string[] = [];
  for (const k of new Set([...Object.keys(base), ...Object.keys(next), ...Object.keys(draft)])) {
    if (same(next[k], base[k])) continue; // nobody else changed it
    if (same(draft[k], base[k]))
      take.push(k); // only they changed it: take it
    else if (!same(draft[k], next[k]) && !(sent && k in sent && same(sent[k], next[k]))) conflicts.push(k); // both changed it, differently
  }
  return { take, conflicts };
}

export interface DraftState<T> {
  /** the saved record this state has taken in, as text (a read of the same record is no change) */
  key: string | undefined;
  /** the saved record the draft started from (or last took in) */
  base: Fields | undefined;
  draft: T;
  conflict: string[];
  /** the draft as the last save sent it */
  sent?: Fields;
}

const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

/** The draft as it stands once `saved` (a new read of the saved record) is taken in. */
export function takeIn<T extends Record<string, any>>(st: DraftState<T>, saved: T, key: string): DraftState<T> {
  const next = clone(saved) as Fields;
  if (!st.base) return { key, base: next, draft: clone(saved), conflict: [] };
  const cur = st.draft as Fields;
  const { take, conflicts } = mergeSaved(st.base, cur, next, st.sent);
  const draft = { ...cur };
  for (const k of take) draft[k] = clone(next[k]);
  const mine = (k: string) => !!st.sent && k in st.sent && same(st.sent[k], next[k]);
  // a conflict ends when the two agree again (saved here, or the same words saved elsewhere)
  const conflict = [...new Set([...st.conflict, ...conflicts])].filter((k) => !same(cur[k], next[k]) && !mine(k));
  return { ...st, key, base: next, draft: draft as T, conflict };
}

/** The draft as a save starts: what it holds now is what is sent. */
export const send = <T extends Record<string, any>>(st: DraftState<T>): DraftState<T> => ({ ...st, sent: clone(st.draft) as Fields });
