#!/usr/bin/env node
/**
 * Fails on text a person reads that is not translated (npm run i18n:check; a step of ci.yml):
 *
 * - a JSX text, a user-visible attribute (title, aria-label, placeholder, label, the word-holding props of Vigil's
 *   components), a toast's or menu item's words, written as an English literal instead of a message
 *   (scripts/i18n/scan.mjs; `// i18n-ignore` lets one through on purpose, for what is not language);
 * - a string literal anywhere else in the web's UI code that reads as language and reaches the screen another way
 *   (a helper's `return 'encrypted'`, a ternary kept in a variable, a template, an array, an object field):
 *   scripts/i18n/stray.mjs, typed against packages/web/tsconfig.json; what is code is let through by the rules at the
 *   top of that file, and the rest by scripts/i18n/stray-allow.txt (`<file>\t<text>\t<reason>`);
 * - a key in en and not in de, or in de and not in en (the web's catalogs, packages/web/src/i18n, and Core's,
 *   packages/shared/src/i18n/core);
 * - a message whose values differ between the languages, or that does not parse;
 * - a German message that is the English word for word (unless it is only names and terms that are the same);
 * - a key no source names (a source that builds keys at run time says `// i18n-dynamic: <prefix>`), and a key under
 *   such a prefix whose rest no code can build;
 * - what German needs from a sentence built from parts (docs/i18n/GLOSSARY.de.md › Sätze mit Platzhaltern;
 *   scripts/i18n/render-check.mjs): every select on a type, level, state or other code rendered for every member in
 *   both languages (a member that falls to `other`, a branch in one language only, a `{` left over, the code shown as
 *   a word), a German article that does not fit its noun, an `other` that guesses a gender, an op's name unquoted in
 *   a German sentence, code that hands a type's word into a message;
 * - the glossary's Never list (BANNED in render-check.mjs) against scripts/i18n/baseline.txt: a match the baseline
 *   does not have fails, and so does a baselined match that is gone (`--shrink` takes those out and lowers the cap).
 *
 * `--list` prints every problem (default: the first 60 and the counts). `--shrink` rewrites the baseline without what
 * no longer matches.
 */
import fs from 'node:fs';
import { operations } from './i18n/operations.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from '@typescript/typescript6';
import { literalSites, catalogProblems } from './i18n/check-lib.mjs';
import {
  selectProblems,
  otherGuessProblems,
  opQuoteProblems,
  kindWordSites,
  catalogArticleProblems,
  bannedMatches,
  parseBaseline,
  compareBaseline,
} from './i18n/render-check.mjs';
import { straySites, parseAllow, reads as readsWords } from './i18n/stray.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const WEB = path.join(ROOT, 'packages/web/src');
const all = process.argv.includes('--list');

const walk = (d, out = []) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
};

