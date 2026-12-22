/**
 * Who learns and changes what with secrets, against a running Core (no agent, no network):
 *
 * - every registered read, asked by a key that is not told which secrets exist, a key limited to one app and a person
 *   with no grant: none names a hidden secret, a server they may not see, or an app outside the key;
 * - every registered write of a secret, asked by a Manage key limited to one app: refused;
 * - a value sent as a secret is sealed, whatever its name was before;
 * - a server's own value, a rotation, a generator, a revert and the list of changes.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withRegistry } from '../../../scripts/core-registry.mts';
import { callShapes } from '../src/openapi.ts';
import { startCore, type Vigil } from './helpers.ts';

const registry = await withRegistry(({ reads, writes }) => {
  const shapes = callShapes();
  const of = (kind: string, names: Iterable<string>) => [...names].map((name) => ({ name, kind, params: shapes.get(name)?.params as any }));
  return [...of('read', reads.keys()), ...of('write', writes.keys())];
});

/** what nobody outside may read back, wherever it turns up in an answer */
const NAME = 'ZQHIDSECRET';
const FOLDER = 'zqhidfolder';
const SERVER = 'zqhidserver';
const APP = 'zqhidapp';
const VALUE = 'ZQVALUE';

let v: Vigil;
const ids: Record<string, string> = {};
type Call = (name: string, params?: object) => Promise<{ status: number; text: string; json: any }>;
const caller =
  (headers: Record<string, string>): Call =>
  async (name, params = {}) => {
    const r = await fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(params),
    });
    const text = await r.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, text, json };
  };
const key = async (name: string, access: string, more: object = {}) => {
  const k = await v.write<{ key: string; secret: string }>('CreateApiKey', { name, access, ...more });
  return caller({ 'x-api-key': k.key, 'x-api-secret': k.secret });
};
const person = async (name: string) => {
  const p = await v.as(name, `${name}-Passw0rd-xyz`);
  ids[name] = (await v.read<any[]>('ListUsers', {})).find((u) => u.username === name).id;
  return caller({ cookie: p.cookie });
};
const set = (name: string, value: string, o: object = {}, env = 'base') =>
  v.write<any>('SetSecrets', { env, changes: [{ path: '/', name, value, ...o }] });
const onDisk = (s: string) => readdirSync(v.dataDir).filter((f) => /\.db(-wal)?$/.test(f) && readFileSync(join(v.dataDir, f)).includes(s));

let admin: Call;
let none: Call;
let kview: Call;
let kviewall: Call;
let kmanage: Call;
before(async () => {
  v = await startCore({ approveSignUps: true, env: { VIGIL_LOCAL_AGENT: 'false' } });
  admin = caller({ cookie: v.cookie });
  const server = (name: string) =>
    v.write<{ id: string }>('CreateServer', { name, config: { address: 'wss://127.0.0.1:1', enabled: false } });
  const app = (name: string, server_id: string, environment = '') =>
    v.write<{ id: string }>('CreateApp', {
      name,
      config: { server_id, compose: 'services:\n  a:\n    image: busybox:1.37\n', environment },
    });
  ids.seen = (await server('seenserver')).id;
  ids.server = (await server(SERVER)).id;
  ids.app = (await app('seenapp', ids.seen)).id;
  ids.hidden = (await app(APP, ids.server)).id;
  await v.write('CreateSecretEnvironment', { name: 'Prod', slug: 'prod', protected: true });
  await v.write('CreateSecretEnvironment', { name: 'Staging', slug: 'staging' });
  await v.write('SetSecretsPolicy', { default_use: 'nobody' });
  await v.write('CreateSecret', { path: `/${FOLDER}`, name: NAME, value: `${VALUE}-1` });
  await v.write('SetSecrets', { changes: [{ path: `/${FOLDER}`, name: NAME, value: `${VALUE}-2` }] });
  ids.secret = (await v.read<any>('GetSecret', { path: `/${FOLDER}`, name: NAME })).id;
  ids.change = (await v.read<any[]>('ListSecretChanges', {}))[0].id;
  await v.write('CreateSecretSnapshot', { env: 'base', label: 'before' });
  await v.write('CreateSecretShare', { from: { path: `/${FOLDER}`, name: NAME }, hours: 5 });
  await v.write('SetSecrets', { env: 'prod', changes: [{ path: `/${FOLDER}`, name: NAME, value: `${VALUE}-3` }] });
  await v.write('SetApprovalPolicy', { target: { type: 'App', id: ids.hidden }, required: 1 });
  ids.request = (await admin('DeployApp', { app: ids.hidden })).json.approval_request.id;
  none = await person('nora');
  const resources = [{ type: 'App', id: ids.app }];
  kview = await key('sar view', 'View', { resources });
  kviewall = await key('sar view all', 'View');
  kmanage = await key('sar manage', 'Manage', { resources });
});
after(async () => {
  await v?.stop();
});

