/**
 * The GitHub App, end to end against a fake GitHub (fake-github.ts: the manifest form, the API, and smart-HTTP git
 * that only answers a live installation token): the manifest round trip and its state, the sealed secrets, the JWT,
 * installation tokens and their cache, the setup redirect, the webhook (signatures, replays, installation events),
 * a push that deploys an app on the sandboxed Docker through the app's token, the commit status it reports, and
 * that no read the browser can make ever carries the key, a secret or a token. Admins only, throughout.
 *
 * Its own Core; apps and compose projects named ghapp-<run>-… (P), removed after.
 */
import { parseTestResponse } from './api-traffic.ts';
import { DIND } from './dind.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { FakeGithub, type FakeInstallation } from './fake-github.ts';
import { appJwtWith, publicReach, scrubTokens } from '../src/modules/github-app.ts';
import { deliverySaid } from '@vigil/shared/i18n/said';

/** git's environment for one remote's token, as the Go agent hands it (agent/internal/git Env): an extraHeader, never a URL */
const gitEnv = (g: { provider: string; https: boolean; repo: string; branch?: string; username: string; token: string }) => ({
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: 'echo',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'credential.helper',
  GIT_CONFIG_VALUE_0: '',
  GIT_ALLOW_PROTOCOL: 'https:http:ssh:git',
  GIT_CONFIG_KEY_1: `http.${g.https ? 'https' : 'http'}://${g.provider}/.extraHeader`,
  GIT_CONFIG_VALUE_1: `Authorization: Basic ${Buffer.from(`${g.username}:${g.token}`).toString('base64')}`,
});

// the apps' compose projects carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const P = `ghapp-${RUN}-`;
const docker = (...args: string[]) => {
  try {
    return execFileSync('docker', ['-H', DIND, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return '';
  }
};
const COMPOSE = (msg: string) =>
  `services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    environment:\n      MSG: "${msg}"\n`;

let v: Vigil;
let joe: Awaited<ReturnType<Vigil['as']>>;
const fake = new FakeGithub();
let acme: FakeInstallation;

/** a GET as the browser would make it, cookie and all, not following redirects */
const nav = (path: string, cookie = v.cookie) =>
  fetch(path.startsWith('http') ? path : `${v.url}${path}`, { headers: { cookie }, redirect: 'manual' });
const locationOf = (r: Response) => new URL(r.headers.get('location') ?? '', v.url);
/** What a browser route told Settings › GitHub: its one-time flash, read with the cookie the request went with. */
async function said(r: Response | Promise<Response>, cookie = v.cookie): Promise<Record<string, string>> {
  const to = locationOf(await r);
  const id = to.searchParams.get('flash');
  if (!id) return {};
  return (await fetch(`${v.url}/auth/github-app/flash?f=${encodeURIComponent(id)}`, { headers: { cookie } })).json() as Promise<
    Record<string, string>
  >;
}

before(async () => {
  await fake.start();
  fake.addRepo('acme/app', { 'compose.yaml': COMPOSE('one') });
  fake.addRepo('acme/other', { 'compose.yaml': COMPOSE('other') });
  fake.addRepo('zed/elsewhere', { 'compose.yaml': COMPOSE('not ours') });
  v = await startCore({ env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api } });
  await v.as('ghapp-joe', 'ghapp-joe-password-1');
  const joeId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'ghapp-joe').id;
  await v.write('UpdateUserCreateRights', { user: joeId, enabled: true, create_apps: true });
  joe = await v.as('ghapp-joe', 'ghapp-joe-password-1');
});

after(async () => {
  for (const s of await v.read<any[]>('ListApps').catch(() => [])) {
    if (s.name.startsWith(P)) await v.run('DestroyApp', { app: s.id }).catch(() => {});
  }
  for (const p of [`${P}web`, `${P}url`, `${P}tag`]) docker('compose', '-p', p, 'down', '--remove-orphans', '-t', '0');
  await v?.stop();
  await fake.stop();
});

// ------------------------------------------------------------------ pure parts
test('the app JWT is RS256 with iat 60 s back, exp 9 minutes on, iss the app id, and verifies with the public key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const at = 1_800_000_000;
  const jwt = appJwtWith(pem, 4242, at);
  const [h, b, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(b, 'base64url').toString()), { iat: at - 60, exp: at + 540, iss: '4242' });
  assert.ok(
    verify('RSA-SHA256', Buffer.from(`${h}.${b}`), publicKey, Buffer.from(s, 'base64url')),
    'the signature verifies with the public key',
  );
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
  assert.ok(!verify('RSA-SHA256', Buffer.from(`${h}.${b}`), other, Buffer.from(s, 'base64url')), 'and not with another');
});

test('tokens are scrubbed from text, inside clone URLs too; a loopback public URL is one GitHub cannot reach', () => {
  const tok = `ghs_${'a1B2'.repeat(9)}`;
  assert.equal(scrubTokens(`Cloning into 'x'... ${tok}`), "Cloning into 'x'... •••");
  assert.equal(
    scrubTokens('git clone https://x-access-token:something-odd@github.com/acme/app.git'),
    'git clone https://x-access-token:•••@github.com/acme/app.git',
  );
  assert.equal(scrubTokens('nothing secret here'), 'nothing secret here');
  for (const u of ['http://localhost:8460', 'http://127.0.0.1:8460', 'http://10.0.0.4', 'http://vigil.local', 'http://vigil', 'not a url'])
    assert.equal(publicReach(u).reachable, false, u);
  for (const u of ['https://vigil.example.com', 'http://203.0.113.9:8460']) assert.equal(publicReach(u).reachable, true, u);
});

