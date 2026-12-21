/**
 * `reset-two-step <username>`: the way back for someone locked out of their second step, run on Core's host against
 * its data dir (reset-two-step.ts), beside `reset-password` (operator-settings.test.ts, operator-settings-attacks.test.ts) and of the same
 * standing. Against a real Core, with software authenticators (soft-authenticator.ts):
 *
 *   - with Core running: the account's authenticator app, passkeys, security keys and recovery codes are gone, its
 *     sessions end, its password and API keys stay, a wait from wrong codes is lifted, the password alone signs in;
 *   - an Activity record and an audit event (`auth.two_step.reset`, by the system, on Core's host), with no secret in
 *     either, nor in what the command prints;
 *   - where the security policy asks the person for two-step sign-in, their next sign-in is the enrol-only session,
 *     as after an admin's "Reset two-step sign-in";
 *   - with Core stopped: the same, and Core starts on what it left;
 *   - what it refuses: a name that does not exist, a service user, an option it does not know, a folder with no
 *     database, a data dir it cannot read; an account with nothing to reset is left alone;
 *   - no network path: no API call of that name, none in the OpenAPI document;
 *   - through the `vigil` command, as the image runs it (`docker exec vigil vigil reset-two-step ada`), and
 *     `vigil reset-password --clear-admin-networks` reaches Core's command too.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHostCommand, RUN, startCore, type Vigil } from './helpers.ts';
import { base32Decode, Browser, stepNow, totp } from './fake-oidc.ts';
import { SoftAuthenticator, type SoftKind } from './soft-authenticator.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MAIN = join(ROOT, 'packages/core/src/main.ts');
const CLI = join(ROOT, 'packages/cli/src/main.ts');
const P = `r2s-${RUN}-`;
const scratch = mkdtempSync(join(tmpdir(), 'vigil-r2s-'));
let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
});
after(async () => {
  await v?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

/** the command as an operator runs it on the host: Core's own entry point, against the data dir */
const run = (args: string[], o: { dataDir?: string; script?: string } = {}) =>
  runHostCommand(process.execPath, [o.script ?? MAIN, ...args], {
    // (nothing of this Core's address: the command has no network path, only the folder)
    ...process.env,
    VIGIL_DATA_DIR: o.dataDir ?? v.dataDir,
    VIGIL_URL: '',
    DOCKER_HOST: 'tcp://127.0.0.1:1',
  });
const reset = (args: string, o: { dataDir?: string } = {}) => run(['reset-two-step', ...args.split(' ').filter(Boolean)], o);

const pw = (name: string) => `${name}-password-1`;
async function person(name: string): Promise<Browser> {
  await v.write('CreateLocalUser', { username: name, password: pw(name) });
  const b = new Browser(v.url);
  assert.equal((await b.login(name, pw(name))).status, 200);
  return b;
}
const soft = (kind: SoftKind) => new SoftAuthenticator('127.0.0.1', v.url, kind);
async function addKey(b: Browser, name: string, key: SoftAuthenticator, kind?: 'passkey' | 'security_key') {
  const opts = await b.post('/auth/passkeys/register/options', { password: pw(name), ...(kind ? { kind } : {}) });
  assert.equal(opts.status, 200, JSON.stringify(opts.data));
  const reg = await b.post('/auth/passkeys/register', { name: `${name}'s ${kind ?? 'passkey'}`, response: key.create(opts.data) });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
}
/** turns the authenticator app on: its secret and the recovery codes it gave (the secrets a record must never hold) */
async function addApp(b: Browser, name: string) {
  const enroll = await b.post('/auth/totp/enroll', { password: pw(name) });
  assert.equal(enroll.status, 200, JSON.stringify(enroll.data));
  const on = await b.post('/auth/totp/confirm', { code: totp(base32Decode(enroll.data.secret), stepNow()) });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  return { secret: enroll.data.secret as string, codes: on.data.recovery_codes as string[] };
}
/** the account's row, read from the file as the command reads it */
const stored = (name: string, dataDir = v.dataDir) => {
  const db = new DatabaseSync(join(dataDir, 'vigil.db'), { readOnly: true });
  try {
    const row = db.prepare('SELECT id, password_hash, totp_secret, data FROM users WHERE username = ?').get(name) as
      { id: string; password_hash: string | null; totp_secret: string | null; data: string } | undefined;
    if (!row) return undefined;
    const d = JSON.parse(row.data);
    return {
      id: row.id,
      password: row.password_hash,
      totp_secret: row.totp_secret,
      totp_enabled: !!d.totp_enabled,
      keys: (d.webauthn ?? []).length as number,
      codes: (d.recovery_codes ?? []).length as number,
    };
  } finally {
    db.close();
  }
};
const me = async (b: Browser) => ((await (await b.fetch('/auth/me')).json()) as any).user;

