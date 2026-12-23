/**
 * Where the scalars of a YAML text stand, for writing a secret's value into one so that YAML reads it back as it is
 * (text.ts interpolateForCompose; the agent has the same in Go, internal/text/yaml.go). Not a parser: it follows
 * quotes, block scalars, flow collections and indentation, and never judges whether the text is valid.
 */
/** A place in the text: a key under the ones around it ('' for an item of a list). */
export interface YamlPlace {
  up?: YamlPlace;
  name: string;
  /** where else what stands here is used: the places of the aliases (`*name`) of its anchor */
  uses?: YamlPlace[];
}
export interface YamlScalar {
  /** the first character and the one after the last (a quoted one's quotes included) */
  start: number;
  end: number;
  /** `block`: the lines under a `|` or `>`; `other`: a comment, a tag, an anchor or an alias */
  style: 'plain' | 'single' | 'double' | 'block' | 'comment' | 'other';
  /** a mapping's key */
  key: boolean;
  /** what a key maps to (an item of a list is not) */
  value: boolean;
  /** inside `[…]` or `{…}` */
  flow: boolean;
  /** the key it stands at (for a key: the one around it) */
  at: YamlPlace;
  /** a `>` block, whose lines are joined */
  folded?: boolean;
  /** a block that says how far it is indented (`|2`) */
  indented?: boolean;
}

