/**
 * End-to-end test harness: a real Core in a child process (its own port and data dir, its embedded agent on the
 * sandboxed dind at tcp://127.0.0.1:23750), an admin signed up, and a client that speaks the API like the UI.
 *
 *   const v = await startCore({});                      // a free port and a data dir of its own
 *   const s = await v.write('CreateApp', { name: 't-x', config: { server_id: 'local', compose } });
 *   const u = await v.run('DeployApp', { app: s.id });     // starts it and waits for the run to finish
 *   assert.ok(u.success, v.logsOf(u));
 *   await v.stop();
 */
import { DIND } from './dind.ts';
import { parseTestResponse, observedTest } from './api-traffic.ts';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export { RUN, runPort } from './dind.ts';

const ROOT = join(import.meta.dirname, '../../..');

/** Let the test process handle idle HTTP socket closures while a host command runs. */
export function runHostCommand(file: string, args: string[], env: NodeJS.ProcessEnv, input?: string) {
  return new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = execFile(file, args, { cwd: ROOT, env, timeout: 30_000, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) return resolve({ status: 0, stdout, stderr });
      if (error.killed || typeof error.code !== 'number') return reject(error);
      resolve({ status: error.code, stdout, stderr });
    });
    child.stdin?.end(input);
  });
}

/**
 * The Go agent's binary (agent/bin/vigil-agent, as `npm run agent:go` builds it; `pretest` builds it before the suite).
 * Built here when missing, so a single test file runs on its own too. Core's own agent is the same binary.
 */
export function agentBin(): string {
  const bin = process.env.VIGIL_AGENT_BIN || join(ROOT, 'agent/bin/vigil-agent');
  if (!existsSync(bin)) execFileSync(process.execPath, [join(ROOT, 'scripts/agent-go.mjs')], { cwd: ROOT, stdio: 'inherit' });
  return bin;
}
// an agent (standalone, or Core's embedded one) makes MSB_HOME 0700 when it starts. Every agent and
// Core a test starts inherits this process's environment, so none of them looks at this machine's ~/.microsandbox
// (a folder that is not there: nothing is made or changed).
process.env.MSB_HOME = join(tmpdir(), 'vigil-test-no-msb-home');
// and none runs this machine's msb (on PATH, or msb's own install): a test that wants one gives the stand-in
// (fake-msb.ts) in its env
process.env.VIGIL_MSB_BIN ||= '/nonexistent/msb';

export interface Vigil {
  url: string;
  port: number;
  dataDir: string;
  cookie: string;
  proc: ChildProcess;
  output: () => string;
  read<T = any>(name: string, params?: object): Promise<T>;
  write<T = any>(name: string, params?: object): Promise<T>;
  execute<T = any>(name: string, params?: object): Promise<T>;
  /** start an execution and wait for its run to complete (default 180 s) */
  run(name: string, params?: object, timeoutMs?: number): Promise<any>;
  waitUpdate(id: string, timeoutMs?: number): Promise<any>;
  logsOf(u: any): string;
  /** raw fetch with the session cookie */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** a second client signed in as another user */
  as(username: string, password: string): Promise<Pick<Vigil, 'read' | 'write' | 'execute' | 'cookie'>>;
  stop(): Promise<void>;
}

/**
 * The port a test's Core listens on. Unset: one the OS hands out free at that moment (a listener on port 0, closed
 * again), so files that run at the same time, and suites from other checkouts on the same machine, never meet on a
 * port; the number a test passes is only its label (its data dir's name). VIGIL_TEST_PORT_BASE keeps a run inside a
 * range of its own instead: each Core started takes the next of VIGIL_TEST_PORT_COUNT ports from it (ten unless set),
 * counted per file, so it suits one file or --test-concurrency=1. VIGIL_TEST_DATA_PREFIX is a path prefix for the data
 * dirs (unset: the system's temporary folder).
 */
let nextPort = 0;
const FREE_PORT =
  "const s=require('node:net').createServer().listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})";
