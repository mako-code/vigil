/**
 * Security keys beside passkeys, against a real Core, with software authenticators (soft-authenticator.ts: a hardware
 * key with no PIN, a device's own key, a synced passkey). No hardware, no browser (that is e2e/security-keys.mjs).
 *
 *   - "Add a security key" asks the browser for a hardware key and for nothing stored on it; what the authenticator
 *     said is kept (its kind, whether it stays on one device) and shown; it is a second step, never a sign-in alone;
 *   - a touch of one of the account's own keys is a proof wherever Vigil asks one: bound to the person and the
 *     purpose, good once, counted when wrong;
 *   - the security policy says what counts as two-step for the people it names: any second step, a passkey or
 *     security key, or a key bound to one device. The enrol-only session, an API key's refusal, the users list and the
 *     policy's preview follow one rule;
 *   - break-glass (and the super admin handover, by the same function) asks for everything the account has: the
 *     password and a second step together, never a recovery code, and the key where the policy asks for it.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { meetsTwoStep } from '@vigil/shared';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { base32Decode, Browser, stepNow, totp } from './fake-oidc.ts';
import { SoftAuthenticator, type SoftKind } from './soft-authenticator.ts';

const P = `sk-${RUN}-`;
let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
});
after(async () => {
  await v?.stop();
});

/** A person with a password, signed in. */
async function person(name: string): Promise<Browser> {
  await v.write('CreateLocalUser', { username: name, password: `${name}-password-1` });
  const b = new Browser(v.url);
  assert.equal((await b.login(name, `${name}-password-1`)).status, 200);
  return b;
}
const soft = (kind: SoftKind) => new SoftAuthenticator('127.0.0.1', v.url, kind);
/** Adds a credential as `kind`, proven with the password: what Core answered. */
async function add(b: Browser, name: string, key: SoftAuthenticator, kind?: 'passkey' | 'security_key') {
  const opts = await b.post('/auth/passkeys/register/options', { password: `${name}-password-1`, ...(kind ? { kind } : {}) });
  assert.equal(opts.status, 200, JSON.stringify(opts.data));
  const reg = await b.post('/auth/passkeys/register', { name: `${name}'s ${kind ?? 'passkey'}`, response: key.create(opts.data) });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  return { options: opts.data, made: reg.data };
}
const audit = async (actions: string[], who: string) =>
  (await v.read<{ events: any[] }>('ListAuditEvents', { actions, limit: 100 })).events.filter((e) => e.target_name === who);