test("the agent's git uses no credential helper of the host's: a token is never kept in a keychain, nor read from one", () => {
  const env = {
    ...process.env,
    ...gitEnv({ provider: 'github.com', https: true, repo: 'acme/app', branch: 'main', username: 'x-access-token', token: 'ghs_x' }),
  };
  const helpers = execFileSync('git', ['config', '--get-all', 'credential.helper'], { env, encoding: 'utf8' }).split('\n');
  assert.equal(helpers[helpers.length - 2], '', 'the last helper is the empty one, which clears the list');
  assert.match(
    execFileSync('git', ['config', '--get-regexp', 'extraheader'], { env, encoding: 'utf8' }),
    /^http\.https:\/\/github\.com\/\.extraheader Authorization: Basic /i,
  );
});

// ------------------------------------------------------------------ admins only
test('only admins see or change the GitHub App', async () => {
  for (const r of ['GetGithubApp', 'ListGithubAppInstallations', 'ListGithubAppRepos', 'ListGithubAppDeliveries']) {
    await assert.rejects(joe.read(r, {}), /403/, r);
  }
  for (const w of [
    'StartGithubAppManifest',
    'StartGithubAppInstall',
    'RegisterGithubApp',
    'RefreshGithubAppInstallations',
    'RemoveGithubApp',
  ]) {
    await assert.rejects(joe.write(w, {}), /403/, w);
  }
  // the browser routes refuse a non-admin's session too
  const r = await nav('/auth/github-app/created?code=x&state=y', joe.cookie);
  assert.equal(r.status, 302);
  assert.match((await said(r, joe.cookie)).error ?? '', /Only admins/);
});

// ------------------------------------------------------------------ the manifest round trip
let slug = '';
test('the manifest round trip: the state is checked and bound to the session, the secrets are sealed', async () => {
  const before = await v.read('GetGithubApp');
  assert.equal(before.configured, false);
  assert.equal(before.reachable, false, 'Core on 127.0.0.1 is not reachable from GitHub');
  assert.match(before.unreachable_reason, /only this network knows/);

  const start = await v.write('StartGithubAppManifest', { name: 'Vigil test', org: 'acme' });
  const m = start.manifest;
  assert.equal(m.name, 'Vigil test');
  assert.equal(m.hook_attributes.url, `${v.url}/listener/github-app`);
  assert.equal(m.redirect_url, `${v.url}/auth/github-app/created`);
  assert.equal(m.setup_url, `${v.url}/auth/github-app/installed`);
  assert.deepEqual(m.callback_urls, [`${v.url}/auth/github-app/callback`]);
  assert.equal(m.public, false);
  assert.deepEqual(m.default_permissions, { contents: 'read', metadata: 'read', statuses: 'write' });
  assert.deepEqual(m.default_events, ['push', 'release']);
  assert.ok(start.action.startsWith(`${fake.base}/organizations/acme/settings/apps/new?state=`));

  // Core's page that posts it to GitHub (the hand-over, one of Core's own pages: own-pages.test.ts has its document,
  // its policy and the Core without a built web app, which sends the browser back with the refusal instead)
  const page = await nav(start.url);
  if (page.status === 200) {
    assert.ok(
      page.headers
        .get('content-security-policy')
        ?.split(';')
        .some(
          (directive) => directive.trim().split(/\s+/)[0] === 'form-action' && directive.trim().split(/\s+/).slice(1).includes(fake.base),
        ),
    );
    const html = await page.text();
    assert.ok(html.includes(`action="${start.action.replace(/&/g, '&amp;')}"`), 'the form posts to GitHub');
  } else assert.match((await said(page)).error ?? '', /web app is not built/);
  // not without the admin's session
  assert.match((await said(nav(start.url, ''), '')).error ?? '', /Sign in/);

  // the browser posts the manifest; GitHub sends it back with a code and the state
  const posted = await fetch(start.action, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ manifest: JSON.stringify(m) }),
    redirect: 'manual',
  });
  assert.equal(posted.status, 302);
  const back = new URL(posted.headers.get('location')!);
  assert.equal(`${back.origin}${back.pathname}`, `${v.url}/auth/github-app/created`);
  const code = back.searchParams.get('code')!;
  const state = back.searchParams.get('state')!;

  // a forged state, and the right state from another session of the same admin, are both refused
  assert.match(
    (await said(nav(`/auth/github-app/created?code=${code}&state=forged.123.abc`))).error ?? '',
    /expired or was not started here/,
  );
  const other = await fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
  });
  const otherCookie = (other.headers.get('set-cookie') ?? '').split(';')[0];
  assert.ok(otherCookie && otherCookie !== v.cookie);
  assert.match(
    (await said(nav(`/auth/github-app/created?code=${code}&state=${encodeURIComponent(state)}`, otherCookie), otherCookie)).error ?? '',
    /expired or was not started here/,
  );
  assert.equal((await v.read('GetGithubApp')).configured, false, 'nothing was made from a refused state');

  // the right one, once
  const done = await nav(`/auth/github-app/created?code=${code}&state=${encodeURIComponent(state)}`);
  assert.equal(done.status, 302);
  assert.equal(locationOf(done).pathname, '/settings/github');
  assert.equal((await said(done)).created, 'Vigil test');
  assert.match(
    (await said(nav(`/auth/github-app/created?code=${code}&state=${encodeURIComponent(state)}`))).error ?? '',
    /expired|already/,
    'the state is spent',
  );

  const s = await v.read('GetGithubApp');
  assert.equal(s.configured, true);
  assert.equal(s.app.name, 'Vigil test');
  assert.equal(s.app.owner, 'acme');
  assert.equal(s.app.owner_type, 'Organization');
  assert.equal(s.app.id, fake.app!.id);
  assert.equal(s.app.key_ok, true, 'GitHub accepted the JWT made from the sealed key');
  assert.equal(s.app.host, fake.host);
  slug = s.app.slug;

  // at rest: sealed, nowhere in the database in the clear; the vault key apart, readable by Core alone
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  const row = db.prepare("SELECT value FROM kv WHERE key = 'github_app'").get() as { value: string };
  const dump = (db.prepare('SELECT group_concat(value, char(10)) AS a FROM kv').get() as { a: string }).a;
  db.close();
  const kept = JSON.parse(row.value);
  for (const k of ['pem', 'client_secret', 'webhook_secret']) assert.match(kept[k], /^v1\./, `${k} is sealed`);
  const pemBody = fake.app!.pem.split('\n').slice(2, 4).join('');
  for (const secret of [pemBody, fake.app!.webhook_secret, fake.app!.client_secret])
    assert.ok(!dump.includes(secret), 'no secret in the clear');
  assert.equal(statSync(join(v.dataDir, 'keys', 'vault.key')).mode & 0o777, 0o600);
});

