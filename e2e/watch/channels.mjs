// A notification channel's page and New channel (e2e/watch.mjs): every tab of the seed's channels, a change saved
// from the Filters tab and put back, Send a test (it saves first), Browser notifications turned on in this browser and
// off again, and New channel (its steps, a test from the flow,
// Save opening the new page; the new channel is deleted after); each page in English and German, light and dark, at
// three widths.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const SIGN_IN = { username: process.env.VIGIL_E2E_USER ?? 'admin', password: process.env.VIGIL_E2E_PASS ?? 'vigil-admin-pw' };

export default async function ({ core, open, shot, check, api, out, liveSwitch }) {
  const channels = await api('ListNotificationChannels');
  const byName = Object.fromEntries(channels.map((c) => [c.name, c.id]));
  const hook = byName['watch-hook'];
  const slack = byName['watch-slack'];
  const browser = byName['watch-browser'];
  check(!!(hook && slack && browser), 'the seed has its channels');
  const TABS = ['', 'endpoint', 'filters', 'maintenance', 'deliveries', 'runs'];

  for (const [lang, theme] of [
    ['en', 'light'],
    ['de', 'dark'],
  ]) {
    for (const width of [390, 1440, 1920]) {
      const { ctx, page, errors } = await open({ lang, theme, width });
      for (const tab of TABS) {
        await page.goto(
          `${core}/alerts/channels/${tab === 'endpoint' ? browser : tab === 'filters' || tab === 'maintenance' ? slack : hook}${tab ? `?tab=${tab}` : ''}`,
        );
        await page.waitForSelector('[data-tab-body]', { timeout: 15000 });
        await page.waitForTimeout(600);
        await shot(page, `channel-${tab || 'overview'}-${lang}-${theme}-${width}`);
      }
      await page.goto(`${core}/alerts/channels/new`);
      await page.waitForTimeout(900);
      await shot(page, `channel-new-${lang}-${theme}-${width}`);
      check(!errors.length, `channel pages without errors (${lang}, ${theme}, ${width}) ${errors.join(' | ')}`);
      await ctx.close();
    }
  }

  const { ctx, page, errors } = await open({ lang: 'en', theme: 'light', width: 1440 });
  // every word follows the language switched live
  await page.goto(`${core}/alerts/channels/${hook}`);
  await page.waitForSelector('[data-tab-body]', { timeout: 15000 });
  await liveSwitch(
    page,
    "A channel's page",
    ['Overview', 'Endpoint', 'Deliveries', 'Last sends'],
    ['Übersicht', 'Endpunkt', 'Zustellungen', 'Letzte Zustellungen'],
  );
  await page.waitForSelector('[data-tab-body]');
  check(await page.getByRole('heading', { name: 'watch-hook' }).count(), "the channel's page names it");

  // a filter changed, saved, put back
  await page.getByRole('tab', { name: /^Filters/ }).click();
  await page.getByRole('group', { name: 'Levels' }).getByRole('button', { name: 'Warning' }).click();
  check(await page.getByText('1 change').count(), 'a change shows on the save bar');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1200);
  const saved = (await api('GetNotificationChannel', { channel: hook })).config.alert_levels;
  check(saved.includes('Warning'), `the change is saved (${saved.join(', ')})`);
  await page.getByRole('group', { name: 'Levels' }).getByRole('button', { name: 'Warning' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1200);
  check(!(await api('GetNotificationChannel', { channel: hook })).config.alert_levels.length, 'and put back');

  // the maintenance windows: the seed's Slack channel keeps its nightly window
  await page.goto(`${core}/alerts/channels/${slack}?tab=maintenance`);
  await page.waitForSelector('[data-tab-body]');
  await page.waitForTimeout(500);
  check((await page.locator('input[value="Nightly backup"]').count()) > 0, "the Maintenance tab shows the channel's windows");
  await page.goto(`${core}/alerts/channels/${hook}`);
  await page.waitForSelector('[data-tab-body]');
  // Send a test: it arrives at the seed's receiver, and the deliveries list it
  const before = (await api('ListNotificationDeliveries', { channel: hook, limit: 100 })).length;
  await page.getByRole('button', { name: 'Send a test' }).click();
  await page.waitForTimeout(3000);
  const after = (await api('ListNotificationDeliveries', { channel: hook, limit: 100 })).length;
  check(after > before || after === 100, `Send a test sends (${before} → ${after})`);
  await page.getByRole('tab', { name: 'Deliveries' }).click();
  await page.waitForTimeout(500);
  await shot(page, 'channel-deliveries-after-test-en-light-1440');

  // browser notifications: this browser turns them on, then off. Chromium's new headless mode (the old headless shell
  // denies notifications whatever is granted) with a profile of its own (a context without one is incognito, where
  // Chrome has no Push API), signed in as the same person
  const profile = mkdtempSync(join(tmpdir(), 'vigil-watch-push-'));
  const pctx = await chromium.launchPersistentContext(profile, { channel: 'chromium', viewport: { width: 1440, height: 900 } });
  await pctx.grantPermissions(['notifications'], { origin: core });
  // a push service answers a real subscription only from a browser it knows (this one hangs asking it): the browser's
  // own subscription is stood in for with a real key pair, so what Vigil does with it (Core's AddPushSubscription, the
  // list, Turn off) is what is checked
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p256dh = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(p256dh.x, 'base64url'), Buffer.from(p256dh.y, 'base64url')]).toString(
    'base64url',
  );
  await pctx.addInitScript(
    ([key, auth]) => {
      const fake = {
        endpoint: `https://fcm.googleapis.com/fcm/send/watch-e2e-${auth.slice(0, 8)}`,
        options: { applicationServerKey: null },
        toJSON() {
          return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: key, auth } };
        },
        unsubscribe: async () => true,
      };
      let has = false;
      PushManager.prototype.subscribe = async function () {
        has = true;
        return fake;
      };
      PushManager.prototype.getSubscription = async function () {
        return has ? fake : null;
      };
    },
    [raw, randomBytes(16).toString('base64url')],
  );
  await pctx.request.post(`${core}/auth/login`, { data: SIGN_IN });
  const pp = await pctx.newPage();
  await pp.goto(`${core}/alerts/channels/${browser}?tab=endpoint`);
  await pp.waitForSelector('[data-push-here]', { timeout: 15000 });
  const on = pp.locator('[data-push-on]');
  if (await on.count()) {
    await on.click();
    await pp.waitForSelector('[data-push-off], [data-slot=toast]', { timeout: 20000 }).catch(() => {});
    const turned = await pp.locator('[data-push-off]').count();
    const said = await pp
      .locator('[data-slot=toast]')
      .allTextContents()
      .catch(() => []);
    await pp.screenshot({ path: `${out}/channel-browser-turned-on-en-light-1440.png` });
    check(turned > 0, `Turn on adds this browser (${turned ? 'on' : said.join(' ')})`);
    if (turned) {
      const subs = await api('ListPushSubscriptions', { channel: browser });
      check(subs.length > 0, `Core keeps its subscription (${subs.length})`);
      await pp.locator('[data-push-off]').click();
      await pp.waitForSelector('[data-push-on]', { timeout: 10000 }).catch(() => {});
      check(await pp.locator('[data-push-on]').count(), 'Turn off takes it off again');
    }
  } else check(false, `this browser offers Turn on (${await pp.locator('[data-push-here]').innerText()})`);
  await pctx.close();
  rmSync(profile, { recursive: true, force: true });

  // New channel, through to a create: a webhook, its address, a test that arrives, every step, then Save opens the new
  // channel's page (deleted after)
  await page.goto(`${core}/alerts/channels/new?kind=Custom`);
  await page.waitForSelector('[data-slot=flow-summary]', { timeout: 15000 });
  check(await page.getByRole('heading', { name: 'New notification channel' }).count(), 'New channel draws its steps and summary');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Address').fill('http://127.0.0.1:18487/new');
  await page.getByRole('button', { name: 'Send a test' }).click();
  await page.waitForSelector('[role=status][data-ok]', { timeout: 15000 });
  check((await page.locator('[role=status][data-ok]').getAttribute('data-ok')) === 'true', 'a test from the flow arrives');
  await shot(page, 'channel-new-tested-en-light-1440');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.waitForTimeout(300);
  const name = `watch-e2e-new-${Date.now() % 100000}`;
  await page.getByRole('textbox', { name: 'Name' }).fill(name);
  await shot(page, 'channel-new-named-en-light-1440');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(/\/alerts\/channels\/[a-z0-9]{12,}$/, { timeout: 20000 }).catch(() => {});
  const made = /\/alerts\/channels\/([a-z0-9]{12,})$/.exec(page.url())?.[1];
  check(!!made, `Save makes the channel and opens its page (${page.url()})`);
  if (made) {
    await page.waitForSelector('[data-tab-body]', { timeout: 15000 });
    check(await page.getByRole('heading', { name }).count(), 'the new page names it');
    const c = await api('GetNotificationChannel', { channel: made });
    check(
      c.config.endpoint.type === 'Custom' && c.config.endpoint.params.url === 'http://127.0.0.1:18487/new',
      'it sends where the flow said',
    );
    await shot(page, 'channel-new-made-en-light-1440');
    await api('DeleteNotificationChannel', { channel: made });
    check(!(await api('ListNotificationChannels')).some((x) => x.id === made), 'the test channel is deleted after');
  }
  check(!errors.length, `channel flows without errors ${errors.join(' | ')}`);
  await ctx.close();
}
