/**
 * Vigil's own secret manager, the store and the Interpolator over it, in this process (no Docker): the schema from
 * empty, envelope encryption, the order values resolve in, references, Use at run, history and waiting changes.
 * secrets-manager.test.ts asks the same of the API.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { User } from '@vigil/shared';
import { parseSecretPattern, secretPathMatches, secretPatternMatches, secretSearchPaths } from '@vigil/shared';
import { testDataDir } from './helpers.ts';

const dir = testDataDir(0);
let core: (typeof import('../src/core.ts'))['core'];
let store: typeof import('../src/secret-store.ts');
let secrets: typeof import('../src/secrets.ts');
let vault: typeof import('../src/vault.ts');
let newId: () => string;

const ADMIN = { id: 'System', username: 'System', admin: true, super_admin: true, enabled: true } as unknown as User;
const person = (id: string): User => ({ id, username: id, admin: false, super_admin: false, enabled: true, all: {} }) as unknown as User;
const dbText = () => {
  core.db.checkpoint();
  return readFileSync(join(dir, 'vigil.db')).toString('latin1');
};
const set = (
  env: string,
  path: string,
  name: string,
  value: string,
  o: { is_secret?: boolean; target?: { type: 'Server' | 'Swarm'; id: string } } = {},
) =>
  store.submitChange({
    env: store.envOf(env),
    items: [{ path, name, value, is_secret: o.is_secret, target: o.target }],
    user: ADMIN,
    source: 'api',
  });
const grant = (user_id: string, pattern: string, level: string, reveal = false) =>
  core.db.run(
    'INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(),
    'User',
    user_id,
    'Secrets',
    pattern,
    level,
    JSON.stringify(reveal ? ['Reveal'] : []),
  );
const pause = (ms = 5) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  const c = await import('../src/core.ts');
  c.initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
  core = c.core;
  store = await import('../src/secret-store.ts');
  secrets = await import('../src/secrets.ts');
  vault = await import('../src/vault.ts');
  newId = (await import('../src/db.ts')).newId;
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('the schema from empty: the secret tables are there, the variables tables are gone, the base environment makes itself', () => {
  const tables = new Set(core.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name));
  for (const t of [
    'secret_environments',
    'secrets',
    'secret_versions',
    'secret_changes',
    'secret_snapshots',
    'secret_uses',
    'secret_shares',
  ])
    assert.ok(tables.has(t), `${t} is missing`);
  assert.ok(!tables.has('variables') && !tables.has('variable_scopes'), 'the variables tables are still there');
  assert.ok(core.db.all<{ name: string }>('PRAGMA table_info(api_keys)').some((c) => c.name === 'reveal_paths'));
  const envs = store.listEnvs();
  assert.deepEqual(
    envs.map((e) => [e.id, e.slug, e.protected]),
    [['base', 'base', false]],
  );
  // its data key is sealed with the vault key, never kept as it is
  const row = core.db.get<{ data_key: string }>("SELECT data_key FROM secret_environments WHERE id = 'base'")!;
  assert.match(row.data_key, /^vault:v1\./);
});

test('a secret is kept as a v2 seal bound to its row; a plain value as typed; the file never holds a secret as typed', () => {
  set('base', '/', 'SEC_ROW_SECRET', 'row-secret-value-9f3a');
  set('base', '/', 'SEC_ROW_PLAIN', 'row-plain-value', { is_secret: false });
  const s = store.findSecret('/', 'SEC_ROW_SECRET')!;
  const v = store.currentVersion(s.id, 'base')!;
  assert.match(v.value, /^v2\.[0-9a-f]{12}\.[A-Za-z0-9_-]+$/);
  assert.equal(store.openVersion(v), 'row-secret-value-9f3a');
  assert.equal(store.currentVersion(store.findSecret('/', 'SEC_ROW_PLAIN')!.id, 'base')!.value, 'row-plain-value');
  assert.ok(!dbText().includes('row-secret-value-9f3a'), 'the secret is in the database file as typed');
  // the digest is keyed and per secret: the same value under another name gives another digest
  set('base', '/', 'SEC_ROW_TWIN', 'row-secret-value-9f3a');
  const twin = store.currentVersion(store.findSecret('/', 'SEC_ROW_TWIN')!.id, 'base')!;
  assert.notEqual(twin.digest, v.digest);
  assert.equal(v.digest, store.digestOf(s.id, 'row-secret-value-9f3a'));
  // a blob moved to another row does not open there
  assert.throws(() => store.openVersion({ ...twin, value: v.value }), /does not open/);
  assert.throws(() => store.openVersion({ ...v, version: v.version + 1 }), /does not open/);
});

test('the pattern matcher: environments, folders, * and **; * never covers a protected environment', () => {
  const open = { slug: 'staging', protected: false };
  const prod = { slug: 'production', protected: true };
  const table: [string, { slug: string; protected: boolean }, string, boolean][] = [
    ['*:/**', open, '/A', true],
    ['*:/**', open, '/shop/payments/STRIPE_KEY', true],
    ['*:/**', prod, '/A', false],
    ['production:/**', prod, '/A', true],
    ['production:/shop/**', prod, '/shop/payments/STRIPE_KEY', true],
    ['production:/shop/**', prod, '/shopping/KEY', false],
    ['production:/shop/**', prod, '/shop', false],
    ['production:/shop/**', open, '/shop/KEY', false],
    ['staging:/shop/payments/*', open, '/shop/payments/STRIPE_KEY', true],
    ['staging:/shop/payments/*', open, '/shop/payments/eu/STRIPE_KEY', false],
    ['staging:/shop/*', open, '/shop/payments/STRIPE_KEY', false],
    ['staging:/**/STRIPE_*', open, '/shop/payments/STRIPE_KEY', true],
    ['staging:/**/STRIPE_*', open, '/STRIPE_KEY', true],
    ['staging:/**/STRIPE_*', open, '/shop/OTHER', false],
    ['staging:/shop/DB_*_URL', open, '/shop/DB_MAIN_URL', true],
    ['staging:/shop/DB_*_URL', open, '/shop/DB_MAIN_URI', false],
    ['stag*:/**', open, '/A', false],
    ['staging:shop/**', open, '/shop/A', false],
    ['staging', open, '/A', false],
  ];
  for (const [pattern, env, key, want] of table)
    assert.equal(secretPatternMatches(pattern, env, key), want, `${pattern} on ${env.slug}${key}`);
  assert.equal(parseSecretPattern('prod:/a/../b'), undefined);
  assert.equal(parseSecretPattern('prod:/a//b'), undefined);
  assert.equal(secretPathMatches('/a/**', '/a/b/c/D'), true);
  assert.deepEqual(secretSearchPaths('/shop/payments'), ['/shop/payments', '/shop', '/']);
});

