// node e2e/share-shots.mjs <base> [<out dir>] [--states a,b] [--widths 320,390] [--themes light,dark] [--langs en,de] [--webkit]
//
// The share link's page (packages/web/src/own/share, served by Core at /share/<id>) in every state it has, in English and
// German, light and dark, at 320, 390, 1440 and 2560: one PNG each in <out dir> (default /tmp/vigil-shots/share),
// named <state>-<lang>-<theme>-<width>.png. Look at every frame.
//
// The page is Core's real one (build the web app first). What Core would answer to "Show the secret" is stubbed in the
// browser, so no link is made or spent and Core's request limit is never met: the value is encrypted here with a key
// this script makes, as a sender's browser does. Fails on a console error, a request to another host, a
// Content-Security-Policy violation, or a page wider than its window.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { encryptShare } from '../packages/shared/src/share-link.ts';

const argv = process.argv.slice(2);
const flag = (name, all) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? all : argv[i + 1].split(',');
};
const positional = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] ?? '').match(/^--(states|widths|themes|langs)$/));
const base = (positional[0] ?? '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(base)) throw new Error('usage: node e2e/share-shots.mjs <base> [<out dir>]');
const out = positional[1] ?? '/tmp/vigil-shots/share';
mkdirSync(out, { recursive: true });

const ONE_LINE = 'pg-7Qm2-vX9k-Lr4t-Zw8n';
const MANY_LINES = [
  '# shop, staging: an example, not a real credential',
  'DATABASE_URL=postgres://shop:pg-7Qm2-vX9k-Lr4t-Zw8n@db.internal.example:5432/shop?sslmode=require',
  'REDIS_URL=redis://cache.internal.example:6379/0',
  'SESSION_SECRET=example-0f3c9a7e51b24d68a1c7e0d94b6f2a35',
  'SMTP_HOST=mail.internal.example',
  'SMTP_USER=shop-staging',
  '',
  'Use it on the staging server only. It is rotated on Friday.',
].join('\n');

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
/**
 * Each state: how the page is opened (`hash: false` leaves the key out, `init` runs before the page's scripts) and
 * what Core answers to the one view (`answer`; `hold` leaves the request open while the frame is taken).
 */
const STATES = {
  ready: {},
  opening: { answer: () => new Promise(() => {}), hold: true },
  shown: { value: ONE_LINE },
  'shown-lines': { value: MANY_LINES },
  'shown-copied': { value: ONE_LINE, after: async (page) => page.locator('[data-copy]').click() },
  'cleared-used': { value: ONE_LINE, after: async (page) => page.locator('[data-clear]').click(), end: 'used' },
  used: { answer: () => json(404, { error: 'This link is used up or has expired' }), end: 'used' },
  'taken-back': { answer: () => json(410, { error: 'This link was taken back', ended: 'taken_back' }), end: 'back' },
  undecryptable: { answer: () => json(200, { ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }), end: 'bad' },
  'sign-in-first': { answer: () => json(401, { error: 'Sign in first' }), note: 'signin' },
  'rate-limited': { answer: () => json(429, { error: 'Too many requests' }), note: 'slow' },
  'no-answer': { answer: () => 'abort', note: 'failed' },
  'key-missing': { hash: false, end: 'nokey' },
  'key-wrong': { hash: '#not-a-key', end: 'nokey' },
  'cannot-decrypt-here': { init: () => Object.defineProperty(crypto, 'subtle', { value: undefined }), end: 'unavailable' },
  noscript: { js: false },
};

const states = flag('states', Object.keys(STATES));
const widths = flag('widths', ['320', '390', '1440', '2560']).map(Number);
const themes = flag('themes', ['light', 'dark']);
const langs = flag('langs', ['en', 'de']);
const engine = argv.includes('--webkit') ? webkit : chromium;

const browser = await engine.launch();
const problems = [];
let frames = 0;
try {
  for (const name of states) {
    const state = STATES[name];
    if (!state) throw new Error(`no state "${name}": ${Object.keys(STATES).join(', ')}`);
    for (const lang of langs)
      for (const theme of themes)
        for (const width of widths) {
          const where = `${name}-${lang}-${theme}-${width}`;
          const context = await browser.newContext({
            viewport: { width, height: width < 600 ? 780 : 900 },
            locale: lang === 'de' ? 'de-DE' : 'en-US',
            colorScheme: theme,
            javaScriptEnabled: state.js !== false,
            permissions: engine === chromium ? ['clipboard-read', 'clipboard-write'] : [],
          });
          const page = await context.newPage();
          // (the browser's own line for an answer that is no 200 is the state being drawn, not a fault)
          // (taking the frame, WebKit's screenshot puts a stylesheet of its own into the page, which the page's policy
          // refuses with a line on the console: that is the tool, after every check here is done)
          let taking = false;
          page.on(
            'console',
            (m) =>
              !taking &&
              m.type() === 'error' &&
              !m.text().startsWith('Failed to load resource') &&
              problems.push(`${where}: console: ${m.text()}`),
          );
          page.on('pageerror', (e) => problems.push(`${where}: ${e.message}`));
          page.on('request', (r) => new URL(r.url()).origin !== base && problems.push(`${where}: a request to ${r.url()}`));
          await page.addInitScript(() => {
            window.__violations = [];
            document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
          });
          if (state.init) await page.addInitScript(state.init);
          const secret = await encryptShare(state.value ?? ONE_LINE);
          const path = '/share/AAAAAAAAAAAAAAAAAAAAAA';
          // the one view, stubbed: only the request that asks for JSON (the document itself is Core's)
          await page.route(base + path, async (route) => {
            if (!(route.request().headers().accept ?? '').startsWith('application/json')) return route.continue();
            const answer = state.answer ? await state.answer() : json(200, { ciphertext: secret.ciphertext });
            return answer === 'abort' ? route.abort('connectionfailed') : route.fulfill(answer);
          });
          await page.goto(base + path + (state.hash === false ? '' : (state.hash ?? '#' + secret.fragment)));
          if (state.js === false) await page.locator('noscript').waitFor({ state: 'attached' });
          else {
            await page.locator('[data-share-page]').waitFor();
            await page.evaluate(() => document.fonts.ready);
            const open = page.locator('[data-open]');
            if (await open.count()) {
              if (state.answer || state.value) await open.click();
              if (state.hold) await page.locator('[data-open][data-loading]').waitFor();
              else if (state.note) await page.locator(`[data-note="${state.note}"]`).waitFor();
              else if (state.value) await page.locator('[data-share-page="shown"]').waitFor();
            }
            if (state.after) await state.after(page);
            if (state.end) await page.locator(`[data-share-page="${state.end}"]`).waitFor();
            // a press's motion has settled
            await page.waitForTimeout(450);
            const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
            if (wide > 0) problems.push(`${where}: the page is ${wide}px wider than its window`);
            const violations = await page.evaluate(() => window.__violations);
            for (const v of violations) problems.push(`${where}: the policy stopped ${v}`);
          }
          taking = true;
          await page.screenshot({ path: join(out, `${where}.png`) });
          frames++;
          await context.close();
        }
  }
} finally {
  await browser.close();
}
for (const p of problems) console.error(`✖ ${p}`);
console.log(`${frames} frames in ${out} (${engine.name()}), ${problems.length} problems`);
if (problems.length) process.exitCode = 1;
