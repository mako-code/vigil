/**
 * Core ↔ Agent: one WebSocket, JSON text frames, either side may dial (inbound: Core dials the agent; outbound:
 * the agent dials Core). After the handshake both sides speak the same RPC:
 *
 *   {t:'req', id, m, p}          a call
 *   {t:'evt', id, d}             a streamed event belonging to call `id` (log lines, terminal output)
 *   {t:'res', id, ok, r | e}     the call's end
 *   {t:'cancel', id}             ask the callee to stop call `id` (an AbortSignal fires)
 *   {t:'in', id, d}              input for a long-lived call (terminal keystrokes, resize)
 *
 * Handshake (Ed25519, both directions proven; node/handshake.ts has the transcript and the sealed channel):
 *   dialer   → {t:'hello', role, pub, nonce, eph, name?, enroll?, version, protocol}
 *   listener → {t:'hello', role, pub, nonce, eph, protocol}
 *   dialer   → {t:'auth', sig}
 *   listener → {t:'ready', sig, server_id?, enroll?, version} | {t:'reject', reason}
 * An onboarding key travels after that, sealed: the agent calls `agent.enroll` when `ready` says `enroll`. It is never
 * part of a hello (a hello that carries one is refused).
 *
 * Protocol 4: everything both hellos and the listener's `ready` say is part of a length-prefixed transcript
 * each side signs, so nobody between the two can change it; each direction's key has its own HKDF info; a sealed
 * frame's counter is exactly the one after the last. Only this protocol is spoken: any other number is refused before
 * anything is signed, with words that say which side to upgrade. A listener says its version only in `ready`, to a
 * dialer it has authenticated and admitted (never in its hello, which anyone who reaches the port gets).
 */
import type { FileContents, Log } from './entities.ts';
import type {
  ComposeProject,
  ContainerInspection,
  SwarmInspection,
  ContainerListItem,
  ContainerStats,
  DockerEvent,
  ImageHistoryItem,
  ImageInspection,
  ImageListItem,
  LogLine,
  NetworkInspection,
  NetworkListItem,
  NetworkTopology,
  SwarmConfigItem,
  SwarmInfo,
  SwarmNode,
  SwarmService,
  SwarmStack,
  SwarmTask,
  SystemInformation,
  SystemProcess,
  SystemStats,
  VolumeInspection,
  VolumeListItem,
  VolumeUser,
} from './docker.ts';
import type { SandboxAgentMethods } from './sandbox.ts';
import type { VolumeAgentMethods } from './volume-backup.ts';

/** the agent's own token for the compose command in a wrapper (Core writes it for `${{ command }}`) */
export const AGENT_COMPOSE_COMMAND = '[[COMPOSE_COMMAND]]';
export const PROTOCOL_VERSION = 4;

/** The error code an agent without Docker (VIGIL_DOCKER=off) refuses every Docker call with; Core says it as err.servers.dockerOff. */
export const DOCKER_OFF = 'docker_off';

export type Frame =
  | {
      t: 'hello';
      role: 'core' | 'agent';
      pub: string;
      nonce: string;
      eph?: string;
      name?: string;
      enroll?: boolean;
      version?: string;
      protocol: number;
    }
  | { t: 'auth'; sig: string }
  | { t: 'ready'; sig?: string; server_id?: string; enroll?: boolean; version?: string }
  | { t: 'reject'; reason: string }
  | { t: 'req'; id: number; m: string; p: unknown }
  | { t: 'evt'; id: number; d: unknown }
  | { t: 'res'; id: number; ok: true; r: unknown }
  | { t: 'res'; id: number; ok: false; e: { message: string; code?: string } }
  | { t: 'cancel'; id: number }
  | { t: 'in'; id: number; d: unknown }
  | { t: 'ping' }
  | { t: 'pong' };

/** A line of output while a step runs: Core appends it to the run's current log as it arrives. */
export interface StreamEvent {
  /** 'stage' starts a new log; 'out'/'err' add to it; 'end' closes it */
  kind: 'stage' | 'out' | 'err' | 'end';
  stage?: string;
  command?: string;
  text?: string;
  success?: boolean;
}

