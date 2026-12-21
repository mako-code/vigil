#!/usr/bin/env node
// Every page's scene (packages/web/src/components/Scene.tsx) against a running Core, signed in as admin /
// vigil-admin-pw: on each page of the list below, the header wears the scene its place names (data-scene; a page whose
// empty state shows its scene hides the header's, one drawing a view), the picture
// arrives in its own chunk (scenes-*.js) after the page has drawn, is aria-hidden, plays once (data-active) and rests
// still with no transition left running, and nothing in the header moves when it arrives (the title's box is the same
// before and after); under Reduce motion it lands at once (every transition of its parts 0 s). No console error.
// With --shots <dir>, each page's header mid-way through its play and at rest, light and dark, at the widths given
// (default 390, 1440 and 2560).
//   node e2e/scene-check.mjs <core> [--shots <dir>] [--widths 390,1440,2560] [--lang en|de]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const core = args[0] ?? 'http://127.0.0.1:8460';
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const shots = opt('--shots');
const widths = (opt('--widths') ?? '390,1440,2560').split(',').map(Number);
const lang = opt('--lang') ?? 'en';
if (shots) mkdirSync(shots, { recursive: true });

/** each page and the scene its header wears (the place's, or the page's own: a channel, a volume, Settings' groups) */
const PAGES = [
  ['/', 'dashboard'],
  ['/apps', 'apps'],
  ['/apps/new', 'apps'],
  ['/builds', 'builds'],
  ['/builds/new', 'builds'],
  ['/sandboxes', 'sandboxes'],
  ['/sandboxes/new', 'sandboxes'],
  ['/servers', 'servers'],
  ['/servers/local', 'servers'],
  ['/servers/new', 'servers'],
  ['/containers', 'containers'],
  ['/terminals', 'terminals'],
  ['/workflows', 'workflows'],
  ['/workflows?tab=schedules', 'workflows'],
  ['/workflows/new', 'workflows'],
  ['/blueprints', 'blueprints'],
  ['/blueprints/new', 'blueprints'],
  ['/secrets', 'secrets'],
  ['/audit', 'audit'],
  ['/activity', 'activity'],
  ['/alerts', 'alerts'],
  ['/alerts/channels/new', 'channels'],
  ['/settings', 'settings'],
  ['/settings/users', 'people'],
  ['/settings/groups', 'people'],
  ['/settings/sign-in', 'access'],
  ['/settings/security', 'access'],
  ['/settings/scans', 'access'],
  ['/settings/ci-trust', 'access'],
  ['/settings/github', 'integrations'],
  ['/settings/providers', 'integrations'],
  ['/settings/ai', 'integrations'],
  ['/settings/templates', 'integrations'],
  ['/settings/core', 'settings'],
  ['/settings/tags', 'settings'],
  ['/settings/backups', 'backups'],
  ['/settings/import', 'import'],
  ['/settings/builds', 'builds'],
  ['/settings/onboarding', 'servers'],
  ['/settings/diagnostics', 'diagnostics'],
  ['/profile', 'account'],
  ['/api', 'integrations'],
];

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const browser = await chromium.launch();

async function open({ theme = 'light', width = 1440, reduced = false } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: reduced ? 'reduce' : 'no-preference',
    // the scenes' chunk is fetched from Core every time, where the check can hold it back
    serviceWorkers: 'block',
  });
  await ctx.addInitScript((th) => {
    try {
      localStorage.setItem('vigil:theme', th);
    } catch {}
  }, theme);
  const res = await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  if (!res.ok()) throw new Error(`sign-in: ${res.status()}`);
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang }, headers: { origin: core } });
  const page = await ctx.newPage();
  const errors = [];
  // with service workers blocked, the app's registration finds none (lib/pwa.ts reads its `waiting`): not the scenes'
  page.on('console', (m) => m.type() === 'error' && !/reading 'waiting'/.test(m.text()) && errors.push(m.text()));
  page.on('pageerror', (e) => !/reading 'waiting'/.test(String(e)) && errors.push(String(e)));
  return { ctx, page, errors };
}

const title = (page) =>
  page.evaluate(() => {
    const r = document.querySelector('[data-slot=page-header-title]')?.getBoundingClientRect();
    return r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : '';
  });

