/**
 * What Vigil's MCP server offers, as data: every tool (its name, words, input schema and hints), every resource and
 * every prompt. The server (mcp/server.ts) registers these and runs each tool with its handler (mcp/tools.ts);
 * `node scripts/mcp-tools.mjs` writes the reference from this same list (`npm run docs:gen` makes the docs' MCP tools page of it). Nothing here touches
 * Core's state, so the script can read it without a database.
 *
 * Every tool acts as the API key's user: the same permission checks, the same masking as the HTTP API, and an MCP
 * session never sees a secret as typed. Tools that remove or stop something take `confirm: true` (and are asked about
 * again through the client when it can ask its person: elicitation).
 */
import { z } from 'zod';
import { RESOURCE_TYPES } from '@vigil/shared';

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  /** zod raw shape of the arguments (strict: unknown keys are refused) */
  input: z.ZodRawShape;
  annotations: ToolAnnotations;
  /** which part of the reference it belongs to */
  group: 'Fleet' | 'Lifecycle' | 'Logs and runs' | 'Alerts' | 'Secrets' | 'Create' | 'Sandboxes' | 'Any call';
}

const ResourceType = z.enum(RESOURCE_TYPES).describe('The kind of resource: ' + RESOURCE_TYPES.join(', '));
const Runnable = z.enum(['app']).default('app').describe('app: what Vigil deploys (a compose project, or one image)');
const name = z.string().min(1).max(200).describe('Its name or id, as vigil_list_resources shows it');
const wait = z
  .boolean()
  .default(true)
  .describe(
    'true (default): wait until the run ends, streaming its log as progress; false: answer at once with the run id, to follow with vigil_get_run',
  );
const waitSeconds = z
  .number()
  .int()
  .min(1)
  .max(3600)
  .default(600)
  .describe('With wait: stop waiting after this many seconds (the run carries on) — default 600');
const confirm = z
  .literal(true)
  .describe('Must be true: you checked the target is the right one, and its person agreed. Without it the tool refuses');
const since = z
  .string()
  .max(40)
  .optional()
  .describe('Only what happened after this: a duration back from now (30s, 15m, 2h, 7d) or an ISO time');

/**
 * The least access a key needs for a tool to do anything at all. A session lists only the tools its key can
 * use (a View only key no lifecycle tools; View and operate no tools that write or open a shell). The generic tools
 * (vigil_read, vigil_write, vigil_execute) are always listed: they refuse what the key cannot do, naming its limit.
 */
export const TOOL_NEEDS: Record<string, 'Operate' | 'Manage'> = {
  vigil_deploy: 'Operate',
  vigil_start: 'Operate',
  vigil_restart: 'Operate',
  vigil_stop: 'Operate',
  vigil_destroy: 'Operate',
  vigil_run: 'Operate',
  vigil_destroy_sandbox: 'Operate',
  vigil_close_alert: 'Manage',
  vigil_create_app: 'Manage',
  vigil_create_sandbox: 'Manage',
  vigil_run_in_sandbox: 'Manage',
};
const ACCESS_RANK = { View: 0, Operate: 1, Manage: 2 } as const;
/** The tools a key with this access is offered (undefined: a session not signed in with a key: every tool). */
export const toolsFor = (access?: 'View' | 'Operate' | 'Manage') =>
  MCP_TOOLS.filter((t) => !access || !TOOL_NEEDS[t.name] || ACCESS_RANK[access] >= ACCESS_RANK[TOOL_NEEDS[t.name]]);

