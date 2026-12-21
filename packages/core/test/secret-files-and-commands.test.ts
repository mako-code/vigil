/**
 * Secrets on disk and commands without a terminal, against a real Core (its embedded agent on the dind at
 * tcp://127.0.0.1:23750):
 *   An app's secrets never stay on disk: the check of its latest files leaves nothing behind, what a deploy writes is
 *     0600, and deleting the app takes every file that held them
 *   An action's failure alert says its error, not the last line of its stack trace
 *   Reading a volume file that is gone answers 404 in plain words
 *   A command with no terminal runs whole through the shell, stdout and stderr apart, its exit status kept
 * Every Docker object made here is named fl2-t-* (with the run's tag) and removed at the end.
 *
 *   node --test packages/core/test/secret-files-and-commands.test.ts
 */
import { DIND } from './dind.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RUN, startCore, type Vigil, agentBin } from './helpers.ts';

const P = `fl2-t-${RUN}-`;
const SECRET = `fl2-secret-${RUN}-value`;
function docker(...args: string[]): string {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
}
/** every file under `dir` whose text holds `needle` */
function holding(dir: string, needle: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let names: string[] = [];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (st.size < 4_000_000 && readFileSync(p).includes(needle)) out.push(p);
    }
  };
  walk(dir);
  return out;
}
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