export const freePort = () => Number(execFileSync(process.execPath, ['-e', FREE_PORT], { encoding: 'utf8' }));
export const testPort = (_label: number) =>
  process.env.VIGIL_TEST_PORT_BASE
    ? Number(process.env.VIGIL_TEST_PORT_BASE) + (nextPort++ % (Number(process.env.VIGIL_TEST_PORT_COUNT) || 10))
    : freePort();
export const testDataDir = (port: number) =>
  mkdtempSync(process.env.VIGIL_TEST_DATA_PREFIX ? `${process.env.VIGIL_TEST_DATA_PREFIX}${port}-` : join(tmpdir(), `vigil-test-${port}-`));

/**
 * fetch, once more when the connection was reset before any answer. A test that blocks its own event loop (a
 * synchronous `docker pull` or push) can come back to a kept-alive socket Core closed meanwhile (Node's 5 s
 * keep-alive): the request goes out on it and is reset unread, so Core never saw it and sending it again is safe.
 * Any other failure, and every answer, is the test's.
 */
async function post(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code;
    if (code !== 'ECONNRESET' && code !== 'UND_ERR_SOCKET') throw e;
    return fetch(input, init);
  }
}

/**
 * `dataDir` starts Core on a data dir a test kept from an earlier Core (`keep`): a restart. Sign-ups are open (with an
 * admin's approval) in a test's Core, as most tests make their people by signing them up; a fresh install has them
 * off, which a test of that asks for with `env: { VIGIL_SIGN_UPS: 'off' }` (and `VIGIL_SECURITY_POLICY: ''` for the
 * password rules as shipped).
 */