test('a security key is asked for as a hardware key with nothing stored on it, recorded as what it is, and is a second step only', async () => {
  const name = `${P}kim`;
  const kim = await person(name);
  // what the browser is asked for: a passkey as before; a security key as a roaming key, no stored credential, no PIN
  const asPasskey = (await kim.post('/auth/passkeys/register/options', { password: `${name}-password-1` })).data;
  assert.deepEqual(asPasskey.authenticatorSelection, {
    residentKey: 'preferred',
    userVerification: 'preferred',
    requireResidentKey: false,
  });
  assert.deepEqual(asPasskey.hints ?? [], [], 'a passkey is offered on this device or a phone: no hint for a hardware key');
  const bad = await kim.post('/auth/passkeys/register/options', { password: `${name}-password-1`, kind: 'yubikey' });
  assert.deepEqual([bad.status, bad.data.code], [400, 'err.authExtra.passkeyOrSecurityKey']);

  const key = soft('u2f');
  const { options, made } = await add(kim, name, key, 'security_key');
  assert.deepEqual(options.authenticatorSelection, {
    authenticatorAttachment: 'cross-platform',
    residentKey: 'discouraged',
    userVerification: 'discouraged',
    requireResidentKey: false,
  });
  assert.deepEqual(options.hints, ['security-key']);
  assert.equal(options.attestation, 'none');
  assert.deepEqual([made.kind, made.device_type], ['security_key', 'singleDevice']);
  // and a passkey on the same account: a synced one
  const phone = soft('synced');
  assert.deepEqual((await add(kim, name, phone)).made.kind, 'passkey');

  // the list says what each is, in facts the page words: its kind, and whether it stays on one device
  const list = (await (await kim.fetch('/auth/passkeys')).json()) as any[];
  assert.deepEqual(
    list.map((k) => [k.name, k.kind, k.device_type, k.backed_up, k.transports]),
    [
      [`${name}'s security_key`, 'security_key', 'singleDevice', false, ['usb']],
      [`${name}'s passkey`, 'passkey', 'multiDevice', true, ['internal', 'hybrid']],
    ],
  );
  // stored with what the authenticator said (its model's id too), never asked for again
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  const stored = JSON.parse((db.prepare('SELECT data FROM users WHERE username = ?').get(name) as { data: string }).data).webauthn;
  db.close();
  assert.deepEqual(
    stored.map((w: any) => [w.kind, w.device_type, w.backed_up, typeof w.aaguid]),
    [
      ['security_key', 'singleDevice', false, 'string'],
      ['passkey', 'multiDevice', true, 'string'],
    ],
  );
  // the audit log says which kind was added
  assert.deepEqual((await audit(['auth.passkey.added'], name)).map((e) => e.details.kind).sort(), ['passkey', 'security_key']);

  // ---- the second step after the password: a touch of the key (no PIN, so the person is present, not verified)
  const b = new Browser(v.url);
  const first = await b.login(name, `${name}-password-1`);
  assert.deepEqual(first.data.second_factor, ['passkey']);
  const ask = await b.post('/auth/mfa/passkey/options', { ticket: first.data.ticket });
  assert.equal(ask.data.allowCredentials.length, 2, 'the second step names both credentials, so one not stored on its key works');
  const second = await b.post('/auth/mfa/passkey', { ticket: first.data.ticket, response: key.get(ask.data) });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.user.username, name);

  // ---- never a sign-in on its own, whatever the key can do: one that verified its person is still a second step
  const alone = new Browser(v.url);
  const lo = await alone.post('/auth/passkey/options');
  const forced = Object.assign(soft('platform'), { credId: key.credId, keys: key.keys, count: key.count + 10, userHandle: key.userHandle });
  const no = await alone.post('/auth/passkey/login', { response: forced.get(lo.data, { withHandle: true }) });
  assert.deepEqual([no.status, no.data.code], [401, 'err.authExtra.aSecurityKeyIsASecondStep']);
  assert.equal(alone.jar.has('vigil_session'), false);
  // the passkey signs in alone, as before
  const lo2 = await alone.post('/auth/passkey/options');
  assert.equal((await alone.post('/auth/passkey/login', { response: phone.get(lo2.data, { withHandle: true }) })).status, 200);
  // an admin sees both as what they are: the passkey is a way in, the security key a second step
  const seen = (await v.read<any[]>('ListUsers')).find((u) => u.username === name);
  assert.deepEqual([seen.logins, seen.two_factor, seen.two_step_ok], [['Local', 'Passkey'], ['passkey', 'security_key'], true]);

  // ---- removing: the security key is never "your only way in"; the audit log says which kind went
  assert.equal((await kim.post('/auth/passkeys/delete', { id: list[1].id, password: `${name}-password-1` })).status, 200);
  assert.equal((await kim.post('/auth/passkeys/delete', { id: list[0].id, password: `${name}-password-1` })).status, 200);
  assert.deepEqual((await audit(['auth.passkey.removed'], name)).map((e) => e.details.kind).sort(), ['passkey', 'security_key']);

  // ---- an admin's "Reset two-step sign-in" takes security keys too
  await add(kim, name, soft('u2f'), 'security_key');
  assert.equal(((await (await kim.fetch('/auth/passkeys')).json()) as any[]).length, 1);
  await v.write('ResetUserTwoFactor', { user: name });
  const after = new Browser(v.url);
  const plain = await after.login(name, `${name}-password-1`);
  assert.equal(plain.data.user?.username, name, 'the password alone signs in again');
  assert.equal(((await (await after.fetch('/auth/passkeys')).json()) as any[]).length, 0);
});

