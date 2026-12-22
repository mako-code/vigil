/**
 * The refusal a non-admin's API key gets when it reads a secret's value says the true reason: a key like it reads only
 * inside its reveal paths, so one with none is told it has none and one outside them is told so, never to enter a
 * secrets password, which cannot help it, set or not. `vigil secrets get` with such a key does not ask for that
 * password either. Making a share link from a stored secret reads its value, so CreateSecretShare gives the same
 * refusals. A Core on a free port; its person and environment carry the run's tag.
 */
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PW = `skr-secrets-Pw-${RUN}-1!`;
const VALUE = `skr-value-${RUN}`;
const USER = `skr-ana-${RUN}`;
type Key = { key: string; secret: string };
let v: Vigil;
let ana: Awaited<ReturnType<Vigil['as']>>;
const tmp = mkdtempSync(join(tmpdir(), 'vigil-skr-'));

/** A call with an API key: its status and Core's error code, or its data. */
const keyCall = async (k: Key, name: string, params: object) => {
  const r = await fetch(`${v.url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
    body: JSON.stringify(params),
  });
  return { status: r.status, body: (await r.json()) as { code?: string; error?: string; value?: string } };
};
const at = { path: '/app', name: 'TOKEN', env: 'staging' };

function cli(k: Key, args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string; err: string }>((res) => {
    const p = spawn(process.execPath, [join(ROOT, 'packages/cli/src/main.ts'), ...args], {
      cwd: tmp,
      env: {
        ...process.env,
        VIGIL_URL: v.url,
        VIGIL_API_KEY: k.key,
        VIGIL_API_SECRET: k.secret,
        XDG_CONFIG_HOME: tmp,
        NO_COLOR: '1',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    p.stdout!.on('data', (d) => (out += d));
    p.stderr!.on('data', (d) => (err += d));
    p.on('exit', (code) => res({ code: code ?? 1, out, err }));
  });
}

before(async () => {
  v = await startCore({ approveSignUps: true });
  ana = await v.as(USER, 'skr-ana-password-1');
  const anaId = (await v.read<any[]>('ListUsers', {})).find((u) => u.username === USER).id;
  await v.write('UpdateUserCreateRights', { user: anaId, enabled: true }).catch(() => {});
  ana = await v.as(USER, 'skr-ana-password-1');
  await v.write('CreateSecretEnvironment', { name: 'Staging' });
  await v.write('SetSecrets', { env: 'staging', changes: [{ path: '/app', name: 'TOKEN', value: VALUE }] });
  await v.write('SetSecrets', { env: 'staging', changes: [{ path: '/other', name: 'TOKEN', value: `${VALUE}-other` }] });
  for (const pattern of ['staging:/app/**', 'staging:/other/**'])
    await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern, level: 'View', reveal: true });
});
after(async () => {
  await v?.stop();
  rmSync(tmp, { recursive: true, force: true });
});

test("a non-admin's key is told it reads only inside its reveal paths, never to enter a secrets password", async () => {
  // she holds Reveal: signed in, she reads the value (no secrets password is set)
  assert.equal((await ana.write<{ value: string }>('RevealSecret', at)).value, VALUE);
  const whole = await ana.write<Key>('CreateApiKey', { name: 'skr whole' });
  const paths = await ana.write<Key>('CreateApiKey', { name: 'skr paths', access: 'View', reveal_paths: ['staging:/app/**'] });
  // a share link needs a key with Manage access: one with reveal paths, to share from
  const sharer = await ana.write<Key>('CreateApiKey', { name: 'skr share', reveal_paths: ['staging:/app/**'] });
  const refused = async (k: Key, p: object, code: string, call = 'RevealSecret') => {
    const r = await keyCall(k, call, call === 'CreateSecretShare' ? { from: p, hours: 1 } : p);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.code, code, r.body.error);
    assert.doesNotMatch(r.body.error ?? '', /Enter the secrets password/);
  };
  for (const pass of ['no secrets password', 'a secrets password set'] as const) {
    if (pass === 'a secrets password set') await v.write('SetSecretsPassword', { password: PW });
    // (a key below Manage access with no reveal paths makes no writes at all, RevealSecret among them: it is told that)
    await refused(whole, at, 'err.secrets.keyHasNoRevealPaths');
    await refused(paths, { ...at, path: '/other' }, 'err.secrets.outsideKeyRevealPaths');
    // inside its paths it reads, with no secrets password either way
    assert.equal((await keyCall(paths, 'RevealSecret', at)).body.value, VALUE, pass);
    // a share link of the stored value is the same read, refused for the same reason
    await refused(whole, at, 'err.secrets.keyHasNoRevealPaths', 'CreateSecretShare');
    await refused(sharer, { ...at, path: '/other' }, 'err.secrets.outsideKeyRevealPaths', 'CreateSecretShare');
    const link = await keyCall(sharer, 'CreateSecretShare', { from: at, hours: 1 });
    assert.equal(link.status, 200, JSON.stringify(link.body));
    // the CLI says the same, and asks for no password (it would unlock, and the retry would fail the same)
    const got = await cli(whole, ['secrets', 'get', 'TOKEN', '--env', 'staging', '--path', '/app'], { VIGIL_SECRETS_PASSWORD: PW });
    assert.notEqual(got.code, 0);
    assert.equal(got.out, '');
    assert.match(got.err, /has no reveal paths/, got.err);
    assert.doesNotMatch(got.err, /nothing to unlock|Secrets unlocked|Secrets password:/, got.err);
  }
  // an admin's own whole key still needs the secrets password, and is told so
  const admins = await v.write<Key>('CreateApiKey', { name: 'skr admin' });
  await v.write('LockSecrets').catch(() => {});
  const r = await keyCall(admins, 'RevealSecret', at);
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'err.secrets.unlockFirst');
});
