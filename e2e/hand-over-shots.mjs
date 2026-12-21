// node e2e/hand-over-shots.mjs <base> [<out dir>] [--widths 320,390] [--themes light,dark] [--langs en,de]
//
// The GitHub App hand-over (packages/web/src/own/github-app, served by Core at /auth/github-app/new): the page an
// admin passes through after "Create the GitHub App", which posts the app's manifest to GitHub. One PNG each, in
// English and German, light and dark, at 320, 390, 1440 and 2560, and one with JavaScript off, in <out dir>
// (default /tmp/vigil-shots/hand-over). Look at every frame.
//
// Needs a Core with no GitHub App yet and the fixture account (admin / vigil-admin-pw; e2e/README.md). GitHub is
// never reached: the form's request is read in the browser and stopped there, so the page stays for its frame. Checks that the
// page posts once, to the address Core named, with the manifest Core made; that the page's own policy stops nothing it
// does; and that nothing else leaves for another host. Fails on a console error or a page wider than its window.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const argv = process.argv.slice(2);
const flag = (name, all) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? all : argv[i + 1].split(',');
};
const positional = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] ?? '').match(/^--(widths|themes|langs)$/));
const base = (positional[0] ?? '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(base)) throw new Error('usage: node e2e/hand-over-shots.mjs <base> [<out dir>]');
const out = positional[1] ?? '/tmp/vigil-shots/hand-over';
mkdirSync(out, { recursive: true });
const widths = flag('widths', ['320', '390', '1440', '2560']).map(Number);
const themes = flag('themes', ['light', 'dark']);
const langs = flag('langs', ['en', 'de']);
// (Chromium: a form's post stopped in the browser leaves WebKit waiting on the navigation for good)
const engine = chromium;

const browser = await engine.launch();
const problems = [];
let frames = 0;
try {
  const shot = async ({ lang, theme, width, js = true }) => {
    const where = `${js ? 'hand-over' : 'noscript'}-${lang}-${theme}-${width}`;
    const context = await browser.newContext({
      viewport: { width, height: width < 600 ? 780 : 900 },
      locale: lang === 'de' ? 'de-DE' : 'en-US',
      colorScheme: theme,
      javaScriptEnabled: js,
    });
    const login = await context.request.post(`${base}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
    if (!login.ok()) throw new Error(`could not sign in as the fixture account (${login.status()})`);
    const started = await context.request.post(`${base}/api/v1/StartGithubAppManifest`, { data: { name: 'Vigil frames' } });
    if (!started.ok()) throw new Error(`StartGithubAppManifest answered ${started.status()}: ${await started.text()}`);
    const start = await started.json();
    context.setDefaultTimeout(20000);
    const page = await context.newPage();
    // the language the admin wears in the app, which the page follows (set as the app keeps it)
    await page.addInitScript((l) => localStorage.setItem('vigil:lang', l), lang);
    await page.addInitScript(() => {
      window.__violations = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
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
    // GitHub's side, stopped here: the request is read and never sent, and the page stays as it is while GitHub
    // would be answering
    const posts = [];
    const github = new URL(start.action).origin;
    await page.route(`${github}/**`, (route) => {
      posts.push({ method: route.request().method(), url: route.request().url(), body: route.request().postData() ?? '' });
      return route.abort('aborted');
    });
    page.on('request', (r) => {
      const origin = new URL(r.url()).origin;
      if (origin !== base && origin !== github) problems.push(`${where}: a request to ${r.url()}`);
    });
    const answered = await page.goto(base + start.url, { waitUntil: 'commit' });
    const policy = answered.headers()['content-security-policy'] ?? '';
    if (!policy.includes(`form-action ${github} 'self'`) || /unsafe|nonce/.test(policy)) problems.push(`${where}: the policy is ${policy}`);
    if (js) {
      await page.locator('[data-own-page="github-app"]').waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(450);
      if (posts.length !== 1) problems.push(`${where}: the page posted ${posts.length} times`);
      const post = posts[0];
      if (post && (post.method !== 'POST' || post.url !== start.action)) problems.push(`${where}: it posted ${post.method} ${post.url}`);
      const sent = post ? new URLSearchParams(post.body).get('manifest') : null;
      if (sent !== JSON.stringify(start.manifest)) problems.push(`${where}: the manifest sent is not the one Core made`);
      if ((await page.evaluate(() => document.documentElement.lang)) !== lang) problems.push(`${where}: the page is not in ${lang}`);
      for (const v of await page.evaluate(() => window.__violations)) problems.push(`${where}: the policy stopped ${v}`);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 0) problems.push(`${where}: the page is ${wide}px wider than its window`);
    } else {
      // with JavaScript off the document carries the same form: its button posts it
      const form = page.locator('noscript form');
      await form.waitFor({ state: 'attached' });
      if ((await form.getAttribute('action')) !== start.action)
        problems.push(`${where}: the form without scripts goes to ${await form.getAttribute('action')}`);
      if (posts.length) problems.push(`${where}: the page posted without being asked`);
    }
    taking = true;
    await page.screenshot({ path: join(out, `${where}.png`) });
    frames++;
    await context.close();
  };
  for (const lang of langs) for (const theme of themes) for (const width of widths) await shot({ lang, theme, width });
  await shot({ lang: 'en', theme: 'light', width: 390, js: false });
} finally {
  await browser.close();
}
for (const p of problems) console.error(`✖ ${p}`);
console.log(`${frames} frames in ${out} (${engine.name()}), ${problems.length} problems`);
if (problems.length) process.exitCode = 1;