export interface GitSource {
  provider: string;
  https: boolean;
  /** owner/name */
  repo: string;
  branch: string;
  commit?: string;
  /** check out this tag (a tag push or a release deploys exactly it), instead of the branch's head */
  tag?: string;
  /** given only for private repos; never logged */
  username?: string;
  token?: string;
  // Core marks a GitSource the GitHub App covers with a Symbol of its own (core/src/secrets.ts APP_MARK) and swaps it
  // for a short-lived installation token (username x-access-token) just before the spec leaves (RpcPeer.prepare).
  // No `github_app` key ever reaches an agent: Core drops any it finds in a call's params.
}
export interface GitResult {
  logs: Log[];
  hash?: string;
  message?: string;
  path: string;
}
export interface RegistryAuth {
  domain: string;
  username: string;
  token: string;
}
export interface CommandSpec {
  cwd: string;
  command: string;
  shell_mode?: boolean;
  /**
   * Set for this one process. A secret the command names is here, under the variable Core wrote into the command in
   * the reference's place (`VIGIL_SECRET_<NAME>`): a value is never text in `command`.
   */
  env?: Record<string, string>;
  /**
   * Variables Core could not fill (variable → the secret's name): the agent sets each from its own secrets
   * (`VIGIL_SECRET_<NAME>` in its environment) when it holds that name, and leaves `env`'s entry otherwise.
   */
  own_env?: Record<string, string>;
  stage?: string;
  /** command.run: the resource turned ${{ secrets.NAME }} interpolation off, so the agent leaves its own secrets out too */
  skip_secret_interp?: boolean;
}

export interface ComposeSpec {
  project: string;
  /** absolute directory the compose command runs in */
  dir: string;
  /** compose files relative to dir */
  files: string[];
  /** files to write before running (UI-defined compose, env file) */
  write?: FileContents[];
  env_files?: string[];
  extra_args?: string[];
  build_extra_args?: string[];
  wrapper?: string;
  /** the wrapper's secrets, as a command's `env` and `own_env`: set for the wrapped process only */
  wrapper_env?: Record<string, string>;
  wrapper_own_env?: Record<string, string>;
  wrapper_include?: string[];
  services?: string[];
  registry?: RegistryAuth;
  /** values to hide in every log line */
  redact?: string[];
  /** the resource turned ${{ secrets.NAME }} interpolation off: the agent leaves its own secrets out too */
  skip_secret_interp?: boolean;
}

export interface ComposeConfigResult {
  config: string;
  services: { service_name: string; container_name: string; image: string }[];
  error?: string;
}
export interface AppDeploySpec extends ComposeSpec {
  git?: GitSource & { reclone?: boolean };
  /** where the repo is checked out; `dir` is inside it */
  checkout_dir?: string;
  before_deploy?: CommandSpec;
  after_deploy?: CommandSpec;
  pull: boolean;
  compose_build: boolean;
  down_first: boolean;
  swarm?: boolean;
  /** watch the services after up before the deploy counts */
  verify?: VerifySpec;
  /** an update run (a newer image under the same tag): pull even when the host's pull policy is `missing` */
  force_pull?: boolean;
  /** after the clone, scan the checkout for secrets written out in it (the agent's pinned scanner) */
  scan_secrets?: boolean;
  /**
   * the images some services run in this deploy whatever the files name: a release put back exactly. `image` by digest,
   * `id` as it is on that server, `was` as that release's files named it
   */
  images?: Record<string, { image?: string; id?: string; was?: string }>;
  /**
   * images Core scanned (each with the id it had then): with any other, the deploy stops before it touches a container
   * and answers `unscanned`. `running`: what a service runs already needs no scan
   */
  image_check?: { scanned: Record<string, string>; running?: boolean };
  /** a deploy that stopped for its scan goes on: its files are written, its images pulled and built */
  prepared?: boolean;
}
/** An image a deploy is about to start; `built`: made on that server, so there is nothing to pull. */
export interface ImageToRun {
  service: string;
  image: string;
  id?: string;
  built?: boolean;
}
/** A secret the scanner found written out in a repository: where and which kind. Never the value, nor the line's text. */
export interface RepoSecretFinding {
  /** the file, relative to the repository */
  file: string;
  line: number;
  /** the scanner's rule id (github-pat, aws-access-key-id, private-key…) */
  rule: string;
  title?: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
}
/** A deploy's scan of its clone (app.deploy with scan_secrets). `scanned: false`: it could not run (the log says why). */
export interface RepoSecretScan {
  scanned: boolean;
  findings: RepoSecretFinding[];
  /** how many there are (findings holds the first of them) */
  total: number;
  truncated: boolean;
  scanner?: string;
}
/**
 * After a deploy: watch what it started for `seconds` (a service restarting, exited non-zero or unhealthy fails it;
 * one still starting is waited for; a one-shot that exited 0 passes), then ask `health_url` from the server.
 */