/** Params for a call: each it knows by name (of the hidden thing), and a harmless value for the rest it must have. */
function paramsFor(s: any, mode: 'id' | 'name'): Record<string, unknown> {
  const by = (id: string, name: string) => (mode === 'id' ? id : name);
  const known: Record<string, unknown> = {
    app: by(ids.hidden, APP),
    server: by(ids.server, SERVER),
    path: `/${FOLDER}`,
    name: NAME,
    env: 'base',
    ts: 1000,
    from: 1,
    to: 2,
    version: 1,
    to_version: 1,
  };
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(s?.properties ?? {})) {
    if (k in known) out[k] = known[k];
    else if (k === 'target') out[k] = { type: 'App', id: by(ids.hidden, APP) };
    else if (k === 'id' && mode === 'id') out[k] = ids.secret;
    else if ((s?.required ?? []).includes(k)) out[k] = k === 'changes' ? [{ path: `/${FOLDER}`, name: NAME, value: 'x' }] : 'x';
  }
  return out;
}
/** What an answer names that was not in the question. */
const leaked = (text: string, sent: string, words: string[]) => words.filter((w) => w && text.includes(w) && !sent.includes(w));

test('no read names a hidden secret, server or app to a key or a person who may not know of it', async () => {
  const reads = registry.filter((c) => c.kind === 'read');
  assert.ok(reads.length > 200, `${reads.length} reads`);
  const outside = [NAME, FOLDER, VALUE, APP, SERVER, ids.hidden, ids.server];
  // a View only key on all resources sees the apps and the servers, and still no secret's name
  const who: [string, Call, string[]][] = [
    ['a View key on one app', kview, outside],
    ['a Manage key on one app', kmanage, outside],
    ['a View key on all resources', kviewall, [NAME, FOLDER, VALUE]],
    ['a person with no grant', none, outside],
  ];
  const said: string[] = [];
  for (const [label, call, words] of who)
    for (const { name, params } of reads)
      for (const p of [
        {},
        paramsFor(params, 'id'),
        paramsFor(params, 'name'),
        ...(name === 'GetApprovalRequest' ? [{ id: ids.request }] : []),
      ]) {
        const r = await call(name, p);
        const l = leaked(r.text, JSON.stringify(p), words);
        if (l.length) said.push(`${label}: ${name} ${JSON.stringify(p)} → ${r.status} ${l.join(', ')}`);
      }
  assert.deepEqual([...new Set(said)], []);
});

test('no write of a secret goes through for a Manage key limited to one app, and none tells it a value or a name', async () => {
  const before = await v.read<any>('GetSecret', { path: `/${FOLDER}`, name: NAME });
  const writes = registry.filter(
    (c) =>
      c.kind === 'write' &&
      /Secret|EnvironmentKey|RestoreEnvironment/.test(c.name) &&
      !/^(Lock|Unlock)Secrets$|SecretsPassword/.test(c.name),
  );
  assert.ok(writes.length > 20, `${writes.length} writes`);
  const through: string[] = [];
  for (const { name, params } of writes)
    for (const mode of ['id', 'name'] as const) {
      const p: Record<string, unknown> = { ...paramsFor(params, mode), ...(name === 'RevertSecretChange' ? { id: ids.change } : {}) };
      if (name === 'ImportSecrets') p.text = `${NAME}=x\n`;
      if (name === 'CreateSecretShare') p.from = { path: `/${FOLDER}`, name: NAME };
      if (/^(SetSecrets|ImportSecrets|ExportSecrets|GenerateSecretValue|RevealSecret|RollbackSecret)$/.test(name)) delete p.target;
      if (name === 'MoveSecret') p.to_name = 'MOVED';
      if (name === 'RevokeSecretShare') p.id = (await v.read<any[]>('ListSecretShares', {}))[0].id;
      const r = await kmanage(name, p);
      if (r.status < 400) through.push(`${name} ${JSON.stringify(p)} → ${r.status} ${r.text.slice(0, 120)}`);
      const l = leaked(r.text, JSON.stringify(p), [NAME, VALUE]);
      if (l.length) through.push(`${name} ${JSON.stringify(p)} names ${l.join(', ')}`);
    }
  assert.deepEqual(through, []);
  const now = await v.read<any>('GetSecret', { path: `/${FOLDER}`, name: NAME });
  assert.deepEqual([now.values, now.generator, now.rotation], [before.values, before.generator, before.rotation]);
  // a person with no grant who asks for all of a folder, or an environment, is refused without a name
  for (const [name, p] of [
    ['ExportSecrets', { path: `/${FOLDER}` }],
    ['RestoreEnvironment', { env: 'base', ts: 1000 }],
  ] as const) {
    const r = await none(name, p);
    assert.equal(r.status, 403, `${name}: ${r.text}`);
    assert.deepEqual(leaked(r.text, JSON.stringify(p), [NAME, FOLDER, VALUE]), []);
  }
  // an approval request on an app outside it is not its to take back either
  assert.equal((await kmanage('WithdrawApprovalRequest', { id: ids.request })).status, 404);
  assert.equal((await v.read<any>('GetApprovalRequest', { id: ids.request })).status, 'pending');
});

