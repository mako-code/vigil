#!/usr/bin/env node
// How a fresh page load fills the screen, frame by frame, against a running Core (signed in as admin /
// vigil-admin-pw). For each page it films the load (Chromium's screencast: one frame per change on screen) and reads
// every frame's pixels: the first frame that shows the window (the sidebar), the first that shows the page's header,
// the first whose body is drawn as it settles (its data), and how many frames showed the window with the page's pane
// still empty. Beside that, what the page's DOM held at each animation frame (the header, the data: `dom` columns), and
// with `--waterfall` what each load waited for: /auth/me, the lists, the page's chunk, the socket, long frames.
//
// Warm (the default) is a person who has used Vigil in this browser: the service worker and the cache hold the app,
// and each load is a new tab opened on the page's address. `--cold` is a first visit: a new browser profile each time.
//
//   node e2e/load-film.mjs <core> [--runs 5] [--cold] [--frames <dir>] [--waterfall] [--theme dark|light]
//                                 [--width 1440] [--lang en|de] [--pages /,/apps,…] [--json <file>]
//
// `--json <file>` adds each run's numbers to the file (a list of runs, kept across calls), so runs of two builds taken
// in turn (a fairer comparison on a busy machine) can be put together: `node e2e/load-film.mjs --report <file>…`
// prints their medians per page and file.
//
// Pages by default: /, /apps, /servers, the first running app's page, /settings/users, /activity (seed:
// e2e/motion-seed.mjs). `--frames <dir>` keeps the first run's frames of each page, named by their time and what they
// show (empty, window, BLANK-PANE, header, settled).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
if (args[0] === '--report') {
  // the medians of runs kept by --json, per file and page
  const { readFileSync } = await import('node:fs');
  const med = (xs) => {
    const v = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
    return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
  };
  const rows = [];
  for (const f of args.slice(1)) {
    const all = JSON.parse(readFileSync(f, 'utf8'));
    for (const page of [...new Set(all.map((r) => r.page))]) {
      const rs = all.filter((r) => r.page === page);
      const m = (k) => med(rs.map((r) => r[k]));
      rows.push({
        file: f.replace(/.*\//, ''),
        page: page.length > 20 ? page.slice(0, 10) + '…' : page,
        runs: rs.length,
        fcp: m('fcp'),
        window: m('window'),
        header: m('header'),
        settled: m('settled'),
        'blank frames': m('blank'),
        'blank ms': m('blankMs'),
        'connecting ms': m('connectingMs'),
      });
    }
  }
  console.table(rows);
  process.exit(0);
}
const core = (args[0] && !args[0].startsWith('--') ? args[0] : 'http://127.0.0.1:8460').replace(/\/$/, '');
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const runs = Number(opt('runs', 5));
const cold = args.includes('--cold');
const framesDir = opt('frames', null);
const waterfall = args.includes('--waterfall');
const theme = opt('theme', 'dark');
const width = Number(opt('width', 1440));
const height = 900;
const lang = opt('lang', 'en');

const login = await fetch(`${core}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: core },
  body: JSON.stringify({ username: 'admin', password: 'vigil-admin-pw' }),
});
if (!login.ok) throw new Error(`sign-in: ${login.status} ${await login.text()}`);
const cookie = login.headers
  .getSetCookie()
  .map((c) => c.split(';')[0])
  .join('; ');
const api = async (name, params = {}) => {
  const r = await fetch(`${core}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: core },
    body: JSON.stringify(params),
  });
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return r.json();
};
const apps = await api('ListApps');
const app = apps.find((a) => a.state === 'Running') ?? apps[0];
// the DOM's word for "the data is in": a row of the page's table or list with text in it
const ROWS = '[data-page-slot] :is(table tbody tr, [role=row], li, [data-slot=card])';
const PAGES = ['/', '/apps', '/servers', ...(app ? [`/apps/${app.id}`] : []), '/settings/users', '/activity'];
const pages = opt('pages', null)?.split(',') ?? PAGES;

/**
 * In the page, from the document's start: at every animation frame, what the DOM holds (the window, the page's header
 * and how opaque it is, rows of data, the connection's word); the socket's open and first message; long frames.
 */
