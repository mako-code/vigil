// The Secrets place's frames (the docs' screenshots, docs/site/scripts/app-shots.mjs): Development, Staging and Production (protected)
// environments, about 15 names in three folders with values per environment and one server's own value, two apps
// on the dind that use them (deployed; one of their secrets changed since), a change that waits in Production, a
// snapshot of Staging, and a member with Use only. Names carry the prefix. Run it on a fresh Core.
//   DOCKER_HOST=tcp://127.0.0.1:23750 node e2e/secrets-seed.mjs [core] [prefix=secui-]          seed
//   node e2e/secrets-seed.mjs [core] [prefix] --clean                                            take the apps down
// Sign-in: admin / vigil-admin-pw (VIGIL_INIT_ADMIN_* on Core). The member: <prefix>member / member-pw-1234567; the one
// who asks for Production's waiting change: <prefix>keeper / keeper-pw-1234567.
import { vigil } from './api.mjs';

const CORE = process.argv[2]?.startsWith('http') ? process.argv[2] : 'http://localhost:9840';
const P = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'secui-';
const v = await vigil(CORE, 'admin', 'vigil-admin-pw');
const servers = await v.read('ListServers');
const server = servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0];

if (process.argv.includes('--clean')) {
  for (const s of (await v.read('ListApps')).filter((x) => x.name.startsWith(P))) {
    await v.run('DestroyApp', { app: s.id, remove_orphans: true }).catch((e) => console.log('destroy', s.name, e.message));
    await v.write('DeleteApp', { app: s.id });
  }
  console.log('cleaned', P);
  process.exit(0);
}

// ---------------------------------------------------------------- environments
const have = new Set((await v.read('ListSecretEnvironments')).environments.map((e) => e.slug));
for (const [name, slug, guarded] of [
  ['Development', 'development', false],
  ['Staging', 'staging', false],
  ['Production', 'production', true],
]) {
  // Production is protected once its values are in (below): a change in a protected environment waits for someone else
  if (!have.has(slug)) await v.write('CreateSecretEnvironment', { name, slug, protected: false });
}

// ---------------------------------------------------------------- names, folders, values
/** [path, name, secret?, description, { env: value }] */
const SECRETS = [
  [
    '/',
    'DB_PASSWORD',
    true,
    'The main database password',
    { base: 'base-db-Aa11', development: 'dev-db-Bb22', staging: 'stg-db-Cc33', production: 'prod-db-Dd44' },
  ],
  ['/', 'LOG_LEVEL', false, 'How much the services log', { base: 'info', development: 'debug' }],
  ['/', 'WEB_DOMAIN', false, 'Where the shop answers', { base: 'shop.example.com', staging: 'staging.shop.example.com' }],
  ['/', 'SMTP_PASSWORD', true, 'Mail relay', { base: 'smtp-Ee55' }],
  [
    '/shop',
    'SESSION_SECRET',
    true,
    'Signs the shop sessions',
    { base: 'sess-base-Ff66', staging: 'sess-stg-Gg77', production: 'sess-prod-Hh88' },
  ],
  ['/shop', 'REDIS_URL', false, 'The cache', { base: 'redis://cache:6379/0' }],
  ['/shop', 'API_TOKEN', true, 'The catalog API', { base: 'tok-base-Ii99', development: 'tok-dev-Jj00' }],
  ['/shop', 'DB_PASSWORD', true, "The shop's own database", { staging: 'shop-stg-Kk11', production: 'shop-prod-Ll22' }],
  [
    '/shop/payments',
    'STRIPE_KEY',
    true,
    'Payments, live and test',
    { development: 'sk_test_Mm33', staging: 'sk_test_Nn44', production: 'sk_live_Oo55' },
  ],
  ['/shop/payments', 'STRIPE_WEBHOOK_SECRET', true, '', { staging: 'whsec_Pp66', production: 'whsec_Qq77' }],
  ['/shop/payments', 'PAYPAL_CLIENT_ID', false, 'Public client id', { base: 'AbC-paypal-client' }],
  ['/ops', 'GRAFANA_ADMIN_PASSWORD', true, 'Grafana admin', { base: 'graf-Rr88', production: 'graf-prod-Ss99' }],
  ['/ops', 'PAGERDUTY_KEY', true, 'Incident routing', { production: 'pd-Tt00' }],
  ['/ops', 'BACKUP_S3_KEY', true, 'Off-site backups', { base: 's3-Uu11' }],
  ['/ops', 'ALERT_EMAIL', false, 'Who gets paged by mail', { base: 'ops@example.com' }],
];
const existing = new Set((await v.read('ListStoredSecrets', { recursive: true })).secrets.map((s) => s.key));
for (const [path, name, secret, description, values] of SECRETS) {
  const key = path === '/' ? `/${name}` : `${path}/${name}`;
  if (existing.has(key)) continue;
  const envs = Object.keys(values);
  const first = envs[0];
  const made = await v.write('CreateSecret', { path, name, env: first, value: values[first], is_secret: secret, description });
  for (const env of envs.slice(1)) {
    const r = await v.write('SetSecrets', { env, changes: [{ path, name, value: values[env] }], comment: 'seed' });
    if (r.status === 'pending') console.log(`${name} waits in ${env}: it is protected already (seed a fresh Core)`);
  }
}
// one server's own value
await v
  .write('SetSecrets', { target: { type: 'Server', id: server.id }, changes: [{ path: '/', name: 'LOG_LEVEL', value: 'warn' }] })
  .catch((e) => console.log('override', e.message));