// src/etro is Etro's (scripts/etro.mjs installs it): its bilingual messages ship with each component
const ETRO = path.join(WEB, 'etro');
const webFiles = walk(WEB).filter((f) => !f.includes(`${path.sep}i18n${path.sep}`) && !f.startsWith(ETRO + path.sep));
const sources = webFiles.map((f) => ({ name: path.relative(ROOT, f), code: fs.readFileSync(f, 'utf8') }));
const problems = [];
const same = new Set(
  fs
    .readFileSync(path.join(ROOT, 'scripts/i18n/same.txt'), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#')),
);
const literals = literalSites(sources);
problems.push(...literals);

const load = async (f) => (await import(pathToFileURL(f).href)).default;
const areas = (l) => fs.readdirSync(path.join(WEB, 'i18n', l)).filter((f) => f.endsWith('.ts') && f !== 'index.ts');
const webEn = {};
const webDe = {};
for (const a of areas('en')) Object.assign(webEn, await load(path.join(WEB, 'i18n/en', a)));
for (const a of areas('de')) Object.assign(webDe, await load(path.join(WEB, 'i18n/de', a)));

// stray English: the whole UI code, with the web app's types (a string a code-typed place takes is code)
const cfg = ts.getParsedCommandLineOfConfigFile(
  path.join(ROOT, 'packages/web/tsconfig.json'),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
);
const program = ts.createProgram({ rootNames: cfg.fileNames, options: { ...cfg.options, noEmit: true } });
const checker = program.getTypeChecker();
const allowFile = path.join(ROOT, 'scripts/i18n/stray-allow.txt');
const allow = parseAllow(fs.readFileSync(allowFile, 'utf8'));
const allowUsed = new Set();
const strays = [];
for (const s of sources) {
  for (const x of straySites(s.name, s.code, { checker, typedSrc: program.getSourceFile(path.join(ROOT, s.name)), messages: webEn })) {
    const shown = JSON.stringify(x.text.replace(/\s+/g, ' ').trim());
    const k = `${s.name}\t${shown}`;
    if (allow.has(k)) allowUsed.add(k);
    else strays.push(`${s.name}:${x.line} stray: ${shown.slice(0, 100)}`);
  }
}
// live 4: a table of English words in @vigil/shared shown by the web (KEY_ACCESS_WORD was: "Read only" on a German
// page). Every object or array the web imports from there whose strings read as language is reported, unless its line
// in stray-allow.txt (file `@vigil/shared`, text the name) says how it is said (a message per value, or it is code)
{
  const shared = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/index.ts')).href);
  const imported = new Set();
  for (const s of sources)
    for (const m of s.code.matchAll(/import \{([^}]*)\} from '@vigil\/shared'/g))
      for (const n of m[1].split(',')) {
        const x = n
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0];
        if (x) imported.add(x);
      }
  const strings = (v, depth = 0, out = []) => {
    if (depth > 3) return out;
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => strings(x, depth + 1, out));
    else if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype)
      Object.values(v).forEach((x) => strings(x, depth + 1, out));
    return out;
  };
  for (const n of [...imported].sort()) {
    const v = shared[n];
    if (!v || typeof v !== 'object') continue;
    const words = strings(v).filter(readsWords);
    if (!words.length) continue;
    const k = `@vigil/shared\t${JSON.stringify(n)}`;
    if (allow.has(k)) allowUsed.add(k);
    else
      strays.push(
        `@vigil/shared ${n}: a table of English words the web imports (${words
          .slice(0, 3)
          .map((w) => JSON.stringify(w))
          .join(', ')}): say each with a message`,
      );
  }
}
// an allowed string the check no longer finds is stale
const PORTING = fs.existsSync(path.join(ROOT, 'scripts/i18n/port-pending.txt'));
for (const k of allow.keys())
  if (!allowUsed.has(k) && !(PORTING && (k.startsWith('@vigil/shared\t') || !fs.existsSync(path.join(ROOT, k.split('\t')[0])))))
    problems.push(`scripts/i18n/stray-allow.txt: ${k.replaceAll('\t', ' ')}: no longer found (remove the line)`);
