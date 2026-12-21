/**
 * Core's own host is served by the Go agent (agent/, `vigil-agent`) as a child process: Core starts it, it listens on a
 * unix socket in a temporary folder of Core's (0600 in a 0700 folder: no other user of the host reaches it), and Core dials it
 * like any inbound agent. Both keys are pinned before anything is said: Core hands the agent its own public key
 * (VIGIL_CORE_PUBLIC_KEYS), and Core trusts only the key in the agent's own keys folder, which Core made. Core's key is
 * read when it is used: after Core's key is rotated Core dials with the new one, and an agent started
 * with the old one that refuses it is started again with the new. A child that
 * dies is started again (1 s, doubling to 30 s); it ends with Core, however Core ends (its stdin is a pipe Core holds).
 * Its log lines go to Core's log as it wrote them, each with `agent:` in front (log.ts `agentLine`).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { dial, keepAlive, type Session, type WsLike } from '@vigil/shared/node/handshake';
import { identityFromPem, loadOrCreateIdentity } from '@vigil/shared/node/keys';
import type { RpcPeer } from '@vigil/shared';
import { agentLine, log as coreLog } from './log.ts';

/** The settings of Core's environment that are its agent's too (everything else VIGIL_* is Core's own, never passed). */
const AGENT_SETTINGS = [
  'PULL_POLICY',
  'DOCKER',
  'MSB_BIN',
  'MSB_HYPERVISOR',
  'DISABLE_TERMINALS',
  'DISABLE_CONTAINER_TERMINALS',
  'DEFAULT_TERMINAL_COMMAND',
  'ALLOWED_PATHS',
  'IGNORE_MOUNTS',
  'PROC_DIR',
  'STATS_INTERVAL_MS',
  'SCANNER_IMAGE',
  'SCANNER_CACHE_VOLUME',
  'VOLUME_BACKUP_DIR',
  'HELPER_IMAGE',
  'SELF_CONTAINER',
  'PING_SECONDS',
  'VERSION',
  'LOG_FORMAT',
];

const HERE = dirname(fileURLToPath(import.meta.url));

/** Where the agent's binary is: VIGIL_AGENT_BIN, this checkout's agent/bin (npm run agent:go), the image's, then PATH. */
export function agentBinary(set = process.env.VIGIL_AGENT_BIN): string {
  if (set) return set;
  for (const p of [join(HERE, '../../../agent/bin/vigil-agent'), '/usr/local/bin/vigil-agent']) if (existsSync(p)) return p;
  return 'vigil-agent';
}

export interface LocalAgentOptions {
  /** the agent's root (its keys are in <root>/keys) */
  root: string;
  /** Core's identity and version now (asked at every dial and every start: Core's key can be rotated) */
  core: () => { identity: Parameters<typeof dial>[1]; version: string };
  /** a connection is up (or gone: null, with why) */
  onConnection: (c: { peer: RpcPeer; ws: WebSocket; version?: string; session: Session } | null, why?: string, gone?: RpcPeer) => void;
  /** every line, Core's own about its agent and the agent's, as text (tests); unset: Core's log */
  log?: (line: string) => void;
}

/** The socket in a folder of its own (0700, made for this Core), short enough for the platform (macOS: 104 bytes). */
function socketPath(): { path: string; tmp: string } {
  const tmp = mkdtempSync(join(tmpdir(), 'vigil-a-'));
  return { path: join(tmp, 'a.sock'), tmp };
}

/**
 * What Core's environment holds of a cloud's credentials is Core's, never its agent's (the agent hands its
 * environment to everything it runs: an app's commands, `docker compose`). Build machines read theirs from Vigil's own
 * names (VIGIL_AWS_ACCESS_KEY_ID and the three beside it), which never reach the agent either.
 */
const CLOUD_CREDENTIAL_ENV =
  /^(AWS_|AZURE_|ARM_|GOOGLE_|GCLOUD_|GCP_|CLOUDSDK_|DIGITALOCEAN_|HCLOUD_|CLOUDFLARE_|CF_API_|OCI_|ALICLOUD_|ALIBABA_CLOUD_|LINODE_|VULTR_|SCW_|TF_VAR_|TF_TOKEN_)|^(GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|NPM_TOKEN|DO_API_TOKEN)$/;

export function childEnv(over: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith('VIGIL_') && !CLOUD_CREDENTIAL_ENV.test(k)) env[k] = v;
  for (const k of AGENT_SETTINGS) {
    const v = process.env[`VIGIL_${k}`];
    if (v !== undefined) env[`VIGIL_${k}`] = v;
  }
  return { ...env, ...over };
}

