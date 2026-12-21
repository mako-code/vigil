/**
 * Where an address is cut: its head (the scheme, the host and the path up to its last two segments) and its tail (the
 * last two segments: on a git webhook the id and the action, which tell one address from the next). The two joined are
 * the address again. An address without two segments after its host keeps its whole path in the tail.
 */
export function splitAddress(url: string): [string, string] {
  const start = url.indexOf('//') >= 0 ? url.indexOf('/', url.indexOf('//') + 2) : url.indexOf('/');
  if (start < 0) return [url, ''];
  const end = url.search(/[?#]/) >= 0 ? url.search(/[?#]/) : url.length;
  const path = url.slice(start, end).replace(/\/+$/, '');
  const cuts = [...path.matchAll(/\//g)].map((m) => start + m.index);
  const at = cuts.length > 2 ? cuts[cuts.length - 2] : start;
  return [url.slice(0, at), url.slice(at)];
}