problems.push(...strays);
// ---------------------------------------------------------------- what a key built at run time can be
// every execution and every write, as the Updates list names them
const { EXECUTIONS } = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/executions.ts')).href);
const { writes, registered } = await operations();
// A key kept by a prefix (`i18n-dynamic: stage.`) is one the code can build only when its rest is a name the prefix's
// keys come from: a run's name for `op.` (every call Core registers, every execution and write, and each without its
// type, as a run's page shows it: DeployApp is "Deploy" on an app's), the words a relative time says for `when.`,
// for any other prefix, a string in Vigil's code (the web, Core, shared, the agent: `stage.Compose up` is the
// agent's "Compose up").
const { RESOURCE_TYPES } = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/common.ts')).href);
const runNames = [...registered, ...Object.keys(EXECUTIONS), ...writes];
const SOURCES = {
  'op.': new Set([
    ...runNames,
    ...runNames.flatMap((n) => RESOURCE_TYPES.filter((t) => n.endsWith(t) && n !== t).map((t) => n.slice(0, -t.length))),
  ]),
  'when.': new Set(
    Object.keys(webEn)
      .filter((k) => k.startsWith('when.'))
      .map((k) => k.slice(5)),
  ),
};
const LITERAL = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.JsxText,
]);
const said = new Set();
const catalogs = [`${path.sep}src${path.sep}i18n${path.sep}`, `${path.sep}i18n${path.sep}core${path.sep}`];
for (const f of [WEB, path.join(ROOT, 'packages/core/src'), path.join(ROOT, 'packages/shared/src')]
  .flatMap((d) => walk(d))
  .filter((f) => !catalogs.some((c) => f.includes(c)))) {
  const sf = ts.createSourceFile(
    f,
    fs.readFileSync(f, 'utf8'),
    ts.ScriptTarget.Latest,
    false,
    f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const visit = (n) => {
    if (LITERAL.has(n.kind)) said.add(n.text);
    n.forEachChild(visit);
  };
  visit(sf);
}
/** a Go file's strings, "…" and `…` (a comment is no string, a rune no quote) */
function goStrings(src) {
  const out = [];
  const to = (s, i) => (src.indexOf(s, i) === -1 ? src.length : src.indexOf(s, i));
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') i = to('\n', i);
    else if (c === '/' && src[i + 1] === '*') i = to('*/', i + 2) + 2;
    else if (c === '`') {
      const j = to('`', i + 1);
      out.push(src.slice(i + 1, j));
      i = j + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      if (c === '"') out.push(src.slice(i + 1, j));
      i = j + 1;
    } else i++;
  }
  return out;
}
const goFiles = (d, out = []) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) goFiles(p, out);
    else if (e.name.endsWith('.go') && !e.name.endsWith('_test.go')) out.push(p);
  }
  return out;
};
for (const f of goFiles(path.join(ROOT, 'agent'))) for (const x of goStrings(fs.readFileSync(f, 'utf8'))) said.add(x);
const built = (prefix, rest) => (SOURCES[prefix] ?? said).has(rest);

