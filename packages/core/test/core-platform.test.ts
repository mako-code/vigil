/**
 * Core platform: scoped variables, YAML in the activity log, the unseen-updates count, provider accounts from
 * config, the API reference, the TypeScript client, backups (restore, S3) and branding. One real Core on the
 * sandboxed dind; a tiny fake S3 and a fake git remote on 127.0.0.1 stand in for the services that are not here
 * (untested against the real S3).
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RUN, secretValue, startCore, storedSecrets, type Vigil } from './helpers.ts';
import { VigilClient, type VigilEvent } from '../../client/src/index.ts';
import { readCoreConfig } from '../src/config.ts';

const PORT = 9171;
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const S3 = { key: 'AKIDWC2TEST', secret: 'wc2-s3-secret-key-do-not-leak', region: 'eu-west-1', bucket: 'wc2-backups', prefix: 'wc2/' };
const GIT_TOKEN = 'wc2-config-git-token-31337';
const REG_TOKEN = 'wc2-config-registry-token-42';
const LOGO = 'https://example.com/wc2-logo.svg';

let v: Vigil;
let mal: Awaited<ReturnType<Vigil['as']>>;
let malId = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ fakes
interface S3Put {
  path: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
  signatureOk: boolean;
  why: string;
}
const puts: S3Put[] = [];
let s3Fail = false;
let s3: Server;
let s3Port = 0;
const gitHits: { url: string; auth?: string }[] = [];
let git: Server;
let gitPort = 0;

/** SigV4 checked from scratch (not with Core's signer): the request as received must carry a valid signature. */
function verifySigV4(req: IncomingMessage, body: Buffer): { ok: boolean; why: string } {
  const auth = String(req.headers.authorization ?? '');
  const m =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(
      auth,
    );
  if (!m) return { ok: false, why: `authorization shape: ${auth}` };
  const [, akid, day, region, signedHeaders, signature] = m;
  if (akid !== S3.key) return { ok: false, why: 'access key id' };
  if (region !== S3.region) return { ok: false, why: 'region' };
  const amzDate = String(req.headers['x-amz-date'] ?? '');
  if (!/^\d{8}T\d{6}Z$/.test(amzDate) || amzDate.slice(0, 8) !== day) return { ok: false, why: 'x-amz-date' };
  const payloadHash = createHash('sha256').update(body).digest('hex');
  if (req.headers['x-amz-content-sha256'] !== payloadHash) return { ok: false, why: 'x-amz-content-sha256 is not the hash of the body' };
  const names = signedHeaders.split(';');
  for (const need of ['host', 'x-amz-content-sha256', 'x-amz-date'])
    if (!names.includes(need)) return { ok: false, why: `${need} not signed` };
  const url = new URL(req.url!, `http://${req.headers.host}`);
  const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const canonicalPath = url.pathname
    .split('/')
    .map((s) => enc(decodeURIComponent(s)))
    .join('/');
  const canonicalHeaders = names.map((n) => `${n}:${String(req.headers[n] ?? '').trim()}\n`).join('');
  const canonical = ['PUT', canonicalPath, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const h = (k: string | Buffer, s: string) => createHmac('sha256', k).update(s).digest();
  const key = h(h(h(h(`AWS4${S3.secret}`, day), region), 's3'), 'aws4_request');
  const expect = createHmac('sha256', key).update(toSign).digest('hex');
  return expect === signature ? { ok: true, why: '' } : { ok: false, why: 'signature does not match' };
}

async function listen(handler: Parameters<typeof createServer>[1]): Promise<[Server, number]> {
  const srv = createServer(handler);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return [srv, (srv.address() as { port: number }).port];
}

before(async () => {
  [s3, s3Port] = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const check = verifySigV4(req, body);
      puts.push({ path: req.url!, headers: req.headers, body, signatureOk: check.ok, why: check.why });
      if (s3Fail || !check.ok) {
        res.writeHead(403, { 'content-type': 'application/xml' });
        res.end('<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code><Message>no</Message></Error>');
        return;
      }
      res.writeHead(200, { etag: '"wc2"' });
      res.end();
    });
  });
  // a git remote that only records who asked and with what (then says no)
  [git, gitPort] = await listen((req, res) => {
    gitHits.push({ url: req.url!, auth: req.headers.authorization });
    res.writeHead(404);
    res.end();
  });
  v = await startCore({
    port: PORT,
    keep: true,
    env: {
      VIGIL_TITLE: 'Vigil WC2',
      VIGIL_LOGO_URL: LOGO,
      VIGIL_BACKUP_S3_ENDPOINT: `http://127.0.0.1:${s3Port}`,
      VIGIL_BACKUP_S3_BUCKET: S3.bucket,
      VIGIL_BACKUP_S3_REGION: S3.region,
      VIGIL_BACKUP_S3_PREFIX: S3.prefix,
      VIGIL_BACKUP_S3_ACCESS_KEY_ID: S3.key,
      VIGIL_BACKUP_S3_SECRET_ACCESS_KEY: S3.secret,
      // the fake S3 is plain http on loopback (http is refused unless told)
      VIGIL_BACKUP_S3_ALLOW_HTTP: '1',
      VIGIL_GIT_PROVIDERS: JSON.stringify([
        { domain: `127.0.0.1:${gitPort}`, https: false, accounts: [{ username: 'wc2-bot', token: GIT_TOKEN }] },
      ]),
      VIGIL_IMAGE_REGISTRIES: JSON.stringify([{ domain: 'registry.wc2.test', accounts: [{ username: 'wc2-pusher', token: REG_TOKEN }] }]),
    },
  });
  await v.as('wc2-mal', 'wc2-mal-password-1');
  malId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'wc2-mal').id;
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true });
  mal = await v.as('wc2-mal', 'wc2-mal-password-1');
});