test("the order values resolve in: Core's own, this run's, the server's, the environment's, the base one", () => {
  const prod = store.createEnv({ name: 'Production' });
  store.createEnv({ name: 'Staging' });
  const server = { type: 'Server' as const, id: 'srv-order-1' };
  const ip = (o: { env?: string; scope?: boolean; overlay?: Map<string, { value: string; is_secret: boolean }> } = {}) =>
    new secrets.Interpolator(false, o.scope ? [server] : [], { of: { secret_environment: o.env ?? '' }, overlay: o.overlay });

  set('base', '/', 'ORDER', 'from-base');
  assert.equal(ip().text('v=${{ secrets.ORDER }}'), 'v=from-base');
  assert.equal(
    ip({ env: 'production' }).text('v=${{ secrets.ORDER }}'),
    'v=from-base',
    'an environment without its own value falls back to the base one',
  );
  set('production', '/', 'ORDER', 'from-production');
  assert.equal(ip({ env: 'production' }).text('v=${{ secrets.ORDER }}'), 'v=from-production');
  assert.equal(ip({ env: 'staging' }).text('v=${{ secrets.ORDER }}'), 'v=from-base', "another environment never gets production's value");
  assert.equal(ip().text('v=${{ secrets.ORDER }}'), 'v=from-base');
  set('base', '/', 'ORDER', 'from-this-server', { target: server });
  assert.equal(
    ip({ env: 'production', scope: true }).text('v=${{ secrets.ORDER }}'),
    'v=from-this-server',
    "the server's own value is the most specific stored one",
  );
  assert.equal(ip({ env: 'production' }).text('v=${{ secrets.ORDER }}'), 'v=from-production', 'and only there');
  const overlay = new Map([['ORDER', { value: 'from-this-run', is_secret: true }]]);
  assert.equal(ip({ env: 'production', scope: true, overlay }).text('v=${{ secrets.ORDER }}'), 'v=from-this-run');
  core.config.secrets.ORDER = 'from-core-env';
  try {
    assert.equal(ip({ env: 'production', scope: true, overlay }).text('v=${{ secrets.ORDER }}'), 'v=from-core-env');
  } finally {
    delete core.config.secrets.ORDER;
  }
  // a value removed in the environment falls back again
  store.submitChange({ env: prod, items: [{ path: '/', name: 'ORDER', remove: true }], user: ADMIN, source: 'api' });
  assert.equal(ip({ env: 'production' }).text('v=${{ secrets.ORDER }}'), 'v=from-base');
  // an environment that is gone resolves nothing of the store (never the base values in its place)
  const gone = ip({ env: 'no-such-env' });
  assert.equal(gone.text('v=${{ secrets.ORDER }}'), 'v=${{ secrets.ORDER }}');
  assert.match(gone.blocked() ?? '', /no-such-env/);
});

