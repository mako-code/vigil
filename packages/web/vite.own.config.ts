/**
 * The build of Core's own pages (`npm run build -w web` runs it after the app's: scripts/build-ui.mjs): the share
 * link's page (share.html) and the GitHub App hand-over (github-app.html), with the few modules they draw with, into
 * dist/own-pages. Core serves each document at its own address (/share/<id>, /auth/github-app/new) and the files
 * beside them at /own-pages/<file> (own-pages.ts in Core), each page under a policy of its own.
 *
 * A build of its own, not more entries of the app's: the app's chunks are grouped round its window (vite.config.ts),
 * and a page for someone who is not signed in must not download the window to draw a card and a button. Nothing here
 * imports the router, the session, the store or the API. What both pages use is one chunk; each has its own beside it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
// @ts-expect-error a plain module of the build's own (no types)
import { compressed } from './compress.mjs';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const { version } = JSON.parse(readFileSync(here('./package.json'), 'utf8')) as { version: string };

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * The one inline sheet the page's items write: Etro's icons carry their motion in a `<style>` element React puts in
 * <head> (etro/ui/icon.tsx `IconStyles`; the copy button's glyph is one). The page's policy allows no inline style, so
 * Core allows exactly this sheet by its hash. The hash is worked out here from Etro's own module, so it follows an
 * Etro update by itself.
 */
async function iconSheetHash(): Promise<string> {
  const server = await createServer({
    configFile: false,
    root: here('.'),
    logLevel: 'silent',
    appType: 'custom',
    resolve: { alias: { '@': here('./src') } },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { IconStyles } = (await server.ssrLoadModule('/src/etro/ui/icon.tsx')) as {
      IconStyles: () => { props: { children: unknown } };
    };
    const sheet = IconStyles().props.children;
    if (typeof sheet !== 'string' || !sheet)
      throw new Error('Etro\u2019s icon sheet is not a string any more (etro/ui/icon.tsx IconStyles)');
    return `sha256-${createHash('sha256').update(sheet).digest('base64')}`;
  } finally {
    await server.close();
  }
}

const words = async (l: string, area: string) =>
  (await import(pathToFileURL(here(`./src/i18n/${l}/${area}.ts`)).href)).default as Record<string, string>;
/** a line in both languages: without a script there is no telling which the visitor reads */
const both = async (area: string, key: string) =>
  [
    `        <p lang="en" class="text-muted-foreground">${escape((await words('en', area))[key]!)}</p>`,
    `        <p lang="de" class="text-muted-foreground">${escape((await words('de', area))[key]!)}</p>`,
  ].join('\n');
/** each document with JavaScript off (as index.html's own notice for an app that could not start: the icon, the name, the line) */
const NOSCRIPT: Record<string, () => Promise<string>> = {
  // the share page decrypts in the browser, so it can only say what it needs
  'share.html': () => both('share', 'share.noscript'),
  // the hand-over is a form: it works as it is, with the address and the manifest Core writes in
  'github-app.html': async () =>
    [
      await both('handoff', 'handoff.line'),
      '        <form method="post" action="{{vigil:action}}">',
      '          <input type="hidden" name="manifest" value="{{vigil:manifest}}" />',
      `          <button type="submit" class="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground">${escape((await words('en', 'handoff'))['handoff.continue']!)} · <span lang="de">${escape((await words('de', 'handoff'))['handoff.continue']!)}</span></button>`,
      '        </form>',
    ].join('\n'),
};

/**
 * What the build writes into each document itself:
 *
 * - what the page says with JavaScript off, from the same catalogs as every other word, in both languages;
 * - the inline sheets Core's policy must allow, by hash (`<meta name="vigil-style-hashes">`: Core reads it from the
 *   document it serves, own-pages.ts).
 */
function document(): Plugin {
  let hash: Promise<string> | undefined;
  return {
    name: 'vigil-own-document',
    apply: 'build',
    async transformIndexHtml(html, ctx) {
      const lines = NOSCRIPT[ctx.filename.split('/').pop()!];
      if (!lines) throw new Error(`${ctx.filename}: no words for JavaScript off (vite.own.config.ts NOSCRIPT)`);
      const block = [
        '<noscript>',
        '      <main class="mx-auto grid min-h-dvh max-w-sm content-center justify-items-center gap-4 p-6 text-center">',
        '        <img src="/icons/icon.svg" width="48" height="48" alt="" />',
        '        <h1 class="text-2xl font-medium">Vigil</h1>',
        await lines(),
        '      </main>',
        '    </noscript>',
      ].join('\n');
      for (const mark of ['<!-- own-noscript -->', '<!-- own-style-hashes -->'])
        if (!html.includes(mark)) throw new Error(`${ctx.filename} has no ${mark} mark`);
      return html
        .replace('<!-- own-noscript -->', block)
        .replace('<!-- own-style-hashes -->', `<meta name="vigil-style-hashes" content="${await (hash ??= iconSheetHash())}" />`);
    },
  };
}

/** the colour pair the pages wear (each document's `data-palette`, OwnPage.tsx): Vigil's default */
const PAIR = 'current';
/** a selector list's selectors: split at the commas that are not inside brackets */
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  }
  out.push(list.slice(from));
  return out;
}
/**
 * Etro's sheet carries every colour pair it has (33 of them, more than half the sheet); these pages wear one. The rules
 * that only ever apply under another pair (`[data-palette="tide"] …`) are taken out of the built sheet. A rule that
 * names no pair, or the pages' own, stays as it is. The build fails if the sheet has no rule for that pair, so
 * an Etro that writes its pairs another way is noticed here and not as a page without its colours.
 */
