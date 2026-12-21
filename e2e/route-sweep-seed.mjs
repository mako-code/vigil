// What e2e/route-sweep.mjs opens: a thing behind every `:id` of the route table, all named with one prefix (rs-), and
// the table from a route pattern to the paths that open it. Idempotent: a second run makes nothing new.
//   seed(base, user, pass, P)    e2e/motion-seed.mjs and e2e/i18n-seed.mjs with the prefix (apps on the dind, workflows
//                                with runs, a channel, a volume with a backup, a server nothing answers, a blueprint),
//                                then what they do not make: a build, a sandbox (Core's msb: run Core with the stand-in,
//                                packages/core/test/fake-msb.ts), a swarm over the first server, a user and a group, a
//                                secret in a secret environment, an app under an approval policy with a request waiting
//   clean(base, user, pass, P)   removes all of it again
//   paths(base, user, pass, P)   { '<pattern>': [{ path, label }] | { why } } for every pattern that has a `:param`
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { vigil } from './api.mjs';
import { signIn } from './first-admin.mjs';

const here = import.meta.dirname;
const ASKER_PW = 'Sweep-pw-7!kq-route';
const quiet = (p) => p.catch((e) => console.log(`  (${String(e.message).slice(0, 160)})`));

async function client(base, user, pass) {
  const v = await vigil(base, user, pass);
  const all = async () => (await v.read('ListAllResources')) ?? {};
  return { v, all, find: async (type, name) => ((await all())[type] ?? []).find((r) => r.name === name) };
}

async function localServer(v) {
  const servers = await v.read('ListServers');
  return servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0];
}

export async function seed(base, user, pass, P) {
  if (!P?.trim()) throw new Error('A nonempty fixture prefix is required');
  const env = { ...process.env };
  console.log('motion-seed');
  execFileSync('node', [join(here, 'motion-seed.mjs'), base, P], { stdio: 'inherit', env });
  console.log('i18n-seed');
  execFileSync('node', [join(here, 'i18n-seed.mjs'), base, user, pass, P], { stdio: 'inherit', env });

  const { v, find } = await client(base, user, pass);
  const server = await localServer(v);
  const made = async (type, name, create, params) => (await find(type, name)) ?? (await v.write(create, { name, ...params }));

  console.log('route-sweep extras');
  await made('Build', `${P}site`, 'CreateBuild', {
    description: 'A small web image',
    config: { server_id: server.id, dockerfile: 'FROM busybox:1.37\nCMD ["sh", "-c", "echo hello; sleep 3600"]\n' },
  });
  const sb = await made('Sandbox', `${P}box`, 'CreateSandbox', {
    config: { server_id: server.id, image: 'alpine', sandbox_name: `vigil-test-${P}box`, memory_mib: 256 },
  });
  if (sb.state !== 'Running') await quiet(v.run('DeploySandbox', { sandbox: sb.id }, 60_000));
  await made('Swarm', `${P}swarm`, 'CreateSwarm', { description: 'The dind as a swarm', config: { server_ids: [server.id] } });

  // a person and a group
  const users = await v.read('ListUsers', {});
  if (!users.some((u) => u.username === `${P}asker`)) await v.write('CreateLocalUser', { username: `${P}asker`, password: ASKER_PW });
  const asker = (await v.read('ListUsers', {})).find((u) => u.username === `${P}asker`);
  const groups = await v.read('ListUserGroups', {});
  const group = groups.find((g) => g.name === `${P}approvers`) ?? (await v.write('CreateUserGroup', { name: `${P}approvers` }));
  const me = (await v.read('GetUser', {})).id;
  await quiet(v.write('AddUserToUserGroup', { user_group: group.id, user: me }));

  // a secret environment and a secret with a value in it
  const envs = (await v.read('ListSecretEnvironments')).environments;
  if (!envs.some((e) => e.slug === `${P}staging`))
    await v.write('CreateSecretEnvironment', { name: `${P}staging`, slug: `${P}staging`, protected: false });
  const stored = (await v.read('ListStoredSecrets', { recursive: true })).secrets;
  if (!stored.some((s) => s.key === '/rs/RS_TOKEN')) {
    await v.write('CreateSecret', {
      path: '/rs',
      name: 'RS_TOKEN',
      value: 'rs-not-a-real-token',
      is_secret: true,
      description: 'route sweep',
    });
    await v.write('SetSecrets', {
      env: `${P}staging`,
      changes: [{ path: '/rs', name: 'RS_TOKEN', value: 'rs-staging-token' }],
      comment: 'route sweep',
    });
  }

  // an app under an approval policy, with a deploy that waits for it
  let guarded = await find('App', `${P}guarded`);
  if (!guarded) {
    guarded = await v.write('CreateApp', {
      name: `${P}guarded`,
      config: { server_id: server.id, compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n' },
    });
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: asker.id },
      resource_target: { type: 'App', id: guarded.id },
      permission: 'Manage',
    });
    await v.write('SetApprovalPolicy', {
      target: { type: 'App', id: guarded.id },
      approver_groups: [group.id],
      required: 1,
      covers: ['deploy', 'destroy', 'config'],
    });
  }
  const pending = await v.read('ListApprovalRequests', { status: 'pending' });
  if (!pending.some((r) => r.target?.id === guarded.id)) {
    const a = await vigil(base, `${P}asker`, ASKER_PW);
    await a.write('DeployApp', { app: guarded.id, approval_comment: 'Route sweep: a request that waits' });
  }
  console.log('seeded', P);
}