test('folders: a bare name is the nearest one up to the root; a key names one folder; no reference names an environment', () => {
  set('base', '/', 'FOLDED', 'at-root');
  set('base', '/shop', 'FOLDED', 'at-shop');
  set('base', '/shop/payments', 'ONLY_DEEP', 'deep');
  set('production', '/', 'ENV_ONLY', 'prod-only-value');
  const at = (path: string, env = '') => new secrets.Interpolator(false, [], { of: { secret_path: path, secret_environment: env } });
  assert.equal(at('/').text('${{ secrets.FOLDED }}'), 'at-root');
  assert.equal(at('/shop').text('${{ secrets.FOLDED }}'), 'at-shop');
  assert.equal(at('/shop/payments').text('${{ secrets.FOLDED }}'), 'at-shop', 'the nearest folder above');
  assert.equal(at('/other/deep/er').text('${{ secrets.FOLDED }}'), 'at-root');
  assert.equal(at('/').text("${{ secrets['/shop/FOLDED'] }} ${{ secrets['/FOLDED'] }}"), 'at-shop at-root');
  // a key is that folder's and no other: nothing is searched for
  const ip = at('/shop/payments');
  assert.equal(ip.text("${{ secrets['/shop/ONLY_DEEP'] }}"), "${{ secrets['/shop/ONLY_DEEP'] }}");
  assert.deepEqual([...ip.missing], ['/shop/ONLY_DEEP']);
  assert.equal(at('/').text('${{ secrets.ONLY_DEEP }}'), '${{ secrets.ONLY_DEEP }}', 'a folder below is never searched');
  // an environment is never part of a reference: none of these is one, whatever the store holds
  const base = at('/');
  for (const t of [
    '[[production:ENV_ONLY]]',
    "${{ secrets['production/ENV_ONLY'] }}",
    '[[production:/ENV_ONLY]]',
    '[[ENV_ONLY@production]]',
  ]) {
    assert.ok(!base.text(t).includes('prod-only-value'), `${t} read a production value from the base environment`);
  }
  assert.equal(base.text('${{ secrets.ENV_ONLY }}'), '${{ secrets.ENV_ONLY }}');
  assert.equal(at('/', 'production').text('${{ secrets.ENV_ONLY }}'), 'prod-only-value');
});

