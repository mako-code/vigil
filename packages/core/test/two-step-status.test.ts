/**
 * Where an account stands with two-step sign-in is one answer (shared `twoStepStatus`, Core's `twoStepStatusOf`), and
 * every place that says it reads that answer: what a sign-in asks for after the password, who-am-I (`/auth/me`), the
 * person's own account (`GetUser`: Your account › Sign-in's card and the header's chip), the users list and a user's
 * page (`ListUsers`: `two_step`, and the older `two_factor`, `two_step_ok`, `two_step_due`), and the handover's check.
 *
 *   - the rule itself, for every combination of what an account has (nothing, an authenticator app, a passkey, a
 *     security key, an app and a key, all three) under each "What counts" choice, named by the policy or not;
 *   - against a real Core with software authenticators (soft-authenticator.ts): each of those accounts, with the
 *     policy off and then naming them with each choice. What the sign-in asks is what every answer says.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { twoStepStatus, TWO_STEP_COUNTS, type TwoStepCounts } from '@vigil/shared';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { base32Decode, Browser, stepNow, totp } from './fake-oidc.ts';
import { SoftAuthenticator, type SoftKind } from './soft-authenticator.ts';

const P = `tss-${RUN}-`;
let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
});
after(async () => {
  await v?.stop();
});

test('the rule: what an account has, what a sign-in asks, what the policy asks and what is missing, for every combination', () => {
  const app = { totp_enabled: true };
  const passkey = { kind: 'passkey', device_type: 'multiDevice' };
  const key = { kind: 'security_key', device_type: 'singleDevice' };
  const accounts = {
    none: { passkeys: [] },
    app: { ...app, passkeys: [] },
    passkey: { passkeys: [passkey] },
    key: { passkeys: [key] },
    app_key: { ...app, passkeys: [key] },
    app_passkey: { ...app, passkeys: [passkey] },
    all: { ...app, passkeys: [passkey, key] },
    // a row from before kinds and bindings were kept: a passkey, bound to nothing known
    old: { passkeys: [{}] },
  };
  /** one line for a status: has / asks / ok, missing, only_key */
  const line = (s: ReturnType<typeof twoStepStatus>) =>
    `${s.has.join('+') || '-'} / ${s.asks.join('+') || '-'} / ${[s.ok && 'ok', s.missing && 'missing', s.only_key && 'only_key'].filter(Boolean).join(',') || '-'}`;
  const table = (counts: TwoStepCounts, covered: boolean) =>
    Object.fromEntries(Object.entries(accounts).map(([k, u]) => [k, line(twoStepStatus(u, counts, covered))]));

  // ---- the policy asks nobody: a sign-in asks for whatever the account has, nothing is missing
  assert.deepEqual(table('any', false), {
    none: '- / - / -',
    app: 'totp / totp / ok',
    passkey: 'passkey / passkey / ok',
    key: 'security_key / security_key / ok',
    app_key: 'totp+security_key / totp+security_key / ok',
    app_passkey: 'totp+passkey / totp+passkey / ok',
    all: 'totp+passkey+security_key / totp+passkey+security_key / ok',
    old: 'passkey / passkey / ok',
  });
  // ---- named, any second step counts: only the account with nothing is missing one
  assert.deepEqual(table('any', true), {
    none: '- / - / missing',
    app: 'totp / totp / ok',
    passkey: 'passkey / passkey / ok',
    key: 'security_key / security_key / ok',
    app_key: 'totp+security_key / totp+security_key / ok',
    app_passkey: 'totp+passkey / totp+passkey / ok',
    all: 'totp+passkey+security_key / totp+passkey+security_key / ok',
    old: 'passkey / passkey / ok',
  });
  // ---- named, a passkey or a security key: the app alone is still asked for at sign-in, and it does not count;
  // with a key beside it, the sign-in takes only the key
  assert.deepEqual(table('phishing_resistant', true), {
    none: '- / - / missing',
    app: 'totp / totp / missing',
    passkey: 'passkey / passkey / ok,only_key',
    key: 'security_key / security_key / ok,only_key',
    app_key: 'totp+security_key / security_key / ok,only_key',
    app_passkey: 'totp+passkey / passkey / ok,only_key',
    all: 'totp+passkey+security_key / passkey+security_key / ok,only_key',
    old: 'passkey / passkey / ok,only_key',
  });
  // ---- named, a key bound to one device: a synced passkey is asked for at sign-in as before, and does not count;
  // with a bound key beside it, only that key is taken
  assert.deepEqual(table('device_bound', true), {
    none: '- / - / missing',
    app: 'totp / totp / missing',
    passkey: 'passkey / passkey / missing',
    key: 'security_key / security_key / ok,only_key',
    app_key: 'totp+security_key / security_key / ok,only_key',
    app_passkey: 'totp+passkey / totp+passkey / missing',
    all: 'totp+passkey+security_key / security_key / ok,only_key',
    old: 'passkey / passkey / missing',
  });
  // ---- the policy asks others, not this person: their sign-in is as it was, nothing is missing; whether what they
  // have would count is still said (the handover asks it of an admin the policy may not name)
  for (const counts of TWO_STEP_COUNTS) {
    for (const [k, u] of Object.entries(accounts)) {
      const s = twoStepStatus(u, counts, false);
      assert.deepEqual([s.asks, s.missing, s.only_key, s.required], [s.has, false, false, false], `${k} under ${counts}, not named`);
    }
  }
  assert.equal(twoStepStatus(accounts.app, 'phishing_resistant', false).ok, false);
});

