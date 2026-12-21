// The build's service worker: once Vite has written dist (the hashed assets, index.html and what public/ holds), it
// writes dist/sw.js from pwa/sw.js with the app shell (the files needed to open offline) and the build's version (a hash of their
// contents), so a new build is a new worker with a cache of its own.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

/** the shell and version of a built dist (exported for tests) */
export function shellOf(dist) {
  const files = walk(dist)
    .map((f) => `/${relative(dist, f).split('\\').join('/')}`)
    // (the .br and .gz copies are the same files for a browser that takes them: compress.mjs. Core's own pages, built
    // into dist/own-pages after the app, are no part of the app: the worker neither keeps nor answers them, so they
    // are no part of its version either)
    .filter(
      (p) =>
        p !== '/sw.js' &&
        !p.endsWith('.map') &&
        !p.endsWith('.br') &&
        !p.endsWith('.gz') &&
        !p.startsWith('/.') &&
        !p.startsWith('/own-pages/'),
    )
    .sort();
  const h = createHash('sha256');
  for (const p of files)
    h.update(p)
      .update('\0')
      .update(readFileSync(join(dist, p)))
      .update('\0');
  // Keep the entry, its static imports, fonts and the offline message. A visit to the
  // login screen must not download every route, terminal, editor and translation.
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const linked = new Set(Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), (m) => m[1]));
  const shell = files.filter(
    (p) =>
      linked.has(p) ||
      /^\/(?:index\.html|boot\.js|manifest\.webmanifest|icons\/.+|assets\/(?:app-[\w-]{8}\.js|mona-sans-latin-wdth-normal-[\w-]+\.woff2))$/.test(
        p,
      ),
  );
  return { files: shell, version: h.digest('hex').slice(0, 16) };
}

export function serviceWorker() {
  let outDir = 'dist';
  let root = process.cwd();
  return {
    name: 'vigil-service-worker',
    apply: 'build',
    configResolved(c) {
      root = c.root;
      // an absolute --outDir is used as it is (join would put it under the root)
      outDir = resolve(c.root, c.build.outDir);
    },
    writeBundle() {
      const { files, version } = shellOf(outDir);
      const src = readFileSync(join(root, 'pwa/sw.js'), 'utf8');
      const out = src.replace("'__VIGIL_VERSION__'", JSON.stringify(version)).replace('__VIGIL_SHELL__', JSON.stringify(files));
      writeFileSync(join(outDir, 'sw.js'), out);
    },
  };
}
