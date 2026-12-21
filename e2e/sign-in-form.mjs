// Signing in through the sign-in page (packages/web/src/pages/Login.tsx), by its hooks: the form
// (`form[data-sign-in]`), its username field (autocomplete `username…`), the password, the button
// (`[data-sign-in-go]`); the window it opens is `[data-slot=page-shell]` (shell/Shell.tsx).
//   import { signInPage, WINDOW } from './sign-in-form.mjs';
//   await page.goto(base); await signInPage(page, 'admin', 'vigil-admin-pw');

export const SIGN_IN = 'form[data-sign-in]';
export const WINDOW = '[data-slot=page-shell]';

/** fills the form and sends it (the page shows the sign-in form) */
export async function sendSignIn(page, user, pass) {
  const form = page.locator(SIGN_IN);
  await form.waitFor({ timeout: 20000 });
  await form.locator('input[autocomplete^="username"]').fill(user);
  await form.locator('input[type=password]').fill(pass);
  await page.locator('[data-sign-in-go]').click();
}

/** on a page that shows the sign-in form or the window: signs in when the form shows, then waits for the window */
export async function signInPage(page, user = 'admin', pass = 'vigil-admin-pw', { timeout = 20000 } = {}) {
  await page.waitForSelector(`${SIGN_IN}, ${WINDOW}`, { timeout });
  if (await page.locator(SIGN_IN).count()) await sendSignIn(page, user, pass);
  await page.waitForSelector(WINDOW, { timeout });
}
