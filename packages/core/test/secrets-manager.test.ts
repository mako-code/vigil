/**
 * Vigil's own secret manager through the API, against a real Core and the dind (names `sec-<run>-…`): who may list,
 * use, write and read a value; what is recorded; share links; the change notice; and that no value ever reaches an
 * Update, an alert, an audit event, a list or Core's log. secret-store.test.ts asks the store itself.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createDecipheriv, createCipheriv, randomBytes } from 'node:crypto';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dind } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { ensure } from './images.ts';
import { noteOf } from '../src/modules/secrets-api.ts';

const P = `sec-${RUN}-`;
const PW = 'sec-secrets-password-1';
let v: Vigil;
type Client = Pick<Vigil, 'read' | 'write' | 'execute' | 'cookie'>;
let ana: Client;
let anaId = '';
/** a second admin: nobody approves a change they asked for themselves (approvals.ts) */
let boss: Client;
/** A waiting change approved by another admin than whoever asked for it. */
const approve = async (change_id: string, by: Client = boss) =>
  by.write('ApproveRequest', {
    id: (await v.read<any[]>('ListSecretChanges', { status: 'pending' })).find((c) => c.id === change_id).approval_id,
  });
interface Key {
  key: string;
  secret: string;
}
/** Every value this file ever stores as a secret: none may show up anywhere a person or a file could read it. */
const KNOWN: string[] = [];
const secret = (label: string) => {
  const value = `S3C-${label}-${randomBytes(9).toString('base64url')}`;
  KNOWN.push(value);
  return value;
};
const keyCall =
  (k: Key) =>
  async <T = any>(kind: string, name: string, params: object = {}): Promise<T> => {
    const r = await fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
      body: JSON.stringify(params),
    });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${data?.error ?? text}`), { status: r.status });
    return data as T;
  };
const set = (c: Client | Vigil, env: string, path: string, name: string, value: string, extra: object = {}) =>
  c.write('SetSecrets', { env, changes: [{ path, name, value, ...extra }] });
/** The audit log's lines for one action: each event's own words and details (names and ids, never a value). */
const AUDIT_ACTION: Record<string, string> = {
  SecretRevealed: 'secret.revealed',
  SecretExported: 'secret.exported',
  SecretChanged: 'secret.changed',
  SecretRolledBack: 'secret.rolled_back',
  SecretShared: 'secret.shared',
  SecretShareViewed: 'secret.share_viewed',
  SecretRotated: 'secret.rotated',
  VaultRotated: 'vault.rotated',
};
const audits = async (operation: string) => {
  const action = AUDIT_ACTION[operation];
  if (action)
    return (await v.read<{ events: any[] }>('ListAuditEvents', { actions: [action], limit: 500 })).events.map(
      (e) => `${e.details.summary ?? ''} ${JSON.stringify({ ...e.details, actor: e.actor_name, ip: e.ip, target: e.target_name })}`,
    );
  const list = await v.read<any[]>('ListActivity', { operation, limit: 200 });
  const full = await Promise.all(list.map((u) => v.read<any>('GetRun', { id: u.id })));
  return full.map((u) => `${(u.logs ?? []).map((l: any) => l.stdout).join(' ')} ${u.other_data ?? ''}`);
};
const compose = (envLine: string) => ({
  server_id: 'local',
  compose:
    'services:\n  app:\n    image: busybox:1.37\n    command: ["sh","-c","echo \\"token is $TOKEN\\"; sleep 3600"]\n    environment:\n      TOKEN: ${TOKEN}\n',
  environment: envLine,
});
const appIds: string[] = [];

before(async () => {
  ensure('busybox:1.37');
  v = await startCore({ port: 9740 });
  ana = await v.as(`sec-ana-${RUN}`, 'ana-password-1');
  anaId = (await v.read<any[]>('ListUsers', {})).find((u) => u.username === `sec-ana-${RUN}`).id;
  await v.write('UpdateUserCreateRights', { user: anaId, enabled: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: anaId },
    resource_target: { type: 'Server', id: 'local' },
    permission: { level: 'View', specific: ['Attach'] },
  });
  ana = await v.as(`sec-ana-${RUN}`, 'ana-password-1');
  const b = await v.write('CreateLocalUser', { username: `sec-boss-${RUN}`, password: `boss-Pw-${RUN}-9!x` });
  await v.write('UpdateUserAdmin', { user: b.id, admin: true });
  boss = await v.as(`sec-boss-${RUN}`, `boss-Pw-${RUN}-9!x`);
  // bob: enabled, and given nothing
  await v.as(`sec-bob-${RUN}`, 'bob-password-1');
  await v.write('UpdateUserCreateRights', {
    user: (await v.read<any[]>('ListUsers', {})).find((u) => u.username === `sec-bob-${RUN}`).id,
    enabled: true,
  });
  for (const name of ['Staging', 'Production']) await v.write('CreateSecretEnvironment', { name, protected: name === 'Production' });
});
after(async () => {
  for (const id of appIds) await v.run('DestroyApp', { app: id }).catch(() => {});
  for (const id of appIds) await v.write('DeleteApp', { app: id }).catch(() => {});
  await v?.stop();
  try {
    const left = dind('ps', '-aq', '--filter', `name=${P}`).trim().split('\n').filter(Boolean);
    if (left.length) dind('rm', '-f', ...left);
  } catch {}
  // and the compose projects' networks: a test that makes one removes it
  try {
    const nets = dind('network', 'ls', '-q', '--filter', `name=${P}`).trim().split('\n').filter(Boolean);
    if (nets.length) dind('network', 'rm', ...nets);
  } catch {}
});

test('a fresh install: the base environment, three offered, the old variable calls gone, everyone may use what is not protected', async () => {
  const fresh = await startCore({ port: 9741 });
  try {
    const envs = await fresh.read('ListSecretEnvironments');
    assert.deepEqual(
      envs.environments.map((e: any) => [e.slug, e.base, e.protected, e.secrets]),
      [['base', true, false, 0]],
    );
    assert.deepEqual(envs.suggested, ['Development', 'Staging', 'Production']);
    assert.deepEqual(await fresh.read('ListStoredSecrets'), { path: '/', folders: [], secrets: [] });
    for (const [kind, name] of [
      ['read', 'ListVariables'],
      ['read', 'GetVariable'],
      ['write', 'CreateVariable'],
      ['write', 'UpdateVariableValue'],
      ['write', 'UpdateVariableIsSecret'],
      ['write', 'DeleteVariable'],
      ['write', 'SetScopedVariableValue'],
      ['write', 'DeleteScopedVariableValue'],
    ]) {
      await assert.rejects((fresh as any)[kind](name, { name: 'X' }), /404/, `${name} still answers`);
    }
    assert.equal((await fresh.read('GetSecretsPolicy')).default_use, 'everyone');
    assert.deepEqual(
      (await fresh.read<any[]>('ListSecretGrants')).map((g) => [g.subject.type, g.pattern, g.level, g.reveal]),
      [['Everyone', '*:/**', 'Operate', false]],
    );
    // an admin says otherwise, once
    await fresh.write('SetSecretsPolicy', { default_use: 'nobody' });
    assert.deepEqual(await fresh.read('ListSecretGrants'), []);
    // the policy says what is so (who may use secrets), and carries no mark of a question nobody asks
    assert.deepEqual(Object.keys(await fresh.read('GetSecretsPolicy')).sort(), ['default_use', 'sharing']);
    assert.equal((await fresh.read('GetSecretsPolicy')).default_use, 'nobody');
  } finally {
    await fresh.stop();
  }
});

test('a list never carries a secret value, for anyone: not for an admin, not unlocked, not in any reading call', async () => {
  const a = secret('list-a');
  const b = secret('list-b');
  const o = secret('list-override');
  await set(v, 'base', '/app', 'LIST_A', a);
  await set(v, 'staging', '/app', 'LIST_A', b);
  await v.write('SetSecrets', {
    env: 'base',
    target: { type: 'Server', id: 'local' },
    changes: [{ path: '/app', name: 'LIST_A', value: o }],
  });
  await set(v, 'base', '/app', 'LIST_PLAIN', 'plainly-shown', { is_secret: false });
  // no secrets password set: an admin "sees secrets" everywhere else in Vigil. Still not here.
  assert.equal((await v.read('GetSecretsStatus')).sees_secrets, true);
  const reads = async (c: Client | Vigil) =>
    JSON.stringify([
      await c.read('ListStoredSecrets'),
      await c.read('ListStoredSecrets', { path: '/app' }),
      await c.read('ListStoredSecrets', { env: 'staging', path: '/', recursive: true }),
      await c.read('GetSecret', { path: '/app', name: 'LIST_A' }),
      await c.read('ListSecretVersions', { path: '/app', name: 'LIST_A' }),
      await c.read('ListSecretChanges', {}),
      await c.read('ListSecretChanges', { env: 'staging' }),
      await c.read('DiffSecretVersions', { path: '/app', name: 'LIST_A', env: 'base', from: 1, to: 1 }),
      await c.read('ListSecretUses', {}),
      await c.read('PreviewEnvironmentAt', { env: 'base', ts: Date.now() - 1 }),
      await c.read('ListSecretEnvironments'),
    ]);
  const admin = await reads(v);
  for (const value of [a, b, o]) assert.ok(!admin.includes(value), 'a read carried a secret value to an admin');
  assert.ok(admin.includes('plainly-shown'), 'a plain value is shown');
  const listed = (await v.read('ListStoredSecrets', { path: '/app' })).secrets.find((s: any) => s.name === 'LIST_A');
  assert.deepEqual(Object.keys(listed.values).sort(), ['base', 'staging']);
  assert.equal(listed.values.base.value, undefined);
  assert.match(listed.values.base.digest, /^[0-9a-f]{12}$/);
  assert.equal(listed.overrides.length, 1);
  assert.equal(listed.overrides[0].value, undefined);
  // a folder shows as one, by what is under it
  assert.deepEqual((await v.read('ListStoredSecrets', { path: '/' })).folders, [{ path: '/app', name: 'app', secrets: 2 }]);
  // the default grant: ana may use and so read names, never a value
  const hers = await reads(ana);
  for (const value of [a, b, o]) assert.ok(!hers.includes(value));
  // with nothing granted she is not told the names either
  await v.write('SetSecretsPolicy', { default_use: 'nobody' });
  assert.deepEqual((await ana.read('ListStoredSecrets', { path: '/app' })).secrets, []);
  await assert.rejects(ana.read('GetSecret', { path: '/app', name: 'LIST_A' }), /404/);
  await v.write('SetSecretsPolicy', { default_use: 'everyone' });
});

test('reading one value: Reveal, an unlocked session once a secrets password is set, and every read recorded', async () => {
  const value = secret('reveal');
  await set(v, 'staging', '/pay', 'STRIPE_KEY', value);
  // before a secrets password: an admin reads it, and it is recorded
  assert.equal((await v.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' })).value, value);
  let recorded = await audits('SecretRevealed');
  assert.equal(recorded.length, 1);
  assert.match(recorded[0], /admin read \/pay\/STRIPE_KEY in Staging \(version 1\)/);
  assert.ok(!recorded[0].includes(value));
  // Use is not Reveal: ana may use it, and may not read it
  await assert.rejects(ana.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' }), /403.*Reveal/);
  // Reveal on another folder is not Reveal here
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/other/**', level: 'View', reveal: true });
  await assert.rejects(ana.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' }), /403.*Reveal/);
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/pay/*', level: 'View', reveal: true });
  assert.equal((await ana.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' })).value, value);
  // once a secrets password is set, Reveal alone is not enough, for her or for an admin
  await v.write('SetSecretsPassword', { password: PW });
  await assert.rejects(ana.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' }), /403.*secrets password/);
  await assert.rejects(v.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' }), /403.*secrets password/);
  const before_ = (await audits('SecretRevealed')).length;
  // she holds Reveal somewhere, so she may unlock (someone who holds none may not)
  const bob = await v.as(`sec-bob-${RUN}`, 'bob-password-1');
  await assert.rejects(bob.write('UnlockSecrets', { password: PW }), /403/);
  await ana.write('UnlockSecrets', { password: PW });
  assert.equal((await ana.read('GetSecretsStatus')).can_reveal, true);
  assert.equal((await ana.read('GetSecretsStatus')).sees_secrets, false, 'unlocking made a non-admin see what only admins see');
  assert.equal((await ana.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' })).value, value);
  // unlocked, and still only where she holds Reveal
  await assert.rejects(ana.write('RevealSecret', { path: '/app', name: 'LIST_A', env: 'base' }), /403.*Reveal/);
  // her grant is taken away while her session is unlocked: the next read is refused
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/pay/*', level: 'None', reveal: false });
  await assert.rejects(ana.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging' }), /403.*Reveal/);
  recorded = await audits('SecretRevealed');
  assert.equal(recorded.length, before_ + 1, 'a refused read was recorded as a read, or a read was not recorded');
  assert.ok(recorded.some((r) => new RegExp(`sec-ana-${RUN} read /pay/STRIPE_KEY in Staging`).test(r)));
  for (const r of recorded) assert.ok(!r.includes(value));
  // an old version is read the same way, and comparing values is a read too
  await v.write('UnlockSecrets', { password: PW });
  const second = secret('reveal-2');
  await set(v, 'staging', '/pay', 'STRIPE_KEY', second);
  assert.equal((await v.write('RevealSecret', { path: '/pay', name: 'STRIPE_KEY', env: 'staging', version: 1 })).value, value);
  const diff = await v.read('DiffSecretVersions', { path: '/pay', name: 'STRIPE_KEY', env: 'staging', from: 1, to: 2, values: true });
  assert.deepEqual(diff.values, { from: value, to: second });
  assert.equal(diff.same, false);
  await assert.rejects(
    ana.read('DiffSecretVersions', { path: '/pay', name: 'STRIPE_KEY', env: 'staging', from: 1, to: 2, values: true }),
    /403/,
  );
  assert.equal(
    (await ana.read('DiffSecretVersions', { path: '/pay', name: 'STRIPE_KEY', env: 'staging', from: 1, to: 2 })).values,
    undefined,
  );
  assert.ok((await audits('SecretRevealed')).some((r) => /compared the values of \/pay\/STRIPE_KEY/.test(r)));
});

test('API keys: below Manage nothing is read; a key reads inside its own reveal paths, recorded with its name; never over MCP', async () => {
  const value = secret('key-reveal');
  const other = secret('key-other');
  await set(v, 'staging', '/ci', 'DEPLOY_TOKEN', value);
  await set(v, 'staging', '/pay', 'KEY_OTHER', other);
  // a key below Manage: reading a value is a write, and it makes none
  const run = await v.write<Key>('CreateApiKey', { name: 'sec run', access: 'Operate' });
  await assert.rejects(keyCall(run)('write', 'RevealSecret', { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging' }), /403/);
  await assert.rejects(keyCall(run)('write', 'ExportSecrets', { env: 'staging', path: '/ci' }), /403/);
  // a read-only key is not told that secrets exist
  const ro = await v.write<Key>('CreateApiKey', { name: 'sec ro', access: 'View' });
  assert.deepEqual((await keyCall(ro)('read', 'ListStoredSecrets', { path: '/ci' })).secrets, []);
  // an admin's own Manage key is the admin: it needs the secrets password like them
  const full = await v.write<Key>('CreateApiKey', { name: 'sec full' });
  await assert.rejects(
    keyCall(full)('write', 'RevealSecret', { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging' }),
    /403.*secrets password/,
  );
  // reveal paths: made by a person whose session is unlocked
  await v.write('LockSecrets');
  await assert.rejects(
    v.write('CreateApiKey', { name: 'sec ci', access: 'View', reveal_paths: ['staging:/ci/**'] }),
    /403.*secrets password/,
  );
  await v.write('UnlockSecrets', { password: PW });
  await assert.rejects(v.write('CreateApiKey', { name: 'sec ci', access: 'View', reveal_paths: ['staging/ci'] }), /400/);
  const ci = await v.write<Key & { reveal_paths: string[] }>('CreateApiKey', {
    name: 'sec ci',
    access: 'View',
    reveal_paths: ['staging:/ci/**'],
  });
  assert.deepEqual(ci.reveal_paths, ['staging:/ci/**']);
  assert.deepEqual((await v.read<any[]>('ListApiKeys')).find((k) => k.name === 'sec ci').reveal_paths, ['staging:/ci/**']);
  // inside its paths it reads with no secrets password; outside them, in another environment, or anything else: no
  assert.equal((await keyCall(ci)('write', 'RevealSecret', { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging' })).value, value);
  await assert.rejects(keyCall(ci)('write', 'RevealSecret', { path: '/pay', name: 'KEY_OTHER', env: 'staging' }), /403/);
  await set(v, 'base', '/ci', 'DEPLOY_TOKEN', secret('key-base'));
  await assert.rejects(keyCall(ci)('write', 'RevealSecret', { path: '/ci', name: 'DEPLOY_TOKEN', env: 'base' }), /403/);
  await assert.rejects(
    keyCall(ci)('write', 'SetSecrets', { env: 'staging', changes: [{ path: '/ci', name: 'DEPLOY_TOKEN', value: 'x' }] }),
    /403/,
  );
  await assert.rejects(keyCall(ci)('write', 'CreateApiKey', { name: 'wider', reveal_paths: ['*:/**'] }), /403/);
  const exported = await keyCall(ci)('write', 'ExportSecrets', { env: 'staging', path: '/ci', inherit: false, format: 'json' });
  assert.deepEqual(exported.values, { DEPLOY_TOKEN: value });
  const recorded = await audits('SecretRevealed');
  assert.ok(
    recorded.some((r) => /read \/ci\/DEPLOY_TOKEN in Staging \(version 1\) with the API key sec ci/.test(r)),
    recorded.join('\n'),
  );
  assert.ok(
    (await audits('SecretExported')).some((r) =>
      /exported 1 secret of Staging from \/ci, values included with the API key sec ci: \/ci\/DEPLOY_TOKEN/.test(r),
    ),
  );
  // a person gives a key only what they hold by that very pattern
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/ci/*', level: 'View', reveal: true });
  await ana.write('UnlockSecrets', { password: PW });
  await assert.rejects(
    ana.write('CreateApiKey', { name: 'ana wide', reveal_paths: ['staging:/**'] }),
    /403.*does not hold Reveal by the pattern/,
  );
  const hers = await ana.write<Key>('CreateApiKey', { name: 'ana ci', access: 'View', reveal_paths: ['staging:/ci/*'] });
  assert.equal((await keyCall(hers)('write', 'RevealSecret', { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging' })).value, value);
  // her Reveal is taken away: the key reads nothing more, whatever it carries
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/ci/*', level: 'None' });
  await assert.rejects(keyCall(hers)('write', 'RevealSecret', { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging' }), /403/);
  // MCP: names and history, never a value, even with a key that carries reveal paths
  const mcp = async (k: Key) => {
    const c = new McpClient({ name: 'vigil-secrets-test', version: '1.0.0' });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(`${v.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${k.key}:${k.secret}` } },
      }),
    );
    return c;
  };
  const sessions = { ci: await mcp(ci), full: await mcp(full) };
  const rpc = async (k: Key, method: 'tools/list' | 'tools/call', params: { name?: string; arguments?: object }) => {
    const c = k === ci ? sessions.ci : sessions.full;
    return JSON.stringify(
      method === 'tools/list'
        ? await c.listTools()
        : await c
            .callTool({ name: params.name!, arguments: params.arguments as Record<string, unknown> })
            .catch((e: Error) => ({ isError: true, refused: e.message })),
    );
  };
  const tools = await rpc(ci, 'tools/list', {});
  for (const t of ['vigil_list_secret_names', 'vigil_secret_usage', 'vigil_secret_history', 'vigil_secrets_changed_since_deploy'])
    assert.ok(tools.includes(`"${t}"`), `${t} is not offered: ${tools.slice(0, 300)}`);
  const names = await rpc(ci, 'tools/call', { name: 'vigil_list_secret_names', arguments: { path: '/ci' } });
  assert.match(names, /\/ci\/DEPLOY_TOKEN/);
  const history = await rpc(ci, 'tools/call', { name: 'vigil_secret_history', arguments: { path: '/ci', name: 'DEPLOY_TOKEN' } });
  assert.match(history, /created_by/);
  // the calls that read or set a value are refused over MCP, whatever the key carries; so is the generic read with values
  const tries = [
    await rpc(ci, 'tools/call', {
      name: 'vigil_write',
      arguments: { call: 'RevealSecret', params: { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging' } },
    }),
    await rpc(ci, 'tools/call', { name: 'vigil_write', arguments: { call: 'ExportSecrets', params: { env: 'staging', path: '/ci' } } }),
    await rpc(full, 'tools/call', {
      name: 'vigil_write',
      arguments: { call: 'RevealSecret', params: { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging' } },
    }),
    await rpc(full, 'tools/call', {
      name: 'vigil_write',
      arguments: { call: 'SetSecrets', params: { env: 'staging', changes: [{ path: '/ci', name: 'X', value: 'y' }] } },
    }),
    await rpc(full, 'tools/call', {
      name: 'vigil_read',
      arguments: {
        call: 'DiffSecretVersions',
        params: { path: '/ci', name: 'DEPLOY_TOKEN', env: 'staging', from: 1, to: 1, values: true },
      },
    }),
    await rpc(full, 'tools/call', { name: 'vigil_read', arguments: { call: 'ListStoredSecrets', params: {} } }),
  ];
  for (const t of [names, history, ...tries]) assert.ok(!t.includes(value) && !t.includes(other), 'a value crossed MCP');
  for (const t of tries.slice(0, 5)) assert.match(t, /isError|not offered|never|refus/i, t.slice(0, 300));
  await sessions.ci.close();
  await sessions.full.close();
});

test('Use, asked when an app is saved and again when it runs: a grant taken away in between stops the deploy', async () => {
  const value = secret('use');
  await set(v, 'staging', '/shop', 'TOKEN', value);
  await v.write('SetSecretsPolicy', { default_use: 'nobody' });
  const cfg = { ...compose('TOKEN=${{ secrets.TOKEN }}'), secret_environment: 'staging', secret_path: '/shop' };
  // at save: refused, naming the secret
  await assert.rejects(
    ana.write('CreateApp', { name: `${P}use`, config: cfg }),
    (e: Error) => /403/.test(e.message) && /may not use \/shop\/TOKEN/.test(e.message) && !e.message.includes(value),
  );
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/shop/*', level: 'Operate' });
  const s = await ana.write('CreateApp', { name: `${P}use`, config: cfg });
  appIds.push(s.id);
  // an environment she has no Use in is not hers to choose (production has its own value of the name)
  await v
    .write('SetSecrets', { env: 'production', changes: [{ path: '/shop', name: 'TOKEN', value: secret('use-prod') }] })
    .then((r) => approve(r.change_id));
  await assert.rejects(ana.write('UpdateApp', { app: s.id, config: { secret_environment: 'production' } }), /403.*may not use/);
  await assert.rejects(ana.write('UpdateApp', { app: s.id, config: { secret_environment: 'nowhere' } }), /400.*no secret environment/);
  // at run: she may, so it deploys with the value, which the run never shows
  let u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /Filled in 1 from Staging \(TOKEN\)/);
  assert.ok(!JSON.stringify(u).includes(value));
  assert.match(dind('logs', `${P}use-app-1`), new RegExp(`token is ${value}`));
  // the grant is taken away: nothing changed on the app, and its next run is refused, whoever starts it
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/shop/*', level: 'None' });
  u = await v.run('DeployApp', { app: s.id });
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), new RegExp(`sec-ana-${RUN} may not use /shop/TOKEN, so nothing was deployed`));
  assert.ok(!JSON.stringify(u).includes(value));
  // an admin saves it: it runs as the platform again
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'staging:/shop/*', level: 'Operate' });
  u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  await v.write('SetSecretsPolicy', { default_use: 'everyone' });
});

test('the change notice: an app deployed with a secret that changed says so until it deploys again; deploy_on.secret_change deploys it', async () => {
  const one = secret('notice-1');
  const two = secret('notice-2');
  await set(v, 'base', '/', 'NOTICE_TOKEN', one);
  const s = await v.write('CreateApp', { name: `${P}notice`, config: compose('TOKEN=${{ secrets.NOTICE_TOKEN }}') });
  appIds.push(s.id);
  assert.ok((await v.run('DeployApp', { app: s.id })).success);
  const listed = async () => (await v.read<any[]>('ListApps')).find((x) => x.id === s.id).info.secrets_changed;
  const open = async () =>
    (await v.read<any[]>('ListAlerts', { query: { type: 'SecretsChangedSinceDeploy', resolved: false } })).filter(
      (a) => a.target.id === s.id,
    );
  assert.deepEqual(await listed(), []);
  assert.deepEqual(
    (await v.read<any[]>('ListSecretUses', { name: 'NOTICE_TOKEN' })).map((x) => [x.target_name, x.changed]),
    [[`${P}notice`, false]],
  );
  await set(v, 'base', '/', 'NOTICE_TOKEN', two);
  assert.deepEqual(await listed(), ['NOTICE_TOKEN']);
  const alerts = await open();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].level, 'Warning');
  assert.deepEqual(alerts[0].data.names, ['NOTICE_TOKEN']);
  assert.ok(!JSON.stringify(alerts).includes(one) && !JSON.stringify(alerts).includes(two));
  assert.deepEqual(
    (await v.read<any[]>('ListResourcesWithChangedSecrets')).filter((r) => r.target.id === s.id).map((r) => r.names),
    [['NOTICE_TOKEN']],
  );
  // nothing deployed it by itself: it still runs with the first value
  assert.equal((await v.read<any[]>('ListActivity', { target: { type: 'App', id: s.id }, operation: 'DeployApp' })).length, 1);
  // a value set back to what it was deployed with is no change
  await set(v, 'base', '/', 'NOTICE_TOKEN', one);
  assert.deepEqual(await listed(), []);
  assert.equal((await open()).length, 0);
  // turned on: the next change deploys it, and the notice closes
  await v.write('UpdateApp', { app: s.id, config: { deploy_on: { secret_change: true } } });
  await set(v, 'base', '/', 'NOTICE_TOKEN', two);
  let runs: any[] = [];
  for (let i = 0; i < 100; i++) {
    runs = await v.read<any[]>('ListActivity', { target: { type: 'App', id: s.id }, operation: 'DeployApp' });
    if (runs.length === 2 && runs[0].status === 'Complete') break;
    await new Promise((r) => setTimeout(r, 300));
  }
  assert.equal(runs.length, 2, 'the change did not deploy it');
  assert.ok(runs[0].success, v.logsOf(await v.read('GetRun', { id: runs[0].id })));
  assert.match(String(runs[0].other_data), /secret-change/);
  assert.deepEqual(await listed(), []);
  assert.equal((await open()).length, 0);
  // never by itself where the environment is protected: the notice, and no deploy
  const guarded = await v.write('CreateApp', {
    name: `${P}guarded`,
    config: { ...compose('TOKEN=${{ secrets.GUARDED_TOKEN }}'), secret_environment: 'production', deploy_on: { secret_change: true } },
  });
  appIds.push(guarded.id);
  const first = await v.write('SetSecrets', {
    env: 'production',
    changes: [{ path: '/', name: 'GUARDED_TOKEN', value: secret('guarded-1') }],
  });
  await approve(first.change_id);
  assert.ok((await v.run('DeployApp', { app: guarded.id })).success);
  const next = await v.write('SetSecrets', {
    env: 'production',
    changes: [{ path: '/', name: 'GUARDED_TOKEN', value: secret('guarded-2') }],
  });
  await approve(next.change_id);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(
    (await v.read<any[]>('ListActivity', { target: { type: 'App', id: guarded.id }, operation: 'DeployApp' })).length,
    1,
    "a protected environment's change deployed an app by itself",
  );
  assert.deepEqual((await v.read<any[]>('ListApps')).find((x) => x.id === guarded.id).info.secrets_changed, ['GUARDED_TOKEN']);
});

test('a protected environment through the API: a change waits, nothing is live, someone else approves it, and it is recorded', async () => {
  const value = secret('pending');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: anaId }, pattern: 'production:/team/**', level: 'Manage' });
  const r = await ana.write('SetSecrets', {
    env: 'production',
    changes: [{ path: '/team', name: 'API_KEY', value }],
    comment: 'rotated at the provider',
  });
  assert.equal(r.status, 'pending');
  assert.ok(!JSON.stringify(r).includes(value));
  assert.deepEqual((await v.read('ListStoredSecrets', { path: '/team' })).secrets, []);
  const waiting = await v.read<any[]>('ListSecretChanges', { env: 'production', status: 'pending' });
  const mine = waiting.find((c) => c.id === r.change_id);
  assert.deepEqual(
    mine.items.map((i: any) => [i.key, i.kind, i.version]),
    [['/team/API_KEY', 'set', 0]],
  );
  assert.equal(mine.comment, 'rotated at the provider');
  assert.ok(!JSON.stringify(waiting).includes(value));
  // she may write there, and still may not apply her own change; the default '*' grant gives nobody a protected environment
  await assert.rejects(approve(r.change_id, ana), /403/);
  const bob = await v.as(`sec-bob-${RUN}`, 'bob-password-1');
  await assert.rejects(bob.write('SetSecrets', { env: 'production', changes: [{ path: '/team', name: 'API_KEY', value: 'x' }] }), /403/);
  const done = await approve(r.change_id, v);
  assert.equal(done.request.status, 'approved');
  assert.deepEqual(
    (await v.read('ListStoredSecrets', { path: '/team' })).secrets.map((s: any) => [s.name, Object.keys(s.values)]),
    [['API_KEY', ['production']]],
  );
  assert.ok((await audits('ApproveRequest')).some((a) => new RegExp(`asked for by sec-ana-${RUN}.*the change is applied`).test(a)));
  assert.ok((await audits('SecretChanged')).some((a) => /set \/team\/API_KEY in Production \(asked for by sec-ana-/.test(a)));
  // a rollback and a restore wait like any change
  const second = await ana.write('SetSecrets', {
    env: 'production',
    changes: [{ path: '/team', name: 'API_KEY', value: secret('pending-2') }],
  });
  await approve(second.change_id, v);
  const back = await ana.write('RollbackSecret', { path: '/team', name: 'API_KEY', env: 'production', to_version: 1 });
  assert.equal(back.status, 'pending');
  const waits = (await v.read<any[]>('ListSecretChanges', { status: 'pending' })).find((c) => c.id === back.change_id).approval_id;
  assert.equal((await ana.write('WithdrawApprovalRequest', { id: waits })).request.status, 'withdrawn');
  await assert.rejects(v.write('ApproveRequest', { id: waits }), /409/);
  assert.equal((await v.read<any[]>('ListSecretChanges', { env: 'production' })).find((c) => c.id === back.change_id).status, 'withdrawn');
});

test('history through the API: rollback, revert, a snapshot, and a restore to a moment, each a new version', async () => {
  await v.write('CreateSecretEnvironment', { name: 'Hist' });
  const [a1, a2, b1] = [secret('hist-a1'), secret('hist-a2'), secret('hist-b1')];
  await v.write('SetSecrets', {
    env: 'hist',
    changes: [
      { path: '/h', name: 'A', value: a1 },
      { path: '/h', name: 'B', value: b1 },
    ],
  });
  const snap = await v.write('CreateSecretSnapshot', { env: 'hist', label: 'before the migration' });
  await new Promise((r) => setTimeout(r, 15));
  const change = await v.write('SetSecrets', {
    env: 'hist',
    changes: [
      { path: '/h', name: 'A', value: a2 },
      { path: '/h', name: 'B', remove: true },
      { path: '/h', name: 'C', value: 'c', is_secret: false },
    ],
  });
  assert.deepEqual(
    change.change.items.map((i: any) => [i.name, i.kind, i.version]),
    [
      ['A', 'set', 2],
      ['B', 'remove', 2],
      ['C', 'set', 1],
    ],
  );
  const reveal = async (name: string) =>
    (await v.write('RevealSecret', { path: '/h', name, env: 'hist' }).catch(() => ({ value: null }))).value;
  // rollback one
  const rb = await v.write('RollbackSecret', { path: '/h', name: 'A', env: 'hist', to_version: 1 });
  assert.equal(rb.status, 'applied');
  // what Core's own change does is a code the UI words in the reader's language, never English as its comment
  assert.deepEqual([rb.change.comment, rb.change.note], ['', { code: 'rollback', version: 1 }]);
  assert.equal(await reveal('A'), a1);
  assert.deepEqual(
    (await v.read<any[]>('ListSecretVersions', { path: '/h', name: 'A', env: 'hist' })).map((x) => [x.version, x.current]),
    [
      [3, true],
      [2, false],
      [1, false],
    ],
  );
  assert.ok((await audits('SecretRolledBack')).some((x) => /Rolled back: set \/h\/A in Hist/.test(x)));
  // revert the whole change: A is as before it (which it is already), B is back, C is gone
  await v.write('SetSecrets', { env: 'hist', changes: [{ path: '/h', name: 'A', value: a2 }] });
  const rv = await v.write('RevertSecretChange', { id: change.change_id });
  assert.equal(rv.status, 'applied');
  assert.deepEqual([rv.change.comment, rv.change.note], ['', { code: 'revert', of: change.change.ts }]);
  assert.deepEqual([await reveal('A'), await reveal('B'), await reveal('C')], [a1, b1, null]);
  // a preview by snapshot says nothing would change now; after more changes it says what would
  assert.deepEqual((await v.read('PreviewEnvironmentAt', { env: 'hist', snapshot: snap.id })).changes, []);
  await v.write('SetSecrets', {
    env: 'hist',
    changes: [
      { path: '/h', name: 'B', value: secret('hist-b2') },
      { path: '/h', name: 'D', value: secret('hist-d') },
    ],
  });
  const preview = await v.read('PreviewEnvironmentAt', { env: 'hist', snapshot: snap.id });
  assert.deepEqual(
    preview.changes.map((c: any) => [c.name, c.since, c.would]),
    [
      ['B', 'changed', 'set'],
      ['D', 'added', 'remove'],
    ],
  );
  const restored = await v.write('RestoreEnvironment', { env: 'hist', snapshot: snap.id });
  assert.equal(restored.status, 'applied');
  assert.equal(restored.change.source, 'restore');
  assert.deepEqual([restored.change.comment, restored.change.note], ['', { code: 'restore', at: snap.ts, snapshot: snap.label }]);
  // the list says them so too, and a comment a person gave stays theirs
  const listed = await v.read<any[]>('ListSecretChanges', { env: 'hist' });
  assert.deepEqual(listed.find((c) => c.id === rb.change_id).note, { code: 'rollback', version: 1 });
  assert.ok(!listed.some((c) => /^(Back to|Reverts the change)/.test(c.comment)), JSON.stringify(listed.map((c) => c.comment)));
  assert.deepEqual([await reveal('A'), await reveal('B'), await reveal('D')], [a1, b1, null]);
  assert.equal(
    (await v.read<any[]>('ListSecretVersions', { path: '/h', name: 'B', env: 'hist' })).length,
    5,
    'a restore rewrote history instead of adding to it',
  );
  assert.deepEqual((await v.read('PreviewEnvironmentAt', { env: 'hist', snapshot: snap.id })).changes, []);
  await assert.rejects(v.write('RestoreEnvironment', { env: 'hist', ts: Date.now() + 60_000 }), /400/);
  // deleting a secret removes its values as versions, and the name comes back with its history
  await v.write('DeleteSecret', { path: '/h', name: 'A' });
  await assert.rejects(v.read('GetSecret', { path: '/h', name: 'A' }), /404/);
  await v.write('RestoreEnvironment', { env: 'hist', snapshot: snap.id });
  assert.equal(await reveal('A'), a1);
  const versions = () => v.read('ListSecretVersions', { path: '/h', name: 'A', env: 'hist' });
  const history = await versions();
  assert.ok(history.length > 1);
  await v.write('DeleteSecretSnapshot', { id: snap.id });
  assert.deepEqual(await v.read('ListSecretSnapshots', { env: 'hist' }), []);
  assert.deepEqual(await versions(), history);
});

test("a change's note is what Core's own change did; a person's comment stays theirs", () => {
  const of = (comment: string, note?: object) => noteOf({ comment, items: [{ note } as never] });
  assert.deepEqual(of('', { code: 'rollback', version: 3 }), { comment: '', note: { code: 'rollback', version: 3 } });
  // a person's own words stay theirs, whatever they say
  assert.deepEqual(of('Back to version 3'), { comment: 'Back to version 3' });
  assert.deepEqual(of('the old key works again', { code: 'revert', of: 5 }), {
    comment: 'the old key works again',
    note: { code: 'revert', of: 5 },
  });
});

test('generated values and rotation: a value is made without being shown, and a schedule makes it again', async () => {
  await v.write('CreateSecret', {
    path: '/gen',
    name: 'SESSION_KEY',
    generate: { kind: 'hex', length: 64 },
    generator: { kind: 'hex', length: 64 },
  });
  const first = (await v.write('RevealSecret', { path: '/gen', name: 'SESSION_KEY', env: 'base' })).value;
  KNOWN.push(first);
  assert.match(first, /^[0-9a-f]{64}$/);
  const g = await v.write('GenerateSecretValue', { path: '/gen', name: 'SESSION_KEY', env: 'base' });
  assert.equal(g.status, 'applied');
  assert.ok(!/[0-9a-f]{64}/.test(JSON.stringify(g)), 'the generated value is in the answer');
  const second = (await v.write('RevealSecret', { path: '/gen', name: 'SESSION_KEY', env: 'base' })).value;
  KNOWN.push(second);
  assert.match(second, /^[0-9a-f]{64}$/);
  assert.notEqual(second, first);
  // refused with the reason: English's for words, cron's for five or six fields
  for (const [schedule, why] of [
    ['whenever it suits', /couldn't read/],
    ['0 0 31 2 *', /would never run/],
    ['0 /10 * * *', /A step needs a start/],
  ] as const)
    await assert.rejects(
      v.write('UpdateSecretSettings', { path: '/gen', name: 'SESSION_KEY', rotation: { schedule } }),
      (e: Error) => /400.*not a schedule Vigil can rotate on/.test(e.message) && why.test(e.message),
      schedule,
    );
  // English and cron, as the docs offer: the next rotation is when the schedule next comes round
  for (const schedule of ['every monday at 03:00', '0 3 * * 1']) {
    await v.write('UpdateSecretSettings', { path: '/gen', name: 'SESSION_KEY', rotation: { schedule, envs: [], then: 'notice' } });
    const at = new Date((await v.read('GetSecret', { path: '/gen', name: 'SESSION_KEY' })).next_rotation);
    assert.deepEqual([at.getDay(), at.getHours(), at.getMinutes()], [1, 3, 0], schedule);
  }
  await v.write('UpdateSecretSettings', {
    path: '/gen',
    name: 'SESSION_KEY',
    rotation: { schedule: 'every 30 days', envs: [], then: 'notice' },
    description: 'signs sessions',
  });
  const s = await v.read('GetSecret', { path: '/gen', name: 'SESSION_KEY' });
  assert.equal(s.rotation.schedule, 'every 30 days');
  assert.ok(Math.abs(s.next_rotation - (Date.now() + 30 * 86_400_000)) < 60_000);
  const r = await v.write('RotateSecretNow', { path: '/gen', name: 'SESSION_KEY' });
  assert.deepEqual(r.environments, [{ env: 'base', status: 'applied' }]);
  const third = (await v.write('RevealSecret', { path: '/gen', name: 'SESSION_KEY', env: 'base' })).value;
  KNOWN.push(third);
  assert.notEqual(third, second);
  assert.equal((await v.read<any[]>('ListSecretChanges', { path: '/gen', name: 'SESSION_KEY' }))[0].source, 'rotation');
  assert.ok((await audits('SecretRotated')).some((a) => /Rotated: set \/gen\/SESSION_KEY in Base/.test(a)));
});

test('a share link shows a value once: two requests at once get one answer, a page view burns nothing, and it is recorded', async () => {
  const value = secret('share');
  await set(v, 'staging', '/share', 'HANDOVER', value);
  const share = await v.write('CreateSecretShare', { from: { path: '/share', name: 'HANDOVER', env: 'staging' }, hours: 1 });
  assert.match(share.url, new RegExp(`^${v.url}/share/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$`));
  // Core kept the ciphertext only: neither the value nor the key is in its database
  const db =
    readFileSync(join(v.dataDir, 'vigil.db')).toString('latin1') + readFileSync(join(v.dataDir, 'vigil.db-wal')).toString('latin1');
  assert.ok(!db.includes(share.key), 'the key of a share link is in the database');
  assert.ok(!JSON.stringify(await v.read('ListSecretShares')).includes(share.key));
  // a browser (or a chat app's preview) asking for the page burns nothing, as often as it likes (the page itself, its
  // policy and its files: own-pages.test.ts; here the web app may or may not be built, and Core says so with 503)
  for (const accept of ['text/html,application/xhtml+xml', '*/*', '']) {
    const page = await fetch(`${v.url}${share.path}`, { headers: accept ? { accept } : {} });
    assert.ok(page.status === 200 || page.status === 503, `the page answered ${page.status}`);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    await page.arrayBuffer();
  }
  assert.equal((await v.read<any[]>('ListSecretShares')).length, 1);
  // the one view, asked for twice at the same moment
  const open = () => fetch(`${v.url}${share.path}`, { headers: { accept: 'application/json' } });
  const answers = await Promise.all([open(), open(), open(), open()]);
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 404, 404, 404]);
  const got = (await answers.find((r) => r.status === 200)!.json()) as { ciphertext: string };
  const raw = Buffer.from(got.ciphertext, 'base64url');
  const d = createDecipheriv('aes-256-gcm', Buffer.from(share.key, 'base64url'), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(raw.length - 16));
  assert.equal(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8'), value);
  assert.equal((await open()).status, 404);
  assert.equal((await v.read<any[]>('ListSecretShares')).length, 0);
  // recorded: made (the name, never the value or the key), and opened (from where)
  const made = await audits('SecretShared');
  assert.ok(made.some((a) => /admin made a share link for \/share\/HANDOVER in Staging: one view/.test(a)));
  const viewed = await audits('SecretShareViewed');
  assert.equal(viewed.length, 1);
  assert.match(viewed[0], /A share link made by admin was opened \(\/share\/HANDOVER in Staging\); it is used up/);
  for (const a of [...made, ...viewed]) assert.ok(!a.includes(value) && !a.includes(share.key));
  // sharing a stored secret is reading it: Use is not enough
  await assert.rejects(ana.write('CreateSecretShare', { from: { path: '/share', name: 'HANDOVER', env: 'staging' } }), /403/);
  // a value typed in is encrypted by whoever holds it: Core gets a ciphertext and never the value
  const typed = secret('share-typed');
  const k = randomBytes(32);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const body = Buffer.concat([c.update(typed, 'utf8'), c.final()]);
  // The web client encrypts a revealed version itself. Core still checks the source, without issuing a key.
  const from = { path: '/share', name: 'HANDOVER', env: 'staging', version: 1 };
  const encrypted = Buffer.concat([iv, body, c.getAuthTag()]).toString('base64url');
  await assert.rejects(ana.write('CreateSecretShare', { from, ciphertext: encrypted }), /403/);
  await assert.rejects(v.write('CreateSecretShare', { from, ciphertext: 'invalid' }), /400/);
  await assert.rejects(v.write('CreateSecretShare', { from: { ...from, version: 2 }, ciphertext: encrypted }), /409/);
  const local = await v.write('CreateSecretShare', { from, ciphertext: encrypted });
  assert.equal(local.key, undefined);
  assert.equal(local.url, undefined);
  const headers = { accept: 'application/json' };
  const link = v.url + local.path;
  await fetch(link, { method: 'HEAD', headers });
  const result = await fetch(link, { headers });
  assert.deepEqual(await result.json(), { ciphertext: encrypted });
  assert.equal((await fetch(link, { headers })).status, 404);
  const mine = await ana.write('CreateSecretShare', {
    ciphertext: encrypted,
    hours: 2,
    require_sign_in: true,
  });
  assert.equal(mine.url, undefined);
  await assert.rejects(ana.write('CreateSecretShare', { ciphertext: 'not base64 at all!' }), /400/);
  await assert.rejects(ana.write('CreateSecretShare', { ciphertext: mine.id, hours: 25 }), /400.*at most 24/);
  // it asks for a sign-in before anything burns
  assert.equal((await fetch(`${v.url}${mine.path}`, { headers: { accept: 'application/json' } })).status, 401);
  assert.equal((await v.fetch(mine.path, { headers: { accept: 'application/json' } })).status, 200);
  // revoked before it is opened; and the policy turns every link off
  const again = await v.write('CreateSecretShare', { from: { path: '/share', name: 'HANDOVER', env: 'staging' } });
  await v.write('RevokeSecretShare', { id: again.id });
  assert.equal((await fetch(`${v.url}${again.path}`, { headers: { accept: 'application/json' } })).status, 404);
  const last = await v.write('CreateSecretShare', { from: { path: '/share', name: 'HANDOVER', env: 'staging' } });
  await v.write('SetSecretsPolicy', { sharing: { enabled: false } });
  assert.equal((await fetch(`${v.url}${last.path}`, { headers: { accept: 'application/json' } })).status, 404);
  await assert.rejects(v.write('CreateSecretShare', { from: { path: '/share', name: 'HANDOVER', env: 'staging' } }), /403.*turned off/);
  assert.ok((await audits('SetSecretsPolicy')).some((a) => /share links are turned off/.test(a)));
  await v.write('SetSecretsPolicy', { sharing: { enabled: true } });
});

test('in and out: an import is one change with a preview, an export gives what a process would get and is recorded', async () => {
  const [a, b] = [secret('imp-a'), secret('imp-b')];
  const text = `# a comment\nIMP_A=${a}\nIMP_B="${b}"\nIMP_PLAIN=hello\n`;
  const preview = await v.write('ImportSecrets', { env: 'staging', path: '/imp', text, format: 'dotenv', dry_run: true });
  assert.deepEqual(
    preview.changes.map((c: any) => [c.name, c.kind]),
    [
      ['IMP_A', 'new'],
      ['IMP_B', 'new'],
      ['IMP_PLAIN', 'new'],
    ],
  );
  assert.deepEqual((await v.read('ListStoredSecrets', { path: '/imp' })).secrets, []);
  const done = await v.write('ImportSecrets', { env: 'staging', path: '/imp', text, format: 'dotenv' });
  assert.equal(done.status, 'applied');
  assert.equal(done.change.items.length, 3);
  assert.ok(!JSON.stringify(done).includes(a));
  const again = await v.write('ImportSecrets', {
    env: 'staging',
    path: '/imp',
    text: `IMP_A=${a}\nIMP_B=changed-now\n`,
    format: 'dotenv',
    dry_run: true,
  });
  assert.deepEqual(
    again.changes.map((c: any) => [c.name, c.kind]),
    [
      ['IMP_A', 'same'],
      ['IMP_B', 'changed'],
    ],
  );
  // what a process in /imp/sub in staging would get: its folder's names, those above it, base values where staging has none
  await set(v, 'base', '/', 'IMP_ROOT', 'root-plain', { is_secret: false });
  await set(v, 'base', '/imp/sub', 'IMP_A', secret('imp-a-sub'));
  const out = await v.write('ExportSecrets', { env: 'staging', path: '/imp', format: 'dotenv' });
  assert.equal(out.values.IMP_A, a);
  assert.equal(out.values.IMP_B, b);
  assert.equal(out.values.IMP_ROOT, 'root-plain');
  assert.match(out.text, new RegExp(`^IMP_A=${a}$`, 'm'));
  const json = await v.write('ExportSecrets', { env: 'staging', path: '/imp', format: 'json', inherit: false });
  assert.deepEqual(Object.keys(JSON.parse(json.text)).sort(), ['IMP_A', 'IMP_B', 'IMP_PLAIN']);
  const recorded = await audits('SecretExported');
  assert.ok(
    recorded.some((r) => /admin exported \d+ secrets of Staging from \/imp, values included: .*\/imp\/IMP_A, \/imp\/IMP_B/.test(r)),
    recorded.join('\n'),
  );
  for (const r of recorded) assert.ok(!r.includes(a) && !r.includes(b));
  // ana may use them, which is not reading them out
  await assert.rejects(ana.write('ExportSecrets', { env: 'staging', path: '/imp' }), /403.*Reveal/);
});

