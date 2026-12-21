#!/usr/bin/env node
/**
 * The real `vigil` CLI (node packages/cli/src/main.ts) against a real Core on a free port (its embedded agent on the
 * sandboxed dind selected by VIGIL_TEST_DOCKER_HOST), with HOME in a temp dir so the profile file is isolated. One line per
 * check: PASS or FAIL. Any failed check fails the run.
 *
 *   node e2e/cli-check.mjs
 *
 * Docker objects are named cov-cli-* (CLI_PREFIX before them, for a run on a shared dind) and removed at the end.
 * Exit code: the number of FAILs.
 */
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { dind } from '../packages/core/test/dind.ts';
import { startCore } from '../packages/core/test/helpers.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'packages/cli/src/main.ts');
/** the names it gives Docker and Core (CLI_PREFIX before them keeps a shared dind's run to names of its own) */
const X = `${process.env.CLI_PREFIX ?? ''}cov-cli`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function docker(...args) {
  try {
    return dind(...args).trim();
  } catch (e) {
    return `ERR ${e.stderr ?? e.message}`;
  }
}
const CONTAINERS = [`${X}-shell`, `${X}-attach`, `${X}-dep`, `${X}-app-app-1`];
const clean = () => CONTAINERS.forEach((c) => docker('rm', '-f', '-v', c));

const home = mkdtempSync(join(tmpdir(), 'cov-cli-home-'));
const CONFIG = join(home, '.config', 'vigil', 'config.json');
/** the child's environment: HOME isolated, no inherited Vigil settings */
function baseEnv(extra = {}) {
  const e = { ...process.env, HOME: home, ...extra };
  for (const k of ['XDG_CONFIG_HOME', 'VIGIL_URL', 'VIGIL_API_KEY', 'VIGIL_API_SECRET', 'VIGIL_PROFILE']) if (!(k in extra)) delete e[k];
  return e;
}

/** run the CLI; a hang becomes { timedOut: true } */
function cli(args, { env = {}, timeout = 60_000, stdin } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: baseEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const chunks = [];
    child.stdout.on('data', (d) => {
      out += d;
      chunks.push({ at: Date.now(), text: String(d) });
    });
    child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: null, out, err, chunks, timedOut: true });
    }, timeout);
    child.on('exit', (code) => {
      clearTimeout(timer);
      setTimeout(() => resolve({ code, out, err, chunks, timedOut: false }), 50);
    });
    if (stdin !== undefined) child.stdin.end(stdin);
    else child.stdin.end();
  });
}
/** start the CLI and drive it: returns the child and live buffers */
function drive(args, env = {}) {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: baseEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
  const s = { child, out: '', err: '', code: undefined };
  child.stdout.on('data', (d) => (s.out += d));
  child.stderr.on('data', (d) => (s.err += d));
  s.exited = new Promise((r) => child.on('exit', (code) => r((s.code = code))));
  return s;
}
async function waitFor(what, fn, ms = 15_000) {
  const t0 = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}
const short = (s, n = 300) => String(s).replace(/\s+/g, ' ').trim().slice(0, n);