after(async () => {
  try {
    for (const d of (await v.read<any[]>('ListApps')).filter((x) => x.name.startsWith('wc2-'))) {
      await v.run('DestroyApp', { app: d.id }).catch(() => {});
      await v.write('DeleteApp', { app: d.id }).catch(() => {});
    }
  } catch {}
  await v?.stop();
  if (v) rmSync(v.dataDir, { recursive: true, force: true });
  s3?.close();
  git?.close();
});

const grant = (type: string, id: string, level: string, specific: string[] = []) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: malId }, resource_target: { type, id }, permission: { level, specific } });
const meAs = async (cookie: string) => ((await (await fetch(`${v.url}/auth/me`, { headers: { cookie } })).json()) as any).user;

async function eventually<T>(fn: () => Promise<T>, ok: (x: T) => boolean, ms = 30_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const x = await fn();
    if (ok(x)) return x;
    if (Date.now() - t0 > ms) return x;
    await sleep(500);
  }
}

// ================================================================== 1. scoped variables
test("1: a server's own value is preferred over the global one; a scoped secret is redacted like any other", async () => {
  const local = await v.read('GetServer', { server: 'local' });
  await v.write('CreateSecret', { name: 'WC2_VAR', value: 'global-v', is_secret: false });
  await v.write('CreateSecret', { name: 'WC2_SEC', value: 'global-secret-value', is_secret: true });
  const d = await v.write('CreateApp', {
    name: `wc2-${RUN}-scoped`, // its container on the shared dind carries the run's tag
    config: {
      server_id: 'local',
      source: 'image',
      service: {
        image: 'busybox:1.37',
        networks: 'bridge',
        command: `sh -c 'echo x=$WC2_X; echo len=\${#WC2_S}; echo val=$WC2_S; sleep 300'`,
      },
      environment: 'WC2_X=${{ secrets.WC2_VAR }}\nWC2_S=${{ secrets.WC2_SEC }}',
    },
  });
  const logText = async () => ((await v.read<any[]>('GetAppLog', { app: d.id })) ?? []).map((x: any) => x.text).join('\n');

  let u = await v.run('DeployApp', { app: d.id });
  assert.ok(u.success, v.logsOf(u));
  let text = await eventually(logText, (t) => t.includes('x='));
  assert.match(text, /x=global-v/);
  assert.match(text, new RegExp(`len=${'global-secret-value'.length}`));

  // the server's own values
  const SCOPED_SECRET = 'wc2-scoped-secret-for-local-777';
  await v.write('SetSecrets', { target: { type: 'Server', id: 'local' }, changes: [{ name: 'WC2_VAR', value: 'local-v' }] });
  await v.write('SetSecrets', { target: { type: 'Server', id: local.id }, changes: [{ name: 'WC2_SEC', value: SCOPED_SECRET }] });
  u = await v.run('DeployApp', { app: d.id });
  assert.ok(u.success, v.logsOf(u));
  text = await eventually(logText, (t) => t.includes('x=local-v'));
  assert.match(text, /x=local-v/, 'the scoped value wins on its server');
  assert.match(text, new RegExp(`len=${SCOPED_SECRET.length}`), 'the scoped secret reached the container');
  assert.ok(!text.includes(SCOPED_SECRET), 'a scoped secret is redacted in the container log');
  assert.ok(!JSON.stringify(u).includes(SCOPED_SECRET), 'a scoped secret never appears in the update');

  // the list says where it has a value of its own for a server: a plain one as typed, a secret's never
  const all = await storedSecrets(v);
  const wv = all.find((x) => x.name === 'WC2_VAR');
  assert.deepEqual(
    wv.overrides.map((s: any) => [s.target.type, s.target_name, s.value]),
    [['Server', 'local', 'local-v']],
  );
  assert.equal(all.find((x) => x.name === 'WC2_SEC').overrides[0].value, undefined);
  assert.equal(await secretValue(v, 'WC2_SEC', { target: { type: 'Server', id: 'local' } }), SCOPED_SECRET);
  // the change that set it names it, and holds no value
  const changes = JSON.stringify([
    await v.read('ListSecretChanges', {}),
    await Promise.all((await v.read<any[]>('ListActivity', { operation: 'SetSecrets' })).map((x) => v.read('GetRun', { id: x.id }))),
  ]);
  assert.match(changes, /WC2_SEC/);
  assert.ok(!changes.includes(SCOPED_SECRET));
  await v.run('DestroyApp', { app: d.id });
  await v.write('DeleteApp', { app: d.id });
});

