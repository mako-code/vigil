/**
 * The compose-shaped sources' pure parts (import/found.ts, folders.ts, portainer.ts, arcane.ts): git addresses,
 * layered environments as secrets, the plan's rows and choices, folders matched to the projects that run from them,
 * a container's ports and mounts as compose lines. No Core, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPortainer } from '../src/import/portainer.ts';
import { sourceAddress } from '../src/import/source-http.ts';
import { startFakePortainer } from './fake-portainer.ts';
import { IMPORT_WARNINGS, IMPORT_DETAILS } from '@vigil/shared';
import {
  appOfFound,
  branchOf,
  durationSeconds,
  envLines,
  envOfFiles,
  gitOf,
  pathParts,
  planFound,
  pollIntervalOf,
  sharedFolder,
  type Found,
} from '../src/import/found.ts';
import { foundOfFolders, projectName } from '../src/import/folders.ts';
import { portLines, volumeLines } from '../src/import/portainer.ts';
import { isV3 } from '../src/import/arcane.ts';
import type { VigilView } from '../src/import/komodo-plan.ts';

const view = (o: Partial<VigilView> = {}): VigilView => ({
  names: { Server: new Set(), App: new Set(), Build: new Set(), Workflow: new Set(), Blueprint: new Set(), NotificationChannel: new Set() },
  servers: [],
  apps: [],
  git: new Set(),
  registries: new Set(),
  tags: new Map(),
  machines: new Set(),
  secrets: new Set(),
  imported: new Map(),
  ...o,
});

test('git addresses: https, http, ssh and scp forms; userinfo dropped; refs/heads/ taken off', () => {
  assert.deepEqual(gitOf('https://github.com/acme/blog.git'), { provider: 'github.com', https: true, repo: 'acme/blog' });
  assert.deepEqual(gitOf('http://git.lan:3000/team/app'), { provider: 'git.lan:3000', https: false, repo: 'team/app' });
  assert.deepEqual(gitOf('https://user:ghp_FAKE@github.com/acme/x.git'), { provider: 'github.com', https: true, repo: 'acme/x' });
  assert.deepEqual(gitOf('git@gitlab.com:group/sub/repo.git'), { provider: 'gitlab.com', https: true, repo: 'group/sub/repo' });
  assert.equal(gitOf('not a url'), undefined);
  assert.equal(branchOf('refs/heads/release/1.0'), 'release/1.0');
  assert.equal(branchOf(''), 'main');
  assert.deepEqual(pathParts('./deploy/compose.yaml'), { directory: 'deploy', file: 'compose.yaml' });
  assert.deepEqual(pathParts(''), { directory: '', file: 'compose.yaml' });
});

test("a source's polling interval: Go durations in seconds; Check for new commits at least a minute, at most a day", () => {
  assert.equal(durationSeconds('5m'), 300);
  assert.equal(durationSeconds('1h30m'), 5400);
  assert.equal(durationSeconds('90s'), 90);
  assert.equal(durationSeconds('1.5h'), 5400);
  assert.equal(durationSeconds('500ms'), 1);
  for (const x of ['', '5', 'five minutes', '5x', '-5m', ' ']) assert.equal(durationSeconds(x), 0, x);
  assert.deepEqual([pollIntervalOf(10), pollIntervalOf(300), pollIntervalOf(200_000)], [60, 300, 86_400]);
  // an app from a polled repository keeps the interval, turned off until the hand-over
  const f: Found = { version: '1', admin: true, servers: [], apps: [], shared: [], accounts: [], people: 0, teams: 0, notes: [] };
  const a = {
    id: '2',
    kind: 'Stack',
    name: 'blog',
    server: '',
    project: 'blog',
    source: 'git' as const,
    git: { provider: 'github.com', https: true, repo: 'acme/blog', branch: 'main', directory: '', files: ['compose.yaml'], poll_s: 300 },
    env: [],
    hand_over: true,
    warnings: [],
  };
  const r = { server: () => undefined, shared: () => undefined, account: () => undefined };
  assert.deepEqual(appOfFound(f, a, r).config.deploy_on, { poll: false, poll_interval_s: 300 });
  assert.equal(appOfFound(f, { ...a, git: { ...a.git, poll_s: undefined } }, r).config.deploy_on, undefined);
});

test('environments: layers (a later key wins), quotes off; shared keys named in their folder unless the app sets them', () => {
  assert.deepEqual(envOfFiles(['A=1\nB="two"\n# c\n', 'A=3\nC=\n']).env, [
    { key: 'A', value: '3' },
    { key: 'B', value: 'two' },
    { key: 'C', value: '' },
  ]);
  const out = envLines(
    [
      { key: 'TZ', value: 'UTC' },
      { key: 'EMPTY', value: '' },
      { key: 'BIG', value: 'x'.repeat(70_000) },
    ],
    '/apps/web',
    {
      folder: '/shared/stacks',
      values: [
        { name: 'TZ', value: 'a' },
        { name: 'ORG', value: 'b' },
      ],
    },
  );
  // a value compose would cut stands in quotes; one no line holds, or nobody can tell, is left out and said
  const odd = envLines(
    [
      { key: 'NOTE', value: 'abc #def' },
      { key: 'PEM', value: 'a\nb' },
    ],
    '/apps/web',
    { folder: '/shared/stacks', values: [{ name: 'URL', value: 'x' }] },
    ['URL'],
  );
  assert.equal(odd.environment, "NOTE='${{ secrets.NOTE }}'");
  assert.deepEqual(odd.values, [{ path: '/apps/web', name: 'NOTE', value: 'abc #def' }]);
  assert.deepEqual(odd.warnings, [
    { code: 'envUnresolved', params: { name: 'URL' } },
    { code: 'envNotHeld', params: { name: 'PEM' } },
  ]);
  assert.equal(out.environment, "ORG=${{ secrets['/shared/stacks/ORG'] }}\nTZ=${{ secrets.TZ }}\nEMPTY=");
  assert.deepEqual(out.values, [{ path: '/apps/web', name: 'TZ', value: 'UTC' }]);
  assert.deepEqual(
    out.warnings.map((w) => w.code),
    ['valueTooLong'],
  );
  assert.equal(sharedFolder('stacks'), '/shared/stacks');
});

const found = (o: Partial<Found> = {}): Found => ({
  version: '1',
  admin: true,
  servers: [],
  apps: [],
  shared: [],
  accounts: [],
  people: 0,
  teams: 0,
  notes: [],
  ...o,
});

test('the plan: servers matched or made ahead or not imported; an app on its server running its project is merged by default', () => {
  const f = found({
    servers: [
      { id: '1', name: 'local', address: '', kind: 'Environment' },
      { id: '2', name: 'edge', address: 'https://10.0.0.9:9001', kind: 'Environment' },
      { id: '3', name: 'k8s', address: '', kind: 'Environment', unsupported: 'Kubernetes' },
    ],
    apps: [
      {
        id: 'a',
        kind: 'Stack',
        name: 'shop',
        server: '1',
        project: 'shop',
        source: 'vigil',
        compose: 'services: {}',
        env: [{ key: 'K', value: 'v' }],
        hand_over: false,
        warnings: [],
      },
      {
        id: 'b',
        kind: 'Stack',
        name: 'blog',
        server: '2',
        project: 'blog',
        source: 'git',
        git: { provider: 'github.com', https: true, repo: 'a/b', branch: 'main', directory: '', files: ['compose.yaml'], account: 'acc' },
        env: [],
        hand_over: true,
        warnings: [],
      },
    ],
    accounts: [{ id: 'acc', kind: 'git', domain: 'github.com', username: 'bot', https: true }],
    people: 2,
    teams: 1,
  });
  const plan = planFound(
    f,
    view({
      servers: [{ id: 'S1', name: 'local', address: '' }],
      apps: [{ id: 'A1', name: 'web', server_id: 'S1', project: 'shop' }],
      names: { ...view().names, App: new Set(['web']), Server: new Set(['local']) },
    }),
    'portainer',
  );
  const row = (id: string) => plan.rows.find((r) => r.id === id)!;
  assert.deepEqual([row('Server:1').choice, row('Server:1').target_name], ['merge', 'local']);
  assert.deepEqual([row('Server:2').choice, row('Server:2').detail?.code], ['import', 'serverAhead']);
  assert.deepEqual([row('Server:3').choice, row('Server:3').target], ['skip', 'none']);
  assert.deepEqual([row('App:a').choice, row('App:a').merge_options?.[0]?.id], ['merge', 'A1'], 'the app that runs its project is it');
  assert.ok(row('App:a').warnings.some((w) => w.code === 'valuesToSecrets'));
  assert.deepEqual([row('App:b').choice, row('App:b').server_row, row('App:b').hand_over], ['import', 'Server:2', true]);
  assert.deepEqual([row('GitAccount:acc').ask_token, row('GitAccount:acc').choice], [true, 'import']);
  assert.ok(row('People:all').warnings.some((w) => w.code === 'teamsNotImported'));
  // every code is one the UI words
  for (const r of plan.rows) {
    for (const w of r.warnings) assert.ok((IMPORT_WARNINGS as readonly string[]).includes(w.code), w.code);
    if (r.detail) assert.ok((IMPORT_DETAILS as readonly string[]).includes(r.detail.code), r.detail.code);
  }
  // planning names an account by its username; no value of the environment in the config
  const out = appOfFound(f, f.apps[1]!, {
    server: () => undefined,
    shared: () => undefined,
    account: (id) => f.accounts.find((x) => x.id === id)?.username,
  });
  assert.equal(out.config.git_account, 'bot');
  assert.ok(
    !JSON.stringify(
      appOfFound(f, f.apps[0]!, { server: () => undefined, shared: () => undefined, account: () => undefined }).config,
    ).includes('"v"'),
  );
});

test("the plan: an earlier import is done; an account Vigil has is skipped; a taken name gets the source's suffix", () => {
  const f = found({
    apps: [
      {
        id: 'a',
        kind: 'Folder',
        name: 'web',
        server: 's',
        project: 'web',
        source: 'host',
        directory: '/opt/stacks/web',
        env: [],
        hand_over: false,
        warnings: [],
      },
      { id: 'b', kind: 'Folder', name: 'api', server: 's', project: 'api', source: 'host', env: [], hand_over: false, warnings: [] },
    ],
    servers: [{ id: 's', name: 'box', address: '', kind: 'Server', vigil: { id: 'S', name: 'box' } }],
    accounts: [{ id: 'r', kind: 'registry', domain: 'ghcr.io', username: 'me', https: true }],
  });
  const plan = planFound(
    f,
    view({
      registries: new Set(['ghcr.io|me']),
      names: { ...view().names, App: new Set(['api']) },
      imported: new Map([['App:a', { type: 'App', id: 'X', name: 'web', present: true }]]),
    }),
    'imported',
  );
  const row = (id: string) => plan.rows.find((r) => r.id === id)!;
  assert.deepEqual([row('App:a').done?.id, row('App:a').choice], ['X', 'skip']);
  assert.equal(row('App:b').target_name, 'api-imported');
  assert.deepEqual([row('RegistryAccount:r').choice, row('RegistryAccount:r').warnings[0]?.code], ['skip', 'accountExists']);
  assert.ok(!plan.rows.some((r) => r.group === 'servers'), "the folder's server is Vigil's: no row");
});

test("a value never shadows a secret it did not make (its folder moves); a text naming one of Vigil's is skip-only", () => {
  const f = found({
    servers: [{ id: 's', name: 'box', address: '', kind: 'Server', vigil: { id: 'S', name: 'box' } }],
    apps: [
      {
        id: 'a',
        kind: 'Folder',
        name: 'web',
        server: 's',
        project: 'web',
        source: 'host',
        directory: '/x/web',
        env: [{ key: 'K', value: 'v' }],
        hand_over: false,
        warnings: [],
      },
      {
        id: 'b',
        kind: 'Folder',
        name: 'api',
        server: 's',
        project: 'api',
        source: 'host',
        directory: '/x/api',
        env: [{ key: 'T', value: "${{ secrets['/ADMIN'] }}" }],
        hand_over: false,
        warnings: [],
      },
    ],
  });
  const plan = planFound(f, view({ foreign: new Set(['/apps/web/K']), secrets: new Set(['/apps/web/K']) }), 'imported');
  const web = plan.rows.find((r) => r.id === 'App:a')!;
  assert.equal(web.folder, '/apps/web-imported');
  assert.ok(web.warnings.some((w) => w.code === 'folderTaken'));
  const api = plan.rows.find((r) => r.id === 'App:b')!;
  assert.deepEqual([api.choices, api.warnings[0]?.code], [['skip'], 'foreignReference']);
  const out = appOfFound(
    f,
    f.apps[0]!,
    { server: () => undefined, shared: () => undefined, account: () => undefined },
    { name: 'web', folder: web.folder },
  );
  assert.deepEqual([out.config.secret_path, out.secrets[0]?.path], ['/apps/web-imported', '/apps/web-imported']);
});

test('folders: a project found by its folder (exactly, or by its last parts), else named after the folder and said not to run', () => {
  const read = {
    dir: '/srv/compose',
    folders: [
      {
        name: 'web',
        compose_file: 'compose.yaml',
        files: [
          { path: 'compose.yaml', contents: 'services: {}' },
          { path: '.env', contents: 'A=1' },
          { path: 'project.env', contents: 'A=2' },
        ],
        errors: [],
      },
      {
        name: '12',
        compose_file: 'docker-compose.yml',
        files: [
          { path: 'docker-compose.yml', contents: '' },
          { path: 'stack.env', contents: 'B=1' },
        ],
        errors: [{ path: '.env', contents: 'larger than 256 KiB' }],
      },
      { name: 'My App', compose_file: 'compose.yaml', files: [], errors: [] },
    ],
    shared: [{ path: 'global.env', contents: 'TZ=UTC' }],
    errors: [],
    truncated: false,
    skipped: 1,
  };
  const f = foundOfFolders({ id: 'S', name: 'box' }, read, [
    { name: 'web', working_dir: '/srv/compose/web', running: 1, containers: 1 } as any,
    // Portainer's label says its own container's path for /data/compose/12
    { name: 'shop', working_dir: '/data/compose/12', running: 2, containers: 2 } as any,
  ]);
  const [web, shop, mine] = f.apps;
  assert.deepEqual(
    [web!.name, web!.project, web!.source, web!.directory, web!.files],
    ['web', 'web', 'host', '/srv/compose/web', ['compose.yaml']],
  );
  assert.deepEqual(web!.env, [{ key: 'A', value: '2' }], 'project.env over .env');
  assert.ok(web!.warnings.some((w) => w.code === 'envLayered'));
  assert.deepEqual([shop!.name, shop!.project], ['shop', 'shop']);
  assert.ok(shop!.warnings.some((w) => w.code === 'fileUnread'));
  assert.deepEqual([mine!.project, mine!.warnings.some((w) => w.code === 'notRunning')], ['myapp', true]);
  assert.deepEqual([f.shared[0]!.folder, f.shared[0]!.values], ['/shared/compose', [{ key: 'TZ', value: 'UTC' }]]);
  assert.equal(projectName('My.App_1'), 'myapp_1');
});

test("a container as compose: its port bindings and mounts as lines; Arcane's generations by version", () => {
  assert.equal(
    portLines({ '80/tcp': [{ HostIp: '', HostPort: '8080' }], '53/udp': [{ HostIp: '127.0.0.1', HostPort: '53' }], '9000/tcp': null }),
    '8080:80\n127.0.0.1:53:53/udp',
  );
  assert.equal(
    volumeLines([
      { Type: 'volume', Name: 'data', Destination: '/data', RW: true },
      { Type: 'bind', Source: '/srv/conf', Destination: '/conf', RW: false },
      { Type: 'tmpfs', Destination: '/tmp' },
    ]),
    'data:/data\n/srv/conf:/conf:ro',
  );
  assert.equal(isV3('3.1.1'), true);
  assert.equal(isV3('2.17.0'), false);
});

test("Portainer: a container's values are the engine's own, as they are; a stack's are what compose read from the file it wrote", async () => {
  const k = await startFakePortainer({ prefix: 'u-' });
  try {
    k.data.inspect.c0ffee01.Config.Env.push('NOTE=abc #def', 'PAD=  two', 'REF=${NOTE}', 'EQ=a=b', 'PEM=l1\nl2=\nl3');
    const stack = k.data.stacks.find((x: any) => x.Env?.length) as any;
    stack.Env = [
      { name: 'U', value: 'shop' },
      { name: 'URL', value: 'pg://${U}@db' },
      { name: 'Q', value: '"quoted"' },
      { name: 'X', value: '${NOBODY}' },
    ];
    const { found: f } = await readPortainer(sourceAddress(k.url), k.key);
    const envOf = (a: any) => Object.fromEntries(a.env.map((e: any) => [e.key, e.value]));
    const container = envOf(f.apps.find((a) => a.kind === 'Container' && a.name === 'u-redis'));
    assert.deepEqual(
      [container.NOTE, container.PAD, container.REF, container.EQ, container.PEM, container['l2']],
      ['abc #def', '  two', '${NOTE}', 'a=b', 'l1\nl2=\nl3', undefined],
    );
    const app = f.apps.find((a) => a.id === String(stack.Id))!;
    assert.deepEqual([envOf(app), app.env_unread], [{ U: 'shop', URL: 'pg://shop@db', Q: 'quoted' }, ['X']]);
  } finally {
    await k.close();
  }
});
