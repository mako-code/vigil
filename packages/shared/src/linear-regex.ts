/**
 * The regular expressions people write in batch patterns (`\^web-.*$\`) and sync permission targets,
 * run in time linear in the text: parsed to a Thompson automaton and simulated as a set of states, one character at a
 * time, so no pattern can make it backtrack. It works the same in Core and in the browser (no engine flag, no native
 * module).
 *
 * What it runs, as JavaScript's RegExp without flags does for `test`: literals, `.`, classes (`[a-z]`, `[^…]`, `\d \w
 * \s` and their negations), `^ $ \b \B`, groups (`( )`, `(?: )`, `(?<name> )`), `|`, and `* + ? {n} {n,} {n,m}`
 * (lazy forms too). It refuses what has no linear form (backreferences, lookarounds), a source over
 * LINEAR_REGEX_MAX characters, and one that would need over MAX_STATES states (`{n,m}` copies its atom).
 */
export const LINEAR_REGEX_MAX = 200;
const MAX_STATES = 4000;

type Pred = (c: string) => boolean;
type Assertion = '^' | '$' | 'b' | 'B';
type Node =
  | { t: 'char'; test: Pred }
  | { t: 'seq'; xs: Node[] }
  | { t: 'alt'; xs: Node[] }
  | { t: 'rep'; x: Node; min: number; max: number }
  | { t: 'assert'; k: Assertion };
type State =
  | { k: 'char'; test: Pred; out: number }
  | { k: 'split'; a: number; b: number }
  | { k: 'assert'; a: Assertion; out: number }
  | { k: 'match' };

const DIGIT: Pred = (c) => c >= '0' && c <= '9';
const WORD: Pred = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || DIGIT(c) || c === '_';
const SPACE: Pred = (c) => /\s/.test(c);
const not =
  (p: Pred): Pred =>
  (c) =>
    !p(c);
const eq =
  (x: string): Pred =>
  (c) =>
    c === x;
const ANY_BUT_LINE: Pred = (c) => c !== '\n' && c !== '\r' && c !== ' ' && c !== ' ';

function parse(src: string): Node {
  let i = 0;
  const fail = (why: string): never => {
    throw new SyntaxError(`${why} (at ${i + 1})`);
  };
  /** an escape after `\`: a class of characters, one character, or (outside a class) an assertion */
  const escape = (inClass: boolean): { p?: Pred; ch?: string; assert?: Assertion } => {
    i++;
    const e = src[i++];
    if (e === undefined) fail('a backslash at the end');
    switch (e) {
      case 'd':
        return { p: DIGIT };
      case 'D':
        return { p: not(DIGIT) };
      case 'w':
        return { p: WORD };
      case 'W':
        return { p: not(WORD) };
      case 's':
        return { p: SPACE };
      case 'S':
        return { p: not(SPACE) };
      case 'b':
        return inClass ? { ch: '\b' } : { assert: 'b' };
      case 'B':
        return inClass ? fail('\\B in a class') : { assert: 'B' };
      case 'n':
        return { ch: '\n' };
      case 't':
        return { ch: '\t' };
      case 'r':
        return { ch: '\r' };
      case 'f':
        return { ch: '\f' };
      case 'v':
        return { ch: '\v' };
      case '0':
        return DIGIT(src[i] ?? '') ? fail('backreferences are not run') : { ch: '\0' };
      case 'x': {
        const h = /^[0-9a-f]{2}/i.exec(src.slice(i));
        if (!h) return { ch: 'x' };
        i += 2;
        return { ch: String.fromCharCode(parseInt(h[0], 16)) };
      }
      case 'u': {
        const h = /^[0-9a-f]{4}/i.exec(src.slice(i));
        if (!h) return { ch: 'u' };
        i += 4;
        return { ch: String.fromCharCode(parseInt(h[0], 16)) };
      }
      case 'c':
      case 'k':
      case 'p':
      case 'P':
        return fail(`\\${e} is not run`);
      default:
        if (e >= '1' && e <= '9') return fail('backreferences are not run');
        return { ch: e };
    }
  };
  const cls = (): Node => {
    i++;
    let neg = false;
    if (src[i] === '^') {
      neg = true;
      i++;
    }
    const preds: Pred[] = [];
    const one = (): { p?: Pred; ch?: string } => (src[i] === '\\' ? escape(true) : { ch: src[i++] });
    while (i < src.length && src[i] !== ']') {
      const lo = one();
      if (src[i] === '-' && i + 1 < src.length && src[i + 1] !== ']' && lo.ch !== undefined) {
        i++;
        const hi = one();
        if (hi.ch === undefined) preds.push(eq(lo.ch), eq('-'), hi.p!);
        else {
          if (hi.ch < lo.ch) fail('a range backwards');
          const a = lo.ch;
          const b = hi.ch;
          preds.push((c) => c >= a && c <= b);
        }
      } else preds.push(lo.p ?? eq(lo.ch!));
    }
    if (src[i] !== ']') fail('a class with no ]');
    i++;
    return { t: 'char', test: (c) => preds.some((p) => p(c)) !== neg };
  };
  const atom = (): Node => {
    const c = src[i];
    if (c === '(') {
      i++;
      if (src[i] === '?') {
        if (src[i + 1] === ':') i += 2;
        else if (src[i + 1] === '<' && src[i + 2] !== '=' && src[i + 2] !== '!') {
          const end = src.indexOf('>', i);
          if (end < 0) fail('a group name with no >');
          i = end + 1;
        } else fail('lookarounds are not run');
      }
      const inner = alt();
      if (src[i] !== ')') fail('a group with no )');
      i++;
      return inner;
    }
    if (c === '*' || c === '+' || c === '?') return fail('nothing to repeat');
    if (c === '[') return cls();
    if (c === '.') {
      i++;
      return { t: 'char', test: ANY_BUT_LINE };
    }
    if (c === '^' || c === '$') {
      i++;
      return { t: 'assert', k: c };
    }
    if (c === '\\') {
      const e = escape(false);
      return e.assert ? { t: 'assert', k: e.assert } : { t: 'char', test: e.p ?? eq(e.ch!) };
    }
    i++;
    return { t: 'char', test: eq(c) };
  };
  const quantified = (a: Node): Node => {
    const c = src[i];
    let min: number;
    let max: number;
    if (c === '*') [min, max] = [0, Infinity];
    else if (c === '+') [min, max] = [1, Infinity];
    else if (c === '?') [min, max] = [0, 1];
    else if (c === '{') {
      const m = /^\{(\d{1,4})(,(\d{0,4}))?\}/.exec(src.slice(i));
      // not a quantifier: a literal brace, read as the next atom
      if (!m) return a;
      min = Number(m[1]);
      max = m[2] ? (m[3] ? Number(m[3]) : Infinity) : min;
      if (max < min) fail('a quantifier backwards');
      i += m[0].length - 1;
    } else return a;
    i++;
    // lazy or greedy, test() matches the same
    if (src[i] === '?') i++;
    if (a.t === 'assert') fail('an assertion repeated');
    return { t: 'rep', x: a, min, max };
  };
  const seq = (): Node => {
    const xs: Node[] = [];
    while (i < src.length && src[i] !== '|' && src[i] !== ')') xs.push(quantified(atom()));
    return { t: 'seq', xs };
  };
  const alt = (): Node => {
    const xs = [seq()];
    while (src[i] === '|') {
      i++;
      xs.push(seq());
    }
    return xs.length === 1 ? xs[0] : { t: 'alt', xs };
  };
  const root = alt();
  if (i < src.length) fail('a ) with no (');
  return root;
}