test("1: a non-admin sees a scoped value only for a server they can read, a secret's masked, and cannot set one", async () => {
  const local = await v.read('GetServer', { server: 'local' });
  let mine = await storedSecrets(mal);
  assert.deepEqual(mine.find((x) => x.name === 'WC2_VAR').overrides, [], 'no View on the server: its value is not shown');
  assert.ok(!JSON.stringify(mine).includes('wc2-scoped-secret-for-local-777'));
  assert.ok(!JSON.stringify(mine).includes('local-v'));
  await assert.rejects(mal.write('RevealSecret', { name: 'WC2_VAR', target: { type: 'Server', id: local.id } }), /404/);
  await grant('Server', local.id, 'View');
  mine = await storedSecrets(mal);
  assert.equal(mine.find((x) => x.name === 'WC2_VAR').overrides[0].value, 'local-v');
  assert.equal(mine.find((x) => x.name === 'WC2_SEC').overrides[0].value, undefined);
  assert.equal(await secretValue(mal, 'WC2_SEC', { target: { type: 'Server', id: local.id } }), '********');
  assert.ok(!JSON.stringify(await mal.read('ExportAllResources', { include_secrets: true })).includes('wc2-scoped-secret'), 'export');
  await assert.rejects(
    mal.write('SetSecrets', { target: { type: 'Server', id: local.id }, changes: [{ name: 'WC2_VAR', value: 'x' }] }),
    /403/,
  );
  await assert.rejects(
    mal.write('SetSecrets', { target: { type: 'Server', id: local.id }, changes: [{ name: 'WC2_VAR', remove: true }] }),
    /403/,
  );
  await grant('Server', local.id, 'None');
});