test("references inside values: filled in from the secret's own folder, secret-ness inherited, cycles and depth refused", () => {
  set('base', '/ref', 'HOST', 'db.internal', { is_secret: false });
  set('base', '/ref', 'PASSWORD', 'inner-pw-77aa');
  set('base', '/ref', 'URL', 'postgres://app:${{ secrets.PASSWORD }}@${{ secrets.HOST }}/shop', { is_secret: false });
  set('base', '/', 'PASSWORD', 'the-root-one-is-not-it');
  const ip = new secrets.Interpolator(false, [], { of: { secret_path: '/elsewhere' } });
  assert.equal(ip.text("u=${{ secrets['/ref/URL'] }}"), 'u=postgres://app:inner-pw-77aa@db.internal/shop');
  // a plain value that holds a secret is one for redaction: whole, and its secret part
  const redact = ip.redactList();
  assert.ok(redact.includes('inner-pw-77aa'));
  assert.ok(redact.includes('postgres://app:inner-pw-77aa@db.internal/shop'));
  assert.ok(!redact.includes('db.internal'));
  assert.deepEqual(secrets.secretNamesIn("${{ secrets['/ref/URL'] }} ${{ secrets['/ref/HOST'] }}"), ['/ref/URL']);
  // what it used: the one named, and each it referred to (by key)
  assert.deepEqual(
    ip
      .uses()
      .map((u) => u.ref)
      .sort(),
    ['/ref/HOST', '/ref/PASSWORD', '/ref/URL'],
  );

  set('base', '/cyc', 'A', 'a-${{ secrets.B }}', { is_secret: false });
  set('base', '/cyc', 'B', 'b-${{ secrets.C }}', { is_secret: false });
  set('base', '/cyc', 'C', 'c-${{ secrets.A }}', { is_secret: false });
  assert.throws(
    () => new secrets.Interpolator().text("${{ secrets['/cyc/A'] }}"),
    (e: Error) => /circle/.test(e.message) && e.message.includes('/cyc/A → /cyc/B → /cyc/C → /cyc/A'),
  );
  for (let i = 1; i <= 7; i++) set('base', '/deep', `L${i}`, i === 7 ? 'bottom' : `\${{ secrets.L${i + 1} }}`, { is_secret: false });
  assert.equal(new secrets.Interpolator().text("${{ secrets['/deep/L3'] }}"), 'bottom', 'five deep is fine');
  assert.throws(() => new secrets.Interpolator().text("${{ secrets['/deep/L1'] }}"), /more than 5 deep/);
});

test('Use is asked at every run, of the runner, on every secret and every secret one refers to', () => {
  const ana = person('u-ana');
  const run = (text: string, env = '') => {
    const ip = new secrets.Interpolator(false, [], { of: { secret_environment: env }, runner: ana });
    return { out: ip.text(text), ip };
  };
  set('base', '/use', 'TOKEN', 'use-token-51c2');
  // no grant: left as written, named as refused, never as undefined
  let r = run("t=${{ secrets['/use/TOKEN'] }}");
  assert.equal(r.out, "t=${{ secrets['/use/TOKEN'] }}");
  assert.deepEqual([...r.ip.refused], ['/use/TOKEN']);
  assert.equal(r.ip.missing.size, 0);
  assert.match(r.ip.blocked() ?? '', /u-ana may not use \/use\/TOKEN/);
  assert.ok(!r.ip.redactList().includes('use-token-51c2'), 'a refused value was opened');
  // Read is not Use
  grant('u-ana', 'base:/use/*', 'View');
  assert.equal(run("t=${{ secrets['/use/TOKEN'] }}").out, "t=${{ secrets['/use/TOKEN'] }}");
  core.db.run("DELETE FROM permissions WHERE user_id = 'u-ana'");
  grant('u-ana', 'base:/use/*', 'Operate');
  r = run("t=${{ secrets['/use/TOKEN'] }}");
  assert.equal(r.out, 't=use-token-51c2');
  assert.equal(r.ip.blocked(), undefined);
  // revoked between two runs: the next one is refused
  core.db.run("DELETE FROM permissions WHERE user_id = 'u-ana'");
  assert.equal(run("t=${{ secrets['/use/TOKEN'] }}").out, "t=${{ secrets['/use/TOKEN'] }}");
  // a value she may use that refers to one she may not: the inner one stays out
  set('base', '/use/open', 'WRAP', "wrap:${{ secrets['/use/TOKEN'] }}", { is_secret: false });
  grant('u-ana', 'base:/use/open/*', 'Operate');
  r = run("w=${{ secrets['/use/open/WRAP'] }}");
  assert.ok(!r.out.includes('use-token-51c2'), 'Use on a wrapper gave the secret it refers to');
  assert.deepEqual([...r.ip.refused], ['/use/TOKEN']);
  // a protected environment: * does not cover it
  const vaulted = store.createEnv({ name: 'Vaulted', protected: true });
  store.submitChange({
    env: vaulted,
    items: [{ path: '/use', name: 'TOKEN', value: 'vaulted-token-8d' }],
    user: ADMIN,
    source: 'api',
    apply: true,
  });
  core.db.run("DELETE FROM permissions WHERE user_id = 'u-ana'");
  grant('u-ana', '*:/**', 'Operate');
  assert.equal(run("t=${{ secrets['/use/TOKEN'] }}").out, 't=use-token-51c2');
  assert.equal(run("t=${{ secrets['/use/TOKEN'] }}", 'vaulted').out, "t=${{ secrets['/use/TOKEN'] }}");
  grant('u-ana', 'vaulted:/use/**', 'Operate');
  assert.equal(run("t=${{ secrets['/use/TOKEN'] }}", 'vaulted').out, 't=vaulted-token-8d');
  // nobody (whoever saved it is gone) uses nothing
  const nobody = new secrets.Interpolator(false, [], { runner: null });
  assert.equal(nobody.text("${{ secrets['/use/TOKEN'] }}"), "${{ secrets['/use/TOKEN'] }}");
  // the save check says the same, as a refusal that names the secret and never its value
  core.db.run("DELETE FROM permissions WHERE user_id = 'u-ana'");
  assert.throws(
    () =>
      secrets.checkSecretUse(
        { environment: "A=${{ secrets['/use/TOKEN'] }}", nested: { list: ['x', "B=${{ secrets['/use/open/WRAP'] }}"] } },
        ana,
      ),
    (e: Error & { status?: number }) => e.status === 403 && /\/use\/TOKEN/.test(e.message) && !e.message.includes('use-token-51c2'),
  );
  assert.doesNotThrow(() => secrets.checkSecretUse({ environment: 'A=${{ secrets.NOT_DEFINED_ANYWHERE }}' }, ana));
  assert.doesNotThrow(() => secrets.checkSecretUse({ environment: "A=${{ secrets['/use/TOKEN'] }}", skip_secret_interp: true }, ana));
});

