/**
 * A stand-in for Komodo's API (Komodo 2.3.x, the shapes of komodo_client's entities: `_id` as `{ "$oid": … }`, enums
 * as `{ type, params }`), for the importer's tests: no network, no real Komodo. `POST /read/<Request>` and
 * `POST /write/<Request>` with the params as the body, the key in X-Api-Key / X-Api-Secret, as Komodo answers them.
 *
 *   const k = await startFakeKomodo({ prefix: 'imp-x-' })     // http on loopback; { tls } for a self-signed https one
 *   k.url, k.key, k.secret, k.writes (every write call with its params), k.close()
 *
 * `admin: false` answers as Komodo does for a key that is not an admin's: secret variables masked with #, the
 * accounts and users refused. `mode: 'huge'` answers ListFullStacks with more than 16 MB; `'slow'` never answers it.
 */
import { createServer as httpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';

const oid = (n: number) => ({ $oid: `6650a1b2c3d4e5f6a7b8${n.toString(16).padStart(4, '0')}` });
const idOf = (r: { _id: { $oid: string } }) => r._id.$oid;

export interface FakeKomodoOptions {
  /** names the test's own things (the compose project on the dind) */
  prefix?: string;
  admin?: boolean;
  mode?: 'normal' | 'huge' | 'slow';
  tls?: { key: string; cert: string };
  /** the Komodo server the stacks run on is named this (a Vigil server of the same name is matched) */
  serverName?: string;
  /** this many extra stacks (paging, the count bound) */
  extraStacks?: number;
}

/** Komodo's resources, as its ListFull* calls answer them. */
export function komodoData(o: FakeKomodoOptions = {}) {
  const P = o.prefix ?? 'imp-';
  const tag = { _id: oid(1), name: 'prod', owner: 'admin' };
  const server = {
    _id: oid(2),
    name: o.serverName ?? 'edge-1',
    description: 'The edge box',
    template: false,
    tags: [idOf(tag)],
    info: {},
    config: {
      address: 'https://10.0.4.21:8120',
      insecure_tls: true,
      external_address: 'edge-1.example.net',
      region: 'eu-central',
      enabled: true,
      auto_rotate_keys: true,
      passkey: '',
      stats_monitoring: true,
      send_unreachable_alerts: true,
      cpu_warning: 90,
      cpu_critical: 99,
      maintenance_windows: [],
    },
    base_permission: { level: 'None', specific: [] },
    updated_at: 1764000000000,
  };
  const s = idOf(server);
  const builderServer = {
    _id: oid(10),
    name: 'local-builder',
    description: '',
    tags: [],
    info: {},
    config: { type: 'Server', params: { server_ids: [s] } },
  };
  const builderAws = {
    _id: oid(11),
    name: 'AWS builder',
    description: 'Spot builders',
    tags: [],
    info: {},
    config: {
      type: 'Aws',
      params: {
        region: 'eu-central-1',
        instance_type: 'c5.2xlarge',
        volume_gb: 40,
        port: 8120,
        use_https: true,
        ami_id: 'ami-0abc123',
        subnet_id: 'subnet-0a1b',
        key_pair_name: 'builders',
        assign_public_ip: true,
        use_public_ip: false,
        security_group_ids: ['sg-0123'],
        user_data: '',
        periphery_public_key: '',
        insecure_tls: false,
        git_providers: [],
        image_registries: [],
      },
    },
  };
  const builderUrl = {
    _id: oid(12),
    name: 'url-builder',
    description: '',
    tags: [],
    info: {},
    config: { type: 'Url', params: { address: 'https://builder.lan:8120', periphery_public_key: '', insecure_tls: true } },
  };
  const build = {
    _id: oid(20),
    name: 'api',
    description: 'The API image',
    tags: [idOf(tag)],
    info: {},
    config: {
      builder_id: idOf(builderServer),
      version: { major: 1, minor: 4, patch: 2 },
      auto_increment_version: true,
      image_name: 'acme/api',
      image_tag: '',
      include_latest_tag: true,
      include_version_tags: true,
      include_commit_tag: true,
      links: [],
      linked_repo: '',
      git_provider: 'github.com',
      git_https: true,
      git_account: 'acme-bot',
      repo: 'acme/api',
      branch: 'main',
      commit: '',
      webhook_enabled: true,
      webhook_secret: 'komodo-webhook-secret-build',
      files_on_host: false,
      build_path: '.',
      dockerfile_path: 'Dockerfile',
      image_registry: [{ domain: 'ghcr.io', account: 'acme-bot', organization: 'acme' }],
      skip_secret_interp: false,
      use_buildx: false,
      extra_args: [],
      pre_build: { path: '', command: '' },
      dockerfile: '',
      build_args: 'NODE_ENV=production\nAPI_URL=[[API_URL]]',
      secret_args: 'NPM_TOKEN=npm_FAKEbuildSecret0123456789',
      labels: '',
    },
  };
  const awsBuild = {
    ...build,
    _id: oid(21),
    name: 'worker',
    description: '',
    tags: [],
    config: {
      ...build.config,
      builder_id: idOf(builderAws),
      image_name: 'acme/worker',
      repo: 'acme/worker',
      secret_args: '',
      build_args: '',
    },
  };
  const shop = {
    _id: oid(30),
    name: `${P}shop`,
    description: 'The shop',
    template: false,
    tags: [idOf(tag)],
    info: { deployed_project_name: `${P}shop`, deployed_hash: null, latest_hash: null, missing_files: [], latest_services: [] },
    config: {
      server_id: s,
      swarm_id: '',
      links: [],
      project_name: '',
      auto_pull: true,
      run_build: false,
      poll_for_updates: true,
      auto_update: true,
      auto_update_all_services: false,
      auto_update_skip_services: [],
      destroy_before_deploy: false,
      skip_secret_interp: false,
      linked_repo: '',
      git_provider: 'github.com',
      git_https: true,
      git_account: '',
      repo: '',
      branch: 'main',
      commit: '',
      clone_path: '',
      reclone: false,
      webhook_enabled: true,
      webhook_secret: 'komodo-webhook-secret-stack',
      webhook_force_deploy: false,
      files_on_host: false,
      run_directory: '',
      file_paths: [],
      env_file_path: '.env',
      additional_env_files: [],
      config_files: [],
      send_alerts: true,
      registry_provider: '',
      registry_account: '',
      pre_deploy: { path: '', command: '' },
      post_deploy: { path: '', command: 'echo deployed' },
      extra_args: [],
      build_extra_args: [],
      compose_cmd_wrapper: '',
      compose_cmd_wrapper_include: [],
      ignore_services: [],
      file_contents:
        'services:\n  web:\n    image: busybox:1.37\n    command: sh -c "sleep 3600"\n    environment:\n      DB_PASSWORD: "[[DB_PASSWORD]]"\n    env_file: .env\n',
      environment:
        '# the shop\nAPI_TOKEN=tok_live_FAKE51abcdefghijklmnop\nTZ=Europe/Berlin\nDATABASE_URL=postgres://shop:[[DB_PASSWORD]]@db:5432/shop\nEMPTY=\n',
    },
  };
  const blog = {
    _id: oid(31),
    name: 'blog',
    description: '',
    tags: [],
    info: {
      remote_contents: [
        {
          path: 'deploy/compose.yaml',
          contents: 'services:\n  ghost:\n    image: ghost:5\n    environment:\n      mail__options__auth__pass: [[SMTP_PASSWORD]]\n',
        },
      ],
    },
    config: {
      ...shop.config,
      project_name: 'blog',
      poll_for_updates: false,
      auto_update: false,
      git_account: 'acme-bot',
      repo: 'acme/blog',
      branch: 'main',
      run_directory: 'deploy',
      file_paths: ['compose.yaml'],
      file_contents: '',
      environment: 'GHOST_URL=https://blog.acme.test',
    },
  };
  const media = {
    _id: oid(32),
    name: 'media',
    description: '',
    tags: [],
    info: {},
    config: {
      ...shop.config,
      project_name: 'media',
      files_on_host: true,
      run_directory: '/srv/media',
      file_paths: ['compose.yaml', 'compose.override.yaml'],
      file_contents: '',
      environment: '',
      auto_update: false,
    },
  };
  const swarmed = {
    _id: oid(33),
    name: 'swarmed',
    description: '',
    tags: [],
    info: {},
    config: { ...shop.config, server_id: '', swarm_id: oid(99).$oid, project_name: 'swarmed', environment: '', auto_update: false },
  };
  const extra = Array.from({ length: o.extraStacks ?? 0 }, (_, i) => ({
    _id: oid(1000 + i),
    name: `bulk-${i}`,
    description: '',
    tags: [],
    info: {},
    config: { ...shop.config, project_name: `bulk-${i}`, environment: '', auto_update: false },
  }));
  const redis = {
    _id: oid(40),
    name: 'redis-cache',
    description: '',
    tags: [],
    info: {},
    config: {
      server_id: s,
      swarm_id: '',
      custom_name: '',
      image: { type: 'Image', params: { image: 'redis:7.4' } },
      image_registry_account: '',
      skip_secret_interp: false,
      redeploy_on_build: false,
      poll_for_updates: true,
      auto_update: false,
      send_alerts: true,
      links: [],
      network: 'host',
      restart: 'unless-stopped',
      command: '',
      replicas: 1,
      termination_signal: 'SIGTERM',
      termination_timeout: 10,
      extra_args: [],
      term_signal_labels: '',
      ports: '6379:6379',
      volumes: 'redis-data:/data',
      environment: 'REDIS_PASSWORD=hunter2-FAKE-redis',
      labels: 'traefik.enable=false',
    },
  };
  const apiDep = {
    _id: oid(41),
    name: 'api',
    description: '',
    tags: [],
    info: {},
    config: {
      ...redis.config,
      image: { type: 'Build', params: { build_id: idOf(build), version: { major: 0, minor: 0, patch: 0 } } },
      network: 'bridge',
      ports: '8080:8080',
      volumes: '',
      environment: 'API_SECRET=[[DB_PASSWORD]]',
      labels: '',
      redeploy_on_build: true,
    },
  };
  const repo = {
    _id: oid(50),
    name: 'scripts',
    description: '',
    tags: [],
    info: {},
    config: {
      server_id: s,
      builder_id: '',
      git_provider: 'github.com',
      git_https: true,
      git_account: 'acme-bot',
      repo: 'acme/scripts',
      branch: 'main',
      commit: '',
      path: '',
      webhook_enabled: true,
      webhook_secret: 'komodo-webhook-secret-repo',
      on_clone: { path: '', command: './setup.sh' },
      on_pull: { path: '', command: './install.sh' },
      links: [],
      environment: 'BACKUP_KEY=FAKEbackupkey0123',
      env_file_path: '.env',
      skip_secret_interp: false,
    },
  };
  const ex = (type: string, params: object, enabled = true) => ({ execution: { type, params }, enabled });
  const nightly = {
    _id: oid(60),
    name: 'nightly',
    description: 'Build, deploy, tidy',
    tags: [],
    info: {},
    config: {
      stages: [
        { name: 'Build', enabled: true, executions: [ex('RunBuild', { build: 'api' })] },
        {
          name: 'Deploy',
          enabled: true,
          executions: [ex('DeployStack', { stack: shop.name, services: [] }), ex('Deploy', { deployment: idOf(redis) })],
        },
        { name: 'Tidy', enabled: true, executions: [ex('PruneImages', { server: server.name }), ex('PauseStack', { stack: shop.name })] },
        { name: 'All shops', enabled: true, executions: [ex('BatchDeployStackIfChanged', { pattern: 'shop*' })] },
        { name: 'Wait', enabled: false, executions: [ex('Sleep', { duration_ms: 5000 }), ex('None', {})] },
      ],
      schedule_format: 'Cron',
      schedule: '0 0 3 * * *',
      schedule_enabled: true,
      schedule_timezone: 'Europe/Berlin',
      schedule_alert: true,
      failure_alert: true,
      webhook_enabled: true,
      webhook_secret: '',
    },
  };
  const cleanup = {
    _id: oid(70),
    name: 'cleanup',
    description: '',
    tags: [],
    info: {},
    config: {
      run_at_startup: false,
      schedule_format: 'English',
      schedule: 'Every day at 04:00',
      schedule_enabled: true,
      schedule_timezone: '',
      schedule_alert: false,
      failure_alert: true,
      webhook_enabled: true,
      webhook_secret: '',
      reload_deno_deps: false,
      file_contents:
        "const servers = await komodo.read('ListServers', {});\nfor (const s of servers) await komodo.execute('PruneImages', { server: s.id });\n",
      arguments_format: 'KeyValue',
      arguments: 'DRY_RUN=true',
    },
  };
  const gitops = {
    _id: oid(80),
    name: 'gitops',
    description: '',
    tags: [],
    info: {},
    config: {
      linked_repo: '',
      git_provider: 'github.com',
      git_https: true,
      repo: 'acme/infra',
      branch: 'main',
      commit: '',
      git_account: 'acme-bot',
      webhook_enabled: true,
      webhook_secret: '',
      files_on_host: false,
      resource_path: ['komodo'],
      managed: true,
      delete: true,
      include_resources: true,
      match_tags: ['prod'],
      include_variables: true,
      include_user_groups: false,
      pending_alert: true,
      file_contents: '',
    },
  };
  const slack = {
    _id: oid(90),
    name: 'ops-slack',
    description: '',
    tags: [],
    info: {},
    config: {
      enabled: true,
      endpoint: { type: 'Slack', params: { url: 'https://hooks.slack.com/services/T000/B000/FAKEslackSecretXYZ' } },
      alert_types: ['ServerUnreachable', 'StackStateChange', 'RepoBuildFailed'],
      resources: [{ type: 'Stack', id: idOf(shop) }],
      except_resources: [],
      maintenance_windows: [
        {
          name: 'nights',
          description: '',
          schedule_type: 'Daily',
          day_of_week: 'Monday',
          date: '',
          hour: 2,
          minute: 0,
          duration_minutes: 60,
          timezone: 'Europe/Berlin',
          enabled: true,
        },
      ],
    },
  };
  const phone = {
    _id: oid(91),
    name: 'phone',
    description: '',
    tags: [],
    info: {},
    config: {
      enabled: true,
      endpoint: {
        type: 'Pushover',
        params: { url: 'https://api.pushover.net/1/messages.json?token=FAKEpushoverToken123&user=FAKEpushoverUser456' },
      },
      alert_types: [],
      resources: [],
      except_resources: [],
      maintenance_windows: [],
    },
  };
  const variables = [
    { name: 'DB_PASSWORD', value: 'FAKE-s3cret-db-pass', description: 'The shop database', is_secret: true },
    { name: 'API_URL', value: 'https://api.acme.test', description: '', is_secret: false },
    { name: 'SMTP_PASSWORD', value: 'FAKE-smtp-pass-xyz', description: '', is_secret: true },
  ];
  const git = [
    { _id: oid(100), domain: 'github.com', https: true, username: 'acme-bot', token: 'ghp_FAKEgit0123456789abcdefghijklmnopqr' },
  ];
  const registries = [{ _id: oid(101), domain: 'ghcr.io', username: 'acme-bot', token: 'ghp_FAKEregistry0123456789abcdefghijkl' }];
  const users = [
    {
      _id: oid(110),
      username: 'admin',
      enabled: true,
      admin: true,
      super_admin: true,
      config: { type: 'Local', data: { password: '########' } },
    },
    { _id: oid(111), username: 'ada', enabled: true, admin: false, super_admin: false, config: { type: 'Oidc', data: {} } },
    {
      _id: oid(112),
      username: 'ci-bot',
      enabled: true,
      admin: false,
      super_admin: false,
      config: { type: 'Service', data: { description: 'CI' } },
    },
  ];
  return {
    tag,
    server,
    builders: [builderServer, builderAws, builderUrl],
    builds: [build, awsBuild],
    stacks: [shop, blog, media, swarmed, ...extra],
    deployments: [redis, apiDep],
    repos: [repo],
    procedures: [nightly],
    actions: [cleanup],
    syncs: [gitops],
    alerters: [slack, phone],
    variables,
    git,
    registries,
    users,
  };
}

export interface FakeKomodo {
  url: string;
  key: string;
  secret: string;
  data: ReturnType<typeof komodoData>;
  /** every write call, with its params */
  writes: { type: string; params: any }[];
  /** every request's path, in order */
  requests: string[];
  close(): Promise<void>;
}

export async function startFakeKomodo(o: FakeKomodoOptions = {}): Promise<FakeKomodo> {
  const key = 'K-fake-komodo-key-0123456789';
  const secret = 'S-fake-komodo-secret-abcdefghijklmnop';
  const admin = o.admin !== false;
  const data = komodoData(o);
  const writes: FakeKomodo['writes'] = [];
  const requests: string[] = [];
  const page = <T>(list: T[], p: { page?: number; limit?: number | null }) => {
    const limit = typeof p.limit === 'number' && p.limit > 0 ? p.limit : 0;
    if (!limit) return list;
    const from = (p.page ?? 0) * limit;
    return list.slice(from, from + limit);
  };
  const answer = (res: ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
    res.end(text);
  };
  const refuse = (res: ServerResponse, status: number, error: string) => answer(res, status, { error, trace: [] });
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      requests.push(req.url ?? '');
      if (req.method !== 'POST') return refuse(res, 405, 'method not allowed');
      if (req.headers['x-api-key'] !== key || req.headers['x-api-secret'] !== secret) return refuse(res, 401, 'Invalid api key / secret');
      let p: any = {};
      try {
        p = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        return refuse(res, 400, 'failed to parse body');
      }
      const m = /^\/(read|write)\/([A-Za-z]+)$/.exec(req.url ?? '');
      if (!m) return refuse(res, 404, 'not found');
      const [, api, type] = m;
      if (api === 'write') {
        writes.push({ type: type!, params: p });
        const list: Record<string, any[]> = {
          UpdateStack: data.stacks,
          UpdateDeployment: data.deployments,
          UpdateBuild: data.builds,
          UpdateRepo: data.repos,
          UpdateProcedure: data.procedures,
          UpdateAction: data.actions,
          UpdateResourceSync: data.syncs,
        };
        const target = list[type!]?.find((r) => idOf(r) === p.id || r.name === p.id);
        if (!target) return refuse(res, 404, `no resource ${p.id}`);
        Object.assign(target.config, p.config ?? {});
        return answer(res, 200, target);
      }
      const onlyAdmin = () => (admin ? false : (refuse(res, 403, 'Only admins can read this'), true));
      switch (type) {
        case 'GetVersion':
          return answer(res, 200, { version: '2.3.4' });
        case 'ListFullServers':
          return answer(res, 200, page([data.server], p));
        case 'ListUsers':
          return (
            onlyAdmin() ||
            answer(res, 200, p.service_users === 'Exclude' ? data.users.filter((u) => u.config.type !== 'Service') : data.users)
          );
        case 'ListFullStacks':
          if (o.mode === 'slow') return; // never answers
          if (o.mode === 'huge') {
            // more than 16 MB of one answer, written as it goes
            res.writeHead(200, { 'content-type': 'application/json' });
            const chunk = JSON.stringify({ name: 'x', config: { file_contents: 'y'.repeat(1024 * 1024) } });
            res.write('[');
            let i = 0;
            const more = () => {
              if (res.destroyed) return;
              if (i++ > 40) return res.end(']');
              res.write(`${i > 1 ? ',' : ''}${chunk}`, more);
            };
            return more();
          }
          return answer(res, 200, page(data.stacks, p));
        case 'ListFullDeployments':
          return answer(res, 200, page(data.deployments, p));
        case 'ListFullBuilds':
          return answer(res, 200, page(data.builds, p));
        case 'ListFullBuilders':
          return answer(res, 200, page(data.builders, p));
        case 'ListFullRepos':
          return answer(res, 200, page(data.repos, p));
        case 'ListFullProcedures':
          return answer(res, 200, page(data.procedures, p));
        case 'ListFullActions':
          return answer(res, 200, page(data.actions, p));
        case 'ListFullResourceSyncs':
          return answer(res, 200, page(data.syncs, p));
        case 'ListFullAlerters':
          return answer(res, 200, page(data.alerters, p));
        case 'ListVariables':
          // Komodo masks a secret variable for a key that is not an admin's: # as long as the value
          return answer(
            res,
            200,
            data.variables.map((v) => (v.is_secret && !admin ? { ...v, value: '#'.repeat(v.value.length) } : v)),
          );
        case 'ListGitProviderAccounts':
          return onlyAdmin() || answer(res, 200, data.git);
        case 'ListImageRegistryAccounts':
          return onlyAdmin() || answer(res, 200, data.registries);
        case 'ListGitProvidersFromConfig':
          return answer(res, 200, [{ domain: 'git.acme.lan', https: true, accounts: [{ username: 'deploy' }] }]);
        case 'ListImageRegistriesFromConfig':
          return answer(res, 200, []);
        case 'ListTags':
          return answer(res, 200, [data.tag]);
        default:
          return refuse(res, 404, `unknown request ${type}`);
      }
    });
  };
  const srv = o.tls ? httpsServer({ key: o.tls.key, cert: o.tls.cert }, handler) : httpServer(handler);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as AddressInfo).port;
  return {
    url: `${o.tls ? 'https' : 'http'}://127.0.0.1:${port}`,
    key,
    secret,
    data,
    writes,
    requests,
    close: () =>
      new Promise((r) => {
        srv.closeAllConnections?.();
        srv.close(() => r());
      }),
  };
}
