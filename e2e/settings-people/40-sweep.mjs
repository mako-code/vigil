// Every route of the area, and every tab of a user's and a group's page, in English on the light theme and in German on
// the dark one, at 390, 1440 and 1920 px: drawn with its header, in the language worn, with no console error and no
// failed request. Frames go to /tmp/vigil-shots/setp (SETTINGS_PEOPLE_SHOTS overrides). Then the language switched live on
// a page: its words follow. The contract is at the top of e2e/settings-people.mjs.
import { mkdirSync } from 'node:fs';

export default async function ({ api, check, open, core }) {
  const out = process.env.SETTINGS_PEOPLE_SHOTS ?? '/tmp/vigil-shots/setp';
  mkdirSync(out, { recursive: true });
  const users = await api('ListUsers', {});
  const person = users.find((u) => !u.service_user && !u.admin) ?? users[0];
  const service = users.find((u) => u.service_user);
  let group = (await api('ListUserGroups', {}))[0];
  const madeGroup = !group;
  if (!group) group = await api('CreateUserGroup', { name: 'setp-e2e-sweep' });
  const routes = [
    ['settings', '/settings'],
    ['users', '/settings/users'],
    ...['', 'resources', 'groups', 'holdings', 'sessions', 'activity'].map((tab) => [
      `user${tab ? '-' + tab : ''}`,
      `/settings/users/${person.id}${tab ? `?tab=${tab}` : ''}`,
    ]),
    ...(service ? [['service-keys', `/settings/users/${service.id}?tab=keys`]] : []),
    ['groups', '/settings/groups'],
    ...['', 'access', 'resources', 'roles'].map((tab) => [
      `group${tab ? '-' + tab : ''}`,
      `/settings/groups/${group.id}${tab ? `?tab=${tab}` : ''}`,
    ]),
    ['sign-in', '/settings/sign-in'],
    ['directory', '/settings/sign-in/directory'],
    ['security', '/settings/security'],
    ['scans', '/settings/scans'],
    ['ci-trust', '/settings/ci-trust'],
  ];
  for (const [lang, theme] of [
    ['en', 'light'],
    ['de', 'dark'],
  ]) {
    for (const width of [390, 1440, 1920]) {
      const { ctx, page, errors } = await open({ lang, theme, width, height: 900 });
      for (const [name, path] of routes) {
        const before = errors.length;
        await page.goto(`${core}${path}`);
        const drawn = await page
          .waitForSelector('[data-page-part="0"]', { timeout: 15000 })
          .then(() => true)
          .catch(() => false);
        await page.waitForTimeout(700);
        await page.screenshot({ path: `${out}/${name}-${lang}-${theme}-${width}.png` });
        const ok = drawn && (await page.evaluate(() => document.documentElement.lang)) === lang;
        const errs = errors.slice(before);
        if (!ok || errs.length)
          check(
            false,
            `${name} ${lang} ${theme} ${width}: ${!drawn ? 'no header' : !ok ? 'wrong language' : errs.slice(0, 3).join(' | ')}`,
          );
      }
      check(true, `${lang} ${theme} ${width}: ${routes.length} pages drawn`);
      await ctx.close();
    }
  }
  if (madeGroup) await api('DeleteUserGroup', { user_group: group.id });

  // the language switched live on a page: the account popover, then Deutsch, then English again
  const { ctx, page } = await open({ lang: 'en', theme: 'light' });
  await page.goto(`${core}/settings/users`);
  await page.waitForSelector('[data-page-part="0"]');
  await page.waitForTimeout(700);
  for (const [to, name, title] of [
    ['de', 'Deutsch', 'Benutzer'],
    ['en', 'English', 'Users'],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await page.waitForTimeout(600);
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    const heading = await page.locator('[data-page-part="0"] h1').first().textContent();
    check(heading?.trim() === title, `users: the language switched live to ${name} (the title says ${heading?.trim()})`);
    check(
      await page.getByText(to === 'de' ? 'So melden sich Personen an' : 'How people sign in', { exact: true }).isVisible(),
      `users: its sections follow to ${name}`,
    );
  }
  await ctx.close();
}
