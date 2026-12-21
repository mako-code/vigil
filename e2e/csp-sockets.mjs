#!/usr/bin/env node
// The Content-Security-Policy's `connect-src 'self'` in real browsers: under it the app still
// opens its live socket and a terminal on a server, in Chromium and in WebKit, over plain http and behind TLS.
//
//   node e2e/csp-sockets.mjs <core> [--no-tls]
//
// <core> is a running Core signed in as admin / vigil-admin-pw, with a connected server (its own agent will do). For the
// TLS half the script puts a small TLS reverse proxy of its own in front of that Core (a self-signed certificate made
// with openssl, in a temporary folder; the browsers are told to accept it): the page is then https and its socket wss,
// to the page's own origin, which is the case `'self'` has to cover. Core must take the proxy's origin for its own:
// start it with VIGIL_ALLOWED_ORIGINS holding https://127.0.0.1:<port> (the script says which port it wants,
// CSP_TLS_PORT, 18443 unless set) or the TLS half fails at sign-in. `--no-tls` leaves that half out.
//
// For each browser and scheme it checks: the page's policy is the tight one (no ws:, wss: or bare https: anywhere), a
// WebSocket to the page's own origin opens and carries frames both ways, the window says it is connected, a terminal
// on the server prints what was typed into it, and the console holds no error (a blocked socket or image is one).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createTls } from 'node:https';
import { request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright-core';

const core = (process.argv[2] ?? 'http://127.0.0.1:8462').replace(/\/+$/, '');
const withTls = !process.argv.includes('--no-tls');
const tlsPort = Number(process.env.CSP_TLS_PORT ?? 18443);
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};

// ---------------------------------------------------------------- a TLS front for the Core under test
let tls;
let certDir;
if (withTls) {
  certDir = mkdtempSync(join(tmpdir(), 'vigil-csp-tls-'));
  const key = join(certDir, 'key.pem');
  const cert = join(certDir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  const to = new URL(core);
  tls = createTls({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const up = httpRequest(
      { host: to.hostname, port: to.port, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https' } },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  // a WebSocket upgrade is passed through as bytes: the request line and headers again, then both ways
  tls.on('upgrade', (req, socket, head) => {
    const up = netConnect(Number(to.port), to.hostname, () => {
      up.write(
        `${req.method} ${req.url} HTTP/1.1\r\n` +
          Object.entries(req.headers)
            .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}\r\n`)
            .join('') +
          '\r\n',
      );
      if (head.length) up.write(head);
      socket.pipe(up);
      up.pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  await new Promise((r) => tls.listen(tlsPort, '127.0.0.1', r));
}

// ---------------------------------------------------------------- one browser, one scheme
async function run(engine, name, base) {
  const scheme = new URL(base).protocol.replace(':', '');
  const tag = `${name}, ${scheme}`;
  const browser = await engine.launch();
  // no service worker here: its script is fetched outside the page, where a self-signed certificate is not accepted
  // (and it is not what this checks)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('vigil:lang', 'en');
    } catch {}
  });
  const page = await ctx.newPage();
  const errors = [];
  const sockets = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('websocket', (ws) => {
    const s = { url: ws.url(), sent: 0, received: 0, closed: false };
    sockets.push(s);
    ws.on('framesent', () => s.sent++);
    ws.on('framereceived', () => s.received++);
    ws.on('close', () => (s.closed = true));
  });
  try {
    const signIn = await ctx.request.post(`${base}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
    check(signIn.ok(), `${tag}: signed in`);
    if (!signIn.ok()) return;
    const res = await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    const policy = res?.headers()['content-security-policy'] ?? '';
    const d = Object.fromEntries(policy.split('; ').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]));
    check((d['connect-src'] ?? []).join(' ') === "'self'", `${tag}: connect-src is 'self' alone (${(d['connect-src'] ?? []).join(' ')})`);
    check(!/(^|[\s;])(wss?:|https:)(\s|;|$)/.test(policy), `${tag}: no directive allows a whole scheme`);

    // the live socket: to the page's own origin, open, and told things by Core (the page itself says nothing on it
    // until it has something to ask: a terminal, below)
    const want = `${base.replace(/^http/, 'ws')}/ws`;
    const mine = () => sockets.filter((s) => s.url === want);
    await page.waitForFunction(() => document.querySelector('[data-slot=page-shell]'), null, { timeout: 20_000 });
    const t0 = Date.now();
    while (Date.now() - t0 < 15_000 && !mine().some((s) => s.received > 0 && !s.closed)) await page.waitForTimeout(100);
    check(mine().length > 0, `${tag}: the page opened its live socket to ${want}`);
    check(
      mine().some((s) => s.received > 0 && !s.closed),
      `${tag}: the live socket is open and Core speaks on it`,
    );
    check(
      sockets.every((s) => s.url === want),
      `${tag}: the page opened no socket to anywhere else`,
    );

    // a terminal on the first connected server: what is typed comes back printed
    const servers = await (await ctx.request.post(`${base}/api/v1/ListServers`, { data: {} })).json();
    const server = servers.find((s) => s.state === 'Ok') ?? servers[0];
    check(!!server, `${tag}: a server is connected`);
    if (server) {
      const session = `csp-${name}-${scheme}`;
      await page.goto(`${base}/terminals/server?server=${server.id}&terminal=${session}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-page-slot] .xterm', { timeout: 20_000 });
      const rows = page.locator('[data-page-slot] .xterm-rows').first();
      await page.locator('[data-page-slot] .xterm').first().click();
      const word = `csp-ok-${Math.random().toString(36).slice(2, 8)}`;
      // typed in two halves, so the printed word is the shell's output and not the echo of the keys
      await page.keyboard.type(`A=${word.slice(0, 7)}; B=${word.slice(7)}; echo "$A$B"`);
      await page.keyboard.press('Enter');
      let seen = false;
      const t1 = Date.now();
      while (Date.now() - t1 < 15_000 && !seen) {
        seen = (await rows.innerText().catch(() => '')).split('\n').some((l) => l.trim() === word);
        if (!seen) await page.waitForTimeout(150);
      }
      check(seen, `${tag}: a terminal on ${server.name} printed what was typed into it`);
      check(
        mine().some((s) => s.sent > 0 && s.received > 0),
        `${tag}: the socket carried frames both ways (the terminal's keys and its output)`,
      );
      // its session is closed again (the script leaves nothing behind)
      await ctx.request.post(`${base}/api/v1/DeleteTerminal`, { data: { server: server.id, terminal: session } }).catch(() => {});
    }
    const blocked = errors.filter((e) => /content security policy|refused to (connect|load)|violates/i.test(e));
    check(blocked.length === 0, `${tag}: nothing was blocked by the policy${blocked.length ? `: ${blocked[0]}` : ''}`);
    check(errors.length === 0, `${tag}: no console error${errors.length ? `: ${errors[0]}` : ''}`);
  } finally {
    await browser.close();
  }
}

try {
  for (const [engine, name] of [
    [chromium, 'chromium'],
    [webkit, 'webkit'],
  ]) {
    await run(engine, name, core);
    if (withTls) await run(engine, name, `https://127.0.0.1:${tlsPort}`);
  }
} finally {
  await new Promise((r) => (tls ? tls.close(r) : r()));
  tls?.closeAllConnections?.();
  if (certDir) rmSync(certDir, { recursive: true, force: true });
}
console.log(
  failures.length ? `\ncsp-sockets: ${failures.length} FAILED` : `\ncsp-sockets: all checks passed${withTls ? '' : ' (http only)'}`,
);
process.exit(failures.length ? 1 : 0);
