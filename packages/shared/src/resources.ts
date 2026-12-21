/**
 * Every resource's config (what a person sets) as zod schemas with complete defaults. Field names are the ones a sync
 * file's `config` uses, and they stay stable so a resource file keeps reading the same.
 */
import { z } from 'zod';
import { SCHEDULE_FORMATS, SEVERITY_LEVELS } from './common.ts';
import { gitFields, MaintenanceWindowSchema, ResourceTargetSchema, SystemCommandSchema, VersionSchema } from './common-schema.ts';
import { SandboxConfigSchema, type SandboxConfig } from './sandbox.ts';
import { appFollowProblem } from './image-tags.ts';
import { parseIgnoreList, SCAN_BLOCK_SEVERITIES } from './scan-policy.ts';
import { SECRET_NAME, secretPathProblem } from './secret-paths.ts';
import { POLL_CEILING_S, POLL_FLOOR_S } from './deploy-safety.ts';

// ---------------------------------------------------------------- Server
export const SCAN_ALERT_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export const ServerConfigSchema = z.object({
  /** ws(s)://host:8461 for an inbound agent; empty for an outbound agent (it dials Core) or the local agent */
  address: z.string().default(''),
  insecure_tls: z.boolean().default(false),
  /** the address people use to reach published ports (links in the UI) */
  public_address: z.string().default(''),
  region: z.string().default(''),
  enabled: z.boolean().default(true),
  /** the agent's Ed25519 public key (base64 SPKI); empty trusts the first key seen. Stored trimmed. */
  public_key: z.string().trim().default(''),
  rotate_keys: z.boolean().default(true),
  /** Vigil: this server is Core's own embedded agent */
  local: z.boolean().default(false),
  /** which secret environment what runs here reads (its slug; empty: the base values only). Apps here inherit it */
  secret_environment: z.string().default(''),
  skip_mounts: z.array(z.string()).default([]),
  /** remove dangling images daily at 04:30 (PruneImages). Off unless turned on */
  prune_images_daily: z.boolean().default(false),
  links: z.array(z.string()).default([]),
  collect_stats: z.boolean().default(true),
  alert_unreachable: z.boolean().default(true),
  alert_cpu: z.boolean().default(true),
  alert_memory: z.boolean().default(true),
  alert_disk: z.boolean().default(true),
  alert_version: z.boolean().default(true),
  cpu_warn_at: z.number().default(90),
  cpu_critical_at: z.number().default(99),
  memory_warn_at: z.number().default(75),
  memory_critical_at: z.number().default(95),
  disk_warn_at: z.number().default(75),
  disk_critical_at: z.number().default(95),
  maintenance_windows: z.array(MaintenanceWindowSchema).default([]),
  /** scan the images its running containers use with Trivy, once a day (ScanImage), and alert on fixable findings */
  scan_images: z.boolean().default(false),
  /** the lowest severity an ImageVulnerabilities alert opens for (only findings with a fix count) */
  scan_alert_severity: z.enum(SCAN_ALERT_SEVERITIES).default('HIGH'),
  /** restart a container whose healthcheck has said unhealthy for autoheal_after_s (label vigil.autoheal=false opts out) */
  autoheal: z.boolean().default(false),
  autoheal_after_s: z.number().int().min(10).max(86_400).default(120),
  /** at most this many restarts of one container an hour */
  autoheal_max_per_hour: z.number().int().min(1).max(60).default(3),
});
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

// ---------------------------------------------------------------- Swarm
export const SwarmConfigSchema = z.object({
  /** manager servers, tried in order */
  server_ids: z.array(z.string()).default([]),
  /** which secret environment what runs here reads (its slug; empty: the base values only). Apps here inherit it */
  secret_environment: z.string().default(''),
  links: z.array(z.string()).default([]),
  alert_unhealthy: z.boolean().default(true),
  maintenance_windows: z.array(MaintenanceWindowSchema).default([]),
});
export type SwarmConfig = z.infer<typeof SwarmConfigSchema>;

// ---------------------------------------------------------------- checks (apps)
/**
 * Vigil: an uptime check of what an app serves, probed by its own server's agent: an HTTP(S) request
 * (status, keyword, certificate) or a TCP connection. `retries` failed probes in a row are forgiven; the next opens
 * CheckFailing. A certificate ending within `tls_warn_days` opens CertificateExpiring.
 */
