/**
 * The audit log through a running Core: each way of signing in writes the right action and outcome (success,
 * failure, lock-out, the second factor), no secret value reaches any event whatever is typed where, an auditor reads
 * and changes nothing, and a limited API key reads none of it.
 */
import { parseTestResponse } from './api-traffic.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { AuditEvent } from '@vigil/shared';
import { base32Decode, hotp, totpStep } from '../src/auth-extra.ts';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(async () => {
  await v?.stop();
});

const J = { 'content-type': 'application/json' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function post(path: string, body: object, headers: Record<string, string> = {}) {
  const r = await fetch(`${v.url}${path}`, { method: 'POST', headers: { ...J, ...headers }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: parseTestResponse(r, text), cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
}
const login = (username: unknown, password: unknown, headers: Record<string, string> = {}) =>
  post('/auth/login', { username, password }, headers);
const caller =
  (headers: Record<string, string>) =>
  async <T = any>(kind: string, name: string, params: object = {}): Promise<T> => {
    const r = await post(`/api/v1/${name}`, params, headers);
    if (r.status >= 400)
      throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${r.body?.error}`), { status: r.status, code: r.body?.code });
    return r.body as T;
  };
/** every event, oldest first */
async function events(q: object = {}): Promise<AuditEvent[]> {
  const out: AuditEvent[] = [];
  let before_seq: number | undefined;
  for (;;) {
    const page = (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { ...q, limit: 500, before_seq })).events;
    out.push(...page);
    if (page.length < 500) break;
    before_seq = page.at(-1)!.seq;
  }
  return out.reverse();
}
const since = async (seq: number, q: object = {}) => (await events(q)).filter((e) => e.seq > seq);
const headSeq = async () => (await v.read<{ head_seq: number }>('ListAuditEvents', { limit: 1 })).head_seq;
async function user(username: string, password: string) {
  const u = await v.write<any>('CreateLocalUser', { username, password });
  const r = await login(username, password);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { id: u.id as string, cookie: r.cookie, call: caller({ cookie: r.cookie }) };
}

test('a password sign-in: wrong (failure), right (success, with the session), signed out; the events say who, from where and how', async () => {
  const u = await v.write<any>('CreateLocalUser', { username: 'aud-ada', password: 'aud-ada-password-1' });
  const from = await headSeq();
  assert.equal((await login('aud-ada', 'not-her-password', { 'user-agent': 'aud-browser/1' })).status, 401);
  const ok = await login('aud-ada', 'aud-ada-password-1', { 'user-agent': 'aud-browser/1' });
  assert.equal(ok.status, 200);
  assert.equal((await post('/auth/logout', {}, { cookie: ok.cookie })).status, 200);
  const e = await since(from);
  assert.deepEqual(
    e.map((x) => `${x.action}:${x.outcome}`),
    ['auth.sign_in.failed:failure', 'session.created:success', 'auth.sign_in.succeeded:success', 'auth.sign_out:success'],
  );
  const [failed, created, succeeded, out] = e;
  assert.deepEqual(
    {
      actor: failed.actor_type,
      target: failed.target_name,
      target_id: failed.target_id,
      reason: failed.reason_code,
      details: failed.details,
      ip: failed.ip,
      ua: failed.user_agent,
      via: failed.via,
      credential: failed.credential,
    },
    {
      actor: 'anonymous',
      target: 'aud-ada',
      target_id: u.id,
      reason: 'err.authRoutes.thatUsernameAndPasswordDoNot',
      details: { method: 'password', username: 'aud-ada' },
      ip: '127.0.0.1',
      ua: 'aud-browser/1',
      via: 'ui',
      credential: '',
    },
  );
  assert.deepEqual(
    { actor: succeeded.actor_name, type: succeeded.actor_type, details: succeeded.details },
    { actor: 'aud-ada', type: 'user', details: { method: 'password', second_factor: '' } },
  );
  // the credential is the session's id: the same on all three, and never the token
  const sid = created.credential;
  assert.match(sid, /^[\w-]{20,40}$/);
  assert.deepEqual([succeeded.credential, out.credential, created.target_id], [sid, sid, sid]);
  const token = decodeURIComponent(ok.cookie.split('=')[1]);
  assert.ok(token.split('.').length === 3 && !JSON.stringify(e).includes(token) && !JSON.stringify(e).includes(token.split('.')[2]));
  // an account that is not enabled is refused: denied, not a failure
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: false });
  const from2 = await headSeq();
  assert.equal((await login('aud-ada', 'aud-ada-password-1')).status, 403);
  const denied = (await since(from2)).filter((x) => x.action === 'auth.sign_in.failed');
  assert.deepEqual(
    denied.map((x) => [x.outcome, x.reason_code]),
    [['denied', 'err.authRoutes.thisAccountIsNotEnabledYet']],
  );
});

test('a name with no account is never stored as typed: a password typed into the username field leaves only a hash', async () => {
  const typed = 'Sup3r-S3cret-Pa55word-typed-in-the-wrong-field';
  const from = await headSeq();
  assert.equal((await login(typed, 'whatever')).status, 401);
  assert.equal((await login(typed.toUpperCase(), 'whatever')).status, 401);
  assert.equal((await login('aud-someone-else', 'whatever')).status, 401);
  const e = (await since(from)).filter((x) => x.action === 'auth.sign_in.failed');
  assert.equal(e.length, 3);
  for (const x of e) {
    assert.deepEqual(Object.keys(x.details).sort(), ['method', 'username_hash']);
    assert.match(x.details.username_hash as string, /^[0-9a-f]{32}$/);
    assert.equal(x.target_name, '');
  }
  // the same wrong name can still be counted: same hash whatever its case, another for another name
  assert.equal(e[0].details.username_hash, e[1].details.username_hash);
  assert.notEqual(e[0].details.username_hash, e[2].details.username_hash);
  const raw = readAuditFile();
  assert.ok(!raw.toLowerCase().includes(typed.toLowerCase()), 'the typed text is in the audit log');
});

test('lock-out: the fifth wrong password locks the name (auth.locked), and tries while it waits are denied, said once a minute', async () => {
  // a Core of its own: this address gets slowed down
  const c = await startCore({});
  try {
    await c.write('CreateLocalUser', { username: 'aud-locked', password: 'aud-locked-password-1' });
    const tryIt = (pw: string) =>
      fetch(`${c.url}/auth/login`, { method: 'POST', headers: J, body: JSON.stringify({ username: 'aud-locked', password: pw }) }).then(
        (r) => r.status,
      );
    for (let i = 0; i < 5; i++) assert.equal(await tryIt(`wrong-${i}`), 401);
    for (let i = 0; i < 6; i++) assert.equal(await tryIt('aud-locked-password-1'), 429, 'even the right password waits');
    const e = (await c.read<{ events: AuditEvent[] }>('ListAuditEvents', { limit: 500 })).events
      .reverse()
      .filter((x) => x.target_name === 'aud-locked' && x.action.startsWith('auth.'));
    assert.deepEqual(
      e.map((x) => `${x.action}:${x.outcome}`),
      [
        ...Array(4).fill('auth.sign_in.failed:failure'),
        'auth.locked:denied',
        'auth.sign_in.failed:failure',
        // six refused tries, one event
        'auth.sign_in.failed:denied',
      ],
    );
    const locked = e.find((x) => x.action === 'auth.locked')!;
    assert.equal(locked.details.scope, 'account_address');
    // the policy's lockout: fifteen minutes, counted in the database (policy-unit.test.ts, policy-api.test.ts)
    assert.equal(locked.details.seconds, 15 * 60);
    // and the admins are told (lockout.notify_admins, on unless turned off)
    const got = await c.read<any>('ListAlerts', {});
    const alerts: { type: string; data: { user?: string } }[] = Array.isArray(got) ? got : got.alerts;
    assert.ok(
      alerts.some((a) => a.type === 'AccountLocked' && a.data.user === 'aud-locked'),
      JSON.stringify(alerts.map((a) => a.type)),
    );
    assert.equal(e.at(-1)!.reason_code, 'err.authRoutes.tooManyAttemptsTryAgainIn');
  } finally {
    await c.stop();
  }
});

test('the second factor: a wrong code (auth.second_factor.failed), then the right one signs in with second_factor totp', async () => {
  const u = await user('aud-totp', 'aud-totp-password-1');
  const enroll = await post('/auth/totp/enroll', { password: 'aud-totp-password-1' }, { cookie: u.cookie });
  assert.equal(enroll.status, 200, JSON.stringify(enroll.body));
  const secret = base32Decode(enroll.body.secret);
  const from = await headSeq();
  const confirm = await post('/auth/totp/confirm', { code: hotp(secret, totpStep()) }, { cookie: u.cookie });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
  const first = await login('aud-totp', 'aud-totp-password-1');
  assert.deepEqual(first.body.second_factor, ['totp']);
  assert.equal(first.cookie, '', 'no session before the second step');
  assert.equal((await post('/auth/mfa/totp', { ticket: first.body.ticket, code: '000000' })).status, 401);
  // a code is good once: the next step's (within the window) is one the setup did not use
  const done = await post('/auth/mfa/totp', { ticket: first.body.ticket, code: hotp(secret, totpStep() + 1) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const e = (await since(from)).filter((x) => x.target_name === 'aud-totp' || x.actor_name === 'aud-totp');
  const said = e.map((x) => `${x.action}:${x.outcome}`);
  assert.ok(said.includes('auth.two_step.enabled:success'), said.join(' '));
  const i = said.indexOf('auth.second_factor.failed:failure');
  assert.ok(i >= 0, said.join(' '));
  assert.deepEqual(e[i].details, { method: 'password', second_factor: 'totp' });
  assert.equal(e[i].actor_type, 'anonymous');
  const ok = e.filter((x) => x.action === 'auth.sign_in.succeeded').at(-1)!;
  assert.ok(ok.seq > e[i].seq);
  assert.deepEqual(ok.details, { method: 'password', second_factor: 'totp' });
  // turning two-step on ended the sessions before it (session.revoked) and this browser carried on with a new one
  assert.ok(said.includes('session.revoked:success'));
  // neither the secret nor a code is in any event
  const raw = readAuditFile();
  assert.ok(!raw.includes(enroll.body.secret) && !raw.includes(hotp(secret, totpStep() + 1)));
});

/** the audit tables as they are in the database file: every column of every row, as text */
function readAuditFile(dataDir = v.dataDir): string {
  const db = new DatabaseSync(join(dataDir, 'vigil.db'), { readOnly: true });
  try {
    return JSON.stringify([
      db.prepare('SELECT * FROM audit_events').all(),
      db.prepare('SELECT * FROM audit_anchors').all(),
      db.prepare('SELECT * FROM audit_sinks').all(),
      db.prepare('SELECT * FROM sessions').all(),
    ]);
  } finally {
    db.close();
  }
}

test('no secret value in any event: set, change, scope, reveal, export, unlock, wrong unlock, a webhook secret, a password as a username', async () => {
  const S = {
    value: 'aud-secret-value-Qz81kPw7',
    changed: 'aud-secret-changed-Wm42xTr9',
    scoped: 'aud-secret-scoped-Hb77cNe3',
    plainThenSecret: 'aud-made-secret-later-Jd93qSu5',
    secretsPw: 'aud-secrets-password-Ke26pV',
    wrongPw: 'aud-wrong-secrets-password-Ns18gC',
    newUserPw: 'aud-new-user-password-Pa64mR',
    sinkSecret: 'aud-sink-signing-secret-Lr09dF',
    typedName: 'aud-typed-into-the-name-Gt47wE',
    keySecret: '',
  };
  const from = await headSeq();
  const local = (await v.read<any[]>('ListServers'))[0];
  // a secret is made, changed, given a value for one server, rolled back and read; a plain value is made a secret
  await v.write('CreateSecret', { name: 'AUD_SECRET', value: S.value });
  await v.write('SetSecrets', { changes: [{ name: 'AUD_SECRET', value: S.changed }] });
  await v.write('SetSecrets', { target: { type: 'Server', id: local.id }, changes: [{ name: 'AUD_SECRET', value: S.scoped }] });
  await v.write('CreateSecret', { name: 'AUD_PLAIN', value: S.plainThenSecret, is_secret: false });
  await v.write('UpdateSecretSettings', { name: 'AUD_PLAIN', is_secret: true });
  // a secrets password: a wrong unlock, then the right one, then every way of reading a secret as typed
  await v.write('SetSecretsPassword', { password: S.secretsPw });
  await assert.rejects(v.write('UnlockSecrets', { password: S.wrongPw }), /403/);
  await v.write('UnlockSecrets', { password: S.secretsPw });
  // a list holds no value, unlocked or not: reading is one at a time
  assert.ok(!JSON.stringify(await v.read('ListStoredSecrets')).includes(S.changed));
  assert.equal((await v.write<any>('RevealSecret', { name: 'AUD_SECRET' })).value, S.changed, 'the reveal itself works');
  assert.equal((await v.write<any>('ExportSecrets', { env: 'base', format: 'json' })).values.AUD_SECRET, S.changed);
  const share = await v.write<any>('CreateSecretShare', { from: { name: 'AUD_SECRET' }, hours: 1 });
  assert.equal((await fetch(`${v.url}${share.path}`, { headers: { accept: 'application/json' } })).status, 200);
  await v.write('RollbackSecret', { name: 'AUD_SECRET', env: 'base', to_version: 1 });
  await v.write('SetSecrets', { changes: [{ name: 'AUD_SECRET', value: S.changed }] });
  // a sync export never holds a secret's value (it says the secret exists); it is recorded all the same
  const exported = await v.read<{ yaml: string }>('ExportAllResources', { include_secrets: true });
  assert.ok(!exported.yaml.includes(S.changed), 'a secret value in a sync export');
  assert.match(exported.yaml, /^kind: Secret\nname: AUD_SECRET$/m);
  await v.write('UpdateSecretSettings', { name: 'AUD_PLAIN', is_secret: false });
  await v.write('SetSecrets', { changes: [{ name: 'AUD_PLAIN', value: 'aud-plain-and-shown' }] });
  await v.write('LockSecrets');
  // accounts and keys
  await v.write('CreateLocalUser', { username: 'aud-fuzz', password: S.newUserPw });
  const key = await v.write<{ key: string; secret: string }>('CreateApiKey', { name: 'aud-fuzz-key' });
  S.keySecret = key.secret;
  await v.write('DeleteApiKey', { key: key.key });
  // a sink with a signing secret
  const sink = await v.write<any>('CreateAuditSink', {
    name: 'aud-fuzz-sink',
    kind: 'webhook',
    url: 'http://127.0.0.1:9/hook',
    secret: S.sinkSecret,
    enabled: false,
  });
  await v.write('DeleteAuditSink', { id: sink.id });
  // signing in with a secret in every field
  await login(S.typedName, S.value);
  await login(S.value, S.changed);
  await login('aud-fuzz', S.changed);
  // and the audit log exported, which is itself an event
  const run = await v.run('ExportAuditEvents', { from: 0, to: Date.now() + 60_000, format: 'jsonl' });
  assert.ok(run.success, v.logsOf(run));

  const e = await since(from);
  const said = new Set(e.map((x) => x.action));
  for (const a of [
    'secret.changed',
    'variable.changed',
    'secret.revealed',
    'secret.exported',
    'secret.rolled_back',
    'secret.shared',
    'secret.share_viewed',
    'export.resources',
    'secrets.password.set',
    'secrets.unlock_failed',
    'secrets.unlocked',
    'secrets.locked',
    'user.created',
    'api_key.created',
    'api_key.deleted',
    'audit.sink.created',
    'audit.sink.deleted',
    'auth.sign_in.failed',
    'audit.exported',
  ]) {
    assert.ok(said.has(a), `${a} was not written (the paths this test walks must be audited)`);
  }
  // what the events do say: names and counts
  const revealed = e.filter((x) => x.action === 'secret.revealed');
  assert.ok(
    revealed.some(
      (x) =>
        x.details.operation === 'RevealSecret' &&
        x.target_name === '/AUD_SECRET' &&
        x.details.env === 'base' &&
        x.details.version === 2 &&
        !!x.run_id,
    ),
  );
  assert.ok(
    revealed.some(
      (x) => x.details.operation === 'UpdateSecretSettings' && x.target_name === '/AUD_PLAIN' && x.details.reason === 'made_plain',
    ),
  );
  const out = e.filter((x) => x.action === 'secret.exported');
  assert.ok(out.some((x) => x.details.operation === 'ExportSecrets' && (x.details.names as string[]).includes('/AUD_SECRET')));
  assert.ok(
    e.some((x) => x.action === 'export.resources' && x.details.operation === 'ExportAllResources' && x.details.with_secrets === true),
  );
  // every change of a value names what it touched; one of plain values only is a variable's
  const changes = e.filter(
    (x) =>
      ['secret.changed', 'variable.changed', 'secret.rolled_back'].includes(x.action) &&
      (x.details.names as string[] | undefined)?.some((n) => n.startsWith('/AUD_')),
  );
  assert.deepEqual(
    changes.map((x) => [x.action, x.details.operation, (x.details.names as string[]).join()]),
    [
      ['secret.changed', 'SetSecrets', '/AUD_SECRET'],
      ['secret.changed', 'SetSecrets', '/AUD_SECRET'],
      ['secret.changed', 'SetSecrets', '/AUD_SECRET'],
      ['variable.changed', 'SetSecrets', '/AUD_PLAIN'],
      ['secret.rolled_back', 'RollbackSecret', '/AUD_SECRET'],
      ['secret.changed', 'SetSecrets', '/AUD_SECRET'],
      ['variable.changed', 'SetSecrets', '/AUD_PLAIN'],
    ],
  );
  // a share link: made by someone, opened by nobody signed in, from an address
  assert.equal(e.find((x) => x.action === 'secret.shared')!.actor_name, 'admin');
  const viewed = e.find((x) => x.action === 'secret.share_viewed')!;
  assert.deepEqual([viewed.actor_type, viewed.details.share_id, !!viewed.ip], ['anonymous', share.id, true]);
  assert.ok(!JSON.stringify(e).includes(share.key), 'the key of a share link is in the audit log');
  assert.equal(e.find((x) => x.action === 'secrets.unlock_failed')!.outcome, 'failure');
  // and what they never do: every value above, in the API's answer, in the database file, and in the export's file
  const file = JSON.parse(run.other_data).file as string;
  const dl = await v.fetch(`/audit-export/${file}`);
  assert.equal(dl.status, 200);
  const exportedLog = await dl.text();
  const haystacks = { api: JSON.stringify(e), database: readAuditFile(), export: exportedLog };
  for (const [where, text] of Object.entries(haystacks)) {
    for (const [name, value] of Object.entries(S)) assert.ok(!text.includes(value), `${name} is in the audit log (${where})`);
    assert.ok(!text.includes(v.cookie.split('=')[1].split('.')[2]), `a session token is in the audit log (${where})`);
  }
  assert.equal(JSON.parse(exportedLog.split('\n')[0]).vigil_audit_export, 1);
});

test('the audit log is for admins and auditors: an auditor reads, verifies and exports, and changes nothing; a limited key reads none of it', async () => {
  const plain = await user('aud-plain', 'aud-plain-password-1');
  const auditor = await user('aud-auditor', 'aud-auditor-password-1');
  const READS: [string, object][] = [
    ['ListAuditEvents', {}],
    ['GetAuditSummary', {}],
    ['VerifyAuditChain', {}],
    ['GetAuditSettings', {}],
    ['ListAuditSinks', {}],
    ['ListAuditActions', {}],
  ];
  for (const [name, p] of READS) await assert.rejects(plain.call('read', name, p), /403/, `${name} as a plain user`);
  for (const [name, p] of READS) await assert.rejects(auditor.call('read', name, p), /403/, `${name} before the role`);
  await assert.rejects(plain.call('execute', 'ExportAuditEvents', { from: 0, to: Date.now() }), /403/);
  // an auditor is someone who holds a role with the audit.read capability: a fresh install has one ready (Auditor).
  // Nobody binds it to themselves
  const roles = await v.read<{ id: string; name: string; capabilities: string[] }[]>('ListRoles');
  assert.deepEqual(roles.find((r) => r.name === 'Auditor')?.capabilities, ['audit.read']);
  await assert.rejects(auditor.call('write', 'BindRole', { role: 'Auditor', user_target: { type: 'User', id: auditor.id } }), /403/);
  const from = await headSeq();
  await v.write('BindRole', { role: 'Auditor', user_target: { type: 'User', id: auditor.id } });
  assert.deepEqual(
    (await since(from)).filter((x) => x.action === 'role.bound').map((x) => [x.target_name, x.details.role]),
    [['aud-auditor', 'Auditor']],
  );
  assert.deepEqual(
    (await fetch(`${v.url}/auth/me`, { headers: { cookie: auditor.cookie } }).then((r) => r.json() as Promise<any>)).user.capabilities,
    ['audit.read'],
  );
  // reads
  const list = await auditor.call<{ events: AuditEvent[] }>('read', 'ListAuditEvents', { groups: ['auth'] });
  const summary = await auditor.call<{ sign_ins: number; changes: unknown[] }>('read', 'GetAuditSummary', {});
  assert.ok(summary.sign_ins > 0);
  assert.ok(summary.changes.length > 0 && summary.changes.length <= 3);
  assert.ok(list.events.length > 0 && list.events.every((x) => x.action.startsWith('auth.')));
  assert.equal((await auditor.call('read', 'GetAuditEvent', { id: list.events[0].id })).id, list.events[0].id);
  assert.equal((await auditor.call('read', 'VerifyAuditChain', {})).ok, true);
  assert.equal((await auditor.call('read', 'GetAuditSettings', {})).may_change, false);
  // an export, and its file
  const u = await auditor.call<any>('execute', 'ExportAuditEvents', { from: 0, to: Date.now() + 60_000, format: 'csv' });
  const done = await v.waitUpdate(u.id);
  assert.ok(done.success, v.logsOf(done));
  const file = JSON.parse(done.other_data).file as string;
  assert.match(file, /^audit-.*\.csv$/);
  const got = await fetch(`${v.url}/audit-export/${file}`, { headers: { cookie: auditor.cookie } });
  assert.equal(got.status, 200);
  assert.match(await got.text(), /^record,seq,ts,time,action/);
  assert.equal((await fetch(`${v.url}/audit-export/${file}`, { headers: { cookie: plain.cookie } })).status, 403);
  assert.equal((await fetch(`${v.url}/audit-export/${file}`)).status, 401);
  assert.equal((await v.fetch('/audit-export/..%2Fvigil.db')).status, 404);
  assert.equal((await v.fetch('/audit-export/audit-nothing-here.csv')).status, 404);
  // nothing else: not the log's own settings or sinks, and nothing an admin's
  const WRITES: [string, string, object][] = [
    ['write', 'UpdateAuditSettings', { keep_days: 1 }],
    ['write', 'CreateAuditSink', { name: 'x', kind: 'webhook', url: 'http://127.0.0.1:9/' }],
    ['write', 'DeleteAuditSink', { id: 'x' }],
    ['write', 'UpdateAuditSink', { id: 'x' }],
    ['execute', 'TestAuditSink', { id: 'x' }],
    ['read', 'ListUsers', {}],
    ['read', 'ListUserSessions', { user: 'admin' }],
    ['write', 'RevokeUserSessions', { user: 'admin' }],
    ['write', 'CreateSecret', { name: 'AUD_NOPE', value: 'x' }],
    ['write', 'CreateLocalUser', { username: 'aud-nope', password: 'aud-nope-password-1' }],
    ['write', 'UpdateUserAdmin', { user: auditor.id, admin: true }],
    ['execute', 'BackupCoreDatabase', {}],
    ['execute', 'RotateCoreKeys', {}],
  ];
  for (const [kind, name, p] of WRITES) await assert.rejects(auditor.call(kind, name, p), /403/, `${name} as an auditor`);
  assert.equal((await v.read<any>('GetAuditSettings')).keep_days, 365, 'the auditor changed the retention');
  // an auditor sees that events are forwarded, not where to
  const sink = await v.write<any>('CreateAuditSink', {
    name: 'aud-seen',
    kind: 'webhook',
    url: 'http://127.0.0.1:9/private-path',
    enabled: false,
  });
  const seen = (await auditor.call<any[]>('read', 'ListAuditSinks')).find((s) => s.name === 'aud-seen');
  assert.deepEqual(seen.config, {});
  await v.write('DeleteAuditSink', { id: sink.id });
  // the role loses the capability: its holder reads nothing at the next call (a role is live, never a copy)
  await v.write('UpdateRole', { id: 'Auditor', capabilities: [] });
  await assert.rejects(auditor.call('read', 'ListAuditEvents', {}), /403/);
  await v.write('UpdateRole', { id: 'Auditor', capabilities: ['audit.read'] });
  assert.ok((await auditor.call<{ events: AuditEvent[] }>('read', 'ListAuditEvents', { limit: 1 })).events.length);
  // the role is taken away again: at once
  await v.write('UnbindRole', { role: 'Auditor', user_target: { type: 'User', id: auditor.id } });
  await assert.rejects(auditor.call('read', 'ListAuditEvents', {}), /403/);

  // API keys: a Manage key of an admin reads it; a read-only one, and one that reaches only some resources, do not
  const full = await v.write<{ key: string; secret: string }>('CreateApiKey', { name: 'aud-full' });
  const readOnly = await v.write<{ key: string; secret: string }>('CreateApiKey', { name: 'aud-read', access: 'View' });
  const local = (await v.read<any[]>('ListServers'))[0];
  const narrow = await v.write<{ key: string; secret: string }>('CreateApiKey', {
    name: 'aud-narrow',
    resources: [{ type: 'Server', id: local.id }],
  });
  const withKey = (k: { key: string; secret: string }) => caller({ 'x-api-key': k.key, 'x-api-secret': k.secret });
  const viaKey = await withKey(full)<{ events: AuditEvent[] }>('read', 'ListAuditEvents', { limit: 5 });
  assert.ok(viaKey.events.length > 0);
  for (const k of [readOnly, narrow]) {
    for (const [name, p] of READS)
      await assert.rejects(
        withKey(k)('read', name, p),
        (e: any) => e.status === 403 && e.code === 'err.audit.aLimitedKeyReadsNoAuditLog',
        `${name} with a limited key`,
      );
    await assert.rejects(withKey(k)('execute', 'ExportAuditEvents', { from: 0, to: Date.now() }), /403/);
    assert.equal((await fetch(`${v.url}/audit-export/${file}`, { headers: { 'x-api-key': k.key, 'x-api-secret': k.secret } })).status, 403);
  }
  // what the Manage key did says which key did it (its public id), and that it came by the API
  const from2 = await headSeq();
  await withKey(full)('write', 'CreateLocalUser', { username: 'aud-by-key', password: 'aud-by-key-password-1' });
  const byKey = (await since(from2)).find((x) => x.action === 'user.created')!;
  assert.deepEqual(
    { type: byKey.actor_type, credential: byKey.credential, via: byKey.via, target: byKey.target_name },
    { type: 'api_key', credential: full.key, via: 'api', target: 'aud-by-key' },
  );
  assert.ok(!readAuditFile().includes(full.secret));
});

test('writes through the API: a disabled user (user.disabled, their sessions revoked), the settings, filters and paging', async () => {
  const u = await user('aud-bob', 'aud-bob-password-1');
  const from = await headSeq();
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: false });
  const e = await since(from);
  const disabled = e.find((x) => x.action === 'user.disabled')!;
  assert.deepEqual(
    { actor: disabled.actor_name, target: disabled.target_name, id: disabled.target_id, was: disabled.details.was },
    { actor: 'admin', target: 'aud-bob', id: u.id, was: 'true' },
  );
  assert.ok(disabled.run_id, 'the event names the run of the same change');
  assert.equal((await v.read<any>('GetRun', { id: disabled.run_id })).operation, 'UpdateUserCreateRights');
  const revoked = e.find((x) => x.action === 'session.revoked')!;
  assert.deepEqual(
    { target: revoked.target_name, reason: revoked.details.reason, count: revoked.details.count },
    { target: 'aud-bob', reason: 'disabled', count: 1 },
  );
  await assert.rejects(u.call('read', 'GetVersion'), /401/);
  // the retention is a setting: said in the log, refused when it is no number of days
  await assert.rejects(v.write('UpdateAuditSettings', { keep_days: -1 }), /400/);
  await assert.rejects(v.write('UpdateAuditSettings', { keep_days: 1.5 }), /400/);
  await v.write('UpdateAuditSettings', { keep_days: 30 });
  assert.equal((await v.read<any>('GetAuditSettings')).keep_days, 30);
  await v.write('UpdateAuditSettings', { keep_days: 365 });
  // filters
  const mine = (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { target: 'aud-bob', limit: 500 })).events;
  assert.ok(mine.length >= 3 && mine.every((x) => x.target_name === 'aud-bob'));
  assert.ok(
    (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { outcome: 'failure', limit: 500 })).events.every(
      (x) => x.outcome === 'failure',
    ),
  );
  assert.ok(
    (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: ['session.revoked'], limit: 500 })).events.every(
      (x) => x.action === 'session.revoked',
    ),
  );
  assert.deepEqual((await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: ['no.such.action'] })).events, []);
  assert.ok(
    (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { q: 'aud-b%', limit: 500 })).events.length === 0,
    'a % in the search is a character, not a wildcard',
  );
  // paging back by seq gives every event once
  const all = await events();
  const paged: number[] = [];
  let before_seq: number | undefined;
  for (;;) {
    const page = (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { limit: 7, before_seq })).events;
    paged.push(...page.map((x) => x.seq));
    if (page.length < 7) break;
    before_seq = page.at(-1)!.seq;
  }
  assert.deepEqual(
    paged.filter((s) => s <= all.at(-1)!.seq),
    all.map((x) => x.seq).reverse(),
  );
  assert.ok(paged.length <= 10_000);
  // Follow a burst through several pages without skipping the first part of the burst.
  const end = all.at(-1)!.seq + 1;
  for (const outcome of [undefined, 'success']) {
    const expected = all.filter((x) => !outcome || x.outcome === outcome).map((x) => x.seq);
    const readPage = (after_seq: number) =>
      v.read<{ events: AuditEvent[]; has_more: boolean }>('ListAuditEvents', { after_seq, before_seq: end, outcome, limit: 3 });
    let cursor = 0;
    for (let i = 0; i < expected.length; i += 3) {
      const page = await readPage(cursor);
      assert.deepEqual(
        page.events.map((x) => x.seq),
        expected.slice(i, i + 3).reverse(),
      );
      assert.equal(page.has_more, i + 3 < expected.length);
      cursor = page.events[0]!.seq;
    }
    const idle = await readPage(cursor);
    assert.deepEqual(idle.events, []);
    assert.equal(idle.has_more, false);
  }
  // and the chain a running Core wrote through all of the above verifies, anchors and all
  const verdict = await v.read<any>('VerifyAuditChain');
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  assert.equal(verdict.checked >= all.length, true);
  await sleep(0);
});

test('the audit log is searched by the words a row shows, sent as the actions they stand for', async () => {
  const find = async (p: object) => (await v.read<any>('ListAuditEvents', { limit: 200, ...p })).events;
  assert.equal((await find({ q: 'signed in' })).length, 0, 'Core knows no translated words');
  const hits = await find({ q: 'signed in', q_actions: ['auth.sign_in.succeeded', 'no.such.action'] });
  assert.ok(hits.length > 0);
  assert.deepEqual([...new Set(hits.map((e: any) => e.action))], ['auth.sign_in.succeeded']);
  // the other filters still hold
  assert.equal((await find({ q: 'signed in', q_actions: ['auth.sign_in.succeeded'], outcome: 'denied' })).length, 0);
});