/** Start and keep Core's own agent; answers a stop. */
export function startLocalAgentProcess(o: LocalAgentOptions): { stop: () => void } {
  // what Core says of its agent is Core's line; what the agent prints is the agent's, kept as it wrote it
  const own = (level: 'info' | 'warn', line: string) => (o.log ? o.log(`agent: ${line}`) : coreLog[level](line));
  const theirs = (line: string) => (o.log ? o.log(`agent: ${line}`) : agentLine(line));
  const keys = join(o.root, 'keys');
  mkdirSync(o.root, { recursive: true, mode: 0o700 });
  // the agent's identity is made here when there is none, so Core knows the key it pins before the agent starts
  loadOrCreateIdentity(keys, 'agent.pem');
  const agentPub = () => {
    try {
      return identityFromPem(readFileSync(join(keys, 'agent.pem'), 'utf8')).pub;
    } catch {
      return '';
    }
  };
  const sock = socketPath();
  let stopped = false;
  let child: ChildProcess | null = null;
  let ws: WebSocket | null = null;
  let delay = 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** the Core key the running child was started with */
  let startedWith = '';

  const lines = (each: (line: string) => void) => {
    let carry = '';
    return (d: Buffer) => {
      const t = carry + d.toString('utf8');
      const parts = t.split('\n');
      carry = parts.pop() ?? '';
      for (const l of parts) if (l.trim()) each(l);
    };
  };

  const connect = (p: ChildProcess) => {
    if (stopped || child !== p) return;
    const s = new WebSocket(`ws+unix://${sock.path}:/`, { maxPayload: 64 * 1024 * 1024, handshakeTimeout: 10_000 });
    ws = s;
    let session: Session | null = null;
    let silent = '';
    s.on('open', async () => {
      try {
        const want = agentPub();
        const me = o.core();
        session = await dial(s as unknown as WsLike, me.identity, {
          role: 'core',
          version: me.version,
          trust: (pub: string) => !!want && Buffer.from(pub.trim(), 'base64').equals(Buffer.from(want, 'base64')),
          handlers: {},
        });
        delay = 1000;
        o.onConnection({ peer: session.peer, ws: s, version: session.peerVersion, session });
        keepAlive(s, { onDead: (ms) => (silent = `This host's agent has not answered for ${Math.round(ms / 1000)} s`) });
      } catch (e) {
        own('warn', `Core could not connect to its own agent: ${(e as Error).message}`);
        s.close();
        // it was started with a key Core has since rotated away from, and was not there to be told the new one: it is
        // started again with Core's key as it is now
        if (!stopped && child === p && startedWith !== o.core().identity.pub) {
          own('info', "This host's agent was started with Core's previous key: starting it again with the new one");
          p.kill('SIGTERM');
        }
      }
    });
    s.on('error', () => {});
    s.on('close', () => {
      if (session) o.onConnection(null, silent || "This host's agent closed the connection", session.peer);
      if (stopped || child !== p) return;
      // the child still runs: dial it again
      timer = setTimeout(() => connect(p), 500);
    });
  };

  const start = () => {
    if (stopped) return;
    rmSync(sock.path, { force: true });
    const bin = agentBinary();
    startedWith = o.core().identity.pub;
    const p = spawn(bin, [], {
      env: childEnv({
        VIGIL_ROOT_DIR: o.root,
        VIGIL_KEYS_DIR: keys,
        VIGIL_SOCKET: sock.path,
        VIGIL_PORT: '0',
        VIGIL_CORE_PUBLIC_KEYS: startedWith,
        VIGIL_EXIT_WITH_STDIN: '1',
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child = p;
    let dialled = false;
    p.stdout!.on(
      'data',
      lines((l) => {
        theirs(l);
        // it says when it listens; then Core dials it
        if (!dialled && /Listening for Core on/.test(l)) {
          dialled = true;
          connect(p);
        }
      }),
    );
    p.stderr!.on('data', lines(theirs));
    p.stdin!.on('error', () => {});
    p.on('error', (e) => own('warn', `${bin} did not start: ${e.message}. Build it (npm run agent:go) or set VIGIL_AGENT_BIN.`));
    p.on('exit', (code, signal) => {
      if (child !== p) return;
      child = null;
      ws?.close();
      if (stopped) return;
      own('warn', `This host's agent stopped (${signal ?? `exit ${code}`}); starting it again in ${Math.round(delay / 1000)} s`);
      timer = setTimeout(start, delay);
      delay = Math.min(delay * 2, 30_000);
    });
  };
  start();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    ws?.close();
    if (child && child.exitCode === null) child.kill('SIGTERM');
    rmSync(sock.tmp, { recursive: true, force: true });
  };
  // however Core ends, its agent goes with it (its stdin closes too, which it watches)
  process.once('exit', () => {
    if (child && child.exitCode === null) child.kill('SIGTERM');
    rmSync(sock.tmp, { recursive: true, force: true });
  });
  return { stop };
}