// ------------------------------------------------------------------ installing
test('the setup redirect is believed only with its state, and only once GitHub says the installation is this app’s', async () => {
  const { url } = await v.write('StartGithubAppInstall', {});
  assert.ok(url.startsWith(`${fake.base}/apps/${slug}/installations/new?state=`));

  // a typed-in installation, with no state or a forged one, is not taken
  assert.match((await said(nav('/auth/github-app/installed?installation_id=99&setup_action=install'))).error ?? '', /without a state/);
  assert.match(
    (await said(nav('/auth/github-app/installed?installation_id=99&setup_action=install&state=a.1.b'))).error ?? '',
    /expired or was not started here/,
  );
  assert.deepEqual(await v.read('ListGithubAppInstallations'), []);

  // a real state with an installation GitHub does not know for this app
  const second = await v.write('StartGithubAppInstall', {});
  const s2 = new URL(second.url).searchParams.get('state')!;
  assert.match(
    (await said(nav(`/auth/github-app/installed?installation_id=123456&setup_action=install&state=${encodeURIComponent(s2)}`))).error ?? '',
    /does not know/,
  );

  // the real round trip: GitHub installs on acme and sends the browser back
  fake.installAs = { account: 'acme', type: 'Organization', selection: 'all' };
  const gh = await fetch(url, { redirect: 'manual' });
  assert.equal(gh.status, 302);
  const back = await nav(gh.headers.get('location')!);
  assert.equal((await said(back)).installed, 'acme');
  acme = fake.installations.find((i) => i.account === 'acme')!;
  const list = await v.read<any[]>('ListGithubAppInstallations');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, acme.id);
  assert.equal(list[0].account, 'acme');
  assert.equal(list[0].selection, 'all');
  assert.equal(list[0].suspended, false);
  assert.match(list[0].manage_url, /settings\/installations\//);
});