test('rotating keys through the API: the vault key touches no version; an environment key touches only its own; both recorded', async () => {
  const value = secret('rotate');
  await set(v, 'staging', '/rot', 'ROT', value);
  const r = await v.write('RotateVaultKey');
  assert.ok(r.data_keys >= 3, JSON.stringify(r));
  assert.equal((await v.write('RevealSecret', { path: '/rot', name: 'ROT', env: 'staging' })).value, value);
  assert.ok((await audits('VaultRotated')).some((a) => /"operation":"RotateVaultKey"/.test(a) && /"actor":"admin"/.test(a)));
  const before_ = (await v.read('ListSecretEnvironments')).environments.find((e: any) => e.slug === 'staging').data_key_id;
  await assert.rejects(ana.write('RotateEnvironmentKey', { env: 'staging' }), /403/);
  const k = await v.write('RotateEnvironmentKey', { env: 'staging' });
  assert.notEqual(k.data_key_id, before_);
  assert.ok(k.resealed >= 1);
  assert.equal((await v.write('RevealSecret', { path: '/rot', name: 'ROT', env: 'staging' })).value, value);
  assert.ok(
    (await audits('VaultRotated')).some(
      (a) => /Made a new data key for the secret environment Staging/.test(a) && /"operation":"RotateEnvironmentKey"/.test(a),
    ),
  );
  // deleting an environment: asked for by its slug, refused while something reads it, then its values are gone for good
  await v.write('CreateSecretEnvironment', { name: 'Temp' });
  const gone = secret('shred');
  await set(v, 'temp', '/rot', 'ROT', gone);
  const srv = await v.read<any[]>('ListServers');
  await v.write('UpdateServer', { server: srv[0].id, config: { secret_environment: 'temp' } });
  await assert.rejects(
    v.write('DeleteSecretEnvironment', { env: 'temp', confirm: 'temp' }),
    /409.*still the secret environment of server local/,
  );
  await v.write('UpdateServer', { server: srv[0].id, config: { secret_environment: '' } });
  await assert.rejects(v.write('DeleteSecretEnvironment', { env: 'temp' }), /400.*Confirm with its slug/);
  await assert.rejects(v.write('DeleteSecretEnvironment', { env: 'base', confirm: 'base' }), /400/);
  assert.deepEqual(await v.write('DeleteSecretEnvironment', { env: 'temp', confirm: 'temp' }), { ok: true, versions: 1, secrets: 1 });
  await assert.rejects(v.write('RevealSecret', { path: '/rot', name: 'ROT', env: 'temp' }), /404/);
  assert.equal(
    (await v.write('RevealSecret', { path: '/rot', name: 'ROT', env: 'staging' })).value,
    value,
    'another environment lost its value',
  );
});

