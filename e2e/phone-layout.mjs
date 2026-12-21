// A fresh Core with no apps or builds, signed in as the initial admin. No resources created.
// node e2e/phone-layout.mjs <core> [out dir] [chromium|webkit]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright-core';

const [core = 'http://localhost:8460', out = 'e2e/.artifacts/phone-layout', engine = 'chromium'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit : chromium).launch();
const failures = [];
const check = (ok, line) => {
  console.log(ok ? 'ok' : 'FAIL', line);
  if (!ok) failures.push(line);
};
try {
  for (const lang of ['en', 'de']) {
    const ctx = await browser.newContext({
      viewport: { width: 320, height: 720 },
      locale: lang,
      colorScheme: lang === 'de' ? 'dark' : 'light',
      serviceWorkers: 'block',
    });
    await ctx.addInitScript((value) => {
      if (location.protocol.startsWith('http')) localStorage.setItem('vigil:lang', value);
    }, lang);
    const auth = await ctx.request.post(core + '/auth/login', { data: { username: 'admin', password: 'vigil-admin-pw' } });
    if (!auth.ok()) throw new Error('Use a fresh Core with the test admin');
    const setLanguage = (language) => ctx.request.post(core + '/api/v1/SetUserLanguage', { data: { language } });
    if (!(await setLanguage(lang)).ok()) throw new Error('Could not set test language');
    const page = await ctx.newPage();
    page.on('pageerror', (e) => failures.push(page.url() + ' ' + e.message));
    await page.addInitScript(() => {
      const firstFrame = () => {
        const pane = document.querySelector('[data-slot=page-shell-main]');
        if (!pane) return requestAnimationFrame(firstFrame);
        window.firstOffset = pane.getBoundingClientRect().left;
      };
      requestAnimationFrame(firstFrame);
    });
    const visit = async (path, selector) => {
      await page.goto(core + path);
      await page.locator(selector).first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      // Let the shell finish its first requests before the next navigation tears down the document.
      await page.waitForLoadState('networkidle');
    };
    const shot = (name) => page.screenshot({ path: join(out, lang + '-' + name + '.png') });
    for (const width of [1440, 375, 320]) {
      await page.goto('about:blank');
      await page.setViewportSize({ width, height: 720 });
      await visit('/', '[data-dash=setup] li button');
      if (width < 640) {
        await page.waitForFunction(() => window.firstOffset !== undefined);
        check(
          (await page.evaluate(() => Math.abs(window.firstOffset))) < 1,
          lang + ' ' + width + ' no sidebar offset in the first phone frame',
        );
      }
      const visible = await page.locator('[data-dash=setup]').evaluate((section) => {
        const card = section.getBoundingClientRect();
        return (
          card.right <= innerWidth &&
          [...section.querySelectorAll('li button')].every((button) => {
            const box = button.getBoundingClientRect();
            return box.left >= card.left && box.right <= card.right;
          })
        );
      });
      check(visible, lang + ' ' + width + ' all setup actions inside the card');
      await shot('dashboard-' + width);
      if (width === 1440) {
        await page.setViewportSize({ width: 320, height: 720 });
        const main = page.locator('[data-slot=page-shell][data-mode=phone] [data-slot=page-shell-main]');
        await main.waitFor();
        check(await main.evaluate((el) => el.clientWidth === innerWidth), lang + ' full width after switching to phone layout');
      }
    }
    for (const path of ['/apps', '/builds', '/swarms', '/blueprints']) {
      await visit(path, '[data-list-start] h2');
      const fit = await page.locator('[data-list-start]').evaluate((section) => {
        const card = section.querySelector('[data-slot=card]');
        const words = card.querySelector('h2').parentElement;
        return card.scrollWidth <= card.clientWidth + 1 && words.scrollWidth <= words.clientWidth + 1;
      });
      check(fit, lang + ' ' + path + ' empty state text fits');
      await shot(path.slice(1));
    }
    await visit('/servers', '[data-view] [data-cards]');
    if (lang === 'de')
      check((await page.locator('[data-cards]').innerText()).includes('lokalen Agenten'), 'local server description in German');
    const workflows = await (await ctx.request.post(core + '/api/v1/ListWorkflows', { data: {} })).json();
    const workflow = workflows.find((w) => w.name === 'Global auto update');
    const activeTab = '[data-slot=page-header-bar] [role=tab][aria-selected=true]';
    await page.setViewportSize({ width: 580, height: 720 });
    await visit('/workflows/' + workflow.id + '?tab=settings', activeTab);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const heading = page.locator('[data-slot=page-header-title]');
    check(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), lang + ' resource title fits beside the illustration');
    check(
      await page.locator(activeTab).evaluate((tab) => {
        const active = tab.getBoundingClientRect(),
          list = tab.closest('[role=tablist]').getBoundingClientRect();
        return active.left >= list.left && active.right <= list.right;
      }),
      lang + ' active tab stays visible when width shrinks',
    );
    for (const path of ['/apps/new', '/builds/new', '/sandboxes/new', '/workflows/new']) {
      await visit(path, '[data-slot=step-form-continue]');
      const labels = await page.locator('[data-slot=step-form-head] .sr-only').allTextContents();
      check(
        labels.length > 0 &&
          labels.every(
            (label, i) =>
              label.trim() === (lang === 'de' ? `Schritt ${i + 1} von ${labels.length}.` : `Step ${i + 1} of ${labels.length}.`),
          ),
        lang + ' ' + path + ' localized step positions',
      );
    }
    const step = page.locator('[aria-current=step]');
    const next = step.locator('[data-slot=step-form-continue]');
    for (let i = 0; i < 2; i++) {
      const current = await step.locator('[role=group]').first().getAttribute('aria-label');
      await next.press('Enter');
      await page.waitForFunction(
        (previous) => document.querySelector('[aria-current=step] [role=group]')?.getAttribute('aria-label') !== previous,
        current,
      );
      await page.waitForFunction(() => document.querySelector('[aria-current=step] [role=group]'));
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      check(await step.evaluate((el) => el.contains(document.activeElement)), lang + ' focus follows Continue to step ' + (i + 2));
    }
    const field = step.getByRole('textbox');
    await field.fill('Global auto update');
    await step.locator('[aria-invalid=true]').first().waitFor();
    await next.click();
    await step.getByRole('button', { name: lang === 'de' ? 'Erneut versuchen' : 'Try again' }).waitFor();
    await page.waitForTimeout(650);
    check(
      await next.evaluate((button) => {
        const face = button.querySelector('[data-slot=roll] [data-leaving]') ? null : button.querySelector('[data-slot=roll]');
        if (!face) return false;
        const label = face.getBoundingClientRect(),
          box = button.getBoundingClientRect();
        return (
          label.width > 0 &&
          label.top >= box.top &&
          label.bottom <= box.bottom &&
          label.left >= box.left &&
          label.right <= box.right &&
          box.right <= innerWidth
        );
      }),
      lang + ' retry label inside the button',
    );
    await shot('retry');
    if (lang === 'de') await setLanguage('en');
    await ctx.close();
  }
} finally {
  await browser.close();
}
if (failures.length) throw new Error(failures.join('\n'));