function sampler(rowsSel) {
  const samples = [];
  const film = { samples, ws: {}, loaf: [] };
  window.__film = film;
  const opacity = (el) => {
    let o = 1;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= Number(getComputedStyle(e).opacity || 1);
    return o;
  };
  const shown = (el) => {
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight) return 0;
    return opacity(el);
  };
  let last = '';
  // stamped when the callback runs (just before the frame is drawn): rAF's own timestamp is the frame's start, which in
  // a long frame is long before it paints
  const tick = () => {
    const now = performance.now();
    const nav = document.querySelector('[data-slot=page-shell] nav, nav[aria-label]');
    const h1 = document.querySelector('[data-page-slot] h1');
    const status = document.querySelector('[role=status][title]');
    const s = {
      t: Math.round(now),
      window: shown(nav) > 0.05,
      header: Math.round(shown(h1) * 100) / 100,
      data: [...document.querySelectorAll(rowsSel)].some((e) => shown(e) > 0.05 && (e.textContent ?? '').trim()),
      connecting: !!status && !/^(live|verbunden)$/i.test((status.textContent ?? '').trim()),
    };
    const key = JSON.stringify({ ...s, t: 0 });
    samples.push(key === last ? { t: s.t, same: true } : s);
    last = key;
    if (now < 6000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries())
        film.loaf.push({ start: Math.round(e.startTime), dur: Math.round(e.duration), render: Math.round(e.renderStart) });
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(...a) {
      super(...a);
      film.ws.start ??= performance.now();
      this.addEventListener('open', () => (film.ws.open ??= performance.now()));
      this.addEventListener('message', () => (film.ws.first ??= performance.now()));
    }
  };
}

/** In a page of its own: each frame's ink (pixels that stand out from the region's ground) in the regions given. */
function inkOf({ frames, regions, scale }) {
  return Promise.all(
    frames.map(async (b64) => {
      let bmp;
      try {
        bmp = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob());
      } catch {
        return null;
      }
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(bmp, 0, 0);
      const k = bmp.width / scale;
      const out = {};
      for (const [name, [x0, y0, x1, y1]] of Object.entries(regions)) {
        const w = Math.max(1, Math.round((x1 - x0) * k));
        const h = Math.max(1, Math.round((y1 - y0) * k));
        const d = g.getImageData(Math.round(x0 * k), Math.round(y0 * k), w, h).data;
        // the ground: the region's most common luminance; ink: a pixel 40 or more away from it
        const bins = new Uint32Array(64);
        const lum = new Uint8Array(w * h);
        for (let i = 0, j = 0; i < d.length; i += 4, j++) {
          lum[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
          bins[lum[j] >> 2]++;
        }
        const ground = (bins.indexOf(Math.max(...bins)) << 2) + 2;
        let ink = 0;
        for (let j = 0; j < lum.length; j++) if (Math.abs(lum[j] - ground) >= 40) ink++;
        out[name] = ink;
      }
      return out;
    }),
  );
}

const median = (xs) => {
  const v = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.floor((v.length - 1) / 2)];
};

const browser = await chromium.launch(opt('channel', null) ? { channel: opt('channel') } : {});
const analyzer = await (await browser.newContext()).newPage();
const contextOpts = { viewport: { width, height }, colorScheme: theme, serviceWorkers: cold ? 'block' : 'allow' };
async function newContext() {
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(
    ([l, th]) => {
      try {
        localStorage.setItem('vigil:lang', l);
        localStorage.setItem('vigil:theme', th);
      } catch {}
    },
    [lang, theme],
  );
  const res = await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  if (!res.ok()) throw new Error(`sign-in in the browser: ${res.status()}`);
  return ctx;
}

let warm = null;
if (!cold) {
  // a browser that has used Vigil: the worker installed and in control, the app in its cache
  warm = await newContext();
  const p = await warm.newPage();
  await p.goto(`${core}/`);
  await p.waitForFunction(() => navigator.serviceWorker?.controller || !window.isSecureContext, null, { timeout: 15000 }).catch(() => {});
  await p.reload();
  await p.waitForSelector('[data-page-slot] h1', { timeout: 15000 });
  await p.evaluate(() => document.fonts.ready);
  await p.close();
}

