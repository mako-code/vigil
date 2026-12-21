// Settings › Sign-in and Directory sign-in: a provider added through its dialog, turned on and off, removed after
// asking; a directory setting saved and put back, plain LDAP asking first, a test run; a SCIM connection made (its token
// shown once) and deleted after asking. Made things are named `setp-e2e-…`. The contract is at the top of e2e/settings-people.mjs.
export default async function ({ page, api, check, shot, go, settle }) {
  const dialog = () => page.getByRole('dialog').last();
  const asked = () => page.getByRole('alertdialog').last();
  const button = (name, within = page) => within.getByRole('button', { name, exact: true });
  for (const p of await api('ListSignInProviders', {}))
    if (p.id.startsWith('setp-e2e')) await api('DeleteSignInProvider', { provider: p.id });
  for (const c of (await api('ListScimConnections', {})).connections)
    if (c.name.startsWith('setp-e2e')) await api('DeleteScimConnection', { id: c.id });

  // ---------------------------------------------------------------- a provider
  await go('/settings/sign-in');
  const header = page.locator('[data-page-part="0"]');
  if (await button('Add provider', header).isVisible()) await button('Add provider', header).click();
  else await page.locator('[data-presets] button').last().click();
  await dialog().getByRole('button', { name: 'Keycloak', exact: true }).click();
  await dialog().getByLabel('Name', { exact: true }).fill('setp-e2e keycloak');
  check(
    (await dialog().locator('[data-copy-value]').textContent())?.includes('/auth/sso/setp-e2e-keycloak/callback'),
    'sign-in: the redirect address follows the name',
  );
  await dialog().getByLabel('Issuer').fill('https://keycloak.invalid/realms/vigil');
  await dialog().getByLabel('Client ID').fill('vigil');
  await shot('provider-dialog');
  await button('Add provider', dialog()).click();
  await settle();
  const made = (await api('ListSignInProviders', {})).find((p) => p.id === 'setp-e2e-keycloak');
  check(!!made && !made.enabled, 'sign-in: the provider was added, off');
  const turn = page.getByRole('switch', { name: 'Turn setp-e2e keycloak on or off' });
  await turn.click();
  await settle();
  check((await api('ListSignInProviders', {})).find((p) => p.id === 'setp-e2e-keycloak')?.enabled, 'sign-in: its switch turned it on');
  await turn.click();
  await settle();
  check(!(await api('ListSignInProviders', {})).find((p) => p.id === 'setp-e2e-keycloak')?.enabled, 'sign-in: and off again');
  await page.getByRole('button', { name: 'Remove setp-e2e keycloak', exact: true }).click();
  await button('Remove', asked()).click();
  await settle();
  check(!(await api('ListSignInProviders', {})).some((p) => p.id === 'setp-e2e-keycloak'), 'sign-in: removed after asking');
  check(await page.locator('[data-directory-row]').isVisible(), 'sign-in: the directory row is there');

  // ---------------------------------------------------------------- the directory
  await go('/settings/sign-in/directory');
  const before = (await api('GetLdapSettings', {})).auto_enable;
  await page.getByRole('switch', { name: 'Enable new directory users' }).click();
  await button('Save').click();
  await settle();
  check((await api('GetLdapSettings', {})).auto_enable === !before, 'directory: a setting saved with the save bar');
  await page.getByRole('switch', { name: 'Enable new directory users' }).click();
  await button('Save').click();
  await settle();
  check((await api('GetLdapSettings', {})).auto_enable === before, 'directory: and put back');
  await page.getByRole('switch', { name: 'Allow plain ldap:// without TLS' }).click();
  check(await asked().isVisible(), 'directory: allowing plain LDAP asks first');
  await asked().getByRole('button').first().click();
  await settle();
  check(
    (await page.getByRole('switch', { name: 'Allow plain ldap:// without TLS' }).getAttribute('aria-checked')) !== 'true',
    'directory: keeping TLS leaves it off',
  );
  await page.getByLabel('Username to find').fill('setp-e2e-nobody');
  await button('Test').click();
  await page.waitForTimeout(2500);
  check(
    (await page.getByText('What Vigil saw', { exact: true }).isVisible()) ||
      (await page.getByText('The test did not run', { exact: true }).isVisible()),
    'directory: Test says what Vigil saw, or why it did not run',
  );

  // ---------------------------------------------------------------- SCIM
  await button('New connection').click();
  await dialog().getByLabel('Name').fill('setp-e2e okta');
  await button('Create the connection', dialog()).click();
  await settle();
  check(await dialog().locator('[data-copy-value]').first().isVisible(), 'scim: the token is shown once');
  await shot('scim-token');
  await button('Done', dialog()).click();
  await settle();
  const conn = (await api('ListScimConnections', {})).connections.find((c) => c.name === 'setp-e2e okta');
  check(!!conn, 'scim: the connection was made');
  await page.getByRole('button', { name: 'Delete the connection setp-e2e okta', exact: true }).click();
  await button('Delete', asked()).click();
  await settle();
  check(!(await api('ListScimConnections', {})).connections.some((c) => c.name === 'setp-e2e okta'), 'scim: deleted after asking');
  await shot('directory');
}