export interface VerifySpec {
  seconds: number;
  /** interpolated by Core; probed by this server's agent */
  health_url?: string;
  /** status codes that pass, e.g. `200-399` or `200,204` */
  health_expect?: string;
  /** swarm: on a failed verify, let the swarm roll back */
  rollback?: boolean;
  /** app services left out (one-off jobs the app ignores) */
  ignore?: string[];
}
/** One probe from a server (net.probe): an HTTP(S) request or a TCP connection. */
export interface ProbeSpec {
  kind: 'http' | 'tcp';
  url?: string;
  host?: string;
  port?: number;
  /** status codes that pass (http), default `200-399` */
  expect?: string;
  keyword?: string;
  /** pass when the keyword is NOT in the body */
  keyword_absent?: boolean;
  timeout_s?: number;
  /** check the certificate chain and name (https); off for a deploy's own health URL */
  tls_verify?: boolean;
}
export interface ProbeResult {
  ok: boolean;
  /** time to the answer's headers (http) or to the connection (tcp) */
  ms: number | null;
  code: number | null;
  error: string | null;
  /** https: when the certificate ends (ms since the epoch) */
  cert_not_after: number | null;
}
/** A secret the scanner found written out in a repository: where and which kind. Never the value, nor the line's text. */
export interface RepoSecretFinding {
  /** the file, relative to the repository */
  file: string;
  line: number;
  /** the scanner's rule id (github-pat, aws-access-key-id, private-key…) */
  rule: string;
  title?: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
}
/** A deploy's scan of its clone (app.deploy with scan_secrets). `scanned: false`: it could not run (the log says why). */
export interface RepoSecretScan {
  scanned: boolean;
  findings: RepoSecretFinding[];
  /** how many there are (findings holds the first of them) */
  total: number;
  truncated: boolean;
  scanner?: string;
}
export interface BuildSpec {
  name: string;
  dir: string;
  git?: GitSource;
  /** a Dockerfile written in the UI */
  dockerfile_contents?: string;
  build_path: string;
  dockerfile_path: string;
  tags: string[];
  build_args: string[];
  secret_args: { id: string; value: string }[];
  labels: string[];
  extra_args: string[];
  use_buildx: boolean;
  push: boolean;
  registries: RegistryAuth[];
  before_build?: CommandSpec;
  redact?: string[];
  /** the build turned ${{ secrets.NAME }} interpolation off: the agent leaves its own secrets out too */
  skip_secret_interp?: boolean;
}
/** What `files.compose_folders` read: each folder (`.` for the folder itself) with its compose file and env files. */
export interface ComposeFolders {
  dir: string;
  folders: { name: string; compose_file: string; files: FileContents[]; errors: FileContents[] }[];
  shared: FileContents[];
  errors: FileContents[];
  truncated: boolean;
  skipped: number;
}
/** A compose project as its containers' labels describe it (com.docker.compose.project.*). */
export interface ComposeProjectDetail extends ComposeProject {
  /** the directory compose ran in (absolute, on the server) */
  working_dir?: string;
  /** the compose files it was started with (absolute, as compose recorded them) */
  config_files?: string[];
  /** the env files it was started with (absolute) */
  env_files?: string[];
  /** its containers, and how many run */
  containers?: number;
  running?: number;
  /** a container's working directory or file labels came from its image (anyone who built the image
   *  wrote them, not compose): such a project is never adopted */
  labels_from_image?: boolean;
}
/** A Trivy vulnerability scan of an image, as the agent summarises it (counts plus capped findings). */
export interface ImageScanFinding {
  id: string;
  pkg: string;
  installed: string;
  fixed?: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
  title?: string;
  url?: string;
  target?: string;
  /** on CISA's list of known exploited vulnerabilities (from the scanner's own data or Core's local copy of the list) */
  kev?: boolean;
}
export interface ImageScanResult {
  image: string;
  image_id?: string;
  scanner: string;
  scanner_version?: string;
  db_updated_at?: string;
  os?: string;
  counts: { CRITICAL: number; HIGH: number; MEDIUM: number; LOW: number; UNKNOWN: number };
  findings: ImageScanFinding[];
  /** more findings than were kept */
  truncated: boolean;
  logs: Log[];
}
/** What a server's agent can say about its own setup (the Diagnostics page). */
export interface AgentDiagnostics {
  /** none: the agent runs with Docker off (VIGIL_DOCKER=off) */
  engine: 'docker' | 'podman' | 'unknown' | 'none';
  engine_version?: string;
  api_version?: string;
  os?: string;
  kernel?: string;
  arch?: string;
  storage_driver?: string;
  cgroup_driver?: string;
  cgroup_version?: string;
  rootless?: boolean;
  security_options?: string[];
  compose_version?: string;
  compose_error?: string;
  socket: { host: string; reachable: boolean; ms?: number; error?: string };
  swarm?: string;
  warnings?: string[];
  agent_version: string;
  local_secrets: number;
}
export interface TerminalCreateSpec {
  name: string;
  kind: 'server' | 'container' | 'sandbox';
  /** the container, or for kind sandbox the sandbox's name in msb */
  container?: string;
  /** shell or command; default the agent's default_terminal_command */
  command?: string;
  recreate?: 'Always' | 'DifferentCommand' | 'Never';
  cols?: number;
  rows?: number;
}
export interface TerminalInfo {
  name: string;
  kind: 'server' | 'container' | 'sandbox';
  container?: string;
  command: string;
  created_at: number;
  stored_size_kb: number;
  alive: boolean;
}

