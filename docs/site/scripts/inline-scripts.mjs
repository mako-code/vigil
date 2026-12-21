// After `vitepress build`: every inline <script> of the built pages moved to a file of its own beside them, so Core can
// serve the docs under its strict Content-Security-Policy (script-src 'self', no inline scripts). A script keeps its
// place in the page and runs as before (a classic script with src blocks just as an inline one does).
import { parse } from 'parse5';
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
  let next = '';
  let offset = 0;
  function visit(node) {
    if (node.tagName !== 'script') {
      for (const child of node.childNodes ?? []) visit(child);
      return;
    }
    const attr = (name) => node.attrs.find((a) => a.name === name);
    const type = attr('type')?.value.trim().toLowerCase();
    if (attr('src') || (type && !['module', 'text/javascript', 'application/javascript'].includes(type))) return;
    const loc = node.sourceCodeLocation;
    if (!loc?.endTag) throw new Error(`Unclosed script in ${page}`);
    const body = html.slice(loc.startTag.endOffset, loc.endTag.startOffset);
    if (!body.trim()) return;
    const name = `inline.${createHash('sha256').update(body).digest('hex').slice(0, 16)}.js`;
    if (!written.has(name)) {
      writeFileSync(join(dist, 'assets', name), body);
      written.add(name);
    }
    moved++;
    const id = loc.attrs?.id;
    const end = loc.startTag.endOffset - 1;
    next += html.slice(offset, id?.startOffset ?? end);
    if (id) next += html.slice(id.endOffset, end);
    next += ` src="${base}assets/${name}"></script>`;
    offset = loc.endOffset;
  }
  visit(parse(html, { sourceCodeLocationInfo: true }));
  next += html.slice(offset);
  if (next !== html) writeFileSync(page, next);
}
console.log(`inline scripts: ${moved} moved out of ${pages.length} pages into ${written.size} files`);