test('reset-two-step: on the host, with Core running: the app, passkeys, security keys and recovery codes go, sessions end, the password signs in alone', async () => {
  const name = `${P}ada`;
  const ada = await person(name);
  const app = await addApp(ada, name);
  await addKey(ada, name, soft('synced'));
  await addKey(ada, name, soft('u2f'), 'security_key');
  await addKey(ada, name, soft('u2f'), 'security_key');
  const key = await ada.call('CreateApiKey', { name: `${P}cli` });
  const withKey = () =>
    fetch(`${v.url}/api/v1/GetVersion`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key.key, 'x-api-secret': key.secret },
      body: '{}',
    });
  // as it stands: a second step is asked for after the password, and the session works
  const before = stored(name)!;
  assert.deepEqual([before.totp_enabled, !!before.totp_secret, before.keys, before.codes], [true, true, 3, 10]);
  const asked = await new Browser(v.url).login(name, pw(name));
  assert.deepEqual(asked.data.second_factor, ['totp', 'passkey']);
  assert.equal((await me(ada)).username, name);
  // (and wrong codes have made the account's second step wait: eight of them)
  const locked = new Browser(v.url);
  let waits = 0;
  for (let i = 0; i < 3 && !waits; i++) {
    const first = await locked.login(name, pw(name));
    for (let j = 0; j < 5; j++) {
      const r = await locked.post('/auth/mfa/totp', { ticket: first.data.ticket, code: '000000' });
      if (r.status === 429) waits++;
      if (r.status !== 401) break;
    }
  }
  assert.ok(waits, 'the second step waits after wrong codes');

  const r = await reset(name);
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    new RegExp(
      `^Two-step sign-in of ${name} is reset: the authenticator app, 1 passkey, 2 security keys and 10 recovery codes removed\\. Their sessions have ended; their password and API keys are unchanged\\.\\nThey sign in with their password alone\\.$`,
      'm',
    ),
  );
  // ---- nothing it printed is a secret: not the app's secret, not a recovery code, not the password
  for (const secret of [app.secret, ...app.codes, pw(name), key.secret])
    assert.ok(!`${r.stdout}${r.stderr}`.includes(secret), 'the command printed a secret');

  // ---- everything for two-step is gone; the password is as it was
  const now = stored(name)!;
  assert.deepEqual([now.totp_enabled, now.totp_secret, now.keys, now.codes], [false, null, 0, 0]);
  assert.equal(now.password, before.password, 'the password is unchanged');
  // ---- their sessions ended, in the running Core too; the API key still works
  assert.equal(await me(ada), null, 'the old session ended');
  assert.equal((await withKey()).status, 200, 'the API key is unchanged');
  // ---- the password alone signs in, at once (the wait from wrong codes is lifted), and nothing asks for a code
  const again = new Browser(v.url);
  const plain = await again.login(name, pw(name));
  assert.equal(plain.status, 200, JSON.stringify(plain.data));
  assert.equal(plain.data.user?.username, name, 'the password alone signs in');
  assert.equal(plain.data.second_factor, undefined);
  // a recovery code from before, or a code from the authenticator it replaced, is worth nothing now
  assert.deepEqual((await again.call('GetUser')).two_step.has, []);
  assert.equal(((await (await again.fetch('/auth/passkeys')).json()) as unknown[]).length, 0);
  // and they can set a second step up again
  await addApp(again, name);
  assert.deepEqual((await again.call('GetUser')).two_step.has, ['totp']);

  // ---- an Activity record, by the system, that says where it was done and what went: never a secret
  const runs = (await v.read<any[]>('ListActivity', { limit: 50 })).filter((x) => x.operation === 'ResetTwoStepFromShell');
  assert.equal(runs.length, 1);
  const one = await v.read('GetRun', { id: runs[0].id });
  assert.match(
    one.logs[0].stdout,
    new RegExp(
      `^Reset the two-step sign-in of ${name} on Core's host \\(as .+\\): removed the authenticator app, 1 passkey, 2 security keys and 10 recovery codes; their sessions ended$`,
    ),
  );
  // ---- and an audit event: who is not known (the system, on Core's host), the account it was done to, a count
  const events = (await v.read<{ events: any[] }>('ListAuditEvents', { actions: ['auth.two_step.reset'], limit: 50 })).events.filter(
    (e) => e.target_name === name,
  );
  assert.equal(events.length, 1);
  const e = events[0];
  assert.deepEqual(
    [e.action, e.outcome, e.actor_type, e.target_type, e.target_id, e.details.reason, e.details.count, e.details.operation, e.run_id],
    ['auth.two_step.reset', 'success', 'system', 'User', now.id, 'shell', 4, 'ResetTwoStepFromShell', runs[0].id],
  );
  for (const text of [JSON.stringify(one), JSON.stringify(e)])
    for (const secret of [app.secret, ...app.codes, pw(name)]) assert.ok(!text.includes(secret), 'a secret is in a record');

  // ---- once more: there is nothing left to reset, nothing changes, and it says so
  const idle = stored(name)!;
  await v.write('ResetUserTwoFactor', { user: name });
  const none = await reset(name);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, new RegExp(`^${name} has no two-step sign-in: .*Nothing was changed\\.$`, 'm'));
  assert.equal((await v.read<any[]>('ListActivity', { limit: 50 })).filter((x) => x.operation === 'ResetTwoStepFromShell').length, 1);
  assert.equal(stored(name)!.password, idle.password);
});