// ------------------------------------------------------------------ tokens and repositories
test('installation tokens: one per repository and permission, kept until 5 minutes before they expire', async () => {
  const t0 = fake.tokenCalls;
  const repos = await v.read<any[]>('ListGithubAppRepos', {});
  assert.deepEqual(repos.map((r) => r.repo).sort(), ['acme/app', 'acme/other'], 'what acme’s installation reaches, not zed’s');
  assert.ok(repos.every((r) => r.via === 'app' && r.provider === fake.host && r.https === false && r.installation === 'acme'));
  assert.equal(fake.tokenCalls - t0, 1);
  // the wizard's list is the same, with no account chosen
  const wizard = await v.read<any[]>('ListGitRepos', { provider: 'github.com' });
  assert.deepEqual(wizard.map((r) => r.repo).sort(), ['acme/app', 'acme/other']);
  fake.publicRepos.add('acme/app');
  fake.publicRepos.add('public/app');
  const hits = await v.read<{ repo: string; installation?: string }[]>('ListGitRepos', { query: 'app' });
  assert.deepEqual(
    hits.map(({ repo, installation }) => [repo, installation]),
    [
      ['acme/app', 'acme'],
      ['public/app', undefined],
    ],
  );
  fake.publicRepos.clear();
  await v.write('RefreshGithubAppInstallations', {});
  await v.read('ListGithubAppRepos', {});
  assert.equal(fake.tokenCalls - t0, 1, 'the listing token was kept');

  // a token that expires within 5 minutes is not used again
  const inspect = (p: object) => v.read('InspectGitRepo', { repo: 'acme/app', provider: fake.host, ...p });
  fake.tokenTtl = 240;
  const t1 = fake.tokenCalls;
  const i1 = await inspect({});
  assert.deepEqual(
    i1.compose_files.map((f: any) => f.path),
    ['compose.yaml'],
  );
  assert.equal(i1.via, 'app');
  assert.equal(i1.https, false);
  await inspect({ branch: 'main' });
  assert.equal(fake.tokenCalls - t1, 2, 'asked again: the first had under 5 minutes left');
  fake.tokenTtl = 3600;
  await inspect({ account: '' });
  await inspect({ account: '', branch: 'main' });
  assert.equal(fake.tokenCalls - t1, 3, 'an hour-long token is kept');
  // the clone went with the token, and each token was for the one repository with Contents read
  const used = fake.gitAccess.map((g) => fake.tokens.find((t) => t.token === g.token)!);
  assert.ok(used.length > 0);
  assert.ok(used.every((t) => t.repos?.length === 1 && t.repos[0] === 'acme/app' && t.permissions.contents === 'read'));
});

// ------------------------------------------------------------------ the webhook
test('deliveries: the signature is checked, each delivery and each body is taken once', async () => {
  assert.equal((await fake.deliver('ping', { zen: 'Keep it logically awesome.', hook_id: 1, installation: { id: acme.id } })).status, 200);
  const bad = await fake.deliver('ping', { zen: 'forged' }, { secret: 'not-the-secret' });
  assert.equal(bad.status, 401);
  assert.equal((await fake.deliver('ping', { zen: 'no signature' }, { signature: '' })).status, 401);
  assert.equal((await fake.deliver('ping', { zen: 'short' }, { signature: 'sha256=00' })).status, 401);
  const once = await fake.deliver('ping', { zen: 'once' }, { delivery: 'ghapp-replay-1' });
  assert.equal(once.status, 200);
  assert.equal((await fake.deliver('ping', { zen: 'once, again' }, { delivery: 'ghapp-replay-1' })).status, 409, 'the same delivery id');
  assert.equal(
    (await fake.deliver('ping', { zen: 'once' }, { delivery: 'ghapp-replay-2' })).status,
    409,
    'the same signed body under a new id',
  );
  const list = await v.read<any[]>('ListGithubAppDeliveries');
  assert.ok(list.some((d) => d.event === 'ping' && /Pong/.test(d.outcome)));
  assert.ok(!list.some((d) => d.id === 'ghapp-replay-2'), 'a replay is not recorded');
});

test('installation events keep the list current: created, repositories added and removed, suspended, deleted', async () => {
  fake.addRepo('gina/tools', { 'compose.yaml': COMPOSE('tools') });
  fake.addRepo('gina/site', { 'compose.yaml': COMPOSE('site') });
  const gina = fake.install({ account: 'gina', type: 'User', selection: 'selected', repos: ['gina/tools'] });
  const created = await fake.deliver('installation', {
    action: 'created',
    installation: fake.installationJson(gina),
    repositories: [{ full_name: 'gina/tools' }],
  });
  assert.equal(created.status, 202);
  let g = (await v.read<any[]>('ListGithubAppInstallations')).find((i) => i.account === 'gina');
  assert.deepEqual(g.repos, ['gina/tools']);
  assert.equal(g.selection, 'selected');

  gina.repos = ['gina/site'];
  await fake.deliver('installation_repositories', {
    action: 'added',
    installation: { id: gina.id },
    repository_selection: 'selected',
    repositories_added: [{ full_name: 'gina/site' }],
    repositories_removed: [],
  });
  await fake.deliver('installation_repositories', {
    action: 'removed',
    installation: { id: gina.id },
    repository_selection: 'selected',
    repositories_added: [],
    repositories_removed: [{ full_name: 'gina/tools' }],
  });
  g = (await v.read<any[]>('ListGithubAppInstallations')).find((i) => i.account === 'gina');
  assert.deepEqual(g.repos, ['gina/site']);
  assert.ok((await v.read<any[]>('ListGitRepos', {})).some((r) => r.repo === 'gina/site'));
  assert.ok(!(await v.read<any[]>('ListGitRepos', {})).some((r) => r.repo === 'gina/tools'));

  gina.suspended = true;
  await fake.deliver('installation', { action: 'suspend', installation: fake.installationJson(gina) });
  assert.equal((await v.read<any[]>('ListGithubAppInstallations')).find((i) => i.account === 'gina').suspended, true);
  assert.ok(!(await v.read<any[]>('ListGitRepos', {})).some((r) => r.repo === 'gina/site'), 'a suspended installation lends nothing');
  gina.suspended = false;
  await fake.deliver('installation', { action: 'unsuspend', installation: fake.installationJson(gina) });
  assert.equal((await v.read<any[]>('ListGithubAppInstallations')).find((i) => i.account === 'gina').suspended, false);

  await fake.deliver('installation', { action: 'deleted', installation: fake.installationJson(gina) });
  fake.installations = fake.installations.filter((i) => i !== gina);
  assert.deepEqual(
    (await v.read<any[]>('ListGithubAppInstallations')).map((i) => i.account),
    ['acme'],
  );
  const outcomes = (await v.read<any[]>('ListGithubAppDeliveries')).map((d) => d.outcome);
  for (const o of [
    /Installed on gina/,
    /gina: 1 added, 0 removed/,
    /gina: 0 added, 1 removed/,
    /Suspended on gina/,
    /Resumed on gina/,
    /Removed from gina/,
  ])
    assert.ok(
      outcomes.some((x) => o.test(x)),
      String(o),
    );
  // the page says each in the reader's language: every sentence an installation event leaves is one Core has a code for
  for (const o of outcomes) assert.ok(deliverySaid(o), `no code for the delivery's outcome “${o}”`);
  assert.deepEqual(deliverySaid('gina: 0 added, 1 removed'), {
    code: 'gh.delivery.reposCounted',
    params: { who: 'gina', added: '0', removed: '1', all: 'no' },
  });
});

