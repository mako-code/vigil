// What the sign-in page reads before anyone signs in (/auth/info), for a new person's first visit: whether the session
// cookie is https-only (VIGIL_PUBLIC_URL is https), so the page can say that a sign-in over plain http on another
// machine is not kept, instead of leaving the person on the sign-in form with no word (the UX pass for 1.0).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startCore } from './helpers.ts';

const plain = await startCore({});
const https = await startCore({ env: { VIGIL_PUBLIC_URL: 'https://vigil.example.com' } });
after(async () => {
  await plain.stop();
  await https.stop();
});

const info = async (url: string) => (await (await fetch(`${url}/auth/info`)).json()) as { secure_cookie?: boolean };

test('an http address: the cookie is sent over http, and /auth/info says so', async () => {
  assert.equal((await info(plain.url)).secure_cookie, false);
  const r = await fetch(`${plain.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: plain.url },
    body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
  });
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.headers.getSetCookie().join(';'), /;\s*Secure/i);
});

test('an https address: the cookie is https-only, and /auth/info says so before anyone signs in', async () => {
  assert.equal((await info(https.url)).secure_cookie, true);
  const r = await fetch(`${https.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: https.url },
    body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.getSetCookie().join(';'), /;\s*Secure/i);
});