/** A person with a password, signed in. */
async function person(name: string): Promise<Browser> {
  await v.write('CreateLocalUser', { username: name, password: `${name}-password-1` });
  const b = new Browser(v.url);
  assert.equal((await b.login(name, `${name}-password-1`)).status, 200);
  return b;
}
const soft = (kind: SoftKind) => new SoftAuthenticator('127.0.0.1', v.url, kind);
async function addKey(b: Browser, name: string, key: SoftAuthenticator, kind?: 'passkey' | 'security_key') {
  const opts = await b.post('/auth/passkeys/register/options', { password: `${name}-password-1`, ...(kind ? { kind } : {}) });
  assert.equal(opts.status, 200, JSON.stringify(opts.data));
  const reg = await b.post('/auth/passkeys/register', { name: `${name}'s ${kind ?? 'passkey'}`, response: key.create(opts.data) });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
}
async function addApp(b: Browser, name: string) {
  const enroll = await b.post('/auth/totp/enroll', { password: `${name}-password-1` });
  assert.equal(enroll.status, 200, JSON.stringify(enroll.data));
  assert.equal((await b.post('/auth/totp/confirm', { code: totp(base32Decode(enroll.data.secret), stepNow()) })).status, 200);
}

test('every answer about an account’s two-step sign-in is the one the sign-in follows: none, an app, a passkey, a security key, an app and a key, under each choice of what counts', async () => {
  const names = {
    none: `${P}nil`,
    app: `${P}ann`,
    passkey: `${P}pat`,
    key: `${P}kit`,
    app_key: `${P}ava`,
    all: `${P}zoe`,
  };
  type Who = keyof typeof names;
  const of = {} as Record<Who, Browser>;
  for (const [k, n] of Object.entries(names) as [Who, string][]) of[k] = await person(n);
  // (the app first where there is one: the proof for a key is the password either way)
  await addApp(of.app, names.app);
  await addKey(of.passkey, names.passkey, soft('synced'));
  await addKey(of.key, names.key, soft('u2f'), 'security_key');
  await addApp(of.app_key, names.app_key);
  await addKey(of.app_key, names.app_key, soft('u2f'), 'security_key');
  await addApp(of.all, names.all);
  await addKey(of.all, names.all, soft('synced'));
  await addKey(of.all, names.all, soft('u2f'), 'security_key');

  const group = await v.write<{ id: string }>('CreateUserGroup', { name: `${P}crew` });
  await v.write('SetUsersInUserGroup', { user_group: group.id, users: Object.values(names) });

  /**
   * One line for each person, after checking that every answer agrees: what a password sign-in asks for, and what
   * the users list, the person's own account and who-am-I say.
   */
  const seen = async (covered: boolean) => {
    const listed = await v.read<any[]>('ListUsers');
    const out = {} as Record<Who, string>;
    for (const [k, name] of Object.entries(names) as [Who, string][]) {
      const row = listed.find((u) => u.username === name);
      const st = row.two_step;
      // ---- what the sign-in asks for after the password: the status's `asks` ("passkey" there is a passkey or a
      // security key; a recovery code is offered beside the key where only the key is taken)
      const first = await new Browser(v.url).login(name, `${name}-password-1`);
      assert.equal(first.status, 200, JSON.stringify(first.data));
      const asked: string[] = (first.data.second_factor ?? []).filter((x: string) => x !== 'recovery_code');
      assert.deepEqual(
        asked,
        [...(st.asks.includes('totp') ? ['totp'] : []), ...(st.asks.some((x: string) => x !== 'totp') ? ['passkey'] : [])],
        `${k}: the sign-in asks for what the status says`,
      );
      assert.equal(!!first.data.user, st.asks.length === 0, `${k}: the password alone signs in only when nothing is asked`);
      // ---- the older fields are parts of the same answer
      assert.deepEqual(row.two_factor, st.has, `${k}: two_factor`);
      assert.equal(row.two_step_ok, st.ok, `${k}: two_step_ok`);
      assert.equal(row.two_step_due, st.missing ? st.deadline : undefined, `${k}: two_step_due`);
      assert.equal(st.required, covered, `${k}: named by the policy`);
      // ---- the person's own account (the card and the header's chip read it) and who-am-I say the same
      const own = await of[k].call('GetUser');
      assert.deepEqual(own.two_step, st, `${k}: GetUser`);
      const me = ((await (await of[k].fetch('/auth/me')).json()) as any).user;
      if (covered) assert.deepEqual(me.two_step, { ...st, enrolled: st.ok }, `${k}: /auth/me`);
      else assert.equal(me.two_step, undefined, `${k}: /auth/me says nothing while the policy does not name them`);
      out[k] = `${st.has.join('+') || '-'} → ${st.asks.join('+') || 'password alone'}${st.missing ? `, missing ${st.counts}` : ''}`;
    }
    return out;
  };

  // ---- the policy asks nobody: on for everyone with a second step, whatever it is. A passkey or a security key and
  // no authenticator app is two-step sign-in (the card said "Off" and "Your password alone signs you in")
  assert.deepEqual(await seen(false), {
    none: '- → password alone',
    app: 'totp → totp',
    passkey: 'passkey → passkey',
    key: 'security_key → security_key',
    app_key: 'totp+security_key → totp+security_key',
    all: 'totp+passkey+security_key → totp+passkey+security_key',
  });

  // (seven days of grace: nobody's session is held to the enrol screen while this reads their answers)
  const policy = (counts: TwoStepCounts) =>
    v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'groups', groups: [group.id], grace_days: 7, counts } } });

  // ---- the policy names them, any second step counts
  await policy('any');
  assert.deepEqual(await seen(true), {
    none: '- → password alone, missing any',
    app: 'totp → totp',
    passkey: 'passkey → passkey',
    key: 'security_key → security_key',
    app_key: 'totp+security_key → totp+security_key',
    all: 'totp+passkey+security_key → totp+passkey+security_key',
  });

  // ---- a passkey or a security key: the app alone is on (its code is asked for) and does not count; with a key
  // beside the app, the sign-in asks for the key only
  await policy('phishing_resistant');
  assert.deepEqual(await seen(true), {
    none: '- → password alone, missing phishing_resistant',
    app: 'totp → totp, missing phishing_resistant',
    passkey: 'passkey → passkey',
    key: 'security_key → security_key',
    app_key: 'totp+security_key → security_key',
    all: 'totp+passkey+security_key → passkey+security_key',
  });

  // ---- a key bound to one device: the synced passkey is on and does not count; the security key is the only step
  // taken from those who have one
  await policy('device_bound');
  assert.deepEqual(await seen(true), {
    none: '- → password alone, missing device_bound',
    app: 'totp → totp, missing device_bound',
    passkey: 'passkey → passkey, missing device_bound',
    key: 'security_key → security_key',
    app_key: 'totp+security_key → security_key',
    all: 'totp+passkey+security_key → security_key',
  });

  // ---- the handover asks the same answer: an admin whose second step does not count is refused before any proof
  await v.write('UpdateUserAdmin', { user: names.app, admin: true });
  const listed = (await v.read<any[]>('ListUsers')).find((u) => u.username === names.app);
  assert.deepEqual([listed.two_step.has, listed.two_step_ok], [['totp'], false]);
  await assert.rejects(
    v.write('TransferSuperAdmin', { to: names.app, password: 'x' }),
    /400: .* has no two-step sign-in that counts for the security policy/,
  );

  await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'off', groups: [], counts: 'any' } } });
});
