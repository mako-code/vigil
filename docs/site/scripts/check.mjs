// npm run docs:check: fails (exit 1) when the docs and the code disagree, for CI.
//
//   - a call Core registers is missing from the API reference, or has no description;
//   - a VIGIL_ variable the source reads is missing from the Configuration page's list (env.mjs);
//   - a generated page is out of date (docs:gen was not run after a change);
//   - a YAML or JSON example fails to parse, or a blueprint fails offline validation;
//   - an internal link or #anchor in any page, or a sidebar entry, leads nowhere;
//   - a command names another version of Vigil than package.json's (scripts/doc-versions.mts; a release moves them).
import { parseFragment } from 'parse5';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { loadApi, describe } from './gen.mjs';
import { GROUPS, INTERNAL } from './env.mjs';
import { checkExamples } from './examples.mts';
import { checkClientExamples } from './client-examples.mts';
import { clientFile } from '../../../scripts/standalone-client.mts';
import { docsVersion, staleVersions, versionedFiles } from '../../../scripts/doc-versions.mts';

function headingText(node) {
  return node.nodeName === '#text' ? node.value : (node.childNodes ?? []).map(headingText).join('');
}

const site = fileURLToPath(new URL('..', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const problems = [];
const say = (p) => problems.push(p);

// ------------------------------------------------------------------ pages
const pages = new Map();
const walk = (d) => {
  for (const f of readdirSync(d)) {
    if (['node_modules', '.vitepress', 'scripts', 'public'].includes(f)) continue;
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.md')) pages.set(relative(site, p), readFileSync(p, 'utf8'));
  }
};
walk(site);
const examples = checkExamples(pages);
examples.problems.forEach(say);

/** VitePress's own slugify (@mdit-vue/shared), for anchors of headings without an {#id}. */
const slugify = (s) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, '_$1')
    .toLowerCase();

/** The anchors a page has: its headings' (outside code blocks), with VitePress's -1, -2 for repeats. An {#id} written
 * twice on one page is a problem: the docs build refuses it. */
function anchorsOf(text, page = '') {
  const out = new Set();
  const seen = new Map();
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^#{1,6}\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    const id = /\{#([^}]+)\}\s*$/.exec(m[1]);
    if (id) {
      if (out.has(id[1])) say(`${page}: the heading id #${id[1]} is on the page twice (the docs build refuses that)`);
      out.add(id[1]);
      continue;
    }
    const text = headingText(parseFragment(m[1]))
      .replace(/`/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    let slug = slugify(text);
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    if (n) slug = `${slug}-${n}`;
    out.add(slug);
  }
  // explicit anchors in HTML
  for (const m of text.matchAll(/\sid="([^"]+)"/g)) out.add(m[1]);
  return out;
}
const anchors = new Map([...pages].map(([p, t]) => [p, anchorsOf(t, p)]));

/** The page a link names, from the page it is in: a site path (/deploying/apps) or a relative one. */
function target(from, href) {
  const [path] = href.split('#');
  let rel;
  if (!path) rel = from;
  else if (path.startsWith('/')) rel = path.slice(1);
  else rel = relative(site, resolve(site, dirname(from), path));
  rel = rel.replace(/\.(md|html)$/, '');
  for (const c of [`${rel}.md`, `${rel}/index.md`, rel.endsWith('/') ? `${rel}index.md` : null, rel === '' ? 'index.md' : null])
    if (c && pages.has(c)) return c;
  return undefined;
}

function checkLink(from, href, where) {
  if (/^(https?:|mailto:|tel:)/.test(href)) return;
  if (href === `/${clientFile}`) return; // the web build supplies the client at Core's root
  if (href.startsWith('/docs/')) href = href.slice(5);
  // files the site serves as they are (public/)
  if (/\.(svg|png|webp|jpg|json|txt)$/.test(href.split('#')[0])) {
    const f = join(site, 'public', href.split('#')[0].replace(/^\//, ''));
    try {
      statSync(f);
    } catch {
      if (!href.startsWith('./') && !href.startsWith('../')) say(`${where}: ${href} is not a file in public/`);
      else {
        try {
          statSync(resolve(site, dirname(from), href.split('#')[0]));
        } catch {
          say(`${where}: ${href} is not a file`);
        }
      }
    }
    return;
  }
  const page = target(from, href);
  if (!page) return say(`${where}: ${href} leads to no page`);
  const hash = href.split('#')[1];
  if (hash && !anchors.get(page).has(decodeURIComponent(hash))) say(`${where}: ${href}: ${page} has no #${hash}`);
}

for (const [p, text] of pages) {
  let fence = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const bare = line.replace(/`[^`]*`/g, '');
    if (bare.includes('](/shots/') || /(?:src|srcset)="\/shots\//.test(bare))
      say(`${p}:${i + 1}: use ../public/shots/ so GitHub can display the screenshot`);
    for (const m of bare.matchAll(/\]\(((?:[./#]|https?:\/\/)[^\s)]+\s+[^"\s)][^)]*)\)/g))
      say(`${p}:${i + 1}: space in a link destination: ${m[1]}`);
    for (const m of bare.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) checkLink(p, m[1], `${p}:${i + 1}`);
    for (const m of bare.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g)) checkLink(p, m[1], `${p}:${i + 1}`);
    for (const m of bare.matchAll(/^\s*link:\s*(\S+)/g)) checkLink(p, m[1], `${p}:${i + 1}`);
    // Vue reads {{ … }} outside code as an expression: `${{ secrets.NAME }}` written bare throws while the page renders,
    // and the build ships the page empty
    if (bare.includes('{{'))
      say(`${p}:${i + 1}: {{ outside code is read by Vue as an expression and empties the page: put it in backticks`);
  });
}

// the sidebar and the nav
const config = readFileSync(join(site, '.vitepress/config.mts'), 'utf8');
for (const m of config.matchAll(/link:\s*'([^']+)'/g)) checkLink('index.md', m[1], `.vitepress/config.mts (${m[1]})`);
const linked = new Set([...config.matchAll(/link:\s*'([^']+)'/g)].map((m) => target('index.md', m[1])).filter(Boolean));
for (const p of pages.keys()) {
  if (p === 'index.md' || p.startsWith('reference/api/_') || linked.has(p)) continue;
  say(`${p} is in no sidebar or nav entry`);
}

// ------------------------------------------------------------------ the version in commands
{
  const version = docsVersion(root);
  for (const { file, text } of versionedFiles(root))
    for (const s of staleVersions(text, version)) say(`${file}:${s.line}: ${s.names} is not ${version}, the version these docs are for`);
}

// ------------------------------------------------------------------ the API reference
const api = await loadApi();
for (const issue of checkClientExamples(api.calls)) say(issue);
const ref = [...pages]
  .filter(([p]) => p.startsWith('reference/api/'))
  .map(([, t]) => t)
  .join('\n');
const names = new Map();
for (const c of api.calls) names.set(c.name, (names.get(c.name) ?? 0) + 1);
for (const c of api.calls) {
  const id = names.get(c.name) > 1 ? `${c.kind}-${c.name}` : c.name;
  if (!ref.includes(`{#${id}}`)) say(`the API reference has no ${c.kind} ${c.name} (run npm run docs:gen)`);
  if (!describe(c, api.shared))
    say(`${c.kind} ${c.name} has no description: give it a summary in Core or a line in docs/site/scripts/api-notes.mjs`);
}

// ------------------------------------------------------------------ the environment
const documented = new Set([...GROUPS.flatMap((g) => g.sections.flatMap((s) => s.vars.map((v) => v[0]))), ...INTERNAL]);
const used = new Set();
const scan = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) scan(p);
    else if (f.endsWith('.ts'))
      for (const m of readFileSync(p, 'utf8').matchAll(/VIGIL_[A-Z0-9_]+|\benv\('([A-Z0-9_]+)'\)/g))
        used.add(m[1] ? `VIGIL_${m[1]}` : m[0]);
  }
};
for (const pkg of ['core', 'shared', 'cli']) scan(join(root, 'packages', pkg, 'src'));
// the Go agent: every VIGIL_ name in its source, and the settings config.go reads by their short name (get("PORT"))
const scanGo = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) {
      if (f !== 'testdata') scanGo(p);
    } else if (f.endsWith('.go') && !f.endsWith('_test.go')) {
      const src = readFileSync(p, 'utf8');
      for (const m of src.matchAll(/VIGIL_[A-Z0-9_]+/g)) used.add(m[0]);
      if (f === 'config.go') for (const m of src.matchAll(/\b(?:get|or|orNonEmpty)\("([A-Z][A-Z0-9_]*)"/g)) used.add(`VIGIL_${m[1]}`);
    }
  }
};
scanGo(join(root, 'agent'));
for (const v of used) {
  if (
    documented.has(v) ||
    documented.has(v.replace(/_FILE$/, '')) ||
    (v.startsWith('VIGIL_SECRET_') && documented.has('VIGIL_SECRET_<NAME>'))
  )
    continue;
  say(`${v} is read by the source but not on the Configuration page (docs/site/scripts/env.mjs)`);
}

