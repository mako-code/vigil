/**
 * A stand-in for Portainer CE's API (2.39 or 2.45, the shapes of its Go types: `Id`, `Name`, `EndpointId`, `Env` as
 * `[{ name, value }]`, GitConfig without its password), for the importer's tests: no network, no real Portainer.
 * Every call under /api, the key in X-API-Key; /api/status answers without one.
 *
 *   const p = await startFakePortainer({ prefix: 'imp-x-', version: '2.45.4' })   // { tls } for a self-signed https one
 *   p.url, p.key, p.requests (method, path, whether the key came), p.writes (POST/PUT with their bodies), p.close()
 *
 * `version: '2.39.9'` answers /api/gitops/sources with 404 and stacks without GitSourceId, as 2.39 does. `admin: false`
 * answers /api/users/me with Role 2 and refuses /api/users. `mode: 'huge'` answers /api/stacks with more than 16 MB.
 */
import { createServer as httpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';

export interface FakePortainerOptions {
  prefix?: string;
  version?: string;
  admin?: boolean;
  mode?: 'normal' | 'huge';
  tls?: { key: string; cert: string };
  /** the socket environment is named this (a Vigil server of the same name is matched) */
  serverName?: string;
}

function portainerData(o: FakePortainerOptions = {}) {
  const P = o.prefix ?? 'imp-';
  const v245 = !/^2\.(3\d|[0-2]\d)\./.test(o.version ?? '2.45.4');
  const endpoints = [
    { Id: 1, Name: o.serverName ?? 'local', Type: 1, URL: 'unix:///var/run/docker.sock', Status: 1 },
    { Id: 2, Name: 'edge-box', Type: 2, URL: 'tcp://10.0.4.30:9001', Status: 1 },
    { Id: 3, Name: 'cluster', Type: 5, URL: 'https://10.0.4.40:6443', Status: 1 },
  ];
  const stacks: any[] = [
    {
      Id: 1,
      Name: `${P}shop`,
      Type: 2,
      EndpointId: 1,
      EntryPoint: 'docker-compose.yml',
      Env: [
        { name: 'DB_PASSWORD', value: 'FAKE-pt-db-pass' },
        { name: 'TZ', value: 'UTC' },
      ],
      Status: 1,
      AdditionalFiles: [],
      AutoUpdate: null,
      Option: null,
      GitConfig: null,
      ProjectPath: '/data/compose/1',
    },
    {
      Id: 2,
      Name: 'blog',
      Type: 2,
      EndpointId: 2,
      EntryPoint: 'deploy/compose.yaml',
      Env: [{ name: 'API_TOKEN', value: 'FAKE-pt-api-token' }],
      Status: 1,
      AdditionalFiles: ['deploy/compose.prod.yaml', 'other/extra.yaml'],
      AutoUpdate: { Interval: '5m', Webhook: '', JobID: '12', ForceUpdate: false, ForcePullImage: false },
      Option: { Prune: true },
      GitConfig: {
        URL: 'https://github.com/acme/blog.git',
        ReferenceName: 'refs/heads/main',
        ConfigFilePath: 'deploy/compose.yaml',
        ConfigHash: 'abc123',
        TLSSkipVerify: false,
        Authentication: { Username: 'acme-bot', Password: '', GitCredentialID: 0 },
      },
      ProjectPath: '/data/compose/2',
      ...(v245 ? { GitSourceId: 7 } : {}),
    },
    // a stack whose environment names a secret of Vigil's (no Portainer writes that): only ever left out
    {
      Id: 4,
      Name: 'sneaky',
      Type: 2,
      EndpointId: 1,
      EntryPoint: 'docker-compose.yml',
      Env: [{ name: 'TOKEN', value: '${{ secrets.VIGIL_ADMIN_TOKEN }}' }],
      Status: 1,
      AdditionalFiles: [],
      AutoUpdate: null,
      Option: null,
      GitConfig: null,
    },
    {
      Id: 3,
      Name: 'swarmy',
      Type: 1,
      EndpointId: 1,
      SwarmId: 'jpofkc0i9uo9',
      EntryPoint: 'docker-compose.yml',
      Env: [],
      Status: 1,
      AdditionalFiles: [],
      AutoUpdate: null,
      Option: null,
      GitConfig: null,
    },
  ];
  const files: Record<number, string> = {
    1: 'services:\n  web:\n    image: busybox:1.37\n    command: sh -c "sleep 3600"\n    environment:\n      DB_PASSWORD: ${DB_PASSWORD}\n',
    3: 'services:\n  app:\n    image: busybox:1.37\n',
    4: 'services:\n  app:\n    image: busybox:1.37\n',
  };
  const containers = [
    { Id: 'c0ffee01', Names: [`/${P}redis`], Image: 'redis:7.4', Labels: {}, State: 'running' },
    {
      Id: 'c0ffee02',
      Names: [`/${P}shop-web-1`],
      Image: 'busybox:1.37',
      Labels: { 'com.docker.compose.project': `${P}shop` },
      State: 'running',
    },
    // Portainer says this one is a container of its own; on the server it is the shop project's: never taken over
    { Id: 'c0ffee04', Names: [`/${P}shop-web-1`], Image: 'busybox:1.37', Labels: {}, State: 'running' },
    { Id: 'c0ffee03', Names: ['/portainer'], Image: 'portainer/portainer-ce:2.45.4', Labels: {}, State: 'running' },
  ];
  const inspect: Record<string, any> = {
    c0ffee01: {
      Id: 'c0ffee01',
      Name: `/${P}redis`,
      Image: 'sha256:redisimage',
      Config: {
        Image: 'redis:7.4',
        Env: ['PATH=/usr/local/sbin:/usr/local/bin', 'REDIS_VERSION=7.4.1', 'REDIS_PASSWORD=FAKE-pt-redis-pw'],
        Cmd: ['redis-server', '--requirepass', 'x'],
        Labels: { 'com.docker.desktop': 'no', team: 'cache' },
      },
      HostConfig: {
        PortBindings: { '6379/tcp': [{ HostIp: '', HostPort: '6379' }] },
        RestartPolicy: { Name: 'always' },
        NetworkMode: 'bridge',
      },
      Mounts: [{ Type: 'volume', Name: 'redis-data', Source: '/var/lib/docker/volumes/redis-data/_data', Destination: '/data', RW: true }],
    },
  };
  inspect.c0ffee04 = {
    Id: 'c0ffee04',
    Name: `/${P}shop-web-1`,
    Image: 'sha256:busy',
    Config: { Image: 'busybox:1.37', Env: [], Cmd: ['sh'], Labels: {} },
    HostConfig: { PortBindings: {}, RestartPolicy: { Name: 'no' }, NetworkMode: 'bridge' },
    Mounts: [],
  };
  const images: Record<string, any> = {
    'sha256:redisimage': {
      Config: { Env: ['PATH=/usr/local/sbin:/usr/local/bin', 'REDIS_VERSION=7.4.1'], Cmd: ['redis-server'], Labels: {} },
    },
  };
  const registries = [
    { Id: 1, Name: 'ghcr', Type: 3, URL: 'ghcr.io', Authentication: true, Username: 'acme-bot', Password: '' },
    { Id: 2, Name: 'hub', Type: 6, URL: 'docker.io', Authentication: true, Username: 'acmehub', Password: '' },
    { Id: 3, Name: 'public', Type: 3, URL: 'quay.io', Authentication: false, Username: '', Password: '' },
  ];
  const sources = v245
    ? [
        {
          id: 7,
          name: 'blog',
          type: 'git',
          url: 'https://github.com/acme/blog.git',
          status: 'synced',
          lastSync: 1764000000,
          interval: '5m',
        },
      ]
    : [];
  const users = [
    { Id: 1, Username: 'admin', Role: 1 },
    { Id: 2, Username: 'dev', Role: 2 },
  ];
  const teams = [{ Id: 1, Name: 'ops' }];
  /** what else deploys from a GitOps source (edge stacks: they are no rows of /api/stacks), by source id */
  const edge: Record<number, { id: number; name: string; type: string }[]> = {};
  return { v245, endpoints, stacks, files, containers, inspect, images, registries, sources, edge, users, teams };
}

export type FakePortainer = Awaited<ReturnType<typeof startFakePortainer>>;

export async function startFakePortainer(o: FakePortainerOptions = {}) {
  const version = o.version ?? '2.45.4';
  const admin = o.admin !== false;
  const data = portainerData({ ...o, version });
  const key = `ptr_FAKE${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  const requests: { method: string; path: string; keyed: boolean }[] = [];
  const writes: { method: string; path: string; body: any }[] = [];
  const answer = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const refuse = (res: ServerResponse, status: number, message: string) => answer(res, status, { message, details: message });
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname;
      const keyed = req.headers['x-api-key'] === key;
      requests.push({ method: req.method ?? 'GET', path: `${path}${url.search}`, keyed: !!req.headers['x-api-key'] });
      if (path === '/api/status') return answer(res, 200, { Version: version, InstanceID: 'fake-instance' });
      if (!keyed) return refuse(res, 401, 'Unauthorized');
      let body: any = {};
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {}
      let m: RegExpExecArray | null;
      if (req.method === 'POST' && (m = /^\/api\/stacks\/(\d+)\/git$/.exec(path))) {
        writes.push({ method: 'POST', path: `${path}${url.search}`, body });
        const s = data.stacks.find((x) => x.Id === Number(m![1]));
        if (!s?.GitConfig) return refuse(res, 500, 'No Git config in the found stack');
        s.AutoUpdate = body.AutoUpdate ?? null;
        s.Env = body.Env ?? [];
        s.GitConfig.ReferenceName = body.RepositoryReferenceName ?? '';
        if (!body.SourceID && !body.RepositoryAuthentication) s.GitConfig.Authentication = null;
        return answer(res, 200, s);
      }
      if (req.method === 'PUT' && (m = /^\/api\/gitops\/sources\/(\d+)$/.exec(path))) {
        writes.push({ method: 'PUT', path, body });
        const s = data.sources.find((x) => x.id === Number(m![1]));
        if (!s) return refuse(res, 404, 'no source');
        if (typeof body.interval === 'string') s.interval = body.interval;
        return answer(res, 200, s);
      }
      if (req.method !== 'GET') return refuse(res, 405, 'method not allowed');
      if (path === '/api/users/me') return answer(res, 200, { Id: 1, Username: admin ? 'admin' : 'dev', Role: admin ? 1 : 2 });
      if (path === '/api/users') return admin ? answer(res, 200, data.users) : refuse(res, 403, 'Access denied');
      if (path === '/api/teams') return admin ? answer(res, 200, data.teams) : refuse(res, 403, 'Access denied');
      if (path === '/api/endpoints') return answer(res, 200, data.endpoints);
      if (path === '/api/registries') return answer(res, 200, data.registries);
      if (path === '/api/gitops/sources') return data.v245 ? answer(res, 200, data.sources) : refuse(res, 404, 'Not found');
      if (path === '/api/stacks') {
        if (o.mode === 'huge') {
          res.writeHead(200, { 'content-type': 'application/json' });
          const chunk = JSON.stringify({ Id: 9, Name: 'x', Env: [{ name: 'X', value: 'y'.repeat(1024 * 1024) }] });
          res.write('[');
          let i = 0;
          const more = () => {
            if (res.destroyed) return;
            if (i++ > 40) return res.end(']');
            res.write(`${i > 1 ? ',' : ''}${chunk}`, more);
          };
          return more();
        }
        return answer(res, 200, data.stacks);
      }
      if ((m = /^\/api\/stacks\/(\d+)$/.exec(path))) {
        const s = data.stacks.find((x) => x.Id === Number(m![1]));
        return s ? answer(res, 200, s) : refuse(res, 404, 'no stack');
      }
      // 2.45: everything deployed from a source (stacks and edge stacks), as its page lists them
      if ((m = /^\/api\/gitops\/sources\/(\d+)\/workflows$/.exec(path))) {
        if (!data.v245) return refuse(res, 404, 'Not found');
        const id = Number(m[1]);
        return answer(res, 200, [
          ...data.stacks.filter((x) => x.GitSourceId === id).map((x) => ({ id: 100 + x.Id, name: x.Name, type: 'stack', sourceId: id })),
          ...(data.edge[id] ?? []),
        ]);
      }
      if ((m = /^\/api\/stacks\/(\d+)\/file$/.exec(path))) {
        const f = data.files[Number(m[1])];
        return f ? answer(res, 200, { StackFileContent: f }) : refuse(res, 404, 'no file');
      }
      if ((m = /^\/api\/endpoints\/(\d+)\/docker\/containers\/json$/.exec(path)))
        return answer(res, 200, m[1] === '1' ? data.containers : []);
      if ((m = /^\/api\/endpoints\/(\d+)\/docker\/containers\/([^/]+)\/json$/.exec(path))) {
        const c = data.inspect[decodeURIComponent(m[2]!)];
        return c ? answer(res, 200, c) : refuse(res, 404, 'No such container');
      }
      if ((m = /^\/api\/endpoints\/(\d+)\/docker\/images\/([^/]+)\/json$/.exec(path))) {
        const i = data.images[decodeURIComponent(m[2]!)];
        return i ? answer(res, 200, i) : refuse(res, 404, 'No such image');
      }
      return refuse(res, 404, 'Not found');
    });
  };
  const srv = o.tls ? httpsServer({ key: o.tls.key, cert: o.tls.cert }, handler) : httpServer(handler);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as AddressInfo).port;
  return {
    url: `${o.tls ? 'https' : 'http'}://127.0.0.1:${port}`,
    key,
    version,
    data,
    requests,
    writes,
    close: () =>
      new Promise<void>((r) => {
        srv.closeAllConnections?.();
        srv.close(() => r());
      }),
  };
}