export const CHECK_KINDS = ['http', 'tcp'] as const;
export const CheckSchema = z.object({
  name: z.string().default('web'),
  kind: z.enum(CHECK_KINDS).default('http'),
  /** http: the URL (${{ secrets.NAME }} filled in) */
  url: z.string().default(''),
  /** tcp: where to connect */
  host: z.string().default(''),
  port: z.number().int().min(0).max(65535).default(0),
  /** http: the status codes that pass */
  expect: z.string().default('200-399'),
  /** http: a word the page must hold (or must not, with keyword_absent) */
  keyword: z.string().default(''),
  keyword_absent: z.boolean().default(false),
  interval_s: z.number().int().min(5).max(86_400).default(60),
  timeout_s: z.number().int().min(1).max(120).default(10),
  retries: z.number().int().min(0).max(10).default(1),
  /** https: warn this many days before the certificate ends (0: never) */
  tls_warn_days: z.number().int().min(0).max(365).default(14),
  /** https: the certificate must be valid for the name (off for a self-signed one) */
  tls_verify: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type Check = z.infer<typeof CheckSchema>;

// ---------------------------------------------------------------- after a deploy (apps)
/**
 * Vigil: what a deploy must show before it counts. The agent watches what it started for `verify_s` (0 skips the
 * watch), then asks `health_url` from the server it runs on; a failed watch with `rollback_on_failure` puts the
 * previous release back in the same run.
 */
export const afterDeployFields = {
  verify_s: z.number().int().min(0).max(900).default(20),
  /** probed by the target's own agent; ${{ secrets.NAME }} filled in */
  health_url: z.string().default(''),
  /** the status codes that pass: `200-399`, `200,204` */
  health_expect: z.string().default('200-399'),
  rollback_on_failure: z.boolean().default(false),
  /** uptime checks, run on the target's own server (at most 20) */
  checks: z.array(CheckSchema).max(20, 'An app has at most 20 checks').default([]),
};

/**
 * Vigil: when an app deploys (a build builds, a repo pulls, a sync syncs) from its git host. Several may be on at once.
 * Saying nothing deploys on pushes to the branch, as before this setting; naming tags or releases without `push`
 * means only those. A tag or a release deploys exactly that tag's commit. In a sync file:
 *   deploy_on: { push: [main, "release/*"], tags: ["v*"], releases: true, prereleases: false }
 */
export const DeployOnSchema = z.object({
  /** branch names or patterns (`main`, `release/*`) */
  push: z.array(z.string()).default([]),
  /** tag patterns (`v*`, `v[0-9]*`) */
  tags: z.array(z.string()).default([]),
  /** a release published on the git host */
  releases: z.boolean().default(false),
  /** pre-releases too */
  prereleases: z.boolean().default(false),
  /** no event deploys: only a person, a schedule or a procedure */
  manual: z.boolean().default(false),
  /** the GitHub App's pushes and releases run it too (off: only its own webhook does) */
  github_app: z.boolean().default(false),
  /**
   * A signed request from CI (POST /listener/custom/app/<id>/deploy) deploys it: its own switch, off
   * by default (a CI body names no branch or tag, so the triggers above cannot decide it). Apps only.
   */
  ci: z.boolean().default(false),
  /** a secret it uses changed: deploy again (off: an amber notice only). Never by itself where the environment is protected */
  secret_change: z.boolean().default(false),
  /**
   * Check for new commits: Vigil asks the repository for new commits, tags (and releases, through the GitHub App) on a
   * schedule and runs what a push would, through the same triggers. For a Vigil no git host can reach. Apps and builds
   * (a blueprint from git checks its repository on every poll already).
   */
  poll: z.boolean().default(false),
  /** how often, in seconds: 0 is Core's VIGIL_RESOURCE_POLL_INTERVAL_S (300 by default); otherwise 60 to 86400 */
  poll_interval_s: z
    .number()
    .int()
    .min(0)
    .max(POLL_CEILING_S)
    .superRefine((v, ctx) => {
      if (v > 0 && v < POLL_FLOOR_S)
        ctx.addIssue({ code: 'custom', message: `Check at most once a minute: ${POLL_FLOOR_S} seconds or more (0: Core's interval)` });
    })
    .default(0),
});
export const deployOnField = DeployOnSchema.default(DeployOnSchema.parse({}));

// ---------------------------------------------------------------- secrets
const secretPathField = z
  .string()
  .default('/')
  .superRefine((v, ctx) => {
    const e = secretPathProblem(v);
    if (e) ctx.addIssue({ code: 'custom', message: e });
  });
/**
 * A secret as a sync declares it (kind `Secret`): one value of a name in a folder, for the base environment, one
 * environment, or one server or swarm. A sync writes values only into an export made with secrets.
 */
export const SecretDeclSchema = z.object({
  name: z.string().regex(SECRET_NAME, 'A name is letters, digits, _ . and -, and does not start with a digit'),
  path: secretPathField,
  /** an environment's slug; empty or `base`: the base value */
  env: z.string().default(''),
  /** `server:<name>` or `swarm:<name>`: its value there only (always a base value) */
  target: z.string().default(''),
  is_secret: z.boolean().default(true),
  description: z.string().default(''),
  value: z.string().default(''),
});

// ---------------------------------------------------------------- App
/**
 * Vigil: an app is what Vigil deploys, always through compose (`docker stack deploy` on a swarm). Its `source` says
 * where the compose comes from: written in Vigil (`compose`), files on its server (`directory` + `files`), a git
 * repository, or one `image`: a form (`service`) Vigil writes a one-service compose from.
 */
export const APP_SOURCES = ['vigil', 'host', 'git', 'image'] as const;
export type AppSource = (typeof APP_SOURCES)[number];
/** an env file besides the app's own; `track`: a change to it redeploys (deploy only_if_changed) */
export const AppEnvFileSchema = z.object({ path: z.string().default(''), track: z.boolean().default(true) });
/** what a change to a watched file does to the services named (all when none) */
export const WATCH_ACTIONS = ['nothing', 'restart', 'redeploy'] as const;
export const AppWatchFileSchema = z.object({
  path: z.string().default(''),
  services: z.array(z.string()).default([]),
  on_change: z.enum(WATCH_ACTIONS).default('restart'),
});
export type AppWatchFile = z.infer<typeof AppWatchFileSchema>;
export const RESTART_MODES = ['no', 'on-failure', 'always', 'unless-stopped'] as const;
export const STOP_SIGNALS = ['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGTERM'] as const;
/** an image app's memory limit: Docker refuses less than 6 MiB; at most 1 TiB */
export const SERVICE_MEMORY_MIN_MB = 6;
export const SERVICE_MEMORY_MAX_MB = 1_048_576;
export const SERVICE_CPUS_MAX = 1024;
/**
 * An image app's healthcheck, as `docker run --health-cmd` takes one: a shell command (exit 0: healthy), how often it
 * runs, how long it may take, how many failures in a row make the container unhealthy, and how long after a start a
 * failure does not count. An empty command keeps the image's own healthcheck (if it has one).
 */
export const ServiceHealthcheckSchema = z.object({
  /** run with the container's shell (`curl -fsS http://localhost:8080/health`); empty: the image's own */
  command: z.string().trim().max(4000, 'A healthcheck command is at most 4000 characters').default(''),
  interval_s: z.number().int().min(1).max(86_400).default(30),
  timeout_s: z.number().int().min(1).max(3600).default(10),
  retries: z.number().int().min(1).max(100).default(3),
  start_period_s: z.number().int().min(0).max(86_400).default(0),
});
export type ServiceHealthcheck = z.infer<typeof ServiceHealthcheckSchema>;
/**
 * The one service of an image app (`source: image`), as the New app form writes it. Vigil writes the compose from it
 * at every deploy (shared/src/app-compose.ts); "Edit as compose" turns the app into one written in Vigil.
 */
export const AppServiceSchema = z.object({
  /** the compose service's name */
  name: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_.-]*$/, 'A service name is lowercase letters, digits and . _ -, starting with a letter or digit')
    .default('app'),
  /** name:tag; empty when the image comes from a Build */
  image: z.string().trim().default(''),
  /** a Build of Vigil's: the image it pushes, at `build_version` (0.0.0: its latest) */
  build_id: z.string().default(''),
  build_version: VersionSchema.default({ major: 0, minor: 0, patch: 0 }),
  /** the Build makes a new image (at its latest version): deploy again */
  redeploy_after_build: z.boolean().default(false),
  /** the container's name; empty lets compose name it (<project>-<service>-1). Never on a swarm */
  container_name: z.string().trim().default(''),
  /** host:container lines (`8080:80`, `127.0.0.1:5432:5432/tcp`) */
  ports: z.string().default(''),
  /** volume:path or /host/path:path lines, `:ro` at the end for read only */
  volumes: z.string().default(''),
  /** network names, one per line (made outside the app); `host`, `none` or `bridge` alone set the network mode (`bridge`,
   *  the default: Docker's default bridge, as `docker run` joins it; on a swarm, the stack's own network); empty: the
   *  app's own */
  networks: z.string().default('bridge'),
  restart: z.enum(RESTART_MODES).default('unless-stopped'),
  /** the command, as compose reads it; empty: the image's own */
  command: z.string().default(''),
  /** key=value lines */
  labels: z.string().default(''),
  replicas: z.number().int().min(0).max(1000).default(1),
  stop_signal: z.enum(STOP_SIGNALS).default('SIGTERM'),
  stop_timeout_s: z.number().int().min(0).max(3600).default(10),
  /** the most memory its container may use, in MiB (0: no limit; Docker takes 6 MiB at the least) */
  memory_mb: z
    .number()
    .int()
    .min(0)
    .max(SERVICE_MEMORY_MAX_MB)
    .superRefine((v, ctx) => {
      if (v > 0 && v < SERVICE_MEMORY_MIN_MB)
        ctx.addIssue({ code: 'custom', message: `A memory limit is ${SERVICE_MEMORY_MIN_MB} MiB or more (0: no limit)` });
    })
    .default(0),
  /** the most CPU time its container may use, in CPUs (0.5: half of one; 0: no limit), to two decimal places */
  cpus: z
    .number()
    .min(0)
    .max(SERVICE_CPUS_MAX)
    .superRefine((v, ctx) => {
      if (v > 0 && v < 0.01) ctx.addIssue({ code: 'custom', message: 'A CPU limit is 0.01 or more (0: no limit)' });
      else if (Math.abs(v * 100 - Math.round(v * 100)) > 1e-6)
        ctx.addIssue({ code: 'custom', message: 'CPUs go to two decimal places (0.25, 1.5)' });
    })
    .default(0),
  /** a healthcheck of its own (empty command: the image's own, if it has one) */
  healthcheck: ServiceHealthcheckSchema.default(() => ServiceHealthcheckSchema.parse({})),
});
export type AppService = z.infer<typeof AppServiceSchema>;
export const AppConfigSchema = z.object({
  /** where its compose comes from */
  source: z.enum(APP_SOURCES).default('vigil'),
  swarm_id: z.string().default(''),
  server_id: z.string().default(''),
  links: z.array(z.string()).default([]),
  project_name: z.string().default(''),
  /** source vigil: the compose file written in Vigil */
  compose: z.string().default(''),
  /** source image: the one service Vigil writes a compose for */
  service: AppServiceSchema.default(() => AppServiceSchema.parse({})),
  /** KEY=value lines: written to `env_file` for compose to read (an image app's service gets them too) */
  environment: z.string().default(''),
  /** source host: the folder on the server; git: the folder inside the repository (empty: its root) */
  directory: z.string().default(''),
  /** the compose files, relative to the directory (empty: compose.yaml) */
  files: z.array(z.string()).default([]),
  /** the env file Vigil writes `environment` to, in the directory */
  env_file: z.string().default('.env'),
  env_files: z.array(AppEnvFileSchema).default([]),
  /** files besides the compose files whose changes a deploy with only_if_changed weighs */
  watch_files: z.array(AppWatchFileSchema).default([]),
  /** pull its images before a deploy */
  pull: z.boolean().default(true),
  /** `docker compose build` before a deploy */
  compose_build: z.boolean().default(false),
  /**
   * which containers a deploy makes again: `changed` (compose's own way: those whose config or image changed) or
   * `always` (`docker compose down` first, so every container is made again)
   */
  recreate: z.enum(['changed', 'always']).default('changed'),
  /** services left out of its state (a one-off job's container that exits) */
  untracked_services: z.array(z.string()).default([]),
  /** args added to `docker compose up` (and to `docker stack deploy` on a swarm) */
  up_args: z.array(z.string()).default([]),
  /** args added to `docker compose build` */
  build_args: z.array(z.string()).default([]),
  /** runs every compose command through this, ${{ command }} where the command goes (`sops exec-env .env.enc '${{ command }}'`) */
  command_wrapper: z.string().default(''),
  /** the compose commands the wrapper wraps (empty: every one) */
  command_wrapper_for: z.array(z.string()).default([]),
  before_deploy: SystemCommandSchema.default(SystemCommandSchema.parse({})),
  after_deploy: SystemCommandSchema.default(SystemCommandSchema.parse({})),
  /** the registry its images come from, and the account of Vigil's to sign in with */
  registry: z.string().default(''),
  registry_account: z.string().default(''),
  /** look for newer images of what it runs (each service's tag, or follow_tags) */
  check_updates: z.boolean().default(false),
  auto_update: z.boolean().default(false),
  /** an update to one service deploys only that service (`changed`) or the whole app (`all`) */
  auto_update_scope: z.enum(['changed', 'all']).default('changed'),
  /** services an auto update leaves alone */
  auto_update_except: z.array(z.string()).default([]),
  /** wait this many minutes after a new image appears before auto updating */
  auto_update_delay_minutes: z.number().int().min(0).default(0),
  /**
   * Update only during these windows (none: whenever a newer image is found). Outside them a newer image is still
   * found, shown and alerted on; its auto update waits for the next window. The shape of a server's maintenance windows.
   */
  auto_update_windows: z.array(MaintenanceWindowSchema).max(20, 'An app has at most 20 update windows').default([]),
  /** newer tags to follow, a service=rule line each (web=1.x, *=stable; image-tags.ts) */
  follow_tags: z
    .string()
    .superRefine((v, ctx) => {
      const e = appFollowProblem(v);
      if (e) ctx.addIssue({ code: 'custom', message: e });
    })
    .default(''),
  /** with follow_tags: prereleases (rc, beta…) count too */
  follow_prereleases: z.boolean().default(false),
  /** its own vulnerability policy instead of Core's (scan-policy.ts; the ignore lists add up) */
  scan_policy_own: z.boolean().default(false),
  scan_block_severity: z.enum(SCAN_BLOCK_SEVERITIES).default('none'),
  scan_fixable_only: z.boolean().default(false),
  scan_every_deploy: z.boolean().default(false),
  /** .trivyignore lines: CVE-2026-1234 exp:2026-12-31 # why */
  scan_ignore: z
    .string()
    .superRefine((v, ctx) => {
      const e = parseIgnoreList(v).problems[0];
      if (e) ctx.addIssue({ code: 'custom', message: e });
    })
    .default(''),
  skip_secret_interp: z.boolean().default(false),
  /** its own secret environment (a slug; empty: its server's or swarm's) */
  secret_environment: z.string().default(''),
  /** the folder `${{ secrets.NAME }}` is looked for in first, then each folder above it */
  secret_path: secretPathField,
  ...gitFields,
  /** a deploy from git scans the checkout for secrets written out in it (said in the run, SecretInRepository) */
  scan_repo_for_secrets: z.boolean().default(true),
  /** source git: where the checkout goes on the server (empty: apps/<its name>) */
  checkout_dir: z.string().default(''),
  /** clone afresh at every deploy instead of pulling */
  fresh_clone: z.boolean().default(false),
  /** a push deploys even when nothing it reads changed */
  push_always_deploys: z.boolean().default(false),
  deploy_on: deployOnField,
  alerts_on: z.boolean().default(true),
  ...afterDeployFields,
  /** on, as the New app flow sets it */
  rollback_on_failure: z.boolean().default(true),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

/**
 * The source of a new app's config that does not say one: a repository is git, a service is an image, a directory
 * alone is the host's, anything else is written in Vigil. A config that names its source keeps it. Pure.
 */
export function inferAppSource(raw: Record<string, unknown>): AppSource {
  if (typeof raw.source === 'string' && (APP_SOURCES as readonly string[]).includes(raw.source)) return raw.source as AppSource;
  if (raw.repo) return 'git';
  if (raw.service) return 'image';
  if (raw.directory && !raw.compose) return 'host';
  return 'vigil';
}

// ---------------------------------------------------------------- Build
export const BuildRegistrySchema = z.object({
  domain: z.string().default('docker.io'),
  account: z.string().default(''),
  organization: z.string().default(''),
});
export const BuildConfigSchema = z.object({
  /**
   * Runs on: a server (`server_id`), or a build machine of Settings › Build machines (`build_machine`, by its name). Neither
   * is Core's own host, for builds an admin set up only; both at once is refused.
   */
  server_id: z.string().default(''),
  build_machine: z.string().default(''),
  version: VersionSchema.default({ major: 0, minor: 0, patch: 0 }),
  bump_version: z.boolean().default(true),
  image_name: z.string().default(''),
  image_tag: z.string().default(''),
  tag_latest: z.boolean().default(true),
  tag_version: z.boolean().default(true),
  tag_commit: z.boolean().default(true),
  links: z.array(z.string()).default([]),
  ...gitFields,
  deploy_on: deployOnField,
  files_on_host: z.boolean().default(false),
  build_path: z.string().default('.'),
  dockerfile_path: z.string().default('Dockerfile'),
  registries: z.array(BuildRegistrySchema).default([]),
  skip_secret_interp: z.boolean().default(false),
  use_buildx: z.boolean().default(false),
  extra_args: z.array(z.string()).default([]),
  before_build: SystemCommandSchema.default(SystemCommandSchema.parse({})),
  /** a Dockerfile written in the UI */
  dockerfile: z.string().default(''),
  build_args: z.string().default(''),
  secret_args: z.string().default(''),
  labels: z.string().default(''),
});
export type BuildConfig = z.infer<typeof BuildConfigSchema>;

// ---------------------------------------------------------------- build machines (Settings › Build machines)
/** A build machine's name: what a build's `build_machine` says. Lower case letters, digits and -, up to 63. */
export const BUILD_MACHINE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const machineBase = {
  name: z.string().regex(BUILD_MACHINE_NAME, 'A build machine name is lower case letters, digits and -'),
  description: z.string().max(500).default(''),
  /** any build may run on it; off, only builds an admin set up (it gets the build's git and registry tokens) */
  any_build: z.boolean().default(false),
};
/**
 * Where builds run besides a server: `agent`, a Vigil agent at an address that Core dials for each build (its key
 * pinned at first contact), or `aws`, an EC2 instance started for each build and terminated after it (Core's AWS
 * credentials from its environment; the image runs the agent on `agent_port`).
 */
export const BuildMachineSchema = z.discriminatedUnion('kind', [
  z.object({
    ...machineBase,
    kind: z.literal('agent'),
    address: z.string().default(''),
    public_key: z.string().default(''),
    insecure_tls: z.boolean().default(false),
  }),
  z.object({
    ...machineBase,
    kind: z.literal('aws'),
    region: z.string().default('us-east-1'),
    instance_type: z.string().default('c5.2xlarge'),
    disk_gb: z.number().int().min(8).max(16384).default(20),
    ami_id: z.string().default(''),
    subnet_id: z.string().default(''),
    key_pair_name: z.string().default(''),
    assign_public_ip: z.boolean().default(true),
    /** Core reaches the instance at its public address (off: its private one) */
    reach_by_public_ip: z.boolean().default(false),
    security_group_ids: z.array(z.string()).default([]),
    user_data: z.string().default(''),
    agent_port: z.number().int().min(1).max(65535).default(8461),
    /** the agent answers wss:// (off: ws://) */
    tls: z.boolean().default(false),
    public_key: z.string().default(''),
    insecure_tls: z.boolean().default(false),
  }),
]);
export type BuildMachine = z.infer<typeof BuildMachineSchema>;

// ---------------------------------------------------------------- Workflow (workflows: steps, inputs, triggers)
/**
 * A workflow is steps in order. A step is a `call` (any execution, on one target or on every resource a name pattern
 * matches), a `script` (TypeScript run with a ready `vigil` client), a `checkout` (clone or pull a git repository on
 * a server, then run commands there) or a `parallel` group of those that run at once. In a sync file a step may leave
 * `kind` out: its keys say it (`stepKindOf`).
 */
export const WORKFLOW_STEP_KINDS = ['call', 'script', 'checkout', 'parallel'] as const;
export type WorkflowStepKind = (typeof WORKFLOW_STEP_KINDS)[number];
/** a name a script reads an input by, and `${{ inputs.NAME }}` in a call's params */
export const WORKFLOW_INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const stepBase = {
  /** what the step is called in a run; empty: said from what it does */
  name: z.string().max(120).default(''),
  enabled: z.boolean().default(true),
  /** a failure of this step is said, and the workflow goes on */
  continue_on_error: z.boolean().default(false),
};
/** A step's kind from its keys, as a file may leave it out: `steps` is a group, `source` a script, `repo` a checkout, anything else a call. */
export const stepKindOf = (o: Record<string, unknown>): WorkflowStepKind =>
  typeof o.kind === 'string' && (WORKFLOW_STEP_KINDS as readonly string[]).includes(o.kind)
    ? (o.kind as WorkflowStepKind)
    : 'steps' in o
      ? 'parallel'
      : 'source' in o
        ? 'script'
        : 'repo' in o
          ? 'checkout'
          : 'call';
export const CallStepSchema = z.object({
  kind: z.literal('call'),
  ...stepBase,
  /** the execution's API name: DeployApp, PruneImages, RunWorkflow, Sleep… */
  call: z.string().min(1),
  /** its params; a string may say `${{ inputs.NAME }}` */
  params: z.record(z.string(), z.any()).default({}),
  /** a name pattern (`web-*`, `*db*`): the call runs once on every resource of its kind whose name matches */
  targets: z.string().trim().default(''),
});
export const ScriptStepSchema = z.object({
  kind: z.literal('script'),
  ...stepBase,
  /** TypeScript, run top to bottom with `vigil`, `inputs`, `trigger`, `YAML` and `log` ready */
  source: z.string().default(''),
  /** stop the script after this many seconds (0: never) */
  timeout_s: z.number().int().min(0).default(3600),
});
export const CheckoutStepSchema = z.object({
  kind: z.literal('checkout'),
  ...stepBase,
  /** the server it clones on (id or name) */
  server: z.string().default(''),
  git_provider: gitFields.git_provider,
  git_https: gitFields.git_https,
  git_account: gitFields.git_account,
  repo: gitFields.repo,
  branch: gitFields.branch,
  commit: gitFields.commit,
  /** where on the server; empty: the agent's repos folder, by the workflow's and the step's names */
  path: z.string().default(''),
  /** run in the checkout after it is up to date, one command a line (`#` lines are skipped) */
  commands: z.string().default(''),
});
const LeafStepSchema = z.discriminatedUnion('kind', [CallStepSchema, ScriptStepSchema, CheckoutStepSchema]);
export const ParallelStepSchema = z.object({
  kind: z.literal('parallel'),
  ...stepBase,
  /** they start together; the group fails when one of them fails (and does not say continue_on_error) */
  steps: z.array(LeafStepSchema).default([]),
});
export const WorkflowStepSchema = z.discriminatedUnion('kind', [CallStepSchema, ScriptStepSchema, CheckoutStepSchema, ParallelStepSchema]);
export type CallStep = z.infer<typeof CallStepSchema>;
export type ScriptStep = z.infer<typeof ScriptStepSchema>;
export type CheckoutStep = z.infer<typeof CheckoutStepSchema>;
export type ParallelStep = z.infer<typeof ParallelStepSchema>;
export type LeafStep = CallStep | ScriptStep | CheckoutStep;
export type WorkflowStep = LeafStep | ParallelStep;

export const WorkflowInputSchema = z.object({
  name: z.string().regex(WORKFLOW_INPUT_NAME, 'An input name is letters, digits and _, not starting with a digit'),
  /** used when a run gives none */
  default: z.string().default(''),
  description: z.string().max(500).default(''),
});

export const WorkflowScheduleSchema = z.object({
  format: z.enum(SCHEDULE_FORMATS).default('English'),
  schedule: z.string().default(''),
  /** IANA zone; empty is Core's own */
  timezone: z.string().default(''),
  enabled: z.boolean().default(true),
});

/** what can start a workflow besides a person and its schedules and webhook */
export const WORKFLOW_EVENTS = ['deployed', 'deploy_failed', 'alert_opened', 'core_started'] as const;
export const WorkflowEventSchema = z.object({
  on: z.enum(WORKFLOW_EVENTS),
  /** for a deploy or an alert: the kind of resource it is on (Stack, Deployment…); empty: any */
  type: z.string().default(''),
  /** for a deploy or an alert: a name pattern the resource matches; empty: any */
  names: z.string().trim().default(''),
  /** for an alert: the alert types (ServerUnreachable…); empty: any */
  alert_types: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
});

export const WorkflowConfigSchema = z.object({
  inputs: z.array(WorkflowInputSchema).default([]),
  steps: z.array(WorkflowStepSchema).default([]),
  schedules: z.array(WorkflowScheduleSchema).default([]),
  /** the schedules are on (one switch for all of them) */
  schedules_enabled: z.boolean().default(true),
  /** an Ok alert each time a schedule starts it */
  alert_on_schedule: z.boolean().default(false),
  events: z.array(WorkflowEventSchema).default([]),
  /** a signed push to /listener/<provider>/workflow/<id>/<branch> runs it */
  webhook_enabled: z.boolean().default(false),
  /** overrides Core's webhook secret when set */
  webhook_secret: z.string().default(''),
  /** a Warning alert when a run fails */
  alert_on_failure: z.boolean().default(true),
});
export type WorkflowConfig = z.infer<typeof WorkflowConfigSchema>;

// ---------------------------------------------------------------- Blueprint
export const BlueprintConfigSchema = z.object({
  ...gitFields,
  deploy_on: deployOnField,
  files_on_host: z.boolean().default(false),
  /** files or folders of blueprint YAML (.yaml, .yml, .json), relative to the repo or absolute on Core's host */
  paths: z.array(z.string()).default([]),
  /** UI edits to the resources it manages are committed back to its source */
  managed: z.boolean().default(false),
  /** delete resources it no longer declares */
  delete: z.boolean().default(false),
  manage_resources: z.boolean().default(true),
  only_tags: z.array(z.string()).default([]),
  include_secrets: z.boolean().default(false),
  manage_user_groups: z.boolean().default(false),
  /**
   * may the files declare a workflow with a script step (a script runs on Core's host as Core, so off
   * unless an admin turns it on here; never set by a file). the same switch holds whatever else they
   * would run on Core's own server (an app there, a checkout step, a call on it) and role declarations
   */
  script_steps: z.boolean().default(false),
  alert_while_pending: z.boolean().default(true),
  file_contents: z.string().default(''),
});
export type BlueprintConfig = z.infer<typeof BlueprintConfigSchema>;

// ---------------------------------------------------------------- NotificationChannel
export const ALERTER_ENDPOINT_TYPES = [
  'Custom',
  'Slack',
  'Discord',
  'Ntfy',
  'Pushover',
  'Telegram',
  'Gotify',
  'Teams',
  'Email',
  'Matrix',
  'GoogleChat',
  // Vigil: Web Push to the browsers people turn the alerter on in (no params: the browsers are kept by Core)
  'Browser',
] as const;
/**
 * Vigil: the fields a Custom alerter's body template may name as {{field}}. Inside a JSON string a value goes in
 * JSON-escaped; outside one it goes in as a whole JSON value (a string in quotes, `resolved` as true or false).
 */
export const ALERT_TEMPLATE_FIELDS = [
  'id',
  'delivery',
  'type',
  'level',
  'resolved',
  'title',
  'message',
  'target_type',
  'target_name',
  'server',
  'time',
  'link',
] as const;
export type AlertTemplateField = (typeof ALERT_TEMPLATE_FIELDS)[number];
/** Problems with a body template's placeholders and shape, in words ([] when it renders), from one pass. Pure. */
export function renderAlertTemplate(
  template: string,
  values: Record<AlertTemplateField, string | boolean>,
): { body: string; problems: string[] } {
  const problems: string[] = [];
  let out = '';
  let inString = false;
  for (let i = 0; i < template.length; i++) {
    const ch = template[i]!;
    if (inString && ch === '\\') {
      out += ch + (template[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (ch === '{' && template[i + 1] === '{') {
      const m = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/.exec(template.slice(i, i + 64));
      if (m) {
        const name = m[1] as AlertTemplateField;
        if (!(ALERT_TEMPLATE_FIELDS as readonly string[]).includes(name))
          problems.push(`{{${m[1]}}} is not a field: use ${ALERT_TEMPLATE_FIELDS.map((f) => `{{${f}}}`).join(', ')}`);
        else {
          const v = values[name];
          // one pass: what a value holds (a {{ too) is never read as a placeholder
          out += inString ? JSON.stringify(String(v)).slice(1, -1) : typeof v === 'boolean' ? String(v) : JSON.stringify(String(v));
        }
        i += m[0].length - 1;
        continue;
      }
    }
    out += ch;
  }
  if (!problems.length) {
    try {
      JSON.parse(out);
    } catch (e) {
      problems.push(`The body is not JSON once filled in: ${(e as Error).message}`);
    }
  }
  return { body: out, problems };
}
export type NotificationChannelEndpointType = (typeof ALERTER_ENDPOINT_TYPES)[number];
export const NotificationChannelEndpointSchema = z.object({
  type: z.enum(ALERTER_ENDPOINT_TYPES).default('Custom'),
  params: z
    .object({
      url: z.string().default(''),
      /** Ntfy email; Email recipient list (comma separated) */
      email: z.string().default(''),
      /** Telegram bot token / Gotify app token / Pushover app token / Matrix access token */
      token: z.string().default(''),
      /** Telegram chat id / Pushover user key / Matrix room id */
      chat_id: z.string().default(''),
      /** Email: smtp host, port, user, password, from */
      smtp_host: z.string().default(''),
      smtp_port: z.number().int().default(587),
      smtp_user: z.string().default(''),
      smtp_password: z.string().default(''),
      smtp_from: z.string().default(''),
      smtp_tls: z.boolean().default(true),
      /** Custom: signs every request (X-Vigil-Signature, HMAC-SHA256 over the timestamp and the body) */
      secret: z.string().default(''),
      /** Vigil, Custom: the JSON body with {{field}} placeholders (ALERT_TEMPLATE_FIELDS); empty sends the alert as the API shapes it */
      body_template: z.string().max(16_384, 'A body template is at most 16 KiB').default(''),
    })
    .default({} as never),
});
export type NotificationChannelEndpoint = z.infer<typeof NotificationChannelEndpointSchema>;
export const NotificationChannelConfigSchema = z.object({
  enabled: z.boolean().default(true),
  endpoint: NotificationChannelEndpointSchema.default(NotificationChannelEndpointSchema.parse({ params: {} })),
  /** empty sends every type */
  alert_types: z.array(z.string()).default([]),
  /** empty sends every level; else only alerts at these levels (a resolved alert keeps the level it reached) */
  alert_levels: z.array(z.enum(SEVERITY_LEVELS)).default([]),
  /** empty sends for every resource */
  resources: z.array(ResourceTargetSchema).default([]),
  skip_resources: z.array(ResourceTargetSchema).default([]),
  maintenance_windows: z.array(MaintenanceWindowSchema).default([]),
  /** Vigil: the language its alerts are written in ('en' | 'de'); empty: Core's default language (Settings › Core) */
  language: z.enum(['', 'en', 'de']).default(''),
});
export type NotificationChannelConfig = z.infer<typeof NotificationChannelConfigSchema>;

// ---------------------------------------------------------------- Role
/**
 * A role in the sync format: a document of `kind: Role` (not a resource). Resources are named, never given by id; a
 * `name` between backslashes is a pattern over names. `bindings` are who holds it: usernames and group names.
 *
 *   kind: Role
 *   name: Deployers
 *   config:
 *     description: Deploys the shop
 *     all: { App: { level: Operate, specific: [Logs] } }
 *     targets: [{ type: Server, name: prod-1, level: View, specific: [Terminal] }]
 *     capabilities: [audit.read]
 *     bindings: { users: [ada], groups: [platform] }
 */
const RoleGrantSchema = z.object({
  level: z.enum(['None', 'View', 'Operate', 'Manage']).default('None'),
  specific: z.array(z.enum(['Terminal', 'Attach', 'Inspect', 'Logs', 'Processes'])).default([]),
});
export const RoleConfigSchema = z.object({
  description: z.string().max(500).default(''),
  /** base permissions per resource type */
  all: z.record(z.string(), RoleGrantSchema).default({}),
  /** permissions on single resources, each named */
  targets: z.array(RoleGrantSchema.extend({ type: z.string(), name: z.string().min(1) })).default([]),
  capabilities: z.array(z.enum(['audit.read', 'secrets.environments.manage'])).default([]),
  bindings: z
    .object({ users: z.array(z.string()).default([]), groups: z.array(z.string()).default([]) })
    .default({ users: [], groups: [] }),
});
export const RoleDocSchema = z.object({
  kind: z.literal('Role'),
  name: z.string().trim().min(1).max(64),
  config: RoleConfigSchema.default(() => RoleConfigSchema.parse({})),
});
export type RoleDoc = z.infer<typeof RoleDocSchema>;

export const CONFIG_SCHEMAS = {
  Server: ServerConfigSchema,
  Swarm: SwarmConfigSchema,
  App: AppConfigSchema,
  Build: BuildConfigSchema,
  Workflow: WorkflowConfigSchema,
  Blueprint: BlueprintConfigSchema,
  NotificationChannel: NotificationChannelConfigSchema,
  Sandbox: SandboxConfigSchema,
} as const;

export type ConfigOf = {
  Server: ServerConfig;
  Swarm: SwarmConfig;
  App: AppConfig;
  Build: BuildConfig;
  Workflow: WorkflowConfig;
  Blueprint: BlueprintConfig;
  NotificationChannel: NotificationChannelConfig;
  Sandbox: SandboxConfig;
};