test('a touch of one of the account’s own keys is a proof: its own challenge, once, for that purpose, and counted when wrong', async () => {
  const name = `${P}lea`;
  const lea = await person(name);
  const key = soft('u2f');
  await add(lea, name, key, 'security_key');
  // (the browser that added it carries on in a new session)
  const proof = async () => (await lea.post('/auth/proof/options')).data;
  const opts = await proof();
  assert.deepEqual([opts.userVerification, opts.allowCredentials.length], ['discouraged', 1]);

  // a change that asks for a proof takes the touch in place of the password
  const none = await lea.post('/auth/totp/enroll', {});
  assert.deepEqual([none.status, none.data.code], [403, 'err.authExtra.thatPasswordIsNotRight']);
  const touched = key.get(opts);
  const ok = await lea.post('/auth/totp/enroll', { assertion: touched });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  // the same answer again proves nothing: its challenge is spent
  const again = await lea.post('/auth/totp/enroll', { assertion: touched });
  assert.deepEqual([again.status, again.data.code], [403, 'err.authExtra.thatKeyDidNotProveIt']);
  // an answer to a challenge made for another purpose (the second step of a sign-in) is no proof
  const b = new Browser(v.url);
  const first = await b.login(name, `${name}-password-1`);
  const mfa = (await b.post('/auth/mfa/passkey/options', { ticket: first.data.ticket })).data;
  const cross = await lea.post('/auth/totp/enroll', { assertion: key.get(mfa) });
  assert.deepEqual([cross.status, cross.data.code], [403, 'err.authExtra.thatKeyDidNotProveIt']);
  // someone else's key answering lea's challenge, and lea's challenge answered for someone else
  const mo = await person(`${P}mo`);
  const moKey = soft('u2f');
  await add(mo, `${P}mo`, moKey, 'security_key');
  const stranger = await lea.post('/auth/totp/enroll', { assertion: moKey.get({ ...(await proof()), allowCredentials: [] }) });
  assert.equal(stranger.status, 403);
  const borrowed = await mo.post('/auth/totp/enroll', { assertion: key.get(await proof()) });
  assert.equal(borrowed.status, 403);
  // an account with no key is offered no challenge
  const ned = await person(`${P}ned`);
  assert.equal((await ned.post('/auth/proof/options')).status, 400);

  // removing the key is proven with the key itself
  const id = ((await (await lea.fetch('/auth/passkeys')).json()) as any[])[0].id;
  // wrong touches count like wrong codes: the account's second step waits after eight (three were wrong above: the
  // spent answer, the answer for another purpose, the stranger's key), so five more and the next is told to wait
  let refused = 0;
  let last = { status: 0, data: {} as any };
  for (let i = 0; i < 12; i++) {
    last = await lea.post('/auth/passkeys/delete', {
      id,
      assertion: key.get({ ...(await proof()), challenge: 'bm90LXRoZS1jaGFsbGVuZ2U' }),
    });
    if (last.status !== 403) break;
    refused++;
  }
  assert.deepEqual([refused, last.status, last.data.code], [5, 429, 'err.authExtra.tooManyWrongCodesTryAgain']);
  // while it waits, no new challenge is handed out either
  assert.equal((await lea.post('/auth/proof/options')).status, 429);
  await v.write('UnlockUser', { user: name });
  assert.equal((await lea.post('/auth/passkeys/delete', { id, assertion: key.get(await proof()) })).status, 200);

  // ---- an admin restores Core's database with a touch in place of the password (the proof an execution asks for)
  // (a second admin: adding a key ends an account's other sessions, and the first admin's is this file's own)
  const root = `${P}root`;
  const admin = await person(root);
  await v.write('UpdateUserAdmin', { user: root, admin: true });
  const adminKey = soft('platform');
  const o = await admin.post('/auth/passkeys/register/options', { password: `${root}-password-1` });
  assert.equal((await admin.post('/auth/passkeys/register', { name: 'Admin laptop', response: adminKey.create(o.data) })).status, 200);
  const backup = await v.run('BackupCoreDatabase', {});
  assert.ok(backup.success, v.logsOf(backup));
  const file = (await v.read<{ file: string }[]>('ListCoreBackups'))[0].file;
  const bare = await admin.post('/api/v1/RestoreCoreDatabase', { file });
  assert.deepEqual([bare.status, bare.data.code], [403, 'err.authExtra.proofWanted']);
  const staged = await admin.post('/api/v1/RestoreCoreDatabase', {
    file,
    assertion: adminKey.get((await admin.post('/auth/proof/options')).data),
  });
  assert.equal(staged.status, 200, JSON.stringify(staged.data));
  // (taken back: this Core goes on as it is)
  for (let i = 0; i < 50; i++) {
    if ((await admin.call('GetRun', { id: staged.data.id })).status === 'Complete') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await admin.call('CancelRestoreCoreDatabase', {});
});

test('what counts as two-step is the policy’s choice, and the enrol screen, API keys, the users list and the preview follow one rule', async () => {
  // the rule itself (shared: Core and the policy page ask the same function)
  const has = (o: object) => o as Parameters<typeof meetsTwoStep>[0];
  const app = has({ totp_enabled: true, passkeys: [] });
  const synced = has({ passkeys: [{ device_type: 'multiDevice' }] });
  const bound = has({ passkeys: [{ device_type: 'singleDevice' }] });
  const unknown = has({ passkeys: [{}] });
  const nothing = has({ passkeys: [] });
  assert.deepEqual(
    (['any', 'phishing_resistant', 'device_bound'] as const).map((c) =>
      [app, synced, bound, unknown, nothing].map((u) => meetsTwoStep(u, c)),
    ),
    [
      [true, true, true, true, false],
      [false, true, true, true, false],
      [false, false, true, false, false],
    ],
  );

  // five people in the group the policy names: an authenticator app, a synced passkey, a security key, a passkey from
  // before bindings were kept, and nothing
  const names = { app: `${P}ann`, synced: `${P}bob`, key: `${P}cy`, old: `${P}eve`, none: `${P}dee` };
  const of: Record<keyof typeof names, Browser> = {} as never;
  for (const [k, n] of Object.entries(names) as [keyof typeof names, string][]) of[k] = await person(n);
  const enroll = await of.app.post('/auth/totp/enroll', { password: `${names.app}-password-1` });
  assert.equal((await of.app.post('/auth/totp/confirm', { code: totp(base32Decode(enroll.data.secret), stepNow()) })).status, 200);
  await add(of.synced, names.synced, soft('synced'));
  await add(of.key, names.key, soft('u2f'), 'security_key');
  await add(of.old, names.old, soft('platform'));
  // (eve's passkey as a row from before this release: no kind, no binding)
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  const row = db.prepare('SELECT id, data FROM users WHERE username = ?').get(names.old) as { id: string; data: string };
  const d = JSON.parse(row.data);
  d.webauthn = d.webauthn.map(({ kind: _k, device_type: _d, backed_up: _b, aaguid: _a, ...rest }: any) => rest);
  db.prepare('UPDATE users SET data = ? WHERE id = ?').run(JSON.stringify(d), row.id);
  db.close();
  // each has an API key of their own
  const keys: Record<string, { key: string; secret: string }> = {};
  for (const [k, b] of Object.entries(of)) keys[k] = await b.call('CreateApiKey', { name: `${k}-cli` });

  const group = await v.write<{ id: string }>('CreateUserGroup', { name: `${P}crew` });
  await v.write('SetUsersInUserGroup', { user_group: group.id, users: Object.values(names) });
  const policy = (counts?: string) =>
    v.write('UpdateSecurityPolicy', {
      policy: { two_step: { required: 'groups', groups: [group.id], grace_days: 0, ...(counts ? { counts } : {}) } },
    });
  /** who may only set up two-step now (their session is told so), and whose API key is refused */
  const state = async () => {
    const out: Record<string, string> = {};
    for (const [k, b] of Object.entries(of)) {
      const me = ((await (await b.fetch('/auth/me')).json()) as any).user;
      const api = await fetch(`${v.url}/api/v1/GetVersion`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': keys[k]!.key, 'x-api-secret': keys[k]!.secret },
        body: '{}',
      });
      const call = await b.post('/api/v1/GetVersion', {});
      // one word for each person: in, or asked to enrol (and then all three doors agree)
      const asked = me.restricted === 'enroll_two_step';
      assert.equal(api.status, asked ? 401 : 200, `${k}: API key`);
      assert.equal(call.status, asked ? 403 : 200, `${k}: session`);
      out[k] = asked ? `enrol:${me.two_step.counts}` : 'in';
    }
    return out;
  };
  const listed = async () =>
    Object.fromEntries(
      (await v.read<any[]>('ListUsers'))
        .filter((u) => Object.values(names).includes(u.username))
        .map((u) => [Object.entries(names).find(([, n]) => n === u.username)![0], u.two_step_ok]),
    );

  // ---- nothing asked: everyone works, and a second step of any kind reads as on
  assert.deepEqual(await state(), { app: 'in', synced: 'in', key: 'in', old: 'in', none: 'in' });
  assert.deepEqual(await listed(), { app: true, synced: true, key: true, old: true, none: false });

  // ---- any second step (what the policy asked before this choice existed, and still does unless it says more)
  const saved = await policy();
  assert.equal((saved as any).policy.two_step.counts, 'any');
  assert.deepEqual(await state(), { app: 'in', synced: 'in', key: 'in', old: 'in', none: 'enrol:any' });

  // the preview says, before anything is saved, how many of the people named have what each choice asks for
  const pre = await v.read<any>('PreviewSecurityPolicy', { policy: { two_step: { counts: 'device_bound' } } });
  assert.deepEqual([pre.two_step.covered, pre.two_step.meets], [5, { any: 4, phishing_resistant: 3, device_bound: 1 }]);
  assert.deepEqual(pre.two_step.must_enrol.map((u: any) => u.username).sort(), [names.app, names.synced, names.none, names.old].sort());
  assert.ok(pre.changes.some((c: string) => c === 'two_step.counts: any → device_bound'));

  // ---- a passkey or a security key: the authenticator app alone no longer counts
  await policy('phishing_resistant');
  assert.deepEqual(await state(), {
    app: 'enrol:phishing_resistant',
    synced: 'in',
    key: 'in',
    old: 'in',
    none: 'enrol:phishing_resistant',
  });
  assert.deepEqual(await listed(), { app: false, synced: true, key: true, old: true, none: false });

  // ---- a key bound to one device: a synced passkey does not count, nor one whose binding was never recorded
  await policy('device_bound');
  assert.deepEqual(await state(), {
    app: 'enrol:device_bound',
    synced: 'enrol:device_bound',
    key: 'in',
    old: 'enrol:device_bound',
    none: 'enrol:device_bound',
  });
  assert.deepEqual(await listed(), { app: false, synced: false, key: true, old: false, none: false });
  // someone asked to enrol adds a security key from the enrol-only session, and is in at once
  const fix = soft('u2f');
  const o = await of.synced.post('/auth/passkeys/register/options', { password: `${names.synced}-password-1`, kind: 'security_key' });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.equal((await of.synced.post('/auth/passkeys/register', { name: 'Desk key', response: fix.create(o.data) })).status, 200);
  assert.equal((await state()).synced, 'in');

  // ---- back to any second step: everyone who had one is in again, nobody had to add anything
  await policy('any');
  assert.deepEqual(await state(), { app: 'in', synced: 'in', key: 'in', old: 'in', none: 'enrol:any' });
  await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'off' } } });
  assert.deepEqual(await state(), { app: 'in', synced: 'in', key: 'in', old: 'in', none: 'in' });
  // a choice Core does not know is refused
  await assert.rejects(policy('hardware'), /400/);
});