// ---------------------------------------------------------------- the web's catalogs
// the keys sources name, and the prefixes they build keys from
const text = sources.map((s) => s.code).join('\n');
const dynamic = [...text.matchAll(/i18n-dynamic:\s*([\w.,\s-]+)/g)].flatMap((m) => m[1].split(/[\s,]+/).filter((x) => x.includes('.')));
const usedIn = (code) => new Set([...code.matchAll(/['"`]([a-z][\w-]*\.[\w.-]+)['"`]/g)].map((m) => m[1]));
const usedWeb = usedIn(text);
problems.push(...catalogProblems({ en: webEn, de: webDe, used: usedWeb, dynamic, built, label: 'web', same }));

// every execution has its name in words (scripts/i18n/ops.mjs writes them)
for (const k of Object.keys(EXECUTIONS))
  if (!(`op.${k}` in webEn)) problems.push(`web: op.${k}: an execution without its name in words (node scripts/i18n/ops.mjs)`);
// live 4: every write's too, as the Updates list names it ("Create API key" was English on a German page)
for (const w of writes)
  if (!(`op.${w}` in webEn)) problems.push(`web: op.${w}: a write without its name in words (node scripts/i18n/ops.mjs)`);

// ---------------------------------------------------------------- Core's
const { CORE_EN } = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/i18n/core/en.ts')).href);
const { CORE_DE } = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/i18n/core/de.ts')).href);
const coreCode = [
  ...walk(path.join(ROOT, 'packages/core/src')),
  ...walk(path.join(ROOT, 'packages/shared/src')).filter((f) => !f.includes(`${path.sep}i18n${path.sep}core${path.sep}`)),
]
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n');
const coreDynamic = [...coreCode.matchAll(/i18n-dynamic:\s*([\w.,\s-]+)/g)].flatMap((m) =>
  m[1].split(/[\s,]+/).filter((x) => x.includes('.')),
);
const usedCore = new Set([...usedIn(coreCode), ...usedWeb]);
problems.push(
  ...catalogProblems({ en: CORE_EN, de: CORE_DE, used: usedCore, dynamic: [...coreDynamic, ...dynamic], built, label: 'core', same }),
);

// live 4: an English plural made by a suffix on a placeholder ("Reading the {word}s…"): a plural or a type is the
// message's own (ICU plural, a select per value), never `{x}s`
for (const [label, cat] of [
  ['web', webEn],
  ['core', CORE_EN],
]) {
  for (const [k, v] of Object.entries(cat))
    if (typeof v === 'string' && /\{[A-Za-z0-9_]+\}(?:s|es)\b/.test(v))
      problems.push(`${label}: ${k}: "{…}s" makes a plural in English: say it with an ICU plural or a select`);
}

// ---------------------------------------------------------------- sentences built from parts
const builtProblems = [
  ...selectProblems({ en: webEn, de: webDe, label: 'web' }),
  ...selectProblems({ en: CORE_EN, de: CORE_DE, label: 'core' }),
  ...otherGuessProblems(webDe, 'web'),
  ...otherGuessProblems(CORE_DE, 'core'),
  ...opQuoteProblems(webDe, 'web'),
  ...opQuoteProblems(CORE_DE, 'core'),
  ...catalogArticleProblems(webDe, 'web'),
  ...catalogArticleProblems(CORE_DE, 'core'),
  ...kindWordSites(sources),
];
problems.push(...builtProblems);

// the glossary's Never list, against the baseline: it may only shrink
const BASELINE = path.join(ROOT, 'scripts/i18n/baseline.txt');
const baselineHeader =
  "# The glossary's Never list (docs/i18n/GLOSSARY.de.md), matched when the check came in: one line per key, its\n# patterns by language. Fix a message, then `node scripts/i18n-check.mjs --shrink`. A line with `# why` is right in\n# context. The cap is the number of lines without a why: --shrink lowers it, nothing may raise it.\n";
const banned = compareBaseline(
  bannedMatches({ en: { ...webEn, ...CORE_EN }, de: { ...webDe, ...CORE_DE } }),
  parseBaseline(fs.existsSync(BASELINE) ? fs.readFileSync(BASELINE, 'utf8') : ''),
  baselineHeader,
);
if (process.argv.includes('--shrink')) {
  fs.writeFileSync(BASELINE, banned.text);
  console.log(`scripts/i18n/baseline.txt: ${banned.size} keys, ${banned.stale.length} stale patterns taken out`);
} else {
  for (const x of banned.fresh)
    problems.push(`baseline: ${x}: a pattern the glossary's Never list names (scripts/i18n/render-check.mjs BANNED): fix the message`);
  for (const x of banned.stale) problems.push(`baseline: ${x}: no longer matches: node scripts/i18n-check.mjs --shrink`);
  if (banned.over) problems.push(`baseline: ${banned.over} more lines without a reason than its cap: the baseline only shrinks`);
}

const keys = Object.keys(webEn).length + Object.keys(CORE_EN).length;
const deKeys = Object.keys(webDe).length + Object.keys(CORE_DE).length;
if (problems.length) {
  for (const p of all ? problems : problems.slice(0, 60)) console.log(p);
  const count = (re) => problems.filter((p) => re.test(p)).length;
  console.log(
    `\ni18n-check: ${problems.length} problems — ${literals.length} literals, ${strays.length} stray, ${builtProblems.length} built from parts, ${banned.fresh.length} new and ${banned.stale.length} stale against the baseline, ${count(/missing in de/)} keys missing in de, ${count(/values differ/)} with other values, ${count(/word for word/)} word for word, ${count(/unused/)} unused, ${count(/not a valid/)} invalid (${keys} keys, ${deKeys} in German)`,
  );
  process.exit(1);
}
console.log(
  `i18n-check: ${sources.length} files, ${keys} keys in en and de, no literals, no stray English (${allow.size} allowed in stray-allow.txt), every type select whole, ${banned.size} keys in the baseline`,
);