// rotation on one, so its page says so
const stripe = (await v.read('GetSecret', { path: '/shop/payments', name: 'STRIPE_WEBHOOK_SECRET' })).id;
await v.write('UpdateSecretSettings', {
  id: stripe,
  generator: { kind: 'base64url', length: 40 },
  rotation: { schedule: 'every 90 days', envs: ['staging'], then: 'notice' },
});

// ---------------------------------------------------------------- two apps that use them
const compose = (svc) => `services:\n  ${svc}:\n    image: busybox:1.37\n    command: ["sh", "-c", "sleep 100000"]\n    env_file: .env\n`;
const apps = [
  [
    `${P}shop`,
    'web',
    'staging',
    '/shop',
    "DB_PASSWORD=${{ secrets.DB_PASSWORD }}\nSESSION_SECRET=${{ secrets.SESSION_SECRET }}\nSTRIPE_KEY=${{ secrets['/shop/payments/STRIPE_KEY'] }}\nLOG_LEVEL=${{ secrets.LOG_LEVEL }}\n",
  ],
  [
    `${P}ops`,
    'grafana',
    '',
    '/ops',
    'GF_SECURITY_ADMIN_PASSWORD=${{ secrets.GRAFANA_ADMIN_PASSWORD }}\nBACKUP_KEY=${{ secrets.BACKUP_S3_KEY }}\n',
  ],
];
const ids = [];
for (const [name, svc, env, path, environment] of apps) {
  const s =
    (await v.read('GetApp', { app: name }).catch(() => null)) ??
    (await v.write('CreateApp', {
      name,
      description: `${svc}, reading its secrets from ${path}`,
      config: { server_id: server.id, compose: compose(svc), environment, secret_environment: env, secret_path: path },
    }));
  ids.push(s.id);
  if (!s.info?.deployed_project_name) {
    const u = await v.run('DeployApp', { app: s.id });
    if (!u.success)
      console.log(
        'deploy',
        name,
        'failed:',
        u.logs
          ?.map((l) => l.stderr)
          .filter(Boolean)
          .join(' | ')
          .slice(0, 400),
      );
  }
}

// ---------------------------------------------------------------- a snapshot, a change since deploy, a change that waits
const snaps = await v.read('ListSecretSnapshots', { env: 'staging' });
if (!snaps.length) await v.write('CreateSecretSnapshot', { env: 'staging', label: 'Before the session key rotation' });
await new Promise((r) => setTimeout(r, 1100));
await v.write('SetSecrets', {
  env: 'staging',
  changes: [{ path: '/shop', name: 'SESSION_SECRET', value: `sess-stg-new-${Date.now()}` }],
  comment: 'New session key',
});
await v.write('UpdateSecretEnvironment', { env: 'production', protected: true });
// the change that waits is someone else's than the admin's, so the admin may approve it (nobody approves their own)
if (!(await v.read('ListUsers')).some((u) => u.username === `${P}keeper`)) {
  const k = await v.write('CreateLocalUser', { username: `${P}keeper`, password: 'keeper-pw-1234567' });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: k.id }, pattern: 'production:/**', level: 'Manage' });
}
const keeper = await vigil(CORE, `${P}keeper`, 'keeper-pw-1234567');
const waiting = await v.read('ListSecretChanges', { env: 'production', status: 'pending' });
if (!waiting.length)
  await keeper.write('SetSecrets', {
    env: 'production',
    changes: [{ path: '/shop/payments', name: 'STRIPE_KEY', value: 'sk_live_new_Vv22' }],
    comment: 'The new live key from the payment provider',
  });

// ---------------------------------------------------------------- a member with Use only (the default grant)
const users = await v.read('ListUsers');
if (!users.some((u) => u.username === `${P}member`))
  await v.write('CreateLocalUser', { username: `${P}member`, password: 'member-pw-1234567' });

console.log(JSON.stringify({ server: server.id, apps: ids, changed: await v.read('ListResourcesWithChangedSecrets') }));
