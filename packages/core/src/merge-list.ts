/**
 * A list saved whole by somebody who edited a copy of it: what they changed in their copy (`was` to `next`) is made to
 * the list as it is now, so an item somebody else added, changed or removed meanwhile stays as that person left it.
 * `clash`: the first item both changed, or one of them removed; nothing is to be saved then.
 */
export function mergeList<T>(
  now: T[],
  was: T[],
  next: T[],
  o: { key: (x: T) => string; same: (a: T, b: T) => boolean },
): { list: T[] } | { clash: T } {
  const by = (xs: T[]) => new Map(xs.map((x) => [o.key(x), x]));
  const [nowBy, wasBy, nextBy] = [by(now), by(was), by(next)];
  const equal = (a: T | undefined, b: T | undefined) => a === b || (a !== undefined && b !== undefined && o.same(a, b));
  const list: T[] = [];
  for (const x of now) {
    const k = o.key(x);
    const mine = nextBy.get(k);
    // not touched in the copy, or not in it: as it is now
    if (equal(mine, wasBy.get(k))) list.push(x);
    else if (equal(x, wasBy.get(k)) || equal(x, mine)) mine !== undefined && list.push(mine);
    else return { clash: x };
  }
  for (const x of next) {
    const k = o.key(x);
    if (nowBy.has(k)) continue;
    const before = wasBy.get(k);
    if (before === undefined) list.push(x);
    else if (!equal(x, before)) return { clash: before };
  }
  return { list };
}

/** The same for a list of plain names (ids, tags): they come and go, and never clash. */
export function mergeNames(now: string[], was: string[], next: string[]): string[] {
  const gone = new Set(was.filter((x) => !next.includes(x)));
  return [...new Set([...now.filter((x) => !gone.has(x)), ...next.filter((x) => !was.includes(x))])];
}
