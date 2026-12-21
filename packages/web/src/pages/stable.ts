/**
 * Lists read again on a timer come back as new objects every time, so every row would look changed to whatever keeps
 * rows by identity (a memo, a row's hover and focus, a dialog's origin row). stableList hands back last time's object
 * for every item that has not changed, so only the rows that did change are new.
 *
 *   const keep = useMemo(() => stableList((i: Image) => i.id), []);
 *   const images = keep(read.value);
 */
export function stableList<T>(key: (x: T) => string | number) {
  let prev = new Map<string | number, { json: string; item: T }>();
  return (next: T[] | undefined): T[] | undefined => {
    if (!next) return undefined;
    const seen = new Map<string | number, { json: string; item: T }>();
    const out = next.map((x) => {
      const k = key(x);
      const json = JSON.stringify(x);
      const was = prev.get(k);
      const item = was && was.json === json ? was.item : x;
      seen.set(k, { json, item });
      return item;
    });
    prev = seen;
    return out;
  };
}
