#!/usr/bin/env node
/**
 * Turns the English in web source files into messages: `node scripts/i18n/extract.mjs <area> <file…> [--dry]`.
 *
 * Each site scan.mjs finds becomes `t('<area>.<key>')` (a JSX text, an attribute, a string in a JSX expression or a
 * call) or a getter `get label() { return t('…'); }` (an object's property, so a list made once still follows the
 * language). A run of JSX children that is one sentence (text, simple values, inline elements like <b> or <A>) becomes
 * ONE message: `{t('k', { n: count() })}`, or `<Msg k="…" values={{ link: (s) => <A href="…">{s}</A> }} />` with
 * parts, so the German can order the sentence its own way. Templates give their values names (`${failing()} failing`
 * → "{failing} failing"); `plural(n, 'server')` inside one becomes an ICU plural.
 *
 * The English goes into packages/web/src/i18n/en/<area>.ts (one key per line; the same English in an area reuses its
 * key). A local binding named `t` is renamed (`it`) so the import is not shadowed. What it could not join is listed
 * (fragments) for a person to look at; the German is written by a person (de/<area>.ts).
 */
import ts from '@typescript/typescript6';
import fs from 'node:fs';
import path from 'node:path';
import { scan, isLanguage, devOnly } from './scan.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const WEB = path.join(ROOT, 'packages/web/src');
const args = process.argv.slice(2);
const dry = args.includes('--dry');
const [area, ...files] = args.filter((a) => !a.startsWith('--'));
if (!area || !files.length) {
  console.error('usage: extract.mjs <area> <file…> [--dry]');
  process.exit(2);
}

// ---------------------------------------------------------------- the area's catalog
const catFile = path.join(WEB, 'i18n/en', `${area}.ts`);
const catalog = new Map(); // key → English
if (fs.existsSync(catFile)) {
  for (const m of fs.readFileSync(catFile, 'utf8').matchAll(/^\s*'([^']+)': (".*"),$/gm)) catalog.set(m[1], JSON.parse(m[2]));
}
const byText = new Map([...catalog].map(([k, v]) => [v, k]));

function slug(text) {
  const words = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\{(\w+)[^}]*\}/g, ' $1 ')
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 5);
  const s = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join('');
  return s.replace(/^[^a-z]+/, '') || 'text';
}
function keyFor(text) {
  const had = byText.get(text);
  if (had) return had;
  const base = `${area}.${slug(text)}`;
  let k = base;
  for (let i = 2; catalog.has(k); i++) k = `${base}${i}`;
  catalog.set(k, text);
  byText.set(text, k);
  return k;
}

// ---------------------------------------------------------------- message text
/** plain words as an ICU message: braces and tags quoted, a doubled apostrophe kept */
const esc = (s) =>
  /[{}<]/.test(s)
    ? s
        .replace(/'/g, "''")
        .replace(/([{}])/g, "'$1'")
        .replace(/<(?=\/?[A-Za-z][A-Za-z0-9]*>)/g, "'<'")
    : s.replace(/''/g, "''''");
/** JSX's own whitespace rule for a text child: lines trimmed, blank lines gone, joined by a space */
function jsxClean(raw) {
  const lines = raw.split(/\r?\n/);
  if (lines.length === 1) return raw;
  const out = [];
  lines.forEach((l, i) => {
    let s = l;
    if (i > 0) s = s.replace(/^[ \t]+/, '');
    if (i < lines.length - 1) s = s.replace(/[ \t]+$/, '');
    if (s) out.push(s);
  });
  return out.join(' ');
}
const ENT = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  rarr: '→',
  larr: '←',
  middot: '·',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  times: '×',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  thinsp: ' ',
};
const decode = (s) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? m),
  );

