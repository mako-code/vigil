// Vigil on Podman: run beside e2e/image-check.mjs against a Core whose agent talks to Podman's Docker-compatible socket
// (DOCKER_HOST=unix:///run/podman/podman.sock, the Docker CLI and its compose plugin installed, no Docker daemon).
//   node e2e/podman-check.mjs [baseUrl] [user] [password]
// On a machine of its own: Ubuntu 24.04, podman 4.9.3 with podman.socket, docker-ce-cli and docker-compose-plugin from
// Docker's apt repo, Node 26, `npm ci`, Core started with the DOCKER_HOST above; then image-check.mjs (apps, bind
// mounts, git, PTY, stats) and this script. Without such a machine: the same host as a privileged container in the
// dind, e2e/podman-box (its Dockerfile and e2e/README.md say how), then
// `docker exec e2es-podman node /tmp/podman-check.mjs`.
const base = process.argv[2] ?? 'http://127.0.0.1:8460';
const user = process.argv[3] ?? 'admin';
const pass = process.argv[4] ?? 'image-test-pw';
const login = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: user, password: pass }),
});
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const call = async (kind, name, params = {}) => {
  const r = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(params),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${name}: ${t}`);
  return t ? JSON.parse(t) : null;
};
const wait = async (id) => {
  for (;;) {
    const u = await call('read', 'GetRun', { id });
    if (u.status === 'Complete') return u;
    await new Promise((r) => setTimeout(r, 500));
  }
};
const run = async (name, params) => wait((await call('execute', name, params)).id);
const logs = (u) => u.logs.map((l) => `[${l.success ? 'ok' : 'FAIL'}] ${l.stage}\n${l.stdout}${l.stderr}`).join('\n');
const results = [];
const check = (name, ok, detail = '') =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${String(detail).replace(/\s+/g, ' ').slice(0, 200)}` : ''}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the engine is told apart by what its API says
const diag = await call('read', 'GetDiagnostics');
const local = (diag.servers ?? diag).find?.((s) => s.name === 'local') ?? diag.servers?.[0];
const engineWords = JSON.stringify(local?.engine ?? local?.docker ?? local ?? {});
check('diagnostics names the engine Podman', /podman/i.test(engineWords), engineWords.slice(0, 160));

// a single container (an image app): deploy, state, logs, exec, stats, stop, start, destroy
const d = await call('write', 'CreateApp', {
  name: 'podman-dep',
  config: {
    server_id: 'local',
    source: 'image',
    service: {
      name: 'app',
      image: 'docker.io/library/busybox:1.37',
      container_name: 'podman-dep',
      command: 'sh -c "echo podman says hello; sleep 3600"',
      restart: 'no',
      stop_timeout_s: 1,
    },
  },
});
try {
  const dep = await run('DeployApp', { app: d.id });
  check('an image app deploys on Podman', dep.success, dep.success ? '' : logs(dep));
  let state = '';
  for (let i = 0; i < 30 && state !== 'Running'; i++) {
    await sleep(500);
    state = (await call('read', 'GetApp', { app: d.id })).state;
  }
  check('its state reads Running', state === 'Running', state);
  const lg = await call('read', 'GetAppLog', { app: d.id, tail: 20 });
  check('its logs are read', JSON.stringify(lg).includes('podman says hello'), JSON.stringify(lg).slice(0, 160));
  const ex = await call('write', 'ExecuteAppExec', { app: d.id, service: 'app', command: 'echo exec-$((40+2))' }).catch((e) => ({
    error: e.message,
  }));
  check('a command runs in it (exec)', /exec-42/.test(ex?.output ?? ''), ex?.error ?? ex?.output);
  const st = await call('read', 'GetAppStats', { app: d.id })
    .then((xs) => xs[0])
    .catch((e) => ({ error: e.message }));
  check(
    'its stats are read',
    (!st?.error && typeof st?.mem_usage_mb !== 'undefined') || typeof st?.cpu_perc !== 'undefined',
    JSON.stringify(st).slice(0, 160),
  );
  const stop = await run('StopApp', { app: d.id });
  check('it stops', stop.success, stop.success ? '' : logs(stop));
  const start = await run('StartApp', { app: d.id });
  check('it starts again', start.success, start.success ? '' : logs(start));
  const containers = await call('read', 'ListContainers', { server: 'local' });
  check(
    'Podman containers are listed with their Vigil owner label',
    containers.some((c) => c.name === 'podman-dep' && JSON.stringify(c).includes(d.id)),
    containers.map((c) => c.name).join(', '),
  );
  const images = await call('read', 'ListImages', { server: 'local' });
  check(
    'Podman images are listed',
    images.some((i) => (i.tags ?? []).some((t) => t.includes('busybox'))),
    images.length,
  );
  const nets = await call('read', 'ListNetworks', { server: 'local' });
  check('Podman networks are listed', nets.length > 0, nets.map((n) => n.name).join(', '));
} finally {
  const des = await run('DestroyApp', { app: d.id }).catch((e) => ({ success: false, logs: [], error: e.message }));
  check('it is destroyed', des.success, des.error ?? '');
  await call('write', 'DeleteApp', { app: d.id }).catch(() => {});
}
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