// ------------------------------------------------------------------ each page, light, 1440
{
  const { ctx, page, errors } = await open();
  for (const [path, scene] of PAGES) {
    // the title as first drawn, before the scene's chunk can have come (its request held until then)
    let release;
    const held = new Promise((r) => (release = r));
    const chunk = /\/assets\/scenes-[^/]+\.js$/;
    await page.route(chunk, async (route) => {
      await held;
      await route.continue().catch(() => {});
    });
    await page.goto(`${core}${path}`);
    await page.waitForSelector('[data-slot=page-header-title]');
    await page.waitForTimeout(150);
    const drawnFirst = await page.locator('[data-scene] [data-slot=iso]').count();
    const before = await title(page);
    release();
    const art = await page
      .waitForSelector('[data-scene] [data-slot=iso][data-active]', { state: 'attached', timeout: 8000 })
      .catch(() => null);
    await page.waitForTimeout(1400);
    const got = await page.evaluate(() => {
      const box = document.querySelector('[data-page-part="0"] > [data-scene]');
      // an empty state's scene, when the page shows one: the header's own steps aside for it (one drawing a view)
      const empty = document.querySelector('[data-scene-empty]');
      const shown = empty ?? box;
      const svg = shown?.querySelector('[data-slot=iso]');
      return {
        name: box?.getAttribute('data-scene'),
        hidden: shown?.getAttribute('aria-hidden'),
        active: svg?.hasAttribute('data-active'),
        moving: svg ? document.getAnimations().filter((a) => svg.contains(a.effect?.target ?? null)).length : -1,
        aside: !empty || (!!box && getComputedStyle(box).display === 'none'),
      };
    });
    const after = await title(page);
    await page.unroute(chunk);
    check(drawnFirst === 0, `${path}: the header draws before the scene's chunk is there`);
    check(!!art && got.name === scene, `${path}: the header wears the ${scene} scene (${got.name})`);
    check(got.hidden === 'true' && got.active && got.moving === 0, `${path}: aria-hidden, played, at rest`);
    check(got.aside, `${path}: with an empty state's scene, the header's steps aside`);
    check(before === after, `${path}: nothing in the header moved when the scene arrived (${before} / ${after})`);
  }
  check(!errors.length, `no console error${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

// ------------------------------------------------------------------ Reduce motion: it lands at once
{
  const { ctx, page } = await open({ reduced: true });
  await page.goto(`${core}/sandboxes`);
  // the one in sight: with no sandboxes yet the empty state's scene, and the header's steps aside (hidden)
  await page.locator('[data-scene] [data-slot=iso][data-active]').filter({ visible: true }).first().waitFor();
  const slow = await page.evaluate(
    () =>
      [...document.querySelectorAll('[data-scene] [data-part]')].filter((el) =>
        getComputedStyle(el)
          .transitionDuration.split(',')
          .some((d) => parseFloat(d) > 0.13),
      ).length,
  );
  check(slow === 0, `Reduce motion: no part travels (${slow} with a transition)`);
  await ctx.close();
}

// ------------------------------------------------------------------ frames: mid-way and at rest
if (shots) {
  for (const theme of ['light', 'dark'])
    for (const width of widths) {
      const { ctx, page } = await open({ theme, width });
      for (const [path, scene] of PAGES) {
        await page.goto(`${core}${path}`);
        await page.waitForSelector('[data-scene] [data-slot=iso][data-active]', { timeout: 8000 }).catch(() => null);
        // mid-way: every transition of the scene held at 200 ms into its play
        await page.evaluate(() => {
          const svg = document.querySelector('[data-scene] [data-slot=iso]');
          for (const a of document.getAnimations())
            if (svg?.contains(a.effect?.target ?? null)) {
              a.pause();
              a.currentTime = 200;
            }
        });
        const header = page.locator('[data-page-part="0"]').first();
        const name = `${path.replace(/[/?=&]+/g, '_').replace(/^_|_$/g, '') || 'home'}-${scene}-${width}-${theme}-${lang}`;
        await header.screenshot({ path: join(shots, `${name}-mid.png`) }).catch(() => {});
        await page.evaluate(() => document.getAnimations().forEach((a) => a.play()));
        await page.waitForTimeout(1300);
        await header.screenshot({ path: join(shots, `${name}-rest.png`) }).catch(() => {});
      }
      await ctx.close();
    }
}

await browser.close();
console.log(failures.length ? `\nscene-check: ${failures.length} failed` : '\nscene-check: every page wears its scene');
process.exit(failures.length ? 1 : 0);