test("a limited key reads inside its reveal paths, uses what its person may, and changes no secret; an app's links stay savable", async () => {
  await set('SARKEY', 'sar-value-1', { path: '/sar' });
  const inside = await key('sar paths', 'Manage', {
    resources: [
      { type: 'App', id: ids.app },
      { type: 'Server', id: ids.seen },
    ],
    reveal_paths: ['base:/sar/**'],
  });
  assert.equal((await inside('RevealSecret', { path: '/sar', name: 'SARKEY' })).json.value, 'sar-value-1');
  assert.deepEqual(
    (await inside('ListStoredSecrets')).json.secrets.map((s: any) => s.key),
    ['/sar/SARKEY'],
  );
  assert.equal((await inside('SetSecrets', { changes: [{ path: '/sar', name: 'SARKEY', value: 'x' }] })).status, 403);
  assert.equal((await inside('DeleteSecret', { path: '/sar', name: 'SARKEY' })).status, 403);
  // what an app it saves names is its person's to use, as before: such an app goes on deploying
  const names = (ref: string) => inside('UpdateApp', { app: ids.app, config: { environment: `A=\${{ secrets['${ref}'] }}\n` } });
  assert.equal((await names('/sar/SARKEY')).status, 200);
  assert.equal((await names(`/${FOLDER}/${NAME}`)).status, 200);
  assert.equal((await kmanage('UpdateApp', { app: ids.app, config: { links: ['https://seen.example'] } })).status, 200);
});