// ------------------------------------------------------------------ a push that deploys
test('a push deploys the app if changed, cloned with the app’s token (never in a log), and its commit gets a status', async () => {
  // as Deploy an app makes it from the app's repository: it takes the app's pushes (off by default)
  const s = await v.write('CreateApp', {
    name: `${P}web`,
    config: {
      server_id: 'local',
      git_provider: fake.host,
      git_https: false,
      git_account: '',
      repo: 'acme/app',
      branch: 'main',
      deploy_on: { github_app: true },
    },
  });
  const first = await v.run('DeployApp', { app: s.id });
  assert.ok(first.success, v.logsOf(first));
  assert.ok(
    fake.gitAccess.some((g) => g.repo === 'acme/app'),
    'the clone authenticated with an installation token',
  );

  const sha = fake.commit('acme/app', { 'compose.yaml': COMPOSE('two') }, 'two');
  const pushed = await fake.deliver('push', fake.pushPayload(acme, 'acme/app', sha));
  assert.equal(pushed.status, 202, JSON.stringify(pushed.body));
  const t = pushed.body.triggered.find((x: any) => x.name === `${P}web`);
  assert.equal(t.operation, 'DeployApp');
  const u = await v.waitUpdate(t.run_id);
  assert.ok(u.success, v.logsOf(u));
  const env = docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', `${P}web-app-1`);
  assert.match(env, /MSG=two/, 'the new commit runs');

  // the commit's status: pending, then success, with the update's address
  for (let i = 0; i < 50 && !fake.statuses.some((x) => x.sha === sha && x.state === 'success'); i++)
    await new Promise((r) => setTimeout(r, 200));
  const states = fake.statuses.filter((x) => x.sha === sha && x.context === `vigil/app/${P}web`);
  assert.deepEqual(
    states.map((x) => x.state),
    ['pending', 'success'],
  );
  assert.equal(states[1].target_url, `${v.url}/activity/${u.id}`);

  // another branch is heard and left alone; a repository nothing deploys is said so
  const other = await fake.deliver('push', { ...fake.pushPayload(acme, 'acme/app', sha), ref: 'refs/heads/feature' });
  assert.match(other.body.triggered[0].ignored, new RegExp(`A push to feature\\. ${P}web deploys on every push to main`));
  // and by its code, for Settings › GitHub to say in the reader's language
  assert.deepEqual(other.body.triggered[0].say, { code: 'hook.pushNotTaken', params: { ref: 'feature', name: `${P}web` } });
  const none = await fake.deliver('push', fake.pushPayload(acme, 'acme/other', sha));
  assert.match(none.body.outcome, /Nothing in Vigil deploys acme\/other/);
  assert.deepEqual(deliverySaid(none.body.outcome), { code: 'gh.delivery.nothingDeploys', params: { repo: 'acme/other' } });
  // what the app's push does to the app, for the page: its triggers as they are in effect, never Core's English
  const target = (await v.read<any[]>('ListGithubAppPushTargets')).find((x) => x.name === `${P}web`);
  assert.equal(target.say, undefined);
  assert.deepEqual(target.triggers.push, ['main']);
  assert.equal(target.triggers.github_app, true);
  const d = (await v.read<any[]>('ListGithubAppDeliveries')).find((x) => x.event === 'push' && x.ref === 'main' && x.repo === 'acme/app');
  assert.equal(d.triggered[0].run_id, u.id);

  // a tag push and a release reach the same path every signed webhook takes (parseGitEvent, then runHook's
  // triggerFor); an app with no deploy_on deploys on pushes to its branch only, so both are heard, named and left alone
  const tagged = await fake.deliver('push', fake.tagPayload(acme, 'acme/app', sha, 'v1.0.0'));
  assert.equal(tagged.status, 202);
  assert.match(
    tagged.body.triggered[0].ignored,
    new RegExp(`The tag v1\\.0\\.0 matches none of its tag patterns \\(it has none\\)\\. ${P}web deploys on every push to main`),
  );
  const released = await fake.deliver('release', fake.releasePayload(acme, 'acme/app', 'v1.0.0'));
  assert.equal(released.status, 202);
  assert.match(released.body.triggered[0].ignored, new RegExp(`A release \\(v1\\.0\\.0\\)\\. ${P}web deploys on every push to main`));
  assert.deepEqual(
    [tagged.body.triggered[0].say?.code, released.body.triggered[0].say?.code],
    ['hook.tagNoPatterns', 'hook.releaseNotTaken'],
  );
  const kept = await v.read<any[]>('ListGithubAppDeliveries');
  assert.ok(kept.some((x) => x.event === 'release' && x.ref === 'v1.0.0' && x.action === 'published'));
  // a push that deletes the branch runs nothing
  const gone = await fake.deliver('push', { ...fake.pushPayload(acme, 'acme/app', '0'.repeat(40)), deleted: true });
  assert.match(gone.body.triggered[0].ignored, /main was deleted/);

  // the app's own signed webhook takes that same path: a tag push is named and left alone, a branch push deploys
  await v.write('UpdateApp', { app: s.id, config: { webhook_secret: 'ghapp-own-secret' } });
  const own = async (event: string, body: object) => {
    const raw = JSON.stringify(body);
    const r = await fetch(`${v.url}/listener/github/app/${s.id}/deploy`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'ghapp-own-secret').update(raw).digest('hex')}`,
      },
      body: raw,
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  const ownTag = await own('push', fake.tagPayload(acme, 'acme/app', sha, 'v1.0.1'));
  assert.equal(ownTag.status, 200);
  assert.match(ownTag.body.reason, /The tag v1\.0\.1 matches none of its tag patterns/);
  const ownPush = await own('push', fake.pushPayload(acme, 'acme/app', sha));
  assert.equal(ownPush.status, 202);
  assert.equal(ownPush.body.operation, 'DeployApp');
  await v.waitUpdate(ownPush.body.run_id);

  // webhooks off: a push leaves the app be
  await v.write('UpdateApp', { app: s.id, config: { webhook_enabled: false } });
  const sha3 = fake.commit('acme/app', { 'compose.yaml': COMPOSE('three') }, 'three');
  const off = await fake.deliver('push', fake.pushPayload(acme, 'acme/app', sha3));
  assert.match(off.body.triggered[0].ignored, /Webhooks are turned off/);

  // no token handed out appears in any update
  const updates = await v.read<any>('ListActivity', { limit: 200 });
  for (const x of updates.updates ?? updates) {
    const full = JSON.stringify(await v.read('GetRun', { id: x.id }));
    for (const tok of fake.tokens) assert.ok(!full.includes(tok.token), `token in update ${x.operation}`);
  }
});

test('the app’s tag pushes and releases go through triggerFor: each deploys exactly its tag’s commit; manual only ignores the app', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}tag`,
    config: {
      server_id: 'local',
      git_provider: fake.host,
      git_https: false,
      git_account: '',
      repo: 'acme/app',
      branch: 'main',
      verify_s: 0,
      deploy_on: { push: ['main'], tags: ['v*'], releases: true, github_app: true },
    },
  });
  const mine = (out: { body: any }) => out.body.triggered.find((x: any) => x.name === `${P}tag`);
  const msg = () => /MSG=(\S+)/.exec(docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', `${P}tag-app-1`))?.[1];

  // a tag on a commit main has since moved past: the tag's commit deploys, never the branch head
  const tagSha = fake.tag('acme/app', 'v3.0.0', fake.commit('acme/app', { 'compose.yaml': COMPOSE('tag-three') }, 'tag three'));
  const head1 = fake.commit('acme/app', { 'compose.yaml': COMPOSE('head-after-tag') }, 'after the tag');
  assert.notEqual(tagSha, head1);
  const tagged = await fake.deliver('push', fake.tagPayload(acme, 'acme/app', tagSha, 'v3.0.0'));
  assert.equal(tagged.status, 202, JSON.stringify(tagged.body));
  const t = mine(tagged);
  assert.equal(t.operation, 'DeployApp', JSON.stringify(t));
  const u1 = await v.waitUpdate(t.run_id);
  assert.ok(u1.success, v.logsOf(u1));
  assert.deepEqual(JSON.parse(u1.other_data).ref, { kind: 'tag', name: 'v3.0.0' });
  assert.equal(u1.commit_hash, tagSha);
  assert.equal((await v.read<any>('GetApp', { app: s.id })).info.deployed_commit, tagSha);
  assert.equal(msg(), 'tag-three');
  // the commit the tag names gets its status, as a branch push's does
  for (let i = 0; i < 50 && !fake.statuses.some((x) => x.sha === tagSha && x.state === 'success'); i++)
    await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(
    fake.statuses.filter((x) => x.sha === tagSha && x.context === `vigil/app/${P}tag`).map((x) => x.state),
    ['pending', 'success'],
  );
  assert.ok(
    (await v.read<any[]>('ListGithubAppDeliveries')).some(
      (d) => d.event === 'push' && d.ref === 'v3.0.0' && d.triggered.some((x: any) => x.run_id === u1.id),
    ),
  );
  // its release a moment later is the same run, not a second deploy
  const sameRelease = await fake.deliver('release', fake.releasePayload(acme, 'acme/app', 'v3.0.0'));
  assert.match(mine(sameRelease).ignored, /v3\.0\.0 started a moment ago/);

  // a published release deploys its tag's commit, though the release names the branch as its target
  const relSha = fake.tag('acme/app', 'v3.1.0', fake.commit('acme/app', { 'compose.yaml': COMPOSE('release-three-one') }, 'release'));
  const head2 = fake.commit('acme/app', { 'compose.yaml': COMPOSE('head-after-release') }, 'after the release');
  assert.notEqual(relSha, head2);
  const released = await fake.deliver('release', fake.releasePayload(acme, 'acme/app', 'v3.1.0', { commitish: 'main' }));
  assert.equal(released.status, 202, JSON.stringify(released.body));
  const r = mine(released);
  assert.equal(r.operation, 'DeployApp', JSON.stringify(r));
  const u2 = await v.waitUpdate(r.run_id);
  assert.ok(u2.success, v.logsOf(u2));
  assert.deepEqual(JSON.parse(u2.other_data).ref, { kind: 'tag', name: 'v3.1.0' });
  assert.equal(u2.commit_hash, relSha);
  assert.equal(msg(), 'release-three-one');
  // a tag the patterns do not take is left alone
  assert.match(
    mine(await fake.deliver('push', fake.tagPayload(acme, 'acme/app', head2, 'nightly'))).ignored,
    /The tag nightly matches none of v\*/,
  );

  // manual only: neither a push to main, nor a tag, nor a release from the app deploys it
  await v.write('UpdateApp', {
    app: s.id,
    config: { deploy_on: { push: ['main'], tags: ['v*'], releases: true, github_app: true, manual: true } },
  });
  const head3 = fake.commit('acme/app', { 'compose.yaml': COMPOSE('manual') }, 'manual');
  const v4 = fake.tag('acme/app', 'v4.0.0');
  for (const [event, body] of [
    ['push', fake.pushPayload(acme, 'acme/app', head3)],
    ['push', fake.tagPayload(acme, 'acme/app', v4, 'v4.0.0')],
    ['release', fake.releasePayload(acme, 'acme/app', 'v4.0.0')],
  ] as const) {
    const out = await fake.deliver(event, body);
    assert.equal(out.status, 202, JSON.stringify(out.body));
    const m = mine(out);
    assert.equal(m.operation, undefined, JSON.stringify(m));
    assert.match(m.ignored, new RegExp(`${P}tag deploys only when someone runs it`));
  }
  assert.equal(msg(), 'release-three-one', 'still the release it deployed');
  assert.equal((await v.read<any>('GetApp', { app: s.id })).info.deployed_commit, relSha);
  const listed = await v.read<any>('ListActivity', { target: { type: 'App', id: s.id }, limit: 200 });
  assert.equal(
    (listed.updates ?? listed).filter((x: any) => x.operation === 'DeployApp' || x.operation === 'DeployApp').length,
    2,
    'the tag and the release, nothing since',
  );
});

