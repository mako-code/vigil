// Every page of the app (packages/web/src/routes.tsx), its ids read from a seeded Core, as name=/path pairs for
// e2e/call-sweep.mjs, e2e/i18n-leaks.mjs and e2e/perf-words-check.mjs, and as paths for e2e/float-check.mjs. A route whose thing the Core does not have is left out (a
// small install has no app, no sandbox). Changes nothing.
//   node e2e/seeded-routes.mjs [base=http://localhost:23990] [--paths]     prints one comma-separated list
//   import { routes } from './seeded-routes.mjs'; await routes(base)       [[name, path], …]
import { vigil } from './api.mjs';

const one = (slug) => slug.replace(/es$/, (m) => (slug === 'sandboxes' ? '' : 'e')).replace(/s$/, '');

export async function routes(base) {
  const v = await vigil(base, process.env.UX_USER ?? 'admin', process.env.UX_PASS ?? 'vigil-admin-pw');
  const all = await v.read('ListAllResources');
  const real = (t) => (all[t] ?? []).filter((r) => !r.template);
  const first = (t) => real(t).sort((a, b) => (b.state === 'Running') - (a.state === 'Running'))[0];
  const server = real('Server').find((s) => s.state === 'Ok') ?? real('Server')[0];
  const app = first('App');
  const dep = real('App').find((d) => d.info?.source === 'image' && d.state === 'Running');
  const vols = server ? await v.read('ListVolumes', { server: server.id }).catch(() => []) : [];
  const volume = vols.find((x) => !/^[0-9a-f]{64}$/.test(x.name)) ?? vols[0];
  const updates = await v.read('ListActivity', {}).catch(() => null);
  const update = (Array.isArray(updates) ? updates : (updates?.updates ?? []))[0];
  const users = await v.read('ListUsers', {}).catch(() => []);
  const user = users.find((u) => !u.admin) ?? users[0];
  const groups = await v.read('ListUserGroups', {}).catch(() => []);
  const group = groups[0];
  const out = [
    ['dashboard', '/'],
    ['apps', '/apps'],
    ['apps+pick', '/apps'],
    ['sandboxes', '/sandboxes'],
    ['builds', '/builds'],
    ['workflows', '/workflows'],
    ['workflows+pick', '/workflows'],
    ['blueprints', '/blueprints'],
    ['channels', '/alerts?tab=channels'],
    ['servers', '/servers'],
    ['servers+pick', '/servers?view=list'],
    ['swarms', '/swarms'],
    ['containers', '/containers'],
    ['containers+pick', '/containers'],
    ['schedules', '/workflows?tab=schedules'],
    ['alerts', '/alerts'],
    ['events', '/activity?tab=events'],
    ['activity', '/activity'],
    ['updates+pick', '/activity'],
    ['terminals', '/terminals'],
    ['diagnostics', '/settings/diagnostics'],
    ['settings', '/settings'],
    ['settings-users', '/settings/users'],
    ['settings-groups', '/settings/groups'],
    ['settings-security', '/settings/security'],
    ['secrets', '/secrets'],
    ['settings-providers', '/settings/providers'],
    ['settings-tags', '/settings/tags'],
    ['settings-onboarding', '/settings/onboarding'],
    ['settings-backups', '/settings/backups'],
    ['settings-github', '/settings/github'],
    ['settings-templates', '/settings/templates'],
    ['appearance', '/profile?tab=appearance'],
    ['profile', '/profile'],
    ['api', '/api'],
    ['not-found', '/no-such-place'],
    ...['apps', 'sandboxes', 'builds', 'workflows', 'blueprints', 'servers'].map((t) => [`${one(t)}-new`, `/${t}/new`]),
    ['channel-new', '/alerts/channels/new'],
  ];
  const add = (name, path) => out.push([name, path]);
  if (app) {
    add('app', `/apps/${app.id}`);
    const svc = app.info?.services?.[0];
    if (svc) add('service', `/apps/${app.id}/services/${encodeURIComponent(typeof svc === 'string' ? svc : (svc.service ?? svc.name))}`);
  }
  if (dep) add('image-app', `/apps/${dep.id}`);
  if (server) {
    add('server', `/servers/${server.id}`);
    add('terminal', `/terminals/server?server=${server.id}`);
    if (volume) add('volume', `/volumes/${server.id}/${encodeURIComponent(volume.name)}`);
  }
  for (const [t, slug] of [
    ['Sandbox', 'sandboxes'],
    ['Build', 'builds'],
    ['Workflow', 'workflows'],
    ['Blueprint', 'blueprints'],
    ['Swarm', 'swarms'],
  ]) {
    const r = first(t);
    if (r) add(one(slug), `/${slug}/${r.id}`);
  }
  const channel = first('NotificationChannel');
  if (channel) add('notification-channel', `/alerts/channels/${channel.id}`);
  if (update) add('update', `/activity/${update.id}`);
  if (user) add('settings-user', `/settings/users/${user.id}`);
  if (group) add('settings-group', `/settings/groups/${group.id}`);
  // a secret's page and an environment's (the Secrets place)
  const stored = (await v.read('ListStoredSecrets', { recursive: true }).catch(() => null))?.secrets ?? [];
  const secret = stored.find((x) => x.is_secret && Object.keys(x.values).length > 1) ?? stored[0];
  if (secret) add('secret', `/secrets/s/${secret.id}`);
  const envs = (await v.read('ListSecretEnvironments').catch(() => null))?.environments ?? [];
  const env = envs.find((e) => e.protected) ?? envs.find((e) => !e.base) ?? envs[0];
  if (env) add('secret-env', `/secrets/e/${env.slug}`);
  return out;
}

if (import.meta.main) {
  const base = process.argv[2]?.startsWith('http') ? process.argv[2] : 'http://localhost:23990';
  const r = await routes(base);
  console.log(process.argv.includes('--paths') ? [...new Set(r.map(([, p]) => p))].join(' ') : r.map(([n, p]) => `${n}=${p}`).join(','));
}
