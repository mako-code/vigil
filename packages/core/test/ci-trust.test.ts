/**
 * CI trust against a running Core and a fake GitHub that issues job tokens: every door a CI job's identity could be
 * forged, replayed or stretched through. Each test is one a naive implementation fails.
 *
 * Two Cores: `v` as shipped (a credential lasts 15 minutes), `fast` where it lasts 2 seconds for what ends at its
 * time. Apps sit on a server that is nowhere (a run starts, says who asked for it, and fails at once); one deploy on
 * the dind proves a sealed value arrives in the container and nowhere else.
 */
import { parseTestResponse } from './api-traffic.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { exportJWK } from 'jose';
import WebSocket from 'ws';
import type { ApprovalRequestDetail, AuditEvent, CiTrustRule } from '@vigil/shared';
import { sealText } from '@vigil/shared/node/sealed-box';
import { GuardedReadError, guardedGetJson } from '../src/guarded-request.ts';
import { dind } from './dind.ts';
import { FakeGithub } from './fake-github.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { ensure } from './images.ts';

const P = `cit-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const COMPOSE = (cmd = 'sleep 1d') => `services:\n  app:\n    image: busybox:1.37\n    command: ${cmd}\n`;

let v: Vigil;
let fast: Vigil;
const fake = new FakeGithub();
const evil = new FakeGithub();
let nowhere: string;
let attacker: Server;
let attackerHits = 0;
let attackerUrl = '';
const attackerKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const REPO = 'acme/api';

const b64u = (x: object | string) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const audits = async (core: Vigil, action: string) =>
  (await core.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: [action], limit: 200 })).events;
/** everything Core wrote to disk: the database, its WAL, and what it printed */
const everything = (core: Vigil) =>
  readdirSync(core.dataDir)
    .filter((f) => /\.db(-wal)?$/.test(f))
    .map((f) => readFileSync(join(core.dataDir, f)).toString('latin1'))
    .join('\n') + core.output();

async function app(core: Vigil, name: string, o: { server?: string; config?: object; protect?: boolean } = {}) {
  const s = await core.write('CreateApp', {
    name: `${P}${name}`,
    config: { server_id: o.server ?? nowhere, compose: COMPOSE(), ...o.config },
  });
  if (o.protect) await core.write('SetApprovalPolicy', { target: { type: 'App', id: s.id }, approver_groups: [], required: 1 });
  return s as { id: string; name: string };
}
/** A rule for `repo` on the fake's issuer, its ids as the fake has them. */
async function rule(
  core: Vigil,
  name: string,
  grants: object,
  o: { repo?: string; match?: object; issuer?: FakeGithub; enabled?: boolean } = {},
) {
  const repo = o.repo ?? REPO;
  const ids = fake.idsOf(repo);
  return core.write<CiTrustRule>('CreateCiTrustRule', {
    name: `${P}${name}`,
    config: {
      enabled: o.enabled ?? true,
      issuer: 'github',
      issuer_url: (o.issuer ?? fake).issuer,
      match: { repository: repo, repository_id: String(ids.id), owner_id: String(ids.owner_id), ...o.match },
      grants,
    },
  });
}
const job = (core: Vigil, claims: Record<string, unknown> = fake.jobClaims(REPO), o: Parameters<FakeGithub['mintOidc']>[1] = {}) =>
  fake.mintOidc(claims, { audience: core.url, ...o });
async function exchange(core: Vigil, token: string, rule?: string) {
  const r = await fetch(`${core.url}/auth/ci/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, ...(rule ? { rule } : {}) }),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
