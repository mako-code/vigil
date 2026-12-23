/**
 * The text of an environment (`KEY=value` lines) as rows to edit, and back. The text is the person's: a row nobody
 * changed is written back byte for byte, with the comments, blank lines and quotes round it, so an edit changes the
 * lines of the variables it is about and no other.
 *
 *   const doc = readEnv(text, 'compose');       doc.rows is what the editor shows
 *   writeEnv(withRows(doc, rows))               the text to save
 *
 * How the text is read is the deploy's business: `compose` is compose's own rules (`@vigil/shared/compose-env`: a quoted
 * value may span lines, ` #` starts a comment), `lines` one variable a line, as a sandbox and a swarm's `docker stack
 * deploy` take it. A value in a row is shown as it is written, quotes included. What is typed reaches the container as
 * it was typed, but for what compose fills in: `${NAME}`, and `$NAME` where the environment has a variable of that name.
 */
import { hasSecretRef } from '@vigil/shared';
import { readComposeEnv } from '@vigil/shared/compose-env';

export type EnvReader = 'compose' | 'lines';

/** a row's place in the text: what it was read from, and what stands round its key and value there */
interface Source {
  text: string;
  key: string;
  value: string;
  /** before the key (white space, `export `), between key and value, and after the value (a comment, a carriage return) */
  head: string;
  sep: string;
  tail: string;
}
export interface EnvRow {
  id: string;
  key: string;
  value: string;
  source?: Source;
}
export interface EnvDoc<R extends EnvRow = EnvRow> {
  reader: EnvReader;
  rows: R[];
  /** the text's pieces in order: what is no variable as written, and a row's place by its id */
  layout: (string | { row: string })[];
}

/** where the quote that opens `s` is closed (a backslash keeps the next character from doing it); -1: nowhere */
function closing(s: string): number {
  for (let i = 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === s[0]) return i;
  }
  return -1;
}
const quoted = (v: string) => v[0] === '"' || v[0] === "'";