export const MCP_TOOLS: ToolSpec[] = [
  // ---------------------------------------------------------------- fleet
  {
    name: 'vigil_fleet_status',
    title: 'Fleet status',
    group: 'Fleet',
    description:
      'Start here. One overview of the whole fleet as this key may see it: servers (connected or not), apps and sandboxes counted by state with the names of any that are unhealthy, stopped or failing, open alerts by level, runs going now, and runs that failed in the last 24 hours. View only.',
    input: {},
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_list_resources',
    title: 'List or find resources',
    group: 'Fleet',
    description:
      'List resources of one kind with their state and key facts (server, image, repo, last run). Filter by part of the name or description (query), by state (e.g. Running, Unhealthy, Down, Stopped) or by tag. Use the name it shows with the other tools.',
    input: {
      type: ResourceType,
      query: z.string().max(200).optional().describe('Part of the name or description, any case'),
      state: z
        .string()
        .max(40)
        .optional()
        .describe('Only this state, as the list shows it (Running, Unhealthy, Down, Stopped, Ok, NotOk…)'),
      tag: z.string().max(100).optional().describe('Only resources with this tag'),
      limit: z.number().int().min(1).max(500).default(100).describe('At most this many (default 100)'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_get_resource',
    title: 'A resource: state and facts',
    group: 'Fleet',
    description:
      'One resource whole: its state, facts and config as written (`${{ secrets.NAME }}` stays as written; secrets are always masked), what runs on it now, its open alerts and its last five runs. For an app, also its services and their containers.',
    input: { type: ResourceType, name },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_inspect_container',
    title: 'Inspect a container',
    group: 'Fleet',
    description:
      "Docker's inspect of one container (its config, state, health, mounts, networks), with every secret Vigil knows replaced by a mask. Name a server and a container, or an app and one of its services. Needs the Inspect permission.",
    input: {
      server: z.string().max(200).optional().describe('The server the container is on (with container)'),
      container: z.string().max(300).optional().describe('The container name or id (with server)'),
      app: z.string().max(200).optional().describe('An app (with service), instead of server and container'),
      service: z.string().max(200).optional().describe("The app's compose service"),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  // ---------------------------------------------------------------- lifecycle
  {
    name: 'vigil_deploy',
    title: 'Deploy or redeploy',
    group: 'Lifecycle',
    description:
      "Deploy an app (docker compose up, or docker stack deploy on a swarm, with Vigil's checks: pull, the deploy, health, rollback on failure when set). On one already running this is a redeploy with the current config. Records a run; waits and streams the log by default. Needs Operate on it.",
    input: { type: Runnable, name, wait, wait_seconds: waitSeconds },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_start',
    title: 'Start',
    group: 'Lifecycle',
    description: 'Start the stopped containers of an app (nothing is recreated). Needs Operate.',
    input: { type: Runnable, name, wait, wait_seconds: waitSeconds },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_restart',
    title: 'Restart',
    group: 'Lifecycle',
    description: 'Restart the containers of an app as they are. Needs Operate.',
    input: { type: Runnable, name, wait, wait_seconds: waitSeconds },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'vigil_stop',
    title: 'Stop',
    group: 'Lifecycle',
    description:
      "Stop an app's containers: what they serve goes down until started again. Asks its person first when the client can ask; refuses without confirm: true. Needs Operate.",
    input: { type: Runnable, name, confirm, wait, wait_seconds: waitSeconds },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_destroy',
    title: 'Destroy containers',
    group: 'Lifecycle',
    description:
      "Remove an app's containers (docker compose down / docker rm). The resource and its config stay in Vigil and can be deployed again; anonymous data in the containers is lost. Asks first when the client can; refuses without confirm: true. Needs Operate.",
    input: { type: Runnable, name, confirm, wait, wait_seconds: waitSeconds },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_run',
    title: 'Run a workflow',
    group: 'Lifecycle',
    description:
      'Run a workflow: its steps in order (calls, scripts, checkouts, groups that run at once), with inputs over its defaults. What it does is whatever its author made it do: read it with vigil_get_resource first if unsure. Needs Operate.',
    input: {
      name,
      inputs: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('The workflow’s inputs by name, over its defaults (a name it does not declare is refused)'),
      wait,
      wait_seconds: waitSeconds,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  // ---------------------------------------------------------------- logs and runs
  {
    name: 'vigil_get_logs',
    title: 'Container logs',
    group: 'Logs and runs',
    description:
      "What an app's services, a sandbox or any container printed: the last N lines (tail), only since a time, and only lines holding any of the search words (or all, with match: all). Secrets are masked. Needs the Logs permission.",
    input: {
      type: z.enum(['app', 'sandbox', 'container']).describe('What to read: app, sandbox, or container (with server)'),
      name: z.string().min(1).max(300).describe('The app or sandbox name, or the container name'),
      server: z.string().max(200).optional().describe('For a container: the server it is on'),
      services: z.array(z.string().max(200)).max(50).optional().describe('For an app: only these compose services'),
      tail: z.number().int().min(1).max(5000).default(200).describe('The last this many lines (default 200)'),
      since,
      search: z.array(z.string().min(1).max(200)).max(20).optional().describe('Only lines holding these words (any case)'),
      match: z.enum(['any', 'all']).default('any').describe('With search: lines with any of the words (default) or all of them'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_list_runs',
    title: 'Recent runs and changes',
    group: 'Logs and runs',
    description:
      "Vigil's Activity, newest first: deploys, builds, workflow runs, and every config change, with who did it, whether it went well and whether it came through MCP. Filter by a resource, by failed or running only, and by time.",
    input: {
      type: ResourceType.optional(),
      name: z.string().max(200).optional().describe('With type: one resource’s runs'),
      outcome: z.enum(['any', 'failed', 'running']).default('any'),
      since,
      limit: z.number().int().min(1).max(200).default(30),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_get_run',
    title: 'A run and its log',
    group: 'Logs and runs',
    description:
      'One run by id: its state, who started it, and each stage with its command and output (the last lines of each, tail per stage).',
    input: {
      id: z.string().min(1).max(100).describe('The run id a tool or vigil_list_runs gave'),
      tail: z.number().int().min(1).max(2000).default(80).describe('Lines kept from the end of each stage’s output'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_explain_failure',
    title: 'Why did the last run fail',
    group: 'Logs and runs',
    description:
      'Why a run failed, in plain words: the stage that failed, its command, the error it ended with, and the log lines around it. Name a run by id, or a resource (its last failed run). Use it right after a deploy fails.',
    input: {
      id: z.string().max(100).optional().describe('A run id'),
      type: ResourceType.optional().describe('Or a resource: its last failed run'),
      name: z.string().max(200).optional(),
      context: z.number().int().min(1).max(200).default(25).describe('Log lines kept around the error'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  // ---------------------------------------------------------------- alerts
  {
    name: 'vigil_list_alerts',
    title: 'Open alerts',
    group: 'Alerts',
    description:
      'Alerts, newest first: open ones by default (closed too with include_closed), with their level, what they are about and since when.',
    input: {
      level: z.enum(['Critical', 'Warning', 'Ok']).optional(),
      type: ResourceType.optional(),
      name: z.string().max(200).optional().describe('With type: one resource’s alerts'),
      include_closed: z.boolean().default(false),
      limit: z.number().int().min(1).max(200).default(50),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_close_alert',
    title: 'Close (acknowledge) an alert',
    group: 'Alerts',
    description:
      'Close an open alert: it is acknowledged and leaves the open list (it opens again if the problem comes back). Needs Manage on its target, or an admin.',
    input: { id: z.string().min(1).max(100).describe('The alert id vigil_list_alerts gave') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  // ---------------------------------------------------------------- secrets (names, usage and history; never a value)
  {
    name: 'vigil_list_secret_names',
    title: 'Secret names',
    group: 'Secrets',
    description:
      "The names of the secrets and plain values Vigil holds, by folder, with the environments each has a value in. Names only: no value is ever read over MCP, and no tool here sets one. Reference one in a config as `${{ secrets.NAME }}` (looked for in the resource’s folder, then each folder above) or `${{ secrets['/folder/NAME'] }}`.",
    input: {
      path: z.string().max(300).optional().describe('A folder, e.g. /shop/payments (default: every folder)'),
      env: z.string().max(60).optional().describe('Only names with a value in this environment (its slug)'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_secret_usage',
    title: 'Where a secret is used',
    group: 'Secrets',
    description: 'Which apps were deployed with a secret (or with any secret of a folder), when, and whether its value changed since.',
    input: {
      path: z.string().max(300).optional().describe('Its folder (default /)'),
      name: z.string().max(120).optional().describe('The secret’s name; none: every use in the folder'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_secret_history',
    title: 'A secret’s history',
    group: 'Secrets',
    description:
      'A secret’s versions, newest first: who set each, when, in which environment, and whether it is the current one. Digests tell two versions apart; no value is shown.',
    input: {
      path: z.string().max(300).optional().describe('Its folder (default /)'),
      name: z.string().min(1).max(120),
      env: z.string().max(60).optional().describe('One environment (its slug)'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_secrets_changed_since_deploy',
    title: 'Secrets changed since deploy',
    group: 'Secrets',
    description:
      'The apps still running with a value that has changed since their last deploy, and which names. Deploy one again (vigil_deploy) to give it the new values.',
    input: {},
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  // ---------------------------------------------------------------- create
  {
    name: 'vigil_create_app',
    title: 'Create an app',
    group: 'Create',
    description:
      'Create an app from compose text or a git address. Preview first (preview: true, the default): the compose file is read and checked by `docker compose config` on the server, and the answer shows the services, images, ports, volumes and the variables it needs, and what would be created. Nothing is made until you call again with preview: false. Then deploy it with vigil_deploy. Needs permission to create apps and Attach on the server.',
    input: {
      name: z
        .string()
        .min(1)
        .max(100)
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, 'Letters, digits, dot, dash and underscore')
        .describe('The new app’s name'),
      server: z.string().min(1).max(200).describe('The server it runs on'),
      compose: z
        .string()
        .max(512 * 1024)
        .optional()
        .describe('The compose file text (or give git)'),
      environment: z
        .string()
        .max(64 * 1024)
        .optional()
        .describe('KEY=value lines for its .env; `${{ secrets.NAME }}` takes a Vigil secret or plain value'),
      git: z
        .string()
        .max(500)
        .optional()
        .describe('A git address (https://github.com/owner/repo, owner/repo, git@host:owner/repo.git) instead of compose'),
      branch: z.string().max(200).optional(),
      compose_path: z.string().max(500).optional().describe('With git: which compose file (as the preview lists them); default the first'),
      git_account: z.string().max(200).optional().describe('With git: the git account (Settings › Git accounts) for a private repository'),
      preview: z.boolean().default(true).describe('true (default): check and show, create nothing; false: create it'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  // ---------------------------------------------------------------- sandboxes
  {
    name: 'vigil_create_sandbox',
    title: 'Create a sandbox',
    group: 'Sandboxes',
    description:
      'Create and boot a sandbox: a small microVM (microsandbox) from any OCI image on a server that has msb, for running untrusted or throwaway commands. Then run commands in it with vigil_run_in_sandbox and remove it with vigil_destroy_sandbox.',
    input: {
      name: z
        .string()
        .min(1)
        .max(60)
        .regex(/^[a-z][a-z0-9._-]*$/, 'Lower-case letters, digits, dot, dash, underscore; a letter first')
        .describe('Its name'),
      server: z.string().min(1).max(200).describe('A server with msb (vigil_list_resources type Server shows them)'),
      image: z.string().min(1).max(300).default('alpine').describe('Any OCI image (alpine, python:3.12…)'),
      cpus: z.number().int().min(1).max(16).default(1),
      memory_mib: z.number().int().min(128).max(65536).default(512),
      network: z.boolean().default(true).describe('false: no network at all'),
      wait,
      wait_seconds: waitSeconds,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'vigil_run_in_sandbox',
    title: 'Run a command in a sandbox',
    group: 'Sandboxes',
    description:
      "Run one shell command in a running sandbox and answer with its output and exit code (it waits). Needs Operate and Terminal on the sandbox, and a Manage API key (a shell is never a View and operate key's).",
    input: {
      name,
      command: z
        .string()
        .min(1)
        .max(16 * 1024)
        .describe('A shell command (sh -c)'),
      workdir: z.string().max(500).optional(),
      timeout_s: z.number().int().min(1).max(3600).default(120),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'vigil_destroy_sandbox',
    title: 'Destroy a sandbox',
    group: 'Sandboxes',
    description:
      'Stop and remove a sandbox’s microVM and its disk (the Vigil resource stays, to deploy again, unless delete: true). Refuses without confirm: true.',
    input: {
      name,
      confirm,
      delete: z.boolean().default(false).describe('Also delete the sandbox resource from Vigil'),
      wait,
      wait_seconds: waitSeconds,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  // ---------------------------------------------------------------- any call
  {
    name: 'vigil_list_calls',
    title: 'List API calls',
    group: 'Any call',
    description:
      "Every call Vigil's API has, by kind (read, write, execute), with a summary and its params where known: what vigil_read, vigil_write and vigil_execute take. Filter by part of the name (query, e.g. App, Log, Alert).",
    input: {
      kind: z.enum(['read', 'write', 'execute']).optional(),
      query: z.string().max(100).optional().describe('Part of the call name, any case'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_read',
    title: 'Any read',
    group: 'Any call',
    description: 'Call any read by its API name (vigil_list_calls lists them) with its params, as POST /api/v1/<name> does. View only.',
    input: {
      call: z.string().min(1).max(100).describe('The read’s name, e.g. ListAppServices'),
      params: z.record(z.string(), z.unknown()).default({}),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'vigil_write',
    title: 'Any write',
    group: 'Any call',
    description:
      'Call any write by its API name (vigil_list_calls lists them) with its params: creates, changes and deletes config (CreateTag, UpdateApp, DeleteTag…). Every write is recorded in Activity marked as coming through MCP. A write that deletes or removes something refuses without confirm: true. Account, key and secrets-password calls are not offered here.',
    input: {
      call: z.string().min(1).max(100).describe('The write’s name, e.g. UpdateApp'),
      params: z.record(z.string(), z.unknown()).default({}),
      confirm: z.boolean().optional().describe('true for a write that deletes or removes something'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'vigil_execute',
    title: 'Any execution',
    group: 'Any call',
    description:
      'Start any execution by its API name (vigil_list_calls lists them; e.g. PullApp, RunBuild, PruneImages) with its params; the target param is the one the execution names (app, server, build…). Destructive ones (Destroy, Prune, Delete, Remove, Stop all) refuse without confirm: true. Waits and streams the log by default.',
    input: {
      call: z.string().min(1).max(100).describe('The execution’s name, e.g. RunBuild'),
      params: z.record(z.string(), z.unknown()).default({}),
      confirm: z.boolean().optional().describe('true for a destructive execution'),
      wait,
      wait_seconds: waitSeconds,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
];

/** writes an MCP session is never offered (vigil_write refuses them): its own keys, accounts and the secrets password */
export const MCP_BLOCKED_WRITES = new Set([
  'CreateApiKey',
  'DeleteApiKey',
  'CreateApiKeyForServiceUser',
  'DeleteApiKeyForServiceUser',
  'UnlockSecrets',
  'LockSecrets',
  'SetSecretsPassword',
  'ChangeSecretsPassword',
  'ResetSecretsPasswordWithRecoveryKey',
  'RotateSecretsRecoveryKey',
  'UpdateUserPassword',
  'SetUserPassword',
  'ResetUserTwoFactor',
  'UpdateUsername',
  'UpdateUserAdmin',
  'UpdateMcpSettings',
  // a value never passes through an AI client's context, in either direction: nothing here reads one or sets one
  'RevealSecret',
  'ExportSecrets',
  'CreateSecretShare',
  'SetSecrets',
  'CreateSecret',
  'ImportSecrets',
  'MakeSecretFromFinding',
  'SetSecretGrant',
  'DeleteSecretGrant',
  'SetSecretsPolicy',
  // approvals: an AI client asks and reads; a person decides, sets who decides, and breaks the glass (the engine refuses these too)
  'ApproveRequest',
  'RejectRequest',
  'SetApprovalPolicy',
  'DeleteApprovalPolicy',
  'StartBreakGlass',
  'EndBreakGlass',
  // the importer: another tool's key and every value it holds pass through these (a person imports, in Vigil or the CLI)
  'ConnectImportSource',
  'EndImport',
]);
/** executions an MCP session is never offered: Core's database and keys */
export const MCP_BLOCKED_EXECUTIONS = new Set(['RestoreCoreDatabase', 'RotateCoreKeys', 'RunImport', 'HandOverImport']);
/**
 * Classes of call an MCP session never makes, by name and whatever its kind (read, write or execution):
 * key material (an agent's, Core's, a backup's, the vault's, an API or onboarding key), the vault and backup
 * encryption, passwords and recovery keys, anything that reveals a value, tokens, a swarm's join command (its token).
 * Deny by default: a call registered tomorrow whose name is of such a class is refused from the day it exists. The
 * lists above named calls one by one, and the backup key (ShowBackupKey hands out the private key), its rotation, the
 * vault key's and the LDAP bind password's reveal were never added to them.
 */
export const MCP_BLOCKED_CLASSES: readonly RegExp[] = [
  /Keys?(?![a-z])/,
  /Vault/,
  /Encrypt/,
  /Password/,
  /Recovery/,
  /Reveal/,
  /Token/,
  /JoinCommand/,
];
/**
 * The only calls of those classes an MCP session may make: reads that say a state and hold no material (ids,
 * fingerprints, names, a public key). Adding one here is a decision, made per call.
 */
export const MCP_CLASS_READS: ReadonlySet<string> = new Set([
  'GetBackupKey',
  'GetVaultKeyStatus',
  'GetPushKey',
  'ListApiKeys',
  'ListApiKeysForServiceUser',
  'ListOnboardingKeys',
]);
/** Whether an MCP session is refused this call (vigil_read, vigil_write, vigil_execute; vigil_list_calls leaves it out). */
export function mcpRefuses(kind: 'read' | 'write' | 'execute', call: string): boolean {
  if (kind === 'write' && MCP_BLOCKED_WRITES.has(call)) return true;
  if (kind === 'execute' && MCP_BLOCKED_EXECUTIONS.has(call)) return true;
  if (kind === 'read' && MCP_CLASS_READS.has(call)) return false;
  return MCP_BLOCKED_CLASSES.some((re) => re.test(call));
}
/** a write whose name says it removes something needs confirm: true */
export const destructiveWrite = (name: string) => /^(Delete|Remove|Prune|Destroy)/.test(name);

export interface ResourceSpec {
  name: string;
  uri: string;
  title: string;
  description: string;
}
export const MCP_RESOURCES: ResourceSpec[] = [
  {
    name: 'fleet',
    uri: 'vigil://fleet',
    title: 'Fleet overview',
    description: 'The fleet as vigil_fleet_status shows it, as JSON. Subscribe to hear when any resource changes state.',
  },
  {
    name: 'app',
    uri: 'vigil://app/{name}',
    title: 'An app',
    description: 'An app’s state, facts and services as JSON. Subscribe to hear when it changes.',
  },
  {
    name: 'server',
    uri: 'vigil://server/{name}',
    title: 'A server',
    description: 'A server’s state, facts and health as JSON. Subscribe to hear when it changes.',
  },
  {
    name: 'run-log',
    uri: 'vigil://run/{id}/log',
    title: 'A run’s log',
    description: 'A run as plain text: each stage, its command and its output.',
  },
];

export interface PromptSpec {
  name: string;
  title: string;
  description: string;
  args: Record<string, { description: string; required: boolean }>;
}
export const MCP_PROMPTS: PromptSpec[] = [
  {
    name: 'diagnose_app',
    title: 'Diagnose a failing app',
    description: 'Find out why an app is failing or unhealthy, and propose a fix (nothing is changed without asking).',
    args: { app: { description: 'The app’s name', required: true } },
  },
  {
    name: 'deploy_compose_safely',
    title: 'Deploy a compose file safely',
    description: 'Preview a compose file on a server, create the app, deploy it, and check it came up healthy.',
    args: {
      name: { description: 'The new app’s name', required: true },
      server: { description: 'The server to run it on', required: true },
      compose: { description: 'The compose file text (or ask for it)', required: false },
    },
  },
  {
    name: 'what_changed',
    title: 'What changed lately',
    description: 'What changed in the fleet: deploys, failures, config changes and alerts over the last hours.',
    args: { hours: { description: 'How far back, in hours (default 24)', required: false } },
  },
];
