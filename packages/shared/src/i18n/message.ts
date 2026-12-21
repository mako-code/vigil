/**
 * Messages: a small ICU MessageFormat, the part a UI's text needs. Shared by the browser and Core, no dependencies.
 *
 * - `{name}` a value; `{n, number}` a number in the locale's digits
 * - `{n, plural, =0 {none} one {# container} other {# containers}}` by the locale's plural rules (`Intl.PluralRules`);
 *   `#` is the number in the locale's digits; `=N` matches exactly first
 * - `{kind, select, app {…} other {…}}` a choice by a word (states, kinds); `other` is required
 * - `<b>…</b>`, `<link>…</link>` rich parts: the value of the same name is a function given the inner parts
 *   (`formatParts`), so a link or bold is never glued together from strings
 * - `'{'` and `''` quote, as ICU does ("Use '{name}'" shows the braces)
 *
 * Parsed once per message text and kept.
 */

export type Values = Record<string, unknown>;

type Node =
  | string
  | { k: 'arg'; name: string; style?: 'number' }
  | { k: 'hash' }
  | { k: 'plural'; name: string; cases: Record<string, Node[]> }
  | { k: 'select'; name: string; cases: Record<string, Node[]> }
  | { k: 'tag'; name: string; body: Node[] };

export class MessageSyntaxError extends Error {}

function parse(src: string): Node[] {
  let i = 0;
  const fail = (why: string): never => {
    throw new MessageSyntaxError(`${why} at ${i} in "${src}"`);
  };
  const ws = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };
  const ident = () => {
    const m = /^[A-Za-z0-9_=.-]+/.exec(src.slice(i));
    if (!m) fail('expected a name');
    i += m![0].length;
    return m![0];
  };
  // inPlural: `#` means the number; endTag: the closing tag this run ends at
  const nodes = (inPlural: boolean, endTag?: string): Node[] => {
    const out: Node[] = [];
    let text = '';
    const flush = () => {
      if (text) out.push(text);
      text = '';
    };
    while (i < src.length) {
      const c = src[i]!;
      if (c === "'") {
        if (src[i + 1] === "'") {
          text += "'";
          i += 2;
          continue;
        }
        const n = src[i + 1];
        if (n === '{' || n === '}' || n === '<' || (n === '#' && inPlural)) {
          const end = src.indexOf("'", i + 1);
          if (end < 0) fail('unclosed quote');
          text += src.slice(i + 1, end).replace(/''/g, "'");
          i = end + 1;
          continue;
        }
        text += c;
        i++;
        continue;
      }
      if (c === '}') break;
      if (c === '#' && inPlural) {
        flush();
        out.push({ k: 'hash' });
        i++;
        continue;
      }
      if (c === '<' && /^<\/?[A-Za-z][A-Za-z0-9]*>/.test(src.slice(i))) {
        if (src[i + 1] === '/') {
          const m = /^<\/([A-Za-z][A-Za-z0-9]*)>/.exec(src.slice(i))!;
          if (m[1] !== endTag) fail(`unexpected </${m[1]}>`);
          break;
        }
        flush();
        const m = /^<([A-Za-z][A-Za-z0-9]*)>/.exec(src.slice(i))!;
        i += m[0].length;
        const body = nodes(inPlural, m[1]);
        const close = `</${m[1]}>`;
        if (!src.startsWith(close, i)) fail(`missing ${close}`);
        i += close.length;
        out.push({ k: 'tag', name: m[1]!, body });
        continue;
      }
      if (c === '{') {
        flush();
        i++;
        ws();
        const name = ident();
        ws();
        if (src[i] === '}') {
          i++;
          out.push({ k: 'arg', name });
          continue;
        }
        if (src[i] !== ',') fail('expected , or }');
        i++;
        ws();
        const type = ident();
        ws();
        if (type === 'number') {
          if (src[i] !== '}') fail('expected }');
          i++;
          out.push({ k: 'arg', name, style: 'number' });
          continue;
        }
        if (type !== 'plural' && type !== 'select') fail(`unknown type ${type}`);
        if (src[i] !== ',') fail('expected ,');
        i++;
        const cases: Record<string, Node[]> = {};
        for (;;) {
          ws();
          if (src[i] === '}') {
            i++;
            break;
          }
          const key = ident();
          ws();
          if (src[i] !== '{') fail('expected {');
          i++;
          cases[key] = nodes(type === 'plural', undefined);
          if (src[i] !== '}') fail('expected }');
          i++;
        }
        if (!cases.other) fail(`${type} without other`);
        out.push({ k: type as 'plural' | 'select', name, cases });
        continue;
      }
      text += c;
      i++;
    }
    flush();
    return out;
  };
  const out = nodes(false);
  if (i < src.length) fail('unexpected }');
  return out;
}

