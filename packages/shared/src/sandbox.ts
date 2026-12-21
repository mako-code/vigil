/**
 * Sandboxes: microVMs run by microsandbox (`msb`) on a server, each its own kernel booted from an OCI image. There is
 * no msb server: the agent on each host drives the `msb` CLI. This file is the contract both ends share: the config a
 * person sets (a resource's config fields), what an agent says about msb and its sandboxes, the agent methods, and the
 * small pure helpers (names, port and mount lines, the state a status word means) both ends use.
 */
import { z } from 'zod';
import type { Log } from './entities.ts';
import type { LogLine } from './docker.ts';
import { hasSecretRef } from './text.ts';

// ------------------------------------------------------------------ config
export const SandboxNetworkSchema = z.object({
  /** outbound internet. On: msb's default (the public internet, private ranges and the host blocked). Off: nothing
   *  leaves but what `allow` names. Published ports keep working either way. */
  enabled: z.boolean().default(true),
  /** with the network off: the only destinations it may reach (example.com, *.example.com, an IP or a CIDR); DNS
   *  is allowed with them */
  allow: z.array(z.string()).default([]),
  /** with the network on: destinations it may not reach */
  deny: z.array(z.string()).default([]),
});
export type SandboxNetwork = z.infer<typeof SandboxNetworkSchema>;

export const SandboxConfigSchema = z.object({
  server_id: z.string().default(''),
  /** the name msb knows it by; empty uses the resource's name */
  sandbox_name: z.string().default(''),
  /** any OCI image: alpine, python:3.12, ghcr.io/org/app:tag */
  image: z.string().default('alpine'),
  cpus: z.number().int().min(1).max(64).default(1),
  memory_mib: z.number().int().min(128).max(1_048_576).default(512),
  /** the root disk; 0 leaves it to msb (4 GiB) */
  root_disk_mib: z.number().int().min(0).max(16_777_216).default(4096),
  /** KEY=value lines. A value of `${{ secrets.NAME }}` takes a secret or plain value */
  environment: z.string().default(''),
  /** [bind:]host:guest[/udp] lines; bound to 127.0.0.1 unless a bind address is given (0.0.0.0: every interface) */
  ports: z.string().default(''),
  /** host path or named volume, then the guest path, then :ro (read only): one per line */
  mounts: z.string().default(''),
  network: SandboxNetworkSchema.default({ enabled: true, allow: [], deny: [] }),
  /** where commands run; empty is the image's */
  workdir: z.string().default(''),
  /** runs as the sandbox's main process (detached); empty boots it idle, for commands and terminals */
  command: z.string().default(''),
  /** stop it after this many idle minutes; 0 never */
  idle_timeout_minutes: z.number().int().min(0).max(525_600).default(0),
  /** stop it this many minutes after it starts; 0 never */
  max_duration_minutes: z.number().int().min(0).max(525_600).default(0),
  /** KEY=value lines, kept on the sandbox (msb labels) */
  labels: z.string().default(''),
  alerts_on: z.boolean().default(true),
  links: z.array(z.string()).default([]),
  skip_secret_interp: z.boolean().default(false),
});
export type SandboxConfig = z.infer<typeof SandboxConfigSchema>;

/** The states a sandbox shows. msb's own words (Running, Stopped, Crashed, Paused, Draining, Starting) plus Vigil's. */
export type SandboxState =
  | 'Deploying'
  | 'Starting'
  | 'Running'
  | 'Paused'
  | 'Draining'
  | 'Stopping'
  | 'Restarting'
  | 'Removing'
  | 'Stopped'
  | 'Crashed'
  | 'NotDeployed'
  | 'Unknown';

// ------------------------------------------------------------------ names, lines, words
/**
 * A name msb takes for a sandbox: lower-case letters, digits, dots, dashes and underscores, starting with a letter or
 * digit. lower case only. On a case-insensitive filesystem (macOS) msb finds a sandbox's folder (its
 * logs) under any case of its name, so `ABC` would read `abc`'s.
 */
