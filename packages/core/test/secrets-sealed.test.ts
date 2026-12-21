/**
 * Secrets at rest and the secrets password: every secret the database keeps is sealed with the vault
 * key (at-rest.ts), old plain ones are sealed on start, and Core still interpolates, deploys, verifies webhooks, sends
 * alerts and checks two-step codes with them. Once a secrets password is set, a secret is shown as typed only with a
 * reveal grant (secrets-lock.ts); the recovery key resets the password and is replaced when used.
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RUN, startCore, testDataDir, testPort, type Vigil, secretValue } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const P = `vigil-test-sls-${RUN}-`;
const CI_IMAGE = `localhost:1/${P}ci:1`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) => execFileSync('docker', ['-H', DIND, ...args], { encoding: 'utf8' }).trim();

// every value here is one a stolen database must not show
const S = {
  variable: 'sls-secret-variable-Qz81kP',
  scoped: 'sls-secret-scoped-Wm42xT',
  variable2: 'sls-secret-second-Hb77cN',
  hook: 'sls-webhook-secret-Lr09dF',
  alertUrlToken: 'slsAlertUrlToken0Ux3',
  alertSecret: 'sls-alert-signing-Yv55jA',
  smtp: 'sls-smtp-password-Ke26pV',
  bot: 'sls-bot-token-Ns18gC',
  updated: 'sls-updated-secret-Pa64mR',
  madeSecret: 'sls-made-secret-later-Jd93qS',
  syncYaml: 'sls-sync-yaml-secret-Gt47wE',
};
const SECRETS_PW = 'sls-secrets-password-1';
const NEW_PW = 'sls-secrets-password-2';
const RESET_PW = 'sls-secrets-password-3';

let v: Vigil;
/** A person signed up and enabled by the admin, signed in. */
async function person(username: string, password: string) {
  await v.as(username, password);
  const u = (await v.read<any[]>('ListUsers')).find((x) => x.username === username);
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  return v.as(username, password);
}
let sink: Server;
let sinkUrl = '';
const got: { path: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];

before(async () => {
  sink = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ path: req.url ?? '', headers: req.headers, body });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
  sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;
  v = await startCore({ port: 9300, env: { DOCKER_HOST: DIND } });
});
after(async () => {
  try {
    for (const id of docker('ps', '-aq', '--filter', `name=${P}`).split('\n').filter(Boolean)) docker('rm', '-f', id);
  } catch {}
  await v?.stop();
  sink?.close();
});

/** Every file of the database (as a copy would take them), checkpointed first so the WAL is in the file. */
function databaseBytes(dir: string): string {
  const db = new DatabaseSync(join(dir, 'vigil.db'));
  try {
    db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  } catch {}
  db.close();
  return ['vigil.db', 'vigil.db-wal', 'vigil.db-shm']
    .filter((f) => existsSync(join(dir, f)))
    .map((f) => readFileSync(join(dir, f)).toString('latin1'))
    .join('\n');
}
function assertNoSecretIn(bytes: string, values: string[], where: string) {
  for (const s of values) assert.ok(!bytes.includes(s), `${where} holds ${s} as typed`);
}

