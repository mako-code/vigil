// What scripts/ci-local.mjs and scripts/release-local.mjs share: a clean checkout of one commit in a temporary git
// worktree, the sandboxed Docker (dind) they use, and running a step with its output kept to a file.
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
/** The tests' own Docker (CLAUDE.md › Running). These scripts never start, stop or restart it. */
export const DIND = process.env.VIGIL_CI_DIND ?? 'tcp://127.0.0.1:23750';

export const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Process groups of running steps, killed when the script is interrupted. */
const running = new Set();
const cleanups = [];
/** Something to undo when the script ends or is interrupted (the worktree, what a job made). */
export const onExit = (fn) => cleanups.push(fn);
const stop = (sig) => {
  for (const pid of running) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
  }
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      fn();
    } catch {}
  }
  process.exit(sig === 'SIGINT' ? 130 : 143);
};
process.once('SIGINT', () => stop('SIGINT'));
process.once('SIGTERM', () => stop('SIGTERM'));

/** The commit `ref` names, checked out alone in a fresh worktree (uncommitted edits never reach it). */
export const worktree = (ref, label) => {
  const sha = git('rev-parse', '--verify', `${ref}^{commit}`);
  const dir = mkdtempSync(join(tmpdir(), `vigil-${label}-${sha.slice(0, 9)}-`));
  git('worktree', 'add', '--detach', '--force', dir, sha);
  let gone = false;
  const remove = () => {
    if (gone) return;
    gone = true;
    try {
      git('worktree', 'remove', '--force', dir);
    } catch {
      rmSync(dir, { recursive: true, force: true });
    }
    try {
      git('worktree', 'prune');
    } catch {}
  };
  onExit(remove);
  return { sha, short: sha.slice(0, 9), dir, remove };
};

/** The dind answers (it is never started here: CLAUDE.md says how). */
export const dindUp = () => {
  try {
    execFileSync('docker', ['-H', DIND, 'info', '--format', '{{.ServerVersion}}'], { stdio: 'pipe', timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
};

/**
 * The address the host reaches the dind's published ports at. The dind publishes only its own 2375 on the host's
 * loopback; what a container inside it publishes is on the dind's own address, which the host can route to on a
 * Docker that gives containers a routable address (the dind container's IP on the host's engine). VIGIL_CI_DIND_ADDR
 * sets it when that is not the case.
 */
export const dindAddr = () => {
  if (process.env.VIGIL_CI_DIND_ADDR) return process.env.VIGIL_CI_DIND_ADDR;
  const env = { ...process.env };
  delete env.DOCKER_HOST;
  const quiet = { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
  let ip = '';
  try {
    ip = execFileSync('docker', ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', 'vigil-dev-dind'], quiet)
      .trim()
      .split(/\s+/)[0];
  } catch {}
  // the container's own address where this machine routes to it, else the name a Docker in a VM gives it
  for (const addr of [ip, 'vigil-dev-dind.orb.local'].filter(Boolean)) {
    try {
      execFileSync('curl', ['-fsS', '-m', '3', '-o', '/dev/null', `http://${addr}:2375/_ping`], quiet);
      return addr;
    } catch {}
  }
  return ip || '127.0.0.1';
};

/** The environment a step gets: the caller's, without anything that would point it at another Docker or Core. */
export const cleanEnv = (extra = {}) => {
  const env = {};
  for (const [k, v] of Object.entries(process.env))
    if (!k.startsWith('VIGIL_') && k !== 'DOCKER_HOST' && k !== 'DOCKER_CONTEXT') env[k] = v;
  return { ...env, CI: 'true', ...extra };
};

/**
 * Runs a script with `bash -e`, as GitHub runs a `run:` step that names no shell (no pipefail: `curl … | grep -q`
 * passes there), in `cwd`, its output to `logFile`.
 * Resolves to { ok, code, ms }. `timeoutMs` kills the whole group.
 */
export const runBash = (script, { cwd, env, logFile, timeoutMs = 0 }) =>
  new Promise((resolve) => {
    const out = createWriteStream(logFile, { flags: 'a' });
    const t0 = Date.now();
    const child = spawn('bash', ['--noprofile', '--norc', '-e', '-c', script], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.add(child.pid);
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {}
        }, timeoutMs)
      : null;
    child.on('close', (code) => {
      running.delete(child.pid);
      if (timer) clearTimeout(timer);
      if (timedOut) out.write(`\n[timed out after ${Math.round(timeoutMs / 1000)} s]\n`);
      out.end(() => resolve({ ok: code === 0 && !timedOut, code, ms: Date.now() - t0 }));
    });
  });

export const tail = (file, n = 60) => {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-n).join('\n');
  } catch {
    return '';
  }
};

export const secs = (ms) =>
  ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