test('what counts is held at sign-in: where the policy asks someone for their key and they have one, a code from an app is no second step', async () => {
  const names = { both: `${P}fay`, app: `${P}gus`, two: `${P}hal`, synced: `${P}ivy` };
  const of: Record<keyof typeof names, Browser> = {} as never;
  for (const [k, n] of Object.entries(names) as [keyof typeof names, string][]) of[k] = await person(n);
  const pw = (k: keyof typeof names) => `${names[k]}-password-1`;
  /** an authenticator app turned on: its key and the recovery codes it gave (the setup's code is one step back, so two
   * sign-ins can follow it within the same half minute: a code is good once, and only a newer one after it) */
  const app = async (k: keyof typeof names) => {
    const e = await of[k].post('/auth/totp/enroll', { password: pw(k) });
    const on = await of[k].post('/auth/totp/confirm', { code: totp(base32Decode(e.data.secret), stepNow() - 1) });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    return { secret: base32Decode(e.data.secret), codes: on.data.recovery_codes as string[] };
  };
  // fay: an app and a security key. gus: an app only. hal: a synced passkey and a passkey that stays on its device.
  // ivy: a synced passkey only.
  const fay = await app('both');
  const fayKey = soft('u2f');
  await add(of.both, names.both, fayKey, 'security_key');
  const gus = await app('app');
  const halSynced = soft('synced');
  const halBound = soft('platform');
  await add(of.two, names.two, halSynced);
  await add(of.two, names.two, halBound);
  const ivySynced = soft('synced');
  await add(of.synced, names.synced, ivySynced);

  const group = await v.write<{ id: string }>('CreateUserGroup', { name: `${P}keyed` });
  await v.write('SetUsersInUserGroup', { user_group: group.id, users: Object.values(names) });
  const policy = (counts: string) =>
    v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'groups', groups: [group.id], grace_days: 0, counts } } });
  /** the first step: the password. What the page is told it may offer, and the ticket */
  const first = async (k: keyof typeof names) => {
    const b = new Browser(v.url);
    const r = await b.login(names[k], pw(k));
    return { b, ways: r.data.second_factor as string[], ticket: r.data.ticket as string };
  };
  const withKey = async (s: { b: Browser; ticket: string }, key: SoftAuthenticator) => {
    const o = await s.b.post('/auth/mfa/passkey/options', { ticket: s.ticket });
    return {
      offered: (o.data.allowCredentials ?? []).length as number,
      r: await s.b.post('/auth/mfa/passkey', { ticket: s.ticket, response: key.get(o.data) }),
    };
  };
  const restricted = async (b: Browser) => ((await (await b.fetch('/auth/me')).json()) as any).user?.restricted ?? '';

  // ---- any second step: the app's code signs fay in, as it always did
  await policy('any');
  let s = await first('both');
  assert.deepEqual(s.ways, ['totp', 'passkey']);
  assert.equal((await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: totp(fay.secret, stepNow()) })).status, 200);

  // the preview says, before a stronger choice is saved, who will need their key at sign-in from then on
  const pre = await v.read<any>('PreviewSecurityPolicy', { policy: { two_step: { counts: 'phishing_resistant' } } });
  assert.deepEqual([pre.two_step.covered, pre.two_step.key_at_sign_in, pre.two_step.code_refused], [4, 3, 1]);
  const preBound = await v.read<any>('PreviewSecurityPolicy', { policy: { two_step: { counts: 'device_bound' } } });
  assert.deepEqual([preBound.two_step.key_at_sign_in, preBound.two_step.code_refused], [2, 1]);
  const preAny = await v.read<any>('PreviewSecurityPolicy', { policy: { two_step: { counts: 'any' } } });
  assert.deepEqual([preAny.two_step.key_at_sign_in, preAny.two_step.code_refused], [0, 0]);

  // ---- a passkey or a security key
  await policy('phishing_resistant');
  // fay has a key: the page is offered the key and a recovery code, never the code field
  s = await first('both');
  assert.deepEqual(s.ways, ['passkey', 'recovery_code']);
  // a right code from her app is refused all the same (a phished one would be as right), with words that say why
  const code = await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: totp(fay.secret, stepNow() + 1) });
  assert.deepEqual([code.status, code.data.code], [403, 'err.authExtra.policyAsksForYourKey']);
  assert.match(code.data.error, /asks for your passkey or security key when you sign in.*a recovery code works/);
  assert.equal(s.b.jar.has('vigil_session'), false);
  // the refusal spent nothing and counted against nobody: the same sign-in goes on with the key
  const keyed = await withKey(s, fayKey);
  assert.deepEqual([keyed.offered, keyed.r.status], [1, 200]);
  assert.equal(await restricted(s.b), '');
  // a recovery code always works: once, and a wrong one is a wrong try as before
  s = await first('both');
  assert.equal((await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: 'aaaaa-bbbbb' })).status, 401);
  const rec = await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: fay.codes[0] });
  assert.equal(rec.status, 200, JSON.stringify(rec.data));
  s = await first('both');
  assert.equal((await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: fay.codes[0] })).status, 401, 'a recovery code works once');
  // the audit log: the refused code as denied by the policy, the recovery code as the second step it was
  const failed = await audit(['auth.second_factor.failed'], names.both);
  assert.ok(
    failed.some(
      (e) => e.outcome === 'denied' && e.reason_code === 'err.authExtra.policyAsksForYourKey' && e.details.policy === 'phishing_resistant',
    ),
    JSON.stringify(failed.map((e) => [e.outcome, e.reason_code, e.details])),
  );
  assert.ok(
    failed.some((e) => e.outcome === 'failure' && e.details.second_factor === 'totp'),
    'the wrong recovery code is a failed second step',
  );
  assert.ok((await audit(['auth.sign_in.succeeded'], names.both)).some((e) => e.details.second_factor === 'recovery_code'));

  // gus has no key yet: nothing locks him out. He signs in with his app as before, and is sent to set a key up
  s = await first('app');
  assert.deepEqual(s.ways, ['totp']);
  assert.equal((await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: totp(gus.secret, stepNow()) })).status, 200);
  assert.equal(await restricted(s.b), 'enroll_two_step');
  // hal and ivy have passkeys, and any passkey counts here: both of hal's are offered, the synced one signs in
  s = await first('two');
  assert.deepEqual(s.ways, ['passkey']);
  const any2 = await withKey(s, halSynced);
  assert.deepEqual([any2.offered, any2.r.status], [2, 200]);

  // ---- a key bound to one device
  await policy('device_bound');
  // fay's security key stays on its device: her app's code is refused with the words for this choice
  s = await first('both');
  const code2 = await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: '123 456' });
  assert.deepEqual([code2.status, code2.data.code], [403, 'err.authExtra.policyAsksForYourDeviceKey']);
  assert.equal((await withKey(s, fayKey)).r.status, 200);
  // hal has a passkey that stays on its device: only that one is offered, and the synced one is refused if sent
  s = await first('two');
  const o = await s.b.post('/auth/mfa/passkey/options', { ticket: s.ticket });
  assert.equal(o.data.allowCredentials.length, 1, 'only the credential that counts is offered');
  const syncedTry = await s.b.post('/auth/mfa/passkey', { ticket: s.ticket, response: halSynced.get({ ...o.data, allowCredentials: [] }) });
  assert.deepEqual([syncedTry.status, syncedTry.data.code], [403, 'err.authExtra.policyAsksNotASyncedPasskey']);
  assert.equal((await withKey(s, halBound)).r.status, 200);
  // a passkey's own sign-in follows the same rule: hal's synced passkey alone does not sign him in, the bound one does
  const alone = new Browser(v.url);
  const lo = await alone.post('/auth/passkey/options');
  const noAlone = await alone.post('/auth/passkey/login', { response: halSynced.get(lo.data, { withHandle: true }) });
  assert.deepEqual([noAlone.status, noAlone.data.code], [403, 'err.authExtra.policyAsksNotASyncedPasskey']);
  assert.equal(alone.jar.has('vigil_session'), false);
  const lo2 = await alone.post('/auth/passkey/options');
  assert.equal((await alone.post('/auth/passkey/login', { response: halBound.get(lo2.data, { withHandle: true }) })).status, 200);
  assert.ok(
    (await audit(['auth.sign_in.failed'], names.two)).some(
      (e) => e.outcome === 'denied' && e.reason_code === 'err.authExtra.policyAsksNotASyncedPasskey',
    ),
  );
  // ivy has only a synced passkey, which does not count: she is not locked out, she signs in with it and is sent to
  // add a key (her passkey's own sign-in too)
  s = await first('synced');
  assert.deepEqual(s.ways, ['passkey']);
  assert.equal((await withKey(s, ivySynced)).r.status, 200);
  assert.equal(await restricted(s.b), 'enroll_two_step');
  const ivyAlone = new Browser(v.url);
  const lo3 = await ivyAlone.post('/auth/passkey/options');
  assert.equal((await ivyAlone.post('/auth/passkey/login', { response: ivySynced.get(lo3.data, { withHandle: true }) })).status, 200);
  assert.equal(await restricted(ivyAlone), 'enroll_two_step');

  // ---- someone with no key and no codes left: an admin's reset is the way back, as before
  await v.write('ResetUserTwoFactor', { user: names.both });
  s = await first('both');
  assert.equal(s.ways, undefined, 'the password alone signs in after the reset');
  assert.equal(await restricted(s.b), 'enroll_two_step');

  // ---- back to any second step: gus signs in with his app, and nothing asks for a key
  await policy('any');
  s = await first('app');
  assert.deepEqual(s.ways, ['totp']);
  assert.equal((await s.b.post('/auth/mfa/totp', { ticket: s.ticket, code: totp(gus.secret, stepNow() + 1) })).status, 200);
  assert.equal(await restricted(s.b), '');
  await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'off' } } });
});

