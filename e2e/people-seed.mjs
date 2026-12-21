// A Core seeded for a sweep of every page: run after e2e/secrets-seed.mjs on the same fresh Core. Adds a server
// that is away, four more apps on the dind (one whose compose holds a credential: a leak finding), a blueprint from a git
// host on loopback in YAML (packages/core/test/git-http.ts, never a real one), five people (an auditor by a role, one
// deactivated, one locked by failed sign-ins, one invited, a member), two groups, the security policy (two-step for
// one group), two audit sinks, and sessions from two more browsers. Every name starts with the prefix.
//   DOCKER_HOST=tcp://127.0.0.1:23750 node e2e/people-seed.mjs [core] [prefix=people-] [--serve]
// --serve keeps the git host up (so the blueprint can be fetched again) until the process is stopped.
// Sign-in: admin / vigil-admin-pw; the people's password is lantern-harbor-7731.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vigil } from './api.mjs';
import { gitHost } from '../packages/core/test/git-http.ts';

const CORE = process.argv[2]?.startsWith('http') ? process.argv[2] : 'http://localhost:9900';
const P = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'people-';
const v = await vigil(CORE, 'admin', 'vigil-admin-pw');
const PW = 'lantern-harbor-7731';
const get = (t, p) => v.read(t, p).catch(() => null);
const soft = (what, f) => f().catch((e) => console.log(what, e.message.slice(0, 160)));
const servers = await v.read('ListServers');
const local = servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0];

// ---------------------------------------------------------------- a second server, away
if (!servers.some((s) => s.name === `${P}edge`))
  await v.write('CreateServer', { name: `${P}edge`, config: { address: 'ws://127.0.0.1:1', region: 'fra' } });

// ---------------------------------------------------------------- four more apps
const compose = (svc, extra = '') =>
  `services:\n  ${svc}:\n    image: busybox:1.37\n    command: ["sh", "-c", "while true; do echo ${svc} tick; sleep 30; done"]\n${extra}`;
const APPS = [
  [`${P}metrics`, 'Scrapes and keeps the numbers', compose('collector'), true],
  [
    `${P}queue`,
    'The job queue and its workers',
    compose('worker') + `  broker:\n    image: busybox:1.37\n    command: ["sh", "-c", "sleep infinity"]\n`,
    true,
  ],
  // a credential in the compose text: the leak scan's finding on save
  [
    `${P}backup`,
    'Nightly copies to object storage',
    compose(
      'rclone',
      `    environment:\n      AWS_ACCESS_KEY_ID: AKIAIOSFODNN7EXAMPLE\n      AWS_SECRET_ACCESS_KEY: wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\n`,
    ),
    false,
  ],
  [`${P}docs`, 'The handbook site', compose('site'), false],
];
for (const [name, description, compose, deploy] of APPS) {
  const s =
    (await get('GetApp', { app: name })) ??
    (await v.write('CreateApp', { name, description, tags: deploy ? ['production'] : [], config: { server_id: local.id, compose } }));
  if (deploy && s.info?.state !== 'running') console.log('deploy', name, (await v.run('DeployApp', { app: s.id })).success);
}

// ---------------------------------------------------------------- a blueprint from git, in YAML
const host = await gitHost(Number(process.env.FUX_GIT_PORT ?? 9905));
const work = mkdtempSync(join(tmpdir(), `${P}git-work-`));
const git = (...args) =>
  execFileSync('git', ['-c', 'credential.helper=', ...args], {
    cwd: work,
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Mira Lane',
      GIT_AUTHOR_EMAIL: 'mira@example.invalid',
      GIT_COMMITTER_NAME: 'Mira Lane',
      GIT_COMMITTER_EMAIL: 'mira@example.invalid',
    },
  });
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(host.root, 'ops/fleet.git')]);
git('clone', '-q', join(host.root, 'ops/fleet.git'), '.');
mkdirSync(join(work, 'vigil'), { recursive: true });
writeFileSync(
  join(work, 'vigil/apps.yaml'),
  `kind: App\nname: ${P}metrics\ndescription: Scrapes and keeps the numbers\ntags: [production]\nconfig:\n  server: ${local.name}\n  compose: |\n${compose(
    'collector',
  )
    .split('\n')
    .map((l) => (l ? `    ${l}` : l))
    .join('\n')}---\nkind: App\nname: ${P}status\nconfig:\n  server: ${local.name}\n  compose: |\n${compose('status')
    .split('\n')
    .map((l) => (l ? `    ${l}` : l))
    .join('\n')}`,
);
writeFileSync(
  join(work, 'vigil/workflows.yaml'),
  `kind: Workflow\nname: ${P}nightly\nconfig:\n  schedules:\n    - { format: English, schedule: every day at 03:00 }\n  steps:\n    - { name: Back up, call: DeployApp, params: { app: ${P}backup } }\n`,
);
git('add', '-A');
git('commit', '-q', '-m', 'The fleet, as YAML');
git('push', '-q', 'origin', 'HEAD:main');
const blueprint =
  (await get('GetBlueprint', { blueprint: `${P}fleet` })) ??
  (await v.write('CreateBlueprint', {
    name: `${P}fleet`,
    description: 'The fleet from the ops repository',
    config: { git_provider: `127.0.0.1:${host.port}`, git_https: false, repo: 'ops/fleet', branch: 'main', paths: ['vigil'] },
  }));