test('envelope: rotating the vault key seals the data keys again and touches no version', async () => {
  const before_ = core.db.all<{ id: string; value: string; digest: string }>('SELECT id, value, digest FROM secret_versions ORDER BY id');
  const keysBefore = core.db.all<{ id: string; data_key: string; data_key_id: string }>(
    'SELECT id, data_key, data_key_id FROM secret_environments ORDER BY id',
  );
  assert.ok(before_.length > 10 && keysBefore.length >= 3);
  const files = vault.rotateVaultKeyFiles();
  assert.notEqual(files.old_id, files.new_id);
  let n = 0;
  core.db.tx(() => {
    n = store.resealSecretKeys((stored, purpose) => vault.resealBlob(stored, purpose) ?? stored);
  });
  assert.equal(n, keysBefore.length, 'as many seals as environments');
  const after_ = core.db.all<{ id: string; value: string; digest: string }>('SELECT id, value, digest FROM secret_versions ORDER BY id');
  assert.deepEqual(after_, before_, 'a version was rewritten by a vault rotation');
  const keysAfter = core.db.all<{ id: string; data_key: string; data_key_id: string }>(
    'SELECT id, data_key, data_key_id FROM secret_environments ORDER BY id',
  );
  for (const [i, k] of keysAfter.entries()) {
    assert.notEqual(k.data_key, keysBefore[i].data_key, `${k.id}'s data key is still sealed with the old vault key`);
    assert.equal(k.data_key_id, keysBefore[i].data_key_id, 'the data key itself is the same key');
    assert.ok(vault.sealedWithCurrent(k.data_key.replace(/^vault:/, ''), `secret-env-dek:${k.id}`));
  }
  // read again from the store with nothing held in memory
  store.forgetSecretKeys();
  assert.deepEqual(store.heldSecretKeys(), []);
  assert.equal(new secrets.Interpolator().text('${{ secrets.SEC_ROW_SECRET }}'), 'row-secret-value-9f3a');
  assert.equal(
    store.currentVersion(store.findSecret('/', 'SEC_ROW_SECRET')!.id, 'base')!.digest,
    store.digestOf(store.findSecret('/', 'SEC_ROW_SECRET')!.id, 'row-secret-value-9f3a'),
    'the digest key survived the rotation',
  );
});