// ------------------------------------------------------------------ generated pages are current
{
  const { genApi, genCli, genConfig, genMcp, genResources } = await import('./gen.mjs');
  const files = [
    'reference/cli.md',
    'start/configuration.md',
    'reference/resources.md',
    'ai/mcp-tools.md',
    'ai/mcp.md',
    ...[...pages.keys()].filter((p) => p.startsWith('reference/api/') && !p.endsWith('index.md')),
  ];
  const before = new Map(files.map((f) => [f, pages.get(f)]));
  const fieldDocs = join(root, 'packages/shared/src/field-docs.ts');
  const fieldDocsBefore = readFileSync(fieldDocs, 'utf8');
  await genApi(api);
  genCli();
  genConfig();
  await genResources(api.shared);
  genMcp();
  for (const f of files) {
    const now = readFileSync(join(site, f), 'utf8');
    if (before.get(f) !== now) say(`${f} was out of date (now written again: commit it)`);
  }
  if (readFileSync(fieldDocs, 'utf8') !== fieldDocsBefore)
    say('packages/shared/src/field-docs.ts was out of date (now written again: commit it)');
}

if (problems.length) {
  console.error(`docs:check: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(
  `docs:check: ${pages.size} pages, ${api.calls.length} API calls documented with compilable TypeScript examples, every link leads somewhere`,
);
console.log(`docs:check: ${examples.yaml} YAML examples (${examples.blueprints} blueprint files), ${examples.json} JSON examples`);
