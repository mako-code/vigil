// Which API calls each route of the web app can make, read from the source: for every route of the route table
// (scripts/route-inventory.mjs), the modules its page components import, followed transitively within the source
// root, and in them every string that names a registered call (`read('ListApps'`, `write<T>('UpdateApp'`,
// `execute(cond ? 'DeployApp' : 'RedeployApp'`, `<ExecButton name="StartContainer"`, a table of names…) and every
// stream kind `openStream` takes. A template literal that builds a name (`Get${type}`) is listed apart, with how many
// registered names it could be. Nothing runs.
//
//   node scripts/call-inventory.mjs [--file packages/web/src/routes.tsx] [--core http://localhost:8460] [--out calls.json] [--modules]
//
// The registered names come from Core's registry, loaded here on a scratch store as scripts/features.mjs does, or
// from a running Core's /openapi.json (--core). The key "(shell)" is the window around the pages (the entry file's
// imports without the route table): what every page has. --modules adds each route's module list.
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { coreRegistry } from './core-registry.mts';
import { join, relative, resolve } from 'node:path';
import { DEFAULT_ROUTES, resolveImport, routeInventory, sourceFiles, srcRootOf } from './route-inventory.mjs';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);

async function registeredNames(core) {
  if (core) {
    const doc = await fetch(`${core.replace(/\/$/, '')}/openapi.json`).then((r) => r.json());
    return { source: `${core}/openapi.json`, names: new Set(Object.keys(doc.paths).map((p) => p.split('/').pop())) };
  }
  const { calls } = await coreRegistry();
  const names = new Set(Object.values(calls).flat());
  return { source: 'packages/core registry', names };
}

/** the stream kinds Core's socket takes (`type StreamKind = 'a' | 'b'` in packages/core/src/ws.ts) */
function streamKinds() {
  const text = readFileSync(join(repo, 'packages/core/src/ws.ts'), 'utf8');
  const m = /type\s+StreamKind\s*=([^;]+);/.exec(text);
  return new Set(m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : []);
}

/**
 * The strings of a source file, comments skipped: `{ plain: [...], templates: [...] }` (a template's text with its
 * `${…}` kept). A small scanner, not a parser: a regex literal holding a quote can throw it off for the rest of a line.
 */
function stringsOf(text) {
  const plain = [];
  const templates = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (c === '/' && d === '/') {
      i = text.indexOf('\n', i);
      if (i < 0) break;
    } else if (c === '/' && d === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i += 2;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      let s = '';
      while (j < n && text[j] !== c && text[j] !== '\n') {
        if (text[j] === '\\') j++;
        s += text[j++];
      }
      plain.push(s);
      i = j + 1;
    } else if (c === '`') {
      let j = i + 1;
      let depth = 0;
      while (j < n && !(text[j] === '`' && depth === 0)) {
        if (text[j] === '\\') j++;
        else if (text[j] === '$' && text[j + 1] === '{') depth++;
        else if (text[j] === '}' && depth > 0) depth--;
        j++;
      }
      templates.push(text.slice(i + 1, j));
      i = j + 1;
    } else i++;
  }
  return { plain, templates };
}

/** the files a file imports (static, dynamic, re-exports), resolved within the source root */
function importsOf(file, root) {
  const text = readFileSync(file, 'utf8');
  const specs = [
    ...text.matchAll(/\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+\s+from\s+)?['"]([^'"]+)['"]/g),
    ...text.matchAll(/\bexport\s+(?:type\s+)?[\w*{}\s,$]+\s+from\s+['"]([^'"]+)['"]/g),
    ...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
  ]
    .filter((m) => !/^\s*import\s+type\b/.test(m[0]))
    .map((m) => m[1]);
  return specs.map((s) => resolveImport(file, s, root)).filter((p) => p && /\.(tsx?|jsx?|mjs)$/.test(p));
}

function closure(starts, root, stop) {
  const seen = new Set();
  const todo = [...starts];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || stop.has(f)) continue;
    seen.add(f);
    todo.push(...importsOf(f, root));
  }
  return seen;
}

