// Every route of the web app, read from its route table without running it: the patterns (`/apps/:id`), and for each
// the components it renders and the modules they come from. A scan of the source (`route('/apps/:id', page(…))` in
// packages/web/src/routes.tsx), as long as the paths are string literals.
//
//   node scripts/route-inventory.mjs [--file packages/web/src/routes.tsx] [--json]
//     prints one pattern a line (--json: [{ pattern, components: [{ name, module }] }])
//   import { routeInventory } from './route-inventory.mjs'
//
// What counts as a route: a string literal right after `route(`, `path:`, `path=` or `path={`. A template literal such
// as `/${SLUG[t]}` is expanded over the string values of the object `SLUG` declared anywhere under the source root
// (the loop over resource types); any other `${…}` stays in the pattern as a `:param`. Relative paths (`apps/:id`) are read as absolute (`/apps/:id`): nested route
// trees are not joined.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
export const DEFAULT_ROUTES = join(repo, 'packages/web/src/routes.tsx');

/** every .ts/.tsx/.js/.jsx file under a folder */
export function sourceFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e !== 'node_modules' && !e.startsWith('.')) out.push(...sourceFiles(p));
    } else if (/\.(tsx?|jsx?|mjs)$/.test(e) && !/\.d\.ts$/.test(e)) out.push(p);
  }
  return out;
}

/** the source root of a routes file: the nearest `src` folder above it, else its own folder */
export function srcRootOf(file) {
  let d = dirname(file);
  while (d !== dirname(d)) {
    if (d.endsWith('/src')) return d;
    d = dirname(d);
  }
  return dirname(file);
}

/** string values of `const NAME … = { … }` in any file under root */
function objectValues(root, name) {
  for (const f of sourceFiles(root)) {
    const text = readFileSync(f, 'utf8');
    const m = new RegExp(`\\b(?:const|let|var)\\s+${name}\\b[^=]*=\\s*\\{([\\s\\S]*?)\\}`).exec(text);
    if (m) return [...m[1].matchAll(/:\s*(['"])([^'"]*)\1/g)].map((x) => x[2]);
  }
  return null;
}

const ROUTE_LITERAL = /(?:\broute\s*\(\s*|\bpath\s*:\s*|\bpath\s*=\s*\{?\s*)(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g;

/** the module a component name comes from in this file: a lazy `const X = …import('./m')…` or `import { X } from './m'` */
function moduleOf(text, file, name) {
  const lazy = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=[^;\\n]*?import\\(\\s*['"]([^'"]+)['"]`).exec(text);
  const spec =
    lazy?.[1] ??
    new RegExp(`import\\s+(?:${name}|\\{[^}]*\\b${name}\\b[^}]*\\}|${name}\\s*,\\s*\\{[^}]*\\})\\s+from\\s+['"]([^'"]+)['"]`).exec(
      text,
    )?.[1];
  return spec ? resolveImport(file, spec) : null;
}

const EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];
/** a relative (or `@/`-rooted) import to a file under the source root; null for a package */
export function resolveImport(from, spec, root = srcRootOf(from)) {
  let base;
  if (spec.startsWith('.')) base = resolve(dirname(from), spec);
  else if (spec.startsWith('@/') || spec.startsWith('~/')) base = join(root, spec.slice(2));
  else return null;
  for (const e of EXTS) {
    const p = base.replace(/\.(js|jsx)$/, '') + e;
    if (existsSync(p) && statSync(p).isFile()) return p;
    if (existsSync(base + e) && statSync(base + e).isFile()) return base + e;
  }
  return null;
}

export function routeInventory(file = DEFAULT_ROUTES) {
  const text = readFileSync(file, 'utf8');
  const root = srcRootOf(file);
  const hits = [...text.matchAll(ROUTE_LITERAL)].filter((m) => !isInComment(text, m.index));
  const out = [];
  hits.forEach((m, i) => {
    const raw = m[2];
    if (m[1] !== '`' && !/^\/?[\w:*.-]*(\/[\w:*.-]*)*$/.test(raw)) return;
    // what this route renders: the text from its path to the next route's
    const segment = text.slice(m.index, hits[i + 1]?.index ?? text.length);
    // `route('/p', Page)`: the component passed by name as the second argument
    const byName = /^[^,]*,\s*([A-Z]\w*)\b/.exec(segment);
    const names = [
      ...new Set([
        ...(byName ? [byName[1]] : []),
        ...[...segment.matchAll(/<([A-Z]\w*)/g), ...segment.matchAll(/\b(?:element|component|Component)\s*[:=]\s*\{?\s*([A-Z]\w*)/g)].map(
          (x) => x[1],
        ),
      ]),
    ];
    const components = names.map((name) => ({ name, module: moduleOf(text, file, name) })).filter((c) => c.module);
    const patterns = m[1] === '`' ? expandTemplate(raw, root) : [raw.startsWith('/') ? raw : `/${raw}`];
    for (const pattern of patterns)
      out.push({
        pattern,
        components: components.map((c) => ({ name: c.name, module: relative(repo, c.module) })),
      });
  });
  // one row a pattern (a pattern a later template repeats keeps its own components)
  const seen = new Map();
  for (const r of out) if (!seen.has(r.pattern)) seen.set(r.pattern, r);
  return [...seen.values()];
}

function expandTemplate(raw, root) {
  const parts = raw.split(/(\$\{[^}]*\})/);
  let acc = [''];
  for (const p of parts) {
    if (!p.startsWith('${')) {
      acc = acc.map((a) => a + p);
      continue;
    }
    const obj = /^\$\{\s*([A-Za-z_$][\w$]*)\s*\[/.exec(p)?.[1];
    const vals = obj ? objectValues(root, obj) : null;
    if (!vals) {
      acc = acc.map((a) => `${a}:${p.slice(2, -1).replace(/\W+/g, '_')}`);
      continue;
    }
    acc = acc.flatMap((a) => vals.map((v) => a + v));
  }
  return acc.map((a) => (a.startsWith('/') ? a : `/${a}`));
}

function isInComment(text, at) {
  const lineStart = text.lastIndexOf('\n', at) + 1;
  const line = text.slice(lineStart, at);
  if (/^\s*(\/\/|\*)/.test(line)) return true;
  const open = text.lastIndexOf('/*', at);
  return open !== -1 && text.lastIndexOf('*/', at) < open;
}

if (import.meta.main) {
  const i = process.argv.indexOf('--file');
  const file = i > 0 ? resolve(process.argv[i + 1]) : DEFAULT_ROUTES;
  const rows = routeInventory(file);
  console.log(process.argv.includes('--json') ? JSON.stringify(rows, null, 2) : rows.map((r) => r.pattern).join('\n'));
}