test('a value sent as a secret is sealed, also under a name that was plain, with every earlier version of it', async () => {
  const at = async (name: string) => {
    const s = (await v.read<any>('ListStoredSecrets', {})).secrets.find((x: any) => x.name === name);
    return [s.is_secret, s.values.base?.value];
  };
  // SetSecrets
  await set('WASPLAIN', 'sar-plain-first', { is_secret: false });
  assert.deepEqual(await at('WASPLAIN'), [false, 'sar-plain-first']);
  const r = await set('WASPLAIN', 'sk_live_sar_one', { is_secret: true });
  assert.deepEqual(await at('WASPLAIN'), [true, undefined]);
  assert.equal(r.change.items[0].made_secret, true, JSON.stringify(r));
  assert.match(r.change.summary, /\/WASPLAIN is a secret now/);
  const old = await v.read<any[]>('ListSecretVersions', { name: 'WASPLAIN' });
  assert.deepEqual(
    old.map((x) => x.value),
    [undefined, undefined],
  );
  assert.deepEqual([onDisk('sk_live_sar_one'), onDisk('sar-plain-first')], [[], []]);
  // the same value, sent as a secret: the kind is the change
  await set('SAMEVALUE', 'sar-same-value', { is_secret: false });
  assert.equal((await set('SAMEVALUE', 'sar-same-value', { is_secret: true })).status, 'applied');
  assert.deepEqual(await at('SAMEVALUE'), [true, undefined]);
  // left out, a name stays what it is; `false` never opens a secret
  await set('STAYS', 'sar-stays', { is_secret: false });
  await set('STAYS', 'sar-stays-2');
  assert.deepEqual(await at('STAYS'), [false, 'sar-stays-2']);
  await set('WASPLAIN', 'sk_live_sar_two', { is_secret: false });
  assert.deepEqual(await at('WASPLAIN'), [true, undefined]);
  // ImportSecrets, and its preview says which names become secrets
  await set('IMPORTED', 'sar-import-first', { is_secret: false });
  const text = 'IMPORTED=sar-import-live\nSTAYS=sar-stays-2\nBRANDNEW=sar-new\n';
  // unless the import says so: a plain name stays plain, and the answers name it
  const kept = await v.write<any>('ImportSecrets', { text, dry_run: true });
  assert.deepEqual(
    [kept.changes.map((c: any) => [c.name, c.kind, !!c.made_secret]), kept.plain],
    [
      [
        ['IMPORTED', 'changed', false],
        ['STAYS', 'same', false],
        ['BRANDNEW', 'new', false],
      ],
      ['/IMPORTED', '/STAYS'],
    ],
  );
  const same = await v.write<any>('ImportSecrets', { text: 'STAYS=sar-stays-2\n' });
  assert.deepEqual([same.status, same.plain, await at('STAYS')], ['unchanged', ['/STAYS'], [false, 'sar-stays-2']]);
  assert.deepEqual((await set('STAYS', 'sar-stays-2')).plain, ['/STAYS']);
  assert.equal((await set('WASPLAIN', 'sk_live_sar_two')).plain, undefined);
  const look = await v.write<any>('ImportSecrets', { text, is_secret: true, dry_run: true });
  assert.deepEqual(
    look.changes.map((c: any) => [c.name, c.kind, !!c.made_secret]),
    [
      ['IMPORTED', 'changed', true],
      ['STAYS', 'changed', true],
      ['BRANDNEW', 'new', false],
    ],
  );
  assert.deepEqual(await at('IMPORTED'), [false, 'sar-import-first'], 'a preview changes nothing');
  await v.write('ImportSecrets', { text, is_secret: true });
  assert.deepEqual(
    [await at('IMPORTED'), await at('STAYS')],
    [
      [true, undefined],
      [true, undefined],
    ],
  );
  assert.deepEqual(onDisk('sar-import-live'), []);
  // a plain name deleted and set again without a word on its kind is a secret, as any new name is
  await set('CAMEBACK', 'sar-back-first', { is_secret: false });
  await v.write('DeleteSecret', { name: 'CAMEBACK' });
  await set('CAMEBACK', 'sar-back-live');
  assert.deepEqual(await at('CAMEBACK'), [true, undefined]);
  assert.deepEqual([onDisk('sar-back-live'), onDisk('sar-back-first')], [[], []]);
  // where changes wait, the request says so, and the approval seals it
  await set('INPROD', 'sar-prod-first', { is_secret: false });
  const waits = await set('INPROD', 'sar-prod-live', { is_secret: true }, 'prod');
  assert.equal(waits.status, 'pending');
  assert.match(waits.change.summary, /\/INPROD is a secret now/);
  assert.deepEqual(await at('INPROD'), [false, 'sar-prod-first']);
});

test('making a plain name a secret by a new value needs Manage wherever it has one', async () => {
  const sam = await person('sam');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: ids.sam }, pattern: 'staging:/kinds/**', level: 'Manage' });
  await v.write('SetSecrets', { changes: [{ path: '/kinds', name: 'SHARED', value: 'one', is_secret: false }] });
  const r = await sam('SetSecrets', {
    env: 'staging',
    changes: [{ path: '/kinds', name: 'SHARED', value: 'sar-sam-live', is_secret: true }],
  });
  assert.equal(r.status, 403, r.text);
  assert.match(r.json.error, /Manage on \/kinds\/SHARED in Base/);
  assert.deepEqual(onDisk('sar-sam-live'), []);
});

