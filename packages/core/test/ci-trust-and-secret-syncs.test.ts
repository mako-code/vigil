/**
 * CI trust and the GitHub secret syncs, attacked: pushes without an unlocked session, plans changed after they were
 * seen, repositories made again under a name, rules with no events, rules whose saver is no admin any more, and
 * refused tokens.
 *
 * Two Cores against one fake GitHub: `v` for CI trust (apps on a server that is nowhere: a run starts and fails at
 * once), `s` for the secret syncs (with a secrets password set, as an install that guards its values has).
 */
import { fileURLToPath } from 'node:url';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApprovalRequestDetail, CiTrustRule, SecretSyncDetail } from '@vigil/shared';
import { sealText } from '@vigil/shared/node/sealed-box';
import { FakeGithub } from './fake-github.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const P = `p29-${RUN}-`;
const U = RUN.replace(/\W/g, '').toUpperCase();
const SLUG = `p29${RUN.replace(/\W/g, '').toLowerCase()}`;
const REPO = 'acme/api';
const SHOP = 'acme/shop29';
const SECRETS_PW = `p29-secrets-${RUN}-pw`;
const COMPOSE = 'services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n';
const TMP = mkdtempSync(join(tmpdir(), 'vigil-p29-'));

let v: Vigil;
let s: Vigil;
const fake = new FakeGithub();
let nowhere: string;
let installation: ReturnType<FakeGithub['install']>;

async function app(name: string) {
  return (await v.write('CreateApp', { name: `${P}${name}`, config: { server_id: nowhere, compose: COMPOSE } })) as {
    id: string;
    name: string;
  };
}
const ruleConfig = (grants: object, o: { repo?: string; match?: object } = {}) => {
  const ids = fake.idsOf(o.repo ?? REPO);
  return {
    issuer: 'github',
    issuer_url: fake.issuer,
    match: { repository: o.repo ?? REPO, repository_id: String(ids.id), owner_id: String(ids.owner_id), ...o.match },
    grants,
  };
};
const rule = (core: Pick<Vigil, 'write'>, name: string, grants: object, o: { repo?: string; match?: object } = {}) =>
  core.write<CiTrustRule>('CreateCiTrustRule', { name: `${P}${name}`, config: ruleConfig(grants, o) });
