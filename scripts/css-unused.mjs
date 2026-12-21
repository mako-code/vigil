// Every class the web app's stylesheets style is one something can put on an element. Exits 1 on a class selector in
// packages/web/src/**/*.css that nothing names:
//   - not the web app's own code (src, index.html, public/*.js), as a word anywhere in it;
//   - not the code of CodeMirror, xterm or Lezer, whose elements Vigil's CSS restyles;
//   - not a class the code builds from a prefix (`sky-m${i}` or 'tone-' + x keeps every class that starts so);
// and on a stylesheet nothing imports. A rule whose every selector needs such a class goes; a selector list keeps
// only its live selectors.
//   node scripts/css-unused.mjs
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, basename } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'packages/web');
const walk = (dir, ok, out = []) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') walk(p, ok, out);
    } else if (ok(e.name)) out.push(p);
  }
  return out;
};
const read = (f) => readFileSync(f, 'utf8');

const sheets = walk(join(WEB, 'src'), (n) => n.endsWith('.css'));
const code = [
  ...walk(join(WEB, 'src'), (n) => /\.(tsx?|m?js)$/.test(n)),
  join(WEB, 'index.html'),
  ...walk(join(WEB, 'public'), (n) => n.endsWith('.js')),
]
  .map(read)
  .join('\n');
const restyled = ['@codemirror', '@xterm', '@lezer']
  .flatMap((d) => walk(join(ROOT, 'node_modules', d), (n) => /\.(c?m?js|jsx|tsx|html)$/.test(n)))
  .map(read)
  .join('\n');

const words = (s) => new Set(s.match(/[A-Za-z_][\w-]*/g));
const named = words(code);
const theirs = words(restyled);
// a class-like word (it has a hyphen) right before `${` or `' +`: `tone-${x}`, `sky-m${i}`, 'pl-' + kind
const prefixes = [...new Set([...code.matchAll(/[`'"\s]([a-z]\w*-[\w-]*)(?:\$\{|['"]\s*\+)/g)].map((m) => m[1]))];
const live = (c) => named.has(c) || theirs.has(c) || prefixes.some((p) => c.startsWith(p));

const problems = [];
for (const f of sheets) {
  const src = read(f).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  for (const m of src.matchAll(/([^{}]*)\{/g)) {
    // a rule's selectors: the text before its `{`, after the last statement (`@import …;`), never an at-rule's
    const at = m.index + m[1].lastIndexOf(';') + 1;
    const prelude = m[1].slice(m[1].lastIndexOf(';') + 1);
    if (prelude.trim().startsWith('@')) continue;
    const line = src.slice(0, at + prelude.search(/\S/)).split('\n').length;
    const classes = new Set([...prelude.replace(/\[[^\]]*\]/g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((x) => x[1]));
    for (const c of classes) if (!live(c)) problems.push(`${relative(ROOT, f)}:${line} .${c}: no code names this class`);
  }
}
const imports = code + sheets.map(read).join('\n');
for (const f of sheets) {
  const b = basename(f).replace(/\./g, '\\.');
  if (!new RegExp(`['"/]${b}['"]`).test(imports)) problems.push(`${relative(ROOT, f)}: nothing imports this stylesheet`);
}

if (problems.length) {
  for (const p of problems) console.log(p);
  console.log(
    `\ncss-unused: ${problems.length} problems. Delete the rule, or the selector from its list (a class built at run time needs its prefix in the code, \`name-\${x}\`)`,
  );
  process.exit(1);
}
console.log(`css-unused: ${sheets.length} stylesheets, every class selector named by the code`);
