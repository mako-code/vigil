/**
 * An env file (`.env`) as compose reads it, and a value as a line compose reads back to exactly that value.
 *
 * For what comes from another tool or a blueprint's map, where the value is what counts. The text of an app Vigil holds
 * is compose's to read at the deploy, never this file's: `parseEnv` (text.ts) reads the lists people type.
 *
 * Compose's rules (compose-go's dotenv): `KEY=value` or `KEY: value`, `export ` before it; an unquoted value ends at its
 * line's end or at ` #`, and loses the white space around it; `'…'` is literal and `"…"` takes escapes, both over
 * several lines; `$NAME` and `${NAME:-default}` are filled in from the lines above, except inside `'…'`; after a closing
 * quote the next statement begins. Pure.
 */
import { hasSecretRef } from './text.ts';

const SPACE = new Set([' ', '\t', '\v', '\f', '\r', '\u0085', '\u00a0']);
const trimStart = (s: string) => {
  let i = 0;
  while (SPACE.has(s[i]!)) i++;
  return s.slice(i);
};
const trimEnd = (s: string) => {
  let i = s.length;
  while (i > 0 && (SPACE.has(s[i - 1]!) || s[i - 1] === '\n')) i--;
  return s.slice(0, i);
};

interface Statement {
  key: string;
  /** its text, quotes and escapes read; undefined for a name alone (taken from the environment of who runs compose) */
  text?: string;
  /** whether `$NAME` in it is filled in */
  expands: boolean;
}

