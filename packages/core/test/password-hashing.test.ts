/**
 * (the rest): passwords are hashed and checked off Core's one thread.
 *
 *   - a hash made before the move (`scryptSync`, the same parameters and stored form) verifies unchanged, and a hash
 *     made now is one the old code would have accepted;
 *   - checks run on Node's thread pool, two at once: while eight run, Core's thread stays free (measured here as the
 *     longest gap between two timer ticks), and a running Core answers an unrelated request while sign-ins are checked;
 *   - past the line that may wait, a check is refused instead of queued;
 *   - tries sent together are still held to the policy's count (the wait is asked again after the check).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync, timingSafeEqual } from 'node:crypto';
import { hashLoad, hashPassword, verifyPassword } from '../src/users.ts';
import { startCore, type Vigil } from './helpers.ts';
import { storedHash } from './stored-hash.ts';

const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
/** how long one hash holds a thread on this machine, now (the tests below measure against it, so load does not matter) */
function oneHashMs(): number {
  const t0 = performance.now();
  scryptSync('how-long-does-one-take', Buffer.alloc(16), 32, SCRYPT);
  return performance.now() - t0;
}

let v: Vigil | undefined;
after(async () => {
  await v?.stop();
});

test('a hash stored before hashing moved off Core’s thread still verifies, and a new hash has the same form', async () => {
  // made by the old code path, with a salt of its own
  const old = storedHash('correct horse battery staple');
  assert.match(old, /^scrypt\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/);
  assert.equal(await verifyPassword('correct horse battery staple', old), true);
  assert.equal(await verifyPassword('correct horse battery stapler', old), false);
  // a fixed vector: this exact stored text has always meant this password
  const fixed = storedHash('ada-password-1', Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'));
  assert.equal(fixed.split('$')[1], 'AAECAwQFBgcICQoLDA0ODw==');
  assert.equal(await verifyPassword('ada-password-1', fixed), true);
  // and the other way: what Core stores now is what the old check accepts
  const made = await hashPassword('a new password 1');
  const [scheme, salt, hash] = made.split('$');
  assert.equal(scheme, 'scrypt');
  assert.equal(Buffer.from(salt, 'base64').length, 16);
  assert.equal(Buffer.from(hash, 'base64').length, 32);
  assert.ok(timingSafeEqual(Buffer.from(hash, 'base64'), scryptSync('a new password 1', Buffer.from(salt, 'base64'), 32, SCRYPT)));
  // nothing stored, or a row that is no hash of Core's: checked against nothing, at the same cost, and refused
  assert.equal(await verifyPassword('anything', null), false);
  assert.equal(await verifyPassword('anything', 'plain:anything'), false);
});

test('eight checks at once leave Core’s thread free, run two at a time, and a flood past the line is refused', async () => {
  const one = oneHashMs();
  const hash = storedHash('loop-password-1');
  // the longest time Core's thread was not free while the checks ran: a timer that should tick every 2 ms
  let longest = 0;
  let last = performance.now();
  const tick = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 2);
  let most = 0;
  const watch = setInterval(() => (most = Math.max(most, hashLoad().running)), 1);
  const t0 = performance.now();
  const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => verifyPassword(i % 2 ? 'loop-password-1' : 'wrong', hash)));
  const took = performance.now() - t0;
  clearInterval(tick);
  clearInterval(watch);
  assert.deepEqual(answers, [false, true, false, true, false, true, false, true]);
  // on Core's thread the eight would have held it for eight hashes in a row
  assert.ok(longest < one * 3, `Core's thread was held for ${longest.toFixed(0)} ms (one hash takes ${one.toFixed(0)} ms)`);
  assert.ok(most <= 2, `${most} hashes ran at once`);
  assert.ok(took > one * 2, `eight checks took ${took.toFixed(0)} ms: they did not wait for one of two places`);
  assert.deepEqual(hashLoad(), { running: 0, waiting: 0 });

  // a flood: two run, sixty-four wait, the rest are refused at once (503) and cost nothing
  const flood = Array.from({ length: 80 }, () =>
    verifyPassword('wrong', hash).then(
      () => 'checked',
      (e: { status?: number; code?: string }) => `${e.status} ${e.code}`,
    ),
  );
  assert.deepEqual(hashLoad(), { running: 2, waiting: 64 });
  const out = await Promise.all(flood);
  assert.equal(out.filter((x) => x === 'checked').length, 66);
  assert.equal(out.filter((x) => x === '503 err.authRoutes.tooManyPasswordChecksAtOnce').length, 14);
  assert.deepEqual(hashLoad(), { running: 0, waiting: 0 });
});

test('a running Core answers an unrelated request while sign-ins are being checked, and tries sent together stay counted', async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
  const one = oneHashMs();
  const login = (username: string, password: string) =>
    fetch(`${v!.url}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  // twelve sign-ins for twelve names nobody has (each is checked at full cost, so the answer's time names no account)
  const signIns = Promise.all(Array.from({ length: 12 }, (_, i) => login(`nobody-${i}`, 'a-wrong-password')));
  // meanwhile: an unrelated read, asked for over and over; its slowest answer
  let slowest = 0;
  let asked = 0;
  let done = false;
  void signIns.then(() => (done = true));
  while (!done) {
    const t0 = performance.now();
    const r: { version: string } = await v.read('GetVersion');
    slowest = Math.max(slowest, performance.now() - t0);
    assert.ok(r.version);
    asked++;
    await new Promise((wake) => setTimeout(wake, 5));
  }
  const statuses = (await signIns).map((r) => r.status);
  assert.deepEqual(statuses, Array(12).fill(401));
  assert.ok(asked >= 3, `the read was answered ${asked} times while twelve sign-ins were checked`);
  // twelve hashes on Core's thread would hold a request for up to twelve hashes; off it, a read waits for none
  assert.ok(slowest < one * 4, `the slowest read took ${slowest.toFixed(0)} ms (one hash takes ${one.toFixed(0)} ms)`);

  // tries sent together: the policy's count is five wrong tries from one address at one account. Twenty at once are
  // twenty guesses only if each is checked on its own: the wait is asked again after the check, so five are told the
  // password is wrong and the rest that the account waits, the right password among them
  await v.as('ada', 'ada-password-1');
  await v.write('UpdateUserCreateRights', { user: 'ada', enabled: true });
  const burst = await Promise.all([
    ...Array.from({ length: 19 }, () => login('ada', 'not-her-password')),
    // sent last, so it is checked after wrong ones: by then the account waits
    new Promise<Response>((resolve) => setTimeout(() => resolve(login('ada', 'ada-password-1')), 30)),
  ]);
  const said = burst.map((r) => r.status);
  assert.equal(said.filter((s) => s === 401).length, 5, `wrong tries that were counted: ${said.join(' ')}`);
  assert.equal(said.filter((s) => s === 429).length, 15, said.join(' '));
  assert.equal(burst[19].status, 429, 'the right password, sent with the burst, is not a sixth guess');
});