test("a server's own value is nobody's who may not see the server, in every call that takes or lists one", async () => {
  const target = { type: 'Server', id: ids.server };
  const own = (name: string, value: string, is_secret: boolean) =>
    v.write('SetSecrets', { target, changes: [{ path: '/ov', name, value, is_secret }] });
  await v.write('SetSecrets', { changes: [{ path: '/ov', name: 'HOST', value: 'base.internal', is_secret: false }] });
  await own('HOST', 'zqov-1.internal', false);
  await own('HOST', 'zqov-2.internal', false);
  await own('PW', 'zqov-password', true);
  const ria = await person('ria');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: ids.ria }, pattern: 'base:/ov/**', level: 'Manage', reveal: true });
  const at = { path: '/ov', name: 'HOST' };
  for (const id of [ids.server, SERVER]) {
    const t = { target: { type: 'Server', id } };
    for (const [name, p] of [
      ['RevealSecret', { ...at, ...t }],
      ['RevealSecret', { path: '/ov', name: 'PW', ...t }],
      ['DiffSecretVersions', { ...at, ...t, from: 1, to: 2, values: true }],
      ['ExportSecrets', { path: '/ov', ...t }],
      ['ListSecretVersions', { ...at, ...t }],
      ['SetSecrets', { ...t, changes: [{ ...at, value: 'x' }] }],
      ['GenerateSecretValue', { path: '/ov', name: 'PW', ...t }],
      ['RollbackSecret', { ...at, ...t, to_version: 1 }],
      ['ImportSecrets', { path: '/ov', ...t, text: 'HOST=x\n' }],
    ] as const) {
      const r = await ria(name, p);
      assert.equal(r.status, 404, `${name}: ${r.text}`);
      assert.doesNotMatch(r.text, /zqov/);
    }
  }
  for (const [name, p] of [
    ['ListStoredSecrets', {}],
    ['GetSecret', at],
    ['ListSecretVersions', at],
    ['ListSecretChanges', {}],
    ['PreviewEnvironmentAt', { env: 'base', ts: 1000 }],
  ] as const) {
    const r = await ria(name, p);
    assert.equal(r.status, 200, `${name}: ${r.text}`);
    assert.doesNotMatch(r.text, new RegExp(`zqov|${SERVER}|${ids.server}`), name);
  }
  // with View on the server, the same calls answer
  await v.write('GrantOnResource', { user_target: { type: 'User', id: ids.ria }, resource_target: target, permission: 'View' });
  assert.match((await ria('ExportSecrets', { path: '/ov', inherit: false, target })).text, /zqov-2\.internal/);
  assert.match((await ria('ListSecretChanges', {})).text, new RegExp(SERVER));
});

test('a rotation and a generator are changed by whoever manages every environment they decide over', async () => {
  await v.write('CreateSecretEnvironment', { name: 'Live', slug: 'live' });
  const at = { path: '/rot', name: 'SIGN' };
  for (const env of ['live', 'staging']) await v.write('SetSecrets', { env, changes: [{ ...at, value: `sar-rot-${env}` }] });
  const rotation = { schedule: 'every 30 days', envs: ['live'], then: 'notice' };
  await v.write('UpdateSecretSettings', { ...at, generator: { kind: 'hex', length: 64 }, rotation });
  const ola = await person('ola');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: ids.ola }, pattern: 'staging:/rot/**', level: 'Manage' });
  const off = { schedule: '', envs: ['staging'], then: 'notice' };
  for (const p of [{ rotation: off }, { rotation: { ...rotation, envs: ['staging'] } }, { generator: { kind: 'words', length: 4 } }]) {
    const r = await ola('UpdateSecretSettings', { ...at, ...p });
    assert.equal(r.status, 403, `${JSON.stringify(p)}: ${r.text}`);
    assert.match(r.json.error, /in Live/);
  }
  const s = await v.read<any>('GetSecret', at);
  assert.deepEqual([s.rotation, s.generator], [rotation, { kind: 'hex', length: 64 }]);
  // what is hers alone she changes: a secret with a value in Staging only
  await v.write('SetSecrets', { env: 'staging', changes: [{ path: '/rot', name: 'HERS', value: 'x' }] });
  const hers = { path: '/rot', name: 'HERS', generator: { kind: 'uuid' }, rotation: { ...rotation, envs: ['staging'] } };
  assert.equal((await ola('UpdateSecretSettings', hers)).status, 200);
  assert.equal((await ola('UpdateSecretSettings', { ...hers, rotation: off })).status, 200);
});