function onePair(): Plugin {
  const other = new RegExp(`\\[data-palette=["']?(?!${PAIR}["']?\\])[a-z-]+["']?\\]`);
  return {
    name: 'vigil-own-one-pair',
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !file.fileName.endsWith('.css')) continue;
        const css = String(file.source);
        if (!css.includes(`[data-palette=${PAIR}]`) && !css.includes(`[data-palette="${PAIR}"]`))
          throw new Error(`the own pages' sheet has no rule for the "${PAIR}" pair`);
        // a rule with no rule inside it: its selector list, then its declarations
        file.source = css.replace(/([^{}]+)\{([^{}]*)\}/g, (rule: string, list: string) => {
          if (list.trimStart().startsWith('@') || !list.includes('[data-palette=')) return rule;
          const kept = selectors(list).filter((sel) => !other.test(sel));
          return kept.length === selectors(list).length ? rule : kept.length ? rule.replace(list, kept.join(',')) : '';
        });
      }
    },
  };
}

export default defineConfig({
  base: '/own-pages/',
  publicDir: 'own-public',
  // (compressed: the scripts and the sheet get their .br and .gz beside them, which Core serves: public-http.ts servePage)
  plugins: [react(), tailwindcss(), document(), onePair(), compressed({ folder: '' })],
  define: { __VIGIL_VERSION__: JSON.stringify(version) },
  resolve: {
    preserveSymlinks: process.execArgv.includes('--preserve-symlinks'),
    alias: { '@': here('./src') },
    dedupe: ['react', 'react-dom'],
  },
  build: {
    target: 'es2022',
    outDir: 'dist/own-pages',
    emptyOutDir: true,
    // every file beside the documents, under one path (/own-pages/<file>): Core serves that folder flat
    assetsDir: '',
    modulePreload: { polyfill: false },
    rolldownOptions: {
      input: [here('./share.html'), here('./github-app.html')],
      // what both pages use is `own-<hash>`, the sheet too; each page's own code is named for the page
      output: {
        chunkFileNames: 'own-[hash].js',
        assetFileNames: (asset: { names?: string[] }) =>
          asset.names?.[0]?.endsWith('.css') ? 'own-[hash][extname]' : '[name]-[hash][extname]',
      },
    },
  },
});