/** the parts of one variable's text; undefined for a comment, a blank line, or more than one variable */
function split(text: string, reader: EnvReader): Source | undefined {
  if (!text.trim() || text.trimStart().startsWith('#')) return undefined;
  const m = /^(\s*(?:export[ \t]+)?)([^=:\s](?:[^=:]*[^=:\s])?)([ \t]*[=:][ \t]*)([\s\S]*)$/.exec(text);
  if (!m) {
    // a name alone, or a line nothing reads: shown, so it can be mended
    const key = text.trim();
    return { text, key, value: '', head: text.slice(0, text.indexOf(key)), sep: '', tail: '' };
  }
  let [, head, key, sep, rest] = m as unknown as [string, string, string, string, string];
  if (reader === 'lines') {
    const eq = text.indexOf('=');
    if (eq < 0) return undefined;
    key = text.slice(0, eq).trim();
    head = text.slice(0, text.indexOf(key));
    sep = text.slice(head.length + key.length, eq + 1);
    rest = text.slice(eq + 1);
    const value = rest.replace(/\r$/, '');
    return { text, key, value, head, sep, tail: rest.slice(value.length) };
  }
  let end: number;
  if (quoted(rest)) {
    end = closing(rest) + 1;
    if (!end) end = rest.length;
    // after a closing quote the next variable may begin: such a line is kept whole and not taken apart
    else if (!/^\s*(#[\s\S]*)?$/.test(rest.slice(end))) return undefined;
  } else {
    end = rest.split(/ #|\n/)[0]!.trimEnd().length;
  }
  return { text, key, value: rest.slice(0, end), head, sep, tail: rest.slice(end) };
}

const PROBE = 'VIGIL_ENV_END';
/** whether what `text` opens it also closes: a variable written after it is one of its own to compose */
const closed = (text: string) => readComposeEnv([`${text}\n${PROBE}=1`]).values.has(PROBE);

export function readEnv(text: string, reader: EnvReader, id: () => string): EnvDoc {
  const doc: EnvDoc = { reader, rows: [], layout: [] };
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let piece = lines[i]!;
    // a quoted value goes on until compose has read its end; one that never ends is its first line, to be mended there
    const quote = reader === 'compose' ? /^\s*[^#\s][^=:]*[=:][ \t]*(["'])/.exec(piece)?.[1] : undefined;
    if (quote && !closed(piece))
      for (let j = i + 1, whole = piece; j < lines.length; j++) {
        whole += `\n${lines[j]}`;
        if (!lines[j]!.includes(quote) || !closed(whole)) continue;
        piece = whole;
        i = j;
        break;
      }
    const source = split(piece, reader);
    if (!source) {
      doc.layout.push(piece);
      continue;
    }
    const row = { id: id(), key: source.key, value: source.value, source };
    doc.rows.push(row);
    doc.layout.push({ row: row.id });
  }
  return doc;
}

/** What compose makes of a value written in quotes; any other value as it is (a ` #` in it is part of what was typed). */
export function unquoted(value: string): string {
  if (!quoted(value) || closing(value) !== value.length - 1) return value;
  return readComposeEnv([`${PROBE}=${value}`]).values.get(PROBE) ?? value;
}

/** `$$`, `$NAME`, `${NAME}` (or `${NAME:-default}` and the like), and a `${` compose reads nothing in */
const DOLLAR = /\$(?:\$|([A-Za-z_]\w*)|(\{[A-Za-z_]\w*(?:\}|:?[-+?][\s\S]*?\}))|\{)/g;
/**
 * The places of the `$` in a typed value that compose would act on though nobody asked it to: a `$NAME` that names no
 * variable here, a `$$` (compose makes it one `$`), a `${` that is no reference. `own`: the row was written in compose's
 * words before, so its `$$` stays one. `all`: whether these are every `$` compose would act on.
 */
function plainDollars(value: string, names: ReadonlySet<string>, own: boolean): { at: Set<number>; all: boolean } {
  const at = new Set<number>();
  let all = true;
  for (const m of value.matchAll(DOLLAR)) {
    if (m[2] || (m[1] ? names.has(m[1]) : m[0] === '$$' && own)) all = false;
    else for (let i = 0; i < m[0].length && m[0][i] === '$'; i++) at.add(m.index + i);
  }
  return { at, all };
}

/** `value` in double quotes, as compose reads it back to exactly that (its line breaks as they are, a `$` of `plain` a `$`) */
const inQuotes = (value: string, plain: ReadonlySet<number>) =>
  `"${value.replace(/[\\"$]/g, (c, i: number) => (c !== '$' || plain.has(i) ? `\\${c}` : c))}"`;

/** One variable as its line (or lines): as typed where the deploy reads just that, in quotes where it would not. */
function line(row: EnvRow, reader: EnvReader, names: ReadonlySet<string>): string {
  const { source } = row;
  if (source && row.key === source.key && row.value === source.value) return source.text;
  const key = row.key.trim();
  const front = `${source?.head ?? ''}${key}${source?.sep || '='}`;
  const tail = source?.tail ?? '';
  // one variable a line: a line break in a value has no place there (the editor says so before it is saved)
  if (reader === 'lines') return `${front}${row.value}${tail}`;
  // a value in quotes of the person's own, or with a secret's reference in it, is theirs to write
  const theirs = (quoted(row.value) && closing(row.value) === row.value.length - 1) || hasSecretRef(row.value);
  const before = source?.value ?? '';
  const { at, all } = plainDollars(theirs ? '' : row.value, names, !before.startsWith("'") && before.includes('$$'));
  const double = inQuotes(row.value, at);
  const ways = !at.size ? [row.value, double] : all && !row.value.includes("'") ? [`'${row.value}'`, double] : [double];
  for (const value of ways) {
    const back = split(`${front}${value}${tail}`, reader);
    if (back && back.value === value && back.tail === tail && closed(`${front}${value}`)) return back.text;
  }
  return `${front}${double}`;
}

export function writeEnv(doc: EnvDoc): string {
  const rows = new Map(doc.rows.map((r) => [r.id, r]));
  const names = new Set(doc.rows.map((r) => r.key.trim()));
  const out: string[] = [];
  for (const piece of doc.layout) {
    if (typeof piece === 'string') {
      out.push(piece);
      continue;
    }
    const row = rows.get(piece.row);
    // a row with nothing in it is no variable
    if (row && (row.key.trim() || row.value || row.source)) out.push(line(row, doc.reader, names));
  }
  return out.join('\n');
}

/**
 * The document with its rows as the editor now has them: one taken out goes with its line, one added stands after the
 * row above it, and rows that changed places change them among the variables; comments stay where they are.
 */
export function withRows<R extends EnvRow>(doc: EnvDoc, rows: R[]): EnvDoc<R> {
  const had = new Set<string>(doc.layout.flatMap((x) => (typeof x === 'string' ? [] : [x.row])));
  const kept = rows.filter((r) => had.has(r.id));
  const ids = new Set(kept.map((r) => r.id));
  let n = 0;
  // (an empty text is one empty line: the first variable takes its place)
  const pieces: EnvDoc['layout'] = doc.layout.length === 1 && doc.layout[0] === '' && rows.length ? [] : doc.layout;
  const layout = pieces.flatMap((x): EnvDoc['layout'] => (typeof x === 'string' ? [x] : ids.has(x.row) ? [{ row: kept[n++]!.id }] : []));
  const added = rows.filter((r) => !had.has(r.id));
  for (const r of added) {
    const above = rows[rows.indexOf(r) - 1];
    const at = above ? layout.findIndex((x) => typeof x !== 'string' && x.row === above.id) : -1;
    if (at >= 0) layout.splice(at + 1, 0, { row: r.id });
    else {
      const first = layout.findIndex((x) => typeof x !== 'string');
      // before the first variable, else at the text's end, inside its last line end
      if (first >= 0) layout.splice(first, 0, { row: r.id });
      else if (layout.at(-1) === '') layout.splice(layout.length - 1, 0, { row: r.id });
      else layout.push({ row: r.id });
    }
  }
  return { ...doc, rows, layout };
}
