/**
 * The importer's contract (Settings › Import, `vigil import`): the tools a setup comes over from, the preview's rows
 * (what was found, what it becomes, the person's choice) and the warnings beside them, by code so the UI words them in
 * the person's language. Nothing here carries a value the source returned: names, counts and Vigil's own words only.
 *
 * The importer may name the tools it imports from: their names are product names and stay as
 * they are in every language.
 */

/** Every tool the importer knows, in the order the page lists them. */
export const IMPORT_SOURCES = ['komodo', 'folders', 'portainer', 'arcane'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];
/** The sources this Core can import from now (the others are listed, marked as coming). */
export const IMPORT_SOURCES_READY: readonly ImportSource[] = ['komodo', 'folders', 'portainer', 'arcane'];
/** How a source is reached: its API (an address and a key), or a folder on a server Vigil reaches (its agent reads it). */
export const IMPORT_SOURCE_REACH: Record<ImportSource, 'api' | 'folder'> = {
  komodo: 'api',
  folders: 'folder',
  portainer: 'api',
  arcane: 'api',
};
/** The sources whose key is a key and a secret (the others take one key). */
export const IMPORT_KEY_PAIR: readonly ImportSource[] = ['komodo'];
/** Folders the folder source suggests: where each tool keeps its compose folders by default (the UI names the tool). */
export const IMPORT_FOLDER_SUGGESTIONS: { tool: 'dockge' | 'arcane' | 'portainer' | 'komodo'; folder: string }[] = [
  { tool: 'dockge', folder: '/opt/stacks' },
  { tool: 'arcane', folder: '/app/data/projects' },
  { tool: 'portainer', folder: '/var/lib/docker/volumes/portainer_data/_data/compose' },
  { tool: 'komodo', folder: '/etc/komodo/stacks' },
];
/** A tool's name as people know it: never translated. */
export const IMPORT_SOURCE_NAMES: Record<ImportSource, string> = {
  komodo: 'Komodo',
  folders: 'Compose folders',
  portainer: 'Portainer',
  arcane: 'Arcane',
};

/** The preview's groups, in the order it shows them. */
export const IMPORT_GROUPS = [
  'servers',
  'apps',
  'builds',
  'workflows',
  'blueprints',
  'secrets',
  'git',
  'registries',
  'channels',
  'tags',
  'people',
] as const;
export type ImportGroup = (typeof IMPORT_GROUPS)[number];

/** What a row can do: come over as something new, stay behind, or become part of a thing Vigil already has. */
export const IMPORT_CHOICES = ['import', 'skip', 'merge'] as const;
export type ImportChoice = (typeof IMPORT_CHOICES)[number];

/** What a row becomes in Vigil. `none`: nothing comes over (people, a call with no counterpart). */
export const IMPORT_TARGETS = [
  'Server',
  'App',
  'Build',
  'BuildMachine',
  'Workflow',
  'Blueprint',
  'Secret',
  'GitAccount',
  'RegistryAccount',
  'NotificationChannel',
  'Tag',
  'none',
] as const;
export type ImportTarget = (typeof IMPORT_TARGETS)[number];

/**
 * Why a row (or the whole import) wants a look. Each code is worded by the UI (`import.warn.<code>`) with its params;
 * a params value is a name, a count or one of the source's own words, never a value.
 */