// ---------------------------------------------------------------- values
const SIMPLE = (e) => {
  // a value that is text or a number, never an element: no JSX inside, no words inside
  let ok = true;
  const walk = (n) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n))
      ok = false;
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && isLanguage(n.text)) ok = false;
    if (ts.isTemplateExpression(n)) ok = false;
    ts.forEachChild(n, walk);
  };
  walk(e);
  return ok;
};
function nameFor(e, src) {
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return nameFor(e.expression, src);
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text === 'length' ? `${nameFor(e.expression, src)}Count` : e.name.text;
  if (ts.isElementAccessExpression(e)) return nameFor(e.expression, src);
  if (ts.isCallExpression(e)) {
    const c = e.expression;
    const n = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : 'v';
    if (['String', 'Number', 'toLocaleString', 'toString', 'trim'].includes(n))
      return e.arguments[0] ? nameFor(e.arguments[0], src) : ts.isPropertyAccessExpression(c) ? nameFor(c.expression, src) : 'v';
    return n;
  }
  if (
    ts.isBinaryExpression(e) &&
    [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken].includes(
      e.operatorToken.kind,
    )
  )
    return 'n';
  if (ts.isBinaryExpression(e)) return nameFor(e.left, src);
  if (ts.isConditionalExpression(e)) return nameFor(e.whenTrue, src);
  return 'v';
}
/** a set of named values for one message: the same expression keeps one name */
function valueBag(src) {
  const names = new Map(); // name → expr text
  return {
    add(e, override) {
      const text = override ?? e.getText(src);
      let base = nameFor(e, src).replace(/[^A-Za-z0-9_]/g, '') || 'v';
      if (/^[0-9]/.test(base)) base = `v${base}`;
      for (let i = 1; ; i++) {
        const n = i === 1 ? base : `${base}${i}`;
        if (!names.has(n)) {
          names.set(n, text);
          return n;
        }
        if (names.get(n) === text) return n;
      }
    },
    obj() {
      if (!names.size) return '';
      return `{ ${[...names].map(([n, x]) => (n === x ? n : `${n}: ${x}`)).join(', ')} }`;
    },
    size: () => names.size,
  };
}
/** `plural(n, 'server')` / `plural(n, 'entry', 'entries')`: an ICU plural on n */
function pluralCall(e) {
  if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression) || e.expression.text !== 'plural') return null;
  const [n, one, many] = e.arguments;
  if (!n || !one || !ts.isStringLiteral(one) || (many && !ts.isStringLiteral(many))) return null;
  return { n, one: one.text, many: many ? many.text : `${one.text}s` };
}

class Manual extends Error {}
/** nested words (`${a ? ` by ${who}` : ''}`) become messages of their own, joined into the outer one as a value */
const NESTED = process.argv.includes('--nested');