test('a change undone touches only the secret it wrote: one gone since is refused, never another under its name', async () => {
  await v.write('SetSecrets', { changes: [{ path: '/m', name: 'KEY', value: 'first' }] });
  const id = (await v.read<any[]>('ListSecretChanges', { path: '/m', name: 'KEY' }))[0].id;
  await v.write('DeleteSecret', { path: '/m', name: 'KEY' });
  await v.write('SetSecrets', { changes: [{ path: '/m', name: 'NEWKEY', value: 'live' }] });
  await v.write('MoveSecret', { path: '/m', name: 'NEWKEY', to_name: 'KEY' });
  const r = await admin('RevertSecretChange', { id });
  assert.equal(r.status, 409, r.text);
  assert.match(r.json.error, /\/m\/KEY/);
  assert.equal((await v.write<any>('RevealSecret', { path: '/m', name: 'KEY' })).value, 'live');
});

test('a waiting change is not applied to another secret that took its name', async () => {
  const at = { path: '/swap', name: 'KEY' };
  await v.write('SetSecrets', { env: 'staging', changes: [{ ...at, value: 'one' }] });
  const pending = await v.write<any>('SetSecrets', { env: 'prod', changes: [{ ...at, value: 'for-the-first' }] });
  await v.write('SetSecrets', { env: 'staging', changes: [{ path: '/swap', name: 'OTHER', value: 'two' }] });
  await v.write('DeleteSecret', at);
  await v.write('MoveSecret', { path: '/swap', name: 'OTHER', to_name: 'KEY' });
  await v.write('CreateLocalUser', { username: 'adm2', password: 'adm2-Passw0rd-xyz' });
  await v.write('UpdateUserAdmin', { user: 'adm2', admin: true });
  const adm2 = await v.as('adm2', 'adm2-Passw0rd-xyz');
  await assert.rejects(adm2.write('ApproveRequest', { id: pending.change.approval_id }), /409/);
  assert.equal((await admin('RevealSecret', { ...at, env: 'prod' })).status, 404);
});

test('an approval does to a name what its request said: it never makes a plain value elsewhere a secret, nor shows one', async () => {
  const adm2 = await v.as('adm2', 'adm2-Passw0rd-xyz');
  const ask = async (name: string, o: object = {}) => (await set(name, 'sar-asked', o, 'prod')).change.approval_id as string;
  const kind = async (name: string) => (await v.read<any>('GetSecret', { name })).is_secret;
  const refused = async (id: string) => {
    assert.equal((await v.read<any>('GetApprovalRequest', { id })).changed, true);
    await assert.rejects(adm2.write('ApproveRequest', { id }), /409.*changed since/);
    assert.equal((await v.read<any>('GetApprovalRequest', { id })).status, 'stale');
  };
  // new when it was asked for, and made a plain value in other environments since
  const said = await ask('LATER', { is_secret: true });
  const unsaid = await ask('LATER_TOO');
  for (const name of ['LATER', 'LATER_TOO']) for (const env of ['base', 'staging']) await set(name, 'sar-shown', { is_secret: false }, env);
  await refused(said);
  await refused(unsaid);
  assert.equal(await kind('LATER'), false);
  assert.equal((await v.read<any>('GetSecret', { name: 'LATER' })).values.staging.value, 'sar-shown');
  // a secret when it was asked for, and made plain since: the value would be shown
  await set('OPENED', 'sar-hidden');
  const opened = await ask('OPENED');
  await v.write('UpdateSecretSettings', { name: 'OPENED', is_secret: false });
  await refused(opened);
  // plain all along: it stays so, and one that said it makes a secret does
  await set('BOTH', 'sar-shown', { is_secret: false });
  await adm2.write('ApproveRequest', { id: await ask('BOTH') });
  assert.deepEqual([await kind('BOTH'), (await v.read<any>('GetSecret', { name: 'BOTH' })).values.prod.value], [false, 'sar-asked']);
  await v.write('SetSecrets', { env: 'prod', changes: [{ name: 'BOTH', value: 'sar-live', is_secret: true }] });
  const makes = (await v.read<any[]>('ListApprovalRequests', { status: 'pending' })).find((r) => /BOTH is a secret now/.test(r.summary));
  // one Vigil 1.1.4 left waiting did not say it
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const row = db.prepare('SELECT items FROM secret_changes WHERE id = ?').get(makes.change_id) as { items: string };
  const items = (x: string) => db.prepare('UPDATE secret_changes SET items = ? WHERE id = ?').run(x, makes.change_id);
  items(row.items.replace(',"made_secret":true', ''));
  assert.equal((await v.read<any>('GetApprovalRequest', { id: makes.id })).changed, true);
  items(row.items);
  db.close();
  await adm2.write('ApproveRequest', { id: makes.id });
  assert.equal(await kind('BOTH'), true);
});