const job = (claims: Record<string, unknown> = fake.jobClaims(REPO)) => fake.mintOidc(claims, { audience: v.url });
async function exchange(token: string, ruleName?: string) {
  const r = await fetch(`${v.url}/auth/ci/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, ...(ruleName ? { rule: `${P}${ruleName}` } : {}) }),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
async function ci(bearer: string, name: string, params: object = {}) {
  const r = await fetch(`${v.url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
    body: JSON.stringify(params),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
async function seal(value: string, run_id: string) {
  const k = (await (await fetch(`${v.url}/auth/ci/key`)).json()) as { key_id: string; key: string };
  return { key_id: k.key_id, sealed: sealText(JSON.stringify({ v: value, run_id, aud: v.url }), k.key) };
}
type Detail = SecretSyncDetail & { plan?: string; run?: { written: string[]; removed: string[]; left: string[] } };
const setSecret = (name: string, value: string, path = '/shop') =>
  s.write('SetSecrets', { env: SLUG, changes: [{ path, name, value, is_secret: true }] });

before(async () => {
  await fake.start();
  await fake.rotateOidcKey('k1');
  fake.addRepo(SHOP, { 'compose.yaml': 'services: {}\n' });
  const env = { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api, VIGIL_LOCAL_AGENT: 'false', VIGIL_CI_JWKS_REFETCH_S: '1' };
  [v, s] = await Promise.all([startCore({ env }), startCore({ env })]);
  nowhere = (await v.write('CreateServer', { name: `${P}nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id;
  // the syncs' Core: the GitHub App with Secrets granted, an environment with values, and a secrets password
  const manifest = (await s.write('StartGithubAppManifest', { name: 'Vigil pass 29', org: 'acme' })).manifest;
  const made = fake.makeApp(manifest, { login: 'acme', type: 'Organization' });
  installation = fake.install({ account: 'acme', selection: 'selected', repos: [SHOP] });
  installation.permissions.secrets = 'write';
  await s.write('RegisterGithubApp', {
    app_id: made.id,
    private_key: made.pem,
    webhook_secret: made.webhook_secret,
    server_url: fake.base,
  });
  await s.write('CreateSecretEnvironment', { name: `${P}env`, slug: SLUG });
  await setSecret(`DB_URL_${U}`, `postgres://shop:pw-${RUN}@db/shop`);
  await s.write('SetSecretsPassword', { password: SECRETS_PW });
});
after(async () => {
  await Promise.all([v?.stop(), s?.stop()]);
  await fake.stop();
  rmSync(TMP, { recursive: true, force: true });
});

// ------------------------------------------------------------------ secret syncs
let sync: Detail;
test('a push is an export: with a secrets password set, nothing is pushed until the session is unlocked', async () => {
  sync = await s.write<Detail>('CreateSecretSync', {
    name: `${P}shop`,
    config: { source: { environment: SLUG, path: '/shop' }, dest: { repository: SHOP } },
  });
  // the gate every other way out has: this session may not read the value as typed
  await assert.rejects(s.write('ExportSecrets', { env: SLUG, path: '/shop', format: 'dotenv' }), /403.*secrets password/);
  await assert.rejects(
    s.write('ApplySecretSync', { sync: sync.id }),
    /403.*secrets password/,
    'a session that may not read a value pushed it to where a workflow reads it',
  );
  assert.deepEqual(fake.secretNames(SHOP), [], 'the value left Vigil without the secrets password');
  await s.write('UnlockSecrets', { password: SECRETS_PW });
  const done = await s.write<Detail>('ApplySecretSync', { sync: sync.id, plan: sync.plan });
  assert.deepEqual(done.run!.written, [`DB_URL_${U}`]);
  assert.equal(fake.secretValue(SHOP, `DB_URL_${U}`), `postgres://shop:pw-${RUN}@db/shop`);
});

test('Apply pushes what was looked at: a name added since is refused with the plan, and pushed once it is seen', async () => {
  await setSecret(`FIRST_${U}`, `first-${RUN}`);
  const seen = await s.read<Detail>('GetSecretSync', { sync: sync.id });
  assert.deepEqual(
    seen.items.filter((i) => i.state === 'new').map((i) => i.name),
    [`FIRST_${U}`],
  );
  // someone who may write the folder adds a name between the look and the click
  await setSecret(`SLIPPED_IN_${U}`, `slipped-${RUN}`);
  await assert.rejects(s.write('ApplySecretSync', { sync: sync.id, plan: seen.plan }), /409/, 'a name nobody looked at was pushed');
  assert.equal(fake.secretNames(SHOP).includes(`SLIPPED_IN_${U}`), false);
  assert.equal(fake.secretNames(SHOP).includes(`FIRST_${U}`), false, 'a refused push wrote part of itself');
  const again = await s.read<Detail>('GetSecretSync', { sync: sync.id });
  const done = await s.write<Detail>('ApplySecretSync', { sync: sync.id, plan: again.plan });
  assert.deepEqual(done.run!.written.sort(), [`FIRST_${U}`, `SLIPPED_IN_${U}`].sort());
});

test('a sync pushes to the repository it was made for: one made again under the same name gets nothing', async () => {
  const was = fake.idsOf(SHOP).id;
  // the repository is renamed away (or deleted), and someone else in the organisation makes a new one of that name
  fake.repoIds.set(SHOP.toLowerCase(), {
    id: 990_000 + Number(U.replace(/\D/g, '').slice(0, 4) || 1),
    owner_id: fake.idsOf(SHOP).owner_id,
  });
  fake.secrets.delete(SHOP.toLowerCase());
  for (const k of [...fake.secrets.keys()]) if (k.toLowerCase().startsWith(SHOP)) fake.secrets.delete(k);
  await setSecret(`AFTER_${U}`, `after-${RUN}`);
  const seen = await s.read<Detail>('GetSecretSync', { sync: sync.id });
  await assert.rejects(
    s.write('ApplySecretSync', { sync: sync.id, plan: seen.plan }),
    /409.*another repository/,
    'values were pushed to a repository that only has the name',
  );
  assert.deepEqual(fake.secretNames(SHOP), [], "the new repository of that name holds a value of Vigil's");
  assert.equal(String((seen as any).dest.repository_id), String(was), 'a sync keeps no id of its repository');
  // an admin who saves the sync again says: this repository, as it is now
  const cfg = { source: { environment: SLUG, path: '/shop' }, dest: { repository: SHOP } };
  const saved = await s.write<Detail>('UpdateSecretSync', { sync: sync.id, config: cfg });
  assert.equal(String((saved as any).dest.repository_id), String(fake.idsOf(SHOP).id));
  const done = await s.write<Detail>('ApplySecretSync', { sync: sync.id, plan: saved.plan });
  assert.ok(done.run!.written.includes(`AFTER_${U}`));
});

// ------------------------------------------------------------------ CI trust
test('a rule with no events refuses every job that runs proposed code: reviews of a pull request, a merge queue, any ref of a pull request', async () => {
  const a = await app('events');
  await rule(v, 'events', { apps: [a.name] });
  const proposed: [string, string][] = [
    ['pull_request_review', 'refs/pull/7/merge'],
    ['pull_request_review_comment', 'refs/pull/7/merge'],
    ['merge_group', 'refs/heads/gh-readonly-queue/main/pr-7-0123abc'],
    // an event Vigil has no name for, on a pull request's ref: the ref says whose code it is
    ['some_later_event', 'refs/pull/7/head'],
  ];
  for (const [event, ref] of proposed) {
    const r = await exchange(await job(fake.jobClaims(REPO, { event, ref })), 'events');
    assert.equal(r.status, 401, `a ${event} job on ${ref} got a credential from a rule that lists no event`);
  }
  assert.equal((await exchange(await job(fake.jobClaims(REPO, { event: 'push' })), 'events')).status, 200);
  // a rule that lists the event takes it, as before
  await rule(v, 'events-listed', { apps: [a.name] }, { match: { events: ['pull_request_review'] } });
  assert.equal(
    (await exchange(await job(fake.jobClaims(REPO, { event: 'pull_request_review', ref: 'refs/pull/7/merge' })), 'events-listed')).status,
    200,
  );
});

test('a rule is worth what its last saver is: once they are no admin, its jobs get nothing until an admin saves it', async () => {
  const a = await app('maker');
  const pw = `pat-Pw-${RUN}-9!x`;
  const made = await v.write('CreateLocalUser', { username: `${P}pat`, password: pw });
  const patId = made.id ?? (await v.read<any[]>('ListUsers')).find((u) => u.username === `${P}pat`).id;
  await v.write('UpdateUserAdmin', { user: patId, admin: true });
  const pat = await v.as(`${P}pat`, pw);
  // pat's own repository, every app
  const r = await rule(pat, 'maker', { apps: [`${P}*`] }, { repo: 'pat/own' });
  const claims = () => fake.jobClaims('pat/own');
  const first = await exchange(await job(claims()), 'maker');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal((await ci(first.body.token, 'GetApp', { app: a.id })).status, 200);
  await v.write('UpdateUserAdmin', { user: patId, admin: false });
  assert.equal(
    (await ci(first.body.token, 'GetApp', { app: a.id })).status,
    401,
    'a credential of a rule whose maker lost admin still reads',
  );
  assert.equal((await ci(first.body.token, 'DeployApp', { app: a.id })).status, 401);
  assert.equal(
    (await exchange(await job(claims()), 'maker')).status,
    401,
    'someone who is no admin any more still lets their repository deploy',
  );
  const shown = await v.read<CiTrustRule & { stopped?: boolean }>('GetCiTrustRule', { rule: r.id });
  assert.equal(shown.stopped, true, 'the rule does not say that it is stopped');
  // an admin looks at it and saves it: it is theirs now
  await v.write('UpdateCiTrustRule', { rule: r.id, config: ruleConfig({ apps: [a.name] }, { repo: 'pat/own' }) });
  assert.equal((await exchange(await job(claims()), 'maker')).status, 200);
  assert.equal((await v.read<CiTrustRule & { stopped?: boolean }>('GetCiTrustRule', { rule: r.id })).stopped, false);
});

test('whoever made the rule never approves the values its job asks to keep in a protected environment', async () => {
  await v.write('CreateSecretEnvironment', { name: `${P}guarded`, slug: `${SLUG}g`, protected: true });
  const a = await app('keep');
  await rule(v, 'keep', { apps: [a.name], values: { names: ['KEPT_TOKEN'], store: { environment: `${SLUG}g`, path: '/ci' } } });
  const c = await exchange(await job(), 'keep');
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const held = await ci(c.body.token, 'DeployApp', { app: a.id, values: { KEPT_TOKEN: await seal(`kept-${RUN}`, c.body.run_id) } });
  assert.equal(held.status, 202, JSON.stringify(held.body));
  const id = held.body.approval_request.id as string;
  const mine = await v.read<ApprovalRequestDetail>('GetApprovalRequest', { id });
  assert.deepEqual(
    [mine.kind, mine.status, mine.may_decide, mine.why_not],
    ['secret_change', 'pending', false, 'own'],
    'whoever made the rule may approve what its own job hands over',
  );
  await assert.rejects(v.write('ApproveRequest', { id }), /403/);
});

test("one issuer address is one CI system: a second rule that reads its tokens as the other system's is refused", async () => {
  const a = await app('kind');
  await rule(v, 'kind-github', { apps: [a.name] });
  const other = { ...ruleConfig({ apps: [a.name] }), issuer: 'gitlab' };
  await assert.rejects(
    v.write('CreateCiTrustRule', { name: `${P}kind-gitlab`, config: other }),
    /409/,
    "one issuer's tokens are read as GitHub's by one rule and as GitLab's by another",
  );
});

test("the CLI never asks for the job's token to send it over plain http", async () => {
  const before_ = fake.idTokenCalls.length;
  const r = await new Promise<{ code: number; text: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      [join(ROOT, 'packages/cli/src/main.ts'), 'app', 'ls', '--oidc', '--url', 'http://vigil.invalid'],
      {
        cwd: TMP,
        env: { PATH: process.env.PATH ?? '', HOME: TMP, XDG_CONFIG_HOME: join(TMP, 'config'), ...fake.runner(fake.jobClaims(REPO)) },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    child.on('close', (code) => resolve({ code: code ?? 1, text }));
  });
  assert.equal(r.code, 1);
  assert.match(r.text, /plain http/);
  assert.equal(fake.idTokenCalls.length, before_, "the job's token was asked for, to be sent unencrypted");
});

// last: it locks this file's address out of refused tokens for a while
test('refused tokens from an address never lock a real job out: twenty of them, and a job a rule names still signs in', async () => {
  const a = await app('lock');
  await rule(v, 'lock', { apps: [a.name] });
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await exchange(`a.b.${i}`)).status;
  assert.equal(last, 429, 'refused tokens are not slowed down any more');
  const r = await exchange(await job(), 'lock');
  assert.equal(
    r.status,
    200,
    `a job on a runner that shares its address with whoever sent the refused tokens cannot deploy: ${JSON.stringify(r.body)}`,
  );
  // and what is refused is still answered as locked
  assert.equal((await exchange('a.b.c')).status, 429);
  assert.equal((await exchange(await job(fake.jobClaims('acme/no-rule')))).status, 429);
});
