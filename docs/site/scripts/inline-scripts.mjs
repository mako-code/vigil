// After `vitepress build`: every inline <script> of the built pages moved to a file of its own beside them, so Core can
// serve the docs under its strict Content-Security-Policy (script-src 'self', no inline scripts). A script keeps its
// place in the page and runs as before (a classic script with src blocks just as an inline one does).
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = fileURLToPath(new URL('../.vitepress/dist/', import.meta.url));
const base = '/docs/';
mkdirSync(join(dist, 'assets'), { recursive: true });

const pages = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.html')) pages.push(p);
  }
};
walk(dist);

const written = new Set();
let moved = 0;
for (const page of pages) {
  const html = readFileSync(page, 'utf8');
  const next = html.replace(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g, (whole, attrs = '', body) => {
    if (/\ssrc=/.test(attrs) || !body.trim()) return whole;
    // JSON data blocks (type="application/json" and the like) are not scripts: they stay
    const type = /\stype=["']?([^"'\s>]+)/.exec(attrs)?.[1];
    if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) return whole;
    const name = `inline.${createHash('sha256').update(body).digest('hex').slice(0, 16)}.js`;
    if (!written.has(name)) {
      writeFileSync(join(dist, 'assets', name), body);
      written.add(name);
    }
    moved++;
    return `<script${attrs.replace(/\sid=["'][^"']*["']/, '')} src="${base}assets/${name}"></script>`;
  });
  if (next !== html) writeFileSync(page, next);
}
console.log(`inline scripts: ${moved} moved out of ${pages.length} pages into ${written.size} files`);