test('a leak made a secret under a name that is plain in another environment needs Manage there too', async () => {
  const kim = await person('kim');
  const token = `ghp_${'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6'}`;
  const app = await v.write<any>('CreateApp', {
    name: 'leaky',
    config: { server_id: ids.seen, compose: 'services: {}\n', environment: `GH_TOKEN=${token}\n`, secret_environment: 'staging' },
  });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: ids.kim },
    resource_target: { type: 'App', id: app.id },
    permission: 'Manage',
  });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: ids.kim },
    resource_target: { type: 'Server', id: ids.seen },
    permission: { level: 'View', specific: ['Attach'] },
  });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: ids.kim }, pattern: 'staging:/**', level: 'Manage' });
  await v.write('CreateSecretEnvironment', { name: 'Dev', slug: 'dev' });
  await set('GH_TOKEN', 'sar-plain-dev', { is_secret: false }, 'dev');
  const at = app.leaks[0];
  const make = { target: { type: 'App', id: app.id }, field: at.field, line: at.line, col: at.col, rule: at.rule, name: 'GH_TOKEN' };
  const r = await kim('MakeSecretFromFinding', make);
  assert.equal(r.status, 403, r.text);
  assert.match(r.json.error, /Manage on \/GH_TOKEN in Dev/);
  assert.equal((await v.read<any>('GetSecret', { name: 'GH_TOKEN' })).is_secret, false);
  assert.equal((await admin('MakeSecretFromFinding', make)).status, 200);
  assert.equal((await v.read<any>('GetSecret', { name: 'GH_TOKEN' })).is_secret, true);
});

test('whoever manages only the names at the root is told of no other by a restore', async () => {
  const roo = await person('roo');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: ids.roo }, pattern: 'staging:/*', level: 'Manage' });
  const ts = Date.now();
  await new Promise((r) => setTimeout(r, 20));
  await v.write('SetSecrets', { env: 'staging', changes: [{ path: `/${FOLDER}`, name: NAME, value: 'x' }] });
  const r = await roo('RestoreEnvironment', { env: 'staging', ts });
  assert.equal(r.status, 403);
  assert.match(r.json.error, /Manage on \/\*\* in Staging/);
  assert.deepEqual(leaked(r.text, '', [NAME, FOLDER]), []);
});

test('a secret made in a protected environment keeps the generator it was made with', async () => {
  const at = { path: '/gen', name: 'SIGN' };
  const made = await v.write<any>('CreateSecret', { ...at, env: 'prod', generate: true, generator: { kind: 'hex', length: 64 } });
  assert.equal(made.status, 'pending');
  const adm2 = await v.as('adm2', 'adm2-Passw0rd-xyz');
  await adm2.write('ApproveRequest', { id: made.change.approval_id });
  assert.deepEqual((await v.read<any>('GetSecret', at)).generator, { kind: 'hex', length: 64 });
});

test('the list of changes is filled past those the reader may not see', async () => {
  const vic = await person('vic');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: ids.vic }, pattern: 'staging:/vic/**', level: 'Manage' });
  assert.equal((await vic('SetSecrets', { env: 'staging', changes: [{ path: '/vic', name: 'MINE', value: '1' }] })).status, 200);
  for (let i = 0; i < 101; i++) await v.write('SetSecrets', { env: 'staging', changes: [{ path: '/other', name: 'N', value: String(i) }] });
  const l = await vic('ListSecretChanges', { env: 'staging' });
  assert.deepEqual(
    l.json.map((c: any) => c.summary),
    ['set /vic/MINE in Staging'],
  );
  assert.equal((await admin('ListSecretChanges', { env: 'staging' })).json.length, 100);
});

test('someone who may read one name of a change that waits is told of that one only', async () => {
  const r = await v.write<any>('SetSecrets', {
    env: 'prod',
    changes: [
      { path: '/two', name: 'SEEN', value: '1' },
      { path: '/three', name: 'UNSEEN', value: '2' },
    ],
  });
  const wim = await person('wim');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: ids.wim }, pattern: 'prod:/two/**', level: 'View' });
  const got = await wim('GetApprovalRequest', { id: r.change.approval_id });
  assert.equal(got.status, 200);
  assert.match(got.text, /SEEN/);
  assert.doesNotMatch(got.text, /UNSEEN/);
});