export const SANDBOX_NAME = /^[a-z0-9][a-z0-9_.-]{0,127}$/;
/**
 * A sandbox's image is msb's positional argument, so it must be an OCI reference and nothing else
 * (`alpine`, `alpine:3.20`, `ghcr.io/owner/name:1.0`, `localhost:5000/app@sha256:…`): never a flag (`--conf=…`), a host
 * path (`/`, `./rootfs`, `~/x`) or anything with `=`.
 */
export const SANDBOX_IMAGE =
  /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[0-9]{1,5})?(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@[a-z0-9]+(?:[+._-][a-z0-9]+)*:[a-f0-9]{32,})?$/;
/** The label each sandbox Vigil makes carries: its resource's id. */
export const SANDBOX_LABEL = 'vigil.sandbox';

/** msb's status word as the state Vigil shows (an unknown word reads as stopped, never as running). Pure. */
export function sandboxStateOf(status: string | undefined | null): SandboxState {
  switch ((status ?? '').toLowerCase()) {
    case 'running':
      return 'Running';
    case 'paused':
      return 'Paused';
    case 'draining':
      return 'Draining';
    case 'starting':
    case 'created':
      return 'Starting';
    case 'crashed':
      return 'Crashed';
    case '':
      return 'NotDeployed';
    default:
      return 'Stopped';
  }
}