await soft('refresh blueprint', () => v.write('RefreshBlueprintPlan', { blueprint: blueprint.id }));

// ---------------------------------------------------------------- people, groups, a role
const users = await v.read('ListUsers');
const person = async (name) =>
  users.find((u) => u.username === name) ?? (await v.write('CreateLocalUser', { username: name, password: PW }));
const ada = await person(`${P}ada`); // the auditor
const ben = await person(`${P}ben`); // a member of platform
const cleo = await person(`${P}cleo`); // deactivated
const dan = await person(`${P}dan`); // locked
const groups = await v.read('ListUserGroups');
const group = async (name) => groups.find((g) => g.name === name) ?? (await v.write('CreateUserGroup', { name }));
const platform = await group(`${P}platform`);
const support = await group(`${P}support`);
for (const [g, u] of [
  [platform, ben],
  [platform, ada],
  [support, cleo],
])
  await soft('group', () => v.write('AddUserToUserGroup', { user_group: g.id, user: u.id }));
await soft('base', () => v.write('UpdateUserCreateRights', { user: ben.id, enabled: true }));
const roles = await v.read('ListRoles');
const auditors =
  roles.find((r) => r.name === 'Auditors') ??
  (await v.write('CreateRole', {
    name: 'Auditors',
    description: 'Reads the audit log and every resource',
    all: { Server: { level: 'View', specific: [] }, App: { level: 'View', specific: ['Logs'] } },
    capabilities: ['audit.read'],
  }));
await soft('bind', () => v.write('BindRole', { role: auditors.id, user_target: { type: 'User', id: ada.id } }));
const deployers =
  roles.find((r) => r.name === 'Deployers') ??
  (await v.write('CreateRole', {
    name: 'Deployers',
    description: 'Deploys the shop',
    all: { App: { level: 'Operate', specific: ['Logs'] } },
  }));
await soft('bind', () => v.write('BindRole', { role: deployers.id, user_target: { type: 'UserGroup', id: platform.id } }));
await soft('invite', () => v.write('CreateInvitation', { username: `${P}eve`, email: 'eve@example.com', groups: [support.id] }));
await soft('deactivate', () => v.write('DeactivateUser', { user: cleo.id, reason: 'Left the company' }));

// ---------------------------------------------------------------- the policy: two-step for platform, lockout after 5
const pol = (await v.read('GetSecurityPolicy')).policy;
await soft('policy', () =>
  v.write('UpdateSecurityPolicy', {
    policy: {
      two_step: { ...pol.two_step, required: 'groups', groups: [platform.id], grace_days: 7 },
      lockout: { ...pol.lockout, attempts: 5 },
    },
  }),
);
// a locked account: wrong passwords until the lockout
for (let i = 0; i < 6; i++)
  await fetch(`${CORE}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: CORE },
    body: JSON.stringify({ username: dan.username, password: 'not-the-password' }),
  });

// ---------------------------------------------------------------- audit sinks, sessions
const sinks = await v.read('ListAuditSinks').catch(() => []);
const sinkList = Array.isArray(sinks) ? sinks : (sinks.sinks ?? []);
if (!sinkList.some((s) => s.name === 'SIEM'))
  await soft('sink', () => v.write('CreateAuditSink', { name: 'SIEM', kind: 'syslog', host: '127.0.0.1', port: 9906 }));
if (!sinkList.some((s) => s.name === 'Compliance archive'))
  await soft('sink', () =>
    v.write('CreateAuditSink', { name: 'Compliance archive', kind: 'webhook', url: 'http://127.0.0.1:9907/vigil-audit' }),
  );
const login = (username, password, ua) =>
  fetch(`${CORE}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: CORE, 'user-agent': ua },
    body: JSON.stringify({ username, password }),
  });
await login(
  'admin',
  'vigil-admin-pw',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
);
await login('admin', 'vigil-admin-pw', 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0');
await login(
  ben.username,
  PW,
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
);
await login(
  ada.username,
  PW,
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
);

console.log('seeded', P, { blueprint: blueprint.id, apps: (await v.read('ListApps')).length, users: (await v.read('ListUsers')).length });
rmSync(work, { recursive: true, force: true });
if (!process.argv.includes('--serve')) {
  await host.close?.();
  process.exit(0);
}
console.log('git host on', host.port);
