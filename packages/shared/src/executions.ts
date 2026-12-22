/**
 * Every execution (by its API name), what it acts on, the param that names its target, what it says in the UI
 * and whether it destroys something. Core checks permissions and runs them; the UI draws buttons, the workflow
 * editor and the command palette from this one list.
 */
import { resourceKey } from './common.ts';
import type { ResourceType } from './common.ts';

export interface ExecutionMeta {
  /** the resource it acts on; System for core-wide ones */
  target: ResourceType | 'System';
  /** the param naming the target resource (id or name) */
  key?: string;
  /** one target by `key`, or several by `<key>s` (names or ids) or `pattern`: a run each, under one parent run */
  many?: boolean;
  /** the verb on its button */
  label: string;
  /** asks before it runs */
  destructive?: boolean;
  /** an extra param that names a container on a server, for container-level executions */
  container?: boolean;
  /** what it needs beyond Operate */
  admin?: boolean;
  /** the level it needs on its target, when more than Operate (checked before its run starts) */
  level?: 'Manage';
  /**
   * It asks whoever runs it to prove at that moment that it is them, before its run starts: `password` or `code` (a
   * code from their authenticator, or a recovery code) among its params, or, for an account that has neither, a
   * sign-in of the last ten minutes. So it runs only from a call its person makes themselves: never from a workflow,
   * a schedule, a webhook or an AI client.
   */
  proof?: boolean;
}

const e = (target: ExecutionMeta['target'], label: string, x: Partial<ExecutionMeta> = {}): ExecutionMeta => ({
  target,
  label,
  key: target === 'System' ? undefined : (x.key ?? resourceKey(target)),
  ...x,
});

