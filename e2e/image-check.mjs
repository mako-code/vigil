// Runs inside the vigil image (docker exec t-vigil node /tmp/image-check.mjs): the shipped Core against the
// Docker it manages. Checks the things only the real container can: bind mounts at the same path, a git app,
// a PTY terminal (node-pty compiled in the image), host stats from /host/proc.
// Core's port and data directory are the container's own (VIGIL_PORT, VIGIL_DATA_DIR: docker exec passes them on), so a
// run with another data path (e.g. /var/lib/vigil-<prefix>, or a checkout's) needs no copy of this script; the admin's
// password is IMAGE_CHECK_PASS (default image-test-pw).
const base = `http://127.0.0.1:${process.env.VIGIL_PORT || 8460}`;
const dataDir = process.env.VIGIL_DATA_DIR || '/var/lib/vigil';
const login = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: process.env.IMAGE_CHECK_USER || 'admin', password: process.env.IMAGE_CHECK_PASS || 'image-test-pw' }),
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
const logs = (u) => u.logs.map((l) => `[${l.success ? 'ok' : 'FAIL'}] ${l.stage}\n${l.stdout}${l.stderr}`).join('\n');
const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);

await new Promise((r) => setTimeout(r, 3000));
// a run before this one may have left its apps: they are this script's own, removed first
for (const name of ['img-bind', 'img-git']) {
  const old = (await call('read', 'ListApps')).find((x) => x.name === name);
  if (!old) continue;
  await wait((await call('execute', 'DestroyApp', { app: old.id })).id).catch(() => {});
  await call('write', 'DeleteApp', { app: old.id }).catch(() => {});
}
const servers = await call('read', 'ListServers');
check('local server connected', servers[0]?.state === 'Ok', servers[0]?.state);
const stats = await call('read', 'GetServerStats', { server: 'local' });
check(
  'host stats from /host/proc',
  stats.mem_total_gb > 0 && stats.disks.length > 0,
  `${stats.mem_total_gb.toFixed(1)} GB, ${stats.disks.length} disks, cpu ${stats.cpu_perc.toFixed(1)}%`,
);

// a relative bind mount: compose resolves ./data against the app folder under the data directory, which the host daemon sees at the same path
const s = await call('write', 'CreateApp', {
  name: 'img-bind',
  config: {
    server_id: 'local',
    compose:
      'services:\n  w:\n    image: busybox:1.37\n    command: ["sh","-c","echo bound > /data/proof.txt && sleep 3600"]\n    volumes:\n      - ./data:/data\n',
  },
});
let u = await wait((await call('execute', 'DeployApp', { app: s.id })).id);
check('bind-mount app deploys', u.success, u.success ? '' : logs(u));
await new Promise((r) => setTimeout(r, 2500));
const fs = await import('node:fs');
const found = fs.readdirSync(`${dataDir}/agent/apps/img-bind/data`).includes('proof.txt');
check('container wrote through the relative bind mount', found);

// an app from git (public repo, a subfolder)
const g = await call('write', 'CreateApp', {
  name: 'img-git',
  config: {
    server_id: 'local',
    repo: 'docker/awesome-compose',
    branch: 'master',
    directory: 'nginx-golang',
    files: ['compose.yaml'],
    pull: false,
    compose_build: false,
  },
});
const cfg = await call('read', 'GetAppCompose', { app: g.id }).catch((e) => ({ error: e.message }));
u = await wait((await call('execute', 'PullApp', { app: g.id })).id).catch((e) => ({
  success: false,
  logs: [{ stage: 'x', stdout: '', stderr: e.message, success: false }],
}));
const refreshed = await call('write', 'RefreshApp', { app: g.id });
check(
  'git app: repo read',
  (refreshed.info.repo_files ?? []).length > 0,
  refreshed.info.latest_commit?.slice(0, 8) ?? JSON.stringify(refreshed.info.repo_errors),
);
void cfg;

// a PTY terminal inside the image
const target = { type: 'Server', params: { server: 'local' } };
const term = await call('write', 'CreateTerminal', { name: 'img-term', target, command: 'sh' }).catch((e) => ({ error: e.message }));
check('terminal create (node-pty in the image)', !term?.error, term?.error ?? '');
const ran = await call('write', 'ExecuteTerminal', { target, terminal: 'img-term', command: 'echo "pty-$((40+2))"' }).catch((e) => ({
  error: e.message,
}));
check('terminal runs a command', /pty-42/.test(ran?.output ?? ''), ran?.error ?? JSON.stringify(ran).slice(0, 200));
await call('write', 'DeleteTerminal', { target, terminal: 'img-term' }).catch(() => {});

// clean up
await wait((await call('execute', 'DestroyApp', { app: s.id })).id);
for (const id of [s.id, g.id]) await call('write', 'DeleteApp', { app: id }).catch(() => {});
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
