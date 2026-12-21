/**
 * Sealed secrets and the secrets password, replayed as an attacker would. Docker: the dind at tcp://127.0.0.1:23750
 * only (no container is made here).
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RUN, startCore, testPort, type Vigil, secretValue } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const P = `sr15-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PW = 'sr15-secrets-password-1';

let v: Vigil;
let sink: Server;
let sinkUrl = '';
const got: { path: string; body: string }[] = [];
async function person(username: string, password: string) {
  await v.as(username, password);
  const u = (await v.read<any[]>('ListUsers')).find((x) => x.username === username);
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  return { id: u.id as string, c: await v.as(username, password) };
}
async function arrived(part: string) {
  for (let i = 0; i < 50; i++, await sleep(100)) if (got.some((g) => g.path.includes(part) || g.body.includes(part))) return true;
  return false;
}

before(async () => {
  sink = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ path: req.url ?? '', body });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
  sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;
  v = await startCore({ port: 9310, env: { DOCKER_HOST: DIND } });
});
after(async () => {
  await v?.stop();
  sink?.close();
});

test('a value typed as vault:… by someone with Manage is kept as typed and breaks no read', async () => {
  const { id, c: bob } = await person(`${P}bob`, 'sr15-bob-password');
  const d = await v.write('CreateApp', { name: `${P}m1`, config: { source: 'image', service: { image: 'busybox:1.37' } } });
  const other = await v.write('CreateApp', {
    name: `${P}m1-other`,
    config: { source: 'image', service: { image: 'busybox:1.37' }, webhook_secret: 'sr15-m1-hook' },
  });
  try {
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id },
      resource_target: { type: 'App', id: d.id },
      permission: 'Manage',
    });
    // what the database keeps for a sealed value, typed by hand: stored as is, it would make every read of the
    // deployment (and every list holding it) fail with "Core cannot open its sealed …"
    const crafted = 'vault:v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    await bob.write('UpdateApp', { app: d.id, config: { webhook_secret: crafted } });
    assert.equal((await v.read<any[]>('ListApps')).filter((x) => x.name.startsWith(`${P}m1`)).length, 2, 'the list of deployments broke');
    assert.equal((await v.read('GetApp', { app: d.id })).config.webhook_secret, crafted, 'the value typed came back otherwise');
    // another resource's sealed blob, moved over: it does not open here (bound to its row), and is taken as typed
    const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
    const blob = JSON.parse((db.prepare('SELECT config FROM resources WHERE id = ?').get(other.id) as { config: string }).config)
      .webhook_secret as string;
    db.close();
    assert.match(blob, /^vault:v1\./);
    await bob.write('UpdateApp', { app: d.id, config: { webhook_secret: blob } });
    const back = (await v.read('GetApp', { app: d.id })).config.webhook_secret;
    assert.equal(back, blob, 'a blob moved from another row opened there');
    assert.notEqual(back, 'sr15-m1-hook');
  } finally {
    await v.write('DeleteApp', { app: d.id }).catch(() => {});
    await v.write('DeleteApp', { app: other.id }).catch(() => {});
  }
});

test('an alerter moved to a new address without its token given again is refused (not only when sent masked)', async () => {
  const token = 'sr15-l1-bot-token-Hq72';
  const a = await v.write('CreateNotificationChannel', {
    name: `${P}l1`,
    config: { alert_types: ['Test'], endpoint: { type: 'Telegram', params: { token, chat_id: '1' } } },
  });
  try {
    // the token left out (deepMerge keeps the stored one): saved, the test would go to the new address with it
    await assert.rejects(
      v.write('UpdateNotificationChannel', { channel: a.id, config: { endpoint: { params: { url: sinkUrl } } } }),
      /400.*token/,
    );
    await assert.rejects(
      v.write('UpdateNotificationChannel', { channel: a.id, config: { endpoint: { params: { url: sinkUrl, token: '********' } } } }),
      /400.*token/,
    );
    // another type at the same address is a new address too
    await assert.rejects(v.write('UpdateNotificationChannel', { channel: a.id, config: { endpoint: { type: 'Gotify' } } }), /400.*token/);
    await v.run('TestNotificationChannel', { channel: a.id }, 30_000).catch(() => {});
    assert.ok(!(await arrived(token)), 'the token reached the new address');
    // given again, it moves
    await v.write('UpdateNotificationChannel', {
      channel: a.id,
      config: { endpoint: { params: { url: sinkUrl, token: 'sr15-l1-new-token' } } },
    });
    const u = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
    assert.ok(u.success, v.logsOf(u));
    assert.ok(await arrived('sr15-l1-new-token'));
  } finally {
    await v.write('DeleteNotificationChannel', { channel: a.id }).catch(() => {});
  }
});

test('a backup from before the secrets password is restored with the password kept', async () => {
  const c = await startCore({ port: 9311 });
  try {
    const b = await c.run('BackupCoreDatabase', {});
    assert.ok(b.success, c.logsOf(b));
    const file = (await c.read<any[]>('ListCoreBackups'))[0].file;
    await c.write('SetSecretsPassword', { password: PW });
    const r = await c.run('RestoreCoreDatabase', { password: 'test-admin-pw', file });
    assert.ok(r.success, c.logsOf(r));
    const staged = new DatabaseSync(join(c.dataDir, 'restore-pending.db'), { readOnly: true });
    const row = staged.prepare("SELECT value FROM kv WHERE key = 'secrets_password'").get() as { value: string } | undefined;
    staged.close();
    assert.ok(row, 'the restored database has no secrets password: every admin would see secrets as typed after the restart');
    assert.match(JSON.parse(row!.value).hash, /^scrypt\$/);
    assert.match(c.logsOf(r), /secrets password/i);
  } finally {
    await c.stop();
  }
});

test('a sync YAML shown masked cannot be saved back over the secrets it holds', async () => {
  const text = `kind: Secret\nname: SR15_SYNC\nvalue: sr15-sync-secret-Rt55\n`;
  // a Core of its own (the password is set on v by a later test)
  const c = await startCore({ port: 9312 });
  try {
    const s2 = await c.write('CreateBlueprint', { name: `${P}l3`, config: { file_contents: text } });
    await c.write('CreateSecret', { name: 'SR15_SYNC', value: 'x', is_secret: true });
    await c.write('SetSecretsPassword', { password: PW });
    const shown = (await c.read('GetBlueprint', { blueprint: s2.id })).config.file_contents as string;
    assert.ok(!shown.includes('sr15-sync-secret-Rt55'));
    assert.match(shown, /\*{8}/);
    // saved, the sync's own text would lose the secret for good
    await assert.rejects(
      c.write('UpdateBlueprint', { blueprint: s2.id, config: { file_contents: `${shown}\n# an edit\n` } }),
      /403.*secrets password/,
    );
    await c.write('UnlockSecrets', { password: PW });
    assert.equal((await c.read('GetBlueprint', { blueprint: s2.id })).config.file_contents, text);
    // with a grant it is the text itself, and saving it is fine
    await c.write('UpdateBlueprint', { blueprint: s2.id, config: { file_contents: `${text}# an edit\n` } });
  } finally {
    await c.stop();
  }
});

test('an admin made a non-admin and back loses the reveal grant', async () => {
  const c = await startCore({ port: 9313 });
  try {
    await c.write('CreateSecret', { name: 'SR15_I1', value: 'sr15-i1-secret', is_secret: true });
    await c.write('SetSecretsPassword', { password: PW });
    await c.as('sr15-ann', 'sr15-ann-password');
    const ann = (await c.read<any[]>('ListUsers')).find((x) => x.username === 'sr15-ann');
    await c.write('UpdateUserCreateRights', { user: ann.id, enabled: true });
    await c.write('UpdateUserAdmin', { user: ann.id, admin: true });
    const a = await c.as('sr15-ann', 'sr15-ann-password');
    await a.write('UnlockSecrets', { password: PW });
    assert.equal(await secretValue(a, 'SR15_I1'), 'sr15-i1-secret');
    await c.write('UpdateUserAdmin', { user: ann.id, admin: false });
    assert.equal(await secretValue(a, 'SR15_I1'), '********');
    await c.write('UpdateUserAdmin', { user: ann.id, admin: true });
    assert.equal(await secretValue(a, 'SR15_I1'), '********', 'the grant came back with the admin flag');
  } finally {
    await c.stop();
  }
});

// ------------------------------------------------------------------ the documented limit, and the grant itself
test('the secrets password guards reading, not using: an admin without a grant can still send a secret somewhere (documented)', async () => {
  await v.write('CreateSecret', { name: 'SR15_USE', value: 'sr15-used-secret-Mw31', is_secret: true });
  await v.write('SetSecretsPassword', { password: PW }).catch(() => {});
  await v.write('LockSecrets', {});
  assert.equal(await secretValue(v, 'SR15_USE'), '********');
  const a = await v.write('CreateNotificationChannel', {
    name: `${P}l4`,
    config: { alert_types: ['Test'], endpoint: { type: 'Custom', params: { url: `${sinkUrl}/use/\${{ secrets.SR15_USE }}` } } },
  });
  try {
    const u = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
    assert.ok(u.success, v.logsOf(u));
    assert.ok(
      await arrived('sr15-used-secret-Mw31'),
      'interpolation of a secret is not what the password guards; docs/EVIDENCE.md says so',
    );
    assert.ok(!v.logsOf(u).includes('sr15-used-secret-Mw31'), 'the log is redacted');
  } finally {
    await v.write('DeleteNotificationChannel', { channel: a.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ Core started again on its store
async function bootCore(dataDir: string, port: number) {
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
  return {
    up,
    out: () => out,
    stop: async () => {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await once(proc, 'exit');
      }
    },
  };
}

test('at start: a value that does not open (sealed with another key, or typed so) never stops Core', async () => {
  const c = await startCore({ port: 9314, keep: true });
  const dir = c.dataDir;
  let again: Awaited<ReturnType<typeof bootCore>> | undefined;
  try {
    const d = await c.write('CreateApp', { name: `${P}l5`, config: { source: 'image', service: { image: 'busybox:1.37' } } });
    await c.stop();
    await sleep(300);
    const db = new DatabaseSync(join(dir, 'vigil.db'));
    // at start: a value that does not open (sealed with another key, or typed so) never stops Core
    db.prepare(
      "UPDATE resources SET config = json_set(config, '$.webhook_secret', 'vault:v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') WHERE id = ?",
    ).run(d.id);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    again = await bootCore(dir, testPort(9315));
    assert.ok(again.up, again.out());
    const base = again.out().match(/on (http:\/\/127\.0\.0\.1:\d+)/)![1];
    const login = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const list = await fetch(`${base}/api/v1/ListApps`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: '{}',
    });
    assert.equal(list.status, 200, await list.clone().text());
    assert.ok(((await list.json()) as any[]).some((x) => x.id === d.id));
  } finally {
    await again?.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a masked export applied by a sync keeps every stored secret (variables, webhook secrets, alerter endpoints)', async () => {
  const c = await startCore({ port: 9318 });
  try {
    await c.write('CreateSecret', { name: 'SR15_M2', value: 'sr15-m2-secret-Fa18', is_secret: true });
    const d = await c.write('CreateApp', {
      name: `${P}m2`,
      config: { source: 'image', service: { image: 'busybox:1.37' }, webhook_secret: 'sr15-m2-hook-Lk40' },
    });
    const a = await c.write('CreateNotificationChannel', {
      name: `${P}m2`,
      config: { enabled: false, endpoint: { type: 'Telegram', params: { token: 'sr15-m2-bot-Gq51', chat_id: '1' } } },
    });
    await c.write('SetSecretsPassword', { password: PW });
    // the export an admin without a grant gets (the UI says applying it keeps the stored secrets)
    const yaml = (await c.read('ExportAllResources', { include_secrets: true })).yaml as string;
    for (const x of ['sr15-m2-secret-Fa18', 'sr15-m2-hook-Lk40', 'sr15-m2-bot-Gq51']) assert.ok(!yaml.includes(x), x);
    // the secret variable's value is left out, the webhook secret written as ********
    assert.match(yaml, /^kind: Secret\nname: SR15_M2$/m);
    assert.match(yaml, /^ {2}webhook_secret: "?\*{8}"?$/m);
    const s = await c.write('CreateBlueprint', { name: `${P}m2-sync`, config: { file_contents: yaml, include_secrets: true } });
    const run = await c.run('ApplyBlueprint', { blueprint: s.id }, 60_000);
    assert.ok(run.success, c.logsOf(run));
    await c.write('UnlockSecrets', { password: PW });
    assert.equal(await secretValue(c, 'SR15_M2'), 'sr15-m2-secret-Fa18', 'the sync wrote ******** over the secret variable');
    assert.equal((await c.read('GetApp', { app: d.id })).config.webhook_secret, 'sr15-m2-hook-Lk40', 'the sync emptied the webhook secret');
    assert.equal((await c.read('GetNotificationChannel', { channel: a.id })).config.endpoint.params.token, 'sr15-m2-bot-Gq51');
  } finally {
    await c.stop();
  }
});

test('an admin without a reveal grant cannot read a secret by making it a plain variable', async () => {
  const c = await startCore({ port: 9319 });
  try {
    await c.write('CreateSecret', { name: 'SR15_M3', value: 'sr15-m3-secret-Ue62', is_secret: true });
    await c.write('SetSecretsPassword', { password: PW });
    await assert.rejects(c.write('UpdateSecretSettings', { name: 'SR15_M3', is_secret: false }), /403.*secrets password/);
    assert.equal(await secretValue(c, 'SR15_M3'), '********');
    // nor through a sync that declares it plain
    const s = await c.write('CreateBlueprint', {
      name: `${P}m3-sync`,
      config: { file_contents: 'kind: Secret\nname: SR15_M3\nvalue: "********"\nis_secret: false\n', include_secrets: true },
    });
    await c.run('ApplyBlueprint', { blueprint: s.id }, 60_000);
    const gv = await c.read('GetSecret', { name: 'SR15_M3' });
    assert.ok(gv.is_secret, 'a sync made the secret plain for an admin without a grant');
    assert.equal(gv.values.base.value, undefined);
    assert.equal(await secretValue(c, 'SR15_M3'), '********');
    // with a grant it may
    await c.write('UnlockSecrets', { password: PW });
    assert.equal(await secretValue(c, 'SR15_M3'), 'sr15-m3-secret-Ue62');
    await c.write('UpdateSecretSettings', { name: 'SR15_M3', is_secret: false });
  } finally {
    await c.stop();
  }
});