export async function clean(base, user, pass, P) {
  if (!P?.trim()) throw new Error('A nonempty fixture prefix is required');
  const { v, find } = await client(base, user, pass);
  // the approval policy comes off inside a break-glass window (removing a protection waits for approval itself)
  const guarded = await find('App', `${P}guarded`);
  if (guarded) {
    await quiet(v.write('StartBreakGlass', { reason: 'removing the route sweep seed', minutes: 5, password: pass }));
    for (const r of await v.read('ListApprovalRequests', { status: 'pending' }))
      if (r.target?.id === guarded.id) await quiet(v.write('WithdrawApprovalRequest', { id: r.id }));
    await quiet(v.write('DeleteApprovalPolicy', { target: { type: 'App', id: guarded.id } }));
    await quiet(v.write('DeleteApp', { app: guarded.id }));
    await quiet(v.write('EndBreakGlass', {}));
  }
  const sb = await find('Sandbox', `${P}box`);
  if (sb) {
    await quiet(v.run('DestroySandbox', { sandbox: sb.id }, 60_000));
    await quiet(v.write('DeleteSandbox', { sandbox: sb.id }));
  }
  for (const [type, del, key] of [
    ['Build', 'DeleteBuild', 'build'],
    ['Swarm', 'DeleteSwarm', 'swarm'],
  ]) {
    const r = await find(type, `${P}${type === 'Build' ? 'site' : 'swarm'}`);
    if (r) await quiet(v.write(del, { [key]: r.id }));
  }
  for (const t of (await quiet(v.read('ListTerminals', {}))) ?? [])
    if (String(t.name).startsWith(P)) await quiet(v.write('DeleteTerminal', { target: t.target, terminal: t.name }));
  await quiet(v.write('DeleteSecret', { path: '/rs', name: 'RS_TOKEN' }));
  await quiet(v.write('DeleteSecretEnvironment', { env: `${P}staging`, confirm: `${P}staging` }));
  for (const u of await v.read('ListUsers', {}))
    if (u.username.startsWith(P)) await quiet(v.write('DeleteUser', { user: u.id, force: true }));
  for (const g of await v.read('ListUserGroups', {}))
    if (g.name.startsWith(P)) await quiet(v.write('DeleteUserGroup', { user_group: g.id }));
  console.log('i18n-seed --down');
  execFileSync('node', [join(here, 'i18n-seed.mjs'), base, user, pass, P, '--down'], { stdio: 'inherit' });
  console.log('motion-seed --clean');
  execFileSync('node', [join(here, 'motion-seed.mjs'), base, P, '--clean'], { stdio: 'inherit' });
}

/**
 * The paths that open each pattern with a `:param`, from what the seed made (or, for a pattern no row here knows, why
 * it is not opened). A pattern with several rows is opened once per row (`/terminals/:kind`: a server's shell, a
 * container's, a kept session).
 */