/** The automaton, built back to front: each node is compiled with the state it continues to. */
function compile(root: Node): { states: State[]; start: number } {
  const states: State[] = [{ k: 'match' }];
  const add = (s: State) => {
    if (states.length >= MAX_STATES) throw new SyntaxError('too large to run');
    states.push(s);
    return states.length - 1;
  };
  const build = (n: Node, next: number): number => {
    switch (n.t) {
      case 'char':
        return add({ k: 'char', test: n.test, out: next });
      case 'assert':
        return add({ k: 'assert', a: n.k, out: next });
      case 'seq':
        for (let j = n.xs.length - 1; j >= 0; j--) next = build(n.xs[j], next);
        return next;
      case 'alt': {
        const starts = n.xs.map((x) => build(x, next));
        let s = starts[starts.length - 1];
        for (let j = starts.length - 2; j >= 0; j--) s = add({ k: 'split', a: starts[j], b: s });
        return s;
      }
      case 'rep': {
        let tail = next;
        if (n.max === Infinity) {
          const loop = add({ k: 'split', a: -1, b: next });
          (states[loop] as { a: number }).a = build(n.x, loop);
          tail = loop;
        } else for (let j = 0; j < n.max - n.min; j++) tail = add({ k: 'split', a: build(n.x, tail), b: next });
        for (let j = 0; j < n.min; j++) tail = build(n.x, tail);
        return tail;
      }
    }
  };
  return { states, start: build(root, 0) };
}

/** A compiled pattern: `test(text)` is RegExp's (a match anywhere unless anchored), in linear time. */
export interface LinearRegex {
  source: string;
  test: (text: string) => boolean;
}

/** Compile a regular expression for the linear engine; throws a SyntaxError that says what it does not run. */
export function linearRegex(source: string, o: { max?: number } = {}): LinearRegex {
  const max = o.max ?? LINEAR_REGEX_MAX;
  if (source.length > max) throw new SyntaxError(`a regular expression is at most ${max} characters`);
  const { states, start } = compile(parse(source));
  const mark = new Int32Array(states.length);
  const test = (s: string): boolean => {
    let gen = 0;
    let found = false;
    const holds = (a: Assertion, pos: number) => {
      if (a === '^') return pos === 0;
      if (a === '$') return pos === s.length;
      const edge = WORD(s[pos - 1] ?? '') !== WORD(s[pos] ?? '');
      return a === 'b' ? edge : !edge;
    };
    const closure = (list: number[], from: number, pos: number) => {
      const app = [from];
      while (app.length) {
        const x = app.pop()!;
        if (mark[x] === gen) continue;
        mark[x] = gen;
        const st = states[x];
        if (st.k === 'match') found = true;
        else if (st.k === 'char') list.push(x);
        else if (st.k === 'split') app.push(st.b, st.a);
        else if (holds(st.a, pos)) app.push(st.out);
      }
    };
    mark.fill(0);
    gen = 1;
    let list: number[] = [];
    closure(list, start, 0);
    for (let pos = 0; ; pos++) {
      if (found) return true;
      if (pos >= s.length) return false;
      gen++;
      const next: number[] = [];
      const ch = s[pos];
      for (const x of list) {
        const st = states[x] as { test: Pred; out: number };
        if (st.test(ch)) closure(next, st.out, pos + 1);
      }
      // a match may also begin at the next character
      closure(next, start, pos + 1);
      list = next;
    }
  };
  return { source, test };
}