let v: Vigil;
let root = '';
const VOL = `${P}vol`;
const cleanDocker = () => {
  for (const c of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', c);
  docker('volume', 'rm', '-f', VOL);
};

before(async () => {
  cleanDocker();
  v = await startCore({ port: 9230, env: { VIGIL_CARE_ONLY: P } });
  root = join(v.dataDir, 'agent');
});
after(async () => {
  cleanDocker();
  await v?.stop();
});

test('a secret never stays on disk after a check, a validation, a deploy or a delete; what a deploy writes is 0600', async () => {
  await v.write('CreateSecret', { name: 'FL2_SECRET', value: SECRET, is_secret: true });
  const s = await v.write<any>('CreateApp', {
    name: `${P}app`,
    config: {
      server_id: 'local',
      compose:
        'services:\n  app:\n    image: busybox:1.37\n    command: ["sh", "-c", "sleep 3600"]\n    environment:\n      TOKEN: "${{ secrets.FL2_SECRET }}"\n',
      environment: 'ALSO=${{ secrets.FL2_SECRET }}',
      verify_s: 0,
    },
  });
  // the check of its latest files (RefreshApp) reads the interpolated file through a scratch folder
  const fresh = await v.write<any>('RefreshApp', { app: s.id });
  assert.deepEqual(
    fresh.info.latest_services?.map((x: any) => x.service_name),
    ['app'],
    JSON.stringify(fresh.info),
  );
  assert.deepEqual(holding(root, SECRET), [], 'the check left the secret on disk');
  assert.ok(!existsSync(join(root, '.cache', 'validate', s.id)), 'the scratch folder stayed');
  // the editor's check of text being written
  const val = await v.read<any>('ValidateAppCompose', {
    app: s.id,
    server: 'local',
    contents: 'services:\n  x:\n    image: busybox:1.37\n',
    environment: 'A=1',
  });
  assert.ok(!val.error, JSON.stringify(val));
  assert.deepEqual(readdirSync(join(root, '.cache', 'validate')), [], 'a validation folder stayed');

  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  // compose needs them while the app lives: only the agent reads them
  const held = holding(root, SECRET);
  assert.ok(held.length > 0 && held.every((f) => /\/apps\//.test(f)), held.join(', '));
  for (const f of held) assert.equal(mode(f), '600', f);
  assert.deepEqual(
    holding(root, SECRET).filter((f) => f.includes('.cache')),
    [],
  );

  await v.write('DeleteApp', { app: s.id });
  assert.deepEqual(holding(root, SECRET), [], 'deleting the app left the secret on disk');
});

test('the agent sweeps scratch checks a stopped agent left behind when it starts', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'fl2-agent-'));
  try {
    mkdirSync(join(dir, '.cache', 'validate', 'old'), { recursive: true });
    writeFileSync(join(dir, '.cache', 'validate', 'old', 'compose.yaml'), `x: ${SECRET}\n`);
    mkdirSync(join(dir, 'apps', 'kept'), { recursive: true });
    writeFileSync(join(dir, 'apps', 'kept', 'compose.yaml'), 'services: {}\n');
    // the Go agent sweeps at start, then stops: with no port and no Core it has nothing to do
    spawnSync(agentBin(), [], {
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', VIGIL_ROOT_DIR: dir, VIGIL_PORT: '0', VIGIL_DOCKER: 'off' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.ok(!existsSync(join(dir, '.cache', 'validate')));
    assert.ok(existsSync(join(dir, 'apps', 'kept', 'compose.yaml')), 'an app folder is never swept');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a script's failure alert says its error, not a line of its stack trace", async () => {
  const a = await v.write<any>('CreateWorkflow', {
    name: `${P}boom`,
    config: { steps: [{ kind: 'script', source: "console.log('fl2-out');\nthrow new Error('fl2-boom happened');\n" }] },
  });
  const u = await v.run('RunWorkflow', { workflow: a.id });
  assert.ok(!u.success);
  let alert: any;
  for (let i = 0; i < 40 && !alert; i++) {
    alert = (await v.read<any[]>('ListAlerts', { query: { type: 'WorkflowFailed' } })).find((x) => x.target.id === a.id);
    if (!alert) await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(alert, 'no WorkflowFailed alert');
  assert.match(String(alert.data.error), /fl2-boom happened/);
  assert.doesNotMatch(String(alert.data.error), /\bat\s+\S+.*:\d+:\d+|Node\.js v/);
  await v.write('DeleteWorkflow', { workflow: a.id });
});

test('a volume file that is gone answers 404 in plain words (and nothing on stderr)', async () => {
  docker('volume', 'create', VOL);
  const before = v.output().length;
  const r = await fetch(`${v.url}/api/v1/ReadVolumeFile`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: v.cookie },
    body: JSON.stringify({ server: 'local', volume: VOL, path: 'no/such/file.txt' }),
  });
  const body = (await r.json()) as { error?: string };
  assert.equal(r.status, 404, JSON.stringify(body));
  assert.match(String(body.error), /no file .*no\/such\/file\.txt/i);
  assert.doesNotMatch(String(body.error), /head:|No such file or directory/);
  const folder = await fetch(`${v.url}/api/v1/BrowseVolume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: v.cookie },
    body: JSON.stringify({ server: 'local', volume: VOL, path: '/gone' }),
  });
  assert.equal(folder.status, 404);
  assert.doesNotMatch(v.output().slice(before), /ReadVolumeFile|head: |at .*docker-extra/);
});

test('a command with no terminal runs whole, stdout and stderr apart, its exit status kept', async () => {
  const r = await fetch(`${v.url}/terminal/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: v.cookie },
    body: JSON.stringify({
      target: { type: 'Server', params: { server: 'local' } },
      command: 'echo one; echo two; echo err >&2; tty || true; exit 7',
      tty: false,
    }),
  });
  assert.equal(r.status, 200);
  const lines = (await r.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const out = lines
    .filter((l) => l.data && !l.stderr)
    .map((l) => l.data)
    .join('');
  const err = lines
    .filter((l) => l.stderr)
    .map((l) => l.data)
    .join('');
  assert.match(out, /one\ntwo\n/);
  assert.match(out, /not a tty/);
  assert.equal(err.trim(), 'err');
  assert.equal(lines.at(-1).exit_code, 7);
  // a short one says nothing more than it prints
  const t = await v.write<any>('ExecuteTerminal', { target: { type: 'Server', params: { server: 'local' } }, command: 'true', tty: false });
  assert.equal(t.exit_code, 0);
  assert.equal(t.output, '');
  // a terminal session's command is run whole too ("a; b" ran only a)
  await v.write('CreateTerminal', {
    name: 'fl2-both',
    target: { type: 'Server', params: { server: 'local' } },
    command: 'echo fl2-a; echo fl2-b',
    recreate: 'Always',
  });
  let list: any[] = [];
  for (let i = 0; i < 20; i++) {
    list = await v.read<any[]>('ListTerminals', {});
    if (list.find((x) => x.name === 'fl2-both' && !x.alive)) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const refused = await fetch(`${v.url}/terminal/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: v.cookie },
    body: JSON.stringify({ target: { type: 'Container', params: { server: 'local', container: 'x' } }, command: 'true', tty: false }),
  });
  assert.equal(refused.status, 200);
  assert.match(await refused.text(), /must run on a server/);
  await v.write('DeleteTerminal', { target: { type: 'Server', params: { server: 'local' } }, terminal: 'fl2-both' }).catch(() => {});
});
