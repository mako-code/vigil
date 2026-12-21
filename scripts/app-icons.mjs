#!/usr/bin/env node
// Vigil's logo and app icons, from the outlines in scripts/brand/outlined.json (scripts/brand/build.py turns them into
// SVG and React): packages/web/src/shell/VigilMark.tsx, the web app's icon.svg and its PNG icons (drawn in Chromium),
// and the docs site's brand files.
//
//   node scripts/app-icons.mjs            write the files that differ
//   node scripts/app-icons.mjs --check    exit 1 when one is outdated or missing
//
// Needs python3 and Chromium for playwright-core (npx playwright-core install chromium).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--check')) throw new Error('Usage: node scripts/app-icons.mjs [--check]');
const check = args[0] === '--check';
const root = join(import.meta.dirname, '..');
const source = JSON.parse(execFileSync('python3', [join(import.meta.dirname, 'brand/build.py')], { encoding: 'utf8' }));
const icons = 'packages/web/public/icons';
const files = new Map([
  ['packages/web/src/shell/VigilMark.tsx', source.component],
  [`${icons}/icon.svg`, source.favicon],
  ['docs/site/public/brand/icon.svg', source.favicon],
]);
for (const [name, svg] of Object.entries(source.wordmarks)) files.set(`docs/site/public/brand/${name}`, svg);

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const [name, size, svg] of [
    ['icon-192.png', 192, source.square],
    ['icon-512.png', 512, source.square],
    ['maskable-512.png', 512, source.maskable],
    ['apple-touch-icon.png', 180, source.square],
  ]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>*{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`);
    files.set(`${icons}/${name}`, await page.screenshot({ omitBackground: true }));
  }
} finally {
  await browser.close();
}

let changed = 0;
for (const [path, content] of files) {
  const target = join(root, path);
  if (existsSync(target) && readFileSync(target).equals(Buffer.from(content))) continue;
  changed++;
  if (check) {
    console.error(`Outdated or missing: ${path}`);
    process.exitCode = 1;
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    console.log(`Wrote ${path}`);
  }
}
if (!changed) console.log(`All ${files.size} brand assets are current.`);
