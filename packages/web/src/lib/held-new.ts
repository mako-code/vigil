/**
 * New rows never move a list under its reader: while the list's top is scrolled away, or
 * the pointer or the focus is in its rows, rows newer than any shown wait, and the list says how many ("3 new runs");
 * one press brings them in and its top into view. At the top, untouched, they arrive at once. The first rows, and a
 * list not yet scrolled to (its top below the view), are never held. A row already shown keeps its place.
 *
 * `list` is newest first; `key` names a row, `ts` says when it began (what makes it new).
 *
 *   const held = useHeldNew(runs, { key: (r) => r.id, ts: (r) => r.start_ts });
 *   <div ref={held.top} />{held.fresh.length ? <Button onClick={held.release}>…</Button> : null}
 *   <ul {...held.rows}>{held.shown.map(…)}</ul>
 */
import { useEffect, useRef, useState, type FocusEvent } from 'react';

export function useHeldNew<T>(list: T[], o: { key: (x: T) => string; ts: (x: T) => number }) {
  const top = useRef<HTMLElement>(null);
  const [away, setAway] = useState(false);
  const [inside, setInside] = useState(false);
  useEffect(() => {
    const el = top.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    // away: out of view above (scrolled past), not below (not reached yet)
    const io = new IntersectionObserver(([e]) => setAway(!e!.isIntersecting && e!.boundingClientRect.top < (e!.rootBounds?.top ?? 0)));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // what the reader has been shown, and the newest beginning among it (0: nothing shown yet)
  const seen = useRef(new Set<string>());
  const newest = useRef(0);
  const hold = (away || inside) && newest.current > 0;
  const fresh = hold ? list.filter((x) => !seen.current.has(o.key(x)) && o.ts(x) > newest.current) : [];
  const shown = fresh.length ? list.filter((x) => !fresh.includes(x)) : list;
  useEffect(() => {
    for (const x of shown) seen.current.add(o.key(x));
    if (shown[0]) newest.current = Math.max(newest.current, o.ts(shown[0]));
  });
  /** where the pointer and the focus are: the rows' own handlers */
  const rows = {
    onPointerEnter: () => setInside(true),
    onPointerLeave: () => setInside(false),
    onFocus: () => setInside(true),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false);
    },
  };
  /** the waiting rows join the list, and the list's top comes into view */
  const release = () => {
    setInside(false);
    setAway(false);
    top.current?.scrollIntoView({ block: 'nearest' });
  };
  return { top, shown, fresh, rows, release };
}