/** an expression's text with every phrase inside it (a string or a template with words) made a message */
function words(expr, src) {
  const edits = [];
  const visit = (n) => {
    if (
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) &&
      isLanguage(ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((x) => x.literal.text).join(' ') : n.text)
    ) {
      if (ts.isCallExpression(n.parent) && ts.isIdentifier(n.parent.expression) && ['t', 'tk'].includes(n.parent.expression.text)) return;
      if (
        devOnly(n) ||
        (ts.isCallExpression(n.parent) &&
          !/^(toast|say|ask|setErr|setError|fail|warn)$/.test(ts.isIdentifier(n.parent.expression) ? n.parent.expression.text : ''))
      )
        return;
      const bag = valueBag(src);
      const msg = template(n, src, bag).trim();
      if (!msg) return;
      const key = keyFor(msg);
      const head = ts.isTemplateExpression(n) ? n.head.text : n.text;
      const tail = ts.isTemplateExpression(n) ? n.templateSpans.at(-1).literal.text : n.text;
      const lead = /^[ \u00a0]+/.exec(head)?.[0] ?? '';
      const trail = /[ \u00a0]+$/.exec(tail)?.[0] ?? '';
      const bare = `t('${key}'${bag.size() ? `, ${bag.obj()}` : ''})`;
      edits.push({
        s: n.getStart(src),
        e: n.getEnd(),
        t: lead || trail ? `(${lead ? `'${lead}' + ` : ''}${bare}${trail ? ` + '${trail}'` : ''})` : bare,
      });
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(expr);
  let text = expr.getText(src);
  const base = expr.getStart(src);
  for (const e of edits.sort((a, b) => b.s - a.s)) text = text.slice(0, e.s - base) + e.t + text.slice(e.e - base);
  return text;
}

/** a template's text as a message with its values named */
function template(node, src, bag) {
  if (!ts.isTemplateExpression(node)) return esc(node.text);
  let msg = esc(node.head.text);
  for (const span of node.templateSpans) {
    const p = pluralCall(span.expression);
    if (p) {
      const n = bag.add(p.n);
      msg += `{${n}, plural, one {# ${esc(p.one)}} other {# ${esc(p.many)}}}`;
    } else if (SIMPLE(span.expression)) msg += `{${bag.add(span.expression)}}`;
    else if (NESTED) msg += `{${bag.add(span.expression, words(span.expression, src))}}`;
    else throw new Manual();
    msg += esc(span.literal.text);
  }
  return msg;
}

// ---------------------------------------------------------------- one sentence of JSX children
const INLINE = new Set([
  'b',
  'strong',
  'em',
  'i',
  'code',
  'kbd',
  'A',
  'a',
  'span',
  'small',
  'mark',
  'abbr',
  'time',
  'q',
  'u',
  's',
  'Mono',
  'Code',
]);
function tagName(el) {
  const t = el.openingElement.tagName.getText();
  return t === 'A' || t === 'a' ? 'link' : t.toLowerCase();
}
/** children that are one sentence → { msg, bag, tags[] }; null when they are not */
function sentence(children, src) {
  const bag = valueBag(src);
  const tags = [];
  const used = new Map();
  let msg = '';
  let words = false;
  const textPiece = (c) => {
    const s = decode(jsxClean(c.text));
    if (isLanguage(s)) words = true;
    return esc(s);
  };
  for (const c of children) {
    if (ts.isJsxText(c)) msg += textPiece(c);
    else if (ts.isJsxExpression(c)) {
      if (!c.expression) continue; // a comment
      const e = c.expression;
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
        if (isLanguage(e.text)) words = true;
        msg += esc(e.text);
      } else if (ts.isTemplateExpression(e)) {
        try {
          msg += template(e, src, bag);
        } catch {
          return null;
        }
        words = true;
      } else if (SIMPLE(e)) {
        const p = pluralCall(e);
        if (p) msg += `{${bag.add(p.n)}, plural, one {# ${esc(p.one)}} other {# ${esc(p.many)}}}`;
        else msg += `{${bag.add(e)}}`;
      } else return null;
    } else if (ts.isJsxElement(c) && INLINE.has(c.openingElement.tagName.getText())) {
      let inner = '';
      for (const g of c.children) {
        if (ts.isJsxText(g)) inner += textPiece(g);
        else if (ts.isJsxExpression(g) && g.expression && SIMPLE(g.expression)) inner += `{${bag.add(g.expression)}}`;
        else if (ts.isJsxExpression(g) && !g.expression) continue;
        else return null;
      }
      let name = tagName(c);
      const n = (used.get(name) ?? 0) + 1;
      used.set(name, n);
      if (n > 1) name += n;
      tags.push({ name, open: c.openingElement.getText(src), close: c.closingElement.getText(src) });
      msg += `<${name}>${inner}</${name}>`;
    } else return null;
  }
  if (!words) return null;
  return { msg: msg.replace(/^\s+|\s+$/g, ''), bag, tags };
}

