// Settings › Overview, Users, a user's page, Groups and roles, a group's page: their main flows (made things are named
// `setp-e2e-…` and removed again), and what the super admin handover's dialog asks (it is opened and read, the role is
// not handed on). The contract is at the top of e2e/settings-people.mjs.
import { createHmac } from 'node:crypto';

/** a code of an authenticator app with this base32 secret, for a 30-second step */
function totp(base32, step) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let v = 0;
  const bytes = [];
  for (const c of base32.replace(/\s/g, '')) {
    v = (v << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) bytes.push((v >>> (bits -= 8)) & 255);
  }
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', Buffer.from(bytes)).update(m).digest();
  const o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}

export default async function ({ core, page, api, check, shot, go, settle }) {
  const dialog = () => page.getByRole('dialog').last();
  const asked = () => page.getByRole('alertdialog').last();
  const button = (name, within = page) => within.getByRole('button', { name, exact: true });
  const users = async () => api('ListUsers', {});
  const byName = async (n) => (await users()).find((u) => u.username === n);
  const more = async () => {
    await button('More').click();
    await settle();
  };
  // a leftover of an earlier run
  for (const u of await users())
    if (u.username.startsWith('setp-e2e-')) await api('DeleteUser', { user: u.id, force: true }).catch(() => {});
  for (const g of await api('ListUserGroups', {})) if (g.name.startsWith('setp-e2e-')) await api('DeleteUserGroup', { user_group: g.id });
  for (const r of await api('ListRoles', {})) if (r.name.startsWith('setp-e2e-')) await api('DeleteRole', { id: r.id });

  // ---------------------------------------------------------------- the overview
  await go('/settings');
  check(await page.getByText('To look at', { exact: true }).isVisible(), 'overview: To look at first');
  check(await page.getByText('Latest changes', { exact: true }).isVisible(), 'overview: latest changes beside it');
  await shot('overview');

  // ---------------------------------------------------------------- a person: made, granted, grouped, deactivated, deleted
  await go('/settings/users');
  await button('New user').click();
  await dialog().getByLabel('Username').fill('setp-e2e-person');
  await dialog().getByLabel('Password').fill('lantern-quiet-9981');
  await button('Create user', dialog()).click();
  await page.waitForURL(/\/settings\/users\/[0-9a-f]+$/, { timeout: 10000 });
  await settle();
  const person = await byName('setp-e2e-person');
  check(!!person, 'users: New user made the person and opened their page');
  check(
    (await page.locator('[data-page-part="0"] h1, [data-page-part="0"] h2').first().textContent())?.includes('setp-e2e-person'),
    'user: the header names them',
  );

  // the grid: Apps at View, saved with the bar
  await page.getByRole('checkbox', { name: 'Apps: View', exact: true }).click();
  // a group's box sets every type in it; the arrow keys move along the grid
  await page.getByRole('checkbox', { name: 'Every type in Infrastructure: Logs', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Servers: View', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  check(
    (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === 'Servers: Operate',
    'user: the arrow keys move along the grid',
  );
  await button('Save').click();
  await settle();
  const all = (await api('FindUser', { user: person.id })).all;
  check(all?.App?.level === 'View', 'user: the grid saved Apps at View');
  check(
    all?.Server?.specific?.includes('Logs') && all?.Swarm?.specific?.includes('Logs'),
    "user: Infrastructure's box gave Logs on servers and swarms",
  );

  // a grant on a name pattern
  await page.goto(page.url().split('?')[0] + '?tab=resources');
  await settle();
  await button('Add a grant').click();
  const target = dialog().getByLabel('Resource or pattern');
  await target.fill('\\^setp-e2e-.*\\');
  // Enter with nothing chosen from the list takes the words typed as a pattern
  await target.press('Enter');
  await settle();
  const grants = await api('ListGrantsOf', { user_target: { type: 'User', id: person.id } });
  check(grants.length === 1 && grants[0].resource_target.id === '\\^setp-e2e-.*\\', 'user: a grant on a pattern was added');
  await page
    .getByRole('button', { name: /Remove the grant on/ })
    .first()
    .click();
  await settle();
  check((await api('ListGrantsOf', { user_target: { type: 'User', id: person.id } })).length === 0, 'user: the grant was removed');

  // a group of theirs, at once
  const group = await api('CreateUserGroup', { name: 'setp-e2e-group' });
  await page.goto(page.url().split('?')[0] + '?tab=groups');
  await settle();
  await page.getByRole('switch', { name: 'setp-e2e-person is in setp-e2e-group' }).click();
  await settle();
  check((await api('GetUserGroup', { user_group: group.id })).users.includes(person.id), 'user: the group switch added them');

  // a password, then deactivating (asks for a reason), then letting them sign in again
  await more();
  await page.getByRole('menuitem', { name: 'Set a password' }).click();
  await dialog().getByLabel('New password').fill('harbour-light-5521');
  await button('Set password', dialog()).click();
  await settle();
  await more();
  await page.getByRole('menuitem', { name: 'Deactivate' }).click();
  await dialog()
    .getByLabel(/Reason/)
    .fill('setp e2e');
  await shot('user-deactivate');
  await button('Deactivate', dialog()).click();
  await settle();
  check(!!(await api('FindUser', { user: person.id })).deactivated_at, 'user: Deactivate ended the account');
  await button('Let them sign in').click();
  await settle();
  check((await api('FindUser', { user: person.id })).enabled, 'user: Let them sign in turned it on again');
  for (const tab of ['resources', 'groups', 'holdings', 'sessions', 'activity']) {
    await page.goto(page.url().split('?')[0] + `?tab=${tab}`);
    await settle();
    check(await page.getByRole('tab', { selected: true }).isVisible(), `user: the ${tab} tab draws`);
  }
  await more();
  await page.getByRole('menuitem', { name: 'Delete user' }).click();
  await button('Delete user', dialog()).click();
  await page.waitForURL(/\/settings\/users$/, { timeout: 10000 });
  check(!(await byName('setp-e2e-person')), 'user: Delete user removed them and went back to Users');

  // ---------------------------------------------------------------- the super admin handover: what its dialog asks
  // The role is not handed on here (every script signs in as this super admin): the dialog is opened for an admin who
  // may take it (one with two-step sign-in), read, and closed. Core says what the handover asks of the account
  // (GetSuperAdminHandover): admin has a password and no second step, so the password, and nothing else.
  const heir = await api('CreateLocalUser', { username: 'setp-e2e-heir', password: 'lantern-quiet-9981' });
  await api('UpdateUserAdmin', { user: heir.id, admin: true });
  {
    const post = (path, body, cookie) =>
      fetch(`${core}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: core, ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      });
    const signedIn = await post('/auth/login', { username: 'setp-e2e-heir', password: 'lantern-quiet-9981' });
    const cookie = (signedIn.headers.getSetCookie()[0] ?? '').split(';')[0];
    const { secret } = await (await post('/auth/totp/enroll', { password: 'lantern-quiet-9981' }, cookie)).json();
    // (a code of the step before now is within the window: no waiting at a half-minute's edge)
    const on = await post('/auth/totp/confirm', { code: totp(secret, Math.floor(Date.now() / 30000) - 1) }, cookie);
    check(on.ok, 'handover: the admin who may take the role has two-step sign-in');
  }
  check(
    JSON.stringify((await api('GetSuperAdminHandover', {})).asks) === '{"password":true,"code":false,"key":false,"recent":false}',
    'handover: Core says it asks this account for its password, having no second step',
  );
  await go(`/settings/users/${heir.id}`);
  await more();
  await page.getByRole('menuitem', { name: 'Hand over super admin' }).click();
  const handover = page.locator('[data-dialog=handover]');
  await handover.waitFor({ timeout: 8000 });
  const handOn = handover.locator('[data-dialog-main]');
  /** the reason the button gives while it waits (its aria-describedby), said on hover and focus */
  const waitsFor = () =>
    handOn.evaluate((el) =>
      (el.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim(),
    );
  await handover.locator('[data-strong-proof=password]').waitFor({ timeout: 8000 });
  check(
    (await handover.locator('[data-strong-proof=code]').count()) === 0 && (await handover.locator('[data-strong-proof=key]').count()) === 0,
    'handover: the dialog shows the password field and no second step, as Core said',
  );
  check(
    (await handOn.getAttribute('aria-disabled')) === 'true' && (await waitsFor()) === 'Enter your password',
    `handover: Hand over waits for the password and says so, never disabled without a word (${await waitsFor()})`,
  );
  await handover.locator('[data-strong-proof=password]').fill('vigil-admin-pw');
  await settle();
  check(
    (await handOn.getAttribute('aria-disabled')) !== 'true' && (await waitsFor()) === '',
    'handover: with the password typed it is ready',
  );
  await shot('user-handover');
  await button('Cancel', handover).click();
  await settle();
  check((await api('FindUser', { user: heir.id })).super_admin === false, 'handover: cancelled, the role stayed where it was');
  await api('DeleteUser', { user: heir.id, force: true });

  // ---------------------------------------------------------------- an invitation, shown once, withdrawn after asking
  await go('/settings/users');
  await button('Invite').click();
  await dialog().getByLabel('Username').fill('setp-e2e-invited');
  await button('Create the link', dialog()).click();
  await settle();
  check(
    /\/auth\/invite|invite/.test((await dialog().locator('[data-copy-value]').textContent()) ?? ''),
    'users: the invitation link is shown once',
  );
  await button('Done', dialog()).click();
  await settle();
  await page.getByRole('button', { name: 'Withdraw the invitation for setp-e2e-invited' }).click();
  await button('Withdraw', asked()).click();
  await settle();
  check(
    !(await api('ListInvitations', {})).some((i) => i.username === 'setp-e2e-invited' && i.state === 'open'),
    'users: the invitation was withdrawn',
  );

  // ---------------------------------------------------------------- a service user's key, shown once, revoked after asking
  const svc = await api('CreateServiceUser', { username: 'setp-e2e-svc', description: 'e2e' });
  await go(`/settings/users/${svc.id}?tab=keys`);
  await button('New key').click();
  await button('Create the API key', dialog()).click();
  await settle();
  check(await page.locator('[data-made-key] [data-copy-value]').isVisible(), 'service user: the new key secret is shown once');
  await shot('service-key');
  await button('Revoke').click();
  await button('Revoke', asked()).click();
  await settle();
  check((await api('ListApiKeysForServiceUser', { user: svc.id })).length === 0, 'service user: the key was revoked');
  await api('DeleteUser', { user: svc.id, force: true });

  // ---------------------------------------------------------------- a group: members, roles, rename, delete
  const ada = (await users()).find((u) => !u.service_user && !u.admin);
  await go(`/settings/groups/${group.id}`);
  if (ada) {
    await page.locator(`[data-member="${ada.username}"] [role=checkbox]`).click();
    await button('Save').click();
    await settle();
    check((await api('GetUserGroup', { user_group: group.id })).users.includes(ada.id), 'group: a ticked member was saved');
  }
  await page.goto(page.url().split('?')[0] + '?tab=roles');
  await settle();
  await page.getByRole('switch', { name: /setp-e2e-group has the role Auditor/ }).click();
  await settle();
  const auditor = (await api('ListRoles', {})).find((r) => r.name === 'Auditor');
  check(
    auditor?.bindings?.some((b) => b.subject.id === group.id),
    'group: the Auditor role was bound',
  );
  await page.getByRole('switch', { name: /setp-e2e-group has the role Auditor/ }).click();
  await settle();
  await more();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await dialog().getByLabel('Name').fill('setp-e2e-group-2');
  await button('Rename', dialog()).click();
  await settle();
  check((await api('GetUserGroup', { user_group: group.id })).name === 'setp-e2e-group-2', 'group: renamed');
  await more();
  await page.getByRole('menuitem', { name: 'Delete group' }).click();
  await button('Delete group', asked()).click();
  await page.waitForURL(/\/settings\/groups$/, { timeout: 10000 });
  check(!(await api('ListUserGroups', {})).some((g) => g.id === group.id), 'group: deleted after asking');

  // ---------------------------------------------------------------- a role: made in its sheet, opened under its row, deleted
  await go('/settings/groups');
  await button('New role').click();
  await page.getByRole('dialog').getByLabel('Name').fill('setp-e2e-role');
  await page.getByRole('dialog').getByRole('checkbox', { name: 'Apps: View', exact: true }).click();
  await button('Create role', page.getByRole('dialog')).click();
  await settle();
  const role = (await api('ListRoles', {})).find((r) => r.name === 'setp-e2e-role');
  check(role?.all?.App?.level === 'View', 'roles: a role made in the sheet with Apps at View');
  await page.getByRole('button', { name: 'setp-e2e-role', exact: true }).click();
  await settle();
  await shot('role-open');
  await button('Delete').click();
  await button('Delete role', asked()).click();
  await settle();
  check(!(await api('ListRoles', {})).some((r) => r.name === 'setp-e2e-role'), 'roles: deleted after asking');
}