test('RotateEnvironmentKey seals one environment again under a new data key, and only that one', () => {
  const env = store.createEnv({ name: 'Rotated' });
  set('rotated', '/', 'ROT', 'rot-value-1');
  set('rotated', '/', 'ROT', 'rot-value-2');
  const others = core.db.all<{ id: string; value: string }>('SELECT id, value FROM secret_versions WHERE env_id != ? ORDER BY id', env.id);
  const mine = core.db.all<{ id: string; value: string }>('SELECT id, value FROM secret_versions WHERE env_id = ? ORDER BY id', env.id);
  const n = store.rotateEnvKey(env);
  assert.equal(n, 2, 'every version, the superseded one too');
  const next = store.envOf('rotated');
  assert.notEqual(next.data_key_id, env.data_key_id);
  const mineAfter = core.db.all<{ id: string; value: string }>(
    'SELECT id, value FROM secret_versions WHERE env_id = ? ORDER BY id',
    env.id,
  );
  for (const [i, v] of mineAfter.entries()) {
    assert.notEqual(v.value, mine[i].value);
    assert.ok(v.value.startsWith(`v2.${next.data_key_id}.`));
  }
  assert.deepEqual(core.db.all('SELECT id, value FROM secret_versions WHERE env_id != ? ORDER BY id', env.id), others);
  const s = store.findSecret('/', 'ROT')!;
  assert.equal(store.openVersion(store.currentVersion(s.id, env.id)!), 'rot-value-2');
  assert.equal(store.openVersion(store.versionOf(s.id, env.id, 1)!), 'rot-value-1');
  // a blob sealed under the old key no longer opens
  assert.throws(() => store.openVersion({ ...store.currentVersion(s.id, env.id)!, value: mine[1].value }), /does not open/);
});

test('deleting an environment destroys its data key: its values are unreadable, here and in any copy of them', () => {
  const env = store.createEnv({ name: 'Shredded' });
  set('shredded', '/', 'SHRED', 'shred-value-4411');
  const s = store.findSecret('/', 'SHRED')!;
  const kept = store.currentVersion(s.id, env.id)!;
  assert.equal(store.openVersion(kept), 'shred-value-4411');
  const sealedKey = core.db.get<{ data_key: string }>('SELECT data_key FROM secret_environments WHERE id = ?', env.id)!.data_key;
  assert.ok(store.heldSecretKeys().includes(env.id));
  assert.throws(() => store.deleteEnv(store.envOf('base')), /base environment/i);
  const gone = store.deleteEnv(env);
  assert.deepEqual(gone, { versions: 1, secrets: 1 });
  assert.equal(store.findEnv('shredded'), undefined);
  assert.ok(!store.heldSecretKeys().includes(env.id), 'the data key is still held in memory');
  assert.equal(core.db.get('SELECT 1 AS x FROM secret_versions WHERE env_id = ?', env.id), undefined);
  // a copy of the version made before (a stray row, a dump) opens with nothing Core has
  assert.throws(() => store.openVersion(kept), /deleted|no longer/i);
  // and neither file holds the sealed key any more (secure_delete, the WAL emptied)
  assert.ok(!dbText().includes(sealedKey), 'the sealed data key is still in the database file');
  assert.ok(!readFileSync(join(dir, 'vigil.db-wal')).toString('latin1').includes(sealedKey), 'the sealed data key is still in the WAL');
  // the change list says what happened, without a value
  assert.ok(store.listChanges({ env_id: env.id }).some((c) => /data key was destroyed/.test(c.summary)));
});