export async function paths(base, user, pass, P) {
  const { v, find } = await client(base, user, pass);
  const server = await localServer(v);
  const enc = encodeURIComponent;
  const id = async (type, name) => (await find(type, name))?.id;
  const out = {};
  const put = async (pattern, fn, why) => {
    try {
      const rows = await fn();
      out[pattern] = rows?.length ? rows : { why };
    } catch (e) {
      out[pattern] = { why: `${why} (${String(e.message).slice(0, 120)})` };
    }
  };
  const one = (path, label) => [{ path, label }];
  const activity = await v.read('ListActivity', {}).catch(() => []);
  const run = (Array.isArray(activity) ? activity : (activity?.updates ?? [])).find((u) => u.target?.type === 'Workflow') ?? activity[0];
  await put('/activity/:id', async () => run && one(`/activity/${run.id}`, 'a workflow run'), 'no run in Activity');
  const web = await id('App', `${P}web`);
  await put(
    '/apps/:id',
    async () =>
      web && [
        { path: `/apps/${web}`, label: 'a compose app' },
        { path: `/apps/${await id('App', `${P}ticker`)}`, label: 'an image app' },
      ],
    `no app ${P}web`,
  );
  await put('/apps/:id/services/:service', async () => web && one(`/apps/${web}/services/web`, `${P}web's service`), `no app ${P}web`);
  await put('/servers/:id', async () => one(`/servers/${server.id}`, server.name), 'no server');
  await put(
    '/sandboxes/:id',
    async () => (await id('Sandbox', `${P}box`)) && one(`/sandboxes/${await id('Sandbox', `${P}box`)}`, `${P}box`),
    `no sandbox ${P}box (does Core have msb, or the stand-in?)`,
  );
  for (const [type, slug, name] of [
    ['Build', 'builds', 'site'],
    ['Workflow', 'workflows', 'nightly'],
    ['Blueprint', 'blueprints', 'i18n-sync'],
    ['Swarm', 'swarms', 'swarm'],
  ])
    await put(
      `/${slug}/:id`,
      async () => (await id(type, `${P}${name}`)) && one(`/${slug}/${await id(type, `${P}${name}`)}`, `${P}${name}`),
      `no ${type} ${P}${name}`,
    );
  // a channel's page, under Alerts
  await put(
    '/alerts/channels/:id',
    async () =>
      (await id('NotificationChannel', `${P}hook`)) && one(`/alerts/channels/${await id('NotificationChannel', `${P}hook`)}`, `${P}hook`),
    `no channel ${P}hook`,
  );
  const secret = (await v.read('ListStoredSecrets', { recursive: true })).secrets.find((s) => s.key === '/rs/RS_TOKEN');
  await put('/secrets/s/:id', async () => secret && one(`/secrets/s/${secret.id}`, secret.key), 'no secret /rs/RS_TOKEN');
  await put('/secrets/e/:slug', async () => one(`/secrets/e/${P}staging`, `${P}staging`), '');
  const containers = await v.read('ListContainers', { server: server.id }).catch(() => []);
  const ctr = containers.find((c) => String(c.name).startsWith(`${P}web`));
  await put(
    '/containers/:server/:container',
    async () => ctr && one(`/containers/${server.id}/${enc(ctr.name)}`, ctr.name),
    `no container of ${P}web on ${server.name}`,
  );
  const volume = `${P}i18n-data`;
  await put('/volumes/:server/:volume', async () => one(`/volumes/${server.id}/${enc(volume)}`, volume), '');
  const backups = await v.read('ListVolumeBackups', { server: server.id, volume }).catch(() => []);
  const b = backups.map((x) => /^(local|s3):([^/]+)\/(.+)$/.exec(x.id)).find(Boolean);
  await put(
    '/volumes/:server/:volume/backups/:dest/:stamp',
    async () => b && one(`/volumes/${server.id}/${enc(b[2])}/backups/${b[1]}/${b[3]}`, `a backup of ${volume}`),
    `no backup of ${volume}`,
  );
  await put(
    '/terminals/:kind',
    async () => [
      { path: `/terminals/server?server=${server.id}&terminal=${P}term`, label: 'a shell on the server (makes the session)' },
      { path: `/terminals/session?server=${server.id}&terminal=${P}term`, label: 'that kept session' },
      ...(ctr ? [{ path: `/terminals/exec?server=${server.id}&container=${enc(ctr.name)}`, label: 'a shell in a container' }] : []),
    ],
    '',
  );
  const pending = await v.read('ListApprovalRequests', { status: 'pending' }).catch(() => []);
  const req = pending.find((r) => r.target_name === `${P}guarded`) ?? pending[0];
  await put(
    '/approvals/:id',
    async () => req && one(`/approvals/${req.id}`, `the request on ${req.target_name}`),
    `no pending approval request on ${P}guarded`,
  );
  const asker = (await v.read('ListUsers', {})).find((u) => u.username === `${P}asker`);
  await put('/settings/users/:id', async () => asker && one(`/settings/users/${asker.id}`, asker.username), `no user ${P}asker`);
  const group = (await v.read('ListUserGroups', {})).find((g) => g.name === `${P}approvers`);
  await put('/settings/groups/:id', async () => group && one(`/settings/groups/${group.id}`, group.name), `no group ${P}approvers`);
  return out;
}

/** paths for patterns without params that are worth a second look (a query that swaps the page) */
export const VARIANTS = {
  '/apps/new': [{ path: '/apps/new?from=image', label: 'one image (?from=image)' }],
};

export { signIn };
