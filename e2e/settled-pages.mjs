// What a page shows belongs to what is chosen on it and to what is so now: a slow answer to an earlier choice is never
// shown, downloaded or written under another (Export, Import, a revealed value, the security policy's review); a member
// is not told there are no notification channels; an accepted invitation leaves the list; Back leaves a secrets folder
// for the one before; and long names, a failing audit sink and the columns of Activity and the latest sends fit.
//   node e2e/settled-pages.mjs [--webkit|--both]    after the web build (or VIGIL_WEB_DIR=<a build>); SHOTS=<folder> for frames
// A fresh Core per browser, no agent and no Docker. What needs time to happen (sends, a sink's failure) is answered in
// the browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';
import { signInPage } from './sign-in-form.mjs';

const PW = 'lantern-harbor-7731';
const LONG = 'Integration and acceptance for customers';
const failures = [];

await checkInBrowsers(
  { env: { VIGIL_LOCAL_AGENT: 'false' }, admin: ['admin', PW], approveSignUps: true },
  async ({ browser, core, shots }) => {
    const open = async (user = 'admin', { lang = 'en', theme = 'light', width = 1440 } = {}) => {
      const ctx = await browser.newContext({
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
        acceptDownloads: true,
        colorScheme: theme,
        locale: lang === 'de' ? 'de-DE' : 'en-GB',
        viewport: { width, height: 900 },
      });
      await ctx.addInitScript(
        ([l, th]) => {
          localStorage.setItem('vigil:lang', l);
          localStorage.setItem('vigil:theme', th);
        },
        [lang, theme],
      );
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(core.url);
      await signInPage(page, user, PW);
      return page;
    };
    const visit = async (page, path) => {
      await page.goto(core.url + path);
      await page.locator('h1').first().waitFor();
    };
    const shot = (page, name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : undefined);
    const check = async (name, run) => {
      try {
        await run();
        console.log('ok', name);
      } catch (e) {
        failures.push(name);
        console.log(
          'FAILED',
          name,
          '\n  ',
          String(e?.message ?? e)
            .split('\n')
            .slice(0, 6)
            .join('\n   '),
        );
      }
    };
    /** the named call answers only once `let go` is called */
    const hold = async (page, call) => {
      let release;
      const gate = new Promise((r) => (release = r));
      await page.route(`**/api/v1/${call}`, async (r) => {
        await gate;
        await r.continue().catch(() => {});
      });
      return async () => {
        release();
        await page.waitForTimeout(700);
        await page.unroute(`**/api/v1/${call}`);
      };
    };
    const stub = (page, call, change) =>
      page.route(`**/api/v1/${call}`, async (r) => {
        const a = await r.fetch().catch(() => null);
        if (a) await r.fulfill({ response: a, json: change(await a.json()) });
      });
    const page = await open();

    // ---------------------------------------------------------------- a slow answer to an earlier choice
    await core.write('CreateSecretEnvironment', { name: 'Staging' });
    await core.write('SetSecrets', {
      env: 'base',
      changes: [
        { path: '/', name: 'DB_PASSWORD', value: 'base-value-1' },
        { path: '/ops', name: 'LOG_LEVEL', value: 'info' },
      ],
    });
    await core.write('SetSecrets', { env: 'staging', changes: [{ path: '/', name: 'DB_PASSWORD', value: 'staging-value-2' }] });
    await check('an export read for one environment is not shown or named as another', async () => {
      await visit(page, '/secrets');
      await page.locator('tr[data-row]', { hasText: 'DB_PASSWORD' }).getByRole('checkbox').click();
      // the bar may keep Export under its More
      const act = page.getByRole('button', { name: /^Export/ }).first();
      if (
        !(await act.waitFor({ timeout: 1500 }).then(
          () => true,
          () => false,
        ))
      )
        await page.locator('[data-slot=bulk-bar]').getByRole('button', { name: /^More/ }).click();
      await act
        .or(page.getByRole('menuitem', { name: /^Export/ }))
        .first()
        .click();
      const d = page.locator('[data-export-dialog]');
      const letGo = await hold(page, 'RevealSecret');
      await d.locator('[data-export-make]').click();
      await d.getByRole('combobox').click();
      await page.getByRole('option', { name: 'Staging' }).click();
      await letGo();
      assert.equal(await d.locator('[data-exported]').count(), 0);
      await d.locator('[data-export-make]').click();
      const [file] = await Promise.all([page.waitForEvent('download'), d.locator('[data-export-download]').click()]);
      assert.equal(file.suggestedFilename(), 'staging.env');
      assert.equal(readFileSync(await file.path(), 'utf8'), 'DB_PASSWORD=staging-value-2\n');
      // the format too
      const again = await hold(page, 'RevealSecret');
      await d.getByText('JSON', { exact: true }).click();
      await d.locator('[data-export-make]').click();
      await d.getByText('YAML', { exact: true }).click();
      await again();
      assert.equal(await d.locator('[data-exported]').count(), 0);
    });
    await check('an import writes what its preview showed', async () => {
      await visit(page, '/secrets?path=%2Fops');
      await page.locator('[data-import]').click();
      const d = page.locator('[data-import-dialog]');
      const text = d.locator('textarea').first();
      await text.fill('NEW_A=1\nNEW_B=2');
      const letGo = await hold(page, 'ImportSecrets');
      await d.locator('[data-import-preview]').click();
      await text.fill('NEW_A=1\nNEW_B=2\nLOG_LEVEL=oops');
      await letGo();
      assert.equal(await d.locator('[data-import-apply]').count(), 0);
      await d.locator('[data-import-preview]').click();
      await d.locator('[data-preview] li').nth(2).waitFor();
      // and nothing changes while it is written
      const written = await hold(page, 'ImportSecrets');
      await d.locator('[data-import-apply]').click();
      assert.ok(await text.isDisabled());
      await written();
      await d.waitFor({ state: 'detached' });
    });
    await check('a value on its way when the session ends is not shown', async () => {
      const u = await core.write('CreateLocalUser', { username: 'settled-root', password: PW });
      await core.write('UpdateUserAdmin', { user: u.id, admin: true });
      const mine = await open('settled-root');
      const { id } = await core.read('GetSecret', { name: 'DB_PASSWORD' });
      await visit(mine, `/secrets/s/${id}`);
      let answer;
      const asked = new Promise((r) => (answer = r));
      let go;
      const gate = new Promise((r) => (go = r));
      await mine.route('**/api/v1/RevealSecret', async (r) => {
        const a = await r.fetch();
        answer();
        await gate;
        await r.fulfill({ response: a });
      });
      await mine.locator('[data-reveal]').first().click();
      await asked;
      await core.write('RevokeUserSessions', { user: u.id });
      await mine.locator('[data-sign-in-over]').waitFor();
      go();
      await mine.waitForTimeout(600);
      assert.ok(!(await mine.content()).includes('base-value-1'));
      await mine.context().close();
    });
    await check('the security policy saves what its review showed', async () => {
      await visit(page, '/settings/security');
      const field = page.locator('main input[inputmode=numeric], main input[type=number]').first();
      await field.waitFor();
      const was = Number(await field.inputValue());
      await field.fill(String(was + 1));
      await field.blur();
      const letGo = await hold(page, 'PreviewSecurityPolicy');
      await page.locator('[data-slot=save-bar]').getByRole('button', { name: /^Save/ }).click();
      await field.fill(String(was + 2));
      await field.blur();
      await letGo();
      const sent = page.waitForRequest('**/api/v1/UpdateSecurityPolicy');
      await page.locator('[data-dialog=policy-review]').getByRole('button', { name: 'Save the policy' }).click();
      assert.equal((await sent).postDataJSON().policy.password.min_length, was + 1);
    });

    // ---------------------------------------------------------------- where Back goes
    await check('Back from a secrets folder is the folder before', async () => {
      await visit(page, '/');
      await page
        .getByRole('link', { name: /^Secrets/ })
        .first()
        .click();
      await page.getByRole('button', { name: 'Open ops' }).or(page.locator('tr[data-folder="/ops"] button')).first().click();
      await page.waitForURL('**/secrets?path=%2Fops');
      await page.goBack();
      await page.waitForURL(`${core.url}/secrets`);
      await page.locator('tr[data-folder="/ops"]').waitFor();
    });

    // ---------------------------------------------------------------- who may see what
    await core.write('CreateNotificationChannel', { name: 'settled-oncall', config: {} });
    const member = await core.as('settled-ada', PW);
    for (const [lang, theme, width] of [
      ['en', 'light', 1440],
      ['de', 'dark', 390],
    ])
      await check(`a member who may see no channel is not told there is none (${lang}, ${width})`, async () => {
        await member.write('SetUserLanguage', { language: lang });
        const ada = await open('settled-ada', { lang, theme, width });
        await visit(ada, '/alerts');
        const none = lang === 'de' ? 'Kein Kanal, den du sehen darfst' : 'No channel you may see';
        await ada.getByText(none).first().waitFor();
        assert.equal(await ada.locator('a[href="/alerts/channels/new"]').count(), 0);
        assert.equal(await ada.getByRole('button', { name: lang === 'de' ? 'Alert senden' : 'Send an alert' }).count(), 0);
        await ada.getByText(none).first().scrollIntoViewIfNeeded();
        await shot(ada, `alerts-member-${lang}`);
        await visit(ada, '/alerts?tab=channels');
        await ada.getByText(none).first().waitFor();
        await shot(ada, `channels-member-${lang}`);
        await ada.context().close();
      });
    await check('an accepted invitation leaves the list by itself', async () => {
      const inv = await core.write('CreateInvitation', { username: 'settled-guest' });
      await visit(page, '/settings/users');
      await page.locator('tr[data-invitation]', { hasText: 'settled-guest' }).waitFor();
      const token = JSON.stringify(inv).match(/\/invite\/([\w-]+)/)?.[1] ?? inv.token;
      const r = await fetch(`${core.url}/auth/invite/${token}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: PW }),
      });
      assert.equal(r.status, 200, await r.text());
      await page.locator('tr[data-row-id]', { hasText: 'settled-guest' }).waitFor({ timeout: 15_000 });
      assert.equal(await page.locator('tr[data-invitation]').count(), 0);
    });

    // ---------------------------------------------------------------- what fits
    await core.write('CreateSecretEnvironment', { name: LONG, slug: 'long' });
    const { id: secret } = await core.read('GetSecret', { name: 'DB_PASSWORD' });
    await core.write('CreateTag', { name: 'settled' });
    // (someone who is not an admin is told of no hosts, and Core asks none for them)
    const plain = await member.read('GetDiagnostics', {});
    assert.equal(plain.reachability, undefined);
    const reachability = [
      { kind: 'git', domain: 'github.com', url: 'https://github.com', reachable: true, status: 200, ms: 80, accounts: [] },
      {
        kind: 'registry',
        domain: 'docker.io',
        url: 'https://registry-1.docker.io/v2/',
        reachable: true,
        status: 401,
        ms: 90,
        accounts: [],
      },
    ];
    for (const [lang, theme, width] of [
      ['en', 'light', 1440],
      ['de', 'dark', 1440],
      ['en', 'dark', 390],
      ['de', 'light', 390],
    ]) {
      await core.write('SetUserLanguage', { language: lang });
      const p = await open('admin', { lang, theme, width });
      const at = `${lang}, ${width}`;
      await check(`a long environment name stays in its column (${at})`, async () => {
        await visit(p, `/secrets/s/${secret}`);
        const row = p.locator('[data-values] li[data-key=long]');
        await row.waitFor();
        const [name, value] = await row.evaluate((li) => [
          li.querySelector('.truncate').getBoundingClientRect().right,
          li.children[1].getBoundingClientRect().left,
        ]);
        assert.ok(name <= value, `${name} over ${value}`);
        await shot(p, `long-name-${lang}-${width}`);
        await visit(p, '/secrets');
        const cell = p.locator('tr[data-morph-key] td[data-env=long]').first();
        await cell.waitFor();
        await cell.scrollIntoViewIfNeeded();
        if (width === 390) {
          const over = await cell.evaluate((td) => {
            const label = td.querySelector('.truncate').getBoundingClientRect();
            return [...td.children].slice(1).some((el) => {
              const b = el.getBoundingClientRect();
              return b.left < label.right && b.right > label.left && b.top < label.bottom && b.bottom > label.top;
            });
          });
          assert.ok(!over);
        }
        await shot(p, `long-name-matrix-${lang}-${width}`);
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      });
      await check(`Activity says who and how long once (${at})`, async () => {
        await visit(p, '/activity');
        await p.locator('[data-scene] svg').first().waitFor();
        const line = p.locator('tbody tr[data-key] td:nth-child(2) > span:last-child').first();
        await line.waitFor({ state: 'attached' });
        assert.equal(await line.isVisible(), width < 768);
        await shot(p, `activity-${lang}-${width}`);
      });
      await check(`a failing audit sink can be read (${at})`, async () => {
        await stub(p, 'ListAuditSinks', () => [
          {
            id: 'k1',
            name: 'Compliance archive',
            kind: 'webhook',
            enabled: true,
            config: { url: 'https://siem.example.com/vigil' },
            has_secret: true,
            cursor: 1,
            behind: 4,
            lag_seconds: 90,
            last_ok: null,
            last_error: 'Connection refused · 127.0.0.1:9906',
            created_at: Date.now(),
          },
        ]);
        await visit(p, '/audit?tab=forwarding');
        const line = p.getByText('Connection refused');
        await line.waitFor();
        const box = await line.boundingBox();
        assert.ok(box.width > 200 && box.height < 60, JSON.stringify(box));
        const name = await p.getByText('Compliance archive', { exact: true }).evaluate((el) => el.scrollWidth <= el.clientWidth);
        assert.ok(name);
        await shot(p, `audit-sink-${lang}-${width}`);
      });
      await check(`the latest sends line up (${at})`, async () => {
        const send = (n, ago) => ({
          id: `s${n}`,
          alerter_id: 'x',
          ts: Date.now() - ago,
          ok: n % 2 === 0,
          ms: 120,
          title: 'Test',
          alert_type: 'Test',
          ...(n % 2 ? { error: 'connect ECONNREFUSED 127.0.0.1:9906 and more words after it' } : {}),
        });
        await stub(p, 'GetListActivity', (j) => ({
          ...j,
          recent_deliveries: [52e3, 61e3, 47 * 60e3, 23 * 36e5].map((a, n) => send(n, a)),
        }));
        await visit(p, '/alerts?tab=channels');
        const rows = p.locator('a[role=listitem][href="/alerts/channels/x"]');
        await rows.nth(3).waitFor();
        if (width === 1440)
          for (const n of [2, 3]) {
            const xs = await rows.evaluateAll((els, n) => els.map((el) => Math.round(el.children[n].getBoundingClientRect().left)), n);
            assert.equal(new Set(xs).size, 1, xs.join());
          }
        assert.ok(await rows.evaluateAll((els) => els.every((el) => el.lastElementChild.scrollWidth <= el.lastElementChild.clientWidth)));
        await rows.first().scrollIntoViewIfNeeded();
        await shot(p, `latest-sends-${lang}-${width}`);
      });
      await check(`Diagnostics names the hosts it asks (${at})`, async () => {
        // Core would ask the two hosts for real: the page is answered here, and the read never reaches Core
        await p.route('**/api/v1/GetDiagnostics', (r) => r.fulfill({ json: { ...plain, reachability } }));
        await visit(p, '/settings/diagnostics');
        await p
          .getByText(lang === 'de' ? 'GitHub, Docker Hub und die Hosts deiner Konten' : 'GitHub, Docker Hub and the hosts of your accounts')
          .waitFor();
        await shot(p, `diagnostics-${lang}-${width}`);
      });
      await p.context().close();
    }
  },
);
if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exitCode = 1;
}
