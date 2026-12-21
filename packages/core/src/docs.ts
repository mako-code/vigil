/**
 * The user documentation at /docs: the static site built from docs/site (npm run docs:build), served as files from
 * VIGIL_DOCS_DIR (default: the build beside this checkout). Public, as the sign-in page is: it holds no data. Clean
 * addresses (/docs/deploying/apps) find their .html; an unknown one gets the site's own 404 page. Nothing is fetched
 * elsewhere: the site bundles its faces and searches locally, and its scripts are files (Core's CSP allows no inline
 * script; scripts/inline-scripts.mjs moved them out at build).
 */
import type { Hono } from 'hono';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** The file a docs address names, inside `dir` only, or undefined. */
export function docsFile(dir: string, path: string): string | undefined {
  let rel: string;
  try {
    rel = decodeURIComponent(path.replace(/^\/docs\/?/, ''));
  } catch {
    return undefined;
  }
  if (rel.includes('\0')) return undefined;
  const base = resolve(dir);
  const want = normalize(join(base, rel));
  if (want !== base && !want.startsWith(base + sep)) return undefined;
  for (const f of [want, `${want}.html`, join(want, 'index.html')]) {
    try {
      if (statSync(f).isFile()) return f;
    } catch {
      // not there: the next candidate is tried
    }
  }
  return undefined;
}

export function docsRoutes(app: Hono, dir: string) {
  app.get('/docs', (c) => c.redirect('/docs/', 301));
  app.get('/docs/*', (c) => {
    if (!existsSync(join(dir, 'index.html'))) {
      return c.text('The documentation is not built on this Core (npm run docs:build). It is also in the repository under docs/site.', 404);
    }
    const file = docsFile(dir, c.req.path);
    const missing = !file;
    const path = file ?? join(dir, '404.html');
    const type = TYPES[extname(path)] ?? 'application/octet-stream';
    c.header('Content-Type', type);
    // hashed assets never change; pages are read again each time
    c.header('Cache-Control', /\/assets\//.test(c.req.path) && !missing ? 'public, max-age=31536000, immutable' : 'no-cache');
    return c.body(readFileSync(path), missing ? 404 : 200);
  });
}