export const IMPORT_WARNINGS = [
  // the key the person gave is not an administrator's: secret values come back masked, and accounts not at all
  'notAdmin',
  // the address is plain http to a host that is not this machine: the key went over the network unencrypted
  'plainHttp',
  // a secret variable whose value the source masked (a key that is not an admin's): set it in Vigil by hand
  'valueMasked',
  // an account set in the source's own config file: the source gives its name only, so its token is added by hand
  'accountFromConfig',
  // a Vigil thing of this name exists already: the import takes {name} (or merge into the one there)
  'nameTaken',
  // {n} values of its environment become secrets, and the environment names them
  'valuesToSecrets',
  // {n} [[VARIABLE]] references are rewritten to ${{ secrets.VARIABLE }}
  'variablesRewritten',
  // {n} lines of its files look like a credential written out (the leak scanner): make them secrets after the import
  'leaks',
  // its files are on the host or in git and still say [[VARIABLE]] {n} times: change them to ${{ secrets.… }} there
  'filesStillSay',
  // its server is not imported (skipped, or not found): it comes over without one
  'noServer',
  // it runs on a swarm, which the importer does not bring over: it comes over without a place to run
  'swarmNotImported',
  // an Action's script: imported turned off; the source's client differs from Vigil's, so port it before turning it on
  'scriptToPort',
  // its schedules come over turned off: turn them on once the source's are off (or the work runs twice)
  'scheduleOff',
  // a schedule Vigil does not read ({schedule}): it is left out
  'scheduleUnread',
  // a step calls {call}, which has no counterpart in Vigil: the step is left out
  'callNotMapped',
  // a step calls {call} for a name pattern: in Vigil the pattern matches the names of what was imported
  'callPattern',
  // a step names {name}, which is not imported: the step is left out
  'callTargetMissing',
  // the source's sync files are TOML; Vigil's blueprints are YAML: export what you import as YAML and commit that
  'tomlSync',
  // the source's sync manages (or deletes) resources from its files: hand it over, or it may change them again
  'syncManages',
  // a builder that is an address of the source's own agent: set up a build machine in Vigil by hand
  'builderAddress',
  // a build with no builder: Vigil asks for a server or build machine before it builds
  'noBuilder',
  // an AWS builder's machine image runs the old tool's agent: give the build machine an image that runs Vigil's
  'machineImage',
  // people are not imported: invite them in Settings › Users ({n} of them)
  'peopleNotImported',
  // alert types Vigil has no counterpart for are left out ({types}); none left: it sends every type
  'alertTypesUnmapped',
  // a repository's environment file ({n} values) is not written by a checkout step: the values are secrets in its folder
  'repoEnv',
  // a repository's build on a builder has no counterpart: the checkout step runs on its server only
  'repoBuild',
  // a deploy of some services only ({services}): Vigil deploys the whole app
  'servicesIgnored',
  // its running containers are taken over by its first deploy in Vigil (its server's agent is not connected yet)
  'adoptAtFirstDeploy',
  // its image comes from a build of the source ({build}), which the import maps to Vigil's build
  'imageFromBuild',
  // a notification endpoint whose address holds a secret: it becomes a secret the channel names
  'endpointSecret',
  // it was imported before (by its id in the source): importing again changes nothing
  'alreadyImported',
  // what it was imported as is gone from Vigil: importing again makes it anew
  'importedThenRemoved',
  // a value longer than Vigil keeps ({name}): left out
  'valueTooLong',
  // a name Vigil does not take as a secret's ({name}): left out
  'nameUnread',
  // a secret of this name is in Vigil already: importing writes a new version of it
  'secretExists',
  // an account for this domain and username is in Vigil already: importing replaces its token
  'accountExists',
  // auto update came over turned off: turn it on in Vigil once the old tool no longer updates it
  'autoUpdateOff',
  // the source checks its repository for new commits every {minutes} minutes: the hand-over turns on Check for new
  // commits in Vigil (at that interval) as it turns the source's off
  'pollAtHandOver',
  // the source lists more of a kind ({kind}, one of IMPORT_LIST_KINDS) than the importer reads ({n} read): the rest is left out
  'truncated',
  // the source never returns this account's password or token: give it in the preview (it is sealed), or later
  'tokenAsked',
  // {n} values of a file shared by every app of the folder ({file}) go to the secret folder {folder}
  'sharedValues',
  // its environment is several files layered ({files}; a later one wins), as the source layers them
  'envLayered',
  // a file of it could not be read ({file}: {why}): it is left out
  'fileUnread',
  // nothing runs from it now: it comes over as the compose project {project}, deployed at its first deploy in Vigil
  'notRunning',
  // an environment of a kind Vigil does not run ({type}: Edge, Kubernetes, Azure…): it is not imported
  'endpointUnsupported',
  // teams are not imported ({n}): make groups in Settings › Groups, no permissions come over
  'teamsNotImported',
  // its other compose files ({n}) are not readable over the source's API: add them in Vigil after the import
  'extraFilesLeft',
  // its repository is polled by the source for {n} stacks in all: the hand-over stops the polling only when every one of them came over
  'sharedPolling',
  // the source's own setting for its repository ({setting}) is kept in the source only: set it in Vigil if you need it
  'settingLeft',
  // its text or a value names a secret of Vigil's (${{ secrets.… }}), which no other tool writes ({n}
  // times): it is not imported, since Vigil would fill in a secret the tool was never given
  'foreignReference',
  // [[{names}]] name no variable that comes over: they stay as written (import the variable, or write the
  // reference in Vigil yourself)
  'variableNotImported',
  // its first deploy replaces the container {name}, which the source says it runs as
  'takesContainer',
  // a notification channel comes over turned off: look at where it sends, then turn it on
  'channelOff',
  // the folder its values would go to holds secrets already: they go to {folder}
  'folderTaken',
  // the value of {name} cannot be told: it names a variable the source's files do not set, or compose does not read its
  // line: it is left out
  'envUnresolved',
  // {name} holds what no line of an environment can (a line break, a quote beside what needs quoting): it is left out
  'envNotHeld',
  // an environment of more lines than the importer reads ({n} values read): the rest is left out
  'environmentCut',
  // a compose project of its name ({project}) runs from another folder ({directory}): the folder is not
  // imported, since its first deploy would replace that project's containers
  'projectElsewhere',
  // the project {project} is taken to be this folder's by the end of its path alone (it says it runs from
  // {directory}, as a tool in a container says its own path): look that it is
  'projectByPath',
] as const;
export type ImportWarningCode = (typeof IMPORT_WARNINGS)[number];
/** The source's lists an importer reads up to a limit: a `truncated` warning's `kind`, a code both languages word. */
export const IMPORT_LIST_KINDS = [
  'environments',
  'agents',
  'stacks',
  'containers',
  'registries',
  'folders',
  'projects',
  'syncs',
  'servers',
  'deployments',
  'builds',
  'builders',
  'repos',
  'procedures',
  'actions',
  'alerters',
] as const;
export type ImportListKind = (typeof IMPORT_LIST_KINDS)[number];
export interface ImportWarning {
  code: ImportWarningCode;
  params?: Record<string, string | number>;
}