async function measure(path, run) {
  const ctx = cold ? await newContext() : warm;
  const page = await ctx.newPage();
  await page.addInitScript(sampler, ROWS);
  const cdp = await ctx.newCDPSession(page);
  const filmed = [];
  cdp.on('Page.screencastFrame', (f) => {
    filmed.push({ wall: f.metadata.timestamp * 1000, data: f.data });
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
  await page.goto(`${core}${path}`, { waitUntil: 'load' });
  // the page settles: its rows are in (or 5 s), then the last frames come
  await page.waitForFunction(() => window.__film?.samples?.some((s) => s.data), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(700);
  await cdp.send('Page.stopScreencast').catch(() => {});
  // the frames as the film stopped (one still on its way may land after)
  const frames = filmed.slice();
  const r = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint');
    const res = performance
      .getEntriesByType('resource')
      .map((e) => ({ name: e.name.replace(location.origin, ''), start: Math.round(e.startTime), end: Math.round(e.responseEnd) }));
    const rect = (el) => el && el.getBoundingClientRect().toJSON();
    return {
      origin: performance.timeOrigin,
      ttfb: Math.round(nav.responseStart),
      dcl: Math.round(nav.domContentLoadedEventEnd),
      fcp: fcp ? Math.round(fcp.startTime) : null,
      samples: window.__film.samples,
      loaf: window.__film.loaf,
      ws: Object.fromEntries(Object.entries(window.__film.ws).map(([k, v]) => [k, Math.round(v)])),
      res,
      side: rect(document.querySelector('[data-slot=page-shell] nav, nav[aria-label]')),
      slot: rect(document.querySelector('[data-page-slot]')),
      h1: rect(document.querySelector('[data-page-slot] h1')),
    };
  });
  // fill each repeated sample with the state it repeats
  let prev = null;
  const samples = r.samples.map((s) => (prev = s.same ? { ...prev, t: s.t } : s));
  const first = (f) => samples.find(f)?.t ?? null;
  const dom = {
    window: first((s) => s.window),
    header: first((s) => s.window && s.header > 0.05),
    data: first((s) => s.window && s.data),
  };

  // the frames' pixels: the sidebar, the page's header band (to under its title) and its body (below, to the foot)
  const left = Math.max(r.slot?.left ?? 280, (r.side?.right ?? 260) + 4);
  const right = Math.min(width - 4, r.slot?.right ?? width);
  const headTop = Math.max(48, (r.h1?.top ?? 80) - 24);
  const headFoot = Math.min(height - 100, (r.h1?.bottom ?? 120) + 8);
  const regions = {
    side: [8, 90, Math.max(40, (r.side?.right ?? 250) - 8), height - 120],
    head: [left, headTop, right, headFoot],
    body: [left, headFoot + 8, right, height - 8],
  };
  const ink = await analyzer.evaluate(inkOf, { frames: frames.map((f) => f.data), regions, scale: width });
  // a frame that could not be read (rare: a screencast frame cut short) counts as the one before it
  for (let i = 0; i < ink.length; i++) ink[i] ??= ink[i - 1] ?? { side: 0, head: 0, body: 0 };
  const final = ink.at(-1) ?? { side: 1, head: 1, body: 1 };
  const shot = frames.map((f, i) => {
    const k = ink[i];
    const part = (n) => (final[n] ? k[n] / final[n] : 0);
    return {
      t: Math.round(f.wall - r.origin),
      window: part('side') >= 0.5,
      header: part('head') >= 0.5,
      settled: part('head') >= 0.8 && part('body') >= 0.8,
      empty: part('head') < 0.1 && part('body') < 0.1,
    };
  });
  const firstShot = (f) => shot.find(f)?.t ?? null;
  const screen = {
    window: firstShot((s) => s.window),
    header: firstShot((s) => s.window && s.header),
    settled: firstShot((s) => s.window && s.settled),
  };
  // frames that showed the window with an empty page pane, and for how long (until the next frame)
  let blank = 0;
  let blankMs = 0;
  shot.forEach((s, i) => {
    if (!(s.window && s.empty)) return;
    blank++;
    blankMs += (shot[i + 1]?.t ?? s.t) - s.t;
  });
  if (framesDir && run === 0) {
    const dir = join(framesDir, path === '/' ? 'dash' : path.replace(/^\//, '').replace(/[/:]/g, '_'));
    mkdirSync(dir, { recursive: true });
    shot.forEach((s, i) => {
      const what = !s.window ? 'empty' : s.empty ? 'BLANK-PANE' : s.settled ? 'settled' : s.header ? 'header' : 'partial';
      writeFileSync(join(dir, `${String(i).padStart(2, '0')}-${s.t}ms-${what}.jpg`), Buffer.from(frames[i].data, 'base64'));
    });
  }
  const call = (re) => r.res.find((x) => re.test(x.name));
  const w = {
    me: call(/\/auth\/me/),
    lists: call(/ListAllResources/),
    // the page's own chunk: the first script asked for once the window's were in
    chunk: r.res.filter((x) => /\/assets\/.*\.js$/.test(x.name) && x.start > r.dcl - 5)[0],
  };
  await page.close();
  if (cold) await ctx.close();
  // how long the top bar said Connecting… (or Reconnecting…) as the page loaded
  let connectingMs = 0;
  samples.forEach((s, i) => s.connecting && s.window && (connectingMs += (samples[i + 1]?.t ?? s.t) - s.t));
  return { ...r, dom, screen, blank, blankMs, connectingMs, w };
}

const rows = [];
const kept = [];
for (const path of pages) {
  const results = [];
  for (let i = 0; i < runs; i++) results.push(await measure(path, i));
  for (const r of results)
    kept.push({
      page: path,
      fcp: r.fcp,
      window: r.screen.window,
      header: r.screen.header,
      settled: r.screen.settled,
      blank: r.blank,
      blankMs: r.blankMs,
      connectingMs: r.connectingMs,
      domHeader: r.dom.header,
      domData: r.dom.data,
    });
  const m = (f) => median(results.map(f));
  rows.push({
    page: path.length > 20 ? path.slice(0, 10) + '…' : path,
    fcp: m((r) => r.fcp),
    window: m((r) => r.screen.window),
    header: m((r) => r.screen.header),
    settled: m((r) => r.screen.settled),
    'blank frames': m((r) => r.blank),
    'blank ms': m((r) => r.blankMs),
    'dom header': m((r) => r.dom.header),
    'dom data': m((r) => r.dom.data),
    'connecting ms': m((r) => r.connectingMs),
  });
  if (waterfall) {
    const r = results[Math.floor(results.length / 2)];
    const span = (x) => (x ? `${x.start}–${x.end}` : '—');
    console.log(
      `${path}: ttfb ${r.ttfb} dcl ${r.dcl} fcp ${r.fcp} · /auth/me ${span(r.w.me)} · lists ${span(r.w.lists)} · ` +
        `first chunk after the entry ${r.w.chunk ? `${r.w.chunk.name.replace('/assets/', '')} ${span(r.w.chunk)}` : '—'} · ` +
        `socket ${r.ws.start ?? '—'} open ${r.ws.open ?? '—'} first ${r.ws.first ?? '—'} · ` +
        `dom ${JSON.stringify(r.dom)} · screen ${JSON.stringify(r.screen)} · long frames ${r.loaf.map((l) => `${l.start}+${l.dur}`).join(' ')}`,
    );
    if (args.includes('--all'))
      for (const x of r.res) console.log(`   ${String(x.start).padStart(5)}–${String(x.end).padEnd(5)} ${x.name}`);
  }
}
console.log(
  `\n${cold ? 'cold (first visit)' : 'warm (worker and cache)'} · ${runs} runs each · median ms from the navigation's start · ` +
    `${width}×${height} ${theme} ${lang}\n` +
    `window/header/settled: the first screencast frame showing the sidebar, the page's header, the page's header and body as they settle; ` +
    `blank: frames showing the window with an empty pane; dom: when the DOM first held the header and a row of data; connecting ms: how long the top bar said Connecting…`,
);
console.table(rows);
const jsonFile = opt('json', null);
if (jsonFile) {
  const { existsSync, readFileSync } = await import('node:fs');
  const was = existsSync(jsonFile) ? JSON.parse(readFileSync(jsonFile, 'utf8')) : [];
  writeFileSync(jsonFile, JSON.stringify([...was, ...kept], null, 1));
}
await browser.close();