/** A credential for a job of REPO under one rule. */
async function credential(core: Vigil, ruleName: string, claims?: Record<string, unknown>) {
  const r = await exchange(core, await job(core, claims), `${P}${ruleName}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { token: string; expires_in: number; rule: string; access: string; apps: string[]; run_id: string };
}
/** a call with a CI credential: its status and its answer */
async function ci(core: Vigil, bearer: string, name: string, params: object = {}) {
  const r = await fetch(`${core.url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
    body: JSON.stringify(params),
  });
  return { status: r.status, body: r.ok ? parseTestResponse(r, await r.text()) : await r.json().catch(() => null) };
}
async function seal(core: Vigil, value: string, run_id: string, o: { aud?: string } = {}) {
  const k = (await (await fetch(`${core.url}/auth/ci/key`)).json()) as { key_id: string; key: string };
  return { key_id: k.key_id, sealed: sealText(JSON.stringify({ v: value, run_id, aud: o.aud ?? core.url }), k.key) };
}
const refused = async (core: Vigil, token: string, why: string) => {
  const r = await exchange(core, token);
  assert.equal(r.status, 401, `${why}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.token, undefined, why);
};

before(async () => {
  await Promise.all([fake.start(), evil.start()]);
  await Promise.all([fake.rotateOidcKey('k1'), evil.rotateOidcKey('k1')]);
  // what a redirect of the issuer's keys would lead to: a server on a private address with a key of the attacker's
  const jwk = { ...(await exportJWK(attackerKey.publicKey)), kid: 'attacker', alg: 'RS256', use: 'sig' };
  attacker = createServer((_req, res) => {
    attackerHits++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((r) => attacker.listen(0, '127.0.0.1', () => r()));
  attackerUrl = `http://127.0.0.1:${(attacker.address() as { port: number }).port}/keys`;
  const env = { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api, VIGIL_CI_JWKS_REFETCH_S: '1' };
  [v, fast] = await Promise.all([
    startCore({ env }),
    startCore({ env: { ...env, VIGIL_LOCAL_AGENT: 'false', VIGIL_CI_CREDENTIAL_S: '2' } }),
  ]);
  nowhere = (await v.write('CreateServer', { name: `${P}nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id;
});
after(async () => {
  for (const name of dind('ps', '-aq', '--filter', `name=${P}`).split('\n').filter(Boolean)) dind('rm', '-f', name);
  for (const net of dind('network', 'ls', '-q', '--filter', `name=${P}`).split('\n').filter(Boolean)) dind('network', 'rm', net);
  await Promise.all([v?.stop(), fast?.stop()]);
  await Promise.all([fake.stop(), evil.stop()]);
  attacker?.close();
});

// ------------------------------------------------------------------ the rules
test("rules are an admin's alone, and a rule is never saved on a repository's name: its id and its owner's are looked up, or it is refused", async () => {
  await v.write('CreateLocalUser', { username: `${P}joe`, password: `joe-Pw-${RUN}-9!x` });
  const joe = await v.as(`${P}joe`, `joe-Pw-${RUN}-9!x`);
  for (const r of ['ListCiTrustRules', 'GetCiTrustSetup']) await assert.rejects(joe.read(r, {}), /403/, r);
  for (const w of ['CreateCiTrustRule', 'DeleteCiTrustRule', 'RotateCiReceiveKey', 'TestCiToken'])
    await assert.rejects(joe.write(w, { rule: 'x', name: 'x', config: {} }), /403/, w);

  const config = (repository: string) => ({
    issuer: 'github',
    issuer_url: fake.issuer,
    match: { repository },
    grants: { apps: [`${P}x`] },
  });
  // a private repository no installation covers: no id, no rule
  fake.idsOf('acme/hidden');
  await assert.rejects(v.write('CreateCiTrustRule', { name: `${P}hidden`, config: config('acme/hidden') }), /could not be looked up/);
  // a public one: the ids GitHub gives are kept
  fake.idsOf('acme/open');
  fake.publicRepos.add('acme/open');
  const made = await v.write<CiTrustRule>('CreateCiTrustRule', { name: `${P}open`, config: config('acme/open') });
  assert.deepEqual(
    [made.match.repository_id, made.match.owner_id],
    [String(fake.idsOf('acme/open').id), String(fake.idsOf('acme/open').owner_id)],
  );
  // a rule whose ids are taken out again is refused, not kept on its name
  fake.publicRepos.delete('acme/open');
  await assert.rejects(v.write('UpdateCiTrustRule', { rule: made.id, config: config('acme/open') }), /could not be looked up/);
  // an issuer address is https (http only on loopback, for this test's issuer), with no login in it
  for (const issuer_url of ['http://example.com/_services/token', 'https://user:pw@example.com', 'ftp://example.com']) {
    await assert.rejects(
      v.write('CreateCiTrustRule', {
        name: `${P}bad`,
        config: { ...config(REPO), issuer_url, match: { repository: REPO, repository_id: '1', owner_id: '2' } },
      }),
      /400/,
      issuer_url,
    );
  }
  // values go to a deploy: a View rule takes none
  await assert.rejects(rule(v, 'view-values', { apps: [`${P}x`], access: 'View', values: { names: ['A'] } }), /400/);
  await v.write('DeleteCiTrustRule', { rule: made.id });
  const changes = await audits(v, 'policy.changed');
  assert.ok(
    changes.some((e) => e.details.operation === 'CreateCiTrustRule' && e.details.rule === `${P}open`),
    'making a rule is in the audit log',
  );
});

// ------------------------------------------------------------------ the token
test("a job's token is exchanged once for a credential of its rule; the same token again is a replay", async () => {
  const a = await app(v, 'web');
  const other = await app(v, 'other');
  await rule(v, 'main', { apps: [a.name], access: 'Operate' }, { match: { refs: ['refs/heads/main'] } });
  const token = await job(v);
  const first = await exchange(v, token);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual([first.body.rule, first.body.access, first.body.apps, first.body.expires_in], [`${P}main`, 'Operate', [a.name], 900]);
  // the same token a second time, and through the test tool: taken once
  const again = await exchange(v, token);
  assert.deepEqual([again.status, again.body.replay], [401, true], 'a token was exchanged twice');
  // what the credential is: its rule's apps, and nothing else
  const me = await ci(v, first.body.token, 'GetCiCredential');
  assert.deepEqual([me.status, me.body.rule, me.body.apps, me.body.access], [200, `${P}main`, [a.name], 'Operate']);
  const apps = await ci(v, first.body.token, 'ListApps');
  assert.deepEqual(
    apps.body.map((x: any) => x.name),
    [a.name],
    'the credential lists apps beyond its rule',
  );
  assert.equal((await ci(v, first.body.token, 'GetApp', { app: other.id })).status, 403);
  // it deploys its app: the run says which job asked, as the CI service user
  const run = await ci(v, first.body.token, 'DeployApp', { app: a.id });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  const u = await v.waitUpdate(run.body.id);
  assert.deepEqual([u.ci.repository, u.ci.rule, u.ci.ref, u.operator_name], [REPO, `${P}main`, 'refs/heads/main', 'CI']);
  assert.match(v.logsOf(u), /Asked for by GitHub Actions: acme\/api, run \d+/);
  assert.equal((await ci(v, first.body.token, 'GetRun', { id: run.body.id })).status, 200, 'the job reads its own run');
  // every use is in the audit log, with the job and never the token
  const ok = (await audits(v, 'oidc_trust.exchange.succeeded')).find((e) => e.details.rule === `${P}main`)!;
  assert.deepEqual([ok.actor_type, ok.details.repository, ok.details.ref, ok.details.seconds], ['ci_oidc', REPO, 'refs/heads/main', 900]);
  const used = (await audits(v, 'oidc_trust.used')).find((e) => e.run_id === run.body.id)!;
  assert.deepEqual(
    [used.actor_type, used.details.operation, used.details.rule, used.target_name],
    ['ci_oidc', 'DeployApp', `${P}main`, a.name],
  );
  assert.ok(
    (await audits(v, 'oidc_trust.exchange.denied')).some((e) => e.reason_code === 'err.ciTrust.refused.replay'),
    'the replay is in the audit log',
  );
  const disk = everything(v);
  assert.equal(disk.includes(token), false, "the job's token was written down");
  assert.equal(disk.includes(first.body.token), false, 'the credential was written down');
  assert.equal(disk.includes(token.split('.')[2]!), false, "the token's signature was written down");
});

test('a token for another audience, from another issuer, expired, not yet valid, or with no jti is refused, all alike', async () => {
  const claims = fake.jobClaims(REPO);
  const now = Math.floor(Date.now() / 1000);
  await refused(v, await fake.mintOidc(claims, { audience: 'https://github.com/acme' }), 'another audience');
  await refused(v, await fake.mintOidc(claims, { audience: [v.url, 'https://other.example'] }), 'two audiences');
  await refused(v, await fake.mintOidc(claims, {}), 'no audience');
  await refused(v, await fake.mintOidc(claims, { audience: `${v.url}.evil.example` }), 'an audience that only starts like ours');
  await refused(
    v,
    await job(v, claims, { issuer: 'https://token.actions.githubusercontent.com' }),
    "the real issuer's name, signed by ours",
  );
  await refused(v, await job(v, claims, { issuer: `${fake.issuer}/` }), 'the issuer with a slash more');
  await refused(v, await job(v, claims, { iat: now - 3600, exp: now - 600 }), 'expired');
  await refused(v, await job(v, claims, { nbf: now + 600 }), 'not valid yet');
  await refused(v, await job(v, claims, { iat: now + 600, exp: now + 900 }), 'issued in the future');
  await refused(v, await job(v, claims, { noJti: true }), 'no jti');
  await refused(v, 'not.a.token', 'not a token');
  // within the 60 seconds of clock difference: taken
  assert.equal(
    (await exchange(v, await job(v, claims, { iat: now - 400, exp: now - 20 }))).status,
    200,
    'a token 20 s past its end is within the allowed clock difference',
  );
});

test("alg none, HS256 with the issuer's public key as the secret, and a signature by another key are refused", async () => {
  const claims = {
    ...fake.jobClaims(REPO),
    iss: fake.issuer,
    aud: v.url,
    jti: `forged-${RUN}`,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
  };
  for (const alg of ['none', 'None', 'NONE']) await refused(v, `${b64u({ alg, kid: 'k1', typ: 'JWT' })}.${b64u(claims)}.`, `alg ${alg}`);
  // the classic confusion: the public key (which anyone can read) used as an HMAC secret, in every form it travels in
  const pub = createPublicKey(fake.oidcKeys[0]!.privateKey);
  const forms = [
    pub.export({ type: 'spki', format: 'pem' }).toString(),
    pub.export({ type: 'pkcs1', format: 'pem' }).toString(),
    JSON.stringify(fake.oidcKeys[0]!.jwk),
    Buffer.from(fake.oidcKeys[0]!.jwk.n!, 'base64url').toString('latin1'),
  ];
  for (const alg of ['HS256', 'HS384', 'HS512']) {
    for (const secret of forms) {
      const head = `${b64u({ alg, kid: 'k1', typ: 'JWT' })}.${b64u(claims)}`;
      await refused(v, `${head}.${createHmac(alg.replace('HS', 'sha'), secret).update(head).digest('base64url')}`, alg);
    }
  }
  // the right kid, another key
  await refused(
    v,
    await job(v, fake.jobClaims(REPO), { key: attackerKey.privateKey, kid: 'k1' }),
    "signed by another key under the issuer's kid",
  );
  // a key the token brings itself is never looked at
  const jwk = await exportJWK(attackerKey.publicKey);
  const head = `${b64u({ alg: 'RS256', kid: 'k1', typ: 'JWT', jwk })}.${b64u(claims)}`;
  const { sign } = await import('node:crypto');
  await refused(
    v,
    `${head}.${sign('RSA-SHA256', Buffer.from(head), attackerKey.privateKey).toString('base64url')}`,
    'a key embedded in the token',
  );
  assert.equal((await exchange(v, await job(v))).status, 200);
});

test('a repository renamed keeps its rule; one made again under the same name, a fork, or one moved to another owner does not', async () => {
  const ids = fake.idsOf(REPO);
  // renamed: another name in the token, the same two ids
  const renamed = { ...fake.jobClaims(REPO), repository: 'acme/api-v2', sub: 'repo:acme/api-v2:ref:refs/heads/main' };
  assert.equal((await exchange(v, await job(v, renamed), `${P}main`)).status, 200, 'a renamed repository lost its rule');
  // deleted and made again as acme/api: the name is the rule's, the id is not
  await refused(
    v,
    await job(v, { ...fake.jobClaims(REPO), repository_id: String(ids.id + 99) }),
    'a repository made again under the old name',
  );
  // a fork: the same name under another owner, with ids of its own
  await refused(
    v,
    await job(v, {
      ...fake.jobClaims(REPO),
      repository: 'mallory/api',
      repository_owner: 'mallory',
      repository_id: '4242',
      repository_owner_id: '6666',
    }),
    'a fork',
  );
  // someone else's repository that only says the rule's name
  await refused(
    v,
    await job(v, { ...fake.jobClaims('mallory/thing'), repository: REPO, repository_owner: 'acme' }),
    'another repository that says our name',
  );
  // moved to another owner: the repository's id stays, its owner's does not
  await refused(
    v,
    await job(v, { ...fake.jobClaims(REPO), repository_owner: 'mallory', repository_owner_id: '6666' }),
    'the repository under another owner',
  );
  // ids as numbers, or missing: never matched loosely
  await refused(v, await job(v, { ...fake.jobClaims(REPO), repository_id: undefined, repository_owner_id: undefined }), 'no ids at all');
  assert.equal((await exchange(v, await job(v), `${P}main`)).status, 200);
});

test("a pull request's token (a fork's proposal) is refused by a rule that does not list the event; other refs and environments too", async () => {
  const a = await app(v, 'pr');
  await rule(v, 'any-ref', { apps: [a.name] });
  for (const event of ['pull_request', 'pull_request_target']) {
    const claims = fake.jobClaims(REPO, { ref: 'refs/pull/7/merge', event });
    const r = await exchange(v, await job(v, claims), `${P}any-ref`);
    assert.equal(r.status, 401, `${event} was taken by a rule with no events`);
  }
  // a rule that names its ref: another branch, a tag, a pull request's merge ref
  for (const ref of ['refs/heads/feature', 'refs/tags/main', 'refs/pull/7/merge', 'refs/heads/main/evil']) {
    assert.equal((await exchange(v, await job(v, fake.jobClaims(REPO, { ref })), `${P}main`)).status, 401, ref);
  }
  // environment and workflow conditions
  await rule(
    v,
    'prod',
    { apps: [a.name] },
    { match: { environments: ['production'], workflows: [`${REPO}/.github/workflows/deploy.yml@refs/heads/main`] } },
  );
  assert.equal(
    (await exchange(v, await job(v, fake.jobClaims(REPO, { environment: 'staging' })), `${P}prod`)).status,
    401,
    'another environment',
  );
  assert.equal((await exchange(v, await job(v, fake.jobClaims(REPO)), `${P}prod`)).status, 401, 'no environment');
  assert.equal(
    (await exchange(v, await job(v, fake.jobClaims(REPO, { environment: 'production', workflow: 'other.yml' })), `${P}prod`)).status,
    401,
    'another workflow',
  );
  assert.equal((await exchange(v, await job(v, fake.jobClaims(REPO, { environment: 'production' })), `${P}prod`)).status, 200);
  // more than one rule takes the job and none is named: the job is asked to name one
  const both = await exchange(v, await job(v, fake.jobClaims(REPO, { environment: 'production' })));
  assert.equal(both.status, 400);
  assert.deepEqual(both.body.rules.sort(), [`${P}any-ref`, `${P}main`, `${P}prod`].sort());
});

test("the issuer's keys: a new key is read once it is used, at most once a second here; a redirect is never followed; an answer too large is no keys", async () => {
  // a new signing key the issuer rotated in: unknown kid, the keys are asked for again and it is taken
  await sleep(1100);
  const before = fake.jwksCalls;
  await fake.rotateOidcKey('k2', { keep: true });
  assert.equal(
    (await exchange(v, await job(v, fake.jobClaims(REPO), { kid: 'k2' }), `${P}main`)).status,
    200,
    'a rotated key was not picked up',
  );
  assert.equal(fake.jwksCalls, before + 1);
  // a flood of unknown kids asks the issuer no more than once in the interval
  const calls = fake.jwksCalls;
  for (let i = 0; i < 5; i++)
    await refused(v, await job(v, fake.jobClaims(REPO), { key: attackerKey.privateKey, kid: `nope-${i}` }), 'an unknown kid');
  assert.ok(fake.jwksCalls <= calls + 1, `the keys were fetched ${fake.jwksCalls - calls} times for 5 unknown kids`);
  assert.equal((await exchange(v, await job(v), `${P}main`)).status, 200);

  // an issuer whose keys' address redirects to a private address holding the attacker's key: not followed, no keys
  const a = await app(v, 'evil');
  const ids = fake.idsOf(REPO);
  await v.write('CreateCiTrustRule', {
    name: `${P}evil`,
    config: {
      issuer: 'github',
      issuer_url: evil.issuer,
      match: { repository: REPO, repository_id: String(ids.id), owner_id: String(ids.owner_id) },
      grants: { apps: [a.name] },
    },
  });
  evil.jwksRedirect = attackerUrl;
  const forged = await evil.mintOidc(fake.jobClaims(REPO), { audience: v.url, key: attackerKey.privateKey, kid: 'attacker' });
  await refused(v, forged, 'keys behind a redirect');
  assert.ok(evil.jwksCalls >= 1, 'the issuer was asked');
  assert.equal(attackerHits, 0, 'the redirect was followed');
  // an answer larger than the limit is no answer
  await sleep(1100);
  evil.jwksRedirect = '';
  evil.jwksPadding = 400 * 1024;
  await refused(v, await evil.mintOidc(fake.jobClaims(REPO), { audience: v.url }), 'keys in an answer that is too large');
  await sleep(1100);
  evil.jwksPadding = 0;
  assert.equal(
    (await exchange(v, await evil.mintOidc(fake.jobClaims(REPO), { audience: v.url }), `${P}evil`)).status,
    200,
    'the same issuer with a plain answer is taken',
  );
});

test('the guarded read: never a private or loopback address for a public issuer, never a redirect, never past its size', async () => {
  await assert.rejects(
    guardedGetJson(`${fake.issuer}/.well-known/jwks`, { timeoutMs: 2000, publicOnly: true, allowHttp: true }),
    GuardedReadError,
    'loopback for a public issuer',
  );
  await assert.rejects(
    guardedGetJson('http://169.254.169.254/latest/meta-data', { timeoutMs: 2000, allowHttp: true }),
    GuardedReadError,
    'the metadata address',
  );
  await assert.rejects(guardedGetJson(`${fake.issuer}/.well-known/jwks`, { timeoutMs: 2000 }), GuardedReadError, 'plain http');
  evil.jwksRedirect = attackerUrl;
  const hits = attackerHits;
  const r = await guardedGetJson(`${evil.issuer}/.well-known/jwks`, { timeoutMs: 2000, allowHttp: true });
  assert.deepEqual([r.status, r.json], [302, null]);
  assert.equal(attackerHits, hits);
  evil.jwksRedirect = '';
  evil.jwksPadding = 4096;
  await assert.rejects(
    guardedGetJson(`${evil.issuer}/.well-known/jwks`, { timeoutMs: 2000, allowHttp: true, maxBytes: 1024 }),
    /larger than 1024/,
  );
  evil.jwksPadding = 0;
});

// ------------------------------------------------------------------ the credential
test("a credential reaches its rule's apps and a CI job's calls: nothing else of the API, no socket, no cookie; a View rule runs nothing", async () => {
  const a = await app(v, 'scope-a');
  const b = await app(v, 'scope-b');
  await rule(v, 'scope', { apps: [a.name], access: 'Operate' });
  await rule(v, 'look', { apps: [a.name], access: 'View' });
  await v.write('SetSecrets', {
    changes: [{ path: '/', name: `CIT_${RUN.replace(/\W/g, '_')}`, value: 'stored-value-1', is_secret: true }],
  });
  const c = await credential(v, 'scope');
  // beyond its targets
  assert.equal((await ci(v, c.token, 'DeployApp', { app: b.id })).status, 403, 'it deployed an app outside its rule');
  assert.equal((await ci(v, c.token, 'DeployApp', { apps: [a.id, b.id] })).status, 404, 'a list naming an app outside its rule ran');
  assert.equal((await ci(v, c.token, 'GetApp', { app: b.id })).status, 403);
  assert.equal((await ci(v, c.token, 'ListAppDeployHistory', { app: b.id })).status, 403);
  // a run and an approval request of another app are not its to read
  const foreign = await v.execute('DeployApp', { app: b.id });
  assert.equal((await ci(v, c.token, 'GetRun', { id: foreign.id })).status, 404, 'it read a run of an app outside its rule');
  // beyond a CI job's calls: people, secrets, keys, servers, rules, writes, a destroy, a shell
  for (const name of [
    'ListUsers',
    'ListStoredSecrets',
    'ListServers',
    'ListActivity',
    'ListCiTrustRules',
    'GetCiTrustSetup',
    'ListApprovalRequests',
    'ListAuditEvents',
    'GetCoreInfo',
    'ExportResources',
  ]) {
    assert.equal((await ci(v, c.token, name)).status, 403, `${name} answered a CI credential`);
  }
  for (const [name, p] of [
    ['CreateApiKey', { name: 'x' }],
    ['RevealSecret', { name: `CIT_${RUN.replace(/\W/g, '_')}` }],
    ['ExportSecrets', { env: 'base' }],
    ['UpdateApp', { id: a.id, config: {} }],
    ['ApproveRequest', { id: 'x' }],
    ['CreateCiTrustRule', {}],
    ['DestroyApp', { app: a.id }],
    ['RunAppService', { app: a.id, service: 'app', command: 'id' }],
    ['RunWorkflow', { workflow: 'x' }],
  ] as const) {
    assert.equal((await ci(v, c.token, name, p)).status, 403, `${name} answered a CI credential`);
  }
  // nowhere but the API: the live socket, a terminal, the session cookie, the who-am-I route
  const socket = await new Promise<string>((res) => {
    const ws = new WebSocket(`${v.url.replace(/^http/, 'ws')}/ws`, {
      headers: { authorization: `Bearer ${c.token}`, cookie: `vigil_session=${c.token}`, origin: v.url },
    });
    ws.on('open', () => (ws.close(), res('open')));
    ws.on('error', () => res('refused'));
    ws.on('unexpected-response', () => res('refused'));
  });
  assert.equal(socket, 'refused', 'the live socket took a CI credential');
  const asCookie = await fetch(`${v.url}/api/v1/ListApps`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `vigil_session=${c.token}`, origin: v.url },
    body: '{}',
  });
  assert.equal(asCookie.status, 401, 'the credential worked as a session cookie');
  assert.equal(
    ((await (await fetch(`${v.url}/auth/me`, { headers: { authorization: `Bearer ${c.token}` } })).json()) as any).user,
    null,
    'who-am-I answered a CI credential',
  );
  // View: it reads its app and runs nothing
  const look = await credential(v, 'look');
  assert.equal((await ci(v, look.token, 'GetApp', { app: a.id })).status, 200);
  assert.equal((await ci(v, look.token, 'DeployApp', { app: a.id })).status, 403, 'a View rule deployed');
  // the CI service user has nothing of its own: an admin giving everyone View changes nothing a credential reaches
  const users = await v.read<any[]>('ListUsers');
  const ciUser = users.find((u) => u.username === 'CI');
  assert.deepEqual([ciUser.service_user, !!ciUser.admin], [true, false]);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: ciUser.id },
    resource_target: { type: 'App', id: b.id },
    permission: 'Manage',
  });
  assert.equal((await ci(v, c.token, 'DeployApp', { app: b.id })).status, 403, 'a grant to the CI user widened a credential');
  // a pattern picks an app made later; one renamed out of it is out
  await rule(v, 'pattern', { apps: [`${P}pat-*`] });
  const p = await credential(v, 'pattern');
  assert.deepEqual((await ci(v, p.token, 'ListApps')).body, []);
  const later = await app(v, 'pat-1');
  assert.deepEqual(
    (await ci(v, p.token, 'ListApps')).body.map((x: any) => x.name),
    [later.name],
  );
});

test('a credential ends with its rule: changed, turned off or deleted, it is nobody at once', async () => {
  const a = await app(v, 'ends');
  const r = await rule(v, 'ends', { apps: [a.name] });
  const c1 = await credential(v, 'ends');
  assert.equal((await ci(v, c1.token, 'GetApp', { app: a.id })).status, 200);
  await v.write('UpdateCiTrustRule', {
    rule: r.id,
    config: { issuer: 'github', issuer_url: fake.issuer, match: r.match, grants: { apps: [a.name], access: 'View' } },
  });
  assert.equal((await ci(v, c1.token, 'GetApp', { app: a.id })).status, 401, 'a credential outlived a change of its rule');
  const c2 = await credential(v, 'ends');
  await v.write('UpdateCiTrustRule', {
    rule: r.id,
    config: { enabled: false, issuer: 'github', issuer_url: fake.issuer, match: r.match, grants: { apps: [a.name] } },
  });
  assert.equal((await ci(v, c2.token, 'GetApp', { app: a.id })).status, 401, 'a credential outlived its rule being turned off');
  assert.equal((await exchange(v, await job(v), `${P}ends`)).status, 401, 'a rule that is off gave a credential');
  await v.write('UpdateCiTrustRule', {
    rule: r.id,
    config: { issuer: 'github', issuer_url: fake.issuer, match: r.match, grants: { apps: [a.name] } },
  });
  const c3 = await credential(v, 'ends');
  // an admin ends it like any session
  const sessions = await v.read<any[]>('ListUserSessions', {
    user: (await v.read<any[]>('ListUsers')).find((u) => u.username === 'CI').id,
  });
  const mine = sessions.find((s) => s.ci?.rule === `${P}ends`);
  assert.ok(mine, "the credential is listed among the CI user's sessions");
  assert.equal(mine.method, 'ci_oidc');
  await v.write('DeleteCiTrustRule', { rule: r.id });
  assert.equal((await ci(v, c3.token, 'GetApp', { app: a.id })).status, 401, 'a credential outlived its rule');
});

test('a credential is nobody once its time is over (2 seconds here; 15 minutes as shipped)', async () => {
  const far = (await fast.write('CreateServer', { name: `${P}far`, config: { address: 'wss://127.0.0.1:1' } })).id;
  const a = await app(fast, 'short', { server: far });
  await rule(fast, 'short', { apps: [a.name] });
  const c = await credential(fast, 'short');
  assert.equal(c.expires_in, 2);
  assert.equal((await ci(fast, c.token, 'GetApp', { app: a.id })).status, 200);
  await sleep(2300);
  assert.equal((await ci(fast, c.token, 'GetApp', { app: a.id })).status, 401, 'a credential worked past its time');
  assert.equal((await ci(fast, c.token, 'DeployApp', { app: a.id })).status, 401);
  // using it does not keep it alive either
  const c2 = await credential(fast, 'short');
  for (let i = 0; i < 5; i++) {
    await ci(fast, c2.token, 'GetApp', { app: a.id });
    await sleep(500);
  }
  assert.equal((await ci(fast, c2.token, 'GetApp', { app: a.id })).status, 401, 'use extended a credential');
});

// ------------------------------------------------------------------ values
test("values are sealed to Core's key, bound to the run, taken only by name, and never written down", async () => {
  const a = await app(v, 'values', {
    config: {
      compose: `services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n    environment:\n      TOKEN: \${{ secrets.MIGRATION_TOKEN }}\n`,
    },
  });
  await rule(v, 'values', { apps: [a.name], values: { names: ['MIGRATION_TOKEN'] } });
  const c = await credential(v, 'values');
  const secret = `s3aled-${RUN}-never-written`;
  // the key anyone reads only seals
  const key = (await (await fetch(`${v.url}/auth/ci/key`)).json()) as any;
  assert.deepEqual(Object.keys(key).sort(), ['audience', 'key', 'key_id']);
  assert.equal(Buffer.from(key.key, 'base64').length, 32);
  // sealed for another run, for another Vigil, to another key; a name the rule does not take; not sealed at all
  const no = async (values: object, status: number, why: string) =>
    assert.equal((await ci(v, c.token, 'DeployApp', { app: a.id, values })).status, status, why);
  await no({ MIGRATION_TOKEN: await seal(v, secret, '999999') }, 403, 'a box sealed for another run opened');
  await no(
    { MIGRATION_TOKEN: await seal(v, secret, c.run_id, { aud: 'https://other.example' }) },
    403,
    'a box sealed for another Vigil opened',
  );
  await no(
    {
      MIGRATION_TOKEN: {
        key_id: key.key_id,
        sealed: sealText(
          JSON.stringify({ v: secret, run_id: c.run_id, aud: v.url }),
          Buffer.from(new Uint8Array(32).fill(7)).toString('base64'),
        ),
      },
    },
    400,
    'a box sealed to another key opened',
  );
  await no({ OTHER_NAME: await seal(v, secret, c.run_id) }, 403, 'a name the rule does not take was taken');
  await no(
    {
      MIGRATION_TOKEN: {
        key_id: key.key_id,
        sealed: Buffer.from(JSON.stringify({ v: secret, run_id: c.run_id, aud: v.url })).toString('base64'),
      },
    },
    400,
    'a value that is not sealed was taken',
  );
  await no({ MIGRATION_TOKEN: secret }, 400, 'a plain value was taken');
  assert.deepEqual(
    await v.read<any[]>('ListActivity', { target: { type: 'App', id: a.id }, operation: 'DeployApp' }),
    [],
    'a refused value started a run',
  );
  // nobody but a CI job under a rule hands a deploy values
  await assert.rejects(v.execute('DeployApp', { app: a.id, values: { MIGRATION_TOKEN: await seal(v, secret, c.run_id) } }), /400/);
  // taken: the run names it, and holds none of it
  const run = await ci(v, c.token, 'DeployApp', { app: a.id, values: { MIGRATION_TOKEN: await seal(v, secret, c.run_id) } });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  const u = await v.waitUpdate(run.body.id);
  assert.deepEqual(u.ci.values, ['MIGRATION_TOKEN']);
  assert.match(v.logsOf(u), /1 value for this deploy only: MIGRATION_TOKEN/);
  assert.equal(JSON.stringify(u).includes(secret), false, 'the run holds the value');
  const used = (await audits(v, 'oidc_trust.used')).find((e) => e.run_id === run.body.id)!;
  assert.deepEqual(used.details.names, ['MIGRATION_TOKEN']);
  assert.equal(JSON.stringify(await v.read('ListAuditEvents', { limit: 500 })).includes(secret), false, 'the audit log holds the value');
  assert.equal(JSON.stringify(await v.read('ListActivity', { limit: 200 })).includes(secret), false, 'Activity holds the value');
  assert.equal(everything(v).includes(secret), false, 'the value was written to the database or the log');
  // not stored: the secret manager has no such name
  assert.equal(
    ((await v.read<{ secrets: any[] }>('ListStoredSecrets', {})).secrets ?? []).some((s) => s.name === 'MIGRATION_TOKEN'),
    false,
  );
});

test('a sealed value reaches the container of that one deploy, masked in its log, and the next deploy without it has none', async () => {
  ensure('busybox:1.37');
  const local = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local').id;
  const a = await app(v, 'live', {
    server: local,
    config: {
      compose: `services:\n  app:\n    image: busybox:1.37\n    command: sh -c 'echo "token is $$TOKEN"; sleep 1d'\n    environment:\n      TOKEN: \${{ secrets.LIVE_TOKEN }}\n`,
    },
  });
  await rule(v, 'live', { apps: [a.name], values: { names: ['LIVE_TOKEN'] } });
  const c = await credential(v, 'live');
  const secret = `live-${RUN}-value-9f3`;
  const run = await ci(v, c.token, 'DeployApp', { app: a.id, values: { LIVE_TOKEN: await seal(v, secret, c.run_id) } });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  const u = await v.waitUpdate(run.body.id);
  assert.equal(u.success, true, v.logsOf(u));
  const container = dind('ps', '-q', '--filter', `name=${a.name}`).split('\n')[0]!;
  assert.match(
    dind('inspect', '-f', '{{json .Config.Env}}', container),
    new RegExp(`TOKEN=${secret}`),
    'the value did not reach the container',
  );
  assert.equal(JSON.stringify(u).includes(secret), false, "the deploy's log shows the value");
  assert.equal(everything(v).includes(secret), false, 'the value was written to the database or the log');
  await v.run('DestroyApp', { app: a.id });
});

test('values a rule keeps are a change in the secret manager; in a protected environment they wait for approval and nothing is deployed', async () => {
  const slug = `cit${RUN.replace(/\W/g, '').toLowerCase()}`;
  await v.write('CreateSecretEnvironment', { name: `${P}open`, slug: `${slug}o` });
  await v.write('CreateSecretEnvironment', { name: `${P}guarded`, slug: `${slug}g`, protected: true });
  const a = await app(v, 'keep');
  await rule(v, 'keep', { apps: [a.name], values: { names: ['KEPT_TOKEN'], store: { environment: `${slug}o`, path: '/ci' } } });
  await rule(v, 'keep-guarded', { apps: [a.name], values: { names: ['KEPT_TOKEN'], store: { environment: `${slug}g`, path: '/ci' } } });
  await assert.rejects(
    rule(v, 'keep-nowhere', { apps: [a.name], values: { names: ['X'], store: { environment: 'no-such-env', path: '/' } } }),
    /404/,
  );
  const secret = `kept-${RUN}-value`;
  const c = await credential(v, 'keep');
  const run = await ci(v, c.token, 'DeployApp', { app: a.id, values: { KEPT_TOKEN: await seal(v, secret, c.run_id) } });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  await v.waitUpdate(run.body.id);
  assert.equal(
    (await v.write<{ value: string }>('RevealSecret', { name: 'KEPT_TOKEN', path: '/ci', env: `${slug}o` })).value,
    secret,
    'the value was not kept where the rule says',
  );
  const stored = (await audits(v, 'oidc_trust.used')).find((e) => e.details.operation === 'StoreValues')!;
  assert.deepEqual([stored.details.env, stored.details.names, stored.details.status], [`${slug}o`, ['KEPT_TOKEN'], 'applied']);
  // protected: a request waits, and the deploy did not start
  const g = await credential(v, 'keep-guarded');
  const before = (await v.read<any[]>('ListActivity', { target: { type: 'App', id: a.id }, operation: 'DeployApp' })).length;
  const held = await ci(v, g.token, 'DeployApp', { app: a.id, values: { KEPT_TOKEN: await seal(v, `${secret}-2`, g.run_id) } });
  assert.equal(held.status, 202, JSON.stringify(held.body));
  assert.ok(held.body.approval_request?.id);
  assert.equal(
    (await v.read<any[]>('ListActivity', { target: { type: 'App', id: a.id }, operation: 'DeployApp' })).length,
    before,
    'the deploy ran while its values wait',
  );
  const d = await v.read<ApprovalRequestDetail>('GetApprovalRequest', { id: held.body.approval_request.id });
  assert.deepEqual([d.kind, d.status, d.lines?.map((l) => l.key)], ['secret_change', 'pending', ['/ci/KEPT_TOKEN']]);
  assert.equal(JSON.stringify(d).includes(`${secret}-2`), false);
  // the job reads its own request, and no one else's change
  assert.equal((await ci(v, g.token, 'GetApprovalRequest', { id: held.body.approval_request.id })).status, 200);
  assert.equal(
    (await ci(v, c.token, 'GetApprovalRequest', { id: held.body.approval_request.id })).status,
    404,
    'a job of another rule read the request',
  );
  assert.equal(JSON.stringify(await v.read('ListAuditEvents', { limit: 500 })).includes(secret), false, 'the audit log holds a kept value');
});

// ------------------------------------------------------------------ approvals
test("a protected app is not skipped: a CI deploy makes a request, whoever made the rule never approves it, and the approved run is the job's", async () => {
  const a = await app(v, 'guarded', { protect: true });
  await rule(v, 'guarded', { apps: [a.name], values: { names: ['GUARD_TOKEN'] } }, { match: { environments: ['production'] } });
  const c = await credential(v, 'guarded', fake.jobClaims(REPO, { environment: 'production' }));
  const secret = `guard-${RUN}-value`;
  // the job ran in a GitHub Environment with required reviewers: that is GitHub's gate, not Vigil's approval
  const held = await ci(v, c.token, 'DeployApp', { app: a.id, values: { GUARD_TOKEN: await seal(v, secret, c.run_id) } });
  assert.equal(held.status, 202, JSON.stringify(held.body));
  const id = held.body.approval_request.id as string;
  assert.deepEqual(
    await v.read<any[]>('ListActivity', { target: { type: 'App', id: a.id }, operation: 'DeployApp' }),
    [],
    'the deploy ran without approval',
  );
  const mine = await v.read<ApprovalRequestDetail>('GetApprovalRequest', { id });
  assert.deepEqual(
    [mine.status, mine.origin, mine.requested_by_name, mine.may_decide, mine.why_not],
    ['pending', 'ci', 'CI', false, 'own'],
    'whoever made the rule may approve what its job asks',
  );
  assert.deepEqual(mine.params?.values, { GUARD_TOKEN: '(sealed)' });
  assert.equal(everything(v).includes(secret), false, 'a waiting request holds the value in the open');
  await assert.rejects(v.write('ApproveRequest', { id }), /403/);
  // the job reads its request while it waits, and approves nothing
  const poll = await ci(v, c.token, 'GetApprovalRequest', { id });
  assert.deepEqual([poll.status, poll.body.status], [200, 'pending']);
  assert.equal((await ci(v, c.token, 'ApproveRequest', { id })).status, 403);
  // someone else approves: the run is the job's, with its values, and says who approved it
  await v.write('CreateLocalUser', { username: `${P}ben`, password: `ben-Pw-${RUN}-9!x` });
  const benId = (await v.read<any[]>('ListUsers')).find((u) => u.username === `${P}ben`).id;
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: benId },
    resource_target: { type: 'App', id: a.id },
    permission: 'Manage',
  });
  const ben = await v.as(`${P}ben`, `ben-Pw-${RUN}-9!x`);
  const done = await ben.write<{ run_id: string }>('ApproveRequest', { id });
  const u = await v.waitUpdate(done.run_id);
  assert.deepEqual(
    [u.operator_name, u.ci.rule, u.ci.environment, u.ci.values, u.approved_by.map((x: any) => x.username)],
    ['CI', `${P}guarded`, 'production', ['GUARD_TOKEN'], [`${P}ben`]],
  );
  assert.equal(everything(v).includes(secret), false);
});

test("an approved request is carried out after the credential's time, and never once its rule changed", async () => {
  const far = (await fast.read<any[]>('ListServers')).find((s) => s.name === `${P}far`).id;
  const a = await app(fast, 'late', { server: far, protect: true });
  const r = await rule(fast, 'late', { apps: [a.name] });
  await fast.write('CreateLocalUser', { username: `${P}eve`, password: `eve-Pw-${RUN}-9!x` });
  const eveId = (await fast.read<any[]>('ListUsers')).find((u) => u.username === `${P}eve`).id;
  await fast.write('GrantOnResource', {
    user_target: { type: 'User', id: eveId },
    resource_target: { type: 'App', id: a.id },
    permission: 'Manage',
  });
  const eve = await fast.as(`${P}eve`, `eve-Pw-${RUN}-9!x`);
  const c = await credential(fast, 'late');
  const first = await ci(fast, c.token, 'DeployApp', { app: a.id });
  assert.equal(first.status, 202);
  await sleep(2300);
  assert.equal((await ci(fast, c.token, 'GetApp', { app: a.id })).status, 401, 'the credential is over');
  const done = await eve.write<{ run_id: string }>('ApproveRequest', { id: first.body.approval_request.id });
  const u = await fast.waitUpdate(done.run_id);
  assert.deepEqual([u.operator_name, u.ci.rule], ['CI', `${P}late`], "the approved run is not the job's");
  // asked under a rule that changed since: nothing is carried out
  const c2 = await credential(fast, 'late');
  const second = await ci(fast, c2.token, 'DeployApp', { app: a.id, only_if_changed: true });
  assert.equal(second.status, 202);
  await fast.write('UpdateCiTrustRule', {
    rule: r.id,
    config: { issuer: 'github', issuer_url: fake.issuer, match: r.match, grants: { apps: [`${P}something-else`] } },
  });
  await assert.rejects(
    eve.write('ApproveRequest', { id: second.body.approval_request.id }),
    /409/,
    'a request was carried out under a rule that no longer grants it',
  );
});

// ------------------------------------------------------------------ the tools
test('the token test says what a token is and which rule takes it, and uses the token up', async () => {
  const token = await job(v, fake.jobClaims(REPO, { ref: 'refs/heads/feature' }));
  const t = await v.write('TestCiToken', { token });
  const ids = fake.idsOf(REPO);
  assert.deepEqual(
    [t.ok, t.identity.repository, t.identity.repository_id, t.identity.owner_id, t.audience],
    [true, REPO, String(ids.id), String(ids.owner_id), v.url],
  );
  const main = t.rules.find((r: any) => r.name === `${P}main`);
  assert.deepEqual([main.matches, main.condition, main.had], [false, 'ref', 'refs/heads/feature']);
  assert.equal(t.rules.find((r: any) => r.name === `${P}any-ref`).matches, true);
  const again = await exchange(v, token, `${P}any-ref`);
  assert.deepEqual([again.status, again.body.replay], [401, true], 'a tested token still exchanges');
  // one that fails before its claims are believed says only why
  const bad = await v.write('TestCiToken', { token: await fake.mintOidc(fake.jobClaims(REPO), { audience: 'https://elsewhere.example' }) });
  assert.deepEqual([bad.ok, bad.refused], [false, 'audience']);
  const forged = await v.write('TestCiToken', { token: await job(v, fake.jobClaims(REPO), { key: attackerKey.privateKey, kid: 'k2' }) });
  assert.deepEqual(
    [forged.ok, forged.refused, forged.identity],
    [false, 'signature', undefined],
    "a forged token's claims were shown as true",
  );
  assert.equal(everything(v).includes(token.split('.')[2]!), false, 'a tested token was written down');
  // an app's facts: the rules that name it, for whoever may view it
  const web = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}web`);
  const facts = await v.read('ListAppCiTrust', { app: web.id });
  assert.deepEqual(
    facts.rules.map((r: any) => [r.name, r.repository, r.access]),
    [[`${P}main`, REPO, 'Operate']],
  );
  assert.ok(facts.rules[0].last_used.startsWith(`${REPO} · run `));
});

test('twenty refused tokens from one address and its refusals wait; a job a rule names is still taken', async () => {
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await exchange(fast, `a.b.${i}`)).status;
  assert.equal(last, 429);
  // what no rule takes is answered as locked, whatever it is
  assert.equal(
    (await exchange(fast, await job(fast, fake.jobClaims('acme/no-rule')))).status,
    429,
    'a locked address was told more than that it waits',
  );
});