export async function startCore(o: {
  port?: number;
  env?: Record<string, string>;
  admin?: [string, string];
  keep?: boolean;
  dataDir?: string;
  approveSignUps?: boolean;
}): Promise<Vigil> {
  const dataDir = o.dataDir ?? testDataDir(o.port ?? 0);
  const port = testPort(o.port ?? 0);
  let out = '';
  const preload = observedTest ? ['--import', new URL('./api-traffic.ts', import.meta.url).href] : [];
  const proc = spawn(process.execPath, [...preload, join(ROOT, 'packages/core/src/main.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      ...(observedTest ? { VIGIL_TEST_API_SOURCE: observedTest } : {}),
      DOCKER_HOST: DIND,
      VIGIL_DATA_DIR: dataDir,
      VIGIL_PORT: String(port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_TAILSCALE_SERVE: 'off',
      VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
      VIGIL_MONITORING_INTERVAL_S: '2',
      VIGIL_LOCAL_SERVER_NAME: 'local',
      // a test's Core never reads Vigil's release channel by itself (tests need no network)
      VIGIL_UPDATE_CHECK: 'false',
      // msb's home is the test Core's own (the agent makes it 0700 when it starts): never this machine's ~/.microsandbox
      MSB_HOME: join(dataDir, 'msb'),
      // a fresh Core makes its own admin; a test's is given by the environment (signed in below)
      VIGIL_INIT_ADMIN_USERNAME: (o.admin ?? ['admin'])[0],
      VIGIL_INIT_ADMIN_PASSWORD: (o.admin ?? ['', 'test-admin-pw'])[1],
      VIGIL_SIGN_UPS: 'approval',
      // ...and a test's people are named for what they do, with passwords made from their names ("ada-password-1"):
      // the policy's "no username inside the password" is off here (policy-unit and policy-api test it as shipped)
      VIGIL_SECURITY_POLICY: '{"password":{"block_username":false}}',
      ...o.env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const url = `http://127.0.0.1:${port}`;
  // Under parallel builds a cold start can take longer. If setup fails, no caller has
  // received stop() yet, so the fixture must close its own process and temporary files.
  let cookie: string;
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      // a Core that could not take its port has gone: never sign up on whatever else answers there
      if (proc.exitCode !== null || proc.signalCode !== null) throw new Error(`Core exited before it answered:\n${out}`);
      try {
        const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2_000) });
        if (r.ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
      if (Date.now() >= deadline) throw new Error(`Core did not start:\n${out}`);
    }
    const [user, pass] = o.admin ?? ['admin', 'test-admin-pw'];
    const signin = await fetch(`${url}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: user, password: pass }),
    });
    cookie = (signin.headers.get('set-cookie') ?? '').split(';')[0];
    if (!cookie) throw new Error(`Sign-in failed: ${signin.status} ${await signin.text()}`);
  } catch (error) {
    await stop(!o.dataDir && !o.keep);
    throw error;
  }

  async function stop(clean: boolean) {
    if (proc.exitCode === null && proc.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        proc.kill('SIGTERM');
      });
    }
    // (an agent on its way out may write one more file as the folder goes)
    if (clean) rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }

  const call =
    (c: string) =>
    async <T>(kind: string, name: string, params: object = {}): Promise<T> => {
      const r = await post(`${url}/api/v1/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: c },
        body: JSON.stringify(params),
      });
      const text = await r.text();
      const data = parseTestResponse(r, text);
      if (!r.ok) throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${data?.error ?? text}`), { status: r.status });
      return data as T;
    };
  const c = call(cookie);
  const v: Vigil = {
    url,
    port,
    dataDir,
    cookie,
    proc,
    output: () => out,
    read: (n, p) => c('read', n, p),
    write: (n, p) => c('write', n, p),
    execute: (n, p) => c('execute', n, p),
    async waitUpdate(id, timeoutMs = 180_000) {
      const t0 = Date.now();
      // Most runs finish in a few milliseconds. Back off for real builds and deploys.
      let delay = 25;
      for (;;) {
        const u = await c<any>('read', 'GetRun', { id });
        if (u.status === 'Complete') return u;
        if (Date.now() - t0 > timeoutMs)
          throw new Error(`Update ${id} (${u.operation}) did not finish in ${timeoutMs} ms:\n${v.logsOf(u)}`);
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 400);
      }
    },
    async run(name, params = {}, timeoutMs) {
      const u = await c<any>('execute', name, params);
      return v.waitUpdate(u.id, timeoutMs);
    },
    logsOf: (u) =>
      (u?.logs ?? []).map((l: any) => `[${l.success ? 'ok' : 'FAIL'}] ${l.stage}: ${l.command}\n${l.stdout}${l.stderr}`).join('\n'),
    fetch: (path, init = {}) => fetch(`${url}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } }),
    async as(username, password) {
      const made = await fetch(`${url}/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      // a sign-up waits for an admin (the policy: sign-ups with approval). `approveSignUps`: this test's admin lets
      // each of its people in as it signs them up
      if (o.approveSignUps && made.ok && ((await made.json().catch(() => null)) as { pending?: boolean } | null)?.pending)
        await c('write', 'UpdateUserCreateRights', { user: username, enabled: true }).catch(() => {});
      const r = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const ck = (r.headers.get('set-cookie') ?? '').split(';')[0];
      const cc = call(ck);
      return { cookie: ck, read: (n, p) => cc('read', n, p), write: (n, p) => cc('write', n, p), execute: (n, p) => cc('execute', n, p) };
    },
    stop: () => stop(!o.keep),
  };
  if (o.env?.VIGIL_LOCAL_AGENT === 'false') return v;
  // the local server is connected once the monitor has seen it
  for (let i = 0; i < 50; i++) {
    const s = await v.read<any[]>('ListServers').catch(() => []);
    if (s[0]?.state === 'Ok') break;
    await new Promise((r) => setTimeout(r, 200));
  }
  return v;
}

/**
 * A stored secret's value as this client may read it now (RevealSecret, one value, recorded): the value, or
 * `********` when it may not (no Reveal, or secrets not unlocked), as a list shows it.
 */
export const secretValue = (
  c: Pick<Vigil, 'write'>,
  name: string,
  o: { path?: string; env?: string; target?: { type: string; id: string } } = {},
): Promise<string> =>
  c.write<{ value: string }>('RevealSecret', { name, ...o }).then(
    (r) => r.value,
    (e: Error & { status?: number }) => (e.status === 403 ? '********' : Promise.reject(e)),
  );
/** The stored secrets this client is shown (never a secret's value), by name: every folder, or one. */
export const storedSecrets = async (c: Pick<Vigil, 'read'>, path?: string): Promise<any[]> =>
  (await c.read<{ secrets: any[] }>('ListStoredSecrets', path ? { path } : {})).secrets;