/** inside a function (run when it is called, so it reads the language then), not made once when the file loads */
function inFunction(n) {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p) || ts.isGetAccessor(p)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- the file
const report = [];
let made = 0;
for (const file of files) {
  const abs = path.resolve(file);
  let code = fs.readFileSync(abs, 'utf8');
  code = renameLocalT(abs, code);
  const { src, sites } = scan(abs, code);
  const edits = []; // { start, end, text }
  const covered = []; // [start, end] ranges a sentence took
  const inside = (n) => covered.some(([s, e]) => n.getStart(src) >= s && n.getEnd() <= e);
  let needMsg = false;

  // sentences first: elements whose children are one sentence with values or inline elements
  const visit = (n) => {
    if ((ts.isJsxElement(n) || ts.isJsxFragment(n)) && !inside(n)) {
      const kids = n.children.filter((c) => !(ts.isJsxText(c) && !c.text.trim() && /\n/.test(c.text)));
      const hasText = kids.some((c) => ts.isJsxText(c) && isLanguage(c.text));
      const several = kids.length > 1;
      if (hasText && several) {
        const s = sentence(kids, src);
        if (s) {
          const start = kids[0].getStart(src);
          const end = kids[kids.length - 1].getEnd();
          const key = keyFor(s.msg);
          let text;
          if (s.tags.length) {
            needMsg = true;
            const vals = [];
            const o = s.bag.obj();
            if (o) vals.push(o.slice(2, -2));
            for (const tg of s.tags) vals.push(`${tg.name}: (inner) => ${tg.open}{inner}${tg.close}`);
            text = `<Msg k="${key}" values={{ ${vals.join(', ')} }} />`;
          } else text = `{t('${key}'${s.bag.size() ? `, ${s.bag.obj()}` : ''})}`;
          // keep a space that JSX would have kept at either end
          const first = kids[0];
          const last = kids[kids.length - 1];
          const lead = ts.isJsxText(first) && /^[ \t]+\S/.test(first.text) ? "{' '}" : '';
          const trail = ts.isJsxText(last) && /\S[ \t]+$/.test(last.text) ? "{' '}" : '';
          edits.push({ start, end, text: lead + text + trail });
          covered.push([start, end]);
          made++;
          return;
        }
        report.push(
          `${path.relative(ROOT, abs)}:${src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1} fragments: ${n.getText(src).replace(/\s+/g, ' ').slice(0, 140)}`,
        );
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(src);

  // a site inside another (an inner phrase of an outer template) is the outer one's: it is done with it
  const outer = sites.filter(
    (a) =>
      !sites.some(
        (b) =>
          b !== a &&
          b.node.getStart(src) <= a.node.getStart(src) &&
          b.node.getEnd() >= a.node.getEnd() &&
          (b.node.getStart(src) !== a.node.getStart(src) || b.node.getEnd() !== a.node.getEnd()),
      ),
  );
  for (const site of outer) {
    const n = site.node;
    if (inside(n)) continue;
    made++;
    if (site.kind === 'text') {
      const raw = n.text;
      const clean = decode(jsxClean(raw)).trim();
      const key = keyFor(esc(clean));
      const lead = raw.match(/^\s*/)[0];
      const trail = raw.match(/\s*$/)[0];
      edits.push({ start: n.getStart(src), end: n.getEnd(), text: `${lead}{t('${key}')}${trail}` });
      continue;
    }
    const bag = valueBag(src);
    let msg;
    try {
      msg = template(n, src, bag).trim();
    } catch {
      made--;
      report.push(`${path.relative(ROOT, abs)}:${site.line} by hand: ${n.getText(src).replace(/\s+/g, ' ').slice(0, 140)}`);
      continue;
    }
    const key = keyFor(msg);
    // a space at either end is the sentence's joint with what is beside it: kept outside the message
    const rawText = ts.isTemplateExpression(n) ? n.head.text + (n.templateSpans.at(-1)?.literal.text ?? '') : n.text;
    const lead = /^[ \u00a0]+/.exec(ts.isTemplateExpression(n) ? n.head.text : rawText)?.[0] ?? '';
    const trail = /[ \u00a0]+$/.exec(ts.isTemplateExpression(n) ? (n.templateSpans.at(-1)?.literal.text ?? '') : rawText)?.[0] ?? '';
    const bare = `t('${key}'${bag.size() ? `, ${bag.obj()}` : ''})`;
    const call = lead || trail ? `(${lead ? `'${lead}' + ` : ''}${bare}${trail ? ` + '${trail}'` : ''})` : bare;
    const p = n.parent;
    if (ts.isJsxAttribute(p)) edits.push({ start: n.getStart(src), end: n.getEnd(), text: `{${call}}` });
    else if ((site.kind === 'prop' || site.kind === 'prose') && ts.isPropertyAssignment(p) && p.initializer === n)
      edits.push({ start: p.getStart(src), end: p.getEnd(), text: `get ${p.name.getText(src)}() { return ${call}; }` });
    else if (!inFunction(n)) {
      made--;
      report.push(
        `${path.relative(ROOT, abs)}:${site.line} by hand (made once, at load): ${n.getText(src).replace(/\s+/g, ' ').slice(0, 140)}`,
      );
    } else edits.push({ start: n.getStart(src), end: n.getEnd(), text: call });
  }
  if (!edits.length) continue;
  edits.sort((a, b) => b.start - a.start);
  let out = code;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  out = addImport(abs, out, needMsg);
  if (!dry) fs.writeFileSync(abs, out);
}

function addImport(abs, code, needMsg) {
  const rel = path.relative(path.dirname(abs), path.join(WEB, 'i18n')).replace(/\\/g, '/');
  const spec = rel.startsWith('.') ? rel : `./${rel}`;
  const want = ['t', ...(needMsg ? ['Msg'] : [])];
  const re = new RegExp(`import \\{([^}]*)\\} from '${spec.replace(/[.]/g, '\\.')}';`);
  const m = re.exec(code);
  if (m) {
    const have = m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const all = [...new Set([...have, ...want])];
    return code.replace(m[0], `import { ${all.join(', ')} } from '${spec}';`);
  }
  // after the last import
  const imports = [...code.matchAll(/^import [^;]+;$/gms)];
  const at = imports.length ? imports[imports.length - 1].index + imports[imports.length - 1][0].length : 0;
  return `${code.slice(0, at)}\nimport { ${want.join(', ')} } from '${spec}';${code.slice(at)}`;
}

/** every local binding named `t` (a parameter, a variable) renamed, so `t()` stays the messages' */
function renameLocalT(abs, code) {
  const host = {
    getScriptFileNames: () => [abs],
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) =>
      f === abs
        ? ts.ScriptSnapshot.fromString(code)
        : fs.existsSync(f)
          ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8'))
          : undefined,
    getCurrentDirectory: () => ROOT,
    getCompilationSettings: () => ({ jsx: ts.JsxEmit.Preserve, allowJs: false, noResolve: true, target: ts.ScriptTarget.Latest }),
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => f === abs || fs.existsSync(f),
    readFile: (f) => (f === abs ? code : fs.readFileSync(f, 'utf8')),
  };
  const ls = ts.createLanguageService(host);
  const src = ls.getProgram().getSourceFile(abs);
  const decls = [];
  const visit = (n) => {
    if (
      (ts.isParameter(n) ||
        ts.isVariableDeclaration(n) ||
        ts.isBindingElement(n) ||
        (ts.isImportSpecifier(n) && !/i18n(\/t)?'$/.test(n.parent.parent.parent.moduleSpecifier.getText(src)))) &&
      ts.isIdentifier(n.name) &&
      n.name.text === 't'
    )
      decls.push(n.name.getStart(src));
    ts.forEachChild(n, visit);
  };
  visit(src);
  if (!decls.length) return code;
  let taken = false;
  const look = (n) => {
    if (ts.isIdentifier(n) && n.text === 'it') taken = true;
    ts.forEachChild(n, look);
  };
  look(src);
  const free = taken ? 'tt' : 'it';
  const edits = new Map();
  for (const pos of decls)
    for (const loc of ls.findRenameLocations(abs, pos, false, false, { providePrefixAndSuffixTextForRename: true }) ?? []) {
      edits.set(loc.textSpan.start, {
        start: loc.textSpan.start,
        end: loc.textSpan.start + loc.textSpan.length,
        text: `${loc.prefixText ?? ''}${free}${loc.suffixText ?? ''}`,
      });
    }
  let out = code;
  for (const e of [...edits.values()].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

// ---------------------------------------------------------------- write the catalog
if (!dry) {
  const lines = [...catalog].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`);
  fs.mkdirSync(path.dirname(catFile), { recursive: true });
  fs.writeFileSync(
    catFile,
    `/** ${area}: English, the source (scripts/i18n/extract.mjs adds keys; edit the words freely, keep the keys). */\nexport default {\n${lines.join('\n')}\n};\n`,
  );
}
const fragFile = path.join(ROOT, '.reports/i18n/fragments.txt');
if (report.length && !dry) {
  fs.mkdirSync(path.dirname(fragFile), { recursive: true });
  fs.appendFileSync(fragFile, report.join('\n') + '\n');
}
console.log(`${area}: ${made} sites, ${catalog.size} keys${report.length ? `, ${report.length} fragments to look at` : ''}`);