test('GetGithubApp asks GitHub about the app at most once in five minutes; the dashboard’s read never asks', async () => {
  // a refresh forgets what GitHub said: the next read asks again
  await v.write('RefreshGithubAppInstallations', {});
  const asked = () => fake.apiCalls.filter((c) => c === 'GET /app').length;
  const all = () => fake.apiCalls.length;
  const a0 = asked();
  const two = [await v.read<any>('GetGithubApp'), await v.read<any>('GetGithubApp')];
  const [three, four] = await Promise.all([v.read<any>('GetGithubApp'), v.read<any>('GetGithubApp')]);
  assert.equal(asked() - a0, 1, `GET /app was asked ${asked() - a0} times for four reads`);
  for (const s of [...two, three, four]) assert.equal(s.app.key_ok, true);
  // the dashboard's and the wizard's read: never a request, and what GitHub said lately when there is something
  const n0 = all();
  const quick = [await v.read<any>('GetGithubApp', { ask_github: false }), await v.read<any>('GetGithubApp', { ask_github: false })];
  assert.equal(all() - n0, 0, `the dashboard's read asked GitHub: ${fake.apiCalls.slice(n0).join(', ')}`);
  for (const q of quick) {
    assert.equal(q.configured, true);
    assert.ok(q.installations >= 1);
    assert.equal(q.app.key_ok, true, 'the answer GitHub gave a moment ago');
  }
  // with nothing fresh it still never asks: it says it does not know
  await v.write('RefreshGithubAppInstallations', {});
  const n1 = all();
  const cold = await v.read<any>('GetGithubApp', { ask_github: false });
  assert.equal(all() - n1, 0);
  assert.equal(cold.configured, true);
  assert.equal(cold.app.key_ok, null);
});