/** Every method an agent answers, with its params and result. Streamed methods emit StreamEvent (or their own) via evt. */
export interface AgentMethods extends SandboxAgentMethods, VolumeAgentMethods {
  'agent.version': { p: Record<string, never>; r: { version: string; protocol: number } };
  'system.info': { p: Record<string, never>; r: SystemInformation };
  'system.stats': { p: Record<string, never>; r: SystemStats };
  'system.processes': { p: Record<string, never>; r: SystemProcess[] };
  /**
   * Key rotation in two steps: `keys.propose` makes a new key, keeps the old one in use and
   * answers the new key with its signature over Core's challenge (signRotation); Core pins only a proven key, then
   * `keys.commit` makes the agent switch to it. An agent older than this has neither, and nothing on it changes.
   */
  'keys.propose': { p: { challenge: string }; r: { public_key: string; proof: string } };
  'keys.commit': { p: { public_key: string }; r: { public_key: string } };
  'keys.trust_core': { p: { public_key: string }; r: { ok: true } };
  /** stop trusting a Core key Core rotated away from (0.2.0 on; never the agent's last one). `in_setting`: the agent's
   *  own VIGIL_CORE_PUBLIC_KEYS still names it (refused all the same, and said in its log) */
  'keys.retire_core': { p: { public_key: string }; r: { ok: true; in_setting: boolean; trusted: number } };
  /** the names of this agent's own secrets (VIGIL_SECRET_*), ${{ secrets.NAME }} for resources on this host; never values */
  'secrets.list': { p: Record<string, never>; r: string[] };
  /** the engine, storage, cgroups, compose and socket as this agent sees them (Diagnostics) */
  'system.diagnostics': { p: Record<string, never>; r: AgentDiagnostics };
  /** scan an image with Trivy in a throwaway container; the scanner image is the agent's own setting, never a param */
  'image.scan': { p: { image: string }; r: ImageScanResult };
  /** the git and registry accounts in this agent's own config (VIGIL_GIT_PROVIDERS, VIGIL_IMAGE_REGISTRIES): names, never tokens */
  'providers.list': {
    p: Record<string, never>;
    r: {
      git: { domain: string; https: boolean; accounts: { username: string }[] }[];
      registries: { domain: string; accounts: { username: string }[] }[];
    };
  };

