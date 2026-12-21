// The build's compressed copies: once Vite has written dist, every script and stylesheet (and
// the other text files in assets/) gets a brotli (.br) and a gzip (.gz) copy beside it, which Core serves to a browser
// that takes them (server.ts serveStatic `precompressed`). Fonts are woff2, compressed already. Done once at build
// time, at the strongest settings, so Core never compresses anything as it serves.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { brotliCompress, gzip as gzipCallback, constants } from 'node:zlib';

const brotli = promisify(brotliCompress);
const gzip = promisify(gzipCallback);

// Only static imports of the requested page, without the window modules already linked
// from index.html. boot.js starts these after Core confirms the session.
function pageScripts(bundle, page, html) {
  const files = new Set();
  function add(file) {
    if (files.has(file) || !file.endsWith('.js') || html.includes(`"/${file}"`)) return;
    const chunk = bundle[file];
    if (chunk?.type !== 'chunk') return;
    files.add(file);
    for (const dep of chunk.imports) add(dep);
  }
  for (const chunk of Object.values(bundle)) {
    if (chunk.type === 'chunk' && chunk.facadeModuleId?.endsWith(`/src/${page}.tsx`)) add(chunk.fileName);
  }
  return [...files].map((file) => '/' + file);
}

/**
 * The face every page's words are set in (Inter, its latin part: English and German alike) is asked for with the page
 * itself (a preload in index.html), not only once the stylesheet has been read and text laid out: the words are drawn
 * in it at once instead of swapping from a stand-in face (font-display: swap) a moment later.
 */
export function preloadFace() {
  return {
    name: 'vigil-preload-face',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const scripts = (entry) => pageScripts(ctx.bundle ?? {}, entry, html);
        const shell = scripts('shell/Shell');
        const page = (name) => scripts('pages/' + name).filter((file) => !shell.includes(file));
        const entries = { shell, login: scripts('pages/Login'), home: page('Dashboard'), list: page('ResourceList') };
        const hints = Object.entries(entries).map(([name, files]) => `data-${name}="${files.join(' ')}"`);
        html = html.replace('src="/boot.js"', `src="/boot.js" ${hints.join(' ')}`);
        html = html.replaceAll('<link rel="stylesheet"', '<link rel="stylesheet" data-entry');
        const face = Object.keys(ctx.bundle ?? {}).find((f) => /\/inter-latin-(?:wght|opsz)-normal-[\w-]+\.woff2$/.test(f));
        if (!face) return html;
        return html.replace('</head>', `  <link rel="preload" href="/${face}" as="font" type="font/woff2" crossorigin>\n  </head>`);
      },
    },
  };
}

/** `folder`: where the build's files are, under its outDir (the app's are in assets; the share page's beside its document: '') */
export function compressed({ folder = 'assets' } = {}) {
  let outDir = 'dist';
  return {
    name: 'vigil-compressed',
    apply: 'build',
    configResolved(c) {
      // an --outDir given as an absolute path is used as it is (join would put it under the root)
      outDir = resolve(c.root, c.build.outDir);
    },
    writeBundle: {
      order: 'post',
      async handler() {
        const dir = join(outDir, folder);
        const pending = readdirSync(dir)
          .filter((name) => /\.(js|css|svg|json|txt)$/.test(name))
          .map((name) => join(dir, name))
          .map((path) => ({ path, size: statSync(path).size }))
          .filter(({ size }) => size >= 1024)
          .sort((a, b) => a.size - b.size);

        // Start the biggest chunks first. Bound concurrent Brotli encoders even on large CI hosts.
        async function worker() {
          for (let file = pending.pop(); file; file = pending.pop()) {
            const data = readFileSync(file.path);
            const params = { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length };
            writeFileSync(`${file.path}.br`, await brotli(data, { params }));
            writeFileSync(`${file.path}.gz`, await gzip(data, { level: 9 }));
          }
        }
        await Promise.all(Array.from({ length: Math.min(availableParallelism(), 4) }, worker));
      },
    },
  };
}