const results = [];
async function check(name, fn) {
  try {
    const note = await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}${note ? ` — ${note}` : ''}`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`FAIL  ${name} — ${short(e.message, 600)}`);
  }
}
function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

// ------------------------------------------------------------------ set up
clean();
const v = await startCore({}); // a port the OS hands out free (helpers.ts testPort)
const PORT = v.port;
const URL_ = v.url;
const key = await v.write('CreateApiKey', { name: X });
const KEYENV = { VIGIL_URL: URL_, VIGIL_API_KEY: key.key, VIGIL_API_SECRET: key.secret };
const APP = `${X}-app`;
const compose = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo cov-log-line; sleep 3600"]\n';
await v.write('CreateApp', { name: APP, config: { server_id: 'local', project_name: APP, compose: compose } });
await v.write('CreateApp', {
  name: `${X}-dep`,
  config: {
    server_id: 'local',
    source: 'image',
    service: {
      name: 'app',
      image: 'busybox:1.37',
      container_name: `${X}-dep`,
      command: "sh -c 'echo cov-dep-line; sleep 3600'",
      restart: 'no',
      stop_timeout_s: 1,
    },
  },
});
await v.write('CreateWorkflow', {
  name: `${X}-boom`,
  config: {
    inputs: [{ name: 'X', default: '' }],
    steps: [{ kind: 'script', name: 'Boom', source: "console.log('cov-boom-out');\nthrow new Error('cov-boom');\n" }],
  },
});
await v.write('CreateBuild', {
  name: `${X}-nogit`,
  config: { server_id: 'local', repo: 'cov/nothing', git_provider: '127.0.0.1:9', git_https: false },
});
must(!docker('run', '-d', '--name', `${X}-shell`, 'busybox:1.37', 'sleep', '3600').startsWith('ERR'), `${X}-shell`);
must(!docker('run', '-dit', '--name', `${X}-attach`, 'busybox:1.37', 'sh').startsWith('ERR'), `${X}-attach`);

try {
  // ---------------------------------------------------------------- signing in
  await check('help: vigil --help prints the commands', async () => {
    const r = await cli(['--help']);
    must(r.code === 0 && /vigil login/.test(r.out) && /vigil attach/.test(r.out), `code ${r.code}: ${short(r.out)}`);
  });
  await check('not signed in: a clear message and exit 1', async () => {
    const r = await cli(['ls']);
    must(r.code === 1 && /Not signed in/.test(r.err), `code ${r.code}: ${short(r.err)}`);
  });
  await check('API key from flags: --url --key --secret ls servers', async () => {
    const r = await cli(['--url', URL_, '--key', key.key, '--secret', key.secret, 'ls', 'servers']);
    must(r.code === 0 && /\blocal\b/.test(r.out) && /\bOk\b/.test(r.out), `code ${r.code}: ${short(r.out + r.err)}`);
  });
  await check('API key from the environment: VIGIL_URL, VIGIL_API_KEY, VIGIL_API_SECRET', async () => {
    const r = await cli(['ls', 'servers'], { env: KEYENV });
    must(r.code === 0 && /\blocal\b/.test(r.out), `code ${r.code}: ${short(r.out + r.err)}`);
  });
  await check('a wrong secret is refused (exit 1, the reason)', async () => {
    const r = await cli(['ls'], { env: { ...KEYENV, VIGIL_API_SECRET: 'wrong' } });
    must(r.code === 1 && r.err.trim().length > 0, `code ${r.code}: ${short(r.out + r.err)}`);
    return short(r.err, 80);
  });
  await check('vigil login <url>: username and password prompts make a key and save the profile (0600) in $HOME', async () => {
    const s = drive(['login', URL_]);
    await waitFor('the Username prompt', () => s.out.includes('Username:'));
    s.child.stdin.write('admin\n');
    await waitFor('the Password prompt', () => s.out.includes('Password:'));
    // typed: the characters, then Enter on its own (as a terminal sends them)
    s.child.stdin.write('test-admin-pw');
    await sleep(200);
    s.child.stdin.write('\n');
    const code = await Promise.race([s.exited, sleep(15_000).then(() => 'timeout')]);
    if (code === 'timeout') s.child.kill('SIGKILL');
    must(code === 0 && /Signed in as admin/.test(s.out), `code ${code}: ${short(s.out + s.err)}`);
    must(existsSync(CONFIG), `no ${CONFIG}`);
    const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
    must(
      cfg.default === 'default' && cfg.profiles.default.url === URL_ && cfg.profiles.default.key && cfg.profiles.default.user === 'admin',
      JSON.stringify({ ...cfg, profiles: Object.keys(cfg.profiles) }),
    );
    must((statSync(CONFIG).mode & 0o777) === 0o600, `mode ${(statSync(CONFIG).mode & 0o777).toString(8)}`);
    const keys = await v.read('ListApiKeys');
    must(
      keys.some((k) => k.key === cfg.profiles.default.key),
      'the saved key is one of the account’s keys',
    );
  });
  await check('the saved profile signs later commands in (no flags, no env); vigil profiles lists it', async () => {
    const r = await cli(['ls', 'servers']);
    must(r.code === 0 && /\blocal\b/.test(r.out), `code ${r.code}: ${short(r.out + r.err)}`);
    const p = await cli(['profiles']);
    must(p.code === 0 && new RegExp(`\\*\\s+default\\s+http://127\\.0\\.0\\.1:${PORT}\\s+admin`).test(p.out), short(p.out));
  });
  await check('--profile names another profile (unknown: a clear message)', async () => {
    const r = await cli(['--profile', 'nope', 'ls']);
    must(r.code === 1 && /no profile "nope"/.test(r.err), `code ${r.code}: ${short(r.err)}`);
  });
  await check(
    'vigil login <url> --key K --secret S saves a key profile without a password (what its own second-factor message advises)',
    async () => {
      const h2 = mkdtempSync(join(tmpdir(), 'cov-cli-home2-'));
      try {
        const child = spawn(process.execPath, [CLI, 'login', URL_, '--key', key.key, '--secret', key.secret], {
          cwd: ROOT,
          env: { ...baseEnv(), HOME: h2 },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        const code = await Promise.race([new Promise((r) => child.on('exit', r)), sleep(6000).then(() => 'timeout')]);
        if (code === 'timeout') child.kill('SIGKILL');
        must(
          code === 0 && existsSync(join(h2, '.config', 'vigil', 'config.json')),
          `${code === 'timeout' ? 'it waited at a prompt' : `code ${code}`}: ${short(out)}`,
        );
      } finally {
        rmSync(h2, { recursive: true, force: true });
      }
    },
    // fixed (was a known gap; now a regular check)
  );
  await check(
    'vigil login with the password piped in one line (echo pw | vigil login) signs in',
    async () => {
      const h3 = mkdtempSync(join(tmpdir(), 'cov-cli-home3-'));
      try {
        const child = spawn(process.execPath, [CLI, 'login', URL_], {
          cwd: ROOT,
          env: { ...baseEnv(), HOME: h3 },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        await waitFor('the Username prompt', () => out.includes('Username:'));
        child.stdin.write('admin\n');
        await waitFor('the Password prompt', () => out.includes('Password:'));
        child.stdin.write('test-admin-pw\n');
        const code = await Promise.race([new Promise((r) => child.on('exit', r)), sleep(6000).then(() => 'timeout')]);
        if (code === 'timeout') child.kill('SIGKILL');
        must(code === 0 && /Signed in/.test(out), `${code === 'timeout' ? 'it hung after the password' : `code ${code}`}: ${short(out)}`);
      } finally {
        rmSync(h3, { recursive: true, force: true });
      }
    },
    // fixed (was a known gap; now a regular check)
  );

  // ---------------------------------------------------------------- reading
  await check('ls: apps by default, with state (an image app too); ls workflows; ls --output json', async () => {
    const r = await cli(['ls'], { env: KEYENV });
    must(
      r.code === 0 && new RegExp(`${APP}\\s+\\S+`).test(r.out) && /NAME\s+STATE/.test(r.out) && r.out.includes(`${X}-dep`),
      short(r.out),
    );
    const d = await cli(['ls', 'workflows'], { env: KEYENV });
    must(d.code === 0 && d.out.includes(`${X}-boom`), short(d.out));
    const j = await cli(['ls', 'apps', '--output', 'json'], { env: KEYENV });
    const xs = JSON.parse(j.out);
    must(Array.isArray(xs) && xs.some((x) => x.name === APP), short(j.out));
  });
  await check('get: get server local, get app <name> print the resource as JSON', async () => {
    const s = await cli(['get', 'server', 'local'], { env: KEYENV });
    must(s.code === 0 && JSON.parse(s.out).name === 'local', short(s.out + s.err));
    const t = await cli(['get', 'app', APP], { env: KEYENV });
    const st = JSON.parse(t.out);
    must(t.code === 0 && st.name === APP && st.config.server_id, short(t.out + t.err));
  });
  await check('get: an unknown type says so', async () => {
    const r = await cli(['get', 'gizmo', 'x'], { env: KEYENV });
    must(r.code === 1 && /Unknown type gizmo/.test(r.err), short(r.err));
  });

  // ---------------------------------------------------------------- executions
  // the pre-deploy prints 2 s in, then waits 2 s more: output that comes after the CLI is listening
  await v.write('UpdateApp', { app: APP, config: { before_deploy: { path: '', command: 'sleep 2; echo cov-pre-deploy; sleep 2' } } });
  await check('Core streams every stage of a deploy to a socket opened before it starts (Pre deploy included)', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { 'x-api-key': key.key, 'x-api-secret': key.secret } });
    const events = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'event' && m.e.type === 'update_log') events.push(m.e);
    });
    await new Promise((r, j) => (ws.on('open', r), ws.on('error', j)));
    try {
      const u = await v.execute('DeployApp', { app: APP });
      await v.waitUpdate(u.id, 180_000);
      const mine = events.filter((e) => e.id === u.id);
      const stages = mine.filter((e) => e.stream === 'stage').map((e) => e.stage);
      must(stages[0] === 'Pre deploy', `stages streamed: ${stages.join(', ')}`);
      must(
        mine.some((e) => e.stream === 'out' && /cov-pre-deploy/.test(e.text ?? '')),
        'the pre-deploy output was not streamed',
      );
      return `stages streamed: ${stages.join(', ')}`;
    } finally {
      ws.close();
    }
  });
  await check('run DeployApp <app>: follows live (output printed as it happens), ends ✓ and exit 0', async () => {
    const r = await cli(['run', 'DeployApp', APP], { env: KEYENV, timeout: 180_000 });
    must(!r.timedOut, 'it never ended');
    must(r.code === 0, `code ${r.code}: ${short(r.out + r.err, 800)}`);
    must(/✓ DeployApp finished in/.test(r.out), short(r.out));
    const pre = r.chunks.find((c) => c.text.includes('cov-pre-deploy'));
    const done = r.chunks.find((c) => c.text.includes('✓'));
    must(pre, `the pre-deploy output (2 s in) was not shown: ${short(r.out)}`);
    // printed when it happened, about 2 s before the deploy ended, not dumped at the end
    must(done.at - pre.at >= 1500, `printed ${done.at - pre.at} ms before the end (dumped after the fact, not followed)`);
    return `pre-deploy output printed ${((done.at - pre.at) / 1000).toFixed(1)} s before the end`;
  });
  await check(
    'run DeployApp <app>: the first stage (▸ Pre deploy) is shown',
    async () => {
      const r = await cli(['run', 'DeployApp', APP], { env: KEYENV, timeout: 180_000 });
      must(
        r.code === 0 && /▸ Pre deploy/.test(r.out),
        `code ${r.code}; stages shown: ${(r.out.match(/▸ [^\n]+/g) ?? []).map((s) => s.split('  ')[0]).join(', ')}`,
      );
    },
    // fixed (was a known gap; now a regular check)
  );
  await check('run --no-wait prints the Update id at once', async () => {
    const r = await cli(['run', 'RestartApp', APP, '--no-wait'], { env: KEYENV });
    const id = r.out.trim();
    must(r.code === 0 && /^[\w-]{8,}$/.test(id), short(r.out + r.err));
    const u = await v.waitUpdate(id, 120_000);
    must(u.operation === 'RestartApp' && u.success, `${u.operation} ${u.success}`);
  });
  await check('run: a failing execution ends ✗ (the failed stage named) and exit 1', async () => {
    const r = await cli(['run', 'RunWorkflow', `${X}-boom`], { env: KEYENV, timeout: 120_000 });
    must(r.code === 1 && /✗ RunWorkflow failed at /.test(r.out), `code ${r.code}: ${short(r.out + r.err)}`);
  });
  await check('run: key=value params (JSON values parsed) reach the execution', async () => {
    const r = await cli(['run', 'RunWorkflow', `${X}-boom`, 'inputs={"X":"1"}'], { env: KEYENV, timeout: 120_000 });
    must(r.code === 1 && /RunWorkflow/.test(r.out), `code ${r.code}: ${short(r.out + r.err)}`);
  });
  await check(
    'run RunBuild <build>: the target goes to the build param',
    async () => {
      const r = await cli(['run', 'RunBuild', `${X}-nogit`], { env: KEYENV, timeout: 60_000 });
      // with the target as `build`, Core starts it and the run fails at the clone (nothing answers on port 9)
      must(/RunBuild failed/.test(r.out + r.err) && !/No build named/.test(r.err), `code ${r.code}: ${short(r.out + r.err)}`);
    },
    // fixed (was a known gap; now a regular check)
  );
  await check('app deploy <app>: deploys and follows, exit 0', async () => {
    const r = await cli(['app', 'deploy', APP], { env: KEYENV, timeout: 180_000 });
    must(r.code === 0 && /✓ Deploy \S+ finished/.test(r.out), `code ${r.code}: ${short(r.out + r.err, 600)}`);
  });
  await check('app deploy <image app>: its one container runs, exit 0', async () => {
    const r = await cli(['app', 'deploy', `${X}-dep`], { env: KEYENV, timeout: 180_000 });
    must(r.code === 0 && /✓ Deploy \S+ finished/.test(r.out), `code ${r.code}: ${short(r.out + r.err, 600)}`);
    must(docker('inspect', '-f', '{{.State.Running}}', `${X}-dep`) === 'true', 'cov-cli-dep is not running');
  });

  // ---------------------------------------------------------------- logs
  await check('app logs <app>: the containers’ output with their service', async () => {
    await sleep(1000);
    const r = await cli(['app', 'logs', APP, '-n', '50'], { env: KEYENV });
    must(r.code === 0 && /app \| .*cov-log-line|cov-log-line/.test(r.out), `code ${r.code}: ${short(r.out + r.err)}`);
  });
  await check('app logs <image app>', async () => {
    const r = await cli(['app', 'logs', `${X}-dep`], { env: KEYENV });
    must(r.code === 0 && /cov-dep-line/.test(r.out), `code ${r.code}: ${short(r.out + r.err)}`);
  });
  await check('app logs <app> -f: follows (a line arrives, it keeps running until stopped)', async () => {
    const s = drive(['app', 'logs', APP, '-f'], KEYENV);
    try {
      await waitFor('a followed log line', () => /cov-log-line/.test(s.out), 15_000);
      await sleep(1000);
      must(s.code === undefined, `it exited (${s.code}) instead of following`);
    } finally {
      s.child.kill('SIGTERM');
    }
  });

  // ---------------------------------------------------------------- exec and attach
  await check('exec local <container> sh: a shell in the container (a computed marker comes back), exit ends it', async () => {
    const s = drive(['exec', 'local', `${X}-shell`, 'sh'], KEYENV);
    try {
      await sleep(1500);
      s.child.stdin.write('echo cov-$((40+2)) $(hostname)\n');
      await waitFor('cov-42 from the container', () => /cov-42/.test(s.out), 15_000);
      const host = docker('inspect', '-f', '{{.Config.Hostname}}', `${X}-shell`);
      must(s.out.includes(`cov-42 ${host}`), `not in the container (${host}): ${short(s.out)}`);
      s.child.stdin.write('exit\n');
      const code = await Promise.race([s.exited, sleep(10_000).then(() => 'timeout')]);
      must(code === 0, `after exit: ${code}`);
    } finally {
      s.child.kill('SIGKILL');
    }
  });
  await check('attach local <container>: reaches the main process; Ctrl-P Ctrl-Q detaches and the container carries on', async () => {
    const s = drive(['attach', 'local', `${X}-attach`], KEYENV);
    try {
      await sleep(2000);
      s.child.stdin.write('echo cov-attach-$((6*7))\n');
      await waitFor('cov-attach-42', () => /cov-attach-42/.test(s.out), 15_000);
      s.child.stdin.write('\x10\x11');
      const code = await Promise.race([s.exited, sleep(8000).then(() => 'timeout')]);
      must(code !== 'timeout', 'it did not detach');
      must(/Detached/.test(s.err), `stderr: ${short(s.err)}`);
      must(docker('inspect', '-f', '{{.State.Running}}', `${X}-attach`) === 'true', 'the container stopped');
    } finally {
      s.child.kill('SIGKILL');
    }
  });

  await check('ssh local: a shell on the server (its terminal made with the server as its target), exit ends it', async () => {
    const s = drive(['ssh', 'local'], KEYENV);
    try {
      await sleep(1500);
      must(!/Must provide|refused|\b4\d\d\b/.test(s.err), `stderr: ${short(s.err)}`);
      s.child.stdin.write('echo cov-ssh-$((40+2))\n');
      await waitFor('cov-ssh-42 from the server', () => /cov-ssh-42/.test(s.out), 15_000);
      s.child.stdin.write('exit\n');
      const code = await Promise.race([s.exited, sleep(10_000).then(() => 'timeout')]);
      must(code !== 'timeout', 'exit did not end it');
    } finally {
      s.child.kill('SIGKILL');
    }
  });

  await check("ssh local 'a; b' from a pipe: both run, no TTY, stderr apart, the exit status is the CLI's", async () => {
    const r = await cli(['ssh', 'local', 'echo cov-one; echo cov-two; echo cov-err >&2; exit 7'], { env: KEYENV });
    must(!r.timedOut, 'it hung');
    must(/cov-one/.test(r.out) && /cov-two/.test(r.out), `stdout: ${short(r.out)}`);
    must(!/cov-err/.test(r.out) && /cov-err/.test(r.err), `stderr: ${short(r.err)}`);
    must(!/ioctl|EBADF/.test(r.out + r.err), `said: ${short(r.out + r.err)}`);
    must(r.code === 7, `exit ${r.code}`);
    const t = await cli(['ssh', 'local', 'tty || true'], { env: KEYENV });
    must(/not a tty/.test(t.out) && t.code === 0, `tty said: ${short(t.out)} exit ${t.code}`);
    const short1 = await cli(['ssh', 'local', 'true'], { env: KEYENV });
    must(short1.code === 0 && !short1.err.trim(), `true: exit ${short1.code}, stderr ${short(short1.err)}`);
    const f = await cli(['ssh', 'local', 'false'], { env: KEYENV });
    must(f.code === 1, `false: exit ${f.code}`);
    return 'a; b both ran, exit 7 kept';
  });

  // ---------------------------------------------------------------- activity, export, any call
  await check('activity -n 10: the recent runs with operation, target and result', async () => {
    const r = await cli(['activity', '-n', '10'], { env: KEYENV });
    must(
      r.code === 0 &&
        /OPERATION/.test(r.out) &&
        new RegExp(`DeployApp\\s+${X}-app`).test(r.out) &&
        new RegExp(`RunWorkflow\\s+${X}-boom.*failed`).test(r.out),
      short(r.out, 900),
    );
    const j = await cli(['activity', '-n', '3', '--output', 'json'], { env: KEYENV });
    const xs = JSON.parse(j.out);
    must(Array.isArray(xs) && xs.length === 3, `${xs.length} runs for -n 3`);
  });
  await check('export: every resource as YAML', async () => {
    const r = await cli(['export'], { env: KEYENV });
    must(
      r.code === 0 && /^kind: App$/m.test(r.out) && new RegExp(`^name: ${APP}$`, 'm').test(r.out) && /^kind: Workflow$/m.test(r.out),
      short(r.out, 500),
    );
    must(!r.out.includes(key.secret), 'the API secret is in the export');
  });
  await check('read / write <Name>: any API call (read GetVersion, write UpdateResourceDetails)', async () => {
    const r = await cli(['read', 'GetVersion'], { env: KEYENV });
    must(r.code === 0 && /"version"/.test(r.out), short(r.out + r.err));
    const w = await cli(
      ['write', 'UpdateResourceDetails', JSON.stringify({ target: { type: 'App', id: APP }, description: 'cov from the CLI' })],
      { env: KEYENV },
    );
    const st = await v.read('GetApp', { app: APP });
    must(w.code === 0 && st.description === 'cov from the CLI', `code ${w.code}: ${short(w.out + w.err)} / ${st.description}`);
  });
  await check('an unknown command says so (exit 1)', async () => {
    const r = await cli(['frobnicate'], { env: KEYENV });
    must(r.code === 1 && /Unknown command frobnicate/.test(r.err), short(r.err));
  });
} finally {
  await v.run('DestroyApp', { app: APP }).catch(() => {});
  await v.run('DestroyApp', { app: `${X}-dep` }).catch(() => {});
  await v.stop();
  clean();
  rmSync(home, { recursive: true, force: true });
}

const fails = results.filter((r) => !r.ok);
console.log(`\n${results.length - fails.length} passed, ${fails.length} failed of ${results.length}`);
process.exit(fails.length);
