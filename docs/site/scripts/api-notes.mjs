// What each API call does, in a line, for the calls Core registers without a summary of its own (a call's own
// `summary` in Core wins; generic resource calls and executions are described by gen.mjs). Each line was written from
// the call's handler. `npm run docs:check` lists any registered call that has neither, so a new call is described
// before the docs ship.

export const NOTES = {
  // servers and their agents
  GetServerState: "The server's state (Ok, NotOk, Disabled) with its connection: connected or not, since when, and the last error.",
  GetAgentInformation: "The server's agent: its connection, its pinned public key and fingerprint, and the agent's version when connected.",
  GetServerSystem:
    "The server's host: its OS, kernel, cores, host name, CPU, total memory, Docker and Compose versions, and whether terminals are turned off on its agent.",
  GetServerStats: "The server's latest CPU, load, memory, disks and network figures.",
  GetServerStatsHistory:
    'CPU, memory, disk and network samples in time order. `since` is an inclusive Unix timestamp in milliseconds and takes precedence over `hours` (default 1). `points` limits the result to 600 samples by default. A limit of 1 returns the newest sample. Longer series include both endpoints and use evenly spaced times. Gaps can produce fewer samples.',
  ListServerProcesses: "The processes running on the server's host (needs Processes on the server).",
  GetCoreInfo:
    "Core's title, version, public key, webhook addresses, intervals, timezone, the sign-in methods it offers, its switches, and the names of the secrets in its environment (`secrets`: empty for a View only API key and for one that reaches only chosen resources).",
  RotateServerKeys: 'Rotate the agent key of one connected server: the agent proves a new key, Core pins it, then the agent switches.',
  UpdateServerPublicKey: "Pin a server's agent key by hand (base64 SPKI), as Settings › Core shows it on the agent's host.",
  BindServerKey: "Mark the key pinned for a server as one an admin vouched for, so the GitHub App's tokens may go to that agent.",
  MarkServerSetUpByAdmin:
    "Mark a server as set up by an admin (its address, and its key when one is pinned), so the GitHub App's tokens may go to it.",
  GetServerMicrosandbox:
    "Whether the server can run sandboxes: microsandbox's version, the hypervisor (KVM or Apple's), `msb doctor`, or why it cannot.",
  ListServerSandboxes: 'Every sandbox msb lists on the server, the ones Vigil did not make included (unmanaged: listed, never touched).',
  ListMicrosandboxServers: 'The servers you can read and what each can do with sandboxes.',
  GetDiagnostics:
    "Each server's connection and engine (Docker or Podman, its version, storage driver, cgroups, compose version), and whether Core reaches the outside addresses it needs.",
  ListSecrets:
    "The names of the secrets a server's agent holds (`VIGIL_SECRET_*` on that host), or Core's own; never their values. A View only API key, and one that reaches only chosen resources, gets an empty list.",

  // containers, images, networks, volumes
  ListContainers: 'Every container on a server, with its state, image, ports, networks and the app it belongs to.',
  ListAllContainers:
    "Every container on every server you can read (or on the servers named in `servers`), with its server, its owner (the app or swarm service it belongs to, when you can read that) and `vigil` on Vigil's own container.",
  CountContainers: 'Counts of containers by state across the servers you can read.',
  InspectContainer: "A container's full `docker inspect`, secrets hidden (needs Inspect on the server).",
  GetContainerLog:
    "A container's latest log lines: `tail` (500 by default, at most 20,000), with timestamps unless turned off (needs Logs).",
  SearchContainerLog: "Lines of a container's log that hold the terms (all or any of them, or none with `invert`).",
  GetContainerStats: 'CPU, memory, network and disk figures of the containers on a server (or the ones named).',
  FindContainerOwner: 'The app a container belongs to, if any.',
  ListContainerProcesses: 'The processes inside a running container, as `docker top` gives them (needs Processes).',
  ListImages: 'Every image on a server, with its tags, size and the containers using it.',
  InspectImage: "An image's full `docker image inspect`.",
  ListImageHistory: "An image's layers, as `docker history` gives them.",
  CheckImageForUpdate: "Whether the registry holds a newer digest of an image's tag.",
  ListNetworks: 'Every network on a server, with its driver, subnet and the containers attached.',
  InspectNetwork: "A network's full `docker network inspect`.",
  CreateNetwork: 'Make a network on a server (driver, subnet, attachable, internal).',
  ListNetworkTopology: "The server's networks and the containers on each, for the topology view.",
  ListPorts: 'Every published port on the servers you can read (or the ones named), and which of them clash.',
  ListVolumes: 'Every volume on a server, with sizes when asked (`sizes`: slower).',
  InspectVolume: "A volume's full `docker volume inspect`.",
  CreateVolume: 'Make a volume on a server.',
  GetVolumeUsage: 'How much space a volume takes and which containers use it.',
  BrowseVolume: 'The files and folders at a path inside a volume.',
  ReadVolumeFile: "A text file inside a volume (the viewer's size limit applies).",
  WriteVolumeFile: 'Write a text file inside a volume (at most 256 KB, owner and mode kept; needs Manage on the server).',
  CreateVolumeFolder: 'Make a folder inside a volume (needs Manage on the server).',
  MoveVolumeFile: 'Rename or move a file or folder inside a volume (needs Manage on the server).',
  DeleteVolumeFile: 'Delete a file or folder inside a volume (needs Manage on the server).',
  GetVolumeBackupSettings: "A server's volume backup rules (which volumes, when, how many to keep) and where backups go.",
  UpdateVolumeBackupSettings:
    "Set a server's volume backup rules and its S3 destination (needs Manage on the server). `rules` replaces every rule. With `was_rules`, the rules as you read them, only what you changed in them is saved: a rule somebody else added stays, and one you both changed is refused with 409.",
  ListVolumeBackups: "The backups of a server's volumes (or one volume): when, how big, where, their checksum.",
  DeleteVolumeBackup: 'Delete one volume backup (needs Manage on the server).',
  ListVolumeBackupFiles:
    "One folder of a volume backup (`path`, '' for the top): its files and folders, read from the backup's manifest (an encrypted one opened by Core with the backup key). Needs Manage on the server.",
  PlanVolumeBackupFiles:
    'What restoring these `paths` of a backup would write (into `into`, a folder of the volume, or their place), and what is already there: files that would be replaced, links in the way. Writes nothing. Needs Manage on the server.',
  GetBackupKey:
    "Whether new backups are encrypted, the backup key's id (fingerprint), whether a copy was taken, and the keys kept for older backups; never a key (admins).",
  ShowBackupKey: "The backup key's text, once: made now when there is none (admins; with a secrets password set, unlock first).",
  RotateBackupKey:
    'A new backup key, its text shown once; the one before is kept in keys/old/ so its backups still open (admins; with a secrets password set, unlock first).',
  AddBackupKey: "A backup key from another Core (`key`: the key file's text), kept in keys/old/ to open the backups it encrypted (admins).",
  UpdateBackupEncryption: 'Encrypt new backups or not (`encrypt`: true or false); backups already made stay as they are (admins).',
  ListComposeProjects: 'Compose projects running on a server, and the app that owns each; one with none can be adopted.',
  AdoptApp:
    "Make an app of what already runs on a server: a compose project (`project`), or one container (`container`), whose settings become an image app's service. Nothing is restarted; a container's first deploy recreates it under compose, and puts it back as it was when that deploy fails.",
  GetDockerDiskUsage: "What images, containers, volumes and the build cache take on a server's disk (`docker system df`).",
  ListDockerEvents: "Docker's events on a server or several, newest first, filtered by time and type.",
  ListContainerStats: 'CPU and memory of the containers on one server.',
  ListAllContainerStats: 'CPU and memory of the containers on every server you can read (or the ones named).',

  // apps
  ListAppServices:
    'One row per service. The container field holds a running replica if possible, otherwise the first available container or null. Scaled services include the remaining replicas in additional_containers.',
  ListAllAppServices: 'The services of every app you can read.',
  GetAppStats: "An app's live CPU and memory, by service.",
  GetAppLog: "The latest log lines of an app's services (all or the ones named; needs Logs).",
  SearchAppLog: "Lines of an app's logs that hold the terms.",
  InspectAppSwarm: "A swarm app's services and tasks as the swarm reports them.",
  InspectAppSwarmService: 'One service of a swarm app, inspected (needs Inspect).',
  InspectAppContainer: "An app service's container, inspected, secrets hidden (needs Inspect).",
  GetAppCompose:
    "The compose file as it was last deployed (an image app's, as Vigil wrote it), resolved by `docker compose config`, secrets hidden.",
  ListAppDeployHistory:
    "An app's earlier deploys, newest first: when, by whom, the commit, files or image (with its digest), and whether each can be rolled back to.",
  ValidateAppCompose: 'Check a compose file (and its environment) on a server with `docker compose config` before saving.',
  RefreshApp:
    "Read the app's files again from its repository or host, and its newest commit (an image app: the compose Vigil writes from its service).",
  CheckAppForUpdate:
    "Ask the registries now whether an app's images (or followed tags) have a newer version; an image app of a build, whether the build has a newer version. Give `app`, or `apps` or a name `pattern` for several.",
  CheckForCommits:
    "Ask an app's repository for new commits now, as Check for new commits (`deploy_on.poll`) does on its schedule: a branch head, tag or release that moved since the last check runs as a push would, as whoever last saved the app; its run says what it found. Refused (409) while Check for new commits is off.",
  WriteAppFile: "Write a compose file in the app's repository (commit and push, with a message) or on its host.",
  ParseCompose: 'The services, images, ports and variables a compose file declares.',
  ListAppTemplates: 'The app templates offered in Deploy an app: the built-in ones, your apps marked as templates, and template sources.',
  GetAppTemplate: 'One app template, with its compose file.',

  // sandboxes
  GetSandboxStatus: "A sandbox's state, as msb on its server reports it.",
  GetSandboxLog: "A sandbox's latest log lines: its own output (`app`), msb's (`system`) or both (needs Logs).",
  SearchSandboxLog: "Lines of a sandbox's log that hold the terms.",
  GetSandboxStats: "A sandbox's live CPU, memory, disk and network figures.",
  InspectSandbox: 'Everything msb says about a sandbox, secrets hidden (needs Inspect).',

  // builds and build machines
  GetBuildStats: 'How many of the builds you may view ran each day and how long they took, a month a page.',
  ListBuildVersions: "A build's versions, newest first, filtered by major, minor or patch.",
  ListCommonBuildFlags: 'Extra arguments often given to `docker build`, for the settings form.',
  GetBuildImages: 'The image names and tags the build pushes, and the version and tags its next build will have.',
  ReadBuildSource: "Read the build's Dockerfile again from its repository or host, and its newest commit.",
  WriteBuildFile: "Write the build's Dockerfile in its repository (commit and push) or on its host.",
  ListBuildMachines:
    "The build machines of Settings › Build machines. Admins see every setting and when each was last used; everyone else sees a machine's name, kind, description, whether any build may run there, and how many builds do.",
  CreateBuildMachine:
    'Add a build machine (admins): its `name` (lower case letters, digits and -; it stays) and its settings in `machine`, with `kind` `agent` or `aws`. See [Build machine settings](/reference/resources#build-machine).',
  UpdateBuildMachine:
    "Change a build machine's settings (admins): the fields of `machine` you send change, the rest stay. Its name stays; a new `kind` starts that kind from its defaults.",
  DeleteBuildMachine:
    'Remove a build machine (admins). Refused (409) while a build runs on it: point those builds somewhere else first. Nothing on the machine changes.',
  TestBuildMachine:
    "Try a build machine without building (admins; Try it in Settings › Build machines): an agent machine is dialled and its key pinned on first contact, an AWS one asks EC2 whether it takes Core's credentials. Answers `{ ok, message }`.",
  ReadGitFile: 'A file from a repository on a git host (with an account or the GitHub App when private).',

  // automation
  ListSchedules:
    "Every workflow schedule you can read, or one workflow's (`workflow`), with its next and last runs, soonest first, filtered by tags.",
  PreviewSchedule: 'The next times a schedule fires (English or cron, in a timezone), or why it does not read.',
  GetScriptReference: "Every read, write and execution name, for the script editor's completions.",
  ListWorkflowTemplates: 'The starting points for a new workflow: steps, inputs and the triggers that suit each.',
  ExportResources: 'The resources named, as blueprint YAML (one document each), with the variables they use when asked.',
  GetBlueprintFiles: 'The files a blueprint reads, with what each declares and any that could not be read.',
  RefreshBlueprintPlan: "Read the blueprint's files again and work out what applying them would change.",
  WriteBlueprintFile: "Write one of a blueprint's YAML files (in its repository with a commit, on Core's host, or in the UI).",

  // alerts
  GetAlert: 'One alert: its type, level, target, data and when it opened and resolved.',
  ListAlertDeliveries:
    'Delivery attempts for one alert, newest first. Pass the alert ID. Each result names a channel you can view and includes the time, outcome and duration in milliseconds. When recorded, resolved distinguishes the resolution from the original alert.',
  ListAlertTypes: 'Every alert type Vigil raises, with its name in words.',
  ListNotificationDeliveries: 'What a notification channel sent lately and how each delivery went.',
  CloseAlert: 'Resolve an open alert by hand.',

  // updates
  ListActivity:
    'Runs and changes, newest first. Use q for a case-insensitive substring in the operation, target name or operator name. Clients can include q_operations to match translated operation labels by API name. Combine the search with types, outcome, target, operation or operator. Pass targets to combine histories, or an empty array for none. Set per_target to cap each history. The overall limit defaults to 50 and can be at most 500. For the next page, send the last result’s start_ts as before and id as before_id.',
  GetActivityCounts: 'How many runs succeeded, failed and are running between two times.',
  GetActivityTimeline: 'Runs per hour (or per bucket) over the last hours, for the dashboard.',
  GetRun: 'One Update: its operation, target, operator, status, and the logs of every stage.',
  ListRunning: 'The executions running on a target now.',
  GetUnseenActivityCount: 'How many Activity you have not seen yet.',
  SetLastSeenActivity: 'Mark every Update up to now as seen by you.',
  NoteRecentlyViewed: 'Note that you opened a resource, for your recents.',
  SetUserAppearance: 'Keep your colour pair on your account, so it follows you to every browser.',

  // tags
  ListTags: 'Every tag with its colour.',
  GetTag: 'One tag.',
  CreateTag: 'Make a tag, with a colour.',
  RenameTag: 'Rename a tag; resources keep it.',
  UpdateTagColor: "Change a tag's colour.",
  DeleteTag: 'Delete a tag and take it off every resource.',
  UpdateResourceDetails:
    "Change a resource's description, tags, template mark or base permission. `tags` replaces them all; with `was_tags`, the tags as you read them, one somebody else added meanwhile stays.",

  // variables and accounts
  PullImage: 'Pull an image onto the server, with a registry account when one is named.',
  CreateContainer:
    'Make a container on the server from a `docker create` body (`spec`), and start it when `start` is set. Needs Manage on the server: the body can do anything on the host.',
  ListGitAccounts: 'The git accounts stored in Vigil: domain, username and whether they use https (never the token).',
  GetGitAccount: 'One stored git account (never its token).',
  CreateGitAccount: 'Store a git account: a domain, a username and a token, sealed with the vault key.',
  UpdateGitAccount: 'Change a stored git account; a token left out keeps the stored one.',
  DeleteGitAccount: 'Delete a stored git account; what uses it can no longer clone private repositories.',
  ListRegistryAccounts: 'The registry accounts stored in Vigil: domain and username (never the token).',
  GetRegistryAccount: 'One stored registry account (never its token).',
  CreateRegistryAccount: 'Store a registry account: a domain, a username and a token, sealed with the vault key.',
  UpdateRegistryAccount: 'Change a stored registry account; a token left out keeps the stored one.',
  DeleteRegistryAccount: 'Delete a stored registry account.',
  SaveToBlueprint:
    "Write what Vigil holds now into the blueprint's files (a managed sync): commit and push to its repository, or write its folder or its YAML in the app (admins).",
  ListGitAccountsFromConfig: "The git accounts Core's environment (`VIGIL_GIT_PROVIDERS`) and a server's agent hold, names only.",
  ListRegistryAccountsFromConfig: "The registry accounts Core's environment and a server's agent hold, names only.",

  // keys, users, groups
  ListOnboardingKeys: 'Every onboarding key: its name, expiry, tags and the servers it onboarded.',
  CreateOnboardingKey: 'Make an onboarding key a new agent dials Core with; the key is shown once.',
  UpdateOnboardingKey: 'Turn an onboarding key on or off, or change its name, expiry, tags and what it gives a new server.',
  DeleteOnboardingKey: 'Delete an onboarding key.',
  ListApiKeys: 'Your API keys: name, when made, when they expire and when last used (never the secret).',
  CreateApiKey: 'Make an API key for yourself; its secret is shown once.',
  DeleteApiKey: 'Delete one of your API keys.',
  GetUser: 'You: your account, your admin marks, your sign-in methods and your base permissions.',
  ListUsers: 'Every user (and service user), with their marks.',
  FindUser: 'A user by id or name.',
  CreateLocalUser: 'Make an account that signs in with a password.',
  DeleteUser: 'Delete an account; its API keys and sessions end.',
  UpdateUserAdmin: 'Make a user an admin, or not (super admins only).',
  UpdateUserCreateRights: 'Turn a user on or off, and let them create servers or builds.',
  UpdateUserPassword: 'Change your own password (your current one is asked).',
  SetUserPassword: "Set another user's password; their sessions end.",
  ResetUserTwoFactor: "Turn off another user's two-step sign-in (their codes and passkeys), for someone who lost their device.",
  UpdateUsername: 'Change your own username.',
  ListSignInProviders: 'Every sign-in provider, with whether it is on and tested; never a client secret.',
  GetSignInSettings: 'Whether password sign-in is on, and what stands in the way of turning it off.',
  CreateSignInProvider: 'Add a sign-in provider (OpenID Connect or OAuth 2.0). It starts off.',
  UpdateSignInProvider: 'Change a sign-in provider, or turn it on or off. A client secret is only sent to replace it.',
  DeleteSignInProvider: 'Remove a sign-in provider and the identities linked through it; the accounts stay.',
  SetPasswordSignIn: 'Turn signing in with a password off or on. Off needs a tested provider and your own identity there.',
  ApproveUser: 'Let in an account that waits for approval after a first sign-in through a provider.',
  DenyUser: 'Turn down an account that waits for approval: it is removed.',
  CreateServiceUser: 'Make a service user: an account for CI or scripts that calls the API with keys and never signs in.',
  UpdateServiceUserDescription: "Change a service user's description.",
  ListApiKeysForServiceUser: "A service user's API keys.",
  CreateApiKeyForServiceUser: 'Make an API key for a service user; its secret is shown once.',
  DeleteApiKeyForServiceUser: "Delete one of a service user's API keys.",
  ListUserGroups: 'Every user group with its members and grants.',
  GetUserGroup: 'One user group.',
  CreateUserGroup: 'Make a user group.',
  RenameUserGroup: 'Rename a user group.',
  DeleteUserGroup: 'Delete a user group; its members lose what it granted.',
  AddUserToUserGroup: 'Add a user to a group.',
  RemoveUserFromUserGroup: 'Take a user out of a group.',
  SetUsersInUserGroup:
    "Set a group's members, all at once. With `was_users`, the members as you read them, somebody added or taken out meanwhile stays so.",
  SetGroupForEveryone: 'Make a group hold everyone (present and future), or only its members.',
  ListPermissions: 'Your own grants on single resources.',
  GetPermission: 'Your level and specifics on one resource.',
  ListGrantsOf: "A user's or group's grants on single resources.",
  GrantOnResource: 'Grant a user or group a level (and specifics) on one resource.',
  GrantOnType: 'Grant a user or group a level (and specifics) on every resource of a type.',
  ListRoles: 'Every role: a named bundle of grants.',
  CreateRole: 'Make a role.',
  UpdateRole: "Change a role's name, description or grants.",
  DeleteRole: 'Delete a role (grants it applied stay).',

  // secrets password
  GetSecretsStatus: 'Whether a secrets password is set, and whether you see secrets as typed now (and until when).',
  SetSecretsPassword: 'Set the secrets password; the answer holds a recovery key, shown once.',
  ChangeSecretsPassword: 'Change the secrets password (the current one is asked).',
  ResetSecretsPasswordWithRecoveryKey: 'Set a new secrets password with the recovery key; a new recovery key is made.',
  RotateSecretsRecoveryKey: 'Make a new recovery key (the password is asked); the old one stops working.',
  // the audit log and sessions
  GetAuditEvent: 'One audit event by its id, with its hash and the hash before it (admins and auditors).',
  ListAuditActions: 'Every audit event name with its group, and whether a feature that is not built yet holds it (admins and auditors).',
  GetAuditSettings:
    "How long audit events are kept, how many there are, the oldest, the last signed anchor and Core's public key (admins and auditors).",
  ListAuditSinks:
    'The sinks audit events are forwarded to, each with its cursor, how many events wait and for how long, and its last error. An auditor is not shown where a sink sends.',
  UpdateAuditSettings: 'Set how many days audit events are kept (`keep_days`; 0 keeps them for ever). Admins.',
  CreateAuditSink:
    'Add a sink: `kind` syslog (`host`, `port`, an optional `ca`) or webhook (`url`, an optional `secret` of 16 characters or more); `from_start` sends everything kept. The address is checked: never link-local or cloud metadata. Admins.',
  UpdateAuditSink:
    "Change a sink by `id`: its name, address, CA, `enabled`, or `secret` ('' takes the signature away; left out keeps it). Admins.",
  DeleteAuditSink: 'Remove a sink by `id`. Events that wait for it are not sent. Admins.',
  ListMySessions:
    'Your live sessions: how each signed in, from which address and user agent, since when, last used; `current` marks the one asking.',
  RevokeMySession: 'End one of your sessions by `id` (the current one too: that signs this browser out).',
  RevokeMyOtherSessions: 'End every session of yours but the one asking.',
  SignOutEverywhere: 'End every session of yours, the one asking too.',
  ListUserSessions: "A person's live sessions (`user`: id or name). Admins.",
  RevokeUserSessions: "End a person's sessions: one by `id`, or all. Admins; only a super admin ends an admin's or a super admin's.",
  UnlockSecrets: 'Prove the secrets password: secrets show as typed to this session or key for five minutes.',
  LockSecrets: 'End that now: secrets are masked again.',

  GetVaultKeyStatus:
    "The vault key's id, whether it comes from VIGIL_VAULT_KEY, the ids of older keys kept for backups, and when it was last rotated (admins; never a key).",
  RotateVaultKey:
    'Make a new vault key and seal every secret in the database again with it, in one transaction; the old key is kept in keys/old for older backups (admins; with a secrets password set, unlock first). Refused for a key from VIGIL_VAULT_KEY.',

  // swarm
  GetSwarmStatus: "A swarm's health from its managers: nodes, services and their replicas.",
  InspectSwarm: 'The swarm, inspected through a manager.',
  ListSwarmNodes: "A swarm's nodes: role, availability, state, labels.",
  InspectSwarmNode: 'One node, inspected.',
  ListSwarmServices: "A swarm's services and their replicas.",
  InspectSwarmService: 'One service, inspected.',
  GetSwarmServiceLog: "A service's latest log lines from every node its tasks run on (needs Logs).",
  SearchSwarmServiceLog: "Lines of a service's logs that hold the terms.",
  ListSwarmTasks: "A swarm's tasks (or one service's), with their node and state.",
  InspectSwarmTask: 'One task, inspected.',
  ListSwarmStacks: 'The stacks deployed on a swarm.',
  InspectSwarmStack: "One swarm stack's services.",
  ListSwarmConfigs: "A swarm's configs.",
  InspectSwarmConfig: 'One config, inspected.',
  ListSwarmSecrets: "A swarm's secrets (names and dates; never values).",
  InspectSwarmSecret: "One secret's metadata.",
  ListSwarmNetworks: "A swarm's overlay networks.",
  GetSwarmJoinCommand: 'The command a server runs to join the swarm as a worker or a manager.',
  GetServerSwarmInfo: "Whether a server is in a swarm, as a manager or a worker, and the swarm's id.",

  // terminals
  ListTerminals: 'Your terminals: on servers, containers, app services and sandboxes; alive or not, and their size.',
  CreateTerminal: 'Open a named terminal on a server (a shell or a command) or in a container (exec or attach); it outlives a closed tab.',
  DeleteTerminal: 'Close and delete a terminal.',
  DeleteAllTerminals:
    'Delete every terminal on one server (`server`), on several (`servers`: names or ids), or, with neither, on every server you may open terminals on.',
  ExecuteTerminal:
    'Run one command on a server with no terminal (POST /terminal/run; output streamed as lines of JSON, then its exit status).',
  ExecuteContainerExec: 'Run one command in a container with no terminal (POST /terminal/run/container).',
  ExecuteAppExec: "Run one command in an app service's container (POST /terminal/run/app).",
  ExecuteSandboxExec: 'Run one command in a sandbox (POST /terminal/run/sandbox).',

  // core
  GetVersion: "Core's version.",
  ListCoreBackups: "The database backups on Core's disk: when, how big.",
  GetCoreBackupStatus: 'The last backup, where backups go (the disk, S3) and whether a restore is waiting for a restart.',
  CancelRestoreCoreDatabase: "Cancel a restore that waits for Core's next start.",

  // scans
  GetImageScan: "One image scan's counts by severity and its findings (the most severe 2,000).",
  ListImageScans: 'The image scans on a server (or of one image), newest first.',
};