test("1: sync YAML reads and writes a secret's value for a server (target); a missing server is skipped, never applied as the base value", async () => {
  const exported = (await v.read('ExportAllResources', { manage_resources: false, include_secrets: true })).yaml as string;
  // one document per value: the base one, then the server's own; a plain value is written, a secret's never
  assert.match(exported, /^kind: Secret\nname: WC2_VAR\nvalue: global-v\nis_secret: false$/m, 'the base entry');
  assert.match(exported, /^kind: Secret\nname: WC2_VAR\ntarget: server:local\nvalue: local-v\nis_secret: false$/m);
  assert.ok(!exported.includes('wc2-scoped-secret-for-local-777'), 'a secret value was exported');

  // WC2_VAR declares no base value (delete mode removes it), a value for a server that is not there and one whose target
  // names neither a server nor a swarm (both skipped, never the base value)
  const text = (synced: string) =>
    [
      'kind: Secret',
      'name: WC2_VAR',
      'target: server:local',
      'value: from-sync',
      'is_secret: false',
      '---',
      'kind: Secret',
      'name: WC2_VAR',
      'target: server:wc2-no-such-server',
      'value: nowhere',
      'is_secret: false',
      '---',
      'kind: Secret',
      'name: WC2_ONLY_SCOPED',
      'target: Server:local',
      'value: only-here-secret',
      '---',
      'kind: Secret',
      'name: WC2_BAD',
      'target: cluster:x',
      'value: bad',
      '---',
      synced,
    ].join('\n');
  const s = await v.write('CreateBlueprint', {
    name: 'wc2-sync',
    config: {
      file_contents: text('kind: Secret\nname: WC2_SYNCED\nvalue: one\ndescription: made by a sync\nis_secret: false\n'),
      manage_resources: false,
      include_secrets: true,
      delete: true,
    },
  });
  await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  const pending = await v.read('GetBlueprint', { blueprint: s.id });
  assert.equal(pending.info.plan_error, undefined, pending.info.plan_error);
  const problems = pending.info.problems as any[];
  assert.ok(
    problems.some(
      (p) =>
        p.level === 'warning' &&
        p.code === 'err.sync.noScopeTarget' &&
        p.params.target === 'wc2-no-such-server' &&
        p.params.name === 'WC2_VAR',
    ),
    JSON.stringify(problems),
  );
  assert.ok(
    problems.some((p) => p.level === 'warning' && p.code === 'err.sync.badScope' && p.params.name === 'WC2_BAD'),
    JSON.stringify(problems),
  );
  assert.ok(!JSON.stringify(pending.info).includes('only-here-secret'), 'a secret in the plan');
  const u = await v.run('ApplyBlueprint', { blueprint: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.ok(!JSON.stringify(u).includes('only-here-secret'), 'a secret in the sync log');
  let vars = await storedSecrets(v);
  const wv = vars.find((x) => x.name === 'WC2_VAR');
  // every value is its own entry: the server's is set, and the base one the file does not name goes (delete mode)
  assert.deepEqual(
    wv.overrides.map((x: any) => x.value),
    ['from-sync'],
  );
  assert.equal(wv.values.base, undefined, 'a value for one server stood in for the base value');
  const only = vars.find((x) => x.name === 'WC2_ONLY_SCOPED');
  assert.equal(only.values.base, undefined);
  assert.equal(only.is_secret, true);
  assert.equal(await secretValue(v, 'WC2_ONLY_SCOPED', { target: { type: 'Server', id: 'local' } }), 'only-here-secret');
  assert.ok(!vars.some((x) => x.name === 'WC2_BAD'));
  // delete mode removed what the file does not name (WC2_SEC, with every value it had)
  assert.ok(!vars.some((x) => x.name === 'WC2_SEC'));
  // one made by the sync, then changed by it (value and secrecy)
  const made = vars.find((x) => x.name === 'WC2_SYNCED');
  assert.deepEqual(
    { value: made.values.base.value, description: made.description, is_secret: made.is_secret },
    { value: 'one', description: 'made by a sync', is_secret: false },
  );
  const local = await v.read('GetServer', { server: 'local' });
  await grant('Server', local.id, 'View');
  const masked = (await storedSecrets(mal)).find((x) => x.name === 'WC2_ONLY_SCOPED');
  assert.equal(masked.overrides[0].value, undefined, 'a secret is never shown to a non-admin');
  await grant('Server', local.id, 'None');
  await v.write('UpdateBlueprint', {
    blueprint: s.id,
    config: { file_contents: text('kind: Secret\nname: WC2_SYNCED\nvalue: two\ndescription: made by a sync\n') },
  });
  const u2 = await v.run('ApplyBlueprint', { blueprint: s.id });
  assert.ok(u2.success, v.logsOf(u2));
  vars = await storedSecrets(v);
  const synced = vars.find((x) => x.name === 'WC2_SYNCED');
  assert.equal(synced.is_secret, true);
  assert.equal(synced.values.base.value, undefined);
  assert.equal(await secretValue(v, 'WC2_SYNCED'), 'two');
  assert.equal(vars.find((x) => x.name === 'WC2_VAR').overrides[0].value, 'from-sync', 'a second run changes nothing it already applied');
  assert.equal(
    vars.find((x) => x.name === 'WC2_VAR').overrides[0].version,
    2,
    'a second run wrote a version of what it had applied already',
  );
  await v.write('DeleteBlueprint', { blueprint: s.id });
});

// ================================================================== 2. activity log as YAML
test('2: config changes record the declaration before and after as YAML, secrets masked for every reader', async () => {
  const st = await v.write('CreateApp', {
    name: 'wc2-yaml',
    config: { server_id: 'local', compose: 'services:\n  a:\n    image: busybox:1.37\n', webhook_secret: 'wc2-hook-secret-abc' },
  });
  await v.write('UpdateApp', {
    app: st.id,
    config: { compose: 'services:\n  b:\n    image: busybox:1.37\n', webhook_secret: 'wc2-hook-secret-def' },
  });
  const list = await v.read<any[]>('ListActivity', { target: { type: 'App', id: st.id } });
  const row = list.find((x) => x.operation === 'UpdateApp');
  assert.equal(row.prev_yaml, undefined, 'lists carry no YAML');
  const full = await v.read('GetRun', { id: row.id });
  assert.match(full.prev_yaml, /^kind: App\nname: wc2-yaml\n/);
  assert.match(full.prev_yaml, /^config:$/m);
  assert.match(full.prev_yaml, /a:\n/);
  assert.match(full.current_yaml, /b:\n/);
  assert.match(full.current_yaml, /^ {2}server: local$/m, 'ids written as names, as the export does');
  assert.match(full.current_yaml, /^ {2}webhook_secret: ["']?\*{8}["']?$/m);
  assert.ok(!JSON.stringify(full).includes('wc2-hook-secret'), 'a webhook secret in an update');
  const created = await v.read('GetRun', { id: list.find((x) => x.operation === 'CreateApp').id });
  assert.equal(created.prev_yaml, '');
  assert.match(created.current_yaml, /^kind: App$/m);

  // an alerter's URL is a credential: masked in the YAML a Read user gets
  const al = await v.write('CreateNotificationChannel', {
    name: 'wc2-alerter',
    config: { endpoint: { type: 'Slack', params: { url: 'https://hooks.slack.com/services/T0/B0/wc2SLACKTOKEN1' } } },
  });
  await v.write('UpdateNotificationChannel', {
    channel: al.id,
    config: { endpoint: { type: 'Slack', params: { url: 'https://hooks.slack.com/services/T0/B0/wc2SLACKTOKEN2' } } },
  });
  await grant('NotificationChannel', al.id, 'View');
  const upd = (await v.read<any[]>('ListActivity', { target: { type: 'NotificationChannel', id: al.id } })).find(
    (x) => x.operation === 'UpdateNotificationChannel',
  );
  const seen = await mal.read('GetRun', { id: upd.id });
  assert.match(seen.current_yaml, /^kind: NotificationChannel\nname: wc2-alerter$/m);
  assert.ok(!JSON.stringify(seen).includes('wc2SLACKTOKEN'), 'an alerter URL in an update a Read user reads');
  await grant('NotificationChannel', al.id, 'None');
  await v.write('DeleteNotificationChannel', { channel: al.id });
  await v.write('DeleteApp', { app: st.id });
  const deleted = (await v.read<any[]>('ListActivity', { target: { type: 'App', id: st.id } })).find((x) => x.operation === 'DeleteApp');
  const dfull = await v.read('GetRun', { id: deleted.id });
  assert.match(dfull.prev_yaml, /^name: wc2-yaml$/m);
  assert.equal(dfull.current_yaml, '');
});

// ================================================================== 3. unseen updates
test('3: /auth/me counts the updates since the person last looked that they may see, not their own', async () => {
  await mal.write('SetLastSeenActivity', {});
  assert.equal((await meAs(mal.cookie)).unseen_activity, 0);
  const st = await v.write('CreateApp', {
    name: 'wc2-unseen',
    config: { server_id: 'local', compose: 'services:\n  a:\n    image: busybox:1.37\n' },
  });
  // System updates (a variable) and an app they cannot read are not theirs to see
  await v.write('CreateSecret', { name: 'WC2_UNSEEN', value: 'x', is_secret: false });
  let me = await meAs(mal.cookie);
  assert.equal(me.unseen_activity, 0, 'nothing they may see happened');
  assert.equal(typeof me.last_activity_view, 'number');
  await grant('App', st.id, 'Manage');
  await v.write('UpdateApp', { app: st.id, config: { environment: 'A=1' } });
  await v.write('UpdateApp', { app: st.id, config: { environment: 'A=2' } });
  me = await meAs(mal.cookie);
  // the CreateApp from before the grant counts too: they can read it now (the grant itself is a System update)
  const expected = (await mal.read<any[]>('ListActivity', {})).filter(
    (x) => x.start_ts > me.last_activity_view && x.operator !== malId,
  ).length;
  assert.equal(expected, 3);
  assert.equal(me.unseen_activity, 3);
  assert.ok(me.unseen_activity_as_of >= me.last_activity_view);
  // their own change is not news to them
  await mal.write('UpdateApp', { app: st.id, config: { environment: 'A=3' } });
  assert.equal((await meAs(mal.cookie)).unseen_activity, 3);
  assert.equal((await mal.read('GetUnseenActivityCount')).count, 3);
  const seen = await mal.write('SetLastSeenActivity', {});
  assert.ok(seen.last_activity_view >= me.last_activity_view);
  assert.equal((await meAs(mal.cookie)).unseen_activity, 0);
  await grant('App', st.id, 'None');
  await v.write('DeleteApp', { app: st.id });
  await v.write('DeleteSecret', { name: 'WC2_UNSEEN' });
});

// ================================================================== 4. providers from config
test("4: accounts from Core's config are listed by name (never a token) and their token reaches git", async () => {
  const gitList = await v.read<any[]>('ListGitAccountsFromConfig');
  const ours = gitList.find((p) => p.domain === `127.0.0.1:${gitPort}`);
  assert.deepEqual(ours.accounts, [{ username: 'wc2-bot' }]);
  assert.equal(ours.https, false);
  const regs = await v.read<any[]>('ListRegistryAccountsFromConfig');
  assert.deepEqual(regs.find((p) => p.domain === 'registry.wc2.test')?.accounts, [{ username: 'wc2-pusher' }]);
  // with a server target the agent's own accounts are merged (the local agent reads the same environment)
  const withAgent = await v.read<any[]>('ListGitAccountsFromConfig', { target: { type: 'Server', id: 'local' } });
  assert.ok(withAgent.some((p) => p.domain === `127.0.0.1:${gitPort}`));
  // a non-admin may list names, never with a target they cannot read
  await assert.rejects(mal.read('ListGitAccountsFromConfig', { target: { type: 'Server', id: 'local' } }), /403/);
  const everything = JSON.stringify([gitList, regs, withAgent, await mal.read('ListGitAccountsFromConfig')]);
  assert.ok(!everything.includes(GIT_TOKEN) && !everything.includes(REG_TOKEN), 'a config token was returned');

  // a workflow's checkout naming the config account clones with its token (the fake remote records the header), and
  // logs hide it
  const r = await v.write('CreateWorkflow', {
    name: 'wc2-checkout',
    config: {
      steps: [
        {
          kind: 'checkout',
          name: 'Thing',
          server: 'local',
          git_provider: `127.0.0.1:${gitPort}`,
          git_https: false,
          git_account: 'wc2-bot',
          repo: 'wc2/thing',
          branch: 'main',
        },
      ],
    },
  });
  const u = await v.run('RunWorkflow', { workflow: r.id }, 60_000);
  assert.equal(u.success, false, 'the fake remote refuses');
  const basic = Buffer.from(`wc2-bot:${GIT_TOKEN}`).toString('base64');
  assert.ok(
    gitHits.some((h) => h.auth === `Basic ${basic}`),
    `git asked without the config token: ${JSON.stringify(gitHits)}`,
  );
  assert.ok(!JSON.stringify(u).includes(GIT_TOKEN), 'the token in the clone update');
  await v.write('DeleteWorkflow', { workflow: r.id });
});

test('4: config parsing: bad JSON is reported by name only; a logo must be one the browser will load', () => {
  const keep = { ...process.env };
  // what Core's log says (log.ts writes errors to stderr)
  const errors: string[] = [];
  const orig = process.stderr.write;
  process.stderr.write = ((s: string) => (errors.push(String(s)), true)) as typeof process.stderr.write;
  try {
    process.env.VIGIL_GIT_PROVIDERS = '[{"domain": "x", "accounts": [{"username": "u", "token": "tok-SHOULD-NOT-PRINT"}]';
    process.env.VIGIL_LOGO_URL = 'http://plain.example.com/logo.png';
    let c = readCoreConfig();
    assert.deepEqual(c.git_providers, []);
    assert.equal(c.logo_url, '');
    assert.ok(errors.some((e) => e.includes('VIGIL_GIT_PROVIDERS is not JSON')));
    assert.ok(!errors.join('\n').includes('tok-SHOULD-NOT-PRINT'));
    process.env.VIGIL_GIT_PROVIDERS = '{"domain": "git.example.com", "account": [{"username": "u", "token": "t"}]}';
    process.env.VIGIL_LOGO_URL = 'data:image/png;base64,iVBORw0KGgo=';
    c = readCoreConfig();
    assert.deepEqual(c.git_providers, [{ domain: 'git.example.com', https: true, accounts: [{ username: 'u', token: 't' }] }]);
    assert.equal(c.logo_url, 'data:image/png;base64,iVBORw0KGgo=');
    process.env.VIGIL_LOGO_URL = 'javascript:alert(1)';
    assert.equal(readCoreConfig().logo_url, '');
  } finally {
    process.stderr.write = orig;
    for (const k of ['VIGIL_GIT_PROVIDERS', 'VIGIL_LOGO_URL']) if (keep[k] === undefined) delete process.env[k];
  }
});

// ================================================================== 5. API reference
test("5: /openapi.json describes each call's params and what it needs", async () => {
  const doc: any = await (await fetch(`${v.url}/openapi.json`)).json();
  const schema = (p: string) => doc.paths[p].post.requestBody.content['application/json'].schema;
  assert.deepEqual(schema('/api/v1/GetTag'), { type: 'object', properties: { tag: { type: 'string' } }, required: ['tag'] });
  // one app, or several (apps, or a name pattern): none of them required alone
  const deploy = schema('/api/v1/DeployApp');
  assert.deepEqual(deploy.required ?? [], []);
  for (const k of ['app', 'apps', 'pattern']) assert.ok(deploy.properties[k], k);
  // RunBuild the same: one build, or several
  const build = schema('/api/v1/RunBuild');
  assert.deepEqual(build.required ?? [], []);
  for (const k of ['build', 'builds', 'pattern']) assert.ok(build.properties[k], k);
  assert.equal(doc.paths['/api/v1/DeployApp'].post['x-permission'], 'Operate on the app');
  // an execution that needs more than Operate says so (its level in EXECUTIONS)
  for (const name of ['DeleteVolume', 'PruneVolumes', 'PruneSystem', 'TagImage', 'BackupVolume'])
    assert.equal(doc.paths[`/api/v1/${name}`].post['x-permission'], 'Manage on the server', name);
  assert.equal(doc.paths['/api/v1/PruneImages'].post['x-permission'], 'Operate on the server');
  assert.equal(doc.paths['/api/v1/RestoreCoreDatabase'].post['x-permission'], 'Admin');
  assert.equal(doc.paths['/api/v1/CreateSecretEnvironment'].post['x-permission'], 'Admin, or the capability secrets.environments.manage');
  assert.equal(doc.paths['/api/v1/UpdateSecurityPolicy'].post['x-permission'], 'Admin');
  assert.ok(schema('/api/v1/CreateApp').properties.config.properties.compose, 'a create carries its config schema');
  assert.deepEqual(schema('/api/v1/ListActivity').properties.target.required, ['type', 'id']);
  assert.ok(doc.info['x-calls'].with_params / doc.info['x-calls'].total > 0.9, JSON.stringify(doc.info['x-calls']));
});

// ================================================================== 6. the TypeScript client
test('6: @vigil/client reads, writes, executes, waits, and follows /ws with an API key', async () => {
  const k = await v.write('CreateApiKey', { name: 'wc2-client' });
  const client = new VigilClient({ url: v.url, key: k.key, secret: k.secret });
  const apps = await client.read('ListApps', {});
  assert.ok(Array.isArray(apps));
  const events: VigilEvent[] = [];
  const sub = client.subscribe((e) => events.push(e));
  try {
    const hello = await sub.ready;
    assert.equal(hello.user.username, 'admin');
    const tag = await client.write('CreateTag', { name: 'wc2-client-tag' });
    await client.write('CreateSecret', { name: 'WC2_CLIENT', value: 'typed', is_secret: false });
    const u = await client.executeAndWait('BackupCoreDatabase', {});
    assert.equal(u.status, 'Complete');
    assert.ok(u.logs.length >= 1);
    for (let i = 0; i < 40 && !events.some((e) => e.type === 'run' && e.run.id === u.id && e.run.status === 'Complete'); i++)
      await sleep(100);
    assert.ok(
      events.some((e) => e.type === 'run' && e.run.operation === 'SetSecrets'),
      "the write's update arrived on the socket",
    );
    assert.ok(
      events.some((e) => e.type === 'run' && e.run.id === u.id && e.run.status === 'Complete'),
      "the execution's update arrived",
    );
    assert.ok(
      events.some((e) => e.type === 'update_log' && e.id === u.id),
      'its log lines streamed',
    );
    const vars = await client.read('ListStoredSecrets', {});
    assert.equal(vars.secrets.find((x) => x.name === 'WC2_CLIENT')?.values.base?.value, 'typed');
    await client.write('DeleteTag', { tag: tag.id });
    await client.write('DeleteSecret', { name: 'WC2_CLIENT' });
  } finally {
    sub.close();
  }
  // a wrong secret is refused for calls and for the socket
  const bad = new VigilClient({ url: v.url, key: k.key, secret: 'S-wrong' });
  await assert.rejects(bad.read('ListApps', {}), (e: any) => e.status === 401);
  await assert.rejects(bad.subscribe(() => {}).ready);
});

// ================================================================== 8. branding
test('8: the title and logo are in /auth/info and GetCoreInfo', async () => {
  const info: any = await (await fetch(`${v.url}/auth/info`)).json();
  assert.equal(info.title, 'Vigil WC2');
  assert.equal(info.logo_url, LOGO);
  const core = await v.read('GetCoreInfo');
  assert.equal(core.logo_url, LOGO);
  assert.equal(core.title, 'Vigil WC2');
});

// ================================================================== 7. backups: S3 and restore (last: it restarts Core)
test('7: each backup is uploaded to S3 with a valid SigV4 signature; a failed upload keeps the local one', async () => {
  puts.length = 0;
  const u = await v.run('BackupCoreDatabase', {});
  assert.ok(u.success, v.logsOf(u));
  assert.equal(puts.length, 1);
  const put = puts[0];
  assert.ok(put.signatureOk, put.why);
  // encrypted with the backup key before it leaves Core (by default)
  assert.match(put.path, new RegExp(`^/${S3.bucket}/wc2/vigil-[0-9TZ-]+\\.db\\.vgb$`));
  assert.equal(put.body.subarray(0, 8).toString(), 'VIGILBK1');
  assert.ok(!put.body.includes(Buffer.from('SQLite format 3')), 'the database went to S3 as it is');
  const backups = await v.read<any[]>('ListCoreBackups');
  assert.equal(backups[0].s3.ok, true);
  const status = await v.read('GetCoreBackupStatus');
  assert.equal(status.s3.enabled, true);
  assert.equal(status.s3.bucket, S3.bucket);
  assert.ok(!JSON.stringify(status).includes(S3.secret) && !JSON.stringify(status).includes(S3.key), 'S3 keys returned');
  assert.ok(!JSON.stringify(u).includes(S3.secret));
  await assert.rejects(mal.read('GetCoreBackupStatus'), /403/);

  s3Fail = true;
  const f = await v.run('BackupCoreDatabase', {});
  s3Fail = false;
  assert.equal(f.success, false);
  assert.match(v.logsOf(f), /S3 said 403 SignatureDoesNotMatch/);
  assert.match(v.logsOf(f), /backup on Core's disk is kept/);
  const after = await v.read<any[]>('ListCoreBackups');
  assert.equal(after.length, backups.length + 1);
  assert.equal(after[0].s3.ok, false);
});

test('7: RestoreCoreDatabase: admins only, refuses what is not a backup, keeps the current database, swaps at restart', async () => {
  // a plain backup (encryption turned off): the encrypted ones are backups-encrypted.test.ts's
  await v.write('UpdateBackupEncryption', { encrypt: false });
  // the state the backup holds, then a change after it
  await v.write('CreateSecret', { name: 'WC2_IN_BACKUP', value: 'yes', is_secret: false });
  const b = await v.run('BackupCoreDatabase', {});
  assert.ok(b.success, v.logsOf(b));
  const file = (await v.read<any[]>('ListCoreBackups'))[0].file;
  await v.write('CreateSecret', { name: 'WC2_AFTER_BACKUP', value: 'yes', is_secret: false });
  const dir = join(v.dataDir, 'backups');

  // a non-admin is refused before anything is staged
  await assert.rejects(mal.execute('RestoreCoreDatabase', { password: 'test-admin-pw', file }), /403/);
  assert.ok(!existsSync(join(v.dataDir, 'restore-pending.db')));
  // names outside the backups, and files that are not Vigil backups: the run fails and stages nothing
  for (const bad of ['../vigil.db', '/etc/passwd', 'vigil.db', 'something.db', 'vigil-nope.db']) {
    const u = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: bad });
    assert.equal(u.success, false, bad);
    assert.match(v.logsOf(u), /Name a backup|No backup named/, bad);
  }
  writeFileSync(join(dir, 'vigil-not-sqlite.db'), 'hello');
  const junk = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: 'vigil-not-sqlite.db' });
  assert.equal(junk.success, false);
  assert.match(v.logsOf(junk), /not a SQLite database/);
  const other = new DatabaseSync(join(dir, 'vigil-other-sqlite.db'));
  other.exec('CREATE TABLE t (x)');
  other.close();
  assert.match(
    v.logsOf(await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: 'vigil-other-sqlite.db' })),
    /not a Vigil backup/,
  );
  // a Vigil database with no enabled admin: whoever signs up next would own it
  const src = new DatabaseSync(join(dir, file));
  src.exec(`VACUUM INTO '${join(dir, 'vigil-no-admin.db').replace(/'/g, "''")}'`);
  src.close();
  const na = new DatabaseSync(join(dir, 'vigil-no-admin.db'));
  na.exec('DELETE FROM users');
  na.close();
  assert.match(v.logsOf(await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: 'vigil-no-admin.db' })), /no enabled admin/);
  assert.ok(!existsSync(join(v.dataDir, 'restore-pending.db')), 'a refused restore staged nothing');

  // the real one
  const r = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file });
  assert.ok(r.success, v.logsOf(r));
  assert.match(v.logsOf(r), /Restart Core now/);
  assert.ok(existsSync(join(v.dataDir, 'restore-pending.db')));
  const kept = readdirSync(join(dir, 'pre-restore'));
  assert.equal(kept.length, 1);
  assert.ok(
    !(await v.read<any[]>('ListCoreBackups')).some((x) => x.file.includes('pre-restore')),
    'the safety copy is not listed as a backup',
  );
  assert.equal((await v.read('GetCoreBackupStatus')).pending_restore.file, file);
  // nothing changed under the running Core
  assert.ok((await storedSecrets(v)).some((x) => x.name === 'WC2_AFTER_BACKUP'));

  // restart on the same data: the backup is the database now
  await v.stop();
  const proc = await boot(v.dataDir);
  try {
    const login = await fetch(`${v.url}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
    });
    assert.equal(login.status, 200, await login.clone().text());
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const call = async (name: string, params = {}) =>
      (
        await fetch(`${v.url}/api/v1/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify(params),
        })
      ).json() as Promise<any>;
    const vars = (await call('ListStoredSecrets')).secrets;
    assert.ok(vars.some((x: any) => x.name === 'WC2_IN_BACKUP'));
    assert.ok(!vars.some((x: any) => x.name === 'WC2_AFTER_BACKUP'), 'what changed after the backup is gone');
    assert.ok(!existsSync(join(v.dataDir, 'restore-pending.db')));
    const st = await call('GetCoreBackupStatus');
    assert.equal(st.pending_restore, null);
    assert.equal(st.last_restore.file, file);
    const ups = await call('ListActivity', { operation: 'RestoreCoreDatabase' });
    assert.ok(
      ups.some((x: any) => x.success && x.status === 'Complete' && x.operator_name === 'admin'),
      'the restore is in the restored log',
    );
  } finally {
    proc.kill('SIGTERM');
    await sleep(300);
  }
  // after() stops v again: harmless
});

/** Start Core again on the same data dir (no sign-up: the restored database has its admin). */
async function boot(dataDir: string): Promise<ChildProcess> {
  let out = '';
  const proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
    cwd: ROOT,
    // the port the first Core was given (VIGIL_TEST_PORT_BASE may move it from PORT)
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_DATA_DIR: dataDir,
      VIGIL_PORT: String(v.port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_PUBLIC_URL: `http://127.0.0.1:${v.port}`,
      VIGIL_LOCAL_SERVER_NAME: 'local',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  // as long as startCore waits (helpers.ts): a cold start beside a busy suite takes longer than 10 s
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${v.port}/health`)).ok) return proc;
    } catch {}
    await sleep(100);
  }
  proc.kill();
  throw new Error(`Core did not start again:\n${out}`);
}
