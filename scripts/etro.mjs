#!/usr/bin/env node
/**
 * Etro's items in the web app, installed as source from Etro's built registry (the JSON the shadcn CLI reads), with
 * no network and the same result every time:
 *
 *   node scripts/etro.mjs                  every item packages/web/etro.json lists, with what each builds on
 *   node scripts/etro.mjs add <item>…      adds items to etro.json, then installs as above
 *   node scripts/etro.mjs --check          exits 1 when a file under src/etro differs from what an install writes
 *
 * The registry is its address (etro.json's `registry`: Etro's public one, https://etro.mako-code.dev/r) or a folder of
 * item JSON (`<name>.json`, a checkout's apps/www/public/r): the `--registry` flag, else ETRO_REGISTRY, else
 * etro.json's `registry`. etro.json's `version` is the Etro version the registry served when the items were installed:
 * an install writes it, and `--check` says so when the registry has moved on.
 * etro.json's `from` names a registry for single items ({ "<item>": "<folder or address>" }): those items are taken
 * from there, and every other from the registry above. It brings one change of Etro's in, such as a branch's fix,
 * without the rest of what Etro's main has moved to; drop an item from it once the registry above gives the same.
 *
 * What an install does, as `shadcn add` would with this app's aliases:
 *   - each item's files land under packages/web/src/etro/: ui/, lib/, hooks/, and a block's components in blocks/
 *     (a block's demo page is left out), its imports pointed there (`@/etro/ui/button`);
 *   - every item's theme (cssVars, css) is written as one stylesheet, src/etro/etro.css;
 *   - the npm packages the items need, at the versions the registry names, are written into packages/web/package.json
 *     (`npm install` then fetches them);
 *   - the page shell keeps its sidebar's width in pixels (scripts/etro-sidebar.mjs);
 *   - EtroLocaleProvider follows Vigil's locale. Etro's own licence (the Etro Attribution License, `LICENSE` beside
 *     the sources) and the notice at the top of each file stay as the registry gives them.
 */
import { sidebarPixels } from './etro-sidebar.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const WEB = join(ROOT, 'packages/web');
const OUT = join(WEB, 'src/etro');
const CONFIG = join(WEB, 'etro.json');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const check = args.includes('--check');
const registryArg = flag('--registry');
const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
const registry = registryArg ?? process.env.ETRO_REGISTRY ?? config.registry;
if (!registry) throw new Error('etro: no registry (etro.json `registry`, ETRO_REGISTRY or --registry)');

if (args[0] === 'add') {
  const add = args.slice(1).filter((a) => !a.startsWith('--'));
  if (!add.length) throw new Error('etro add: name at least one item');
  config.items = [...new Set([...config.items, ...add])].sort();
  writeFileSync(CONFIG, JSON.stringify(config, null, 2) + '\n');
}

/** one item's JSON, from the folder or the address: its own in etro.json's `from`, else the registry */
async function item(name) {
  const from = config.from?.[name] ?? registry;
  if (/^https?:/.test(from)) {
    const r = await fetch(`${from.replace(/\/$/, '')}/${name}.json`);
    if (!r.ok) throw new Error(`etro: ${name}: the registry answered ${r.status}`);
    return r.json();
  }
  const f = join(from.replace(/^~/, homedir()), `${name}.json`);
  if (!existsSync(f)) throw new Error(`etro: ${name}: no ${f} (build Etro's registry, or pass --registry)`);
  return JSON.parse(readFileSync(f, 'utf8'));
}