test("no secret value anywhere a person or a file could read it: Activity, alerts, audit events, lists, Core's log, the database", async () => {
  assert.ok(KNOWN.length >= 25, `only ${KNOWN.length} values were made`);
  // a deploy that fails on purpose with secrets in play, and one whose container prints its secret
  const loud = secret('loud');
  await set(v, 'base', '/', 'LOUD_TOKEN', loud);
  const s = await v.write('CreateApp', {
    name: `${P}loud`,
    config: {
      server_id: 'local',
      compose:
        'services:\n  app:\n    image: busybox:1.37\n    command: ["sh","-c","echo \\"leaking $TOKEN\\"; exit 3"]\n    environment:\n      TOKEN: ${TOKEN}\n',
      environment: 'TOKEN=${{ secrets.LOUD_TOKEN }}',
      verify_s: 3,
    },
  });
  appIds.push(s.id);
  await v.run('DeployApp', { app: s.id }).catch(() => {});
  await v.read('GetAppLog', { app: s.id, tail: 50 }).catch(() => {});
  // locked: an export shows every secret masked (unlocked, an admin's export carries them, and says so in the audit log)
  await v.write('LockSecrets');
  const everything = JSON.stringify([
    await v.read<any[]>('ListActivity', { limit: 500 }).then((l) => Promise.all(l.map((u) => v.read('GetRun', { id: u.id })))),
    await v.read('ListAlerts', { query: {} }),
    await v.read('ListApps'),
    await Promise.all(appIds.map((id) => v.read('GetApp', { app: id }))),
    await v.read('GetAppLog', { app: s.id, tail: 200 }).catch(() => null),
    await v.read('ListStoredSecrets', { recursive: true, path: '/' }),
    await v.read('ListSecretChanges', { limit: 500 }),
    await v.read('ListSecretUses', {}),
    await v.read('ListSecretShares'),
    await v.read('ListSecretGrants'),
    await v
      .read('ExportAllResources', { include_secrets: true })
      .then((r) => (/^kind: Secret$/m.test(r.yaml) ? r : Promise.reject(new Error('the export shows no secret at all')))),
  ]);
  const log = v.output();
  const db =
    readFileSync(join(v.dataDir, 'vigil.db')).toString('latin1') + readFileSync(join(v.dataDir, 'vigil.db-wal')).toString('latin1');
  for (const value of KNOWN) {
    assert.ok(!everything.includes(value), `a value reached a run, an alert or a list: ${value.slice(0, 14)}…`);
    assert.ok(!log.includes(value), `a value reached Core's log: ${value.slice(0, 14)}…`);
    assert.ok(!db.includes(value), `a value is in the database as typed: ${value.slice(0, 14)}…`);
  }
  // and the audit events are there for what was read, exported, shared, rotated and changed
  for (const op of [
    'SecretRevealed',
    'SecretExported',
    'SecretChanged',
    'SecretRolledBack',
    'SecretShared',
    'SecretShareViewed',
    'SecretRotated',
    'VaultRotated',
  ])
    assert.ok((await audits(op)).length > 0, `no ${op} event was recorded`);
});
