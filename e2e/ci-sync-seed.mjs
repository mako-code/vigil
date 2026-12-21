// CI trust and secret syncs, seeded for their frames and the docs' screenshots: a fake GitHub on loopback
// (packages/core/test/fake-github.ts: never the real one) and a Core of its own that trusts it, with three CI trust
// rules (one used by a job), a GitHub App installed on acme/api and acme/shop, and a sync of Production's /shop with
// every state a name can be in (in sync, drifted, missing, changed, new, not a GitHub name, not from Vigil).
//   node e2e/ci-sync-seed.mjs [port=8476]                 seeds, prints the Core's address, stays up until Ctrl-C
//   node e2e/ci-sync-seed.mjs 8476 --docs                 then retakes the docs' ci-trust and secret-sync shots, showing
//                                                         GitHub's issuer and https://vigil.example.com in place of
//                                                         the fake issuer's and this Core's loopback addresses
//   node e2e/ci-sync-seed.mjs 8476 --then "<command>"     then runs a command with CORE=<its address> and ISSUER=<the
//                                                         fake GitHub's token issuer>, and stops
// The Core's data is in /tmp/vigil-cis-<port> (removed at the start and the end). Its own agent uses the dind
// (VIGIL_TEST_DOCKER_HOST or DOCKER_HOST); nothing is deployed, so nothing is left there. Sign-in: admin / vigil-admin-pw.
import { previewDockerHost } from './preview-docker.mjs';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FakeGithub } from '../packages/core/test/fake-github.ts';

const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 8476);
const then = args.includes('--then')
  ? args[args.indexOf('--then') + 1]
  : args.includes('--docs')
    ? 'VIGIL_SHOTS_SHOW="$ISSUER=https://token.actions.githubusercontent.com,$CORE=https://vigil.example.com${VIGIL_SHOTS_SHOW:+,$VIGIL_SHOTS_SHOW}" node docs/site/scripts/app-shots.mjs "$CORE" ci-trust,secret-sync'
    : '';
const root = fileURLToPath(new URL('..', import.meta.url));
const base = `http://127.0.0.1:${port}`;
const dataDir = `/tmp/vigil-cis-${port}`;
const PW = 'vigil-admin-pw';

const fake = await new FakeGithub().start();
for (const repo of ['acme/api', 'acme/shop']) fake.addRepo(repo, { 'compose.yaml': 'services: {}\n' });
fake.addEnvironment('acme/api', 'production');

rmSync(dataDir, { recursive: true, force: true });
const core = spawn(process.execPath, ['packages/core/src/main.ts'], {
  cwd: root,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    DOCKER_HOST: previewDockerHost,
    VIGIL_DATA_DIR: dataDir,
    VIGIL_PORT: String(port),
    VIGIL_BIND: '127.0.0.1',
    VIGIL_PUBLIC_URL: base,
    VIGIL_INIT_ADMIN_USERNAME: 'admin',
    VIGIL_INIT_ADMIN_PASSWORD: PW,
    VIGIL_GITHUB_URL: fake.base,
    VIGIL_GITHUB_API_URL: fake.api,
  },
});
const stop = async () => {
  core.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 800));
  await fake.stop();
  rmSync(dataDir, { recursive: true, force: true });
};
process.on('SIGINT', () => void stop().then(() => process.exit(0)));

for (let i = 0; i < 60; i++) {
  if (
    await fetch(base).then(
      (r) => r.ok,
      () => false,
    )
  )
    break;
  await new Promise((r) => setTimeout(r, 500));
}
const r = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: PW }),
});
const cookie = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
if (!r.ok) throw new Error(`sign-in: ${r.status}`);
const call = async (name, params = {}) => {
  const res = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: base },
    body: JSON.stringify(params),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
};