/** Executions: a second sentence after the button's verb, where the verb alone does not say enough. */
export const EXEC_NOTES = {
  DeployApp:
    'Pull, then `docker compose up -d` (`docker stack deploy` on a swarm) with the app\'s files and environment; Verify watches what started. Give `app`, or `apps` or a name `pattern` to deploy several, each in its own run; `only_if_changed` deploys only when the compose files, environment or images changed since the last deploy. An image app takes `image` (a tag, a digest or a reference of its own repository; Write, or Operate when it takes CI deploys), or `version` for one of a build (this deploy only). `anyway` (a run the vulnerability policy held up) deploys what it held, and needs Manage. `ref` (`{ kind: "branch" | "tag" | "commit", name }`) or `commit` (a commit\'s hex name) deploys that instead of the branch\'s head; `images` (`{ "web": "ghcr.io/acme/web:1.4" }`, each of the repository that service runs) are written where the compose file names them, then deployed (Write, or Operate when the app takes CI deploys); `follow` applies a newer tag Core found.',
  PullApp: "Pull the images of the app's services without restarting anything.",
  DestroyApp: '`docker compose down`; `remove_orphans` and volumes as asked.',
  RunAppService: 'A one-off `docker compose run` of a service, with a command.',
  RollbackApp: 'Deploy the files, images and environment of an earlier deploy again (one from ListAppDeployHistory).',
  DeploySandbox: 'Make the sandbox from its settings on its server (replacing one already there).',
  RunSandboxCommand: 'Run one command in the sandbox and keep its output in the run.',
  RunCheck: "Run an app's uptime checks now.",
  RunBuild:
    "Clone, build and push the image to every registry the build names, where the build runs (its server, its build machine, or Core's own host); the version goes up when it auto-increments. Give `build`, or `builds` (names or ids) or a name `pattern` to build several, each in its own run under this one.",
  CancelBuild: 'Stop a build that is running.',
  RunWorkflow:
    "Run a workflow's steps in order (`workflow`), or several workflows at once (`workflows: [...]` or a name `pattern`), with `inputs` over their defaults.",
  CancelWorkflowRun:
    'Stop the runs of a workflow (`workflow`), or one of them (`run`): the steps running now stop, the steps after them do not run.',
  ApplyBlueprint: "Apply what the blueprint's files declare (`resource_type` and `resources` limit it).",
  TestNotificationChannel: 'Send a test alert through the notification channel.',
  SendAlert:
    'Record a custom alert and notify matching channels. Set channels to limit recipients or record_only to save the alert without sending it.',
  ScanImage: 'Scan an image on the server for known vulnerabilities with Trivy (one scan per server at a time).',
  TagImage: 'Give an image on the server another name:tag.',
  CommitContainer: 'Save a container as an image, as `docker commit`.',
  BackupVolume: "A gzipped tar of the volume, to the server's folder or S3, with its checksum.",
  RestoreVolume: 'A backup back into its volume or a new one, checked first.',
  RestoreVolumeFiles:
    'Chosen files and folders of a backup (`paths`) back into the volume, at their place or under `into`, or into `target`; a file already there is replaced only with `overwrite: true`, and nothing is written through a link.',
  PruneSystem: '`docker system prune`: stopped containers, unused networks, dangling images and the build cache.',
  InitSwarm: 'Make the server the first manager of a new swarm.',
  LeaveSwarm: 'Take the server out of its swarm.',
  UpdateSwarmNode: "Change a node's role, availability or labels.",
  RotateSwarmConfig: 'Replace a config with new contents, moving the services that use it over.',
  RotateSwarmSecret: 'Replace a secret with a new value, moving the services that use it over.',
  ClearGitCache:
    "Remove the clones every connected server keeps to read apps', builds' and blueprints' files (admins); the next read clones again, and nothing deployed changes.",
  BackupCoreDatabase:
    "A consistent copy of Core's database, encrypted with the backup key (unless turned off), kept beside the last 14 and uploaded to S3 when set up.",
  RestoreCoreDatabase:
    "Put a backup back at Core's next start. Admins only, and proven as it is asked for: send your `password`, or a `code` from your authenticator (a recovery code works too); an account with neither restores in Vigil, in the 10 minutes after signing in. A wrong or missing proof answers 403 and stages nothing. It runs only when its admin asks for it themselves: never from a workflow, a schedule, a webhook or an AI client. After the restart a Critical CoreDatabaseRestored alert goes to every notification channel.",
  RunAutoUpdates: 'Check every app that checks for updates, and deploy the ones set to auto update.',
  RotateAllServerKeys: 'Rotate the agent keys of every enabled, connected server with Rotate keys automatically on.',
  RotateCoreKeys: 'Give Core a new key and tell every connected agent to trust it.',
  Sleep: "Wait `duration_ms` milliseconds: a pause between a workflow's steps.",
};