const BLOCK_HEADER = /[|>][-+0-9]*(?=[ \t]*(?:[ \t]#[^\n]*)?\r?(?:\n|$))/y;

export function yamlScalars(t: string): YamlScalar[] {
  const out: YamlScalar[] = [];
  const n = t.length;
  const gap = (i: number) => i >= n || t[i] === ' ' || t[i] === '\t' || t[i] === '\n' || t[i] === '\r';
  const isFlow = (i: number) => i < n && ',[]{}'.includes(t[i]!);
  const lineEnd = (i: number) => {
    const e = t.indexOf('\n', i);
    return e < 0 ? n : e;
  };
  /** the next line from `i` on that is not blank: where it starts, and its first character */
  const nextLine = (i: number) => {
    for (let at = i; at < n; at = lineEnd(at) + 1) {
      let c = at;
      while (t[c] === ' ') c++;
      let d = c;
      while (d < n && t[d] !== '\n' && gap(d)) d++;
      if (d < n && t[d] !== '\n') return { at, first: c };
    }
    return undefined;
  };
  // (a byte order mark is no part of the first key)
  let i = t[0] === '\ufeff' ? 1 : 0;
  let line = i;
  let depth = 0;
  /** the column of the key or the dash whose value comes next */
  let parent = -1;
  /** the column of the tag or anchor before the scalar that comes next */
  let props = -1;
  /** after a key's colon */
  let value = false;
  /** the keys and list items above this place, each with its column; and for each open flow collection its own place and
   * the one it is at. Never copied for a scalar: the time this takes grows with the text, however deep it is */
  let keys: { column: number; at: YamlPlace; item: boolean }[] = [];
  const flows: { self: YamlPlace; at: YamlPlace }[] = [];
  const root: YamlPlace = { name: '' };
  const here = () => (depth ? flows[depth - 1]!.at : (keys.at(-1)?.at ?? root));
  const anchors = new Map<string, YamlPlace>();
  /** an anchor on this line whose node has not come yet */
  let anchor: { name: string; line: number } | undefined;
  const push = (start: number, end: number, style: YamlScalar['style'], more: Partial<YamlScalar> = {}) => {
    out.push({ start, end, style, key: false, value, at: here(), flow: depth > 0, ...more });
  };
  while (i < n) {
    const c = t[i]!;
    if (c === '\n') {
      line = ++i;
      props = -1;
      continue;
    }
    if (gap(i)) {
      i++;
      continue;
    }
    if (c === '#' && (i === line || gap(i - 1))) {
      const end = lineEnd(i);
      push(i, end, 'comment');
      i = end;
      continue;
    }
    if (i === line && !depth && (c === '%' || ((t.startsWith('---', i) || t.startsWith('...', i)) && gap(i + 3)))) {
      i = c === '%' ? lineEnd(i) : i + 3;
      parent = -1;
      keys = [];
      continue;
    }
    if (!depth && (c === '-' || c === '?') && gap(i + 1)) {
      parent = i - line;
      if (c === '-') {
        for (let k = keys.at(-1); k && (k.column > parent || (k.item && k.column === parent)); k = keys.at(-1)) keys.pop();
        keys.push({ column: parent, at: { up: here(), name: '' }, item: true });
      }
      value = false;
      i++;
      continue;
    }
    const last = out.at(-1);
    if (
      c === ':' &&
      (gap(i + 1) || (depth && (isFlow(i + 1) || (last?.end === i && (last.style === 'double' || last.style === 'single')))))
    ) {
      value = true;
      i++;
      continue;
    }
    if (depth ? isFlow(i) : c === '[' || c === '{') {
      const self = here();
      props = -1;
      if (c === '[' || c === '{') flows.push({ self, at: { up: self, name: '' } });
      else if (c !== ',') flows.pop();
      else flows[depth - 1]!.at = { up: flows[depth - 1]!.self, name: '' };
      depth = flows.length;
      value = false;
      i++;
      continue;
    }
    const start = i;
    if (c === '&' || c === '*' || c === '!') {
      while (!gap(i) && !(depth && isFlow(i))) i++;
      push(start, i, 'other');
      const name = t.slice(start + 1, i);
      if (c === '&') {
        anchors.set(name, here());
        anchor = { name, line };
      } else if (c === '*') {
        const node = anchors.get(name);
        let use = here();
        // what is merged stands where the "<<" does, one of a list of them too
        if (!use.name && use.up?.name === '<<') use = use.up;
        if (use.name === '<<') use = use.up!;
        if (node && node !== use) (node.uses ??= []).push(use);
      }
      if (props < 0) props = start - line;
      continue;
    }
    BLOCK_HEADER.lastIndex = i;
    const header = depth ? null : BLOCK_HEADER.exec(t);
    if (header) {
      const eol = lineEnd(i);
      const comment = t.slice(i, eol).indexOf('#');
      if (comment >= 0) push(i + comment, eol, 'comment');
      const digit = /[1-9]/.exec(header[0])?.[0];
      const first = nextLine(eol + 1);
      const indent = digit ? Math.max(parent, 0) + Number(digit) : first ? first.first - first.at : 0;
      let end = Math.min(eol + 1, n);
      if (indent > parent)
        for (let l = nextLine(end); l && l.first - l.at >= indent; l = nextLine(end)) end = Math.min(lineEnd(l.at) + 1, n);
      if (end > eol + 1) push(eol + 1, end, 'block', { folded: c === '>', indented: !!digit });
      value = false;
      i = line = end;
      props = -1;
      continue;
    }
    let style: YamlScalar['style'] = 'plain';
    /** where the line the scalar starts on begins: a key is on it */
    const from = line;
    let several = false;
    if (c === '"' || c === "'") {
      style = c === '"' ? 'double' : 'single';
      for (i++; i < n; i++) {
        if (c === '"' && t[i] === '\\') i++;
        else if (t[i] === c) {
          if (c === "'" && t[i + 1] === "'") i++;
          else break;
        }
      }
      several = t.slice(start, i).includes('\n');
      if (i >= n) style = 'other';
      i = Math.min(i + 1, n);
    } else {
      for (; i < n; i++) {
        if (t[i] === ':' && (gap(i + 1) || (depth && isFlow(i + 1)))) break;
        if (t[i] === '#' && gap(i - 1)) break;
        if (depth && isFlow(i)) break;
        if (t[i] === '\n') {
          const l = nextLine(i + 1);
          let k = l?.first ?? n;
          while (gap(k) && k < n) k++;
          if (!l || t[k] === '#' || (!depth && l.first - l.at <= parent)) break;
          i = k - 1;
          several = true;
        }
      }
      while (i > start + 1 && gap(i - 1)) i--;
    }
    const end = i;
    if (several) line = start + t.slice(start, end).lastIndexOf('\n') + 1;
    let k = end;
    while (t[k] === ' ' || t[k] === '\t') k++;
    const key = t[k] === ':' && (gap(k + 1) || (depth > 0 && (style !== 'plain' || isFlow(k + 1))));
    push(start, end, style, { key, value: value && !key });
    value = false;
    if (key) {
      const name = style === 'plain' ? t.slice(start, end) : t.slice(start + 1, end - 1);
      // (an anchor before a key is the key's own)
      if (props >= 0 && anchor?.line === from) anchors.delete(anchor.name);
      if (depth) flows[depth - 1]!.at = { up: flows[depth - 1]!.self, name };
      else {
        parent = props >= 0 ? props : start - from;
        while (keys.length && keys.at(-1)!.column >= parent) keys.pop();
        keys.push({ column: parent, at: { up: here(), name }, item: false });
      }
    }
    props = -1;
  }
  return out;
}