/** One fact about what a row becomes, by code (`import.detail.<code>`), with names and counts as params. */
export const IMPORT_DETAILS = [
  // a server made ahead of its agent: the last page gives the command that installs it
  'serverAhead',
  // the Vigil server it is (by name or address)
  'serverMatch',
  // an app of a compose file written in Vigil, on {server}
  'composeApp',
  // an app of compose files on its server, in {directory}
  'hostApp',
  // an app of a git repository ({repo})
  'gitApp',
  // an app of one image ({image})
  'imageApp',
  // a build of {repo} (or a Dockerfile written in Vigil)
  'build',
  // a build machine started on AWS for each build
  'awsMachine',
  // a workflow of {n} steps
  'callsWorkflow',
  // a workflow whose one step checks {repo} out on its server
  'checkoutWorkflow',
  // a workflow whose one step is a script, turned off
  'scriptWorkflow',
  // a blueprint of {repo}
  'blueprintGit',
  // a secret at {key}
  'secretAt',
  // an account for {domain}
  'account',
  // a notification channel of type {type}
  'channel',
  // a tag
  'tag',
  // people: {n} accounts
  'people',
  // {n} values shared by the apps of one folder, as secrets in {folder}
  'sharedEnv',
] as const;
export type ImportDetailCode = (typeof IMPORT_DETAILS)[number];
export interface ImportDetail {
  code: ImportDetailCode;
  params?: Record<string, string | number>;
}

/** One thing found in the source, and what it becomes. */
export interface ImportRow {
  /** `<source kind>:<source id>`: the key of the choice, and of idempotency */
  id: string;
  group: ImportGroup;
  /** the source's own word for it (Stack, Deployment, Variable…): a product's vocabulary, shown as it is */
  kind: string;
  /** its name in the source */
  name: string;
  /** what it becomes */
  target: ImportTarget;
  /** its name in Vigil */
  target_name: string;
  /** one short fact about what it becomes, in Vigil's words by code (`import.detail.<code>`) with params */
  detail?: ImportDetail;
  choices: ImportChoice[];
  /** the choice the preview suggests */
  choice: ImportChoice;
  /** merge: the Vigil things it can become part of (id and name), the first one suggested */
  merge_options?: { id: string; name: string }[];
  /** imported before: what it is in Vigil now */
  done?: { type: string; id: string; name: string };
  warnings: ImportWarning[];
  /** the old tool can be told to stop managing it (auto update, polling, webhooks, schedules) */
  hand_over?: boolean;
  /** the row of the server it runs on (its choice decides where it lands) */
  server_row?: string;
  /** an account whose password or token the source never returns: the preview asks for it (RunImport `tokens`) */
  ask_token?: boolean;
  /** the secret folder its values go to (one no other thing's secrets are in) */
  folder?: string;
}

/** What a connection found: the preview. Nothing is written in Vigil until the import runs. */
export interface ImportPreview {
  session: string;
  source: ImportSource;
  /** the source's address as the person typed it (scheme, host, port; never a key) */
  address: string;
  /** the source's version, as it says */
  version: string;
  /** the key is an administrator's (secret values and accounts come over) */
  admin: boolean;
  rows: ImportRow[];
  /** warnings about the whole import */
  notes: ImportWarning[];
  /** where values can go: the secret environments (slug and name), base first */
  environments: { slug: string; name: string; protected: boolean }[];
  /** when the session (and the key with it) is forgotten, ms since epoch */
  expires_at: number;
  /** how the old tool is told to stop managing what came over: by its API, or by a person (a checklist: a folder) */
  hand_over: 'api' | 'checklist';
  /** the folder source: the server it read and the folder */
  folder?: { server_id: string; server: string; path: string };
}

/** What the import did, row by row (the run's log says it in words too). */
export interface ImportOutcome {
  row: string;
  status: 'imported' | 'merged' | 'skipped' | 'already' | 'failed';
  target?: { type: string; id: string; name: string };
  /** a failure's words (Vigil's own: never a value) */
  error?: string;
}

/** One thing a past import brought over (the source-id map that makes an import idempotent). */
export interface ImportedItem {
  source: ImportSource;
  /** a digest of the source's address: which instance of the tool */
  instance: string;
  kind: string;
  source_id: string;
  source_name: string;
  target_type: string;
  target_id: string;
  target_name: string;
  /** whether the thing is still in Vigil */
  present: boolean;
  run_id: string;
  imported_at: number;
  /** when the old tool was told to stop managing it */
  handed_over_at: number | null;
}
