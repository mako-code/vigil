// perf: the web app's first load, cold cache, signed in, in Chromium and WebKit (e2e/README.md › Performance).
//
// Every request goes through a throttling proxy in this script (Fast 3G as the browsers' tools define it: 562.5 ms
// round trip added to each request, 1.6 Mbps × 0.9 down shared by every connection), so both engines see the same
// network; Chromium also runs its CPU 4× slower (CDP; WebKit has no CPU throttle: its numbers are at full speed).
// For each route it records first paint, first contentful paint, "ready" (the page's header and first section are
// drawn: its header, `[data-page-slot] [data-page-part="0"]`), and the JS/CSS/font/API bytes fetched before ready (on the wire and decoded); per route
// it also sums the gzip and brotli sizes of those JS and CSS files from packages/web/dist.
//   node e2e/perf-web.mjs <core> <out.json> [--runs 3] [--engines chromium,webkit] [--paths /,/apps] [--lang de] [--no-throttle]
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { join, relative, sep } from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { signInPage } from './sign-in-form.mjs';
import { vigil } from './api.mjs';

const [CORE, OUT] = process.argv.slice(2);
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const RUNS = Number(arg('--runs', 3));
const ENGINES = arg('--engines', 'chromium,webkit').split(',');
const THROTTLE = !process.argv.includes('--no-throttle');
const LANG = arg('--lang', 'en');
const DIST = process.env.PERF_DIST ?? fileURLToPath(new URL('../packages/web/dist', import.meta.url));
const RTT = THROTTLE ? 562.5 : 0;
const BPS = THROTTLE ? (1.6 * 1024 * 1024 * 0.9) / 8 : Infinity;

