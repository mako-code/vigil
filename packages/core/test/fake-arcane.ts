/**
 * A stand-in for Arcane's API (3.1 or 2.17, the shapes of its `types` package: answers in `{ success, data,
 * pagination }`, a repository's and a registry's token never returned, a secret variable's value blank), for the
 * importer's tests: no network, no real Arcane. Every call under /api, the key in X-Api-Key.
 *
 *   const a = await startFakeArcane({ prefix: 'imp-x-', version: '3.1.1' })
 *   a.url, a.key, a.requests, a.writes (PATCH/PUT with their bodies), a.data, a.close()
 *
 * 3.x answers /api/agents/… and updates with PATCH; 2.17 answers /api/environments/… (and 404 on /api/agents) and
 * updates with PUT, replacing what it is sent (as 2.17 did).
 */
import { createServer as httpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeArcaneOptions {
  prefix?: string;
  version?: string;
  /** the manager's own environment ("0") is named this */
  serverName?: string;
}

function arcaneData(o: FakeArcaneOptions = {}) {
  const P = o.prefix ?? 'imp-';
  const envs = [
    { id: '0', name: o.serverName ?? 'local', apiUrl: 'http://localhost:3552', status: 'online' },
    { id: 'e2', name: 'nas', apiUrl: 'https://10.0.4.50:3553', status: 'online' },
  ];
  const projects: Record<string, any[]> = {
    '0': [
      {
        id: 'p1',
        name: `${P}shop`,
        dirName: `${P}shop`,
        path: `/app/data/projects/${P}shop`,
        composeFileName: 'compose.yaml',
        composeContent: 'services:\n  web:\n    image: busybox:1.37\n    command: sh -c "sleep 3600"\n',
        envContent: 'DB_PASSWORD=FAKE-arc-db-pass\nTZ=UTC\n',
        overrideContent: '',
      },
      {
        id: 'p9',
        name: 'sneaky',
        dirName: 'sneaky',
        path: '/app/data/projects/sneaky',
        composeFileName: 'compose.yaml',
        composeContent: 'services:\n  x:\n    image: busybox:1.37\n    environment:\n      T: ${{ secrets.VIGIL_ADMIN_TOKEN }}\n',
        envContent: '',
        overrideContent: '',
      },
      {
        id: 'p2',
        name: 'wiki',
        dirName: 'wiki',
        path: '/app/data/projects/wiki',
        composeFileName: 'compose.yaml',
        composeContent: 'services:\n  wiki:\n    image: ghost:5\n',
        envContent: 'WIKI_SECRET=FAKE-arc-wiki-secret\n',
        overrideContent: '',
        gitOpsManagedBy: 's1',
      },
    ],
    e2: [
      {
        id: 'p3',
        name: 'media',
        dirName: 'media',
        path: '/app/data/projects/media',
        composeFileName: 'compose.yaml',
        composeContent: 'services:\n  media:\n    image: busybox:1.37\n',
        envContent: '',
        overrideContent: 'services:\n  media:\n    ports: ["8096:8096"]\n',
      },
    ],
  };
  const syncs: Record<string, any[]> = {
    '0': [
      {
        id: 's1',
        name: 'wiki',
        projectId: 'p2',
        projectName: 'wiki',
        repositoryId: 'r1',
        branch: 'main',
        composePath: 'stacks/wiki/compose.yaml',
        targetType: 'project',
        mode: 'deploy',
        autoSync: true,
        syncInterval: 60,
        envContent: '',
        environmentId: '0',
        lastSyncCommit: 'abc123',
        createdAt: '2026-11-01T00:00:00Z',
      },
    ],
    e2: [],
  };
  const webhooks: Record<string, any[]> = {
    '0': [
      { id: 'w0', name: 'wiki push', tokenPrefix: 'arc_wh_ab', targetType: 'gitops', actionType: 'sync', targetId: 's1', enabled: true },
      { id: 'w9', name: 'other', tokenPrefix: 'arc_wh_cd', targetType: 'container', actionType: 'restart', targetId: 'xyz', enabled: true },
    ],
    e2: [{ id: 'w1', name: 'media up', tokenPrefix: 'arc_wh_ef', targetType: 'project', actionType: 'up', targetId: 'p3', enabled: true }],
  };
  const repositories = [
    {
      id: 'r1',
      name: 'wiki',
      url: 'https://git.acme.lan/team/wiki.git',
      provider: 'gitea',
      authType: 'http',
      username: 'deploy',
      hasToken: true,
      hasSshKey: false,
      hasSigningKey: false,
      enabled: true,
    },
    {
      id: 'r2',
      name: 'public',
      url: 'https://github.com/acme/public.git',
      provider: 'github',
      authType: 'none',
      username: '',
      hasToken: false,
      hasSshKey: false,
      hasSigningKey: false,
      enabled: true,
    },
  ];
  const registries = [{ id: 'g1', url: 'ghcr.io', username: 'acme-bot', enabled: true }];
  const variables = [
    { id: 'v1', key: 'TZ', value: 'Europe/Berlin', isSecret: false, allEnvironments: true },
    { id: 'v2', key: 'SMTP_PASSWORD', value: '', isSecret: true, allEnvironments: true },
    { id: 'v3', key: 'ORG', value: 'acme', isSecret: false, allEnvironments: true },
  ];
  const users = [
    { id: 'u1', username: 'admin' },
    { id: 'u2', username: 'ops' },
    { id: 'u3', username: 'viewer' },
  ];
  return { envs, projects, syncs, webhooks, repositories, registries, variables, users };
}

export type FakeArcane = Awaited<ReturnType<typeof startFakeArcane>>;

export async function startFakeArcane(o: FakeArcaneOptions = {}) {
  const version = o.version ?? '3.1.1';
  const v3 = Number(version.split('.')[0]) >= 3;
  const base = v3 ? 'agents' : 'environments';
  const data = arcaneData(o);
  const key = `arc_FAKE${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
  const requests: { method: string; path: string; keyed: boolean }[] = [];
  const writes: { method: string; path: string; body: any }[] = [];
  const answer = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const ok = (res: ServerResponse, d: unknown) => answer(res, 200, { success: true, data: d });
  const refuse = (res: ServerResponse, status: number, message: string) => answer(res, status, { success: false, error: message });
  const page = (res: ServerResponse, list: any[], url: URL) => {
    const start = Number(url.searchParams.get('start') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 20);
    const items = list.slice(start, start + limit);
    answer(res, 200, {
      success: true,
      data: items,
      pagination: {
        totalPages: -1,
        totalItems: -1,
        currentPage: Math.floor(start / limit) + 1,
        itemsPerPage: limit,
        hasNextPage: start + limit < list.length,
      },
    });
  };
  const srv = httpServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname;
      requests.push({ method: req.method ?? 'GET', path: `${path}${url.search}`, keyed: !!req.headers['x-api-key'] });
      if (path === '/api/app/version')
        return v3 ? ok(res, { currentVersion: `v${version}`, revision: 'fake' }) : refuse(res, 404, 'not found');
      if (path === '/api/version') return ok(res, { currentVersion: `v${version}` });
      if (req.headers['x-api-key'] !== key) return refuse(res, 401, 'Unauthorized');
      let body: any = {};
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {}
      const update = v3 ? 'PATCH' : 'PUT';
      let m: RegExpExecArray | null;
      if ((m = new RegExp(`^/api/${base}/([^/]+)/gitops/syncs/([^/]+)$`).exec(path)) && req.method !== 'GET') {
        if (req.method !== update) return refuse(res, 405, 'method not allowed');
        writes.push({ method: req.method!, path, body });
        const s = (data.syncs[decodeURIComponent(m[1]!)] ?? []).find((x) => x.id === decodeURIComponent(m![2]!));
        if (!s) return refuse(res, 404, 'no sync');
        if (v3) Object.assign(s, body);
        else {
          // 2.17's PUT: the sync becomes what was sent (its own fields kept)
          for (const k of Object.keys(s)) if (!['id', 'environmentId', 'createdAt', 'lastSyncCommit'].includes(k)) delete s[k];
          Object.assign(s, body);
        }
        return ok(res, s);
      }
      if ((m = new RegExp(`^/api/${base}/([^/]+)/webhooks/([^/]+)$`).exec(path)) && req.method !== 'GET') {
        if (req.method !== update) return refuse(res, 405, 'method not allowed');
        writes.push({ method: req.method!, path, body });
        const w = (data.webhooks[decodeURIComponent(m[1]!)] ?? []).find((x) => x.id === decodeURIComponent(m![2]!));
        if (!w) return refuse(res, 404, 'no webhook');
        // 2.17's PUT: the webhook becomes what was sent, as the sync does
        if (!v3) for (const k of Object.keys(w)) if (!['id', 'tokenPrefix', 'createdAt'].includes(k)) delete w[k];
        Object.assign(w, body);
        return ok(res, w);
      }
      if (req.method !== 'GET') return refuse(res, 405, 'method not allowed');
      if (path === `/api/${base}`) return page(res, data.envs, url);
      if ((m = new RegExp(`^/api/${base}/([^/]+)/projects$`).exec(path)))
        return page(
          res,
          (data.projects[decodeURIComponent(m[1]!)] ?? []).map(({ envContent, composeContent, overrideContent, ...rest }) => rest),
          url,
        );
      if ((m = new RegExp(`^/api/${base}/([^/]+)/projects/([^/]+)$`).exec(path))) {
        const p = (data.projects[decodeURIComponent(m[1]!)] ?? []).find((x) => x.id === decodeURIComponent(m![2]!));
        return p ? ok(res, p) : refuse(res, 404, 'no project');
      }
      if ((m = new RegExp(`^/api/${base}/([^/]+)/gitops/syncs/([^/]+)$`).exec(path))) {
        const s = (data.syncs[decodeURIComponent(m[1]!)] ?? []).find((x) => x.id === decodeURIComponent(m![2]!));
        return s ? ok(res, s) : refuse(res, 404, 'no sync');
      }
      if ((m = new RegExp(`^/api/${base}/([^/]+)/gitops/syncs$`).exec(path)))
        return page(res, data.syncs[decodeURIComponent(m[1]!)] ?? [], url);
      if ((m = new RegExp(`^/api/${base}/([^/]+)/webhooks$`).exec(path))) return ok(res, data.webhooks[decodeURIComponent(m[1]!)] ?? []);
      if (path === '/api/gitops/repositories') return ok(res, data.repositories);
      if (path === '/api/registries') return ok(res, data.registries);
      if (path === '/api/variables') return ok(res, data.variables);
      if (path === '/api/users') return ok(res, data.users);
      return refuse(res, 404, 'not found');
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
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