/** the Etro version the registry serves (its registry.json's `meta.version`), when it says */
async function registryVersion() {
  try {
    if (/^https?:/.test(registry)) {
      const r = await fetch(`${registry.replace(/\/$/, '')}/registry.json`);
      return r.ok ? ((await r.json()).meta?.version ?? null) : null;
    }
    const f = join(registry.replace(/^~/, homedir()), 'registry.json');
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')).meta?.version ?? null) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ every item, with what it builds on
const items = new Map();
const visit = async (name) => {
  // `utils` with no namespace is shadcn's own `cn`: Etro's @etro/utils is that file, so it is the one installed
  if (items.has(name)) return;
  items.set(name, null);
  const it = await item(name);
  items.set(name, it);
  for (const d of it.registryDependencies ?? []) await visit(d.replace(/^@etro\//, ''));
};
for (const name of config.items) await visit(name);
for (const name of Object.keys(config.from ?? {}))
  if (!items.has(name)) throw new Error(`etro: etro.json's from names ${name}, which no item installs`);

// ------------------------------------------------------------------ where each file lands, its imports pointed there
const IMPORT = /@\/registry\/etro\/(?:blocks\/[^/"']+\/components|ui|lib|hooks)\/([^"']+)/g;
const pointed = (code) =>
  code.replace(IMPORT, (m, rest) => {
    const kind = m.includes('/blocks/') ? 'blocks' : m.split('/')[3];
    return `@/etro/${kind}/${rest}`;
  });
const target = (path) => {
  const block = path.match(/^registry\/etro\/blocks\/[^/]+\/components\/(.+)$/);
  if (block) return `blocks/${block[1]}`;
  const m = path.match(/^registry\/etro\/(ui|lib|hooks)\/(.+)$/);
  return m ? `${m[1]}/${m[2]}` : null;
};

const files = new Map();
const deps = new Map();
const vars = { theme: {}, light: {}, dark: {} };
const merged = {};
// who set each value, so a conflict names both items
const owner = new Map();
const conflicts = [];
/**
 * An item's css merged into the sheet key by key: a block two items both have ("@layer components") holds both
 * items' rules; the same property of the same selector set twice to different values is a conflict, never last-wins.
 */
function mergeCss(into, from, item, path = []) {
  for (const [k, v] of Object.entries(from)) {
    const at = [...path, k];
    const id = at.join(' › ');
    if (typeof v === 'string' || typeof into[k] === 'string') {
      if (k in into && into[k] !== v)
        conflicts.push(`${id}: ${owner.get(id)} sets ${JSON.stringify(into[k])}, ${item} sets ${JSON.stringify(v)}`);
      else if (!(k in into)) ((into[k] = v), owner.set(id, item));
      continue;
    }
    into[k] ??= {};
    if (!owner.has(id)) owner.set(id, item);
    mergeCss(into[k], v, item, at);
  }
}
/** every value an item's css sets is in the sheet as it set it (the merge's own check) */
function missing(from, into, path = []) {
  const out = [];
  for (const [k, v] of Object.entries(from)) {
    const at = [...path, k];
    if (typeof v === 'string') {
      if (into?.[k] !== v) out.push(at.join(' › '));
    } else out.push(...missing(v, into?.[k], at));
  }
  return out;
}
// the theme's css first: its blocks open the sheet, as they open an app's stylesheet when it is added by name
const ordered = [...items].sort(([a], [b]) => (a === 'etro-theme' ? -1 : b === 'etro-theme' ? 1 : a.localeCompare(b)));
for (const [name, it] of ordered) {
  for (const f of it.files ?? []) {
    if (f.type === 'registry:page') continue;
    const to = name === 'etro-license' && f.path === 'LICENSE' ? 'LICENSE' : target(f.path);
    if (!to) throw new Error(`etro: ${name}: no place for ${f.path}`);
    const code = pointed(f.content);
    files.set(to, to === 'ui/page-shell.tsx' ? sidebarPixels(code) : code);
  }
  for (const d of it.dependencies ?? []) {
    const at = d.lastIndexOf('@');
    const [pkg, version] = at > 0 ? [d.slice(0, at), d.slice(at + 1)] : [d, '*'];
    const had = deps.get(pkg);
    if (had && had !== version) throw new Error(`etro: ${pkg}: ${had} and ${version} are both asked for`);
    deps.set(pkg, version);
  }
  if (it.css) mergeCss(merged, it.css, name);
  for (const k of Object.keys(vars))
    for (const [v, value] of Object.entries(it.cssVars?.[k] ?? {})) {
      const id = `cssVars.${k} › --${v}`;
      if (v in vars[k] && vars[k][v] !== value) conflicts.push(`${id}: ${owner.get(id)} sets ${vars[k][v]}, ${name} sets ${value}`);
      else ((vars[k][v] = value), owner.set(id, name));
    }
}
if (conflicts.length) {
  for (const c of conflicts) console.error(`etro: conflict: ${c}`);
  process.exit(1);
}
for (const [name, it] of items)
  for (const m of it.css ? missing(it.css, merged) : []) throw new Error(`etro: ${name}: ${m} is not in the sheet as the item sets it`);

// ------------------------------------------------------------------ the theme, as one stylesheet
const decl = (k, v, pad) => `${pad}${k}: ${v};`;
const block = (obj, depth) => {
  const pad = '  '.repeat(depth);
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') out.push(decl(k, v, pad));
    else if (k.startsWith('@') && !Object.keys(v).length) out.push(`${pad}${k};`);
    else out.push(`${pad}${k} {`, ...block(v, depth + 1), `${pad}}`);
  }
  return out;
};
const varBlock = (sel, o) => [`${sel} {`, ...Object.entries(o).map(([k, v]) => decl(`--${k}`, v, '  ')), '}'];
// imports first (CSS takes them only at the top), then the variant every Etro item draws its dark theme by
// every colour the theme sets is a Tailwind colour too (`bg-background`, `text-muted-foreground`), as shadcn's add
// writes it: `--color-<name>: var(--<name>)` in the theme block
const COLOUR = /^(oklch|rgb|hsl|#|color-mix|var\()/;
for (const k of new Set([...Object.keys(vars.light), ...Object.keys(vars.dark)]))
  if (COLOUR.test(vars.light[k] ?? vars.dark[k] ?? '') && !(`color-${k}` in vars.theme)) vars.theme[`color-${k}`] = `var(--${k})`;
const imports = Object.keys(merged).filter((k) => k.startsWith('@import'));
const rest = Object.fromEntries(Object.entries(merged).filter(([k]) => !k.startsWith('@import')));
// Keep the generated stylesheet's attribution in sync with the license shipped by the registry.
const copyright = files.get('LICENSE')?.match(/^Copyright [^\r\n]+/m)?.[0];
if (!copyright || copyright.includes('*/')) throw new Error('etro: missing or invalid copyright notice in LICENSE');
const sheet = [
  `/* Etro — ${copyright}. SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0 */`,
  `/* Written by scripts/etro.mjs from Etro's registry (the items' cssVars and css): do not edit. */`,
  ...imports.map((k) => `${k};`),
  '@custom-variant dark (&:is(.dark *));',
  ...(Object.keys(vars.theme).length ? varBlock('@theme inline', vars.theme) : []),
  ...varBlock(':root', vars.light),
  ...varBlock('.dark', vars.dark),
  ...block(rest, 0),
  '',
].join('\n');
files.set('etro.css', sheet);

// ------------------------------------------------------------------ write, or compare
const walk = (d) =>
  existsSync(d)
    ? readdirSync(d, { recursive: true })
        .map(String)
        .filter((f) => f === 'LICENSE' || /\.(tsx?|css)$/.test(f))
    : [];
const have = new Set(walk(OUT));
if (check) {
  const drift = [];
  for (const [f, text] of files)
    if (!have.has(f) || readFileSync(join(OUT, f), 'utf8') !== text) drift.push(`${f}: differs from what the registry gives`);
  for (const f of have) if (!files.has(f)) drift.push(`${f}: no installed item has it`);
  const served = await registryVersion();
  if (drift.length) {
    for (const d of drift) console.error(`etro --check: ${d}`);
    if (served && config.version && served !== config.version)
      console.error(
        `etro --check: the registry serves Etro ${served}; etro.json was installed at ${config.version} (node scripts/etro.mjs takes it)`,
      );
    process.exit(1);
  }
  console.log(`etro --check: ${files.size} files under src/etro, as ${items.size} items give them${served ? ` (Etro ${served})` : ''}`);
  process.exit(0);
}
for (const f of have) if (!files.has(f)) rmSync(join(OUT, f));
for (const [f, text] of files) {
  mkdirSync(dirname(join(OUT, f)), { recursive: true });
  writeFileSync(join(OUT, f), text);
}
// the version installed, beside the items (the notices name it)
const served = await registryVersion();
if (served && served !== config.version) {
  config.version = served;
  writeFileSync(CONFIG, JSON.stringify(config, null, 2) + '\n');
}
const pkgFile = join(WEB, 'package.json');
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
for (const [d, v] of deps) pkg.dependencies[d] = v;
pkg.dependencies = Object.fromEntries(Object.entries(pkg.dependencies).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
console.log(`etro: ${items.size} items, ${files.size} files in ${relative(ROOT, OUT)}, ${deps.size} packages in packages/web/package.json`);
