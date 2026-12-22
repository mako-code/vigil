/**
 * Where the scalars of a YAML text stand, for writing a secret's value into one so that YAML reads it back as it is
 * (text.ts interpolateForCompose; the agent has the same in Go, internal/text/yaml.go). Not a parser: it follows
 * quotes, block scalars, flow collections and indentation, and never judges whether the text is valid.
 */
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
  /** a service's command written as one string, which compose splits into words itself */
  command: boolean;
  /** the value of a variable or a label: always text, where a swarm refuses a bare `true` */
  text: boolean;
  /** a `>` block, whose lines are joined */
  folded?: boolean;
  /** a block that says how far it is indented (`|2`) */
  indented?: boolean;
}

/** `services.<name>.command` (or `entrypoint`), and the command of a hook of the service. */
const isCommand = (path: string[]) =>
  path[0] === 'services' &&
  (path.at(-1) === 'command' || path.at(-1) === 'entrypoint') &&
  (path.length === 3 || ['post_start', 'pre_stop'].includes(path[2]!));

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
  let i = 0;
  let line = 0;
  let depth = 0;
  /** the column of the key or the dash whose value comes next */
  let parent = -1;
  /** the column of the tag or anchor before the scalar that comes next */
  let props = -1;
  /** after a key's colon */
  let value = false;
  /** the keys above this place, each with its column; and the key each open flow collection is at ('' in a list) */
  let keys: { column: number; name: string }[] = [];
  const flows: string[] = [];
  const push = (start: number, end: number, style: YamlScalar['style'], more: Partial<YamlScalar> = {}) => {
    const path = value && !more.key ? [...keys.map((k) => k.name), ...flows] : [];
    const text = path.at(-2) === 'environment' || path.at(-2) === 'labels';
    out.push({ start, end, style, key: false, value, command: isCommand(path), text, flow: depth > 0, ...more });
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
      if (c === '[' || c === '{') flows.push('');
      else if (c !== ',') flows.pop();
      else flows[flows.length - 1] = '';
      depth = flows.length;
      value = false;
      i++;
      continue;
    }
    const start = i;
    if (c === '&' || c === '*' || c === '!') {
      while (!gap(i) && !(depth && isFlow(i))) i++;
      push(start, i, 'other');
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
    if (c === '"' || c === "'") {
      style = c === '"' ? 'double' : 'single';
      for (i++; i < n; i++) {
        if (c === '"' && t[i] === '\\') i++;
        else if (t[i] === c) {
          if (c === "'" && t[i + 1] === "'") i++;
          else break;
        }
      }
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
        }
      }
      while (i > start + 1 && gap(i - 1)) i--;
    }
    const end = i;
    line = t.lastIndexOf('\n', end - 1) + 1;
    let k = end;
    while (t[k] === ' ' || t[k] === '\t') k++;
    const key = t[k] === ':' && (gap(k + 1) || (depth > 0 && (style !== 'plain' || isFlow(k + 1))));
    push(start, end, style, { key, value: value && !key });
    value = false;
    if (key) {
      const name = style === 'plain' ? t.slice(start, end) : t.slice(start + 1, end - 1);
      if (depth) flows[depth - 1] = name;
      else {
        parent = props >= 0 ? props : start - from;
        keys = [...keys.filter((k) => k.column < parent), { column: parent, name }];
      }
    }
    props = -1;
  }
  return out;
}
