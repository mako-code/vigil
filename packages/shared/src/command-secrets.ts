/**
 * A secret reaches a command as an environment variable of that one process, never as text in it.
 *
 * `commandSecrets` takes the script `sh -c` is given and writes, for every `${{ secrets.NAME }}` in it, a reference to
 * an environment variable in its place, in the form the place it stands in reads as one whole word of data:
 *
 *   echo ${{ secrets.T }}        →  echo "${VIGIL_SECRET_T}"
 *   echo "t=${{ secrets.T }}"    →  echo "t=${VIGIL_SECRET_T}"
 *   echo 't=${{ secrets.T }}'    →  echo 't='"${VIGIL_SECRET_T}"''
 *   cat <<EOF … ${{ secrets.T }} →  … ${VIGIL_SECRET_T}
 *
 * The value never becomes part of the text the shell parses, so what this file gets wrong about a script (it follows
 * quotes, `$( )`, backticks, `${ }`, comments and here-documents, not the whole grammar) costs a word split or a
 * literal `${VIGIL_SECRET_T}` at worst, never a command. Two places are refused: arithmetic (`$(( ))`, `(( ))`,
 * `$[ ]`), where a shell evaluates what a variable holds, and a here-document whose delimiter is quoted, where nothing
 * expands. What a script itself hands to an evaluator (`eval "$X"`, `sh -c "$X"`) is its author's, as with any variable.
 */
import { referencedVariables, secretRef } from './text.ts';

/** What every variable Vigil sets for a command's secrets starts with. */
export const SECRET_ENV_PREFIX = 'VIGIL_SECRET_';
/** A variable name Vigil sets for a command (the agent takes no other in `own_env`). */
export const SECRET_ENV_NAME = /^VIGIL_SECRET_[A-Za-z0-9_]+$/;

/**
 * The variable for a reference: the prefix, then the reference without its leading `/`, each character other than a
 * letter, digit or `_` made a `_`, letters kept as they are (`DB_PASSWORD` → `VIGIL_SECRET_DB_PASSWORD`,
 * `/shop/pay/KEY` → `VIGIL_SECRET_shop_pay_KEY`, `/a.b/C-D` → `VIGIL_SECRET_a_b_C_D`). Two references may give the same
 * name: `commandSecrets` numbers the later ones.
 */
export function secretEnvName(ref: string): string {
  return SECRET_ENV_PREFIX + ref.replace(/^\/+/, '').replace(/[^A-Za-z0-9_]/g, '_');
}

export interface CommandSecrets {
  /** the script, each reference now a variable */
  command: string;
  /** reference → the variable it became (two references that would share a name get `_2`, `_3`) */
  names: Map<string, string>;
}

type Frame =
  | { kind: 'cmd'; depth: number; sub: boolean }
  | { kind: 'bt' }
  | { kind: 'dq' }
  | { kind: 'brace' }
  | { kind: 'arith'; depth: number; close: ')' | ']' }
  | { kind: 'hd'; delim: string; tabs: boolean };

