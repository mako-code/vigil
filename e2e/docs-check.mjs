import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkInBrowsers } from './browser-core.mjs';

const docs = resolve(process.env.VIGIL_DOCS_DIR || fileURLToPath(new URL('../docs/site/.vitepress/dist', import.meta.url)));
const routes = readdirSync(docs, { recursive: true })
  .filter((name) => name.endsWith('.html'))
  .map(
    (name) =>
      '/docs/' +
      name
        .replaceAll('\\', '/')
        .replace(/(^|\/)index\.html$/, '$1')
        .replace(/\.html$/, ''),
  )
  .sort();
assert.ok(routes.includes('/docs/') && routes.includes('/docs/reference/resources'), 'Build the docs before checking them.');

async function checkPage(page, url) {
  const response = await page.goto(url);
  assert.equal(response.status(), 200, url);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1024, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const issue = await page.evaluate(() => {
      if (document.documentElement.scrollWidth > innerWidth) return 'page overflows';
      for (const table of document.querySelectorAll('.vp-doc table')) {
        if (!table.clientWidth) continue;
        const column = table.closest('.vp-doc').getBoundingClientRect();
        const rect = table.getBoundingClientRect();
        if (rect.left < column.left - 1 || rect.right > column.right + 1) return 'table exceeds text column';
        if (table.scrollWidth > table.clientWidth + 1) return 'table requires horizontal scrolling';
        const row = table.tBodies[0]?.rows[0];
        if (innerWidth === 320 && row?.cells.length > 2) {
          const [first, second] = row.cells;
          if (second.getBoundingClientRect().top < first.getBoundingClientRect().bottom) return 'fields do not stack on phone';
        }
      }
    });
    assert.ok(!issue, `${url} at ${width}px: ${issue}`);
  }
}

await checkInBrowsers({ env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_DOCS_DIR: docs } }, async ({ browser, core }) => {
  const queue = [...routes];
  const errors = [];
  async function visit() {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    while (queue.length) await checkPage(page, core.url + queue.shift());
  }
  await Promise.all(Array.from({ length: 3 }, visit));
  assert.deepEqual(errors, []);
  console.log(`ok  ${routes.length} documentation pages at 320px and 1024px`);
});