async function callInventory({ file = DEFAULT_ROUTES, core, modules = false } = {}) {
  const root = srcRootOf(file);
  const { source, names } = await registeredNames(core);
  const kinds = streamKinds();
  const perFile = new Map();
  const scan = (f) => {
    if (perFile.has(f)) return perFile.get(f);
    const text = readFileSync(f, 'utf8');
    const { plain, templates } = stringsOf(text);
    const calls = new Set();
    const streams = new Set();
    const dynamic = new Map();
    for (const s of [...plain, ...templates.filter((t) => !t.includes('${'))]) if (names.has(s)) calls.add(s);
    // a stream is named where one opens, openStream('kind', …), or in what is handed to one: an expression given to
    // `kind` (`{ kind: 'container_exec', params }`, `const kind = follow ? 'service_logs' : 'container_logs'`), not a
    // type's union of them. A kind's word alone ('terminal') is too common to count.
    const sites = [...text.matchAll(/\bopenStream\s*\(([^,]*),/g), ...text.matchAll(/\bkind\s*[:=]\s*([^;\n]*)/g)].filter(
      (m) => !/^\s*['"]\w+['"]\s*\|/.test(m[1]),
    );
    for (const m of sites) for (const k of m[1].matchAll(/['"](\w+)['"]/g)) if (kinds.has(k[1])) streams.add(k[1]);
    for (const t of templates) {
      // a name built from parts: static capitals around the ${…} (Get${type}, List${PLURAL[t]}WithConfig)
      if (!/^[A-Z][a-z]+\$\{/.test(t) || !/^[A-Za-z]+$/.test(t.replace(/\$\{[^}]*\}/g, ''))) continue;
      const re = new RegExp(
        `^${t
          .split(/\$\{[^}]*\}/)
          .map((x) => x.replace(/[^A-Za-z]/g, ''))
          .join('[A-Za-z]+')}$`,
      );
      const n = [...names].filter((x) => re.test(x)).length;
      if (n) dynamic.set(t, n);
    }
    const r = { calls, streams, dynamic };
    perFile.set(f, r);
    return r;
  };
  const merge = (files) => {
    const calls = new Set();
    const streams = new Set();
    const dynamic = {};
    for (const f of files) {
      const r = scan(f);
      r.calls.forEach((x) => calls.add(x));
      r.streams.forEach((x) => streams.add(x));
      for (const [k, v] of r.dynamic) dynamic[k] = v;
    }
    return { calls: [...calls].sort(), streams: [...streams].sort(), dynamic: Object.fromEntries(Object.entries(dynamic).sort()) };
  };
  const stop = new Set([file]);
  const out = { _meta: { routes_file: relative(repo, file), registry: source, registered: names.size } };
  // the window around the pages: what the entry imports, the route table left out
  const entry = ['main.tsx', 'main.ts', 'main.jsx', 'index.tsx'].map((x) => join(root, x)).find((p) => sourceFiles(root).includes(p));
  if (entry) {
    const shell = closure([entry], root, stop);
    out['(shell)'] = {
      ...merge(shell),
      ...(modules ? { modules: [...shell].map((f) => relative(repo, f)).sort() } : {}),
      module_count: shell.size,
    };
  }
  for (const r of routeInventory(file)) {
    const files = closure(
      r.components.map((c) => join(repo, c.module)),
      root,
      stop,
    );
    out[r.pattern] = {
      components: r.components.map((c) => c.name),
      ...merge(files),
      module_count: files.size,
      ...(modules ? { modules: [...files].map((f) => relative(repo, f)).sort() } : {}),
    };
  }
  return out;
}

if (import.meta.main) {
  const file = arg('--file') ? resolve(arg('--file')) : DEFAULT_ROUTES;
  const res = await callInventory({ file, core: arg('--core'), modules: process.argv.includes('--modules') });
  const json = JSON.stringify(res, null, 2);
  if (arg('--out')) {
    writeFileSync(arg('--out'), `${json}\n`);
    const routes = Object.keys(res).filter((k) => k.startsWith('/'));
    console.log(`${routes.length} routes, ${new Set(routes.flatMap((k) => res[k].calls)).size} distinct calls → ${arg('--out')}`);
  } else console.log(json);
}