test('history: an environment at a moment between two versions, and a restore that writes new versions', async () => {
  const env = store.createEnv({ name: 'History' });
  set('history', '/h', 'A', 'a-one');
  set('history', '/h', 'B', 'b-one');
  await pause();
  const t1 = Date.now();
  await pause();
  set('history', '/h', 'A', 'a-two');
  store.submitChange({ env, items: [{ path: '/h', name: 'B', remove: true }], user: ADMIN, source: 'api' });
  set('history', '/h', 'C', 'c-new');
  await pause();
  const t2 = Date.now();
  await pause();
  set('history', '/h', 'A', 'a-three');

  const at = (ts: number) =>
    Object.fromEntries([...store.stateAt(env.id, ts).values()].map((e) => [e.secret.name, store.openVersion(e.version)]));
  assert.deepEqual(at(t1), { A: 'a-one', B: 'b-one' });
  assert.deepEqual(at(t2), { A: 'a-two', C: 'c-new' });
  assert.deepEqual(at(Date.now() + 1), { A: 'a-three', C: 'c-new' });
  assert.deepEqual(at(1), {});

  const diff = store.diffSince(env.id, t1);
  assert.deepEqual(
    diff.map((d) => [d.name, d.since, d.kind]),
    [
      ['A', 'changed', 'set'],
      ['B', 'removed', 'set'],
      ['C', 'added', 'remove'],
    ],
  );
  const versionsBefore = core.db.all(
    'SELECT id, version, value, created_at, change_id FROM secret_versions WHERE env_id = ? ORDER BY id',
    env.id,
  );
  const r = store.submitChange({ env, items: store.restoreItems(env.id, t1), user: ADMIN, source: 'restore' });
  assert.equal(r.status, 'applied');
  assert.deepEqual(at(Date.now() + 1), { A: 'a-one', B: 'b-one' });
  // nothing was rewritten: every earlier version is as it was, and the restore is versions of its own
  const versionsAfter = core.db.all<{ id: string }>(
    'SELECT id, version, value, created_at, change_id FROM secret_versions WHERE env_id = ? ORDER BY id',
    env.id,
  );
  const kept = versionsAfter.filter((v) => versionsBefore.some((b) => (b as { id: string }).id === v.id));
  assert.deepEqual(kept, versionsBefore);
  assert.equal(versionsAfter.length, versionsBefore.length + 3);
  const a = store.findSecret('/h', 'A')!;
  assert.deepEqual(
    store.listVersions(a.id, env.id).map((v) => v.version),
    [4, 3, 2, 1],
  );
  assert.equal(store.currentVersion(a.id, env.id)!.digest, store.versionOf(a.id, env.id, 1)!.digest, 'the same value has the same digest');
  assert.equal(r.change!.source, 'restore');
  // the moment before the restore still reads as it was
  assert.deepEqual(at(t2), { A: 'a-two', C: 'c-new' });
});