export const EXECUTIONS = {
  // apps: each takes one `app`, or `apps` (names or ids) or a name `pattern` to run on several (one run each, under
  // this one); DeployApp's `only_if_changed` deploys only what changed since its last deploy, `anyway` once past a
  // scan that held it (Manage, checked by its call)
  DeployApp: e('App', 'Deploy', { many: true }),
  PullApp: e('App', 'Pull images', { many: true }),
  StartApp: e('App', 'Start', { many: true }),
  RestartApp: e('App', 'Restart', { many: true }),
  StopApp: e('App', 'Stop', { many: true }),
  DestroyApp: e('App', 'Destroy', { destructive: true, many: true }),
  RunAppService: e('App', 'Run service'),
  // stop a one-off service run (its container is taken down)
  CancelAppServiceRun: e('App', 'Cancel service run'),
  // deploy the files (and environment) of an earlier deploy again
  RollbackApp: e('App', 'Roll back'),
  // ask its repository for new commits now (Check for new commits on): what moved runs as a push would
  CheckForCommits: e('App', 'Check for new commits'),
  // sandboxes (microsandbox microVMs)
  DeploySandbox: e('Sandbox', 'Deploy'),
  StartSandbox: e('Sandbox', 'Start'),
  StopSandbox: e('Sandbox', 'Stop'),
  RestartSandbox: e('Sandbox', 'Restart'),
  DestroySandbox: e('Sandbox', 'Destroy', { destructive: true }),
  RunSandboxCommand: e('Sandbox', 'Run a command'),
  // an app's checks, so every run is counted where executions are (the dashboard's activity)
  RunCheck: e('App', 'Run checks'),
  // builds: one by `build`, or several by `builds` (names or ids) or a name `pattern`
  RunBuild: e('Build', 'Build', { many: true }),
  CancelBuild: e('Build', 'Cancel build'),
  // workflows: one by `workflow`, or several by `workflows: [...]` or `pattern`; a cancel by `workflow` or `run`
  RunWorkflow: e('Workflow', 'Run'),
  CancelWorkflowRun: e('Workflow', 'Cancel'),
  // blueprints
  ApplyBlueprint: e('Blueprint', 'Apply blueprint'),
  SaveToBlueprint: e('Blueprint', 'Save to blueprint'),
  // alerters
  TestNotificationChannel: e('NotificationChannel', 'Send a test alert'),
  SendAlert: e('System', 'Send an alert'),
  // containers on a server
  StartContainer: e('Server', 'Start container', { container: true }),
  RestartContainer: e('Server', 'Restart container', { container: true }),
  PauseContainer: e('Server', 'Pause container', { container: true }),
  UnpauseContainer: e('Server', 'Unpause container', { container: true }),
  StopContainer: e('Server', 'Stop container', { container: true }),
  DestroyContainer: e('Server', 'Destroy container', { container: true, destructive: true }),
  StartAllContainers: e('Server', 'Start all containers'),
  RestartAllContainers: e('Server', 'Restart all containers'),
  PauseAllContainers: e('Server', 'Pause all containers'),
  UnpauseAllContainers: e('Server', 'Unpause all containers'),
  StopAllContainers: e('Server', 'Stop all containers', { destructive: true }),
  PruneContainers: e('Server', 'Prune stopped containers', { destructive: true }),
  DeleteNetwork: e('Server', 'Delete network', { destructive: true }),
  PruneNetworks: e('Server', 'Prune unused networks', { destructive: true }),
  DeleteImage: e('Server', 'Delete image', { destructive: true }),
  PruneImages: e('Server', 'Prune images', { destructive: true }),
  // a Trivy vulnerability scan of an image on the server
  ScanImage: e('Server', 'Scan for vulnerabilities'),
  // a new name:tag for an image (docker tag), and a container saved as an image (docker commit): Manage on the server
  // (declared, so an Operate-only caller is refused before a run starts)
  TagImage: e('Server', 'Add a tag', { level: 'Manage' }),
  CommitContainer: e('Server', 'Save as an image', { container: true, level: 'Manage' }),
  // a volume's data goes for good, whichever app it belongs to: Manage on the server, as making one and backing one up
  DeleteVolume: e('Server', 'Delete volume', { destructive: true, level: 'Manage' }),
  PruneVolumes: e('Server', 'Prune unused volumes', { destructive: true, level: 'Manage' }),
  // a volume's backups (they need Manage on the server: a backup reads all of a volume, a restore replaces it)
  BackupVolume: e('Server', 'Back up volume', { level: 'Manage' }),
  RestoreVolume: e('Server', 'Restore volume', { destructive: true, level: 'Manage' }),
  RestoreVolumeFiles: e('Server', 'Restore files from a backup', { level: 'Manage' }),
  PruneBuildCache: e('Server', 'Prune build cache', { destructive: true }),
  PruneSystem: e('Server', 'Prune everything unused', { destructive: true, level: 'Manage' }),
  // swarm
  RemoveSwarmNodes: e('Swarm', 'Remove nodes', { destructive: true }),
  UpdateSwarmNode: e('Swarm', 'Update node'),
  RemoveSwarmStacks: e('Swarm', 'Remove stacks', { destructive: true }),
  RemoveSwarmServices: e('Swarm', 'Remove services', { destructive: true }),
  CreateSwarmConfig: e('Swarm', 'Create config'),
  RotateSwarmConfig: e('Swarm', 'Rotate config'),
  RemoveSwarmConfigs: e('Swarm', 'Remove configs', { destructive: true }),
  CreateSwarmSecret: e('Swarm', 'Create secret'),
  RotateSwarmSecret: e('Swarm', 'Rotate secret'),
  RemoveSwarmSecrets: e('Swarm', 'Remove secrets', { destructive: true }),
  // Vigil: a server starts or leaves a swarm
  InitSwarm: e('Server', 'Start a swarm', { key: 'server', level: 'Manage' }),
  // Vigil's own agent on a server, to a newer version (Manage on the server; modules/upgrades.ts)
  UpgradeAgent: e('Server', 'Upgrade agent', { key: 'server', level: 'Manage' }),
  LeaveSwarm: e('Server', 'Leave the swarm', { key: 'server', destructive: true, level: 'Manage' }),
  // system
  ClearGitCache: e('System', 'Clear the git cache', { admin: true }),
  BackupCoreDatabase: e('System', 'Back up the database', { admin: true }),
  // the audit log: an export is for admins and auditors (its own check), a sink's test for admins
  ExportAuditEvents: e('System', 'Export the audit log'),
  TestAuditSink: e('System', 'Test an audit sink', { admin: true }),
  RestoreCoreDatabase: e('System', 'Restore the database', { admin: true, destructive: true, proof: true }),
  RunAutoUpdates: e('System', 'Auto update everything', { admin: true }),
  RotateAllServerKeys: e('System', 'Rotate every server key', { admin: true }),
  RotateCoreKeys: e('System', 'Rotate Core keys', { admin: true }),
  // upgrades of Vigil itself: read the release channel, several agents one at a time (Manage on each), Core (admin)
  CheckForUpgrades: e('System', 'Check for upgrades', { admin: true }),
  UpgradeAgents: e('System', 'Upgrade agents'),
  UpgradeCore: e('System', 'Upgrade Core', { admin: true }),
  Sleep: e('System', 'Wait'),
  // the importer (Settings › Import): what a session found, brought over; the old tool told to stop managing it
  RunImport: e('System', 'Import', { admin: true }),
  HandOverImport: e('System', 'Hand over', { admin: true }),
} satisfies Record<string, ExecutionMeta>;

export type ExecutionName = keyof typeof EXECUTIONS;

export interface Execution {
  type: ExecutionName;
  params: Record<string, unknown>;
}

/**
 * Whether a call of a `many` execution names several targets (`<key>s`, names or ids, or a name `pattern`) rather
 * than one (`<key>`): it then runs once on each, a run each under its own.
 */
export function namesMany(name: string, params: Record<string, unknown>): boolean {
  const m = (EXECUTIONS as Record<string, ExecutionMeta>)[name];
  if (!m?.many || !m.key) return false;
  return (
    (params[m.key] === undefined || params[m.key] === '') && (Array.isArray(params[`${m.key}s`]) || typeof params.pattern === 'string')
  );
}