// ---------------------------------------------------------------- the throttling proxy (shared bandwidth)
const core = new URL(CORE);
let log = [];
let queueFree = 0; // when the shared link is free again (ms, performance.now())
const proxy = http.createServer((req, res) => {
  const t0 = performance.now();
  const up = http.request({ host: core.hostname, port: core.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
    const chunks = [];
    r.on('data', (c) => chunks.push(c));
    r.on('end', () => {
      const body = Buffer.concat(chunks);
      const now = performance.now();
      const start = Math.max(now, queueFree, t0 + RTT);
      const done = start + (body.length / BPS) * 1000;
      queueFree = done;
      setTimeout(() => {
        res.writeHead(r.statusCode, r.headers);
        res.end(body);
        log.push({
          url: req.url,
          type: String(r.headers['content-type'] ?? ''),
          enc: String(r.headers['content-encoding'] ?? ''),
          wire: body.length,
          at: performance.now(),
        });
      }, done - now);
    });
  });
  up.on('error', () => res.destroy());
  req.pipe(up);
});
proxy.on('upgrade', (req, sock) => {
  // the live socket, unthrottled: plain TCP to Core
  const net = process.getBuiltinModule('node:net');
  const c = net.connect(Number(core.port), core.hostname, () => {
    c.write(
      `${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\r\n')}\r\n\r\n`,
    );
    sock.pipe(c).pipe(sock);
  });
  c.on('error', () => sock.destroy());
  sock.on('error', () => c.destroy());
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${proxy.address().port}`;

// ---------------------------------------------------------------- what to load
const admin = await vigil(CORE, 'admin', 'vigil-admin-pw');
const app = (await admin.read('ListApps')).find((s) => s.name.startsWith('perf-app-0')) ?? (await admin.read('ListApps'))[0];
const server = (await admin.read('ListServers'))[0];
const PATHS = arg('--paths', '')
  ? arg('--paths').split(',')
  : ['/', '/apps', `/apps/${app.id}`, `/servers/${server.id}`, '/activity', '/settings'];
const label = (p) => p.replace(app.id, ':id').replace(server.id, ':id');

// Only read regular files found in the build. Request paths never become filesystem paths.
const assets = new Map();
for (const entry of readdirSync(DIST, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = join(entry.parentPath, entry.name);
  assets.set('/' + relative(DIST, file).split(sep).join('/'), file);
}
const sizes = new Map();
function compressed(url) {
  const path = assets.get(url.split('?')[0]);
  if (sizes.has(path)) return sizes.get(path);
  let s = null;
  if (path) {
    const b = readFileSync(path);
    s = {
      raw: b.length,
      gz: gzipSync(b, { level: 9 }).length,
      br: brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
    };
  }
  sizes.set(path, s);
  return s;
}

const INIT = () => {
  const w = (window.__perf = { ready: 0, lt: [] });
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.lt.push({ s: e.startTime, d: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  const check = () => {
    if (!w.ready && document.querySelector('[data-page-slot] [data-page-part="0"]')) w.ready = performance.now();
  };
  new MutationObserver(check).observe(document, { childList: true, subtree: true });
};

const result = { throttle: THROTTLE ? { network: 'Fast 3G (562.5 ms RTT, 1.44 Mbps)', cpu_chromium: 4 } : null, runs: RUNS, engines: {} };
const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.floor(s.length / 2)]) : null;
};
for (const name of ENGINES) {
  const engine = name === 'webkit' ? webkit : chromium;
  const browser = await engine.launch();
  // the session: signed in once, the cookie given to each cold context
  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await sp.goto(CORE);
  await signInPage(sp, 'admin', 'vigil-admin-pw', { timeout: 30000 });
  const cookies = (await sctx.cookies()).map((c) => ({ ...c, domain: '127.0.0.1' }));
  const storage = await sctx.storageState();
  await sctx.close();
  result.engines[name] = {};
  for (const path of PATHS) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        storageState: { cookies, origins: storage.origins.map((o) => ({ ...o, origin: BASE })) },
        serviceWorkers: 'block',
      });
      await ctx.addInitScript(INIT);
      if (LANG !== 'en')
        await ctx.addInitScript((l) => {
          try {
            localStorage.setItem('vigil:lang', l);
          } catch {}
        }, LANG);
      const page = await ctx.newPage();
      if (name === 'chromium' && THROTTLE) {
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      }
      log = [];
      queueFree = 0;
      const t0 = performance.now();
      await page.goto(BASE + path, { waitUntil: 'commit' });
      await page.waitForFunction(() => window.__perf?.ready > 0, null, { timeout: 120000, polling: 50 });
      // The header can mount before Chromium publishes the paint entry. Read paints and
      // long tasks together at the end of the quiet window. The ready timestamp is fixed.
      await page.waitForTimeout(3000);
      const m = await page.evaluate(() => {
        const paint = Object.fromEntries(performance.getEntriesByType('paint').map((e) => [e.name, e.startTime]));
        const nav = performance.getEntriesByType('navigation')[0];
        return {
          fp: paint['first-paint'],
          fcp: paint['first-contentful-paint'],
          ready: window.__perf.ready,
          dcl: nav?.domContentLoadedEventEnd,
          lt: window.__perf.lt,
        };
      });
      // the main thread quiet after ready (Chromium: the last long task before 3 s without one)
      const lt = m.lt;
      let tti = m.ready;
      for (const t of lt) if (t.s + t.d > tti && t.s < tti + 3000) tti = t.s + t.d;
      const readyAt = t0 + m.ready;
      const before = log.filter((x) => x.at <= readyAt + 5);
      const kind = (x) =>
        /javascript/.test(x.type)
          ? 'js'
          : /css/.test(x.type)
            ? 'css'
            : /font|woff/.test(x.type)
              ? 'font'
              : /json/.test(x.type)
                ? 'api'
                : 'other';
      const bytes = { js: 0, css: 0, font: 0, api: 0, other: 0 };
      const decoded = { js: { raw: 0, gz: 0, br: 0, files: 0 }, css: { raw: 0, gz: 0, br: 0, files: 0 } };
      for (const x of before) {
        bytes[kind(x)] += x.wire;
        const k = kind(x);
        if (k === 'js' || k === 'css') {
          const s = compressed(x.url);
          if (s) {
            decoded[k].raw += s.raw;
            decoded[k].gz += s.gz;
            decoded[k].br += s.br;
            decoded[k].files++;
          }
        }
      }
      const total = { requests: log.length, wire: log.reduce((a, x) => a + x.wire, 0) };
      runs.push({
        fp: m.fp,
        fcp: m.fcp,
        ready: m.ready,
        tti: name === 'chromium' ? tti : null,
        longtasks: lt.length,
        bytes,
        decoded,
        total,
        encs: [...new Set(before.filter((x) => /javascript|css/.test(x.type)).map((x) => x.enc || 'identity'))],
      });
      await ctx.close();
    }
    // Byte counts describe one real request trace. Timing columns summarize all runs.
    const r = {
      ...runs[0],
      fp: median(runs.map((x) => x.fp)),
      fcp: median(runs.map((x) => x.fcp)),
      ready: median(runs.map((x) => x.ready)),
      tti: median(runs.map((x) => x.tti)),
      longtasks: median(runs.map((x) => x.longtasks)),
      timings: runs.map(({ fp, fcp, ready, tti, longtasks }) => ({ fp, fcp, ready, tti, longtasks })),
    };
    delete r.total;
    r.after_idle = runs[0].total;
    result.engines[name][label(path)] = r;
    const kb = (b) => (b / 1024).toFixed(0).padStart(5);
    console.log(
      `${name.padEnd(8)} ${label(path).padEnd(16)} FP ${String(r.fp).padStart(5)}  FCP ${String(r.fcp).padStart(5)}  ready ${String(r.ready).padStart(5)}  TTI ${String(r.tti ?? '-').padStart(5)} ms | before ready: JS ${r.decoded.js.files} files raw ${kb(r.decoded.js.raw)} gz ${kb(r.decoded.js.gz)} br ${kb(r.decoded.js.br)} wire ${kb(r.bytes.js)} KB; CSS raw ${kb(r.decoded.css.raw)} gz ${kb(r.decoded.css.gz)} br ${kb(r.decoded.css.br)} wire ${kb(r.bytes.css)}; fonts ${kb(r.bytes.font)}; api ${kb(r.bytes.api)} [${r.encs.join(',')}]`,
    );
  }
  await browser.close();
}
writeFileSync(OUT, JSON.stringify(result, null, 2));
proxy.close();
process.exit(0);