  'docker.containers': { p: { all?: boolean }; r: ContainerListItem[] };
  'docker.container.inspect': { p: { name: string }; r: ContainerInspection };
  'docker.container.logs': { p: { name: string; tail: number; timestamps?: boolean; since?: number }; r: LogLine[] };
  /** streams LogLine via evt until cancelled */
  'docker.container.logs.follow': { p: { name: string; tail: number; timestamps?: boolean }; r: { ok: true } };
  /** a swarm service's logs as they come, from every node its tasks run on (asked of a manager) */
  'swarm.service.logs.follow': { p: { id: string; tail: number; timestamps?: boolean }; r: { ok: true } };
  'docker.container.stats': { p: { names?: string[] }; r: ContainerStats[] };
  'docker.container.action': {
    p: { name: string; action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'kill' | 'remove'; signal?: string; time?: number };
    r: Log;
  };
  /** a new name for a container (an adopted one set aside while its app takes over) */
  'docker.container.rename': { p: { name: string; to: string }; r: Log };
  'docker.containers.action': { p: { action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause'; names?: string[] }; r: Log[] };
  'docker.container.create': { p: { spec: Record<string, unknown>; start?: boolean; pull?: boolean }; r: { id: string; log: Log } };
  'docker.images': { p: Record<string, never>; r: ImageListItem[] };
  'docker.image.inspect': { p: { name: string }; r: ImageInspection };
  'docker.image.history': { p: { name: string }; r: ImageHistoryItem[] };
  'docker.image.remove': { p: { name: string; force?: boolean }; r: Log };
  /** auto: a pull a run makes on its own (the scan before a deploy), which follows the host's pull policy; without it
   *  (Pull image, Pull images) the image is always pulled */
  /** how this agent runs, for an upgrade from the app (Core's embedded agent answers for Core with kind core) */
  'upgrade.how': { p: { kind?: 'agent' | 'core' }; r: import('./upgrade.ts').UpgradeHow };
  /** pull the image an upgrade goes to (Core chose it and checked its signature), and say what it is */
  'upgrade.pull': {
    p: { image: string; kind: 'agent' | 'core'; registry?: RegistryAuth };
    r: { id: string; version?: string; title?: string };
  };
  /** start the helper container that swaps this agent's (or Core's) container for one on the new image */
  'upgrade.start': {
    p: { image: string; version: string; from?: string; kind: 'agent' | 'core'; timeout_s: number };
    r: { helper: string; container: string; plan: Record<string, unknown> };
  };
  /** an upgrade helper's outcome once it has ended (it is removed then) */
  'upgrade.finish': {
    p: { helper: string; keep?: boolean };
    r: {
      done: boolean;
      found?: boolean;
      log?: string;
      result?: { ok: boolean; rolled_back?: boolean; why?: string; version: string; at: number };
    };
  };
  'docker.image.pull': { p: { image: string; registry?: RegistryAuth; auto?: boolean }; r: Log };
  /** compare the local digest of image with the registry's */
  'docker.image.check_update': {
    p: { image: string; registry?: RegistryAuth; container?: string };
    r: { local?: string; remote?: string; update_available: boolean; error?: string };
  };
  /** docker top: the processes in a running container, as ps prints them (titles, then a row each) */
  'docker.container.top': { p: { name: string }; r: { titles: string[]; processes: string[][] } };
  /** docker tag (an image by name or id, a new name:tag) and docker commit (a container's filesystem as name:tag) */
  'docker.image.tag': { p: { image: string; target: string }; r: Log };
  'docker.container.commit': { p: { name: string; target: string; comment?: string }; r: Log };
  'docker.networks': { p: Record<string, never>; r: NetworkListItem[] };
  'docker.network.inspect': { p: { name: string }; r: NetworkInspection };
  'docker.network.create': { p: { name: string; driver?: string; subnet?: string; attachable?: boolean; internal?: boolean }; r: Log };
  'docker.network.remove': { p: { name: string }; r: Log };
  'docker.volumes': { p: { sizes?: boolean }; r: VolumeListItem[] };
  'docker.volume.inspect': { p: { name: string }; r: VolumeInspection };
  'docker.volume.create': { p: { name: string; driver?: string; labels?: Record<string, string> }; r: Log };
  'docker.volume.remove': { p: { name: string; force?: boolean }; r: Log };
  'docker.volume.browse': {
    p: { name: string; path: string };
    /** total: how many there are, when a folder has more than one answer holds (the first 20 000 are here) */
    r: { entries: { name: string; dir: boolean; size: number; mtime: number }[]; total?: number };
  };
  /** utf8: false when the file is not UTF-8 text (what is not is U+FFFD in `contents`; an agent before 1.1.4 does not say) */
  'docker.volume.read': { p: { name: string; path: string }; r: { contents: string; truncated: boolean; utf8?: boolean } };
  'docker.prune': { p: { what: 'containers' | 'networks' | 'images' | 'volumes' | 'builders' | 'system'; all?: boolean }; r: Log };
  'docker.compose.projects': { p: Record<string, never>; r: ComposeProjectDetail[] };
  /** streams DockerEvent via evt until cancelled */
  'docker.events': { p: { since?: number }; r: { ok: true } };
  'docker.df': { p: Record<string, never>; r: Record<string, unknown> };
  'deploy.image.push': { p: { tags: string[]; registry?: RegistryAuth; redact?: string[] }; r: Log[] };
  'fleet.events': { p: { since?: number; until?: number; limit?: number; types?: string[] }; r: DockerEvent[] };
  'fleet.network.topology': { p: Record<string, never>; r: NetworkTopology[] };
  'fleet.swarm.info': { p: Record<string, never>; r: SwarmInfo };
  'fleet.swarm.leave': { p: { force?: boolean }; r: Log };
  'fleet.swarm.rotate': { p: { kind: 'config' | 'secret'; name: string; data: string }; r: Log[] };
  'fleet.terminal.attach': {
    p: { name: string; container: string; recreate?: 'Always' | 'DifferentCommand' | 'Never'; cols?: number; rows?: number };
    r: TerminalInfo;
  };
  'fleet.volume.users': { p: { name: string }; r: VolumeUser[] };

  'files.read': { p: { dir: string; paths: string[] }; r: { files: FileContents[]; errors: FileContents[] } };
  'files.write': { p: { dir: string; path: string; contents: string }; r: Log };
  /** `link`: a link to a folder, or to what is not there or not to be read (never followed: `dir` is false) */
  'files.list': { p: { dir: string }; r: { entries: { name: string; dir: boolean; size: number; link?: boolean }[] } };
  /** the importer: the compose folders under an absolute folder (each with its compose and env files), and the env
   *  files every one of them shares; bounded (agent/internal/agent/folders.go) */
  'files.compose_folders': { p: { dir: string }; r: ComposeFolders };
  'files.remove': { p: { dir: string; path?: string }; r: Log };

  'git.ensure': {
    p: {
      dir: string;
      git: GitSource;
      reclone?: boolean;
      no_submodules?: boolean;
      on_clone?: CommandSpec;
      on_pull?: CommandSpec;
      env_file?: FileContents;
      redact?: string[];
      skip_secret_interp?: boolean;
    };
    r: GitResult;
  };
  /** `remove`: paths in the checkout to take out in the same commit */
  'git.commit': { p: { dir: string; git: GitSource; message: string; files: FileContents[]; remove?: string[] }; r: GitResult };
  /** list compose files etc. in a remote repo without keeping a checkout */
  /**
   * The remote's branches and the one HEAD points at; `heads` and `tags` each ref's commit (a tag's, peeled: the commit
   * an annotated tag names). Without them, Check for new commits refuses the agent (commit-poll.ts).
   */
  'git.ls_remote': {
    p: { git: GitSource };
    r: { branches: string[]; head?: string; heads?: Record<string, string>; tags?: Record<string, string> };
  };

  'command.run': { p: CommandSpec & { redact?: string[]; /** create the working folder first */ mkdir?: boolean }; r: Log };
  /** one uptime probe from this server (checks, a deploy's health URL); link-local and metadata addresses are refused */
  'net.probe': { p: ProbeSpec; r: ProbeResult };

  'compose.deploy': {
    p: AppDeploySpec;
    r: {
      logs: Log[];
      services: { service_name: string; container_name: string; image: string }[];
      config?: string;
      hash?: string;
      message?: string;
      repo_secrets?: RepoSecretScan;
      unscanned?: ImageToRun[];
      /** the agent takes `images` and `image_check` (one from before 1.1.4 does not, and says nothing) */
      checked?: boolean;
    };
  };
  'compose.run': {
    p: ComposeSpec & { command: 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'pull' | 'down' | 'build'; args?: string[] };
    r: Log[];
  };
  'compose.run_service': { p: ComposeSpec & { service: string; command?: string; args?: string[]; detach?: boolean }; r: Log };
  /** `scratch`: write `write` into `dir` (0700, files 0600), check, and remove `dir` whatever happens */
  'compose.config': {
    p: ComposeSpec & { scratch?: boolean };
    r: ComposeConfigResult;
  };
  'compose.logs': { p: ComposeSpec & { tail: number; timestamps?: boolean; services?: string[] }; r: LogLine[] };
  'compose.files': {
    p: { dir: string; git?: GitSource; checkout_dir?: string; files: string[]; env_files?: string[] };
    r: { files: FileContents[]; errors: FileContents[]; hash?: string; message?: string };
  };

  'build.run': { p: BuildSpec; r: { logs: Log[]; hash?: string; message?: string; dockerfile?: string } };

  'terminal.list': { p: Record<string, never>; r: TerminalInfo[] };
  'terminal.create': { p: TerminalCreateSpec; r: TerminalInfo };
  'terminal.delete': { p: { name: string }; r: { ok: true } };
  'terminal.delete_all': { p: Record<string, never>; r: { deleted: number } };
  /** long-lived: evt carries {data} output (history replayed first) and {exit}; `in` carries {data} or {resize:{cols,rows}} */
  'terminal.attach': { p: { name: string; cols?: number; rows?: number }; r: { exit_code?: number } };
  /** run one command inside a terminal session, streaming output, resolving with its exit code */
  'terminal.execute': { p: { name: string; command: string; init?: TerminalCreateSpec }; r: { exit_code: number } };
  /** one command on the host without a TTY, run whole by the shell; streams { data, stderr? } */
  'terminal.run': { p: { command: string }; r: { exit_code: number } };
  /** long-lived, a fresh exec with a TTY in a container (no stored session) */
  'container.exec': { p: { container: string; shell: string; cols?: number; rows?: number }; r: { exit_code?: number } };
  /** long-lived attach to the container's main process */
  'container.attach': { p: { container: string; cols?: number; rows?: number }; r: { ok: true } };

  'swarm.inspect': { p: Record<string, never>; r: Record<string, unknown> };
  'swarm.init': { p: { advertise_addr?: string }; r: Log };
  'swarm.join_tokens': { p: Record<string, never>; r: { worker: string; manager: string; addr: string } };
  'swarm.nodes': { p: Record<string, never>; r: SwarmNode[] };
  'swarm.node.inspect': { p: { id: string }; r: SwarmInspection };
  'swarm.node.update': {
    p: { id: string; role?: 'manager' | 'worker'; availability?: 'active' | 'pause' | 'drain'; labels?: Record<string, string> };
    r: Log;
  };
  'swarm.node.remove': { p: { ids: string[]; force?: boolean }; r: Log };
  'swarm.services': { p: Record<string, never>; r: SwarmService[] };
  'swarm.service.inspect': { p: { id: string }; r: SwarmInspection };
  'swarm.service.logs': { p: { id: string; tail: number; timestamps?: boolean }; r: LogLine[] };
  'swarm.service.remove': { p: { ids: string[] }; r: Log };
  'swarm.tasks': { p: { service?: string }; r: SwarmTask[] };
  'swarm.task.inspect': { p: { id: string }; r: Record<string, unknown> };
  'swarm.stacks': { p: Record<string, never>; r: SwarmStack[] };
  'swarm.stack.inspect': { p: { name: string }; r: { services: SwarmService[]; tasks: SwarmTask[] } };
  'swarm.stack.remove': { p: { names: string[] }; r: Log };
  'swarm.configs': { p: Record<string, never>; r: SwarmConfigItem[] };
  'swarm.config.inspect': { p: { id: string }; r: Record<string, unknown> };
  'swarm.config.create': { p: { name: string; data: string; labels?: Record<string, string>; template_driver?: string }; r: Log };
  'swarm.config.remove': { p: { ids: string[] }; r: Log };
  'swarm.secrets': { p: Record<string, never>; r: SwarmConfigItem[] };
  'swarm.secret.inspect': { p: { id: string }; r: Record<string, unknown> };
  'swarm.secret.create': { p: { name: string; data: string; labels?: Record<string, string>; template_driver?: string }; r: Log };
  'swarm.secret.remove': { p: { ids: string[] }; r: Log };
  'swarm.networks': { p: Record<string, never>; r: NetworkListItem[] };
}
export type AgentMethod = keyof AgentMethods;