/** `\n`, `\t`, `\"`… inside double quotes (`\$` is a plain `$`, as `$$` is); an escape compose does not know stays as written. */
const unescape = (s: string) =>
  s.replace(/\\(?:[abcfnrtv$"\\]|0\d{0,3})/g, (m) => {
    const c = m[1]!;
    if (c === '$') return '$$';
    if (c === 'c') return m;
    if (c === '0') return m.length > 2 ? String.fromCharCode(parseInt(m.slice(2), 8) || 0) : m;
    return { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', '\\': '\\' }[c] ?? m;
  });

/** The statements of an env file; `bad`: the place (a name, or a line) of one compose does not read. */
function* statements(text: string): Generator<Statement | { bad: string }> {
  const src = text.replace(/^\ufeff/, '');
  let i = 0;
  const line = () => src.slice(0, i).split('\n').length;
  const eol = () => {
    const n = src.indexOf('\n', i);
    return n < 0 ? src.length : n;
  };
  while (i < src.length) {
    if (SPACE.has(src[i]!) || src[i] === '\n') {
      i++;
      continue;
    }
    if (src[i] === '#') {
      i = eol();
      continue;
    }
    const exported = /^export[ \t]+/.exec(src.slice(i, i + 64));
    if (exported) i += exported[0].length;
    const end = eol();
    const head = src.slice(i, end);
    const at = head.search(/[=:]/);
    const key = trimEnd(at < 0 ? head : head.slice(0, at));
    if (!/^[\p{L}\p{N}_.\-[\]]+$/u.test(key)) {
      yield { bad: `line ${line()}` };
      i = end + 1;
      continue;
    }
    if (at < 0) {
      yield { key, expands: false };
      i = end + 1;
      continue;
    }
    i += at + 1;
    while (SPACE.has(src[i]!)) i++;
    const q = src[i];
    if (q !== '"' && q !== "'") {
      const stop = eol();
      yield { key, text: trimEnd(src.slice(i, stop).split(' #')[0]!), expands: true };
      i = stop + 1;
      continue;
    }
    // to the quote that ends it: a backslash keeps the next character from doing so
    let out = '';
    let j = i + 1;
    while (j < src.length && src[j] !== q) {
      if (src[j] === '\\' && src[j + 1] === q) out += src[++j]!;
      else if (src[j] === '\\' && j + 1 < src.length) out += src[j]! + src[++j]!;
      else out += src[j]!;
      j++;
    }
    if (j >= src.length) {
      yield { bad: key };
      return;
    }
    yield { key, text: q === '"' ? unescape(out) : out, expands: q === '"' };
    i = j + 1;
  }
}

const VARIABLE = /\$(?:(\$)|([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*))/g;
/** `$NAME`, `${NAME}`, `${NAME:-default}` and the like filled in; undefined when it names one nobody gave (or does not read). */
export function expandComposeText(text: string, known: ReadonlyMap<string, string>): string | undefined {
  let out = '';
  let from = 0;
  VARIABLE.lastIndex = 0;
  for (let m = VARIABLE.exec(text); m; m = VARIABLE.exec(text)) {
    out += text.slice(from, m.index);
    from = m.index + m[0].length;
    if (m[1]) out += '$';
    else if (m[2]) {
      const v = known.get(m[2]);
      if (v === undefined) return undefined;
      out += v;
    } else {
      // to the brace that ends it, past those of a default (`${A:-${B}}`)
      let depth = 1;
      let j = from;
      for (; j < text.length && depth; j++) depth += text[j] === '}' ? -1 : text.startsWith('${', j) ? 1 : 0;
      if (depth) return undefined;
      const rest = text.slice(from, j - 1);
      from = j;
      const op = /^:?[-+?]/.exec(rest)?.[0] ?? '';
      if (rest && !op) return undefined;
      const v = known.get(m[3]!);
      const given = v !== undefined && !(op[0] === ':' && v === '');
      const word = expandComposeText(rest.slice(op.length), known);
      if (op.endsWith('+')) {
        // whether it is set decides here: one nobody gave may be set where the tool ran
        if (v === undefined || word === undefined) return undefined;
        out += given ? word : '';
      } else if (given) out += v;
      else if (op.endsWith('-') && word !== undefined) out += word;
      else return undefined;
    }
    VARIABLE.lastIndex = from;
  }
  out += text.slice(from);
  // `${` with no name in it is a file compose refuses
  return /\$\{/.test(text.replace(VARIABLE, '')) ? undefined : out;
}

export interface ComposeEnv {
  /** what each name holds, the last one of a name (in the order they first stand) */
  values: Map<string, string>;
  /** the names (or `line 3`) whose value cannot be told: a variable nobody gave, a line compose does not read */
  unread: string[];
}
/**
 * The values env files give a container, read one after another as compose layers them (a later one wins, and may name
 * what an earlier one set). A value that holds a reference to a secret of Vigil's stays as written.
 */
export function readComposeEnv(texts: string[], known: ReadonlyMap<string, string> = new Map()): ComposeEnv {
  const all = new Map(known);
  const values = new Map<string, string>();
  const unread = new Set<string>();
  for (const text of texts)
    for (const s of statements(text)) {
      if ('bad' in s) {
        unread.add(s.bad);
        continue;
      }
      const v = s.text === undefined ? undefined : !s.expands || hasSecretRef(s.text) ? s.text : expandComposeText(s.text, all);
      if (v === undefined) {
        unread.add(s.key);
        values.delete(s.key);
        all.delete(s.key);
        continue;
      }
      unread.delete(s.key);
      values.set(s.key, v);
      all.set(s.key, v);
    }
  return { values, unread: [...unread] };
}

/**
 * `KEY=value` as one line compose reads back to this value, its `$NAME` filled in by compose as on any line: as it is
 * where that says it, in double quotes (with `\n` for a line end) where it would be cut or lose its own quotes or spaces.
 */
export function composeEnvLine(key: string, value: string): string {
  const same = !/[\n\r]/.test(value) && !/^['"]/.test(value) && !value.includes(' #') && trimStart(trimEnd(value)) === value;
  if (same) return `${key}=${value}`;
  const inside = value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
  return `${key}="${inside}"`;
}
/** The name and value of a line composeEnvLine wrote (`$NAME` as written); undefined for any other line. */
export function readComposeEnvLine(line: string): { key: string; value: string } | undefined {
  const [s, more] = [...statements(line)];
  if (!s || more || 'bad' in s || s.text === undefined) return undefined;
  return composeEnvLine(s.key, s.text) === line ? { key: s.key, value: s.text } : undefined;
}

/**
 * `KEY=<reference>` as an env file line for a secret of this value, or undefined when no line can hold it: a secret
 * stands in a line as it is, so one with a line break has none, nor one with a single quote beside what needs quoting.
 */
export function secretEnvLine(key: string, ref: string, value: string): string | undefined {
  if (/[\n\r]/.test(value)) return undefined;
  if (composeEnvLine(key, value) === `${key}=${value}` && !/['"\\]/.test(value)) return `${key}=${ref}`;
  return /'|\\$/.test(value) ? undefined : `${key}='${ref}'`;
}
