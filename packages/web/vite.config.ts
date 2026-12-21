import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { clientFile, standaloneClient } from '../../scripts/standalone-client.mts';
// @ts-expect-error a plain module of the build's own (no types)
import { serviceWorker } from './pwa/plugin.mjs';
// @ts-expect-error a plain module of the build's own (no types)
import { i18nAreas } from './i18n-areas.mjs';
// @ts-expect-error a plain module of the build's own (no types)
import { compressed, preloadFace } from './compress.mjs';
// @ts-expect-error a plain module of the build's own (no types)
import { etroIcons, iconOf } from './etro-icons.mjs';

const core = process.env.VIGIL_CORE ?? 'http://localhost:8460';

const EDITOR_PARTS: Record<string, string> = {
  'lang-yaml': 'cm-yaml',
  yaml: 'cm-yaml',
  'lang-json': 'cm-json',
  json: 'cm-json',
  'lang-javascript': 'cm-typescript',
  javascript: 'cm-typescript',
  lint: 'cm-typescript',
  lr: 'cm-lezer-lr',
  merge: 'cm-merge',
  autocomplete: 'cm-autocomplete',
};
/** the editor's packages by name: a language's own chunk, the merge view's, else the editor's core */
function editorChunk(id: string): string | undefined {
  const m = id.match(/node_modules\/(?:(@codemirror|@lezer|@marijn)\/)?([^/]+)\//);
  if (!m) return undefined;
  if (m[1] === '@codemirror' || m[1] === '@lezer') {
    if (m[2] === 'legacy-modes') return undefined;
    return EDITOR_PARTS[m[2]] ?? 'codemirror';
  }
  if (m[1] === '@marijn' || ['style-mod', 'w3c-keyname', 'crelt'].includes(m[2])) return 'codemirror';
  return undefined;
}

/**
 * The libraries every page shares, each in a chunk of its own: cached apart, and the shared chunk stays under the chunk
 * budget (scripts/bundle-budget.mjs). React first (it imports no other library), then Base UI and Motion, each with what
 * it imports (includeDependenciesRecursively: a library's group without its dependencies made a cycle between chunks,
 * base-ui and the shared chunk importing each other, and the app did not start).
 *
 * A library's chunk holds only what the window loads (`firstLoad`): the rest of it, a select or a menu only some pages
 * show, goes with those pages. One chunk of all Base UI put every page's components in the first download (16 KB more
 * after the Apps list and the App page, and more with each page added).
 */
const VENDOR: { name: string; test: RegExp; priority: number }[] = [
  { name: 'react', test: /node_modules\/(react|react-dom|scheduler)\//, priority: 3 },
  { name: 'base-ui', test: /node_modules\/(@base-ui|@floating-ui)\//, priority: 2 },
  { name: 'motion', test: /node_modules\/(motion|motion-dom|motion-utils|framer-motion)\//, priority: 2 },
];

/** what the chunking pass can say of a module (rolldown's ChunkingContext, the part read here) */
interface Graph {
  getModuleInfo(id: string): { importedIds: readonly string[]; code?: string | null; exports?: readonly string[] } | null;
}
const SHELL = fileURLToPath(new URL('./src/shell/Shell.tsx', import.meta.url));
const LOGIN = fileURLToPath(new URL('./src/pages/Login.tsx', import.meta.url));
const ENTRY = fileURLToPath(new URL('./src/main.tsx', import.meta.url));
const SRC = fileURLToPath(new URL('./src/', import.meta.url));
const firstLoads = new WeakMap<Graph, Set<string>>();
/** the modules index.html loads before any page: the entry's static imports, all the way down */
function firstLoad(graph: Graph): Set<string> {
  let seen = firstLoads.get(graph);
  if (seen) return seen;
  seen = new Set();
  const todo = [ENTRY];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    todo.push(...(graph.getModuleInfo(id)?.importedIds ?? []));
  }
  firstLoads.set(graph, seen);
  return seen;
}

/** the names a module's code imports or re-exports by name (`default` for a default import) */
function namesImported(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'][^"']+["']/g))
    for (const part of m[1]!.split(',')) {
      const name = part
        .trim()
        .split(/\s+as\s+/)[0]!
        .replace(/^type\s+/, '');
      if (name) out.push(name);
    }
  for (const _ of code.matchAll(/import\s+[\w$]+\s*(?:,|\s+from)/g)) out.push('default');
  return out;
}
/** the modules that only pass others on: @vigil/shared's index (`export * from …`) and Etro's icon categories */
const SHARED_INDEX = fileURLToPath(import.meta.resolve('@vigil/shared'));
const passesOn = (id: string) => id === SHARED_INDEX || (iconOf(id) as { kind: string } | null)?.kind === 'barrel';

const groups = new WeakMap<Graph, Map<string, Set<string>>>();
/**
 * The window's own code, one chunk: the modules the first load uses, but the entry, the libraries (VENDOR's chunks) and
 * the editor's. Left to themselves, the modules a page shares with the window broke off into chunks of their own as
 * pages were added (format, badge, run…: 25 files, then 39), and the first download grew by what smaller files cost to
 * compress apart.
 *
 * "Uses": a module that only passes others on (`export * from`) brings only those exporting a name the window's code
 * imports. @vigil/shared's index would otherwise bring every schema and parser a page alone needs (resources, yaml,
 * cron), and an Etro icon category every icon of it: an icon only a page draws comes with the page (etro-icons.mjs).
 */
function modulesFor(graph: Graph, entry: string): Set<string> {
  let entries = groups.get(graph);
  if (!entries) {
    entries = new Map();
    groups.set(graph, entries);
  }
  let set = entries.get(entry);
  if (set) return set;
  const seen = new Set<string>();
  const names = new Set<string>();
  const passedOn: string[] = [];
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const info = graph.getModuleInfo(id);
    if (!info) return;
    const code = info.code ?? '';
    if (passesOn(id)) return void passedOn.push(...info.importedIds);
    for (const n of namesImported(code)) names.add(n);
    for (const c of info.importedIds) visit(c);
  };
  visit(entry);
  // what a pass-on module brings: the modules exporting a name the window imports, until no more come
  for (let grew = true; grew;) {
    grew = false;
    for (const c of passedOn) {
      if (seen.has(c)) continue;
      const info = graph.getModuleInfo(c);
      if (passesOn(c) || (info?.exports ?? []).some((n) => names.has(n))) {
        visit(c);
        grew = true;
      }
    }
  }
  set = new Set(
    [...seen].filter(
      (id) =>
        id !== ENTRY &&
        (!firstLoad(graph).has(id) || !VENDOR.some((v) => v.test.test(id))) &&
        !editorChunk(id) &&
        !iconOf(id)?.kind?.startsWith('barrel'),
    ),
  );
  entries.set(entry, set);
  return set;
}

// Dependencies shared with sign-in get their own groups. Neither session should pull down the
// other session's view. The dashboard and resource lists share controls but keep separate icons.
function pageGroup(id: string, graph: Graph) {
  if (modulesFor(graph, ENTRY).has(id)) return 'window';
  const login = modulesFor(graph, LOGIN).has(id);
  if (id !== SHELL && modulesFor(graph, SHELL).has(id)) return login ? 'common' : 'workspace';
  const home = modulesFor(graph, SRC + 'pages/Dashboard.tsx').has(id);
  const list = modulesFor(graph, SRC + 'pages/ResourceList.tsx').has(id);
  if ((home || list) && login) return 'controls';
  if (home && list) return 'overview';
  if (iconOf(id)?.kind === 'icon') return home ? 'home-icons' : list ? 'list-icons' : login ? 'login-icons' : null;
  return null;
}

export default defineConfig({
  // Etro's icons one module each (etro-icons.mjs), so a page's icons come with the page
  plugins: [
    etroIcons({ entry: ENTRY }),
    i18nAreas(),
    react(),
    tailwindcss(),
    preloadFace(),
    serviceWorker(),
    compressed(),
    {
      name: 'vigil-typescript-client',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: clientFile, source: standaloneClient() });
      },
      configureServer(server) {
        server.middlewares.use(`/${clientFile}`, (_req, res) => {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${clientFile}"`);
          res.end(standaloneClient());
        });
      },
    },
  ],
  // `@/` is src: how Etro's items import each other (src/etro, scripts/etro.mjs) and the app's own modules
  resolve: {
    preserveSymlinks: process.execArgv.includes('--preserve-symlinks'),
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    dedupe: ['react', 'react-dom'],
  },
  server: {
    port: 5480,
    strictPort: false,
    // xfwd: Core checks a cookie call's Origin against the host it was sent to, which the proxy rewrites
    proxy: {
      '/api/v1': { target: core, xfwd: true },
      '/auth': { target: core, xfwd: true },
      '/listener': { target: core, xfwd: true },
      '/volume-data': { target: core, xfwd: true },
      '/audit-export': { target: core, xfwd: true },
      '/openapi.json': { target: core, xfwd: true },
      '/health': { target: core, xfwd: true },
      '/docs': { target: core, xfwd: true },
      '/ws': { target: core.replace(/^http/, 'ws'), ws: true, xfwd: true },
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    // the code editor (components/CodeEditor.tsx) by name: its core once, each language and the merge view apart
    // (each loaded only by an editor that shows it)
    // (a group keeps only the modules it names: includeDependenciesRecursively off, or a language's group would take
    // the editor's core with it)
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { debugName: 'editors', name: (id: string) => editorChunk(id) ?? null, includeDependenciesRecursively: false },
            {
              debugName: 'pages',
              name: pageGroup,
              priority: 1,
              includeDependenciesRecursively: false,
            },
            ...VENDOR.map((v) => ({
              debugName: v.name,
              name: (id: string, graph: Graph) => (v.test.test(id) && firstLoad(graph).has(id) ? v.name : null),
              priority: v.priority,
              includeDependenciesRecursively: true,
            })),
          ],
        },
      },
    },
  },
});