test('reset-two-step: where the security policy asks the person for two-step sign-in, their next sign-in is the screen that sets it up', async () => {
  const name = `${P}bea`;
  const bea = await person(name);
  await addKey(bea, name, soft('u2f'), 'security_key');
  const group = await v.write<{ id: string }>('CreateUserGroup', { name: `${P}crew` });
  await v.write('SetUsersInUserGroup', { user_group: group.id, users: [name] });
  // a key at sign-in, no time left to set one up: the case the command is for (the key is lost, there are no codes)
  await v.write('UpdateSecurityPolicy', {
    policy: { two_step: { required: 'groups', groups: [group.id], grace_days: 0, counts: 'phishing_resistant' } },
  });
  try {
    const locked = await new Browser(v.url).login(name, pw(name));
    assert.deepEqual(locked.data.second_factor, ['passkey'], 'only the key signs in: without it there is no way in');
    assert.equal(stored(name)!.codes, 0, 'and no recovery code: they come with an authenticator app');

    const r = await reset(name);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /1 security key removed\./);
    assert.match(
      r.stdout,
      /They sign in with their password alone\. The security policy asks them for two-step sign-in: their next sign-in opens the screen that sets it up, and nothing else until it is done\.$/m,
    );
    // the password signs in, into the session that may only set a second step up (as after an admin's reset)
    const b = new Browser(v.url);
    const first = await b.login(name, pw(name));
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const who = await me(b);
    assert.deepEqual([who.restricted, who.two_step.missing, who.two_step.counts], ['enroll_two_step', true, 'phishing_resistant']);
    assert.equal((await b.post('/api/v1/GetVersion', {})).status, 403, 'nothing else opens');
    // a new key there, and Vigil opens
    await addKey(b, name, soft('u2f'), 'security_key');
    assert.equal((await me(b)).restricted, undefined);
    assert.equal((await b.post('/api/v1/GetVersion', {})).status, 200);
  } finally {
    await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'off', groups: [], counts: 'any' } } });
  }
});