// ------------------------------------------------------------------ apps and the GitHub App
const server = (await call('ListServers'))[0];
const compose = 'services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n';
const api = await call('CreateApp', { name: 'api', config: { server_id: server?.id ?? '', compose } });
await call('CreateApp', { name: 'api-worker', config: { server_id: server?.id ?? '', compose } });
await call('SetApprovalPolicy', { target: { type: 'App', id: api.id }, approver_groups: [], required: 1 });
const manifest = (await call('StartGithubAppManifest', { name: 'Vigil', org: 'acme' })).manifest;
const ghApp = fake.makeApp(manifest, { login: 'acme', type: 'Organization' });
const installation = fake.install({ account: 'acme', selection: 'selected', repos: ['acme/api', 'acme/shop'] });
installation.permissions.secrets = 'write';
await call('RegisterGithubApp', { app_id: ghApp.id, private_key: ghApp.pem, webhook_secret: ghApp.webhook_secret, server_url: fake.base });

// ------------------------------------------------------------------ CI trust
const ids = fake.idsOf('acme/api');
const rule = (name, o) =>
  call('CreateCiTrustRule', {
    name,
    config: {
      enabled: o.enabled ?? true,
      description: o.description ?? '',
      issuer: 'github',
      issuer_url: fake.issuer,
      match: { repository: 'acme/api', repository_id: String(ids.id), owner_id: String(ids.owner_id), ...o.match },
      grants: o.grants,
    },
  });
await rule('acme-api-production', {
  description: 'Production deploys from the release workflow',
  match: { refs: ['refs/heads/main'], environments: ['production'], workflows: ['acme/api/.github/workflows/deploy.yml@refs/heads/main'] },
  grants: { apps: ['api'], access: 'Operate', values: { names: ['MIGRATION_TOKEN'], store: null } },
});
await rule('acme-api-staging', {
  match: { refs: ['refs/heads/main', 'refs/heads/release/*'] },
  grants: { apps: ['api-*'], access: 'Operate' },
});
await rule('acme-api-readers', { enabled: false, grants: { apps: ['api', 'api-*'], access: 'View' } });
// a job of the release workflow takes its credential: the rule's "last used"
const token = await fake.mintOidc(fake.jobClaims('acme/api', { environment: 'production', workflow: 'deploy.yml', run_id: '4821' }), {
  audience: base,
});
const ex = await fetch(`${base}/auth/ci/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ token, rule: 'acme-api-production' }),
});
if (!ex.ok) console.log(`the job's credential was refused (${ex.status} ${await ex.text()}): the rule shows "Not yet"`);

// ------------------------------------------------------------------ a secret sync, in every state
await call('CreateSecretEnvironment', { name: 'Production', slug: 'production' });
const set = (name, value) => call('SetSecrets', { env: 'production', changes: [{ path: '/shop', name, value }] });
for (const [n, value] of [
  ['DATABASE_URL', 'postgres://shop:seed-only@db/shop'],
  ['SESSION_SECRET', 'seed-only-session'],
  ['SMTP_PASSWORD', 'seed-only-smtp'],
  ['STRIPE_KEY', 'seed-only-stripe-1'],
])
  await set(n, value);
const sync = await call('CreateSecretSync', {
  name: 'shop-production',
  config: { source: { environment: 'production', path: '/shop' }, dest: { repository: 'acme/shop' } },
});
await call('ApplySecretSync', { sync: sync.id });
// what happened since: someone changed one on GitHub and removed another, set one Vigil never pushed; in Vigil one
// value changed, one is new, and one has a name GitHub does not take
fake.setSecretByHand('acme/shop', 'DATABASE_URL');
fake.setSecretByHand('acme/shop', 'NPM_TOKEN');
fake.secrets.get(fake.scopeKey('acme/shop'))?.delete('SMTP_PASSWORD');
await set('STRIPE_KEY', 'seed-only-stripe-2');
await set('SENTRY_DSN', 'https://seed-only@sentry.example/1');
await set('feature.flags', 'on');
await call('CheckSecretSync', { sync: sync.id });

console.log(`seeded CI trust and a secret sync on ${base} (fake GitHub ${fake.base})`);
if (then) {
  // run without blocking: the fake GitHub answers from this process, so a command waited for in sync (execSync) would
  // find it silent ("GitHub did not answer") for as long as it ran
  const child = spawn(then, { cwd: root, stdio: 'inherit', shell: true, env: { ...process.env, CORE: base, ISSUER: fake.issuer } });
  const code = await new Promise((res) => child.on('exit', (c, sig) => res(c ?? (sig ? 1 : 0))));
  await stop();
  process.exit(code);
}
console.log('Ctrl-C stops it and removes its data');