const REF_AT =
  /\$\{\{\s*secrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*(['"])((?:\/(?:[A-Za-z0-9_.-]+\/)*)?[A-Za-z_][A-Za-z0-9_.-]*)\2\s*\])\s*\}\}/y;

const inArithmetic = (ref: string) =>
  `${secretRef(ref)} stands inside arithmetic ($(( )), (( )) or $[ ]), where a shell evaluates what a variable holds: take the value into a variable first (N=${secretRef(ref)}) and check it is a number before the arithmetic`;
const inQuotedHereDoc = (ref: string) =>
  `${secretRef(ref)} stands in a here-document whose delimiter is quoted (<<'EOF'), where nothing is filled in: write the delimiter without quotes (<<EOF), and a \\ before every other $ in it`;

/**
 * The script with each reference written as an environment variable (see the file's comment). Throws an Error whose
 * message says where a reference cannot stand. `names` lists every reference the script holds.
 */
export function commandSecrets(script: string): CommandSecrets {
  const names = new Map<string, string>();
  if (!script.includes('${{')) return { command: script, names };
  const taken = new Set<string>();
  const nameOf = (ref: string) => {
    let n = names.get(ref);
    if (n) return n;
    const base = secretEnvName(ref);
    n = base;
    for (let k = 2; taken.has(n); k++) n = `${base}_${k}`;
    if (!SECRET_ENV_NAME.test(n)) throw new Error('Invalid secret environment name');
    taken.add(n);
    names.set(ref, n);
    return n;
  };
  // in the order they stand in, so `_2` goes to the later one whatever the walk below meets first
  for (const ref of referencedVariables(script)) nameOf(ref);

  const stack: Frame[] = [{ kind: 'cmd', depth: 0, sub: false }];
  const pending: { delim: string; quoted: boolean; tabs: boolean }[] = [];
  let out = '';
  let i = 0;
  const n = script.length;
  const top = () => stack[stack.length - 1]!;
  /** how the place a reference stands in is quoted: by the nearest frame that decides it */
  const quoting = (): 'bare' | 'dq' | 'arith' => {
    for (let k = stack.length - 1; k >= 0; k--) {
      const f = stack[k]!;
      if (f.kind === 'brace') continue;
      if (f.kind === 'arith') return 'arith';
      if (f.kind === 'dq' || f.kind === 'hd') return 'dq';
      return 'bare';
    }
    return 'bare';
  };
  /** a reference at `i`, if one starts there: [its name or key, its end] */
  const refAt = (): [string, number] | undefined => {
    if (script.charCodeAt(i) !== 36 || script.charCodeAt(i + 1) !== 123 || script.charCodeAt(i + 2) !== 123) return undefined;
    if (i > 0 && script[i - 1] === '$') return undefined;
    REF_AT.lastIndex = i;
    const m = REF_AT.exec(script);
    return m ? [(m[1] ?? m[3])!, i + m[0].length] : undefined;
  };
  /** a reference written for where it stands; `wrap` is what closes and opens the quotes around it */
  const emit = (ref: string, wrap?: [string, string]) => {
    const v = `\${${nameOf(ref)}}`;
    if (wrap) return `${wrap[0]}"${v}"${wrap[1]}`;
    const q = quoting();
    if (q === 'arith') throw new Error(inArithmetic(ref));
    return q === 'dq' ? v : `"${v}"`;
  };
  /** text up to the quote that ends it, references inside closed out of it: '…' and $'…' */
  const quoted = (ansi: boolean) => {
    const wrap: [string, string] = ansi ? ["'", "$'"] : ["'", "'"];
    while (i < n) {
      const r = refAt();
      if (r) {
        out += emit(r[0], wrap);
        i = r[1];
        continue;
      }
      const c = script[i]!;
      if (ansi && c === '\\' && i + 1 < n) {
        out += c + script[i + 1]!;
        i += 2;
        continue;
      }
      out += c;
      i++;
      if (c === "'") return;
    }
  };
  /** `<<` was read: its delimiter, queued until the line ends */
  const hereDoc = () => {
    let tabs = false;
    if (script[i] === '-') {
      tabs = true;
      out += '-';
      i++;
    }
    while (i < n && (script[i] === ' ' || script[i] === '\t')) out += script[i++];
    let delim = '';
    let isQuoted = false;
    while (i < n && !/[\s;&|<>()]/.test(script[i]!)) {
      const c = script[i]!;
      if (c === '\\' && i + 1 < n) {
        isQuoted = true;
        delim += script[i + 1]!;
        out += c + script[i + 1]!;
        i += 2;
      } else if (c === "'" || c === '"') {
        isQuoted = true;
        const end = script.indexOf(c, i + 1);
        const stop = end < 0 ? n : end;
        delim += script.slice(i + 1, stop);
        out += script.slice(i, Math.min(n, stop + 1));
        i = Math.min(n, stop + 1);
      } else {
        delim += c;
        out += c;
        i++;
      }
    }
    if (delim) pending.push({ delim, quoted: isQuoted, tabs });
  };
  /** whether the line at `at` is the delimiter's (answers its end) */
  const endsAt = (at: number, delim: string, tabs: boolean): number => {
    let s = at;
    if (tabs) while (script[s] === '\t') s++;
    if (!script.startsWith(delim, s)) return -1;
    const e = s + delim.length;
    return e === n || script[e] === '\n' ? e : -1;
  };
  /** a line ended at the command level: the here-documents asked for on it start */
  const startHereDocs = () => {
    while (pending.length) {
      const h = pending.shift()!;
      if (!h.quoted) {
        const e = endsAt(i, h.delim, h.tabs);
        if (e >= 0) {
          out += script.slice(i, e);
          i = e;
          continue;
        }
        stack.push({ kind: 'hd', delim: h.delim, tabs: h.tabs });
        return;
      }
      // nothing expands in it: copied to its end, and a reference there is refused
      for (;;) {
        const e = endsAt(i, h.delim, h.tabs);
        if (e >= 0) {
          out += script.slice(i, e);
          i = e;
          break;
        }
        const nl = script.indexOf('\n', i);
        const stop = nl < 0 ? n : nl + 1;
        const line = script.slice(i, stop);
        const ref = referencedVariables(line)[0];
        if (ref) throw new Error(inQuotedHereDoc(ref));
        out += line;
        i = stop;
        if (i >= n) break;
      }
      // the delimiter's own line end is plain text; the next document, if any, starts after it
      if (pending.length && script[i] === '\n') out += script[i++];
    }
  };
  /** `$` at `i` opening something: pushed, and true */
  const dollar = (): boolean => {
    if (script.startsWith('$((', i)) {
      stack.push({ kind: 'arith', depth: 0, close: ')' });
      out += '$((';
      i += 3;
      return true;
    }
    if (script.startsWith('$[', i)) {
      stack.push({ kind: 'arith', depth: 0, close: ']' });
      out += '$[';
      i += 2;
      return true;
    }
    if (script.startsWith('$(', i)) {
      stack.push({ kind: 'cmd', depth: 0, sub: true });
      out += '$(';
      i += 2;
      return true;
    }
    if (script.startsWith('${', i)) {
      stack.push({ kind: 'brace' });
      out += '${';
      i += 2;
      return true;
    }
    return false;
  };

  while (i < n) {
    const f = top();
    const r = refAt();
    if (r) {
      out += emit(r[0]);
      i = r[1];
      continue;
    }
    const c = script[i]!;
    if (c === '\\' && i + 1 < n) {
      out += c + script[i + 1]!;
      i += 2;
      continue;
    }
    if (c === '$' && dollar()) continue;
    if (c === '`') {
      out += c;
      i++;
      // one that is open anywhere below ends here, and with it whatever was left open inside it
      const at = stack.findLastIndex((x) => x.kind === 'bt');
      if (at >= 0) stack.length = at;
      else stack.push({ kind: 'bt' });
      continue;
    }
    if (f.kind === 'hd') {
      out += c;
      i++;
      if (c === '\n') {
        const e = endsAt(i, f.delim, f.tabs);
        if (e >= 0) {
          out += script.slice(i, e);
          i = e;
          stack.pop();
          if (pending.length && script[i] === '\n') {
            out += script[i++];
            startHereDocs();
          }
        }
      }
      continue;
    }
    if (f.kind === 'dq') {
      out += c;
      i++;
      if (c === '"') stack.pop();
      continue;
    }
    if (f.kind === 'arith') {
      if (f.close === ']') {
        if (c === '[') f.depth++;
        else if (c === ']') {
          if (f.depth > 0) f.depth--;
          else stack.pop();
        }
      } else if (c === '(') f.depth++;
      else if (c === ')') {
        if (f.depth > 0) f.depth--;
        else {
          stack.pop();
          if (script[i + 1] === ')') {
            out += '))';
            i += 2;
            continue;
          }
        }
      }
      out += c;
      i++;
      continue;
    }
    if (f.kind === 'brace') {
      if (c === '}') {
        stack.pop();
        out += c;
        i++;
        continue;
      }
      if (c === '"') {
        stack.push({ kind: 'dq' });
        out += c;
        i++;
        continue;
      }
      if (c === "'" && quoting() === 'bare') {
        out += c;
        i++;
        quoted(false);
        continue;
      }
      out += c;
      i++;
      continue;
    }
    // a command's own text: at the top, in $( ), in backticks
    if (c === "'") {
      out += c;
      i++;
      quoted(false);
      continue;
    }
    if (c === '$' && script[i + 1] === "'") {
      out += "$'";
      i += 2;
      quoted(true);
      continue;
    }
    if (c === '"') {
      stack.push({ kind: 'dq' });
      out += c;
      i++;
      continue;
    }
    if (c === '#' && (i === 0 || /[\s;&|()]/.test(script[i - 1]!))) {
      // a comment: to the line's end, its quotes nobody's
      while (i < n && script[i] !== '\n') {
        const cr = refAt();
        if (cr) {
          out += `\${${nameOf(cr[0])}}`;
          i = cr[1];
        } else out += script[i++];
      }
      continue;
    }
    if (c === '<' && script[i + 1] === '<') {
      if (script[i + 2] === '<') {
        out += '<<<';
        i += 3;
        continue;
      }
      out += '<<';
      i += 2;
      hereDoc();
      continue;
    }
    // `((` is arithmetic to a shell that has it (two subshells, one in the other, are written `( (`)
    if (c === '(' && script[i + 1] === '(') {
      stack.push({ kind: 'arith', depth: 0, close: ')' });
      out += '((';
      i += 2;
      continue;
    }
    if (f.kind === 'cmd') {
      if (c === '(') f.depth++;
      else if (c === ')') {
        if (f.depth > 0) f.depth--;
        else if (f.sub) stack.pop();
      }
    }
    out += c;
    i++;
    if (c === '\n' && pending.length) startHereDocs();
  }
  return { command: out, names };
}