test('reset-two-step: an account whose passkey was its only way in is told to get a password', async () => {
  const name = `${P}cy`;
  const cy = await person(name);
  await addKey(cy, name, soft('platform'));
  // (as an account that never had a password: the row is changed in the file, with the account signed out)
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.prepare('UPDATE users SET password_hash = NULL WHERE username = ?').run(name);
  db.close();
  const r = await reset(name);
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    new RegExp(`They have no password and the passkey they signed in with is gone: give them one with reset-password ${name}\\.`),
  );
});

test('reset-two-step: what it refuses: a name that does not exist, a service user, an unknown option, a folder with no database or one it cannot read', async () => {
  const name = `${P}dee`;
  const dee = await person(name);
  await addApp(dee, name);
  const unchanged = () => assert.deepEqual([stored(name)!.totp_enabled, stored(name)!.codes], [true, 10]);

  const nobody = await reset(`${P}nobody-here`);
  assert.equal(nobody.status, 1);
  assert.match(nobody.stderr, new RegExp(`^No user ${P}nobody-here in `));
  assert.equal(nobody.stdout, '');
  await v.write('CreateServiceUser', { username: `${P}svc`, description: 'CI' });
  const svc = await reset(`${P}svc`);
  assert.equal(svc.status, 1);
  assert.match(svc.stderr, /is a service user: it signs in with API keys only/);
  // no name, two names, an option it does not know (reset-password's --admin is not its own)
  for (const bad of ['', `${name} ${P}svc`, `${name} --admin`, `${name} --force`]) {
    const r = await reset(bad);
    assert.equal(r.status, 1, `"${bad}"`);
    assert.match(r.stderr, /Usage: node packages\/core\/src\/main\.ts reset-two-step <username> \[--data-dir <dir>\]/);
  }
  const empty = mkdtempSync(join(scratch, 'empty-'));
  const nodb = await reset(name, { dataDir: empty });
  assert.equal(nodb.status, 1);
  assert.match(nodb.stderr, /No Vigil database in/);
  assert.match((await reset(`${name} --data-dir ${empty}`)).stderr, /No Vigil database in/);
  unchanged();

  // a data dir this user cannot read: the command reads nothing and changes nothing
  if (process.getuid?.() !== 0) {
    const closed = mkdtempSync(join(scratch, 'closed-'));
    chmodSync(closed, 0o000);
    try {
      const r = await reset(name, { dataDir: closed });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /cannot read and write|No Vigil database/);
    } finally {
      chmodSync(closed, 0o700);
    }
  }
  unchanged();
  assert.equal((await me(dee)).username, name, 'a refused command ends no session');
});