// ------------------------------------------------------------------ at rest
test('a copy of the database holds no secret as typed: variables, webhook secrets, alerter endpoints, a sync YAML, after updates and deletes', async () => {
  await v.write('CreateSecret', { name: 'SLS_SECRET', value: S.variable, is_secret: true });
  await v.write('CreateSecret', { name: 'SLS_PLAIN', value: 'sls-plain-is-fine', is_secret: false });
  await v.write('CreateSecret', { name: 'SLS_GONE', value: S.variable2, is_secret: true });
  await v.write('SetSecrets', { target: { type: 'Server', id: 'local' }, changes: [{ name: 'SLS_SECRET', value: S.scoped }] });
  // a plain variable made secret later: its value is sealed from then on
  await v.write('CreateSecret', { name: 'SLS_LATER', value: S.madeSecret, is_secret: false });
  await v.write('UpdateSecretSettings', { name: 'SLS_LATER', is_secret: true });
  // an update and a delete leave nothing behind
  await v.write('SetSecrets', { changes: [{ name: 'SLS_SECRET', value: S.updated }] });
  await v.write('SetSecrets', { changes: [{ name: 'SLS_SECRET', value: S.variable }] });
  await v.write('DeleteSecret', { name: 'SLS_GONE' });

  const d = await v.write('CreateApp', {
    name: `${P}hooked`,
    config: { server_id: 'local', source: 'image', service: { image: 'busybox:1.37' }, webhook_secret: S.hook, deploy_on: { ci: true } },
  });
  const a1 = await v.write('CreateNotificationChannel', {
    name: `${P}custom`,
    config: {
      alert_types: ['Test'],
      endpoint: { type: 'Custom', params: { url: `${sinkUrl}/hook/${S.alertUrlToken}`, secret: S.alertSecret } },
    },
  });
  const a2 = await v.write('CreateNotificationChannel', {
    name: `${P}mail`,
    config: {
      enabled: false,
      endpoint: {
        type: 'Email',
        params: {
          smtp_host: 'mail.sls.invalid',
          smtp_user: 'u',
          smtp_password: S.smtp,
          email: 'a@sls.invalid',
          smtp_from: 'b@sls.invalid',
        },
      },
    },
  });
  const a3 = await v.write('CreateNotificationChannel', {
    name: `${P}bot`,
    config: { enabled: false, endpoint: { type: 'Telegram', params: { token: S.bot, chat_id: '1' } } },
  });
  const sync = await v.write('CreateBlueprint', {
    name: `${P}sync`,
    config: { file_contents: `kind: Secret\nname: SLS_FROM_SYNC\nvalue: ${S.syncYaml}\n` },
  });
  try {
    // Core reads them back as typed (no secrets password yet: an admin sees them)
    assert.equal(await secretValue(v, 'SLS_SECRET'), S.variable);
    assert.equal(await secretValue(v, 'SLS_SECRET', { target: { type: 'Server', id: 'local' } }), S.scoped);
    assert.equal(await secretValue(v, 'SLS_LATER'), S.madeSecret);
    assert.equal((await v.read('GetApp', { app: d.id })).config.webhook_secret, S.hook);
    assert.equal((await v.read('GetNotificationChannel', { channel: a2.id })).config.endpoint.params.smtp_password, S.smtp);

    const bytes = databaseBytes(v.dataDir);
    assertNoSecretIn(bytes, Object.values(S), 'the database');
    assert.ok(bytes.includes('sls-plain-is-fine'), 'a plain variable stays as typed (it is not a secret)');
    // and the rows hold the vault's mark
    const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
    // a stored secret's value is sealed under its environment's data key (v2), every version of it; the data key
    // itself under the vault key
    const vals = (
      db
        .prepare(
          "SELECT v.value FROM secret_versions v JOIN secrets s ON s.id = v.secret_id WHERE s.name IN ('SLS_SECRET', 'SLS_GONE', 'SLS_LATER') AND v.removed = 0",
        )
        .all() as { value: string }[]
    ).map((r) => r.value);
    const dataKey = (db.prepare("SELECT data_key FROM secret_environments WHERE id = 'base'").get() as { data_key: string }).data_key;
    const cfg = JSON.parse((db.prepare('SELECT config FROM resources WHERE id = ?').get(d.id) as { config: string }).config);
    db.close();
    assert.ok(vals.length >= 6, `only ${vals.length} versions`);
    for (const val of vals) assert.match(val, /^v2\.[0-9a-f]{12}\./);
    assert.match(dataKey, /^vault:v1\./);
    assert.match(cfg.webhook_secret, /^vault:v1\./);
  } finally {
    for (const [w, id] of [
      ['DeleteNotificationChannel', a1.id],
      ['DeleteNotificationChannel', a2.id],
      ['DeleteNotificationChannel', a3.id],
      ['DeleteApp', d.id],
      ['DeleteBlueprint', sync.id],
    ] as const)
      await v.write(w, { [w === 'DeleteBlueprint' ? 'sync' : w.slice(6).toLowerCase()]: id }).catch(() => {});
  }
  // deleting them leaves nothing as typed either (secure_delete, and they never were)
  assertNoSecretIn(databaseBytes(v.dataDir), [S.hook, S.alertSecret, S.smtp, S.bot, S.syncYaml], 'the database after deletes');
});