test('break-glass asks for everything the account has: the password and a second step together, never a recovery code, and the key where the policy asks for it', async () => {
  await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'off', counts: 'any' } } });
  // nat is an admin with a password, an authenticator app, a security key and a synced passkey; ole has a password only
  const names = { nat: `${P}nat`, ole: `${P}ole` };
  const nat = await person(names.nat);
  const ole = await person(names.ole);
  for (const n of Object.values(names)) await v.write('UpdateUserAdmin', { user: n, admin: true });
  const pw = `${names.nat}-password-1`;
  const e = await nat.post('/auth/totp/enroll', { password: pw });
  const secret = base32Decode(e.data.secret);
  // (the setup's code is one step back: a code is good once, and only a newer one after it)
  const on = await nat.post('/auth/totp/confirm', { code: totp(secret, stepNow() - 1) });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  const recovery = on.data.recovery_codes as string[];
  const key = soft('u2f');
  const synced = soft('synced');
  await add(nat, names.nat, key, 'security_key');
  await add(nat, names.nat, synced);

  const start = (b: Browser, p: object = {}) =>
    b.post('/api/v1/StartBreakGlass', { reason: 'production is down and the approvers are asleep', minutes: 1, ...p });
  const refused = async (b: Browser, p: object) => {
    const r = await start(b, p);
    return [r.status, r.data.code];
  };
  const started = async (b: Browser, p: object) => {
    const r = await start(b, p);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await b.post('/api/v1/EndBreakGlass', {})).status, 200);
  };
  const asks = async (b: Browser) => (await b.call('GetBreakGlass')).asks;
  const touch = async (b: Browser, with_: SoftAuthenticator, o: object = { strong: true }) =>
    with_.get((await b.post('/auth/proof/options', o)).data);

  // ---- a password and a second step: both, at the moment of the act
  assert.deepEqual(await asks(nat), { password: true, code: true, key: true, recent: false });
  assert.deepEqual(await refused(nat, {}), [403, 'err.authExtra.confirmItIsYouFirst']);
  // the password alone, though right, starts nothing: the refusal names what is missing
  const alone = await start(nat, { password: pw });
  assert.deepEqual([alone.status, alone.data.code], [403, 'err.authExtra.strongNeedsACodeOrYourKeyToo']);
  assert.match(alone.data.error, /second step is missing.*password and your second step together/);
  // a right code alone, or a touch alone, starts nothing either: the password is missing
  assert.deepEqual(await refused(nat, { code: totp(secret, stepNow()) }), [403, 'err.authExtra.strongNeedsYourPasswordToo']);
  assert.deepEqual(await refused(nat, { assertion: await touch(nat, key) }), [403, 'err.authExtra.strongNeedsYourPasswordToo']);
  // a recovery code is no second step here, with the right password or without
  const rec = await start(nat, { password: pw, code: recovery[0] });
  assert.deepEqual([rec.status, rec.data.code], [403, 'err.authExtra.strongTakesNoRecoveryCode']);
  assert.match(rec.data.error, /recovery code is not accepted for break-glass or for handing the super admin role on/);
  assert.deepEqual(await refused(nat, { code: recovery[0] }), [403, 'err.authExtra.strongTakesNoRecoveryCode']);
  // each of the two is checked: a wrong password with a right code, the right password with a wrong code
  assert.deepEqual(await refused(nat, { password: 'not-the-password-9!x', code: totp(secret, stepNow()) }), [
    403,
    'err.authExtra.thatPasswordIsNotRight',
  ]);
  assert.deepEqual(await refused(nat, { password: pw, code: '000000' }), [403, 'err.authExtra.thatCodeIsNotRight']);
  // the password and a code from the app; the password and a touch of the account's own key
  await started(nat, { password: pw, code: totp(secret, stepNow()) });
  await started(nat, { password: pw, assertion: await touch(nat, key) });
  // none of the refusals spent the recovery code: it still signs nat in, where a recovery code belongs
  const b = new Browser(v.url);
  const first = await b.login(names.nat, pw);
  assert.equal((await b.post('/auth/mfa/totp', { ticket: first.data.ticket, code: recovery[0] })).status, 200);

  // ---- a password and no second step: the password
  assert.deepEqual(await asks(ole), { password: true, code: false, key: false, recent: false });
  assert.deepEqual(await refused(ole, {}), [403, 'err.authExtra.confirmItIsYouFirst']);
  await started(ole, { password: `${names.ole}-password-1` });

  // ---- the policy asks nat for a key bound to one device, and nat has one: the second step here is that key, as at
  // sign-in. The app's code is refused, so is the synced passkey, and a recovery code is still not taken
  const group = await v.write<{ id: string }>('CreateUserGroup', { name: `${P}glass` });
  await v.write('SetUsersInUserGroup', { user_group: group.id, users: [names.nat] });
  await v.write('UpdateSecurityPolicy', {
    policy: { two_step: { required: 'groups', groups: [group.id], grace_days: 0, counts: 'device_bound' } },
  });
  assert.deepEqual(await asks(nat), { password: true, code: false, key: true, recent: false });
  const coded = await start(nat, { password: pw, code: totp(secret, stepNow() + 1) });
  assert.deepEqual([coded.status, coded.data.code], [403, 'err.authExtra.strongPolicyAsksForYourKey']);
  assert.match(coded.data.error, /recovery code is not accepted here either/);
  assert.deepEqual(await refused(nat, { password: pw, code: recovery[1] }), [403, 'err.authExtra.strongTakesNoRecoveryCode']);
  // the browser is offered only the key that counts for this proof (for any other proof, both as before)
  assert.equal((await nat.post('/auth/proof/options', { strong: true })).data.allowCredentials.length, 1);
  assert.equal((await nat.post('/auth/proof/options', {})).data.allowCredentials.length, 2);
  assert.deepEqual(await refused(nat, { password: pw, assertion: await touch(nat, synced, {}) }), [
    403,
    'err.authExtra.strongPolicyAsksNotASyncedPasskey',
  ]);
  assert.deepEqual(await refused(nat, { password: pw }), [403, 'err.authExtra.strongNeedsYourKeyToo']);
  await started(nat, { password: pw, assertion: await touch(nat, key) });
  await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'off', counts: 'any' } } });
});
