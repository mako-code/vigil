import fs from 'node:fs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
// Run inside Core. Keep generated credentials in the disposable data directory and out of CI logs.
const base = 'http://127.0.0.1:8460',
  mode = process.argv[2],
  file = '/var/lib/vigil/initial-admin-password',
  marker = '/var/lib/vigil/upgrade-test';
assert(['seed', 'fresh', 'upgraded'].includes(mode));
let cookie = '';
async function call(path, body) {
  const r = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', cookie, origin: base },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(path + ' returned ' + r.status);
  if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  return r.json();
}
assert.equal((await call('/health')).version, process.argv[3]);
if (mode !== 'upgraded') {
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const first = await call('/auth/login', { username: 'admin', password: fs.readFileSync(file, 'utf8').trim() });
  assert.equal(first.change_password, true);
  const password = randomBytes(30).toString('hex');
  await call('/auth/initial-password', { ticket: first.ticket, password });
  assert(!fs.existsSync(file));
  const me = (await call('/auth/me')).user;
  assert(me.admin && me.id);
  if (mode === 'seed') {
    const user = await call('/api/v1/CreateLocalUser', { username: 'upgrade-check', password: randomBytes(32).toString('hex') });
    assert(user.id && user.id !== me.id);
    fs.writeFileSync(marker, JSON.stringify({ password, id: me.id, check: user.id }), { mode: 0o600 });
    console.log('password rotation and sample account created');
    process.exit(0);
  }
} else {
  assert(!fs.existsSync(file));
  const { password, id, check } = JSON.parse(fs.readFileSync(marker));
  await call('/auth/login', { username: 'admin', password });
  const me = (await call('/auth/me')).user;
  assert(me.admin);
  assert.equal(me.id, id);
  assert.equal((await call('/api/v1/FindUser', { user: 'upgrade-check' })).id, check);
  fs.unlinkSync(marker);
  console.log('admin login and account IDs preserved after upgrade');
}
const target = { type: 'Server', params: { server: 'local' } },
  name = 'verify-install';
const api = (fn, data) => call('/api/v1/' + fn, data);
for (let i = 0; i < 20; i++) {
  await api('CreateTerminal', { name, target, command: 'sh', recreate: 'Always' });
  const r = await api('ExecuteTerminal', { target, terminal: name, command: 'echo check-$((40+2))' });
  assert.equal(r.exit_code, 0);
  assert.match(r.output, /check-42/);
  assert.equal((await api('ListTerminals', { target })).filter((t) => t.name === name).length, 1);
}
await api('DeleteTerminal', { target, terminal: name });
assert(!(await api('ListTerminals', { target })).some((t) => t.name === name));
console.log(mode, '20 terminal replacements, execution, listing and deletion passed');
for (const route of [
  '/',
  '/docs/start/first-steps',
  '/docs/shots/sign-in-dark.jpg',
  '/docs/shots/sign-in-light.jpg',
  '/docs/shots/dashboard-light.jpg',
  '/docs/shots/dashboard-dark.jpg',
]) {
  const r = await fetch(base + route, { signal: AbortSignal.timeout(15000) });
  assert(r.ok, route);
  const b = Buffer.from(await r.arrayBuffer());
  if (route.endsWith('.jpg')) assert.equal(b.readUInt16BE(), 0xffd8);
  else if (route !== '/') assert(b.toString().includes('/docs/shots/dashboard-dark.jpg'));
  else assert(b.toString().toLowerCase().includes('<!doctype html>'));
}
console.log('UI, first steps and four screenshots passed');
