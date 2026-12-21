// Settings › Security policy, Vulnerability policy and CI trust: a policy change through its review and back; the
// vulnerability policy saved and put back, holding nothing up asking first, read as values by someone who is not an
// admin; a CI trust rule made through its dialog, opened under its row and removed after asking. Made things are named
// `setp-e2e-…`. The contract is at the top of e2e/settings-people.mjs.
export default async function ({ page, api, check, shot, go, settle, open, core }) {
  const dialog = () => page.getByRole('dialog').last();
  const asked = () => page.getByRole('alertdialog').last();
  const button = (name, within = page) => within.getByRole('button', { name, exact: true });
  for (const r of await api('ListCiTrustRules', {})) if (r.name.startsWith('setp-e2e')) await api('DeleteCiTrustRule', { rule: r.id });

  // ---------------------------------------------------------------- the security policy, through its review
  await go('/settings/security');
  const was = (await api('GetSecurityPolicy', {})).policy.lockout.notify_admins;
  const flip = async () => {
    await page.getByRole('switch', { name: 'Tell the admins' }).click();
    await button('Save').click();
    await dialog().waitFor();
    check(await dialog().locator('[data-changes]').getByText('lockout.notify_admins').isVisible(), 'security: the review names the change');
    await button('Save the policy', dialog()).click();
    await settle();
  };
  await flip();
  check((await api('GetSecurityPolicy', {})).policy.lockout.notify_admins === !was, 'security: saved through the review');
  await shot('security');
  await flip();
  check((await api('GetSecurityPolicy', {})).policy.lockout.notify_admins === was, 'security: and put back');

  // ---------------------------------------------------------------- the vulnerability policy
  await go('/settings/scans');
  const scan = (await api('GetScanPolicy', {})).global;
  if (scan.block_at !== 'none') {
    await page.getByRole('switch', { name: 'All deploys' }).click();
    await button('Save').click();
    await settle();
    check((await api('GetScanPolicy', {})).global.every_deploy === !scan.every_deploy, 'scans: saved with the save bar');
    await page.getByRole('switch', { name: 'All deploys' }).click();
    await button('Save').click();
    await settle();
    check((await api('GetScanPolicy', {})).global.every_deploy === scan.every_deploy, 'scans: and put back');
    await page.getByLabel('Hold up at').click();
    await page.getByRole('option', { name: 'Never (no scan first)' }).click();
    check(await asked().isVisible(), 'scans: holding nothing up asks first');
    await asked().getByRole('button').first().click();
    await settle();
  }
  const reader = (await api('ListUsers', {})).find((u) => u.username === 'setp-e2e-reader');
  if (reader) await api('DeleteUser', { user: reader.id, force: true });
  await api('CreateLocalUser', { username: 'setp-e2e-reader', password: 'meadow-copper-7731' });
  const r = await open({ user: 'setp-e2e-reader', password: 'meadow-copper-7731' });
  await r.page.goto(`${core}/settings/scans`);
  await r.page.waitForSelector('[data-page-part="0"]');
  await r.page.waitForTimeout(800);
  check((await r.page.getByRole('switch').count()) === 0, 'scans: someone who is not an admin reads the policy as values');
  check(await r.page.getByText('Only admins change', { exact: false }).isVisible(), 'scans: and is told only admins change it');
  await r.page.goto(`${core}/settings/security`);
  await r.page.waitForSelector('[data-page-part="0"]');
  check(await r.page.getByText('Only admins can see this').isVisible(), 'security: only admins open it');
  await r.ctx.close();
  await api('DeleteUser', { user: (await api('ListUsers', {})).find((u) => u.username === 'setp-e2e-reader').id, force: true });

  // ---------------------------------------------------------------- a CI trust rule
  await go('/settings/ci-trust');
  await button('New rule').click();
  await dialog().getByLabel('Name', { exact: true }).fill('setp-e2e-rule');
  await dialog().getByLabel('Repository', { exact: true }).fill('acme/api');
  await dialog().getByLabel('Repository id').fill('1');
  await dialog().getByLabel('Owner id').fill('2');
  await button('Add rule', dialog()).click();
  await settle();
  const rule = (await api('ListCiTrustRules', {})).find((x) => x.name === 'setp-e2e-rule');
  check(!!rule, 'ci trust: the rule was made through its dialog');
  check(await page.getByRole('region', { name: /setp-e2e-rule/ }).isVisible(), 'ci trust: it opens under its row');
  await shot('ci-rule-open');
  await button('Remove').click();
  await button('Remove rule', asked()).click();
  await settle();
  check(!(await api('ListCiTrustRules', {})).some((x) => x.name === 'setp-e2e-rule'), 'ci trust: removed after asking');
}
