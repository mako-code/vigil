// perf: what the web app does when nobody touches it, and what it keeps over a long session (Chromium, CDP metrics).
//
//   rest:    each page left alone for REST_S seconds after it settled: script, layout and style work, layouts and
//            style recalculations, animation frames the page asked for (requestAnimationFrame), live socket messages
//   scroll:  a long list scrolled to its end and back: long tasks, worst frame
//   session: SESSION_MIN minutes with the live socket on, a page change every 30 s round the pages; after a forced
//            garbage collection each minute: JS heap, DOM nodes, event listeners
//   node e2e/perf-rest.mjs <base> <out.json> [--rest-s 30] [--session-min 10] [--paths /,/apps,...]
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { vigil } from './api.mjs';

const [BASE, OUT] = process.argv.slice(2);
const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const REST_S = Number(arg('--rest-s', 30));
const SESSION_MIN = Number(arg('--session-min', 10));
const v = await vigil(BASE, 'admin', 'vigil-admin-pw');
const app = (await v.read('ListApps')).find((s) => s.state === 'Running') ?? (await v.read('ListApps'))[0];
const server = (await v.read('ListServers')).find((s) => s.state === 'Ok') ?? (await v.read('ListServers'))[0];
const PATHS = arg('--paths', '')
  ? arg('--paths').split(',')
  : ['/', '/apps', '/servers', `/apps/${app.id}`, `/servers/${server.id}`, '/activity', '/containers', '/workflows'];
const label = (p) => p.replace(app.id, ':app').replace(server.id, ':server');

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
await ctx.addCookies(v.cookie.split('; ').map((c) => ({ name: c.split('=')[0], value: c.split('=').slice(1).join('='), url: BASE })));
await ctx.addInitScript(() => {
  const w = (window.__rest = { raf: 0, ws: 0, lt: [], frames: [] });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (f) => (w.raf++, raf(f));
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', () => w.ws++);
    }
  };
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.lt.push({ s: e.startTime, d: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
});
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Performance.enable');
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
const nav = (p) =>
  page.evaluate((p) => {
    history.pushState({}, '', p);
    dispatchEvent(new PopStateEvent('popstate'));
  }, p);
await page.goto(BASE + '/');
await page.waitForSelector('[data-slot=page-shell]', { timeout: 30000 });
await page.waitForTimeout(3000);

const out = { rest_s: REST_S, rest: {}, scroll: {}, session: [] };
for (const p of PATHS) {
  await nav(p);
  await page.waitForTimeout(5000);
  const r0 = await page.evaluate(() => ({ raf: window.__rest.raf, ws: window.__rest.ws }));
  const m0 = await metrics();
  await page.waitForTimeout(REST_S * 1000);
  const m1 = await metrics();
  const r1 = await page.evaluate(() => ({ raf: window.__rest.raf, ws: window.__rest.ws }));
  const per = (k) => +(((m1[k] - m0[k]) * 60) / REST_S).toFixed(3);
  const row = {
    script_ms_per_min: Math.round(per('ScriptDuration') * 1000),
    task_ms_per_min: Math.round(per('TaskDuration') * 1000),
    layout_ms_per_min: Math.round(per('LayoutDuration') * 1000),
    style_ms_per_min: Math.round(per('RecalcStyleDuration') * 1000),
    layouts_per_min: per('LayoutCount'),
    style_recalcs_per_min: per('RecalcStyleCount'),
    raf_per_min: Math.round(((r1.raf - r0.raf) * 60) / REST_S),
    socket_messages_per_min: Math.round(((r1.ws - r0.ws) * 60) / REST_S),
  };
  out.rest[label(p)] = row;
  console.log(
    `rest ${label(p).padEnd(16)} task ${String(row.task_ms_per_min).padStart(5)} ms/min (script ${row.script_ms_per_min}, layout ${row.layout_ms_per_min}, style ${row.style_ms_per_min}); ${row.layouts_per_min} layouts, ${row.style_recalcs_per_min} style recalcs, ${row.raf_per_min} rAF, ${row.socket_messages_per_min} socket msgs /min`,
  );
}

// a long list, scrolled
for (const p of ['/workflows', '/apps']) {
  await nav(p);
  await page.waitForTimeout(3000);
  await page.evaluate(() => (window.__rest.lt = []));
  const worst = await page.evaluate(async () => {
    const el =
      [document.querySelector('[data-slot=page-shell-scroll]'), ...document.querySelectorAll('[data-page-slot] *')].find(
        (e) => e && e.scrollHeight > e.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(e).overflowY),
      ) ?? document.scrollingElement;
    let last = performance.now();
    let worst = 0;
    let frames = 0;
    const step = el.scrollHeight / 60;
    for (const dir of [1, -1]) {
      for (let i = 0; i < 60; i++) {
        el.scrollTop += dir * step;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        worst = Math.max(worst, now - last);
        last = now;
        frames++;
      }
    }
    return { worst: Math.round(worst), frames, height: el.scrollHeight };
  });
  const lt = await page.evaluate(() => window.__rest.lt);
  out.scroll[p] = { ...worst, long_tasks: lt.length, longest: Math.round(Math.max(0, ...lt.map((x) => x.d))) };
  console.log(
    `scroll ${p}: ${worst.frames} frames over ${worst.height}px, worst frame ${worst.worst} ms, ${lt.length} long tasks (longest ${out.scroll[p].longest} ms)`,
  );
}

// the session
await cdp.send('HeapProfiler.enable');
const t0 = Date.now();
let i = 0;
for (let minute = 0; minute <= SESSION_MIN; minute++) {
  await cdp.send('HeapProfiler.collectGarbage');
  const m = await metrics();
  const row = {
    minute,
    heap_mb: +(m.JSHeapUsedSize / 1048576).toFixed(1),
    nodes: m.Nodes,
    listeners: m.JSEventListeners,
    documents: m.Documents,
  };
  out.session.push(row);
  console.log(`session min ${String(minute).padStart(2)}: heap ${row.heap_mb} MB, ${row.nodes} nodes, ${row.listeners} listeners`);
  if (minute === SESSION_MIN) break;
  for (let s = 0; s < 2; s++) {
    await nav(PATHS[i++ % PATHS.length]);
    await page.waitForTimeout(30_000);
  }
}
out.session_minutes = Math.round((Date.now() - t0) / 60000);
writeFileSync(OUT, JSON.stringify(out, null, 2));
await browser.close();
process.exit(0);