/** Text lines without comments, a leading "- " and wrapping quotes. */
const cleanLines = (t: string) =>
  (t ?? '')
    .split('\n')
    .map((l) =>
      l
        .trim()
        .replace(/^-\s+/, '')
        .replace(/^(["'])(.*)\1$/, '$2')
        .trim(),
    )
    .filter((l) => l && !l.startsWith('#'));

const PORT = /^(?:(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):)?(\d{1,5})(?:-(\d{1,5}))?:(\d{1,5})(?:-(\d{1,5}))?(?:\/(tcp|udp))?$/;
/**
 * Port lines as msb takes them ([bind:]host[-end]:guest[-end][/tcp|udp]), checked: ports 1 to 65535, ranges of equal
 * length. A line with a secret reference is passed on (it is checked once filled in). Pure.
 */
export function portLines(text: string): { ports: string[]; errors: string[] } {
  const ports: string[] = [];
  const errors: string[] = [];
  for (const l of cleanLines(text)) {
    if (hasSecretRef(l)) {
      ports.push(l);
      continue;
    }
    const m = PORT.exec(l);
    const n = (s?: string) => (s === undefined ? undefined : Number(s));
    const ok = (p?: number) => p === undefined || (p >= 1 && p <= 65535);
    if (
      !m ||
      ![n(m[2]), n(m[3]), n(m[4]), n(m[5])].every(ok) ||
      !!m[3] !== !!m[5] ||
      (m[3] && Number(m[3]) - Number(m[2]) !== Number(m[5]) - Number(m[4])) ||
      (m[3] && Number(m[3]) < Number(m[2]))
    ) {
      errors.push(`"${l}" is not a port msb takes: host:guest, 127.0.0.1:8080:80, 0.0.0.0:53:53/udp or 8000-8002:80-82`);
      continue;
    }
    ports.push(l);
  }
  return { ports, errors };
}

/** Mount lines (source:guest[:ro|:rw]): the source is a host path (absolute) or a named volume. Pure. */
export function mountLines(text: string): { mounts: string[]; errors: string[] } {
  const mounts: string[] = [];
  const errors: string[] = [];
  for (const l of cleanLines(text)) {
    if (hasSecretRef(l)) {
      mounts.push(l);
      continue;
    }
    const parts = l.split(':');
    const mode = parts.length === 3 ? parts[2] : undefined;
    const [src, dest] = parts;
    const okSrc = !!src && (src.startsWith('/') || /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(src));
    if (parts.length < 2 || parts.length > 3 || !okSrc || !dest?.startsWith('/') || (mode !== undefined && !['ro', 'rw'].includes(mode))) {
      errors.push(`"${l}" is not a mount: /host/path:/guest/path, a-volume:/data or /srv/src:/app:ro`);
      continue;
    }
    mounts.push(l);
  }
  return { mounts, errors };
}

/** KEY=value lines as a map (quotes around a value dropped). Pure. */
export function keyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of cleanLines(text)) {
    const at = l.indexOf('=');
    const k = (at < 0 ? l : l.slice(0, at)).trim();
    if (!k) continue;
    out[k] =
      at < 0
        ? ''
        : l
            .slice(at + 1)
            .trim()
            .replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

/** A published port as msb lists it ("127.0.0.1:8080->80/tcp"), and whether it is reachable from other hosts. Pure. */
export function parsePublished(s: string): { bind: string; host: number; guest: number; protocol: string; public: boolean } | null {
  const m = /^(?:(.*):)?(\d+)(?:-\d+)?->(\d+)(?:-\d+)?(?:\/(\w+))?$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const bind = (m[1] ?? '127.0.0.1').replace(/^\[|\]$/g, '');
  return {
    bind,
    host: Number(m[2]),
    guest: Number(m[3]),
    protocol: m[4] ?? 'tcp',
    public: !['127.0.0.1', '::1', 'localhost'].includes(bind),
  };
}

// ------------------------------------------------------------------ what an agent says
/** One sandbox as msb lists it (`msb ls` and `msb ps -a`, merged). */
export interface MsbSandbox {
  name: string;
  /** msb's status word: Running, Stopped, Crashed, Paused, Draining, Starting, Created */
  status: string;
  image: string;
  command?: string;
  cpus?: number;
  max_cpus?: number;
  memory_mib?: number;
  max_memory_mib?: number;
  /** "127.0.0.1:8080->80/tcp" */
  ports: string[];
  /** ms since epoch */
  created_at?: number;
}

export interface MsbList {
  /** msb is installed here (it may still lack a hypervisor) */
  available: boolean;
  sandboxes: MsbSandbox[];
  /** why there is no listing (msb missing, or it failed this time) */
  error?: string;
  at: number;
}

export interface MsbDoctorRow {
  status: 'pass' | 'info' | 'warn' | 'fail';
  label: string;
  value: string;
  detail: string[];
}

/** Why a server cannot run sandboxes, as a code (the agent's English is `reason`; the UI's words are `sandbox.why.*`). */
export type MsbReasonCode =
  | 'binNotExecutable'
  | 'notInstalled'
  | 'noAnswer'
  | 'kvmDenied'
  | 'noKvm'
  | 'intelMac'
  | 'macNoHypervisor'
  | 'unsupportedPlatform'
  | 'doctorFailed'
  | 'doctorCheckFailed';

/** What a server can do with microsandbox, in plain words when it cannot. */
export interface MsbCapability {
  /** the msb binary was found and answers */
  installed: boolean;
  /** installed and a hypervisor is usable: sandboxes can run here */
  available: boolean;
  bin?: string;
  version?: string;
  hypervisor: { ok: boolean; kind: 'kvm' | 'hvf' | 'none'; detail: string; code?: MsbReasonCode; params?: Record<string, string> };
  doctor?: { ok: boolean; rows: MsbDoctorRow[] };
  /** why sandboxes cannot run here, for a person (in English, as an older UI shows it) */
  reason?: string;
  /** the same as a stable code and its values, so the UI says it in the person's language (`sandbox.why.<code>`);
   * what msb itself said stays in its own words (`said`, `check`) */
  reason_code?: MsbReasonCode;
  reason_params?: Record<string, string>;
  /** (from Core) the reason as one of Core's messages, `reason_code` said in the reader's language */
  reason_said?: { code: string; params?: Record<string, unknown> };
  platform: string;
  arch: string;
  checked_at: number;
}

export interface MsbMetrics {
  name: string;
  /** running, stalled, exited */
  state: string;
  cpus: number;
  /** busy cores as a percentage of one core (msb's cpu_percent) */
  cpu_percent: number;
  memory_bytes: number;
  memory_limit_bytes: number;
  memory_available_bytes?: number;
  memory_host_resident_bytes?: number;
  disk_read_bytes: number;
  disk_write_bytes: number;
  net_rx_bytes: number;
  net_tx_bytes: number;
  /** the root disk's writable layer: used and free */
  disk_used_bytes?: number;
  disk_free_bytes?: number;
  uptime_secs: number;
  /** ms since epoch */
  ts: number;
}

/** What the agent needs to make a sandbox. Core fills the references it knows; the agent fills its own. */
export interface SandboxCreateSpec {
  name: string;
  image: string;
  cpus: number;
  memory_mib: number;
  root_disk_mib: number;
  env: Record<string, string>;
  ports: string[];
  mounts: string[];
  network: SandboxNetwork;
  workdir: string;
  command: string;
  /**
   * The command's secrets, read by it as variables (`VIGIL_SECRET_<NAME>`, which Core wrote in each
   * reference's place): the agent sets them at the head of the 0600 script the command goes in as, each quoted whole.
   */
  command_env?: Record<string, string>;
  /** variables the agent fills from its own secrets (variable → name), as a command's `own_env` */
  command_own_env?: Record<string, string>;
  idle_timeout_minutes: number;
  max_duration_minutes: number;
  labels: Record<string, string>;
  /** a sandbox of this name already exists: replace it */
  replace: boolean;
  /** values to hide in every log line */
  redact?: string[];
  skip_secret_interp?: boolean;
  /** an admin (or Vigil) saved it last, so its network may allow meta, link-local and host */
  admin_groups?: boolean;
}

/** The agent methods for microsandbox (part of AgentMethods). Streamed ones emit StreamEvent, logs LogLine. */
export interface SandboxAgentMethods {
  /** msb's version, the hypervisor, a doctor summary; why not, in plain words (cached for a minute unless fresh) */
  'msb.status': { p: { fresh?: boolean }; r: MsbCapability };
  'msb.list': { p: Record<string, never>; r: MsbList };
  /** make it (msb create, or msb run -d with its command), replacing one of the same name when asked; streamed */
  'msb.create': { p: SandboxCreateSpec; r: Log[] };
  /** boot it again; its command (msb runs it only at creation) is started again as a job */
  'msb.start': {
    p: {
      name: string;
      command?: string;
      command_env?: Record<string, string>;
      command_own_env?: Record<string, string>;
      workdir?: string;
      redact?: string[];
    };
    r: Log[];
  };
  'msb.stop': { p: { name: string; force?: boolean; timeout_s?: number }; r: Log };
  'msb.restart': {
    p: {
      name: string;
      command?: string;
      command_env?: Record<string, string>;
      command_own_env?: Record<string, string>;
      workdir?: string;
      redact?: string[];
    };
    r: Log[];
  };
  'msb.remove': { p: { name: string }; r: Log };
  /** one command inside it, its output streamed (stdout and stderr apart) */
  'msb.exec': {
    p: { name: string; command: string; workdir?: string; timeout_s?: number; redact?: string[]; skip_secret_interp?: boolean };
    r: Log & { exit_code: number };
  };
  /** its own output; `sessions` adds terminal transcripts (msb logs `exec -t` sessions too), for Terminal holders */
  'msb.logs': { p: { name: string; tail: number; source?: 'app' | 'system' | 'all'; sessions?: boolean }; r: LogLine[] };
  /** streams LogLine via evt until cancelled or the sandbox stops */
  'msb.logs.follow': { p: { name: string; tail: number; sessions?: boolean }; r: { ok: true } };
  'msb.metrics': { p: { name: string }; r: MsbMetrics };
  'msb.inspect': { p: { name: string }; r: unknown };
  /** long-lived: a shell in the sandbox on a PTY (msb exec -t), not kept as a session; evt {data}, input {data}|{resize} */
  'msb.shell': { p: { name: string; shell?: string; cols?: number; rows?: number }; r: { exit_code?: number } };
}