test('a token written into a clone URL is taken out of the logs too', async () => {
  // a token the app could have made, pasted into the repository's address by hand
  const jwt = appJwtWith(fake.app!.pem, fake.app!.id);
  const r = await fetch(`${fake.api}/app/installations/${acme.id}/access_tokens`, {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ repositories: ['app'], permissions: { contents: 'read' } }),
  });
  const { token } = (await r.json()) as { token: string };
  const s = await v.write('CreateApp', {
    name: `${P}url`,
    config: {
      server_id: 'local',
      git_provider: fake.host,
      git_https: false,
      git_account: '',
      repo: `http://x-access-token:${token}@${fake.host}/acme/app.git`,
      branch: 'main',
      files: ['missing.yaml'],
    },
  });
  const u = await v.run('DeployApp', { app: s.id });
  const full = JSON.stringify(await v.read('GetRun', { id: u.id }));
  assert.ok(!full.includes(token), v.logsOf(u));
  assert.ok(full.includes('x-access-token:•••@'), `the clone's command line kept its shape: ${v.logsOf(u)}`);
  // it was the person's own config; it goes, so the next test can look for the token everywhere
  await v.run('DestroyApp', { app: s.id }).catch(() => {});
  await v.write('DeleteApp', { app: s.id });
});

// ------------------------------------------------------------------ the browser never gets a secret
test('no read the browser can make carries the key, a secret or a token', async () => {
  const app = fake.app!;
  const secrets = [app.pem.split('\n').slice(2, 4).join(''), app.webhook_secret, app.client_secret, ...fake.tokens.map((t) => t.token)];
  const names = Object.entries(
    ((await (await v.fetch('/openapi.json')).json()) as { paths: Record<string, { post: { tags: string[] } }> }).paths,
  )
    .filter(([, o]) => o.post.tags.includes('read'))
    .map(([p]) => p.slice('/api/v1/'.length));
  assert.ok(names.includes('GetGithubApp') && names.length > 100);
  const params: Record<string, object[]> = {
    ListGitRepos: [{}, { query: 'app' }],
    InspectGitRepo: [{ repo: 'acme/app', provider: fake.host }],
    ListGithubAppRepos: [{}],
    ListGithubAppDeliveries: [{ limit: 500 }],
    ListActivity: [{ limit: 500 }],
  };
  let checked = 0;
  for (const n of names) {
    for (const p of params[n] ?? [{}]) {
      const r = await v
        .fetch(`/api/v1/${n}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(p),
          signal: AbortSignal.timeout(15_000),
        })
        .catch(() => null);
      if (!r) continue;
      const text = await r.text();
      if (r.ok) parseTestResponse(r, text);
      checked++;
      for (const s of secrets) assert.ok(!text.includes(s), `${n} answered a secret`);
    }
  }
  assert.ok(checked > 100);
  // and the writes that answer something
  for (const w of ['StartGithubAppInstall', 'RefreshGithubAppInstallations']) {
    const text = JSON.stringify(await v.write(w, {}));
    for (const s of secrets) assert.ok(!text.includes(s), `${w} answered a secret`);
  }
});

// ------------------------------------------------------------------ removing it
test('removing the app forgets its key, installations and deliveries; its old secret no longer signs anything', async () => {
  const r = await v.write('RemoveGithubApp', {});
  assert.match(r.settings_url, new RegExp(`/settings/apps/${slug}$`));
  const s = await v.read('GetGithubApp');
  assert.equal(s.configured, false);
  assert.deepEqual(await v.read('ListGithubAppInstallations'), []);
  assert.deepEqual(await v.read('ListGithubAppDeliveries'), []);
  assert.equal((await fake.deliver('ping', { zen: 'after' })).status, 401);
  // an app on the repository no longer gets a token: the clone is refused by GitHub
  const st = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}web`);
  const before = fake.gitAccess.length;
  const u = await v.run('DeployApp', { app: st.id });
  assert.equal(u.success, false, v.logsOf(u));
  assert.equal(fake.gitAccess.length, before);
});

test('an existing app entered by hand is checked with GitHub first, then works like a made one', async () => {
  const app = fake.app!;
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  await assert.rejects(
    v.write('RegisterGithubApp', { app_id: app.id, private_key: 'not a key', webhook_secret: 'x', server_url: fake.base }),
    /must be a PEM private key/,
  );
  await assert.rejects(
    v.write('RegisterGithubApp', { app_id: app.id, private_key: other, webhook_secret: 'x', server_url: fake.base }),
    /did not accept that key/,
  );
  await assert.rejects(
    v.write('RegisterGithubApp', { app_id: app.id, private_key: app.pem, webhook_secret: '', server_url: fake.base }),
    /webhook secret is required/,
  );
  assert.equal((await v.read('GetGithubApp')).configured, false, 'nothing kept from a refused key');
  const r = await v.write('RegisterGithubApp', {
    app_id: app.id,
    private_key: app.pem,
    webhook_secret: app.webhook_secret,
    server_url: fake.base,
  });
  assert.equal(r.app.slug, slug);
  assert.equal(r.app.api_url, `${fake.base}/api/v3`, 'an Enterprise Server’s API is under /api/v3');
  assert.equal(r.app.source, 'manual');
  assert.ok(!JSON.stringify(r).includes(app.webhook_secret) && !JSON.stringify(r).includes(app.pem.split('\n')[2]));
  // its installations are read at once, and its deliveries are believed
  assert.deepEqual(
    (await v.read<any[]>('ListGithubAppInstallations')).map((i) => i.account),
    ['acme'],
  );
  assert.equal((await fake.deliver('ping', { zen: 'by hand' })).status, 200);
  await v.write('RemoveGithubApp', {});
});
