/**
 * Text helpers both ends need: `${{ secrets.NAME }}` interpolation with secret redaction, KEY=value env parsing,
 * line lists, command joining, and name matching for batch executions (wildcards and \\regex\\).
 */
import type { Coded } from './i18n/core.ts';
import { trimTrailing, trimTrailingAny } from './trim.ts';
import { LINEAR_REGEX_MAX, linearRegex, type LinearRegex } from './linear-regex.ts';

export interface Interpolated {
  text: string;
  /** variables that were used */
  used: string[];
  /** names referenced but not defined */
  missing: string[];
  /** secret values that went in, to hide from every log */
  secrets: string[];
}

/**
 * A reference: `${{ secrets.NAME }}`, or by its key, a name with its folder: `${{ secrets['/shop/payments/STRIPE_KEY'] }}`
 * (secret-paths.ts; double quotes work too, and a bare name in brackets for one with a `.` or `-` in it). No
 * environment is ever part of a reference. A bare name is looked for from the resource's folder up, so an agent's own
 * secrets match it too. `$${{ … }}` is compose's escaped `$`: text, never a reference.
 */
const VAR =
  /(?<!\$)\$\{\{\s*secrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*(['"])((?:\/(?:[A-Za-z0-9_.-]+\/)*)?[A-Za-z_][A-Za-z0-9_.-]*)\2\s*\])\s*\}\}/g;
/** Where a command wrapper puts the compose command: `sops exec-env .env.enc '${{ command }}'` (never a secret). */
export const WRAPPER_COMMAND = '${{ command }}';
/** What every reference starts with: text without it holds none (a quick test before the regex). */
export const SECRET_REF_START = '${{';
/** Whether text holds a secret reference. */
export const hasSecretRef = (text: string) => text.includes(SECRET_REF_START) && new RegExp(VAR.source).test(text);
/** The reference Vigil writes for a name or key: `${{ secrets.NAME }}`, or `${{ secrets['/path/NAME'] }}`. */
export const secretRef = (ref: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref) ? `\${{ secrets.${ref} }}` : `\${{ secrets['${ref}'] }}`);
/** Each reference in a text replaced by what `fn` makes of its name or key (unknown ones by returning the whole). */
export const replaceSecretRefs = (text: string, fn: (ref: string, whole: string) => string) =>
  text.replace(VAR, (whole, bare: string | undefined, _q: string, keyed: string | undefined) => fn((bare ?? keyed)!, whole));

/**
 * A value as it is written into a script's source (a workflow's script step), so that it is text in
 * whatever it is written in and never code. Letters, digits, `_` and `.` stay; every other ASCII character gets a
 * backslash (in a string or a template that is the character itself: no quote ends, no `${` opens); line ends and
 * control characters are written as escapes, so a value never adds a line. Inside any string, template or comment the
 * script reads the value exactly as it was set. Outside one a backslash is no JavaScript: the script does not parse.
 */
export function scriptEscape(value: string): string {
  let out = '';
  for (const ch of value) {
    const c = ch.codePointAt(0)!;
    if (/[A-Za-z0-9_.]/.test(ch)) out += ch;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (c === 0x2028 || c === 0x2029) out += `\\u${c.toString(16)}`;
    else if (c < 0x20 || c === 0x7f) out += `\\x${c.toString(16).padStart(2, '0')}`;
    else if (c < 0x80) out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

/** The first reference a text names whose value holds a line break (undefined when none does). */
export function refWithLineBreak(text: string, vars: Map<string, { value: string; is_secret: boolean }>): string | undefined {
  return referencedVariables(text).find((name) => /[\n\r]/.test(vars.get(name)?.value ?? ''));
}
/** Why a value with a line break is not written where lines are read one by one (`where`: "a compose file"). */
export const lineBreakRefusal = (name: string, where: string) =>
  `The value of ${secretRef(name)} contains a line break, which ${where} cannot hold where a reference stands (it would add lines of its own there): keep the value to one line, or hand it over another way (base64 in one line, or a file the container reads)`;

/** Replace each reference with the variable's value. Unknown names are left as written and reported. */
export function interpolate(text: string, vars: Map<string, { value: string; is_secret: boolean }>): Interpolated {
  const used = new Set<string>();
  const missing = new Set<string>();
  const secrets = new Set<string>();
  const out = replaceSecretRefs(text, (name, whole) => {
    const v = vars.get(name);
    if (!v) {
      missing.add(name);
      return whole;
    }
    used.add(name);
    if (v.is_secret && v.value) secrets.add(v.value);
    return v.value;
  });
  return { text: out, used: [...used], missing: [...missing], secrets: [...secrets] };
}

export function referencedVariables(text: string): string[] {
  return [...new Set([...text.matchAll(VAR)].map((m) => (m[1] ?? m[3])!))];
}
/** A line with each reference blanked to as many `x`, so the quotes inside `secrets['/a/B']` are no line's quotes. */
const maskRefs = (line: string) => line.replace(VAR, (m) => 'x'.repeat(m.length));

/**
 * Hide every secret value in a log line, in the forms it travels in too: as it is, URL-encoded, JSON-escaped, and in
 * base64 and base64url (whole, and at each of the three byte alignments it can sit at inside a longer blob, such as a
 * `user:secret` Basic-auth header). Longer forms first, so one containing another is hidden whole.
 */
export function redact(text: string, secrets: readonly string[]): string {
  if (!text || secrets.length === 0) return text;
  let out = text;
  for (const s of redactionForms(secrets)) {
    if (out.includes(s)) out = out.split(s).join('«secret»');
  }
  return out;
}

/** a secret shorter than this is never redacted (it would hide ordinary words) */
const PLAIN_FLOOR = 3;
/** an encoded piece shorter than this is never matched: a few base64 characters turn up anywhere */
const ENCODED_FLOOR = 8;
/** a line of a multi-line secret shorter than this is not hidden alone */
const LINE_FLOOR = 8;
/** a secret under 6 bytes has no hex form (12 hex digits turn up in ids and digests) */
const HEX_FLOOR = 6;
/** the wrapped base64 parts are made for secrets up to this size, at these widths, of at least WRAP_MIN characters */
const WRAP_MAX_BYTES = 512;
const WRAP_WIDTHS = [76, 64];
const WRAP_MIN = 16;
// eslint-disable-next-line no-control-regex
const NON_ASCII = /[^\x00-\x7f]/g;
const GO_HTML = /[&<>\u2028\u2029]/g;
// eslint-disable-next-line no-control-regex
const ANY_ESCAPED = /[^\x00-\x7f]|[&<>]/g;

/**
 * The parts of a value's base64 run that a line break every `w` characters can leave on a line (`w` a multiple of 4, so
 * breaks fall between groups): the run's head on the line where it starts, its tail on the line where it ends, and
 * each whole line inside it. Only parts of WRAP_MIN characters or more.
 */
function wrappedParts(piece: string): string[] {
  const out = new Set<string>();
  if (piece.length <= WRAP_MIN) return [];
  for (const w of WRAP_WIDTHS) {
    for (let k = 4; k < piece.length; k += 4) {
      if (k <= w && k >= WRAP_MIN) out.add(piece.slice(0, k));
      const tail = piece.length - k;
      if (tail <= w && tail >= WRAP_MIN) out.add(piece.slice(k));
    }
    for (let g = 4; g + w < piece.length; g += 4) out.add(piece.slice(g, g + w));
  }
  return [...out];
}
const formsCache = new Map<string, string[]>();

/** Every form of these secrets to hide, longest first (what `redact` replaces). */
export function redactionForms(secrets: readonly string[]): string[] {
  const all = new Set<string>();
  for (const s of secrets) for (const f of encodedForms(s)) all.add(f);
  return [...all].sort((a, b) => b.length - a.length);
}

/** One secret's forms (cached: logs are redacted line by line). */
function encodedForms(s: string): string[] {
  if (s.length < PLAIN_FLOOR) return [];
  const hit = formsCache.get(s);
  if (hit) return hit;
  const out = new Set<string>([s]);
  const url = safeEncode(s);
  if (url !== s) {
    out.add(url);
    out.add(url.replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase()));
    out.add(url.replace(/%20/g, '+'));
  }
  const json = JSON.stringify(s).slice(1, -1);
  if (json !== s) {
    out.add(json);
    out.add(json.replace(/\//g, '\\/'));
  }
  // JSON with \uXXXX escapes: Python's ensure_ascii (every non-ASCII character), Go's HTML-safe
  // encoding/json, which Docker's JSON output uses (& < > and U+2028/U+2029), and both; lower and upper case hex
  for (const which of [NON_ASCII, GO_HTML, ANY_ESCAPED]) {
    for (const upper of [false, true]) {
      const u = json.replace(which, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')[upper ? 'toUpperCase' : 'toLowerCase']()}`);
      if (u !== json) out.add(u);
    }
  }
  const bytes = new TextEncoder().encode(s);
  // hex, as xxd -p and hexdump print it, and as od -tx1 does (pairs with a space); lower and upper case
  if (bytes.length >= HEX_FLOOR) {
    const pairs = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
    for (const h of [pairs.join(''), pairs.join(' ')]) {
      out.add(h);
      out.add(h.toUpperCase());
    }
  }
  for (const piece of base64Pieces(bytes)) {
    if (piece.length < ENCODED_FLOOR) continue;
    out.add(piece);
    out.add(piece.replace(/\+/g, '-').replace(/\//g, '_'));
    // base64 wrapped at 76 or 64 columns (base64, MIME, PEM, openssl) cuts the value's run of groups at a
    // line break: each part a break can leave is hidden on its own line
    if (bytes.length <= WRAP_MAX_BYTES) {
      for (const part of wrappedParts(piece)) {
        out.add(part);
        out.add(part.replace(/\+/g, '-').replace(/\//g, '_'));
      }
    }
  }
  // each line of a multi-line secret (a PEM key, a JSON key file, a kubeconfig) is a secret of its own, in
  // every form, so it is hidden when the value is printed line by line, in pieces, or behind any prefix (BuildKit's
  // `#7 0.21 `): a stream passes each finished line on before the whole value could match
  if (/[\r\n]/.test(s)) {
    for (const line of s.split(/\r?\n|\r/)) {
      const t = line.trim();
      if (t.length >= LINE_FLOOR && t !== s) for (const f of encodedForms(t)) out.add(f);
    }
  }
  const forms = [...out].filter((f) => f.length >= PLAIN_FLOOR);
  if (formsCache.size > 5000) formsCache.clear();
  formsCache.set(s, forms);
  return forms;
}

function safeEncode(s: string): string {
  try {
    return encodeURIComponent(s);
  } catch {
    return s;
  }
}

/** base64 of bytes, from btoa (Node-only helpers are not used here: this runs in the browser too) */
function b64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/**
 * The base64 a value's bytes always produce, wherever they sit in a longer encoded blob: the whole encoding (with and
 * without padding) when it starts the blob, and for each alignment (0, 1 or 2 bytes of something else before it) only
 * the 4-character groups made of its own bytes alone, from the first group boundary inside it to its last whole group.
 */
function base64Pieces(bytes: Uint8Array): string[] {
  const whole = b64(bytes);
  const out = [whole, whole.replace(/(?<!=)=+$/, '')];
  for (let shift = 0; shift < 3; shift++) {
    const padded = new Uint8Array(shift + bytes.length);
    padded.set(bytes, shift);
    const enc = b64(padded);
    // a group starting with filler bytes is not the value's own; the last group may mix in what follows it
    const from = shift ? 4 : 0;
    const to = Math.floor((shift + bytes.length) / 3) * 4;
    if (to > from) out.push(enc.slice(from, to));
  }
  return out;
}

/** KEY=value lines (also "KEY: value" and "- KEY=value"), comments and blank lines dropped, quotes kept as written. */
export function parseEnv(text: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('- ')) line = line.slice(2).trim();
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    const colon = line.indexOf(': ');
    const at = eq >= 0 && (colon < 0 || eq < colon) ? eq : colon;
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    let value = line.slice(at + (at === colon ? 2 : 1)).trim();
    const hash = value.search(/\s#/);
    if (hash > 0 && !/^["']/.test(value)) value = value.slice(0, hash).trim();
    out.push({ key, value });
  }
  return out;
}

export function envToRecord(text: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const { key, value } of parseEnv(text)) r[key] = value.replace(/^(["'])(.*)\1$/, '$2');
  return r;
}

/** Non-empty, non-comment lines. */
export function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** The command convention: comment lines dropped, the rest joined with && (shell_mode keeps the script). */
export function joinCommand(command: string, shellMode = false): string {
  if (shellMode) return command;
  return lines(command).join(' && ');
}

/**
 * Whether every comma between two bits of a pattern belongs to the regular expression the first one opens: it stands
 * inside `{1,2}` or `[a,b]`. Reads no further than an expression may be long: past that it is refused as a whole.
 */
function commasBelong(bits: string[], from: number, to: number): boolean {
  let read = 0;
  let escaped = false;
  let set = false;
  let braces: 'none' | 'open' | 'digits' = 'none';
  for (let i = from; i < to; i++) {
    const bit = i === from ? bits[i]!.trim().replace(/^\\+/, '') : bits[i]!;
    for (const c of bit.trimEnd()) {
      if (set && !escaped) set = c !== ']';
      else if (!escaped && c === '[') set = true;
      if (!escaped && c === '{') braces = 'open';
      else braces = !escaped && braces !== 'none' && c >= '0' && c <= '9' ? 'digits' : 'none';
      escaped = !escaped && c === '\\';
    }
    if (!set && braces !== 'digits') return false;
    braces = 'none';
    read += bit.length + 1;
    if (read > LINEAR_REGEX_MAX) return true;
  }
  return true;
}
/**
 * The parts of a pattern: commas and new lines part them, but not a comma inside a regular expression between
 * backslashes. A part that opens one takes in what follows its comma when that closes it; over several commas only while
 * each stands inside braces or brackets, as a whole name between two others (`\\a, web-*, b\\`) is a name of its own.
 * The time grows with the pattern's length only.
 */
function patternParts(pattern: string): string[] {
  return String(pattern ?? '')
    .split('\n')
    .flatMap((line) => {
      const bits = line.split(',');
      const out: string[] = [];
      let end = 0; // the next bit after this one that ends in a backslash
      for (let i = 0; i < bits.length; i++) {
        if (end <= i) for (end = i + 1; end < bits.length && !bits[end]!.trimEnd().endsWith('\\');) end++;
        const bit = bits[i]!.trim();
        const opens = end < bits.length && bit.startsWith('\\') && regexBody(bit) === undefined;
        if (opens && (end === i + 1 || commasBelong(bits, i, end))) {
          out.push(
            bits
              .slice(i, end + 1)
              .join(',')
              .trim(),
          );
          i = end;
        } else out.push(bit);
      }
      return out;
    })
    .filter(Boolean);
}
/** the regular expression between backslashes (single or double), or undefined for a wildcard part */
const regexBody = (p: string) =>
  p.startsWith('\\\\') && p.endsWith('\\\\') && p.length > 4
    ? p.slice(2, -2)
    : p.startsWith('\\') && p.endsWith('\\') && p.length > 2
      ? p.slice(1, -1)
      : undefined;
/** a wildcard part as a whole-name expression: `*` any run, `?` one character, the rest literal */
const GLOB_MAX = 1000;
const globSource = (p: string) =>
  `^${p
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')}$`;
const compiledParts = new Map<string, LinearRegex | string>();
function partMatcher(p: string): LinearRegex | string {
  let m = compiledParts.get(p);
  if (m !== undefined) return m;
  const body = regexBody(p);
  try {
    m = body !== undefined ? linearRegex(body) : linearRegex(globSource(p), { max: GLOB_MAX });
  } catch (e) {
    m = `${p.length > 60 ? `${p.slice(0, 60)}…` : p}: ${(e as Error).message}`;
  }
  if (compiledParts.size >= 500) compiledParts.clear();
  compiledParts.set(p, m);
  return m;
}

/**
 * Batch patterns: "foo-*, \\^bar-.*$\\" – comma or newline separated; * and ? are wildcards; text between
 * double (or single) backslashes is a regex.
 *
 * Every part runs on the linear engine (linear-regex.ts), wildcards included, so no pattern backtracks:
 * the cost is at most the name's length times the pattern's. A regex it does not run (a backreference, a lookaround,
 * over 200 characters) matches nothing; patternProblem says why.
 */
export function matchesPattern(name: string, pattern: string): boolean {
  return patternParts(pattern).some((p) => {
    const m = partMatcher(p);
    return typeof m !== 'string' && m.test(name);
  });
}

/** Why a batch pattern cannot run (a part the linear engine refuses), or undefined. */
export function patternProblem(pattern: string): string | undefined {
  for (const p of patternParts(pattern)) {
    const m = partMatcher(p);
    if (typeof m === 'string') return m;
  }
  return undefined;
}

/**
 * Whether text typed into a repository search is an address rather than a search term: a URL (any scheme, or one
 * being typed: `https:`), an scp-style remote (`git@host:owner/name`), or text naming a host (`gitlab.example.com/…`,
 * `10.0.0.5:3000`, `localhost/…`). An address is chosen with Use and never sent to GitHub's search.
 */
export function looksLikeGitAddress(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return true;
  if (/^(?:https?|ssh|git|file)(?:\+[a-z]+)?:/i.test(t)) return true;
  if (/^[^\s@/:]+@[^\s/:]+:/.test(t)) return true;
  const host = String.raw`(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})`;
  if (new RegExp(String.raw`(?:^|[\s@])${host}(?::\d*)?/`, 'i').test(t)) return true;
  if (new RegExp(String.raw`(?:^|\s)${host}:\d`, 'i').test(t)) return true;
  if (new RegExp(String.raw`(?:^|\s)(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?:\s|$)`, 'i').test(t)) return true;
  return false;
}

/**
 * What is wrong with a new resource's name (undefined: nothing). The creation flows ask this, and Core
 * refuses the same when a resource is made. Every type: given, at most 120 characters, no control or invisible
 * formatting characters (a name is shown in terminals and pages). An app's name may hold spaces
 * and capitals: its compose project is made from it (slugify).
 */
export function resourceNameProblem(name: string): Coded | undefined {
  const n = name.trim();
  if (!n) return { code: 'err.resources.nameRequired' };
  if (n.length > 120) return { code: 'err.resources.nameTooLong' };
  if (/[\x00-\x1f\x7f-\x9f]|[\p{Cf}\p{Zl}\p{Zp}]/u.test(n)) return { code: 'err.resources.nameCharacters' };
  return undefined;
}

/** A safe name for folders, compose projects and container names. */
export function slugify(name: string): string {
  return (
    trimTrailing(
      name
        .toLowerCase()
        .replace(/[^a-z0-9_.-]+/g, '-')
        .replace(/^-+/, ''),
      '-',
    ).slice(0, 63) || 'unnamed'
  );
}

export function shortId(id: string, n = 12) {
  return id.replace(/^sha256:/, '').slice(0, n);
}

// ------------------------------------------------------------------ secrets in text compose reads
/**
 * Compose reads `$NAME` and `${NAME}` in a compose file and in an env file as variables: a secret value written there
 * as it is comes out cut (`ab$cd` → `ab`, with a warning that names `cd`). Written with `$` doubled it is read back
 * whole. Only secret values are escaped: a plain variable may carry `${...}` for compose on purpose.
 */
export const composeEscape = (v: string) => v.replace(/\$/g, () => '$$');

/**
 * Around the separator, compose strips space, tab, VT, FF, CR, U+0085 and U+00A0 (and JavaScript's `\s` is
 * another set): these patterns use compose's, and only spaces and tabs before the name, so an odd character makes a
 * line "not known" (fail closed) rather than read the other way.
 */
const SP = '[ \\t\\v\\f\\r\\u0085\\u00a0]*';
/** An env file line whose value is in single quotes: compose reads it literally (nothing to escape there). */
const SINGLE_QUOTED = new RegExp(`^${SP}(?:export[ \\t]+)?[A-Za-z_][A-Za-z0-9_.-]*${SP}[=:]${SP}'`);
/** A whole value in single quotes on its own line (`K='…'`, nothing after): compose takes `"`, `\` and `$` in it as they are. */
const ONE_LINE_SINGLE_QUOTED = new RegExp(`^${SP}(?:export[ \\t]+)?[A-Za-z_][A-Za-z0-9_.-]*${SP}[=:]${SP}'[^'\\n]*'[ \\t]*$`);

/**
 * Compose reads a quoted env value across lines, and reads past a closing quote as the next
 * statement. Rather than follow compose's reader, a line is trusted only when it is plainly whole: blank, a comment,
 * or one assignment (an ASCII name) whose value is unquoted, or quoted and closed on the line with nothing after it
 * but white space or a comment. From the first line that is not, nothing after it is trusted.
 */
const ASSIGNMENT = new RegExp(`^${SP}(?:export[ \\t]+)?[A-Za-z_][A-Za-z0-9_.-]*${SP}[=:]${SP}`);
const BLANK_OR_COMMENT = new RegExp(`^${SP}(?:#.*)?$`);
function plainlyWhole(line: string): boolean {
  const l = line.replace(/\r$/, '');
  if (BLANK_OR_COMMENT.test(l)) return true;
  const m = ASSIGNMENT.exec(l);
  if (!m) return false;
  const v = l.slice(m[0].length);
  if (v === '') return true;
  // a value that starts with white space, a control or a format character compose may read otherwise is not known
  //; letters, digits and symbols of any script are ordinary values
  if (v[0] !== '"' && v[0] !== "'") return !/^[\s\p{Z}\p{C}]/u.test(v);
  let i = 1;
  for (; i < v.length; i++) {
    if (v[i] === '\\') i++;
    else if (v[i] === v[0]) break;
  }
  // after the closing quote only spaces, tabs or a comment (JavaScript's \s takes more than compose does)
  return i < v.length && /^[ \t]*(?:#.*)?$/.test(v.slice(i + 1));
}

/** An env file line whose value begins with a quote. */
const QUOTED_VALUE = new RegExp(`${ASSIGNMENT.source}['"]`);
/**
 * `KEY=${{ secrets.S }}` and nothing else on the line, where compose would cut the secret or change it (a ` #` begins a
 * comment, white space at its ends goes, quotes and backslashes are read): the same line with its value in single quotes,
 * which gives it back whole. A line no quotes help stays as it is, and is refused by what looks at it next.
 */
function quotedForItsSecret(line: string, vars: Map<string, { value: string; is_secret: boolean }>): string {
  const masked = maskRefs(line);
  const at = ASSIGNMENT.exec(masked)?.[0].length;
  if (at === undefined) return line;
  const value = trimTrailingAny(line.slice(at), ' \t\r');
  const used = interpolate(value, vars).used;
  const v = used.length === 1 ? vars.get(used[0]!) : undefined;
  if (!v?.is_secret || interpolate(value, vars).text !== v.value) return line;
  const changes = v.value.includes(' #') || v.value !== v.value.trim() || /["\\]/.test(v.value);
  return changes && !/['\n\r]|\\$/.test(v.value) ? `${line.slice(0, at)}'${value}'` : line;
}

/**
 * A line that opens a single-quoted value is filled in parts. Only what lies inside the quotes is read
 * literally by compose; before them and after the closing quote compose reads the line as usual (`K='a' B=${{ secrets.S }}`
 * makes B unquoted), so a secret there gets `$$`.
 */
function fillSingleQuotedLine(
  line: string,
  vars: Map<string, { value: string; is_secret: boolean }>,
  escaped: Map<string, { value: string; is_secret: boolean }>,
): Interpolated {
  const masked = maskRefs(line);
  const m = SINGLE_QUOTED.exec(masked)!;
  const open = m[0].length; // just after the opening quote
  const close = masked.indexOf("'", open);
  const parts: [string, Map<string, { value: string; is_secret: boolean }>][] = [
    [line.slice(0, open), escaped],
    [close < 0 ? line.slice(open) : line.slice(open, close), vars],
    [close < 0 ? '' : line.slice(close), escaped],
  ];
  const rs = parts.map(([t, v]) => interpolate(t, v));
  return {
    text: rs.map((r) => r.text).join(''),
    used: [...new Set(rs.flatMap((r) => r.used))],
    missing: [...new Set(rs.flatMap((r) => r.missing))],
    secrets: [...new Set(rs.flatMap((r) => r.secrets))],
  };
}

/**
 * References filled into a compose file (`kind: 'compose'`, every value) or an env file (`kind: 'env'`, except in a
 * single-quoted value), secret values with `$` written as `$$`. Reports the plain values, like interpolate().
 */
export function interpolateForCompose(
  text: string,
  vars: Map<string, { value: string; is_secret: boolean }>,
  kind: 'compose' | 'env',
): Interpolated {
  // a value with a line break would be lines of its own in the file (a compose file's `privileged: true`,
  // an env file's `IMAGE=…`), written by whoever may set the value and not by whoever may change the app: refused,
  // secret or plain, naming the reference only
  const broken = refWithLineBreak(text, vars);
  if (broken) throw new Error(lineBreakRefusal(broken, kind === 'compose' ? 'a compose file' : 'an env file'));
  const escaped = new Map(
    [...vars].map(([k, v]) => [k, v.is_secret && v.value.includes('$') ? { ...v, value: composeEscape(v.value) } : v]),
  );
  const plainSecrets = (r: Interpolated) => ({
    ...r,
    secrets: r.secrets.map((s) => [...vars.values()].find((v) => v.is_secret && composeEscape(v.value) === s)?.value ?? s),
  });
  if (kind === 'compose') return plainSecrets(interpolate(text, escaped));
  const used = new Set<string>();
  const missing = new Set<string>();
  const secrets = new Set<string>();
  // after a line that is not plainly whole (as filled), no line is trusted: never whole, never
  // literal, so a secret there gets the full refusal and `$$`
  let untrusted = false;
  const out = text
    .split('\n')
    .map((written) => {
      const inside = untrusted;
      const line = inside ? written : quotedForItsSecret(written, vars);
      const opensSingle = SINGLE_QUOTED.test(maskRefs(line));
      const quoted = !inside && opensSingle;
      const r = quoted ? fillSingleQuotedLine(line, vars, escaped) : interpolate(line, escaped);
      // after a line Vigil cannot follow, a single-quoted value may be read literally or not: `$$` would be
      // wrong in one case and `$` in the other, so a secret with `$` there is refused, never written either way
      if (inside && opensSingle) {
        for (const name of r.used) {
          const v = vars.get(name);
          if (v?.is_secret && v.value.includes('$'))
            throw new Error(
              `The secret ${secretRef(name)} contains a $, and an earlier line of this env file is not one Vigil reads exactly as compose does, so it cannot tell whether compose reads it literally: simplify the lines above it, or set it in the compose file's environment`,
            );
        }
      }
      // whole as written and as filled: a plain value with a quote beside a secret would end the quoting early
      const whole = !inside && ONE_LINE_SINGLE_QUOTED.test(maskRefs(line)) && ONE_LINE_SINGLE_QUOTED.test(r.text);
      if (!r.text.split('\n').every(plainlyWhole)) untrusted = true;
      // compose's env-file reader ends or bends a value at a quote, a backslash or a line end,
      // and prints what follows in its error. A secret that would do so is refused, naming the variable (never its
      // value). a whole single-quoted value is read as it is, `"`, `\` and `$` included; there only a
      // single quote, a line break, or a backslash right before the closing quote (`\'` is read as an escaped quote)
      // cannot go in.
      for (const name of r.used) {
        const v = vars.get(name);
        if (!v?.is_secret) continue;
        if (whole) {
          if (/['\n\r]/.test(v.value) || /\\'\s*$/.test(r.text))
            throw new Error(
              `The secret ${secretRef(name)} contains a single quote or a line break, or ends with a backslash, which a single-quoted env value cannot hold: set it in the compose file's environment instead`,
            );
        } else if (/['"\\\n\r]/.test(v.value) || (v.value.includes(' #') && !QUOTED_VALUE.test(maskRefs(line)))) {
          throw new Error(
            `The secret ${secretRef(name)} contains a quote, a backslash, a # after a space or a line break, which this env file line cannot hold whole: write the line's value in single quotes (KEY='${secretRef(name).replace(/'/g, '"')}', nothing after it), or set it in the compose file's environment`,
          );
        }
      }
      r.used.forEach((x) => used.add(x));
      r.missing.forEach((x) => missing.add(x));
      plainSecrets(r).secrets.forEach((x) => secrets.add(x));
      return r.text;
    })
    .join('\n');
  return { text: out, used: [...used], missing: [...missing], secrets: [...secrets] };
}

/**
 * Text as Go's `%q` prints it (strconv.Quote, without the quotes): compose names what it could not read so. Named
 * escapes, `\xNN` for ASCII control bytes, `\uNNNN` for what Go does not print (format, separator and control
 * characters other than the space, and the Latin-1 controls and no-break space).
 */
export function goQuoted(s: string): string {
  const named: Record<string, string> = {
    '\\': '\\\\',
    '"': '\\"',
    '\n': '\\n',
    '\t': '\\t',
    '\r': '\\r',
    '\x07': '\\a',
    '\b': '\\b',
    '\f': '\\f',
    '\v': '\\v',
  };
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (named[ch]) out += named[ch];
    else if (c < 0x20 || c === 0x7f) out += `\\x${c.toString(16).padStart(2, '0')}`;
    else if (ch !== ' ' && (/[\p{C}\p{Z}]/u.test(ch) || (c >= 0x80 && c <= 0xa0) || c === 0xad))
      out += c > 0xffff ? `\\U${c.toString(16).padStart(8, '0')}` : `\\u${c.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out;
}

/**
 * Every form a secret comes back in from compose and YAML: as it is, with `$` doubled (`compose config` prints it so),
 * and YAML's single-quoted ('') and double-quoted (\" \\) escapes of both. For redact lists.
 */
export function secretForms(v: string): string[] {
  const out = new Set<string>([v]);
  for (const x of [v, composeEscape(v)]) {
    out.add(x);
    out.add(x.replace(/'/g, "''"));
    out.add(JSON.stringify(x).slice(1, -1));
    out.add(goQuoted(x));
    // which characters Go escapes depends on its own Unicode tables; pieces between any two characters
    // outside printable ASCII are hidden too, however those are printed
    for (const piece of x.split(/[^\x20-\x7e]/u)) {
      if (piece.length < 3 || piece === x) continue;
      out.add(piece);
      out.add(goQuoted(piece));
    }
    // a quote cuts a value in two for some readers: each piece of 3 characters or more is hidden too, also
    // as compose's errors print it, Go-quoted (with Go's own escapes)
    for (const piece of x.split(/['"]/)) {
      if (piece.length < 3 || piece === x) continue;
      out.add(piece);
      out.add(JSON.stringify(piece).slice(1, -1));
      out.add(goQuoted(piece));
    }
  }
  return [...out];
}

/**
 * Why a server can't be reached, in plain words: the agent's dialer says "connect ECONNREFUSED 10.0.0.5:8461"; a person
 * reads "Nothing answers at 10.0.0.5:8461". An error it does not know is given as it is, without its "connect " prefix.
 */
const REACH_WORDS = {
  en: {
    protocol: 'The {side} speaks {theirs}; this side speaks protocol {mine} only: ',
    side_agent: 'agent',
    side_core: 'Core',
    none: 'no protocol number',
    proto: 'protocol {n}',
    agent: "upgrade this agent to Core's version",
    core: "upgrade Core to this agent's version",
    refused: 'Nothing answers{at}',
    timeout: 'No answer in time{at}',
    unreach: 'No way to reach it{at}',
    noAddressFor: 'No address is known for {host}',
    noAddress: 'Its address is not known',
    cut: 'The connection was cut{at}',
    at: ' at {where}',
  },
  de: {
    protocol: '{side} spricht {theirs}; diese Seite spricht nur Protokoll {mine}: ',
    side_agent: 'Der Agent',
    side_core: 'Core',
    none: 'keine Protokollnummer',
    proto: 'Protokoll {n}',
    agent: 'Aktualisiere diesen Agent auf die Version von Core',
    core: 'Aktualisiere Core auf die Version dieses Agents',
    refused: 'Unter {where} antwortet nichts',
    timeout: 'Keine Antwort in der Zeit{at}',
    unreach: 'Kein Weg dorthin{at}',
    noAddressFor: 'Für {host} ist keine Adresse bekannt',
    noAddress: 'Seine Adresse ist nicht bekannt',
    cut: 'Die Verbindung wurde getrennt{at}',
    at: ' ({where})',
  },
} as const;

export function reachWords(error: unknown, locale: 'en' | 'de' = 'en'): string {
  const e = String(error ?? '')
    .trim()
    .replace(/^connect\s+/, '');
  if (!e) return '';
  const w = REACH_WORDS[locale] ?? REACH_WORDS.en;
  // a handshake refused for its protocol (handshake.ts protocolRefusal): the same sentence in the reader's
  // language, naming the side to upgrade
  const proto =
    /The (agent|Core) speaks (no protocol number|protocol (\d+)); this side speaks protocol (\d+) only: (upgrade this agent to Core's version|upgrade Core to this agent's version)/.exec(
      e,
    );
  if (proto) {
    const [, side, , n, mine, todo] = proto;
    const theirs = n ? w.proto.replace('{n}', n) : w.none;
    return (
      w.protocol
        .replace('{side}', side === 'agent' ? w.side_agent : w.side_core)
        .replace('{theirs}', theirs)
        .replace('{mine}', mine!) + (todo!.startsWith('upgrade this agent') ? w.agent : w.core)
    );
  }
  const at = e.match(/\s((?:\[[^\[\]]+\]|[\w.-]+):\d+)\b/)?.[1] ?? e.match(/(?:\[[^\[\]]+\]|(?<![\w.-])[\w.-]+):\d+/)?.[0];
  const where = at ? w.at.replace('{where}', at) : '';
  const say = (s: string) => s.replace('{at}', where).replace('{where}', at ?? '');
  if (/ECONNREFUSED/.test(e)) return locale === 'de' && !at ? 'Nichts antwortet' : say(w.refused);
  if (/ETIMEDOUT|timed? ?out/i.test(e)) return say(w.timeout);
  if (/EHOSTUNREACH|ENETUNREACH/.test(e)) return say(w.unreach);
  if (/ENOTFOUND|EAI_AGAIN/.test(e)) {
    // a name nobody could look up: say which
    const host = e.match(/(?:ENOTFOUND|EAI_AGAIN)\s+(\[[^\[\]]+\]|[\w.-]+)/)?.[1];
    return host ? w.noAddressFor.replace('{host}', host) : w.noAddress;
  }
  if (/ECONNRESET|EPIPE|socket hang up/i.test(e)) return say(w.cut);
  return e;
}

/**
 * A sentence that ends in a raw network error, in plain words: "Core cannot reach its agent: connect ECONNREFUSED
 * 127.0.0.1:8461" → "Nothing answers at 127.0.0.1:8461". A sentence with no error code in it comes back as it was.
 */
export function plainError(text: string | undefined, locale: 'en' | 'de' = 'en'): string {
  const s = String(text ?? '').trim();
  const m = /^(?:(.*?):\s*)?((?:connect\s+)?E[A-Z]{4,}\b.*)$/.exec(s);
  if (!m) return s;
  const said = reachWords(m[2], locale);
  return said && said !== m[2]!.replace(/^connect\s+/, '') ? said : s;
}

/**
 * Every raw network error in a text said in plain words where it stands: "ixpb-edge is not connected: connect
 * ECONNREFUSED 10.0.0.5:8461" → "ixpb-edge is not connected: nothing answers at 10.0.0.5:8461". What leads up to it is
 * kept (it says what failed); an error Vigil has no words for stays as it is.
 */
export function plainErrorsIn(text: string | undefined, locale: 'en' | 'de' = 'en'): string {
  return String(text ?? '').replace(
    /(?:connect\s+|getaddrinfo\s+)?\b(E[A-Z_]{4,})\b(?:\s+(?:\[[^\[\]]+\]|[\w.-]+:\d+|[\w-]+(?:\.[\w-]+)+))?/g,
    (m, _code, at: number) => {
      const w = reachWords(m, locale);
      if (!w || w === m.replace(/^connect\s+/, '')) return m;
      return at === 0 || locale !== 'en' ? w : w.charAt(0).toLowerCase() + w.slice(1);
    },
  );
}

/**
 * The line of a failure's output that says what went wrong. Output that ends in a stack trace ("Error: boom",
 * then "    at run (file:///…:3:9)" lines, then "Node.js v26.0.0") gives its error's message ("boom"), never a line of
 * the trace; other output its last line. Undefined when there is nothing.
 */
export function errorLine(text: string | undefined): string | undefined {
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  const at = lines.findIndex((l) => /^at\s+\S/.test(l));
  if (at > 0) {
    // the message may be on the line before the trace or, with a thrown value's code frame, a little above it
    const msg = lines[at - 1]!;
    return msg.replace(/^(?:Uncaught\s+)?(?:[A-Z]\w*)?(?:Error|Exception)(?:\s*\[[^\]]*\])?:\s*/, '') || msg;
  }
  if (at === 0) return undefined;
  return lines[lines.length - 1];
}

/**
 * A text at most `max` long, never cut inside a word: past it, it ends at the last word that fits with an ellipsis
 * ("…bind for 0.0.0.0:23866 failed: port is…"), not in the middle of one ("…fai").
 */
export function clipWords(text: string | undefined, max: number): string {
  const t = String(text ?? '').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.search(/(?<!\s)\s+\S*$/);
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).replace(/(?<![\s,;:.(–-])[\s,;:.(–-]+$/, '')}…`;
}