// ------------------------------------------------------------------ still working
test('sealed secrets still work: a deploy interpolates one, a webhook verifies with one, an alert is signed with one', async () => {
  await v.write('CreateSecret', { name: 'SLS_DEPLOY', value: 'sls-deployed-value-Rr12', is_secret: true }).catch(() => {});
  const d = await v.write('CreateApp', {
    name: `${P}dep`,
    config: {
      server_id: 'local',
      source: 'image',
      service: {
        image: 'busybox:1.37',
        container_name: `${P}dep`,
        networks: 'none',
        command: 'sleep 3600',
        restart: 'no',
        stop_timeout_s: 1,
      },
      environment: 'SLS_ENV=${{ secrets.SLS_DEPLOY }}',
      webhook_secret: S.hook,
      deploy_on: { ci: true },
    },
  });
  try {
    const u = await v.run('DeployApp', { app: d.id }, 120_000);
    assert.ok(u.success, v.logsOf(u));
    const env = docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', `${P}dep`);
    assert.match(env, /SLS_ENV=sls-deployed-value-Rr12/);
    assert.ok(!v.logsOf(u).includes('sls-deployed-value-Rr12'), 'the secret is in the deploy log');

    // the webhook: a body signed with the sealed secret is taken, one signed with another is not
    const ci = `/listener/custom/app/${d.id}/deploy`;
    // a CI's image is pulled whatever the pull policy: one only this dind has (its registry never answers), so the
    // deploy the webhook starts never reaches Docker Hub and runs the local copy
    docker('tag', 'busybox:1.37', CI_IMAGE);
    const body = JSON.stringify({ image: CI_IMAGE, n: Date.now() });
    const t = Math.floor(Date.now() / 1000);
    const sign = (secret: string) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
    const post = (sig: string) =>
      fetch(`${v.url}${ci}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vigil-signature': sig }, body });
    assert.equal((await post(sign('not-the-secret'))).status, 401);
    assert.notEqual((await post(sign(S.hook))).status, 401);
  } finally {
    await v.run('DestroyApp', { app: d.id }).catch(() => {});
    await v.write('DeleteApp', { app: d.id }).catch(() => {});
    try {
      docker('rm', '-f', `${P}dep`);
    } catch {}
    try {
      docker('rmi', CI_IMAGE);
    } catch {}
  }

  const a = await v.write('CreateNotificationChannel', {
    name: `${P}signed`,
    config: {
      alert_types: ['Test'],
      endpoint: { type: 'Custom', params: { url: `${sinkUrl}/signed/${S.alertUrlToken}`, secret: S.alertSecret } },
    },
  });
  try {
    const u = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
    assert.ok(u.success, v.logsOf(u));
    let r: (typeof got)[number] | undefined;
    for (let i = 0; i < 50 && !r; i++, await sleep(100)) r = got.find((x) => x.path === `/signed/${S.alertUrlToken}`);
    assert.ok(r, 'the alert reached the sealed URL');
    const [tp, vp] = String(r!.headers['x-vigil-signature']).split(',');
    const want = createHmac('sha256', S.alertSecret)
      .update(`${tp.slice(2)}.${r!.body}`)
      .digest('hex');
    assert.equal(vp.slice(3), want, 'signed with the sealed secret');
  } finally {
    await v.write('DeleteNotificationChannel', { channel: a.id }).catch(() => {});
  }
});

// RFC 6238, computed here
function base32Decode(s: string): Buffer {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, '')) {
    value = (value << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function totp(secret: Buffer, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[19] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

test('two-step sign-in works with a sealed TOTP secret, and the database holds it sealed', async () => {
  const pw = 'sls-totp-user-password';
  const u = await person('sls-totp', pw);
  const post = (path: string, body: object, cookie = u.cookie) =>
    fetch(`${v.url}/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
  const er = await post('totp/enroll', { password: pw });
  const enroll = (await er.json()) as { secret: string };
  assert.equal(er.status, 200, JSON.stringify(enroll));
  // while pending, it is sealed too
  assert.ok(!databaseBytes(v.dataDir).includes(enroll.secret), 'the pending TOTP secret is in the database as typed');
  const key = base32Decode(enroll.secret);
  const step = Math.floor(Date.now() / 30_000);
  assert.equal((await post('totp/confirm', { code: totp(key, step) })).status, 200);
  assert.ok(!databaseBytes(v.dataDir).includes(enroll.secret), 'the TOTP secret is in the database as typed');
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  const stored = (db.prepare("SELECT totp_secret FROM users WHERE username = 'sls-totp'").get() as { totp_secret: string }).totp_secret;
  db.close();
  assert.match(stored, /^vault:v1\./);
  // sign in: the password, then a code from the next step (the one used to confirm is spent)
  const s1 = (await (await post('login', { username: 'sls-totp', password: pw }, '')).json()) as { ticket: string };
  assert.ok(s1.ticket);
  const ok = await post('mfa/totp', { ticket: s1.ticket, code: totp(key, step + 1) }, '');
  assert.equal(ok.status, 200);
});

// ------------------------------------------------------------------ the secrets password
test('the secrets password: masked without a grant, refused when wrong, a grant reveals for its session only; non-admins never', async () => {
  await v.write('CreateSecret', { name: 'SLS_REVEAL', value: S.variable, is_secret: true });
  const d = await v.write('CreateApp', {
    name: `${P}reveal`,
    config: { server_id: 'local', source: 'image', service: { image: 'busybox:1.37' }, webhook_secret: S.hook },
  });
  const a = await v.write('CreateNotificationChannel', {
    name: `${P}reveal`,
    config: { enabled: false, endpoint: { type: 'Telegram', params: { token: S.bot, chat_id: '1' } } },
  });
  const exportAll = async (c: { read: Vigil['read'] }) => (await c.read('ExportAllResources', { include_secrets: true })).yaml as string;
  const exportSome = async (c: { read: Vigil['read'] }) =>
    (
      await c.read('ExportResources', {
        targets: [
          { type: 'App', id: d.id },
          { type: 'NotificationChannel', id: a.id },
        ],
        include_secrets: true,
      })
    ).yaml as string;
  try {
    let st = await v.read('GetSecretsStatus');
    assert.equal(st.password_set, false);
    assert.equal(st.sees_secrets, true, 'without a secrets password an admin sees secrets, as before');
    // an admin's export has config secrets as typed; a secret's value is never written into a sync file
    assert.ok((await exportAll(v)).includes(S.hook));
    assert.ok(!(await exportAll(v)).includes(S.variable));

    await assert.rejects(v.write('SetSecretsPassword', { password: 'short' }), /400.*at least/);
    const set = await v.write('SetSecretsPassword', { password: SECRETS_PW });
    assert.match(set.recovery_key, /^VSRK-([A-Z2-9]{4}-){7}[A-Z2-9]{4}$/);
    await assert.rejects(v.write('SetSecretsPassword', { password: SECRETS_PW }), /409/);
    st = await v.read('GetSecretsStatus');
    assert.equal(st.password_set, true);
    assert.equal(st.sees_secrets, false);
    assert.equal(st.unlocked, false);

    // without a grant: masked everywhere an admin read them before
    const masked = async (c: Pick<Vigil, 'read' | 'write'>) => {
      assert.equal(await secretValue(c, 'SLS_REVEAL'), '********');
      assert.ok(
        !JSON.stringify([await c.read('ListStoredSecrets'), await c.read('GetSecret', { name: 'SLS_REVEAL' })]).includes(S.variable),
      );
      assert.equal((await c.read('GetApp', { app: d.id })).config.webhook_secret, '********');
      assert.equal((await c.read('GetNotificationChannel', { channel: a.id })).config.endpoint.params.token, '********');
      for (const t of [await exportAll(c), await exportSome(c)])
        assertNoSecretIn(t, [S.variable, S.hook, S.bot], 'an export without a grant');
      // a secret variable's value is left out (read back, it keeps the stored one); a config secret is ********
      assert.match(await exportAll(c), /^kind: Secret\nname: SLS_REVEAL$/m);
      assert.match(await exportSome(c), /^ {2}webhook_secret: "?\*{8}"?$/m);
    };
    await masked(v);

    // a wrong password is refused and recorded (without what was typed)
    await assert.rejects(v.write('UnlockSecrets', { password: 'not-it' }), /403/);
    const fails = await v.read<any[]>('ListActivity', { operation: 'UnlockSecrets' });
    assert.ok(
      fails.some((u) => !u.success),
      'a failed unlock is recorded in Activity',
    );

    const un = await v.write('UnlockSecrets', { password: SECRETS_PW });
    assert.ok(un.expires_at > Date.now() + 60_000);
    st = await v.read('GetSecretsStatus');
    assert.equal(st.unlocked, true);
    assert.equal(st.sees_secrets, true);
    assert.equal(await secretValue(v, 'SLS_REVEAL'), S.variable);
    assert.equal((await v.read('GetApp', { app: d.id })).config.webhook_secret, S.hook);
    assert.equal((await v.read('GetNotificationChannel', { channel: a.id })).config.endpoint.params.token, S.bot);
    for (const s of [S.hook, S.bot]) assert.ok((await exportAll(v)).includes(s), `an export with a grant lacks ${s}`);
    assert.ok(!(await exportAll(v)).includes(S.variable), 'a secret value in a sync export, even with a grant');
    for (const s of [S.hook, S.bot]) assert.ok((await exportSome(v)).includes(s), `an export of the two with a grant lacks ${s}`);

    // the grant is this session's: the same admin signed in elsewhere sees them masked
    const elsewhere = await v.as('admin', 'test-admin-pw');
    await masked(elsewhere);
    // a non-admin never: masked, and may not unlock
    const someone = await person('sls-reader', 'sls-reader-password');
    await assert.rejects(someone.write('UnlockSecrets', { password: SECRETS_PW }), /403/);
    assert.equal((await someone.read('GetSecretsStatus')).sees_secrets, false);
    // the passwords are in no run and nowhere in the database
    assertNoSecretIn(
      databaseBytes(v.dataDir),
      [SECRETS_PW, 'not-it', set.recovery_key, set.recovery_key.replace(/-/g, '')],
      'the database',
    );

    // LockSecrets ends this session's grant
    await v.write('LockSecrets', {});
    assert.equal(await secretValue(v, 'SLS_REVEAL'), '********');

    // a change needs the old password, and ends every grant
    await v.write('UnlockSecrets', { password: SECRETS_PW });
    await assert.rejects(v.write('ChangeSecretsPassword', { old_password: 'wrong-one', password: NEW_PW }), /403/);
    await v.write('ChangeSecretsPassword', { old_password: SECRETS_PW, password: NEW_PW });
    assert.equal(await secretValue(v, 'SLS_REVEAL'), '********', 'a grant outlived a password change');
    await assert.rejects(v.write('UnlockSecrets', { password: SECRETS_PW }), /403/);
    await v.write('UnlockSecrets', { password: NEW_PW });
    await v.write('LockSecrets', {});

    // the recovery key resets it; it is spent and a new one is given
    await assert.rejects(
      v.write('ResetSecretsPasswordWithRecoveryKey', { recovery_key: 'VSRK-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', password: RESET_PW }),
      /403/,
    );
    const reset = await v.write('ResetSecretsPasswordWithRecoveryKey', {
      recovery_key: set.recovery_key.toLowerCase(),
      password: RESET_PW,
    });
    assert.notEqual(reset.recovery_key, set.recovery_key);
    await assert.rejects(
      v.write('ResetSecretsPasswordWithRecoveryKey', { recovery_key: set.recovery_key, password: SECRETS_PW }),
      /403/,
      'a used recovery key worked again',
    );
    await v.write('UnlockSecrets', { password: RESET_PW });
    assert.equal(await secretValue(v, 'SLS_REVEAL'), S.variable);
    // a new recovery key (the password proves it): the one before stops working
    await assert.rejects(v.write('RotateSecretsRecoveryKey', { password: 'wrong' }), /403/);
    const rotated = await v.write('RotateSecretsRecoveryKey', { password: RESET_PW });
    assert.notEqual(rotated.recovery_key, reset.recovery_key);
    await assert.rejects(v.write('ResetSecretsPasswordWithRecoveryKey', { recovery_key: reset.recovery_key, password: RESET_PW }), /403/);
    // a masked value sent back keeps the secret
    await v.write('LockSecrets', {});
    await assert.rejects(v.write('SetSecrets', { changes: [{ name: 'SLS_REVEAL', value: '********' }] }), /400.*not a value/);
    await v.write('UpdateApp', { app: d.id, config: { webhook_secret: '********' } });
    await v.write('UnlockSecrets', { password: RESET_PW });
    assert.equal(await secretValue(v, 'SLS_REVEAL'), S.variable);
    assert.equal((await v.read('GetApp', { app: d.id })).config.webhook_secret, S.hook);

    const ops = (
      await v.read<any[]>('ListActivity', {
        operations: ['SetSecretsPassword', 'ChangeSecretsPassword', 'ResetSecretsPasswordWithRecoveryKey', 'UnlockSecrets', 'LockSecrets'],
      })
    ).map((u) => u.operation);
    for (const op of ['SetSecretsPassword', 'ChangeSecretsPassword', 'ResetSecretsPasswordWithRecoveryKey', 'UnlockSecrets', 'LockSecrets'])
      assert.ok(ops.includes(op), `no run for ${op}`);
  } finally {
    await v.write('DeleteApp', { app: d.id }).catch(() => {});
    await v.write('DeleteNotificationChannel', { channel: a.id }).catch(() => {});
  }
});

test('the CLI: vigil export asks for the secrets password (or VIGIL_SECRETS_PASSWORD); without it secrets stay masked', async () => {
  // the secrets password is RESET_PW now (the test before reset it)
  await v.write('CreateSecret', { name: 'SLS_CLI', value: 'sls-cli-secret-Vb20', is_secret: true });
  const k = await v.write('CreateApiKey', { name: 'sls-cli' });
  const cli = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string; err: string }>((res) => {
      const p = spawn(process.execPath, [join(ROOT, 'packages/cli/src/main.ts'), ...args], {
        cwd: ROOT,
        env: { ...process.env, VIGIL_URL: v.url, VIGIL_API_KEY: k.key, VIGIL_API_SECRET: k.secret, XDG_CONFIG_HOME: v.dataDir, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('exit', (code) => res({ code: code ?? 1, out, err }));
    });
  const masked = await cli(['export']);
  assert.equal(masked.code, 0, masked.err);
  assert.ok(!masked.out.includes('sls-cli-secret-Vb20'));
  assert.match(masked.err, /VIGIL_SECRETS_PASSWORD/);
  const wrong = await cli(['export'], { VIGIL_SECRETS_PASSWORD: 'not-it' });
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.err, /not the secrets password/);
  const shown = await cli(['export'], { VIGIL_SECRETS_PASSWORD: RESET_PW });
  assert.equal(shown.code, 0, shown.err);
  // with the password the export goes ahead; a secret's value is still never written into it
  assert.ok(!shown.out.includes('sls-cli-secret-Vb20'));
  assert.match(shown.out, /^kind: Secret\nname: SLS_CLI$/m);
  // the grant is the key's: unlock-secrets then a read, and lock-secrets ends it
  assert.equal((await cli(['lock-secrets'])).code, 0);
  assert.ok(!(await cli(['write', 'RevealSecret', '{"name":"SLS_CLI"}'])).out.includes('sls-cli-secret-Vb20'));
  assert.equal((await cli(['unlock-secrets'], { VIGIL_SECRETS_PASSWORD: RESET_PW })).code, 0);
  assert.ok((await cli(['write', 'RevealSecret', '{"name":"SLS_CLI"}'])).out.includes('sls-cli-secret-Vb20'));
  // a list never shows it, unlocked or not
  assert.ok(!(await cli(['read', 'ListStoredSecrets'])).out.includes('sls-cli-secret-Vb20'));
  // the browser session that made the key saw none of that
  await v.write('LockSecrets', {});
  assert.equal(await secretValue(v, 'SLS_CLI'), '********');
});

// ------------------------------------------------------------------ start, expiry, lock-out
/** Core on a data dir a test kept (stop() ends it). */
async function bootCore(dataDir: string, port: number, env: Record<string, string> = {}) {
  let out = '';
  const proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_DATA_DIR: dataDir,
      VIGIL_PORT: String(port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
      VIGIL_LOCAL_SERVER_NAME: 'local',
      VIGIL_LOCAL_AGENT: 'false',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  let up = false;
  for (let i = 0; i < 100 && !up && proc.exitCode === null; i++) {
    up = await fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (!up) await sleep(100);
  }
  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await once(proc, 'exit');
    }
  };
  return { up, out: () => out, stop };
}

test("a secret the database holds as typed is not Core's: nothing seals it at start, and nothing reads or uses it", async () => {
  const c2 = await startCore({ port: 9301, keep: true });
  const dir = c2.dataDir;
  let again: Awaited<ReturnType<typeof bootCore>> | undefined;
  try {
    const d = await c2.write('CreateApp', {
      name: `${P}old`,
      config: { source: 'image', service: { image: 'busybox:1.37' }, webhook_secret: 'sls-own-hook-Qm71-sealed' },
    });
    await c2.stop();
    await sleep(300);
    // what Core wrote is sealed
    const before = new DatabaseSync(join(dir, 'vigil.db'));
    assert.match(
      JSON.parse((before.prepare('SELECT config FROM resources WHERE id = ?').get(d.id) as { config: string }).config).webhook_secret,
      /^vault:v1\./,
    );
    // someone who can write the database (or a 0.1.0 store, which 1.0 does not read) puts values in as typed
    before.prepare("UPDATE resources SET config = json_set(config, '$.webhook_secret', ?) WHERE id = ?").run(S.hook, d.id);
    before
      .prepare("INSERT INTO git_accounts (id, domain, username, token, https) VALUES ('sls-ga', 'git.sls.example', 'sls', ?, 1)")
      .run(S.bot);
    before.close();

    const port = testPort(9302);
    again = await bootCore(dir, port);
    assert.ok(again.up, again.out());
    // no start-up pass takes them in as Core's own secrets
    assert.doesNotMatch(again.out(), /Sealed \d+ (secrets?|stored account tokens?)/);
    const login = await fetch(`http://127.0.0.1:${port}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    assert.ok(cookie, 'sign-in');
    const api = (name: string, params: object = {}) =>
      fetch(`http://127.0.0.1:${port}/api/v1/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(params),
      });
    // every list still reads (a value that does not open never stops a read)
    const list = await api('ListApps');
    assert.equal(list.status, 200, await list.clone().text());
    // and the planted webhook secret is not the app's secret: Core holds a value nobody knows in its place
    const full = (await (await api('GetApp', { app: d.id })).json()) as { config: { webhook_secret?: string } };
    assert.notEqual(full.config.webhook_secret, S.hook, 'a webhook secret planted in the database as typed is in use');
    assert.match(again.out(), /not sealed|does not open|nobody knows/i);
    const after = new DatabaseSync(join(dir, 'vigil.db'), { readOnly: true });
    const token = (after.prepare("SELECT token FROM git_accounts WHERE id = 'sls-ga'").get() as { token: string }).token;
    after.close();
    assert.equal(token, S.bot, 'the planted token was sealed as if Core had been given it');
  } finally {
    await again?.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a grant runs out; wrong passwords are slowed down and raise an alert', async () => {
  const c3 = await startCore({ port: 9303, env: { VIGIL_SECRETS_GRANT_S: '2' } });
  try {
    await c3.write('CreateSecret', { name: 'SLS_EXPIRY', value: S.variable, is_secret: true });
    await c3.write('SetSecretsPassword', { password: SECRETS_PW });
    await c3.write('UnlockSecrets', { password: SECRETS_PW });
    assert.equal(await secretValue(c3, 'SLS_EXPIRY'), S.variable);
    await sleep(2300);
    assert.equal(await secretValue(c3, 'SLS_EXPIRY'), '********', 'a grant outlived its time');
    assert.equal((await c3.read('GetSecretsStatus')).unlocked, false);

    for (let i = 0; i < 5; i++) await assert.rejects(c3.write('UnlockSecrets', { password: `wrong-${i}` }), /403/);
    // the sixth waits, even with the right password
    await assert.rejects(c3.write('UnlockSecrets', { password: SECRETS_PW }), /429/);
    const alerts = await c3.read<any[]>('ListAlerts', { query: { type: 'SecretsPasswordFailures' } });
    assert.equal(alerts.length, 1, JSON.stringify(alerts));
    assert.equal(alerts[0].data.attempts, 5);
    const failed = (await c3.read<any[]>('ListActivity', { operation: 'UnlockSecrets' })).filter((u) => !u.success);
    assert.equal(failed.length, 5);
  } finally {
    await c3.stop();
  }
});

// ------------------------------------------------------------------ the hot path
test('interpolation over 500 stored secrets: a text opens only what it names, nothing opened is kept, and it stays quick', async () => {
  const dir = testDataDir(0);
  try {
    const { initCore } = await import('../src/core.ts');
    const core = initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
    const store = await import('../src/secret-store.ts');
    const { Interpolator } = await import('../src/secrets.ts');
    const { SYSTEM_USER } = await import('../src/users.ts');
    store.submitChange({
      env: store.envOf('base'),
      items: Array.from({ length: 500 }, (_, i) => ({ path: '/', name: `V${i}`, value: `secret-value-${i}` })),
      user: SYSTEM_USER,
      source: 'api',
    });
    const text = Array.from({ length: 500 }, (_, i) => `K${i}=[[V${i}]]`).join('\n');
    const time = (t: string, n = 10) => {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) new Interpolator().text(t);
      return (performance.now() - t0) / n;
    };
    time(text, 2);
    const all = time(text);
    const one = time('K=${{ secrets.V7 }}');
    const first = new Interpolator();
    assert.match(first.text('${{ secrets.V7 }} ${{ secrets.V499 }}'), /secret-value-7 secret-value-499/);
    // only the two it named were opened and are known to it (its redact list), not the other 498
    assert.deepEqual(first.redactList().sort(), ['secret-value-499', 'secret-value-7']);
    console.log(`500 secrets: ${all.toFixed(2)} ms for a text that names them all, ${one.toFixed(3)} ms for one that names one`);
    assert.ok(all < 150, `a text naming 500 secrets took ${all} ms`);
    assert.ok(one < 5, `a text naming one secret took ${one} ms with 500 stored`);
    // this process holds the environment's data key and no value: a new Interpolator opens again from the store
    assert.deepEqual(store.heldSecretKeys(), ['base']);
    core.db.checkpoint();
    assertNoSecretIn(readFileSync(join(dir, 'vigil.db')).toString('latin1'), ['secret-value-7', 'secret-value-499'], 'the database');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