test('reset-two-step: there is no network way to it', async () => {
  for (const name of ['ResetTwoStepFromShell', 'ResetTwoStep']) {
    const r = await v.fetch(`/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', user: 'admin' }),
    });
    assert.equal(r.status, 404, name);
  }
  const openapi = await fetch(`${v.url}/openapi.json`).then((r) => r.text());
  assert.ok(!openapi.includes('ResetTwoStepFromShell') && !/reset-two-step/i.test(openapi));
});

test('reset-two-step: through the vigil command, as the image runs it; and vigil reset-password passes --clear-admin-networks on', async () => {
  const name = `${P}eve`;
  const eve = await person(name);
  await addApp(eve, name);
  // `vigil reset-two-step <username>` (the image: docker exec -it vigil vigil reset-two-step ada)
  const r = await run(['reset-two-step', name], { script: CLI });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^Two-step sign-in of ${name} is reset: the authenticator app and 10 recovery codes removed\\.`, 'm'));
  assert.deepEqual([stored(name)!.totp_enabled, stored(name)!.codes], [false, 0]);
  assert.equal(await me(eve), null);
  // with --data-dir, and a refusal's exit code comes through
  assert.match((await run(['reset-two-step', name, '--data-dir', v.dataDir], { script: CLI })).stdout, /has no two-step sign-in/);
  const no = await run(['reset-two-step', `${P}nobody-here`], { script: CLI });
  assert.equal(no.status, 1);
  assert.match(no.stderr, /No user/);
  assert.match(
    (await run(['--help'], { script: CLI })).stdout,
    /vigil reset-two-step <username>\s+on Core's host: removes that account's authenticator app/,
  );

  // ---- the way back when the address admins come from changed: `vigil reset-password ada --clear-admin-networks`
  // (docs/site/security/policies.md). The vigil command used to drop the flag, so the networks stayed as they were
  await v.write('UpdateSecurityPolicy', { policy: { networks: { admin_cidrs: ['127.0.0.0/8', '::1/128'] } } });
  try {
    const cleared = await run(['reset-password', name, '--clear-admin-networks'], { script: CLI });
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.match(cleared.stderr, /The security policy's admin networks are empty now/);
    assert.deepEqual((await v.read<any>('GetSecurityPolicy')).policy.networks.admin_cidrs, []);
  } finally {
    await v.write('UpdateSecurityPolicy', { policy: { networks: { admin_cidrs: [] } } });
  }
});

test('reset-two-step: with Core stopped, against its data dir; Core starts on what it left', async () => {
  // (kept: its data dir stays when it stops, for the command to run against the folder alone)
  const other = await startCore({ keep: true, env: { VIGIL_LOCAL_AGENT: 'false' } });
  const name = `${P}fay`;
  let dataDir = '';
  try {
    await other.write('CreateLocalUser', { username: name, password: pw(name) });
    const b = new Browser(other.url);
    assert.equal((await b.login(name, pw(name))).status, 200);
    const opts = await b.post('/auth/passkeys/register/options', { password: pw(name), kind: 'security_key' });
    const key = new SoftAuthenticator('127.0.0.1', other.url, 'u2f');
    assert.equal((await b.post('/auth/passkeys/register', { name: 'Lost key', response: key.create(opts.data) })).status, 200);
    dataDir = other.dataDir;
    assert.equal(stored(name, dataDir)!.keys, 1);
  } finally {
    await other.stop();
  }
  try {
    const r = await reset(name, { dataDir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /1 security key removed\./);
    assert.deepEqual([stored(name, dataDir)!.keys, stored(name, dataDir)!.totp_enabled], [0, false]);
    // the record is in the file for the Core that starts next
    const db = new DatabaseSync(join(dataDir, 'vigil.db'), { readOnly: true });
    const runs = db.prepare("SELECT COUNT(*) AS n FROM runs WHERE operation = 'ResetTwoStepFromShell'").get() as { n: number };
    db.close();
    assert.equal(runs.n, 1);
    // Core starts on what the command left: the password alone signs in, and Activity and the audit log hold the reset
    const again = await startCore({ dataDir, env: { VIGIL_LOCAL_AGENT: 'false' } });
    try {
      const b = new Browser(again.url);
      const plain = await b.login(name, pw(name));
      assert.equal(plain.data.user?.username, name, JSON.stringify(plain.data));
      assert.equal(
        (await again.read<any[]>('ListActivity', { limit: 20 })).filter((x) => x.operation === 'ResetTwoStepFromShell').length,
        1,
      );
      const events = (await again.read<{ events: any[] }>('ListAuditEvents', { actions: ['auth.two_step.reset'], limit: 20 })).events;
      assert.deepEqual(
        events.map((e) => [e.target_name, e.actor_type, e.details.reason]),
        [[name, 'system', 'shell']],
      );
      // (the audit log's chain holds with an event written while Core was stopped)
      assert.equal((await again.read<{ ok: boolean }>('VerifyAuditChain', {})).ok, true);
    } finally {
      await again.stop();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