test('a protected environment: a change waits as a sealed draft until it is applied, exactly as it was asked for', () => {
  const env = store.createEnv({ name: 'Guarded', protected: true });
  const ana = person('u-ana');
  const r = store.submitChange({
    env,
    items: [{ path: '/g', name: 'KEY', value: 'guarded-value-c0de' }],
    user: ana,
    source: 'api',
    comment: 'the new key',
  });
  assert.equal(r.status, 'pending');
  const id = r.change!.id;
  // nothing is live: no secret, no version, nothing to resolve
  assert.equal(store.findSecret('/g', 'KEY'), undefined);
  assert.equal(
    new secrets.Interpolator(false, [], { of: { secret_environment: 'guarded' } }).text("${{ secrets['/g/KEY'] }}"),
    "${{ secrets['/g/KEY'] }}",
  );
  // the draft is sealed, and what a reader gets of the change has no value
  const row = core.db.get<{ draft: string; items: string; summary: string }>(
    'SELECT draft, items, summary FROM secret_changes WHERE id = ?',
    id,
  )!;
  assert.match(row.draft, /^v2\./);
  assert.ok(!JSON.stringify(row).includes('guarded-value-c0de'));
  assert.ok(!JSON.stringify(store.getChange(id)).includes('guarded-value-c0de'));
  assert.ok(!dbText().includes('guarded-value-c0de'));
  // another draft than the one looked at is refused
  assert.throws(() => store.applyPendingChange(id, ADMIN, { expect_digest: 'f'.repeat(64) }), /not the draft/);
  // a draft swapped in the database (another change's) does not open as this one
  const other = store.submitChange({
    env,
    items: [{ path: '/g', name: 'KEY', value: 'attacker-value' }],
    user: ana,
    source: 'api',
  }).change!;
  const otherDraft = core.db.get<{ draft: string }>('SELECT draft FROM secret_changes WHERE id = ?', other.id)!.draft;
  core.db.run('UPDATE secret_changes SET draft = ? WHERE id = ?', otherDraft, id);
  assert.throws(() => store.applyPendingChange(id, ADMIN), /does not open/);
  core.db.run('UPDATE secret_changes SET draft = ? WHERE id = ?', row.draft, id);
  // applied: live from now, written as whoever asked, applied by whoever applied
  const done = store.applyPendingChange(id, ADMIN, { expect_digest: r.change!.draft_digest });
  assert.equal(done.status, 'applied');
  assert.equal(done.user_id, 'u-ana');
  assert.equal(done.applied_by, 'System');
  assert.equal(
    new secrets.Interpolator(false, [], { of: { secret_environment: 'guarded' } }).text("${{ secrets['/g/KEY'] }}"),
    'guarded-value-c0de',
  );
  assert.equal(
    core.db.get<{ draft: string }>('SELECT draft FROM secret_changes WHERE id = ?', id)!.draft,
    '',
    'the draft is kept after its use',
  );
  assert.throws(() => store.applyPendingChange(id, ADMIN), /no longer waiting/);
  // the other one was asked for when there was no value: its ground moved, so it is refused, not applied over it
  assert.throws(() => store.applyPendingChange(other.id, ADMIN), /changed after this change was asked for/);
  assert.equal(store.closePendingChange(other.id, 'rejected').status, 'rejected');
  assert.equal(core.db.get<{ draft: string }>('SELECT draft FROM secret_changes WHERE id = ?', other.id)!.draft, '');
  // the hook the approvals engine takes: the gate decides, and it is told of what waits
  const told: string[] = [];
  store.onSecretChangePending((c) => told.push(c.id));
  store.setSecretChangeGate(({ env: e, user }) => (e.protected && user.id !== 'u-breakglass' ? 'pending' : 'apply'));
  assert.equal(
    store.submitChange({ env, items: [{ path: '/g', name: 'KEY', value: 'second' }], user: person('u-breakglass'), source: 'api' }).status,
    'applied',
  );
  const waits = store.submitChange({ env, items: [{ path: '/g', name: 'KEY', value: 'third' }], user: ana, source: 'api' });
  assert.equal(waits.status, 'pending');
  assert.deepEqual(told, [waits.change!.id]);
  store.noteChangeApproval(waits.change!.id, 'approval-1');
  assert.equal(store.getChange(waits.change!.id)!.approval_id, 'approval-1');
});

test('generated values: the right shape, drawn evenly, never the same twice', () => {
  assert.match(store.generateValue({ kind: 'hex', length: 40 }), /^[0-9a-f]{40}$/);
  assert.match(store.generateValue({ kind: 'base64url', length: 43 }), /^[A-Za-z0-9_-]{43}$/);
  assert.match(store.generateValue({ kind: 'uuid' }), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(store.generateValue({ kind: 'words', length: 6 }), /^([a-z]+-){5}[a-z]+$/);
  assert.match(store.generateValue(undefined), /^[A-Za-z0-9]{32}$/);
  assert.match(store.generateValue({ kind: 'password', length: 24, alphabet: 'abcdefghij!?' }), /^[a-j!?]{24}$/);
  assert.throws(() => store.generateValue({ kind: 'password', length: 4 }), /16 to 1,024/);
  assert.throws(() => store.generateValue({ kind: 'password', length: 20, alphabet: 'abc' }), /alphabet/);
  assert.throws(() => store.generateValue({ kind: 'nope' as 'hex' }), /one of/);
  assert.ok(store.GENERATOR_WORDS >= 256);
  const seen = new Set(Array.from({ length: 200 }, () => store.generateValue({ kind: 'password', length: 32 })));
  assert.equal(seen.size, 200);
  // an alphabet of 62 does not divide 256: a byte taken modulo 62 would favour its first eight characters by a
  // quarter. Over 124000 draws each character comes about 2000 times, within 12 %
  const counts = new Map<string, number>();
  for (const ch of Array.from({ length: 124 }, () => store.generateValue({ kind: 'password', length: 1000 })).join(''))
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  assert.equal(counts.size, 62);
  for (const [ch, n] of counts) assert.ok(n > 1760 && n < 2240, `${ch} came ${n} times of an expected 2000`);
});