const parsed = new Map<string, Node[]>();
export function compile(src: string): Node[] {
  let n = parsed.get(src);
  if (!n) {
    n = parse(src);
    parsed.set(src, n);
  }
  return n;
}

const pluralRules = new Map<string, Intl.PluralRules>();
const numbers = new Map<string, Intl.NumberFormat>();
const rulesFor = (l: string) => pluralRules.get(l) ?? (pluralRules.set(l, new Intl.PluralRules(l)), pluralRules.get(l)!);
const numberFor = (l: string) => numbers.get(l) ?? (numbers.set(l, new Intl.NumberFormat(l)), numbers.get(l)!);

function show(v: unknown, locale: string): unknown {
  if (typeof v === 'number') return numberFor(locale).format(v);
  if (v === undefined || v === null) return '';
  return v;
}

function run(nodes: Node[], values: Values, locale: string, n: number | undefined, out: unknown[]) {
  for (const node of nodes) {
    if (typeof node === 'string') out.push(node);
    else if (node.k === 'hash') out.push(numberFor(locale).format(n ?? 0));
    else if (node.k === 'arg') out.push(show(values[node.name], locale));
    else if (node.k === 'tag') {
      const inner: unknown[] = [];
      run(node.body, values, locale, n, inner);
      const f = values[node.name];
      if (typeof f === 'function') out.push(f(join(inner)));
      else out.push(...inner);
    } else if (node.k === 'plural') {
      const v = Number(values[node.name] ?? 0);
      const c = node.cases[`=${v}`] ?? node.cases[rulesFor(locale).select(v)] ?? node.cases.other!;
      run(c, values, locale, v, out);
    } else {
      const v = String(values[node.name] ?? 'other');
      run(node.cases[v] ?? node.cases.other!, values, locale, n, out);
    }
  }
}

/** adjacent strings joined; a list of one string is that string */
function join(parts: unknown[]): unknown {
  const out: unknown[] = [];
  for (const p of parts) {
    if (typeof p === 'string' && typeof out[out.length - 1] === 'string') out[out.length - 1] += p;
    else if (p !== '') out.push(p);
  }
  return out.length === 1 && typeof out[0] === 'string' ? out[0] : out.length === 0 ? '' : out;
}

/** a message with its values, as text (rich tags keep their inner text when no function is given) */
export function formatMessage(src: string, values: Values = {}, locale = 'en'): string {
  const out: unknown[] = [];
  run(compile(src), values, locale, undefined, out);
  return out.map((p) => (Array.isArray(p) ? p.join('') : String(p))).join('');
}

/** a message as parts: strings, and whatever the tag functions return (elements, in the browser) */
export function formatParts(src: string, values: Values = {}, locale = 'en'): unknown {
  const out: unknown[] = [];
  run(compile(src), values, locale, undefined, out);
  return join(out);
}

/** the value names a message uses (plural and select names, tags too): two locales of one key must agree */
export function placeholders(src: string): string[] {
  const names = new Set<string>();
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (typeof n === 'string' || n.k === 'hash') continue;
      if (n.k === 'tag') {
        names.add(`<${n.name}>`);
        walk(n.body);
      } else {
        names.add(n.name);
        if (n.k === 'plural' || n.k === 'select') for (const c of Object.values(n.cases)) walk(c);
      }
    }
  };
  walk(compile(src));
  return [...names].sort();
}
