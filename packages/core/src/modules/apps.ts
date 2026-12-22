/**
 * Apps: what Vigil deploys, always as a compose project (`docker stack deploy` on a swarm). Its compose is written in
 * Vigil, kept on its server, in a git repository, or written by Vigil from one image's form (an image app). Deploy
 * (with before/after commands, pull, build, wrapper), the compose lifecycle per app or service, logs, the deployed vs
 * latest picture, image update checks and auto update, a deploy history with rollback, and adopting what already
 * runs (a compose project, or a lone container as an image app).
 */
import type {
  ComposeSpec,
  ContainerListItem,
  FileContents,
  Log,
  LogLine,
  RepoSecretFinding,
  RepoSecretScan,
  Resource,
  AppDeploySpec,
  AppInfo,
  AppServiceNames,
  AppTagUpdate,
  AppState,
  SwarmService,
  SwarmTask,
  User,
} from '@vigil/shared';
import { raiseAlert, resolveAlert } from './alerts.ts';
import {
  canonicalRepository,
  imageAppCompose,
  imageRefAsWritten,
  imageWithTag,
  namesMany,
  versionIsNone,
  versionString,
  type Version,
  slugify,
  pickNewerTag,
  planAppImages,
  redact,
  refLine,
  rewriteComposeTag,
  rewriteEnvValue,
  appFollowRule,
  withTag,
  type AppImageChange,
  replaceSecretRefs,
  WRAPPER_COMMAND,
  AGENT_COMPOSE_COMMAND,
  nextWindowStart,
  updateWaitsForWindow,
} from '@vigil/shared';
import { deployAnyway, heldByScan, heldRun, scanGate } from './scan-gate.ts';
import {
  allByDigest,
  authorName,
  historyAuthor,
  mayChooseImage,
  noteOnUpdate,
  refSentence,
  refWithCommit,
  rollbackRefused,
  verifyFailed,
  verifySpec,
  type DeployRef,
  type HistoryAuthor,
  type RolledBack,
} from './deploy-safety.ts';
import { parse as parseYaml } from 'yaml';
import { holdAppWrite, policyFor } from '../approvals.ts';
import {
  ApprovalPending,
  AUTO_UPDATE,
  CI_HOOK,
  cancelRunning,
  LIFECYCLE,
  markBusy,
  execute,
  manyOrOne,
  manyTargets,
  read,
  write,
  busyFor,
  startExecution,
  type ApiContext,
  type ExecuteContext,
} from '../api.ts';
import { agent, isConnected } from '../agents.ts';
import { core } from '../core.ts';
import { json, newId } from '../db.ts';
import { containersOn, refreshContainers, onContainersChanged, onPoll } from '../monitor.ts';
import { can, canCreate, require_ } from '../permissions.ts';
import { refuseKeyShell } from '../key-scope.ts';
import {
  allResources,
  attachStillHolds,
  checkKeySave,
  quietField,
  createResource,
  defineResourceType,
  findResource,
  getResource,
  noteSave,
  onSave,
  runnerFor,
  updateConfig,
  updateInfo,
} from '../resources.ts';
import {
  changedSecrets,
  commitMessage,
  gitSource,
  Interpolator,
  interpolatorFor,
  registryAuth,
  everySecretValue,
  undefinedVariables,
  withheldNote,
  type TokenTo,
} from '../secrets.ts';
import { forgetUses, recordUses } from '../secret-store.ts';
import { eachBounded, followTag, planAppTag, releaseNotesOf } from './image-follow.ts';
import { recordWrite } from '../updates.ts';
import { sanitize } from './resources-api.ts';
import { redactDeep, registryForImage, searchRedacted } from '../secrets.ts';
import { buildImageOf } from './builds.ts';
import { handOver, serviceFromInspect } from './app-adopt.ts';
import { HttpError } from '../users.ts';
import { bus } from '../bus.ts';
import { agentSecretNames } from './servers.ts';
import { swarmManagerId } from './swarm.ts';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { POPULAR_IMAGES } from './templates.ts';
import { log } from '../log.ts';
import { asRefusal } from '../faults.ts';

type App = Resource<'App'>;

export const projectName = (s: App) => s.info.deployed_project_name || s.config.project_name || slugify(s.name);
export const composeFiles = (s: App) => (s.config.source !== 'image' && s.config.files.length ? s.config.files : ['compose.yaml']);

/** Its compose is written by Vigil (in Vigil, or from its image's form): Vigil writes the file at every deploy. */
export const writtenHere = (s: { config: App['config'] }) => s.config.source === 'vigil' || s.config.source === 'image';

/**
 * The image an image app runs and the registry login for it: its service's image as written, or its Build's at the
 * version it names (0.0.0: the build's current one). Undefined for an app of another source.
 */
function imageOfApp(
  s: App,
  held?: string[],
):
  | { image: string; build_id?: string; version?: import('@vigil/shared').Version; registry?: import('@vigil/shared').RegistryAuth }
  | undefined {
  if (s.config.source !== 'image') return undefined;
  const svc = s.config.service;
  if (svc.build_id) {
    const b = findResource('Build', svc.build_id);
    if (!b) throw new HttpError(400, { code: 'err.apps.nameDeploysABuildThatNo', params: { name: s.name } });
    const r = buildImageOf(b, svc.build_version);
    const reg = b.config.registries[0];
    const account = s.config.registry_account || reg?.account || '';
    return {
      image: r.image,
      build_id: b.id,
      version: r.version,
      registry: reg?.domain && account ? registryAuth(reg.domain, account, tokensTo(s, held)) : undefined,
    };
  }
  if (!svc.image) throw new HttpError(400, { code: 'err.apps.nameHasNoImageSetOne', params: { name: s.name } });
  return { image: svc.image, registry: registryForImage(svc.image, s.config.registry_account, tokensTo(s, held)) };
}

/** What an image app runs, in a few words for its row: the image, or the build. */
function imageWords(s: App): string {
  const svc = s.config.service;
  if (svc.build_id) return findResource('Build', svc.build_id)?.name ?? svc.build_id;
  return svc.image;
}

/** The compose text Vigil holds for an app written here: its own, or the one its image's form makes. */
export function composeText(s: App): string {
  if (s.config.source !== 'image') return s.config.compose;
  let image = s.config.service.image;
  try {
    image = imageOfApp(s)?.image ?? image;
  } catch {
    // an app whose image does not resolve shows the one it names
  }
  return imageAppCompose(s.config.service, {
    image,
    swarm: !!s.config.swarm_id,
    env_file: s.config.environment.trim() ? s.config.env_file || '.env' : undefined,
  });
}

/** The image a service of a compose text runs (an image app's one service, after a tag moved in it). */
function imageFromCompose(text: string, service: string): string | undefined {
  try {
    const doc = parseYaml(text) as { services?: Record<string, { image?: unknown }> };
    const img = doc?.services?.[service]?.image;
    return typeof img === 'string' ? img : undefined;
  } catch {
    return undefined;
  }
}

type AppLocation = Pick<App, 'name' | 'config'> & { info?: AppInfo };
/** The app's own folder on its server: the one set, else the one its first deploy used, else apps/<its name's slug>. */
const appBase = (s: AppLocation) => s.config.checkout_dir || s.info?.deployed_dir || `apps/${slugify(s.name)}`;

/**
 * what an app holds on its server that no other app may: its compose project and its folder. Two names that
 * slug alike ("rvx-dup", "RVX Dup") would share both, and one app's deploy or destroy would act on the other's.
 */
function appSlots(s: AppLocation) {
  const where = s.config.server_id ? `server:${s.config.server_id}` : s.config.swarm_id ? `swarm:${s.config.swarm_id}` : '';
  const project = s.info?.deployed_project_name || s.config.project_name || slugify(s.name);
  const folder = s.config.source === 'host' ? undefined : appBase(s).replace(/\/+$/, '');
  return { where, project, folder };
}
function slotClash(a: ReturnType<typeof appSlots>, b: ReturnType<typeof appSlots>): string | undefined {
  if (!a.where || a.where !== b.where) return undefined;
  if (a.project === b.project) return `the compose project ${a.project}`;
  if (a.folder && a.folder === b.folder) return `the folder ${a.folder}`;
  return undefined;
}
/** Refuse an app whose project or folder another app on its server already holds (a clash that was there before is
 * left alone: existing apps keep working, and keep their project). */
function guardAppSlots(next: { name: string; config: App['config'] }, prev: App | undefined) {
  const mine = appSlots({ ...next, info: prev?.info });
  const before = prev ? appSlots(prev) : undefined;
  for (const o of allResources('App')) {
    if (prev && o.id === prev.id) continue;
    const theirs = appSlots(o);
    const clash = slotClash(mine, theirs);
    if (!clash || (before && slotClash(before, theirs))) continue;
    throw new HttpError(409, { code: 'err.apps.theAppNameOnThisServer', params: { name: o.name, clash, name2: next.name } });
  }
}

/** Where the app lives on its server: the checkout (git) and the directory compose runs in. */
function appDirs(s: App) {
  if (s.config.source === 'host') {
    if (!s.config.directory) throw new HttpError(400, { code: 'err.apps.filesOnHostNeedARun' });
    return { checkout: undefined, dir: s.config.directory };
  }
  const base = appBase(s);
  const isGit = s.config.source === 'git';
  const dir = isGit && s.config.directory ? `${base.replace(/\/+$/, '')}/${s.config.directory.replace(/^\.?\/+/, '')}` : base;
  return { checkout: isGit ? base : undefined, dir };
}

/**
 * The server an app's work goes to: its own server, or for a swarm app that names none, the swarm's manager now
 * (as swarm deployments resolve theirs). Undefined when there is none (no server, or no manager connected).
 */
export function appServerId(s: App): string | undefined {
  if (s.config.server_id) return s.config.server_id;
  if (s.config.swarm_id) return swarmManagerId(s.config.swarm_id);
  return undefined;
}

/**
 * A swarm app that names no server works on the manager it resolves to: its files are read and written there, its
 * checkout and pre/post deploy commands run there. Its saver must hold Attach on that server, as saving an app that
 * names the server needs: never a way onto a host through the swarm. Nothing to check for an app that names its server.
 */
function managerHolds(s: App, server: Resource<'Server'>) {
  if (s.config.server_id) return;
  const saver = runnerFor(s);
  if (!saver) throw new HttpError(403, { code: 'err.resources.whoeverLastSavedNameIsGone', params: { name: s.name } });
  if (saver.id === 'System' || can(saver, { type: 'Server', id: server.id }, 'View', 'Attach')) return;
  throw new HttpError(403, {
    code: 'err.apps.nameRunsOnName2TheSwarm',
    params: { name: s.name, name2: server.name, username: saver.username },
  });
}

/**
 * The server an app's work goes to, its last saver still holding Attach there: its config names folders, files and a
 * wrapper command on that host, so nothing of it is read or run there for someone who may not deploy to it.
 * `docker: true` is for a read of the app's own containers alone, which uses none of those.
 */
export function serverOf(s: App, o: { docker?: boolean } = {}) {
  const id = appServerId(s);
  if (!id) {
    const swarm = s.config.swarm_id ? findResource('Swarm', s.config.swarm_id) : undefined;
    throw new HttpError(
      s.config.swarm_id ? 503 : 400,
      s.config.swarm_id
        ? { code: 'err.apps.noManagerOfNameIsConnected', params: { name: swarm?.name ?? 'none', name2: s.name } }
        : { code: 'err.apps.nameHasNoServer', params: { name: s.name } },
    );
  }
  const server = getResource('Server', id);
  // a swarm app that names no server works on the manager it resolved to, for every call that reaches it
  managerHolds(s, server);
  // the grant that let it be attached (its last saver's) must still hold: on its server, on its swarm
  if (!o.docker) {
    if (s.config.server_id) attachStillHolds(s, { type: 'Server', id: server.id }, server.name);
    const swarm = s.config.swarm_id ? findResource('Swarm', s.config.swarm_id) : undefined;
    if (swarm) attachStillHolds(s, { type: 'Swarm', id: swarm.id }, swarm.name);
  }
  return server;
}

/** An app's tokens go to its server (or its swarm's manager now); `held` collects the ones kept back. */
function tokensTo(s: App, held?: string[]): TokenTo {
  return { server: appServerId(s), withheld: held ? (a) => held.push(a) : undefined };
}
/** Say in the run which tokens were kept back from the app's server (nothing when none were). */
function sayWithheld(ctx: ExecuteContext, held: string[], s: App) {
  const text = withheldNote(held, appServerId(s));
  if (text)
    ctx.update.push({ stage: 'Accounts', command: '', stdout: text, stderr: '', success: true, start_ts: Date.now(), end_ts: Date.now() });
  held.length = 0;
}

function gitOf(s: App, held?: string[]) {
  if (s.config.source !== 'git') return undefined;
  // the GitHub App only when an admin saved it last
  return s.config.repo ? gitSource(s.config, { ...tokensTo(s, held), resources: [s] }) : undefined;
}

export function containersOf(s: App) {
  // an app's containers are those of the project it deployed; before its first deploy it has none (a
  // project that merely shares the name is someone else's)
  const server = appServerId(s);
  if (!server || !s.info.deployed_project_name) return [];
  const project = projectName(s);
  // a swarm app's tasks carry the app's namespace, not a compose project (the ones on this server); only the tasks
  // meant to run count (a restart or update leaves the ones it replaced behind, exited)
  if (s.config.swarm_id) {
    const mine = containersOn(server).filter((c) => c.labels?.['com.docker.stack.namespace'] === project);
    return meantToRun(s, mine).map((c) => ({
      ...c,
      service: c.labels?.['com.docker.swarm.service.name']?.slice(project.length + 1) ?? c.service,
    }));
  }
  return containersOn(server).filter((c) => c.project === project);
}

// ------------------------------------------------------------------ swarm apps: their services and tasks
/** what a swarm app's manager last said about its services and tasks (on the monitor's poll and after each run) */
const swarmApps = new Map<string, { services: SwarmService[]; tasks: SwarmTask[]; at: number }>();
/** task states in which a task is (or is about to be) the one running in its slot */
const LIVE_TASK = new Set(['running', 'ready', 'accepted', 'assigned', 'pending', 'new', 'allocated', 'preparing', 'starting']);

/**
 * A swarm app's task containers that are meant to run: a task the manager wants shut down (replaced by a restart or
 * an update, or scaled away) does not count. Before the manager was read, the newest container of each slot.
 */
function meantToRun(s: App, cs: ContainerListItem[]): ContainerListItem[] {
  const live = swarmApps.get(s.id);
  if (live) {
    const gone = new Set(live.tasks.filter((t) => t.container_id && !LIVE_TASK.has(t.desired_state)).map((t) => t.container_id!));
    return cs.filter((c) => ![...gone].some((g) => g.startsWith(c.id) || c.id.startsWith(g)));
  }
  // "<service>.<slot or node>.<task>": the newest per slot is the one that runs
  const newest = new Map<string, ContainerListItem>();
  for (const c of cs) {
    const slot = c.name.slice(0, c.name.lastIndexOf('.')) || c.name;
    const cur = newest.get(slot);
    if (!cur || c.created > cur.created) newest.set(slot, c);
  }
  return [...newest.values()];
}

/** A swarm app's state from its services: each at its replicas (jobs aside) is Running; all scaled to 0 is Stopped. */
function swarmAppState(s: App): AppState | undefined {
  const live = swarmApps.get(s.id);
  if (!live) return undefined;
  const project = projectName(s);
  const svcs = live.services.filter(
    (x) => !s.config.untracked_services.includes(x.name.startsWith(`${project}_`) ? x.name.slice(project.length + 1) : x.name),
  );
  if (!svcs.length) return 'Down';
  const job = (x: SwarmService) => x.mode.endsWith('job');
  const services = svcs.filter((x) => !job(x));
  if (services.length && services.every((x) => x.replicas_desired === 0)) return 'Stopped';
  if (services.every((x) => x.replicas_running >= x.replicas_desired))
    return containersOf(s).some((c) => c.health === 'unhealthy') ? 'Unhealthy' : 'Running';
  if (svcs.some((x) => x.update_status === 'updating' || x.update_status === 'rollback_started')) return 'Restarting';
  return 'Unhealthy';
}

/** Read a swarm app's services and tasks from its manager again; tells the browsers when what they show changed. */
async function refreshSwarmApp(s: App): Promise<void> {
  const server = appServerId(s);
  if (!s.config.swarm_id || !server || !isConnected(server) || !s.info.deployed_project_name) {
    swarmApps.delete(s.id);
    forgetUses({ type: 'App', id: s.id });
    return;
  }
  const sig = () => {
    const l = swarmApps.get(s.id);
    return JSON.stringify(
      l
        ? [
            l.services.map((x) => [x.name, x.replicas_running, x.replicas_desired, x.update_status]),
            l.tasks.map((t) => [t.id, t.state, t.desired_state]),
          ]
        : null,
    );
  };
  const before = sig();
  const r = await agent(server).call('swarm.stack.inspect', { name: projectName(s) }, { timeout: 30_000 });
  swarmApps.set(s.id, { services: r.services, tasks: r.tasks, at: Date.now() });
  if (sig() !== before) bus.emit({ type: 'resource', target: { type: 'App', id: s.id }, state: appState(s), info: undefined });
}

/**
 * The swarm service a swarm app's service runs as, by its full name: only one the manager last listed under this
 * app's namespace (a name prefix is not ownership), and only once the app has deployed its project.
 */
export function swarmServiceOf(s: App, service: string): string {
  if (!s.config.swarm_id) throw new HttpError(400, { code: 'err.apps.nameIsNotDeployedToA', params: { name: s.name } });
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(service))
    throw new HttpError(400, { code: 'err.apps.serviceIsNotAServiceName', params: { service } });
  if (!s.info.deployed_project_name) throw new HttpError(409, { code: 'err.apps.nameHasNotBeenDeployedTo', params: { name: s.name } });
  const full = `${projectName(s)}_${service}`;
  if (!swarmApps.get(s.id)?.services.some((x) => x.name === full))
    throw new HttpError(404, { code: 'err.apps.nameHasNoServiceServiceOn', params: { name: s.name, service } });
  return full;
}

/**
 * A swarm app's logs: each of its services' (those carrying its namespace, as the manager lists them; a name prefix
 * is not ownership), merged in time order, each line's source the compose service name, secrets hidden.
 */
async function swarmAppLogs(
  s: App,
  services: string[] | undefined,
  tail: number,
  timestamps: boolean | undefined,
  timeout: number,
): Promise<LogLine[]> {
  const server = serverOf(s, { docker: true }).id;
  const project = projectName(s);
  const live = await agent(server).call('swarm.stack.inspect', { name: project }, { timeout: 30_000 });
  const short = (n: string) => (n.startsWith(`${project}_`) ? n.slice(project.length + 1) : n);
  const names = live.services.map((x) => x.name).filter((n) => !services?.length || services.includes(short(n)));
  const lists = await Promise.all(
    names.map(async (n) => {
      const lines = await agent(server).call('swarm.service.logs', { id: n, tail, timestamps: timestamps ?? true }, { timeout });
      return lines.map((l) => ({ ...l, source: short(n) }));
    }),
  );
  return redactDeep(
    lists.flat().sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0)),
    appSecrets(s),
  );
}

/**
 * An app's containers are its own once it has deployed its project (the name is then fixed until the next deploy,
 * which needs Attach). Before that, containers that merely share the project name are someone else's: their logs,
 * inspect and shells need the server's own grant.
 */
export function guardAppContainers(s: App, user: User | undefined, specific: 'Logs' | 'Inspect' | 'Terminal' | 'Attach') {
  if (!user || user.id === 'System') return;
  if (s.info.deployed_project_name) return;
  const server = appServerId(s);
  if (server && can(user, { type: 'Server', id: server }, 'View', specific)) return;
  throw new HttpError(403, {
    code: 'err.apps.nameHasNotDeployedItsProject',
    params: { name: s.name, projectName: projectName(s), specific },
  });
}

function appState(s: App): AppState {
  if (busyFor({ type: 'App', id: s.id }).deploying) return 'Deploying';
  const id = appServerId(s);
  if (!id) return 'Unknown';
  const server = findResource('Server', id);
  if (!server || !isConnected(server.id)) return 'Unknown';
  // a swarm app: from its services as the manager last told (tasks on every node, exited ones it replaced aside)
  const fromSwarm = s.config.swarm_id && s.info.deployed_project_name ? swarmAppState(s) : undefined;
  if (fromSwarm) return fromSwarm;
  const cs = containersOf(s).filter((c) => !s.config.untracked_services.includes(c.service ?? ''));
  if (!cs.length) return 'Down';
  const all = (st: string) => cs.every((c) => c.state === st);
  if (cs.some((c) => c.state === 'restarting')) return 'Restarting';
  if (cs.some((c) => c.state === 'removing')) return 'Removing';
  if (all('running')) return cs.some((c) => c.health === 'unhealthy') ? 'Unhealthy' : 'Running';
  if (all('paused')) return 'Paused';
  if (all('created')) return 'Created';
  if (all('dead')) return 'Dead';
  if (cs.every((c) => c.state === 'exited' || c.state === 'dead' || c.state === 'created')) return 'Stopped';
  return 'Unhealthy';
}

/** A deleted app's containers and the folders Vigil made for it. */
async function takeDown(s: App) {
  const server = appServerId(s);
  swarmApps.delete(s.id);
  if (!server || !isConnected(server)) return;
  // whoever saved it last may no longer deploy there: its containers go by their project alone, and neither its wrapper
  // runs nor a folder its config names is touched
  let holds = true;
  try {
    serverOf(s);
  } catch {
    holds = false;
  }
  if (s.info.deployed_project_name) {
    try {
      if (s.config.swarm_id) await agent(server).call('swarm.stack.remove', { names: [projectName(s)] }, { timeout: 180_000 });
      else if (holds && !unapproved(s)) {
        const spec = { ...composeSpec(s, interpolatorFor(s)), write: undefined, command: 'down' as const, args: ['--remove-orphans'] };
        await agent(server).call('compose.run', spec, { timeout: 180_000 });
      } else await byProject(server, projectName(s), 'down', ['--remove-orphans'], undefined, { timeout: 180_000 });
    } catch (e) {
      log.error(`Destroying ${s.name}'s containers failed`, e);
    }
  }
  // its scratch folders (a check of its latest files, its checkout) go with it: they held interpolated text
  for (const dir of [`.cache/validate/${s.id}`, `.cache/apps/${s.id}`])
    await agent(server)
      .call('files.remove', { dir }, { timeout: 60_000 })
      .catch(() => {});
  // in a folder that stays (files on the host, a clone path), the env file Vigil wrote there from its environment goes
  if (holds && (s.config.source === 'host' || s.config.checkout_dir) && s.config.environment.trim()) {
    try {
      await agent(server).call('files.remove', { dir: appDirs(s).dir, path: s.config.env_file || '.env' }, { timeout: 60_000 });
    } catch {
      // the folder goes with the app below; a .env left in it goes with it
    }
  }
  // only the folder Vigil chose (never files on the host, never a clone path someone set), and only when no other
  // app on that server comes to the same folder
  if (s.config.source === 'host' || s.config.checkout_dir) return;
  const folder = `apps/${slugify(s.name)}`;
  const shared = allResources('App').some(
    (o) =>
      o.id !== s.id &&
      appServerId(o) === server &&
      o.config.source !== 'host' &&
      (o.config.checkout_dir || `apps/${slugify(o.name)}`) === folder,
  );
  if (shared) return;
  await agent(server)
    .call('files.remove', { dir: folder }, { timeout: 60_000 })
    .catch((e) => log.error(`Removing ${s.name}'s folder failed`, e));
}

defineResourceType('App', {
  state: appState,
  // deleting an app destroys its containers, then removes the folder Vigil made for it (its files or its clone, so a
  // new app of the same name starts clean); best effort when its server is reachable. Named volumes are data: kept.
  deleting: async (s) => {
    // not from under a run that is changing its containers: they would be left with nobody to take them down
    const conflict = Object.keys(busyFor({ type: 'App', id: s.id })).find((w) => LIFECYCLE.has(w));
    if (conflict) throw new HttpError(409, { code: 'err.api.typeNameIsConflict', params: { type: 'App', name: s.name, conflict } });
    // held until it is gone: a deploy that started meanwhile would bring up containers for an app nobody has
    const target = { type: 'App', id: s.id } as const;
    markBusy(target, 'destroying', true);
    try {
      await takeDown(s);
    } finally {
      markBusy(target, 'destroying', false);
    }
  },
  listInfo: (s) => {
    const info = s.info;
    const cs = containersOf(s);
    // a swarm app's tasks run on every node: count them from its services (replicas wanted, replicas running)
    const live = s.config.swarm_id ? swarmApps.get(s.id)?.services.filter((x) => !x.mode.endsWith('job')) : undefined;
    const server = appServerId(s);
    return {
      // a swarm app that names no server shows the manager it runs on now
      server_id: server ?? s.config.server_id,
      server_name: server ? findResource('Server', server)?.name : undefined,
      swarm_id: s.config.swarm_id,
      source: s.config.source,
      image: s.config.source === 'image' ? imageWords(s) : undefined,
      // an image app of a Build: the build, and the version its last deploy ran (the build's page lists them)
      build_id: s.config.source === 'image' && s.config.service.build_id ? s.config.service.build_id : undefined,
      deployed_version: info.deployed_version,
      repo: s.config.repo,
      branch: s.config.branch,
      project_name: projectName(s),
      services: (info.deployed_services ?? info.latest_services ?? []).map((x) => x.service_name),
      containers: live ? live.reduce((n, x) => n + x.replicas_desired, 0) : cs.length,
      running: live
        ? live.reduce((n, x) => n + Math.min(x.replicas_running, x.replicas_desired), 0)
        : cs.filter((c) => c.state === 'running').length,
      // services with something running (a service with two replicas is one service, not two)
      services_running: live
        ? live.filter((x) => x.replicas_running > 0).length
        : new Set(cs.filter((c) => c.state === 'running').map((c) => c.service ?? c.name)).size,
      deployed_commit: info.deployed_commit,
      latest_commit: info.latest_commit,
      update_available: !!info.update_available,
      services_with_update: info.services_with_update ?? [],
      // follow_tags: each service's newer tag ("1.29.3 → 1.29.4"), where Vigil sets it or why it cannot
      tag_updates: s.config.follow_tags ? (info.tag_updates ?? []) : [],
      tag_errors: s.config.follow_tags ? info.tag_errors : undefined,
      // a service whose registry could not be asked: not "no newer image", but why it is not known
      check_errors: info.check_errors,
      release_notes: info.update_available ? info.release_notes : undefined,
      missing_files: info.missing_files ?? [],
      last_deployed_at: info.last_deployed_at,
      changed: !!info.latest_commit && !!info.deployed_commit && info.latest_commit !== info.deployed_commit,
      // the names it was deployed with whose value is another now (the amber "secrets changed since deploy")
      secrets_changed: changedSecrets(s),
      update_held: info.update_held,
    };
  },
  // newer tags found under rules or files saved over since are dropped (the next check finds its own)
  updated: async (s, prev) => {
    if (tagRuleOf(s) !== tagRuleOf(prev) && (s.info.tag_updates ?? []).length) {
      const digest = s.info.digest_services ?? [];
      updateInfo('App', s.id, { tag_updates: [], services_with_update: digest, update_available: digest.length > 0 });
    }
  },
});

/**
 * A compose app's logs. Compose reads the app's files for them; where those may not be read now (its last saver holds
 * no Attach there, a change waits for approval) each of its containers is asked, as the live log is.
 */
async function appLogs(
  s: App,
  services: string[] | undefined,
  o: { tail: number; timestamps?: boolean },
  timeout: number,
): Promise<LogLine[]> {
  const ip = interpolator(s);
  let server: string | undefined;
  try {
    if (!unapproved(s)) server = serverOf(s).id;
  } catch {
    // by its containers, below
  }
  if (server)
    return redactDeep(
      await agent(server).call('compose.logs', { ...composeSpec(s, ip, services), write: undefined, ...o }, { timeout }),
      ip.redactList(),
    );
  const on = serverOf(s, { docker: true }).id;
  const mine = containersOf(s).filter((c) => !services?.length || services.includes(c.service ?? c.name));
  const lists = await Promise.all(
    mine.map(async (c) => {
      const lines = await agent(on).call(
        'docker.container.logs',
        { name: c.name, tail: o.tail, timestamps: o.timestamps ?? true },
        { timeout },
      );
      return lines.map((l) => ({ ...l, source: c.service ?? c.name }));
    }),
  );
  return redactDeep(
    lists.flat().sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0)),
    [...appSecrets(s), ...everySecretValue()],
  );
}

// ------------------------------------------------------------------ building the agent's spec
/**
 * The agent's spec for an app. `env: 'deploy'` (a deploy) refuses an env text that cannot be written whole (a secret
 * compose would cut); any other call (stop, destroy, logs, exec…) then keeps the env file the last deploy
 * wrote instead (an app is never locked out of being stopped or read by its env).
 */
const LIFECYCLE_RUNS = JSON.stringify(['DeployApp', 'StartApp', 'RestartApp', 'RollbackApp', 'StopApp', 'DestroyApp']);
/** The last run that brought an app up or took it down and went well; `down`: it was taken down on purpose. */
export function lastLifecycle(app_id: string): { operation: string; down: boolean } | undefined {
  const last = core.db.get<{ operation: string }>(
    "SELECT operation FROM runs WHERE target_type = 'App' AND target_id = ? AND success = 1 AND status = 'Complete' AND operation IN (SELECT value FROM json_each(?)) ORDER BY start_ts DESC, rowid DESC LIMIT 1",
    app_id,
    LIFECYCLE_RUNS,
  );
  return last && { ...last, down: last.operation === 'StopApp' || last.operation === 'DestroyApp' };
}

/** What of an app's config decides what runs, for `asDeployed`: links and alert settings do not. */
const runsOf = (c: App['config']) => JSON.stringify(Object.entries(c).filter(([k]) => !quietField(k)));
/**
 * Whether the saved config and files are the ones the last deploy ran. Every save that changes what runs moves
 * `changed_at`, and a deploy that went well notes the one it ran. An app deployed before Core kept these counts as
 * changed when it was saved after its last deploy.
 */
function asDeployed(s: App): boolean {
  const i = getResource('App', s.id).info;
  if (!i.deployed_project_name || !i.last_deployed_at) return false;
  if (i.deployed_change === undefined) return !i.changed_at && s.updated_at <= i.last_deployed_at;
  return i.deployed_change === (i.changed_at ?? 0);
}
/** Someone changed what an app runs (its config, or a file of it). */
const noteChange = (id: string) =>
  updateInfo('App', id, { changed_at: Math.max(Date.now(), (getResource('App', id).info.changed_at ?? 0) + 1) });
/**
 * Whether an app's deploys wait for approval and what is saved is not what was approved. Until a deploy brings it,
 * nothing else uses it: not its files (compose runs their hooks), its env file nor its wrapper.
 */
const unapproved = (s: App) => !!policyFor({ type: 'App', id: s.id })?.covers.includes('deploy') && !asDeployed(s);

const BY_PROJECT = {
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
  pause: 'Pause',
  unpause: 'Unpause',
  down: 'Compose down',
} as const;
/** `docker compose` on a project by its name alone: its containers as they are, with no file, wrapper or hook read. */
function byProject(
  server: string,
  project: string,
  command: keyof typeof BY_PROJECT,
  args: string[],
  services: string[] | undefined,
  o: { timeout: number; signal?: AbortSignal; onEvent?: ExecuteContext['update']['onStream'] },
): Promise<Log> {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(project))
    throw new HttpError(400, { code: 'err.apps.projectIsNotAComposeProject', params: { project } });
  checkServices(services);
  const safe = args.filter((a) => a === '--remove-orphans' || a === '-t' || /^\d+$/.test(a));
  return agent(server).call(
    'command.run',
    {
      cwd: '.cache/compose-down',
      mkdir: true,
      command: ['docker', 'compose', '-p', project, command, ...safe, ...(services ?? [])].join(' '),
      stage: BY_PROJECT[command],
    },
    o,
  );
}

function composeSpec(
  s: App,
  ip: Interpolator,
  services?: string[],
  held?: string[],
  o: { env?: 'deploy' | 'keep'; run?: boolean } = {},
): ComposeSpec {
  const { dir } = appDirs(s);
  // compose reads both files, so a secret's `$` is written `$$` there (the agent does the same for its own).
  // `docker stack deploy` reads an env_file literally (no `$$`, quotes kept): a swarm app's env file stays plain.
  let env: string | undefined;
  try {
    env = s.config.swarm_id ? ip.forLines(s.config.environment, "an app's environment") : ip.forCompose(s.config.environment, 'env');
  } catch (e) {
    if (o.env === 'deploy') throw e;
  }
  const write: FileContents[] = [];
  const isUi = writtenHere(s);
  if (isUi) write.push({ path: composeFiles(s)[0], contents: ip.forCompose(composeText(s), 'compose') });
  if (env?.trim()) write.push({ path: s.config.env_file || '.env', contents: env.endsWith('\n') ? env : env + '\n' });
  const hasEnv = env === undefined ? !!s.config.environment.trim() : !!env.trim();
  const envFiles = [...(hasEnv ? [s.config.env_file || '.env'] : []), ...s.config.env_files.map((f) => f.path)];
  // the wrapper is a shell's text too: its secrets are the wrapped process's environment
  const wrapped = !!s.config.command_wrapper && (o.env === 'deploy' || !!o.run || !unapproved(s));
  const wrapper = wrapped ? ip.forCommand(s.config.command_wrapper, true) : undefined;
  return {
    project: projectName(s),
    dir,
    files: composeFiles(s),
    write,
    env_files: envFiles,
    extra_args: ip.args(s.config.up_args),
    build_extra_args: ip.args(s.config.build_args),
    wrapper: wrapper?.command.split(WRAPPER_COMMAND).join(AGENT_COMPOSE_COMMAND),
    wrapper_env: wrapper?.env,
    wrapper_own_env: wrapper?.own_env,
    wrapper_include: s.config.command_wrapper_for,
    services: services?.length ? services : undefined,
    registry: imageRegistry(s, held) ?? registryAuth(s.config.registry || 'docker.io', s.config.registry_account, tokensTo(s, held)),
    redact: ip.redactList(),
    // the agent fills in its own secrets (${{ secrets.NAME }} Core left) unless the app turned interpolation off
    skip_secret_interp: s.config.skip_secret_interp || undefined,
  };
}

/** An image app's registry login (its image's registry, or its Build's); undefined for any other app. */
function imageRegistry(s: App, held?: string[]) {
  try {
    return imageOfApp(s, held)?.registry;
  } catch {
    return undefined;
  }
}

/**
 * What a container's logs are redacted of when they are read through its server: the secrets of the app
 * it belongs to (compose projects and swarm apps' tasks alike), and every value Core holds, since a container nobody
 * deployed from Vigil (or one a workflow started) may print any of them. The live stream and the reads use this alike.
 */
export function containerSecrets(server_id: string, container: string): string[] {
  const out = new Set<string>(everySecretValue());
  for (const s of allResources('App'))
    if (appServerId(s) === server_id && containersOf(s).some((x) => x.name === container)) for (const v of appSecrets(s)) out.add(v);
  return [...out];
}
/** The same for a swarm's service read through the swarm: every app on that swarm, and every value Core holds. */
export function swarmServiceSecrets(swarm_id: string): string[] {
  const out = new Set<string>(everySecretValue());
  for (const s of allResources('App')) if (s.config.swarm_id === swarm_id) for (const v of appSecrets(s)) out.add(v);
  return [...out];
}

/** Every secret an app's config resolves to, for redacting what its containers print. */
export function appSecrets(s: App): string[] {
  const ip = interpolatorFor(s);
  try {
    composeSpec(s, ip);
  } catch {
    // a spec that does not build is said by the deploy that needs it
  }
  return ip.redactList();
}

function interpolator(s: App): Interpolator {
  return interpolatorFor(s);
}

// ------------------------------------------------------------------ watched files (watch_files)
/** The files besides the compose files whose changes a deploy with only_if_changed weighs: tracked env files (a
 *  change redeploys everything) and watched files (each as its `on_change` says). Relative to the app's directory. */
function trackedFiles(s: App): { env: string[]; config: App['config']['watch_files'] } {
  const compose = new Set(composeFiles(s));
  const env = [...new Set(s.config.env_files.filter((f) => f.track && f.path).map((f) => f.path))].filter((p) => !compose.has(p));
  const config = s.config.watch_files.filter((f) => f.path && !compose.has(f.path) && !env.includes(f.path));
  return { env, config };
}

/** sha256 of each tracked file in an app's directory on its server (null when it is not there); undefined when it
 *  could not be read. Contents never leave this function: Core keeps digests only. */
async function trackedDigests(
  s: App,
  server_id: string,
  dir: string,
  git?: { git: ReturnType<typeof gitOf>; checkout_dir?: string },
): Promise<Record<string, string | null> | undefined> {
  const t = trackedFiles(s);
  const paths = [...new Set([...t.env, ...t.config.map((f) => f.path)])];
  if (!paths.length) return {};
  try {
    const r = await agent(server_id).call(
      'compose.files',
      { dir, files: [], env_files: paths, ...(git?.git ? { git: git.git, checkout_dir: git.checkout_dir } : {}) },
      { timeout: 120_000 },
    );
    const out: Record<string, string | null> = {};
    for (const p of paths) {
      const f = r.files.find((x) => x.path === p);
      out[p] = f ? createHash('sha256').update(f.contents).digest('hex') : null;
    }
    return out;
  } catch {
    return undefined;
  }
}

export type IfChangedAction =
  | { kind: 'FullDeploy'; why: string; recreate?: boolean }
  | { kind: 'FullRestart'; why: string }
  | { kind: 'Services'; deploy: string[]; restart: string[]; why: string };

/**
 * What a deploy with only_if_changed does, over Core's digests: a changed (or newly tracked) env file, or a watched
 * file whose change redeploys every service, redeploys the app; watched files that name services redeploy or restart
 * just those; a restart for every service restarts the app (and the services to redeploy are redeployed, the rest
 * restarted); `nothing` is ignored. Nothing changed is Services with both lists empty.
 */
export function resolveIfChanged(
  t: { env: string[]; config: { path: string; services: string[]; on_change: 'nothing' | 'restart' | 'redeploy' }[] },
  deployed: Record<string, string | null> | undefined,
  latest: Record<string, string | null>,
  allServices: string[],
): IfChangedAction {
  if (!t.env.length && !t.config.length) return { kind: 'Services', deploy: [], restart: [], why: '' };
  if (!deployed) return { kind: 'FullDeploy', why: 'No record of its env and config files from the last deploy' };
  for (const p of t.env) {
    if (!(p in deployed)) return { kind: 'FullDeploy', why: `${p} is tracked since the last deploy` };
    if ((latest[p] ?? null) !== deployed[p]) return { kind: 'FullDeploy', why: `${p} changed` };
  }
  let fullRestart = false;
  const deploy = new Set<string>();
  const restart = new Set<string>();
  const changed: string[] = [];
  for (const f of t.config) {
    if (!(f.path in deployed)) return { kind: 'FullDeploy', why: `${f.path} is tracked since the last deploy` };
    if ((latest[f.path] ?? null) === deployed[f.path]) continue;
    if (f.on_change === 'nothing') continue;
    changed.push(f.path);
    if (f.on_change === 'redeploy') {
      if (!f.services.length) return { kind: 'FullDeploy', why: `${f.path} changed and needs every service redeployed`, recreate: true };
      for (const x of f.services) deploy.add(x);
    } else if (!f.services.length) fullRestart = true;
    else for (const x of f.services) restart.add(x);
  }
  const why = changed.length ? `Changed: ${changed.join(', ')}` : '';
  if (fullRestart && !deploy.size) return { kind: 'FullRestart', why };
  if (fullRestart) return { kind: 'Services', deploy: [...deploy], restart: allServices.filter((x) => !deploy.has(x)), why };
  return { kind: 'Services', deploy: [...deploy], restart: [...restart].filter((x) => !deploy.has(x)), why };
}

/** A finding as Core keeps and shows it, whatever the agent sent: where and which kind, short and printable. */
function cleanRepoFinding(f: Partial<RepoSecretFinding>): RepoSecretFinding {
  const str = (v: unknown, n: number) =>
    String(v ?? '')
      .replace(/[^\x20-\x7e]/g, '?')
      .slice(0, n);
  const severity = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'].includes(String(f.severity))
    ? (f.severity as RepoSecretFinding['severity'])
    : 'UNKNOWN';
  return {
    file: str(f.file, 300),
    line: Number.isInteger(f.line) && (f.line as number) > 0 ? (f.line as number) : 0,
    rule: str(f.rule, 100).replace(/[^A-Za-z0-9._-]/g, '-'),
    ...(f.title ? { title: str(f.title, 200) } : {}),
    severity,
  };
}

/**
 * After a deploy from a repo: SecretInRepository opens (Warning, one per app) when the clone's scan found secrets
 * written out, and resolves when a later scan finds none, or quietly when the app no longer scans. A scan that
 * could not run changes nothing. The alert says where and which kind; a value is never in it (the agent sends none).
 */
function repoSecretsAlert(s: App, scan: RepoSecretScan | 'off' | undefined, o: { run_id?: string; commit?: string } = {}) {
  const target = { type: 'App' as const, id: s.id };
  if (scan === 'off') return void resolveAlert(target, 'SecretInRepository', undefined, { send: false, data: { scans_off: true } });
  if (!scan?.scanned) return;
  const findings = (Array.isArray(scan.findings) ? scan.findings : []).slice(0, 20).map(cleanRepoFinding);
  const count = Math.max(findings.length, Number.isInteger(scan.total) ? scan.total : 0);
  if (!count) return void resolveAlert(target, 'SecretInRepository', undefined, { data: { run_id: o.run_id } });
  const files = [...new Set(findings.map((f) => `${f.file}${f.line ? `:${f.line}` : ''}`))];
  raiseAlert(target, 'SecretInRepository', 'Warning', {
    count,
    files: files.slice(0, 5),
    more: Math.max(0, count - Math.min(5, files.length)),
    findings,
    repo: s.config.repo,
    commit: o.commit,
    run_id: o.run_id,
  });
}

/** What a deploy history entry keeps of an app's deploy. */
type AppHistory = {
  services?: AppServiceNames[];
  operator?: string;
  image?: string;
  digest?: string;
  /** an app of a Build: the version it ran */
  version?: string;
  files: FileContents[];
  environment: string;
  commit?: string;
  message?: string;
  ref?: DeployRef;
  images?: Record<string, string>;
} & HistoryAuthor;

/** The digest an image ran as, from its repository's own entry in the server's image (undefined when none is there). */
async function runDigest(server: string, image: string): Promise<string | undefined> {
  try {
    const i = await agent(server).call('docker.image.inspect', { name: image }, { timeout: 15_000 });
    const repo = canonicalRepository(imageRefAsWritten(image).repository);
    const hit = (i.RepoDigests ?? []).find((x) => canonicalRepository(x.split('@')[0] ?? '') === repo);
    const digest = hit?.split('@')[1];
    return digest && /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : undefined;
  } catch {
    return undefined;
  }
}

/** Where an app runs, for its history author's Attach. */
function rollbackWhere(s: App): { type: 'Server' | 'Swarm'; id: string; name: string } | undefined {
  if (s.config.server_id) {
    const server = findResource('Server', s.config.server_id);
    return server ? { type: 'Server', id: server.id, name: server.name } : undefined;
  }
  const swarm = s.config.swarm_id ? findResource('Swarm', s.config.swarm_id) : undefined;
  return swarm ? { type: 'Swarm', id: swarm.id, name: swarm.name } : undefined;
}

/** Whether a deploy got as far as starting containers on its project (the agent's stages in compose.ts deployApp). */
const reachedProject = (logs: { stage: string }[]) => logs.some((l) => l.stage === 'Compose up' || l.stage === 'Deploy swarm app');

/** What is still to update once these services were deployed (none named: every one of them). */
function updatesLeft(info: AppInfo, services: string[] | undefined): Partial<AppInfo> {
  const stays = (name: string) => !!services?.length && !services.includes(name);
  const left = (info.services_with_update ?? []).filter(stays);
  return {
    update_available: left.length > 0,
    services_with_update: left,
    digest_services: (info.digest_services ?? []).filter(stays),
    tag_updates: (info.tag_updates ?? []).filter((t) => stays(t.service)),
    release_notes: Object.fromEntries(Object.entries(info.release_notes ?? {}).filter(([k]) => stays(k))),
  };
}

async function deploy(
  s: App,
  ctx: ExecuteContext,
  services?: string[],
  extra: {
    rollback?: {
      files: FileContents[];
      environment: string;
      commit?: string;
      author: HistoryAuthor;
      images?: Record<string, string>;
      version?: string;
    };
    forceRecreate?: boolean;
    ref?: DeployRef;
    noAutoRollback?: boolean;
    images?: Record<string, string>;
  } = {},
) {
  const server = serverOf(s);
  checkServices(services);
  if (s.config.swarm_id && services?.length) {
    // docker stack deploy has no per-service form: the whole app is deployed, and the swarm rolls only the services
    // whose definition (or image digest) changed
    ctx.update.push({
      stage: 'Services',
      command: '',
      stdout: `${s.name} runs on a swarm, where an app deploys as a whole: deploying every service (asked for ${services.join(', ')}). The swarm updates only the services whose definition or image changed; the others keep running as they are.`,
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
    services = undefined;
  }
  const saved = getResource('App', s.id);
  const [change, savedRuns] = [saved.info.changed_at ?? 0, runsOf(saved.config)];
  const ip = interpolator(s);
  const held: string[] = [];
  const spec: AppDeploySpec = {
    ...composeSpec(s, ip, services, held, { env: 'deploy' }),
    pull: s.config.pull,
    compose_build: s.config.compose_build,
    down_first: s.config.recreate === 'always',
    swarm: !!s.config.swarm_id,
    // up exiting 0 is not yet a deploy that works: the agent watches the services and asks the health URL
    verify: verifySpec(s.config, ip, s.config.untracked_services),
  };
  // a config file changed under a bind mount: compose sees no change in the service, so it is recreated
  if (extra.forceRecreate && !spec.swarm) spec.extra_args = [...(spec.extra_args ?? []), '--force-recreate'];
  const git = gitOf(s, held);
  sayWithheld(ctx, held, s);
  const dirs = appDirs(s);
  if (git) {
    spec.git = { ...git, commit: extra.rollback?.commit ?? git.commit, reclone: s.config.fresh_clone };
    // a tag deploys exactly the tagged commit; a branch a pattern matched deploys that branch's head
    if (extra.ref?.kind === 'tag') spec.git = { ...spec.git, tag: extra.ref.name, commit: extra.rollback?.commit };
    else if (extra.ref?.kind === 'branch') spec.git = { ...spec.git, branch: extra.ref.name, commit: extra.rollback?.commit };
    // an exact commit: checked out on the configured branch's checkout (fetched by itself when the branch lacks it)
    else if (extra.ref?.kind === 'commit') spec.git = { ...spec.git, tag: undefined, commit: extra.rollback?.commit ?? extra.ref.name };
    spec.checkout_dir = dirs.checkout;
    if (git.token) spec.redact = [...(spec.redact ?? []), git.token];
    // the clone is scanned for secrets written out in it (the agent's own scanner; said in the run, never a refusal)
    if (s.config.scan_repo_for_secrets) spec.scan_secrets = true;
  }
  // a roll back inside a run keeps the run's own ref (what it tried); its history entry has the one it went back to
  if (extra.ref && !extra.noAutoRollback) {
    noteOnUpdate(ctx.update, { ref: extra.ref });
    if (!extra.rollback)
      ctx.update.push({
        stage: 'Ref',
        command: '',
        stdout: git
          ? refSentence(extra.ref)
          : `The ${extra.ref.kind} ${extra.ref.name}: ${s.name} has no repo, so its own files are deployed.`,
        stderr: '',
        success: true,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
  }
  if (extra.rollback) {
    // a rollback writes exactly what was deployed then: the files kept, and where the spec writes the same path (the
    // UI's compose file and the env file, both from the config as it was then, filled in), the spec's copy
    spec.write = [...extra.rollback.files.filter((f) => !spec.write?.some((w) => w.path === f.path)), ...(spec.write ?? [])];
  }
  // a command's secrets are its environment, never its text
  const cmd = (c: { path: string; command: string; shell_mode: boolean }) =>
    c.command.trim() ? { cwd: c.path, ...ip.forCommand(c.command, c.shell_mode) } : undefined;
  spec.before_deploy = cmd(s.config.before_deploy);
  spec.after_deploy = cmd(s.config.after_deploy);
  // Use, asked again now: of whoever saved the app last, as their grants are today
  const blocked = ip.blocked();
  if (blocked) {
    ctx.update.push({
      stage: 'Secrets',
      command: '',
      stdout: '',
      stderr: blocked,
      success: false,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
    return;
  }
  if (ip.used.size)
    ctx.update.push({
      stage: 'Secrets',
      command: '',
      stdout: `Filled in ${ip.sourcesNote()}.`,
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
  if (ip.missing.size) {
    // names the server's agent holds are filled in there (agent-local secrets); only the rest are undefined
    const local = s.config.skip_secret_interp ? new Set<string>() : new Set(await agentSecretNames(server.id));
    const onHost = [...ip.missing].filter((n) => local.has(n));
    const missing = [...ip.missing].filter((n) => !local.has(n));
    if (onHost.length)
      ctx.update.push({
        stage: 'Secrets',
        command: '',
        stdout: `Filled in on ${server.name} from its own secrets: ${onHost.join(', ')}.`,
        stderr: '',
        success: true,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
    if (missing.length) {
      ctx.update.push({
        stage: 'Secrets',
        command: '',
        stdout: '',
        stderr: undefinedVariables(missing),
        success: false,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
      return;
    }
  }
  const mark = ctx.update.mark();
  // an auto update or a CI's call is about a newer image under the same tag: pulled whatever the host's pull policy
  // (images a CI named by digest never move: the server's pull policy decides, as for any deploy)
  if ((ctx.parent === AUTO_UPDATE || ctx.parent === CI_HOOK) && !allByDigest(Object.values(extra.images ?? {}))) spec.force_pull = true;
  // the folder stays the app's own from its first deploy: a rename keeps using it (nothing left behind; relative bind
  // mounts of running containers keep their files)
  const dirPin = s.config.source !== 'host' && !s.config.checkout_dir && !s.info.deployed_dir ? { deployed_dir: appBase(s) } : {};
  // from the moment compose brings it up the project is the app's: a deploy that is cancelled or loses its server from
  // then on leaves containers its delete must find
  const owned = (e: Parameters<typeof ctx.update.onStream>[0]) => {
    if (e.kind === 'stage' && reachedProject([{ stage: e.stage ?? '' }]) && !getResource('App', s.id).info.deployed_project_name)
      updateInfo('App', s.id, { deployed_project_name: spec.project, ...dirPin });
    ctx.update.onStream(e);
  };
  const run = () => agent(server.id).call('compose.deploy', spec, { timeout: 0, signal: ctx.signal, onEvent: owned });
  // adopted from a container: the first deploy sets it aside, and removes it (or puts it back) after
  const adopted = s.info.adopted_container;
  let r: Awaited<ReturnType<typeof run>>;
  if (adopted && !spec.swarm) {
    const before: Log[] = [];
    const after: Log[] = [];
    let res: Awaited<ReturnType<typeof run>> | undefined;
    await handOver(
      server.id,
      adopted,
      spec.project,
      async () => void (res = await run()),
      () => !!res && res.logs.every((l) => l.success),
      (l) => (res ? after : before).push(l),
      () => updateInfo('App', s.id, { adopted_container: undefined }),
    );
    r = res ? { ...res, logs: [...before, ...res.logs, ...after] } : { logs: before, services: [] };
    if (r.logs.every((l) => l.success)) updateInfo('App', s.id, { adopted_container: undefined });
  } else r = await run();
  ctx.update.settle(mark, r.logs);
  const ok = r.logs.every((l) => l.success);
  if (git) repoSecretsAlert(s, s.config.scan_repo_for_secrets ? r.repo_secrets : 'off', { run_id: ctx.update.id, commit: r.hash });
  // compose up (or the swarm's app deploy) ran on the project with this app's files: what it started is the
  // app's own from now on, whether or not the deploy then passed. A first deploy that fails Verify (a migration that
  // exits 1) leaves the services that run behind; they are the app's, never "Down" (and deleting it takes them down)
  if (!ok && !s.info.deployed_project_name && reachedProject(r.logs))
    updateInfo('App', s.id, { deployed_project_name: spec.project, ...dirPin });
  // what was deployed, as written (never the interpolated text: secrets stay out of app info)
  const isUi = writtenHere(s);
  let deployed: FileContents[] = [];
  if (isUi) deployed = [{ path: composeFiles(s)[0], contents: composeText(s) }];
  else {
    try {
      const files = await agent(server.id).call('compose.files', { dir: spec.dir, files: spec.files, env_files: [] });
      deployed = files.files.map((f) => ({ ...f, contents: redact(f.contents, spec.redact ?? []) }));
    } catch {
      // the files as deployed are a fact for the history, not needed for the deploy
    }
  }
  const redactedConfig = r.config ? redact(r.config, spec.redact ?? []) : r.config;
  // the tracked env and config files as this deploy left them (digests; compared by a deploy with only_if_changed)
  const digests = ok ? await trackedDigests(s, server.id, spec.dir) : undefined;
  if (ok) {
    const info: Partial<AppInfo> = {
      deployed_file_digests: digests,
      latest_file_digests: digests,
      deployed_project_name: spec.project,
      // a release put back, or a version chosen for this once, is not what is saved
      deployed_change: runsOf(s.config) === savedRuns ? change : -1,
      deployed_commit: r.hash,
      deployed_commit_message: r.message,
      deployed_files: deployed,
      deployed_services: r.services,
      deployed_config: redactedConfig,
      latest_services: r.services,
      last_deployed_at: Date.now(),
      latest_commit: r.hash ?? s.info.latest_commit,
      latest_commit_message: r.message ?? s.info.latest_commit_message,
      missing_files: [],
    };
    // an image app of a Build: the version it runs now
    const built = s.config.source === 'image' && s.config.service.build_id ? imageOfApp(s) : undefined;
    if (built?.version) info.deployed_version = versionString(built.version);
    // back on an earlier release: the version that one ran (unknown for one kept before versions were noted)
    if (extra.rollback && s.config.service.build_id) info.deployed_version = extra.rollback.version;
    // an image app: the image it ran, and its digest when the registry gave one (a promotion takes exactly that)
    const ran = built ?? (s.config.source === 'image' ? imageOfApp(s) : undefined);
    const digest = ran ? await runDigest(server.id, ran.image) : undefined;
    // what it went out with, by digest: a value that changes later shows on the app until its next deploy
    recordUses({ type: 'App', id: s.id }, ip.uses());
    resolveAlert({ type: 'App', id: s.id }, 'SecretsChangedSinceDeploy');
    updateInfo('App', s.id, {
      ...info,
      ...dirPin,
      ...updatesLeft(getResource('App', s.id).info, services),
    });
    core.db.run(
      'INSERT INTO deploy_history (id, target_type, target_id, ts, run_id, data) VALUES (?, ?, ?, ?, ?, ?)',
      newId(),
      'App',
      s.id,
      Date.now(),
      ctx.update.id,
      // whose files these are (a rollback's are the entry's it went back to)
      // the images a CI handed it (a promotion hands the same ones on; a roll back keeps its entry's)
      JSON.stringify({
        files: deployed,
        environment: s.config.environment,
        commit: r.hash,
        message: r.message,
        services: r.services,
        operator: ctx.user.username,
        ...(info.deployed_version ? { version: info.deployed_version } : {}),
        ...(ran ? { image: ran.image, ...(digest ? { digest } : {}) } : {}),
        ...(extra.ref ? { ref: extra.ref } : {}),
        ...((extra.rollback ? extra.rollback.images : extra.images)
          ? { images: extra.rollback ? extra.rollback.images : extra.images }
          : {}),
        ...(extra.rollback ? extra.rollback.author : historyAuthor(s)),
      } satisfies AppHistory),
    );
  }
  await refreshContainers(server.id);
  // a swarm app's services are read again at the next poll
  if (s.config.swarm_id) await refreshSwarmApp(getResource('App', s.id)).catch(() => {});
  if (!ok && verifyFailed(r.logs)) await afterFailedVerify(s, ctx, r.logs, !!extra.noAutoRollback);
  return { commit_hash: r.hash };
}

/**
 * Verify failed. A swarm that rolled its services back itself is said to have; otherwise, with rollback on and an
 * earlier good deploy in the history, that release is deployed again in the same Update (which stays failed).
 */
async function afterFailedVerify(s: App, ctx: ExecuteContext, logs: { stage: string; command: string }[], nested: boolean) {
  const say = (stdout: string, success = true) =>
    ctx.update.push({
      stage: 'Roll back',
      command: '',
      stdout: success ? stdout : '',
      stderr: success ? '' : stdout,
      success,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
  if (s.config.swarm_id && logs.some((l) => l.stage === 'Verify' && /swarm rolled back/.test(l.command))) {
    noteOnUpdate(ctx.update, { rolled_back: { to: 'the previous version of each service', ok: true, by: 'swarm' } satisfies RolledBack });
    say('The swarm put the previous version of each service back.');
    return;
  }
  if (!s.config.rollback_on_failure || nested) return;
  const h = core.db.get<{ id: string; ts: number; data: string }>(
    "SELECT id, ts, data FROM deploy_history WHERE target_type = 'App' AND target_id = ? ORDER BY ts DESC LIMIT 1",
    s.id,
  );
  if (!h) {
    say('Nothing to roll back to: no earlier deploy of this app succeeded.');
    return;
  }
  const d = json<AppHistory>(h.data, { files: [], environment: '' });
  const to = `the deploy of ${new Date(h.ts).toISOString().slice(0, 16).replace('T', ' ')} UTC${d.ref || d.commit ? ` (${refLine(d.ref, d.commit)})` : ''}`;
  // an earlier saver's files go back only on their author's authority, never on today's runner's
  const now = getResource('App', s.id);
  const refused = rollbackRefused(now, d, rollbackWhere(now), ctx.user);
  if (refused) {
    say(`Not rolled back to ${to}: ${refused}.`, false);
    noteOnUpdate(ctx.update, { rolled_back: { history_id: h.id, to, ok: false, by: 'core' } satisfies RolledBack });
    return;
  }
  say(`Verify failed, so ${to} is deployed again.`);
  const mark = ctx.update.mark();
  try {
    await rollbackTo(getResource('App', s.id), d, ctx, { nested: true });
  } catch (e) {
    say(`The roll back did not run: ${(e as Error).message}`, false);
  }
  const ok = ctx.update.update.logs.slice(mark).every((l) => l.success);
  noteOnUpdate(ctx.update, {
    rolled_back: {
      history_id: h.id,
      to,
      at: h.ts,
      ref: d.ref || d.commit ? refLine(d.ref, d.commit) : undefined,
      ok,
      by: 'core',
    } satisfies RolledBack,
  });
  if (ok) say(`Rolled back: ${to} is running again. This run stays failed.`);
  else say(`The roll back to ${to} failed too.`, false);
}

/** Deploy the files, environment and commit (or tag) a history entry kept. */
function rollbackTo(s: App, d: AppHistory, ctx: ExecuteContext, o: { nested?: boolean } = {}) {
  const withEnv = {
    ...s,
    config: {
      ...s.config,
      environment: d.environment,
      ...(writtenHere(s) ? { source: 'vigil' as const, compose: d.files[0]?.contents ?? composeText(s) } : {}),
    },
  };
  return deploy(withEnv as App, ctx, undefined, {
    rollback: {
      files: d.files,
      environment: d.environment,
      commit: d.commit,
      author: { author_id: d.author_id, author: d.author },
      images: d.images,
      version: d.version,
    },
    ref: d.ref,
    noAutoRollback: o.nested,
  });
}

/** Bring a git app's real checkout to the latest commit without deploying (a restart for changed config files
 *  reads them from there). The commit, undefined for an app without a repo, null when the pull failed. */
async function pullCheckout(s: App, ctx: ExecuteContext): Promise<string | undefined | null> {
  const held: string[] = [];
  const git = gitOf(s, held);
  const dirs = appDirs(s);
  if (!git || !dirs.checkout) return undefined;
  const server = serverOf(s);
  sayWithheld(ctx, held, s);
  const mark = ctx.update.mark();
  const g = await agent(server.id).call(
    'git.ensure',
    { dir: dirs.checkout, git, redact: git.token ? [git.token] : [] },
    { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
  );
  ctx.update.settle(mark, g.logs);
  return g.logs.every((l) => l.success) ? g.hash : null;
}

/** Compose reads files from the host for env_file, include, extends and file-based secrets and configs: a file
 *  validated here may only name paths inside its own folder. Bind mounts are not read by `config`. */
function refuseHostPaths(text: string) {
  let doc: any;
  try {
    doc = parseYaml(text, { strict: false, uniqueKeys: false });
  } catch {
    return; // compose will say what is wrong with it
  }
  if (!doc || typeof doc !== 'object') return;
  const bad = (v: unknown) =>
    typeof v === 'string' &&
    (v.startsWith('/') || v.startsWith('~') || /^[A-Za-z]:[\\/]/.test(v) || v.split(/[\\/]/).includes('..') || v.includes('$'));
  const paths: unknown[] = [];
  const asList = (x: unknown) => (Array.isArray(x) ? x : x === undefined ? [] : [x]);
  for (const svc of Object.values<any>(doc.services ?? {})) {
    if (!svc || typeof svc !== 'object') continue;
    for (const e of asList(svc.env_file)) paths.push(typeof e === 'object' && e ? e.path : e);
    if (svc.extends && typeof svc.extends === 'object') paths.push(svc.extends.file);
    if (svc.label_file) for (const e of asList(svc.label_file)) paths.push(e);
  }
  for (const inc of asList(doc.include)) {
    if (typeof inc === 'string') paths.push(inc);
    else if (inc && typeof inc === 'object') {
      for (const x of asList(inc.path)) paths.push(x);
      for (const x of asList(inc.env_file)) paths.push(x);
      paths.push(inc.project_directory);
    }
  }
  for (const group of [doc.secrets, doc.configs])
    for (const v of Object.values<any>(group ?? {})) if (v && typeof v === 'object') paths.push(v.file);
  for (const p of paths)
    if (bad(p)) throw new HttpError(400, { code: 'err.apps.validationReadsOnlyFilesBesideThe', params: { p: String(p) } });
}

/** Only Compose service names can follow the command options. */
function checkServices(services?: string[]) {
  for (const x of services ?? []) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(x)) throw new HttpError(400, { code: 'err.apps.xIsNotAServiceName', params: { x } });
  }
}

/** compose's words for a file it cannot read */
const COMPOSE_UNREADABLE =
  /failed to parse|yaml: |validating .*:|services\.\S+ (?:additional properties|must be)|Additional property \S+ is not allowed|unmarshal|invalid compose project/i;

async function lifecycle(
  s: App,
  ctx: ExecuteContext,
  command: 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'pull' | 'down',
  services?: string[],
  args: string[] = [],
) {
  const server = serverOf(s);
  checkServices(services);
  if (s.config.swarm_id) return swarmLifecycle(s, server.id, ctx, command, services);
  if (unapproved(s)) {
    // a pull reads the images to pull from the saved files; the deploy that brings them pulls too
    if (command === 'pull') throw new HttpError(409, { code: 'err.apps.pullWaitsForTheDeploy', params: { name: s.name } });
    const m = ctx.update.mark();
    const l = await byProject(server.id, projectName(s), command, args, services, {
      timeout: 0,
      signal: ctx.signal,
      onEvent: ctx.update.onStream,
    });
    const why =
      'A change saved since the last deploy waits for approval, so this acted on the containers without reading the app’s files: no stop or start hook ran.';
    ctx.update.settle(m, [{ ...l, stdout: `${why}\n${l.stdout}` }]);
    await refreshContainers(server.id);
    if (command === 'down' && !services?.length && l.success) updateInfo('App', s.id, { deployed_services: [] });
    return;
  }
  const ip = interpolator(s);
  // an app written here has its files written first (a pull or start before any deploy needs them)
  const isUi = writtenHere(s);
  const held: string[] = [];
  const full = composeSpec(s, ip, services, held);
  if (command === 'pull') sayWithheld(ctx, held, s);
  const spec = { ...full, write: isUi ? full.write : undefined, command, args };
  const mark = ctx.update.mark();
  let logs = await agent(server.id).call('compose.run', spec, { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream });
  ctx.update.settle(mark, logs);
  // a compose file that no longer reads (broken YAML, a service compose refuses) still lets the app be taken down:
  // by its project name alone, with no file (compose finds the project's containers, networks and volumes by label)
  if (
    command === 'down' &&
    !services?.length &&
    !logs.every((l) => l.success) &&
    COMPOSE_UNREADABLE.test(logs.map((l) => l.stderr + l.stdout).join('\n'))
  ) {
    const project = projectName(s);
    if (/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
      ctx.update.push({
        stage: 'Take down by project',
        command: '',
        stdout: `The compose file could not be read: taking down the project ${project} without it.`,
        stderr: '',
        success: true,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
      const m2 = ctx.update.mark();
      const log = await byProject(server.id, project, 'down', args, undefined, {
        timeout: 0,
        signal: ctx.signal,
        onEvent: ctx.update.onStream,
      });
      ctx.update.settle(m2, [log]);
      // what failed before is told, and the take-down by project answers for the run
      if (log.success)
        for (const l of ctx.update.update.logs)
          if (!l.success && l !== log)
            Object.assign(l, { success: true, stdout: `${l.stdout}${l.stderr}`, stderr: '', stage: `${l.stage} (the file did not read)` });
      logs = [log];
    }
  }
  await refreshContainers(server.id);
  if (command === 'down' && !services?.length && logs.every((l) => l.success))
    updateInfo('App', s.id, { deployed_services: [], deployed_files: s.info.deployed_files });
}

/** An app on a swarm: destroy is `docker stack rm`, restart re-rolls its services; the rest is compose-only. */
async function swarmLifecycle(s: App, server: string, ctx: ExecuteContext, command: string, services?: string[]) {
  const project = projectName(s);
  if (command === 'down') {
    if (services?.length) throw new HttpError(400, { code: 'err.apps.nameRunsOnASwarmRemove', params: { name: s.name } });
    ctx.update.push(await agent(server).call('swarm.stack.remove', { names: [project] }, { timeout: 0, signal: ctx.signal }));
    if (ctx.update.update.logs.every((l) => l.success))
      updateInfo('App', s.id, { deployed_services: [], deployed_files: s.info.deployed_files });
  } else if (command === 'restart') {
    const live = (await agent(server).call('swarm.stack.inspect', { name: project }, { timeout: 30_000 })) as {
      services: { name: string }[];
    };
    const names = live.services.map((x) => x.name).filter((n) => !services?.length || services.some((x) => n === `${project}_${x}`));
    if (!names.length) throw new HttpError(409, { code: 'err.apps.nameHasNoServicesOnThe', params: { name: s.name } });
    for (const n of names) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(n)) continue;
      ctx.update.push(
        await agent(server).call(
          'command.run',
          { cwd: '', command: `docker service update --force --detach ${n}`, stage: `Restart ${n}` },
          { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
        ),
      );
    }
  } else {
    // the command's code: both languages say its participle (err.apps.nameRunsOnASwarmWhere)
    throw new HttpError(400, { code: 'err.apps.nameRunsOnASwarmWhere', params: { name: s.name, done: command } });
  }
  await refreshContainers(server);
  // a swarm app's services are read again at the next poll
  await refreshSwarmApp(getResource('App', s.id)).catch(() => {});
}

const appParam = (p: { app?: string }) => getResource('App', String(p.app ?? ''));

/** Read the latest files from the source (UI, host or git) without deploying. */
async function refreshAppCache(s: App) {
  const info: Partial<AppInfo> = {};
  // its files are read on its server only while its last saver may deploy there (serverOf)
  let server = appServerId(s);
  let refused: string | undefined;
  if (server) {
    try {
      serverOf(s);
    } catch (e) {
      refused = (e as Error).message;
      server = undefined;
    }
  }
  const isUi = writtenHere(s);
  if (isUi) {
    info.repo_files = [{ path: composeFiles(s)[0], contents: composeText(s) }];
    info.repo_errors = [];
    info.missing_files = [];
  } else {
    if (refused)
      return updateInfo('App', s.id, {
        repo_files: [],
        repo_errors: [{ path: s.config.repo || s.config.directory || s.name, contents: refused }],
      });
    if (!server || !isConnected(server)) return getResource('App', s.id);
    const held: string[] = [];
    const git = gitOf(s, held);
    const cache = git ? `.cache/apps/${s.id}` : undefined;
    const dirs = appDirs(s);
    const dir = git ? (s.config.directory ? `${cache}/${s.config.directory.replace(/^\.?\/+/, '')}` : cache!) : dirs.dir;
    try {
      // `track`: a tracked additional env file is read, shown and diffed; an untracked one (say, decrypted by a
      // pre-deploy step) is only handed to compose with --env-file, and its contents never leave the server
      const trackedEnv = trackedFiles(s).env;
      const r = await agent(server).call(
        'compose.files',
        { dir, git, checkout_dir: cache, files: composeFiles(s), env_files: trackedEnv },
        { timeout: 120_000 },
      );
      info.repo_files = r.files;
      info.repo_errors = r.errors;
      info.missing_files = [
        ...r.errors.filter((e) => e.contents === 'File not found').map((e) => e.path),
        ...trackedEnv.filter((p) => !r.files.some((f) => f.path === p)),
      ];
      if (r.hash) {
        info.latest_commit = r.hash;
        info.latest_commit_message = r.message;
      }
    } catch (e) {
      info.repo_errors = [{ path: s.config.repo || dirs.dir, contents: (e as Error).message }];
    }
    // a checkout that failed without a token Core kept back says which and why
    if (held.length)
      info.repo_errors = info.repo_errors?.map((e) =>
        e.path === (s.config.repo || dirs.dir) ? { ...e, contents: `${e.contents} ${withheldNote(held, server)}` } : e,
      );
    // tracked env and config files, from the checkout just read (git) or the run directory (digests only)
    if (!info.repo_errors?.some((e) => e.path === (s.config.repo || dirs.dir))) {
      const d = await trackedDigests(s, server, dir);
      if (d) info.latest_file_digests = d;
    }
  }
  if (isUi && server && isConnected(server)) {
    // a UI app's config files live in its run directory on the server (written there by hand or a pre-deploy)
    const d = await trackedDigests(s, server, appDirs(s).dir);
    if (d) info.latest_file_digests = d;
  }
  // the services the latest files declare
  if (server && isConnected(server) && isUi && composeText(s).trim()) {
    try {
      const ip = interpolator(s);
      // the interpolated file is written, checked and removed by the agent in one call (0600 in a 0700 folder)
      const spec = { ...composeSpec(s, ip), dir: `.cache/validate/${s.id}` };
      const cfg = await agent(server).call('compose.config', {
        ...spec,
        write: [{ path: composeFiles(s)[0], contents: ip.forCompose(composeText(s), 'compose') }],
        env_files: [],
        scratch: true,
      });
      if (!cfg.error) info.latest_services = cfg.services;
    } catch {
      // a compose file that does not read has no services to list yet
    }
  }
  return updateInfo('App', s.id, info);
}

/**
 * Check each service's image against its registry; returns the services with a newer image. With follow_tags, a
 * service whose rule picks a newer tag has one too (`tag_updates`, with where Vigil can set it, or why not).
 */
export async function checkAppForUpdate(s: App, o: { fresh?: boolean } = {}): Promise<string[]> {
  // an image app that follows its Build's latest version: the build's newer version is its update (a redeploy brings it)
  if (s.config.source === 'image' && s.config.service.build_id) {
    const b = findResource('Build', s.config.service.build_id);
    const deployed = s.info.deployed_version;
    const newer =
      !!b &&
      versionIsNone(s.config.service.build_version) &&
      !!deployed &&
      !versionIsNone(b.config.version) &&
      versionString(b.config.version) !== deployed;
    const svcs = newer ? [s.config.service.name] : [];
    const prev = s.info.first_seen_update;
    updateInfo('App', s.id, {
      update_held: undefined,
      update_available: newer,
      services_with_update: svcs,
      digest_services: svcs,
      tag_updates: [],
      tag_errors: {},
      release_notes: {},
      first_seen_update: newer ? (prev ?? Date.now()) : undefined,
    });
    return svcs;
  }
  const server = appServerId(s);
  if (!server || !isConnected(server)) return [];
  // its images and account go to a registry and to the server's Docker only while whoever last saved it
  // could still deploy it (Attach on its server and swarm, and the linked repo's saver's), as its checks and deploys
  const held = updateCheckHeld(s);
  if (held) {
    updateInfo('App', s.id, {
      update_held: held,
      update_available: false,
      services_with_update: [],
      digest_services: [],
      tag_updates: [],
      tag_errors: {},
      release_notes: {},
      first_seen_update: undefined,
    });
    return [];
  }
  const info = s.info;
  // an image app not deployed yet: the image its one service names
  const own =
    s.config.source === 'image' && s.config.service.image
      ? [{ service_name: s.config.service.name || 'app', image: s.config.service.image }]
      : [];
  const services: { service_name: string; image?: string }[] = info.deployed_services?.length ? info.deployed_services : own;
  const out: string[] = [];
  const tagUpdates: AppTagUpdate[] = [];
  const tagErrors: Record<string, string> = {};
  const checkErrors: Record<string, string> = {};
  const notes: Record<string, string> = {};
  const running = containersOf(s);
  const isUi = writtenHere(s);
  const compose = new Set(composeFiles(s));
  const files = isUi
    ? [{ path: composeFiles(s)[0]!, contents: composeText(s) }]
    : (info.repo_files ?? []).filter((f) => compose.has(f.path));
  for (const svc of services) {
    if (!svc.image || s.config.untracked_services.includes(svc.service_name)) continue;
    // a pinned digest cannot be behind
    if (svc.image.includes('@')) continue;
    // against what the service's container runs, so a pull that moved the tag shows as the update
    const container = running.find((c) => c.service === svc.service_name)?.name;
    const r = await agent(server)
      .call(
        'docker.image.check_update',
        { image: svc.image, container, registry: registryAuth(s.config.registry || 'docker.io', s.config.registry_account, tokensTo(s)) },
        { timeout: 60_000 },
      )
      .catch((e: unknown) => {
        // the registry did not answer: said beside the service, never read as "no newer image"
        checkErrors[svc.service_name] = asRefusal(e, 'CheckAppForUpdate').message;
        return null;
      });
    // no answer is no news: what the last check that got one found stands, and so does when it was first seen
    if (r ? r.update_available : info.digest_services?.includes(svc.service_name)) out.push(svc.service_name);
    const rule = appFollowRule(s.config.follow_tags, svc.service_name);
    if (rule) {
      // Core reads the repository's tags itself. with the app's registry account only when a deploy
      // would send it too (to the app's server: tokensTo), never with Core's own access
      const f = await followTag(svc.image, rule, {
        prereleases: s.config.follow_prereleases,
        auth: registryAuth(s.config.registry || 'docker.io', s.config.registry_account, tokensTo(s)),
        fresh: o.fresh,
      });
      if (f.to && f.from)
        tagUpdates.push({
          service: svc.service_name,
          image: svc.image,
          from: f.from,
          to: f.to,
          rule,
          ...planAppTag({ ui: isUi, files, environment: s.config.environment, service: svc.service_name, from: f.from, to: f.to }),
        });
      else if (f.error) {
        tagErrors[svc.service_name] = f.error;
        const known = info.tag_updates?.find((t) => t.service === svc.service_name && t.image === svc.image);
        if (known) tagUpdates.push(known);
      }
    }
    if (r?.update_available || tagUpdates.some((t) => t.service === svc.service_name)) {
      const n = await releaseNotesOf(server, svc.image);
      if (n) notes[svc.service_name] = n;
    }
  }
  const digest = [...out];
  for (const t of tagUpdates) if (!out.includes(t.service)) out.push(t.service);
  // tags found under rules or files saved over since are not kept (the next check finds its own)
  const latest = getResource('App', s.id);
  if (tagRuleOf(latest) !== tagRuleOf(s)) return [];
  const prev = s.info.first_seen_update;
  updateInfo('App', s.id, {
    update_held: undefined,
    update_available: out.length > 0,
    services_with_update: out,
    digest_services: digest,
    tag_updates: tagUpdates,
    tag_errors: tagErrors,
    check_errors: checkErrors,
    release_notes: notes,
    first_seen_update: out.length ? (prev ?? Date.now()) : undefined,
  });
  return out;
}

/** what an app's newer tags are found under: its follow rules and where its images are written */
const tagRuleOf = (s: App) =>
  JSON.stringify([
    s.config.follow_tags,
    s.config.follow_prereleases,
    composeText(s),
    s.config.environment,
    s.config.repo,
    s.config.branch,
    s.config.directory,
    s.config.files,
    s.config.source === 'host',
  ]);

/**
 * Why an app's update check may not run now (null when it may): the hold serverOf puts on its runs
 * (its last saver's Attach on its server or its swarm's manager, on its swarm, and its linked repo's saver's).
 */
function updateCheckHeld(s: App): string | null {
  try {
    serverOf(s);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/**
 * follow_tags: write the newer tags Vigil found for these services where Vigil holds them (the UI app's compose
 * text, or the app variable that carries the tag), as found, then deploy. Only those tags: Execute moves within the
 * rules someone with Manage saved. Who saved the app stays who saved it.
 */
async function moveAppTags(s: App, services: string[], ctx: ExecuteContext): Promise<App> {
  serverOf(s);
  const info = s.info;
  const isUi = writtenHere(s);
  let text = composeText(s);
  let env = s.config.environment;
  let image = s.config.service.image;
  const said: string[] = [];
  for (const svc of [...new Set(services.map(String))]) {
    const u = (info.tag_updates ?? []).find((x) => x.service === svc);
    const rule = appFollowRule(s.config.follow_tags, svc);
    if (!u || !u.apply || !rule)
      throw new HttpError(409, { code: 'err.apps.svcHasNoNewerTagVigil', params: { svc, why: u?.why || 'none' } });
    // only the pick of the rule saved now (a tag found under an earlier rule is not); the rewrites below
    // also hold the image to the tag it was found on
    if (u.rule !== rule || pickNewerTag(u.from, [u.to], rule, { prereleases: s.config.follow_prereleases }).tag !== u.to)
      throw new HttpError(409, { code: 'err.apps.toIsNotWhatSvcS', params: { to: u.to, svc, rule } });
    if (u.apply === 'compose') {
      const r = isUi ? rewriteComposeTag(text, svc, u.from, u.to) : { why: 'its compose file is not kept in Vigil' };
      if (r.text === undefined) throw new HttpError(409, { code: 'err.apps.svcWhy', params: { svc, why: r.why } });
      text = r.text;
      // an image app's compose is written from its service: the tag moves there
      if (s.config.source === 'image') image = imageFromCompose(text, svc) ?? image;
      said.push(`${svc}: ${u.from} → ${u.to} in the compose file`);
    } else {
      const r = rewriteEnvValue(env, u.variable ?? '', u.from, u.to);
      if (r.text === undefined) throw new HttpError(409, { code: 'err.apps.svcWhy', params: { svc, why: r.why } });
      env = r.text;
      said.push(`${svc}: ${u.from} → ${u.to} (${u.variable})`);
    }
  }
  const change: Record<string, unknown> = {};
  if (s.config.source === 'image') {
    if (image !== s.config.service.image) change.service = { ...s.config.service, image };
  } else if (text !== s.config.compose) change.compose = text;
  if (env !== s.config.environment) change.environment = env;
  if (Object.keys(change).length) await updateConfig('App', s.id, change, ctx.user, { saver: false });
  ctx.update.push({
    stage: 'Image tags',
    command: '',
    stdout: `${said.join('\n')}\n`,
    stderr: '',
    success: true,
    start_ts: Date.now(),
    end_ts: Date.now(),
  });
  return getResource('App', s.id);
}

/** DeployApp's `version` ("1.2.3" or its parts): only for an image app of a Build. */
function versionParam(s: App, v: unknown): Version {
  if (s.config.source !== 'image' || !s.config.service.build_id)
    throw new HttpError(400, { code: 'err.apps.versionIsForABuild', params: { name: s.name } });
  const parts =
    typeof v === 'string'
      ? v.replace(/^v/, '').split('.').map(Number)
      : [(v as Version)?.major, (v as Version)?.minor, (v as Version)?.patch];
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0))
    throw new HttpError(400, { code: 'err.apps.versionIsMajorMinorPatch' });
  return { major: parts[0]!, minor: parts[1]!, patch: parts[2]! };
}

type DeployAppParams = Many & {
  services?: string[];
  ref?: DeployRef;
  commit?: string;
  images?: Record<string, string>;
  image?: string;
  follow?: string[];
  only_if_changed?: boolean;
  anyway?: string;
  version?: string | Version;
};

/** An image app's `image` param (a tag, digest or reference of its own image) as `images` for its one service. */
function imageParam(s: App, p: { image?: unknown }): Record<string, string> | undefined {
  if (p.image === undefined || p.image === null || p.image === '') return undefined;
  if (s.config.source !== 'image') throw new HttpError(400, { code: 'err.apps.imageIsForAnImageApp', params: { name: s.name } });
  if (s.config.service.build_id) throw new HttpError(400, { code: 'err.apps.nameRunsItsBuild', params: { name: s.name } });
  const r = imageWithTag(s.config.service.image, String(p.image), { the: s.name, this: s.name });
  if ('error' in r) throw new HttpError(400, r.error);
  return { [s.config.service.name]: r.image };
}

/** `app`, or several apps by `apps` (names or ids) or a name `pattern` */
type Many = { app?: string; apps?: string[]; pattern?: string };

/** The apps a call for several names, each one the caller may read (an unknown name is refused). */
/** An `images` param: a map of service names to image references (at most 50), or undefined when none is given. */
function imagesParam(images: unknown): Record<string, string> | undefined {
  if (images === undefined || images === null) return undefined;
  const bad = () => new HttpError(400, { code: 'err.apps.imagesIsAMap' });
  if (typeof images !== 'object' || Array.isArray(images)) throw bad();
  const out: Record<string, string> = {};
  const entries = Object.entries(images as Record<string, unknown>);
  if (!entries.length) return undefined;
  if (entries.length > 50) throw bad();
  for (const [svc, img] of entries) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(svc))
      throw new HttpError(400, { code: 'err.apps.xIsNotAServiceName', params: { x: svc.slice(0, 64) } });
    if (typeof img !== 'string' || !img.trim() || img.length > 512 || /\s/.test(img.trim())) throw bad();
    out[svc] = img.trim();
  }
  return out;
}

/**
 * Where a CI's images go in this app (planAppImages over its compose files as they are now: a git app's are
 * read again first), or a 400 naming every image that cannot be taken and why.
 */
async function planImages(s: App, images: Record<string, string>) {
  const isUi = writtenHere(s);
  let files: FileContents[];
  if (isUi) files = [{ path: composeFiles(s)[0]!, contents: composeText(s) }];
  else {
    await refreshAppCache(s);
    const compose = new Set(composeFiles(s));
    files = (getResource('App', s.id).info.repo_files ?? []).filter((f) => compose.has(f.path));
  }
  const plan = planAppImages({ ui: isUi, files, environment: s.config.environment, images });
  if (plan.problems.length)
    throw new HttpError(400, {
      code: 'err.apps.imagesNotTaken',
      params: { problems: plan.problems.map((x) => `${x.service}: ${x.why}`).join('; ') },
    });
  return plan;
}

/**
 * The CI's images become the app's own (its compose text, or the variables its compose names), as Core's bookkeeping
 * for whoever last saved it (they stay its saver), and the run says which image each service got and where.
 */
async function writeImages(s: App, plan: ReturnType<typeof planAppImages>, ctx: ExecuteContext): Promise<App> {
  const change: Record<string, unknown> = {};
  if (s.config.source === 'image') {
    const image = plan.compose !== undefined ? imageFromCompose(plan.compose, s.config.service.name) : undefined;
    if (image && image !== s.config.service.image) change.service = { ...s.config.service, image };
  } else if (plan.compose !== undefined && plan.compose !== s.config.compose) change.compose = plan.compose;
  if (plan.environment !== s.config.environment) change.environment = plan.environment;
  if (Object.keys(change).length) await updateConfig('App', s.id, change, ctx.user, { saver: false });
  const said = (c: AppImageChange) =>
    `${c.service}: ${c.from} → ${c.to}${c.where === 'env' ? ` (${c.variable})` : ' (in the compose file)'}`;
  noteOnUpdate(ctx.update, { images: Object.fromEntries(plan.changes.map((c) => [c.service, c.to])) });
  ctx.update.push({
    stage: 'Images',
    command: '',
    stdout: `${plan.changes.map(said).join('\n')}\n`,
    stderr: '',
    success: true,
    start_ts: Date.now(),
    end_ts: Date.now(),
  });
  return getResource('App', s.id);
}

/**
 * A deploy with only_if_changed: the latest files are read, and only what changed since the last deploy is deployed
 * (or restarted, as its watched files say); nothing changed deploys nothing.
 */
async function deployIfChanged(app: App, ctx: ExecuteContext) {
  const s = await refreshAppCache(app);
  // every deploy scanned first, when the vulnerability policy says so (it reaches only updates otherwise)
  if (!(await appScanGate(s, ctx, { kind: 'deploy', rerun: { operation: 'DeployApp', params: { only_if_changed: true } } }))) return;
  const info = s.info;
  const note = (stdout: string) =>
    ctx.update.push({ stage: 'Compare', command: '', stdout, stderr: '', success: true, start_ts: Date.now(), end_ts: Date.now() });
  // the compose files (tracked env and config files are weighed by digest below, the file dependencies)
  const composeSet = new Set(composeFiles(s));
  const norm = (fs?: FileContents[]) =>
    JSON.stringify(
      (fs ?? [])
        .filter((f) => composeSet.has(f.path))
        .map((f) => [f.path, f.contents.trim()])
        .sort(),
    );
  const t = trackedFiles(s);
  // a new commit alone redeploys unless the app declares config files, which opts into the content rule
  // (only a changed file counts); an app that builds its images always redeploys on a new commit (its code changed)
  const commitMoved = !!info.latest_commit && info.latest_commit !== info.deployed_commit && (s.config.compose_build || !t.config.length);
  if (!info.deployed_files?.length) {
    note('It has not deployed yet.');
    return deploy(s, ctx);
  }
  if (norm(info.repo_files) !== norm(info.deployed_files)) {
    note('The compose files changed.');
    return deploy(s, ctx);
  }
  if (commitMoved) {
    note(`New commit ${info.latest_commit!.slice(0, 8)}.`);
    return deploy(s, ctx);
  }
  const all = (info.latest_services?.length ? info.latest_services : (info.deployed_services ?? [])).map((x) => x.service_name);
  const action = resolveIfChanged(t, info.deployed_file_digests, info.latest_file_digests ?? {}, all);
  if (action.kind === 'FullDeploy') {
    note(`${action.why}.`);
    return deploy(s, ctx, undefined, { forceRecreate: !!action.recreate });
  }
  if (action.kind === 'Services' && !action.deploy.length && !action.restart.length) {
    note('Nothing changed since the last deploy. Skipped.');
    return;
  }
  note(
    `${action.why}. ${action.kind === 'FullRestart' ? 'Restarting every service.' : [action.deploy.length ? `Redeploying ${action.deploy.join(', ')}.` : '', action.restart.length ? `Restarting ${action.restart.join(', ')}.` : ''].filter(Boolean).join(' ')}`,
  );
  let commit: string | undefined | null;
  if (action.kind === 'Services' && action.deploy.length) {
    // the deploy brings a git checkout up to date and records the new digests itself
    commit = (await deploy(s, ctx, action.deploy, { forceRecreate: true }))?.commit_hash;
    if (!ctx.update.update.logs.every((l) => l.success)) return;
    if (!action.restart.length) return { commit_hash: commit };
  } else if (gitOf(s)) {
    // a restart alone: the services read the files from the real checkout, so bring it to the latest commit first
    commit = await pullCheckout(s, ctx);
    if (commit === null) return;
  }
  await lifecycle(getResource('App', s.id), ctx, 'restart', action.kind === 'FullRestart' ? undefined : action.restart);
  if (!ctx.update.update.logs.every((l) => l.success)) return;
  // so the same change is not acted on again: the files as they are now are what is running
  const fresh = getResource('App', s.id);
  const now = await trackedDigests(fresh, serverOf(fresh).id, appDirs(fresh).dir);
  updateInfo('App', s.id, {
    deployed_file_digests: now ?? fresh.info.latest_file_digests,
    ...(commit ? { deployed_commit: commit } : {}),
  });
  return commit ? { commit_hash: commit } : undefined;
}

/** AdoptApp { server, container }: a lone container as an image app (app-adopt.ts). Nothing on the server changes. */
async function adoptContainer(server: Resource<'Server'>, container: string, given: string | undefined, ctx: ApiContext) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container))
    throw new HttpError(400, { code: 'err.terminals.notAContainerNameC', params: { c: container || '(none given)' } });
  const inspect = await agent(server.id).call('docker.container.inspect', { name: container }, { timeout: 30_000 });
  const labels = inspect.Config?.Labels ?? {};
  // a container compose or a swarm made is its project's: adopt the project (or the swarm's), never one of its parts
  if (labels['com.docker.compose.project'])
    throw new HttpError(409, {
      code: 'err.apps.containerIsInProject',
      params: { container, project: labels['com.docker.compose.project'] },
    });
  if (labels['com.docker.swarm.service.name']) throw new HttpError(409, { code: 'err.apps.containerIsASwarmTask', params: { container } });
  // an image no longer there: adopted without its facts
  const imageInspect = await agent(server.id)
    .call('docker.image.inspect', { name: inspect?.Config?.Image ?? inspect?.Image }, { timeout: 30_000 })
    .catch(() => undefined);
  const { service, environment } = serviceFromInspect(inspect, imageInspect);
  const actual = service.container_name || container;
  const name = String(given ?? '').trim() || actual;
  const created = await createResource(
    'App',
    {
      name,
      description: `Adopted from the container ${actual} on ${server.name}`,
      config: {
        source: 'image',
        server_id: server.id,
        service: { name: slugify(actual).replace(/^[^a-z0-9]+/, '') || 'app', ...service },
        environment,
      },
    },
    ctx.user,
  );
  if (inspect?.Id) updateInfo('App', created.id, { adopted_container: String(inspect.Id) });
  recordWrite(
    'AdoptApp',
    { type: 'App', id: created.id },
    ctx.user,
    `Created ${created.name} from the container ${actual} on ${server.name}; its first deploy recreates it under compose`,
  );
  return sanitize(getResource('App', created.id), ctx.user);
}

export function registerApps() {
  onSave('App', (next, prev) => guardAppSlots(next, prev));
  onSave('App', (next, prev) => {
    if (prev && runsOf(next.config) !== runsOf(prev.config)) noteChange(prev.id);
  });
  // an app deployed before Core kept its folder keeps the one it has now (apps/<its name's slug>), so a rename
  // after this does not leave it behind
  for (const s of allResources('App')) {
    const i = s.info;
    if (i.deployed_project_name && !i.deployed_dir && s.config.source !== 'host' && !s.config.checkout_dir)
      updateInfo('App', s.id, { deployed_dir: appBase(s) });
  }
  // one app (`app`), or several: `apps` (names or ids) or a name `pattern`, a run each under this one
  const many = manyOrOne;
  // `ref` (a tag, a branch or a commit, from a webhook trigger, a CI or by hand) deploys that ref instead of the
  // branch's head; `commit` is short for a commit ref. `images` ({ service: image }, each of the repository that
  // service runs) are written where the app's compose names them, then deployed (CI-built images); `image` is the
  // same for an image app's one service. `follow`: services to move to the newer tag follow_tags found first (only
  // those tags). `only_if_changed`: only what changed since the last deploy. `anyway`: the run a scan held up, once.
  many(
    'DeployApp',
    async (p: DeployAppParams, ctx) => {
      let s = appParam(p);
      if (p.anyway) return deployAnyway('App', 'app', p as Record<string, unknown>, ctx);
      // an image app of a Build: this version of it, this once (the app keeps the version it names)
      if (p.version !== undefined)
        s = { ...s, config: { ...s.config, service: { ...s.config.service, build_version: versionParam(s, p.version) } } };
      if (p.only_if_changed) return deployIfChanged(s, ctx);
      const ref = refWithCommit(p.ref, p.commit);
      if (ref?.kind === 'commit' && !gitOf(s))
        throw new HttpError(400, { code: 'err.apps.nameHasNoRepoForACommit', params: { name: s.name } });
      const follow = Array.isArray(p.follow) ? p.follow.map(String) : [];
      const images = imagesParam(imageParam(s, p) ?? p.images);
      const plan = images ? await planImages(s, images) : undefined;
      const moved = plan ? Object.fromEntries(plan.changes.map((c) => [c.service, c.to])) : undefined;
      // the vulnerability policy: an update's new images (or, when it says so, any deploy's) are scanned before
      // anything moves; held up, the app keeps what it runs
      const kind = ctx.parent === AUTO_UPDATE || follow.length ? 'update' : 'deploy';
      const rerun = {
        operation: 'DeployApp',
        params: {
          ...(p.services ? { services: p.services } : {}),
          ...(follow.length ? { follow } : {}),
          ...(ref ? { ref } : {}),
          ...(images ? { images } : {}),
        },
      };
      if (!(await appScanGate(s, ctx, { services: p.services, follow, kind, rerun, images: moved }))) return;
      if (plan) s = await writeImages(s, plan, ctx);
      if (follow.length) s = await moveAppTags(s, follow, ctx);
      return deploy(s, ctx, p.services, { ref, images: moved });
    },
    {
      // a bad ref or images, images this caller may not choose, a held-up run that cannot run again: refused before
      // a run starts. Deploying past a scan needs Manage on the app
      check: (p: DeployAppParams, ctx) => {
        const s = appParam(p);
        if (p.anyway) {
          require_(ctx.user, { type: 'App', id: s.id }, 'Manage');
          heldRun('App', 'app', p as Record<string, unknown>);
          return;
        }
        refWithCommit(p.ref, p.commit);
        if (p.version !== undefined) versionParam(s, p.version);
        if (imagesParam(imageParam(s, p) ?? p.images)) mayChooseImage(s, ctx.user);
      },
      // past a scan, the held-up run is started again (it holds the app's busy word)
      idle: (p: DeployAppParams) => !!p.anyway,
    },
  );
  many('PullApp', (p: Many & { services?: string[] }, ctx) => lifecycle(appParam(p), ctx, 'pull', p.services));
  many('StartApp', (p: Many & { services?: string[] }, ctx) => lifecycle(appParam(p), ctx, 'start', p.services));
  many('RestartApp', (p: Many & { services?: string[] }, ctx) => lifecycle(appParam(p), ctx, 'restart', p.services));
  // the seconds compose waits before it kills a service (0: at once)
  const waitFor = (s?: number) => (s !== undefined && Number.isFinite(Number(s)) ? ['-t', String(Math.max(0, Math.floor(Number(s))))] : []);
  many('StopApp', (p: Many & { services?: string[]; timeout_s?: number }, ctx) =>
    lifecycle(appParam(p), ctx, 'stop', p.services, waitFor(p.timeout_s)),
  );
  many('DestroyApp', (p: Many & { services?: string[]; remove_orphans?: boolean; timeout_s?: number }, ctx) =>
    lifecycle(appParam(p), ctx, 'down', p.services, [...(p.remove_orphans ? ['--remove-orphans'] : []), ...waitFor(p.timeout_s)]),
  );
  execute(
    'RunAppService',
    async (p: { app: string; service: string; command?: string; detach?: boolean }, ctx) => {
      const s = appParam(p);
      // compose run starts a one-off container beside the project, and a swarm app's overlay network takes no
      // containers that compose starts: there is no one-off run on a swarm
      if (s.config.swarm_id) throw new HttpError(400, { code: 'err.apps.nameRunsOnASwarmWhere2', params: { name: s.name } });
      // a service is a name, never a flag; the work lands on the server, so its saver's Attach must still hold there
      if (!p.service) throw new HttpError(400, { code: 'err.apps.nameTheServiceToRun' });
      checkServices([p.service]);
      const server = serverOf(s);
      const ip = interpolator(s);
      const held: string[] = [];
      const spec = {
        ...composeSpec(s, ip, undefined, held, { run: true }),
        write: undefined,
        service: p.service,
        command: p.command,
        detach: p.detach,
      };
      sayWithheld(ctx, held, s);
      const mark = ctx.update.mark();
      ctx.update.settle(mark, [
        await agent(server.id).call('compose.run_service', spec, { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream }),
      ]);
    },
    {
      // a command of the caller's own is a shell in the service's container: Terminal, as RunSandboxCommand asks, and a
      // Manage key's only. Without one the service's own command runs (Operate). Refused before the run starts
      check: (p: { app: string; command?: string }, ctx) => {
        if (ctx.user.id === 'System' || p.command === undefined || !String(p.command).trim()) return;
        refuseKeyShell(ctx.user, "a shell is a Manage key's only");
        require_(ctx.user, { type: 'App', id: appParam(p).id }, 'Operate', 'Terminal');
      },
    },
  );
  // Vigil: a one-off service run is cancelled like other runs: its run ends cancelled, and the agent takes
  // its container down
  execute('CancelAppServiceRun', (p: { app: string }, ctx) => {
    const s = appParam(p);
    const n = cancelRunning({ type: 'App', id: s.id }, ['RunAppService']);
    ctx.update.push({
      stage: 'Cancel',
      command: '',
      stdout: n ? `Cancelling ${n} service run${n === 1 ? '' : 's'}: the one-off container is taken down` : 'No service run is going',
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
  });
  // Vigil: roll back to any earlier deploy (its files, environment and commit)
  execute(
    'RollbackApp',
    async (p: { app: string; history_id: string }, ctx) => {
      const s = appParam(p);
      const h = core.db.get<{ data: string }>(
        "SELECT data FROM deploy_history WHERE id = ? AND target_type = 'App' AND target_id = ?",
        p.history_id,
        s.id,
      );
      if (!h) throw new HttpError(404, { code: 'err.apps.noSuchDeployInTheHistory' });
      const d = json<AppHistory>(h.data, { files: [], environment: '' });
      // the files are their author's, not the operator's nor today's runner's
      const refused = rollbackRefused(s, d, rollbackWhere(s), ctx.user);
      if (refused) throw new HttpError(403, { code: 'err.apps.notRolledBackRefused', params: { refused } });
      ctx.update.push({
        stage: 'Rollback',
        command: '',
        stdout: `Deploying the files${d.ref || d.commit ? ` at ${refLine(d.ref, d.commit)}` : ''} from that deploy${d.author ? `, saved by ${authorName(d)}` : ''}`,
        stderr: '',
        success: true,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
      return rollbackTo(s, d, ctx);
    },
    { target: (p) => ({ type: 'App', id: appParam(p).id }) },
  );

  // ---------------------------------------------------------------- reads
  const readable = (p: { app?: string }, user: User, specific?: 'Logs' | 'Inspect') => {
    const s = appParam(p);
    require_(user, { type: 'App', id: s.id }, 'View', specific);
    if (specific) guardAppContainers(s, user, specific);
    return s;
  };
  read('ListAppServices', (p: { app: string }, ctx) => {
    const s = readable(p, ctx.user);
    const info = s.info;
    const declared = info.deployed_services?.length ? info.deployed_services : (info.latest_services ?? []);
    const images = new Map(declared.map((d) => [d.service_name, d.image]));
    const replicas = Map.groupBy(containersOf(s), (c) => c.service ?? c.name);
    const names = new Set([...images.keys(), ...replicas.keys()]);
    const updates = new Set(info.services_with_update);
    const ignored = new Set(s.config.untracked_services);
    return [...names].map((service) => {
      const containers = replicas.get(service) ?? [];
      const container = containers.find((c) => c.state === 'running') ?? containers.at(0) ?? null;
      return {
        service,
        image: images.get(service) ?? container?.image ?? '',
        container,
        ...(containers.length > 1 ? { additional_containers: containers.filter((c) => c !== container) } : {}),
        update_available: updates.has(service),
        ignored: ignored.has(service),
      };
    });
  });
  read('ListAllAppServices', (_p, ctx) => {
    const out = [];
    for (const s of allResources('App')) {
      try {
        require_(ctx.user, { type: 'App', id: s.id }, 'View');
      } catch {
        continue;
      }
      for (const c of containersOf(s)) out.push({ app_id: s.id, app: s.name, service: c.service, container: c });
    }
    return out;
  });
  // the live load of an app's own containers (the project it deployed; never ones that merely share its name), one
  // row per container with its service: what its Overview draws together, as a deployment's Load does for its one
  read('GetAppStats', async (p: { app: string }, ctx) => {
    const s = readable(p, ctx.user);
    if (s.config.swarm_id) throw new HttpError(400, { code: 'err.apps.nameRunsOnASwarmIts', params: { name: s.name } });
    const cs = containersOf(s).filter((c) => c.state === 'running');
    if (!cs.length) return [];
    const stats = await agent(serverOf(s, { docker: true }).id).call(
      'docker.container.stats',
      { names: cs.map((c) => c.name) },
      { timeout: 30_000 },
    );
    return stats.flatMap((x) => {
      const c = cs.find((y) => y.name === x.name);
      return c ? [{ ...x, service: c.service ?? c.name }] : [];
    });
  });
  read('GetAppLog', async (p: { app: string; services?: string[]; tail?: number; timestamps?: boolean }, ctx) => {
    const s = readable(p, ctx.user, 'Logs');
    checkServices(p.services);
    const tail = Math.min(p.tail ?? 300, 10_000);
    if (s.config.swarm_id) return swarmAppLogs(s, p.services, tail, p.timestamps, 60_000);
    return appLogs(s, p.services, { tail, timestamps: p.timestamps }, 60_000);
  });
  read(
    'SearchAppLog',
    async (p: { app: string; services?: string[]; terms: string[]; combinator?: 'And' | 'Or'; invert?: boolean }, ctx) => {
      const s = readable(p, ctx.user, 'Logs');
      checkServices(p.services);
      // secrets are hidden before the search, so a term cannot find out what one is
      const lines = s.config.swarm_id
        ? await swarmAppLogs(s, p.services, 50_000, true, 120_000)
        : await appLogs(s, p.services, { tail: 50_000 }, 120_000);
      return searchRedacted(lines, [], p.terms, p.combinator, p.invert);
    },
  );
  // an app deployed to a swarm (docker stack deploy): its services and tasks, and one service as docker shows it
  read('InspectAppSwarm', async (p: { app: string }, ctx) => {
    const s = readable(p, ctx.user, 'Inspect');
    if (!s.config.swarm_id) throw new HttpError(400, { code: 'err.apps.nameIsNotDeployedToA', params: { name: s.name } });
    const r = await agent(serverOf(s, { docker: true }).id).call('swarm.stack.inspect', { name: projectName(s) }, { timeout: 30_000 });
    return redactDeep(r, appSecrets(s));
  });
  read('InspectAppSwarmService', async (p: { app: string; service: string }, ctx) => {
    const s = readable(p, ctx.user, 'Inspect');
    if (!s.config.swarm_id) throw new HttpError(400, { code: 'err.apps.nameIsNotDeployedToA', params: { name: s.name } });
    checkServices([p.service]);
    const r = await agent(serverOf(s, { docker: true }).id).call(
      'swarm.service.inspect',
      { id: `${projectName(s)}_${p.service}` },
      { timeout: 30_000 },
    );
    // a name prefix is not ownership ("db_main" also names app "app_db"'s service "main"): only a service
    // carrying this app's namespace is its own
    if (r?.Spec?.Labels?.['com.docker.stack.namespace'] !== projectName(s))
      throw new HttpError(404, { code: 'err.apps.nameHasNoServiceNamedService', params: { name: s.name, service: p.service } });
    return redactDeep(r, appSecrets(s));
  });
  read('InspectAppContainer', (p: { app: string; service: string }, ctx) => {
    const s = readable(p, ctx.user, 'Inspect');
    const c = containersOf(s).find((x) => x.service === p.service);
    if (!c) throw new HttpError(404, { code: 'err.apps.serviceHasNoContainer', params: { service: p.service } });
    // what the container was started with holds the app's secrets resolved: never sent on as they are
    return agent(serverOf(s, { docker: true }).id)
      .call('docker.container.inspect', { name: c.name })
      .then((r) => redactDeep(r, [...appSecrets(s), ...everySecretValue()]));
  });
  read('GetAppCompose', async (p: { app: string }, ctx) => {
    const s = readable(p, ctx.user);
    const ip = interpolator(s);
    const spec = composeSpec(s, ip);
    const r = await agent(serverOf(s).id).call('compose.config', { ...spec, write: undefined });
    return { ...r, config: redact(r.config, ip.redactList()), error: r.error ? redact(r.error, ip.redactList()) : r.error };
  });
  read('ListAppDeployHistory', (p: { app: string; limit?: number }, ctx) => {
    const s = readable(p, ctx.user);
    return core.db
      .all<{ id: string; ts: number; run_id: string; data: string }>(
        "SELECT * FROM deploy_history WHERE target_type = 'App' AND target_id = ? ORDER BY ts DESC LIMIT ?",
        s.id,
        p.limit ?? 30,
      )
      .map((r) => {
        const e = json<AppHistory>(r.data, { files: [], environment: '' });
        // who wrote what it ran (operator: who ran it)
        return { id: r.id, ts: r.ts, run_id: r.run_id, ...e, author: authorName(e) };
      });
  });
  // the images New app › From an image offers as quick picks, each with its ports, variables and data folders
  read('ListPopularImages', () => POPULAR_IMAGES, { summary: 'Images people run first, with the ports, variables and volumes each needs' });
  read('ValidateAppCompose', async (p: { app?: string; server: string; contents: string; environment?: string }, ctx) => {
    // the compose file as written, checked by `docker compose config` on the target server
    const server = getResource('Server', p.server);
    require_(ctx.user, { type: 'Server', id: server.id }, 'View', 'Attach');
    refuseHostPaths(p.contents);
    const dir = `.cache/validate/${newId()}`;
    // caller text is never interpolated (that would read secrets back): ${{ secrets.NAME }} becomes a placeholder
    const blank = (t: string) => replaceSecretRefs(t, (ref) => `vigil-variable-${ref.replace(/[^A-Za-z0-9_.-]/g, '-')}`);
    const write = [
      { path: 'compose.yaml', contents: blank(p.contents) },
      ...(p.environment?.trim() ? [{ path: '.env', contents: blank(p.environment) }] : []),
    ];
    return await agent(server.id).call('compose.config', {
      project: 'validate',
      dir,
      files: ['compose.yaml'],
      write,
      env_files: p.environment?.trim() ? ['.env'] : [],
      scratch: true,
    });
  });

  // ---------------------------------------------------------------- writes
  write('RefreshApp', async (p: { app: string }, ctx) => {
    const s = readable(p, ctx.user);
    return sanitize(await refreshAppCache(s), ctx.user);
  });
  // one app, or several (`apps`, `pattern`): { name: services with a newer image, or why it could not be checked }
  write(
    'CheckAppForUpdate',
    async (p: Many, ctx) => {
      if (namesMany('DeployApp', p)) {
        const out: Record<string, string[] | { error: string; code?: string; params?: Record<string, unknown> }> = {};
        for (const ref of manyTargets('DeployApp', p, ctx.user)) {
          const s = getResource('App', ref.id);
          try {
            out[s.name] = await checkAppForUpdate(s);
          } catch (e) {
            // a registry that did not answer is not "no newer image": the app says why (faults.ts words)
            const r = asRefusal(e, 'CheckAppForUpdate');
            out[s.name] = { error: r.message, ...(r.code ? { code: r.code, ...(r.params ? { params: r.params } : {}) } : {}) };
          }
        }
        return out;
      }
      const s = readable(p, ctx.user);
      const services = await checkAppForUpdate(s, { fresh: true });
      const { update_held: held, check_errors: errors } = getResource('App', s.id).info;
      return {
        update_available: services.length > 0,
        services,
        ...(held ? { held } : {}),
        ...(errors && Object.keys(errors).length ? { errors } : {}),
      };
    },
    {
      summary:
        "Ask the registries whether an app's images have newer versions. One app: `services` with a newer image, `held` when a scan holds the update, `errors` by service for a registry that could not be asked. Several (`apps` or `pattern`): each app's services with a newer image, or `{ error }` when it could not be checked.",
    },
  );
  write('WriteAppFile', async (p: { app: string; file_path: string; contents: string; message?: string }, ctx) => {
    const s = appParam(p);
    require_(ctx.user, { type: 'App', id: s.id }, 'Manage');
    const isUi = writtenHere(s);
    if (isUi) throw new HttpError(400, { code: 'err.apps.thisAppIsDefinedInThe' });
    // the writer becomes its runner: a limited key must reach where it runs
    checkKeySave(s, ctx.user);
    // approvals: a file decides what runs, as the config does: on a protected app it waits for its approval
    holdAppWrite(s as Resource, p, ctx.user);
    const server = serverOf(s);
    if (s.config.source === 'host') {
      const log = await agent(server.id).call('files.write', { dir: appDirs(s).dir, path: p.file_path, contents: p.contents });
      recordWrite('WriteAppFile', { type: 'App', id: s.id }, ctx.user, log.stdout);
      // a file write decides what runs, as a config change does: the writer becomes the saver
      noteSave(s, ctx.user);
      noteChange(s.id);
    } else {
      const held: string[] = [];
      const git = gitOf(s, held)!;
      const prefix = s.config.directory ? `${s.config.directory.replace(/^\.?\/+|\/+$/g, '')}/` : '';
      const r = await agent(server.id).call(
        'git.commit',
        {
          dir: `.cache/apps/${s.id}`,
          git,
          message: commitMessage(p.message, `Vigil: update ${p.file_path}`),
          files: [{ path: prefix + p.file_path, contents: p.contents }],
        },
        { timeout: 120_000 },
      );
      const failed = r.logs.find((l) => !l.success);
      if (failed)
        throw new HttpError(400, {
          code: 'err.apps.stageStderrV',
          params: { stage: failed.stage, stderr: failed.stderr.trim(), v: held.length ? ` ${withheldNote(held, server.id)}` : '' },
        });
      recordWrite('WriteAppFile', { type: 'App', id: s.id }, ctx.user, `Committed ${p.file_path} (${r.hash?.slice(0, 8)})`, {
        commit_hash: r.hash,
      });
      noteSave(s, ctx.user);
      noteChange(s.id);
    }
    return sanitize(await refreshAppCache(getResource('App', s.id)), ctx.user);
  });

  // Vigil: adopt what already runs on a server. A compose project (docker compose ls) becomes an app of files on the
  // host that owns its containers: the paths come from compose's own labels on those containers, and anyone who can
  // start a container there could write those labels, so they pass the same save rules as an app typed in by hand.
  // A lone container becomes an image app whose one service is the container as it runs (app-adopt.ts); its first
  // deploy recreates it under compose.
  write('AdoptApp', async (p: { server: string; project?: string; container?: string; name?: string }, ctx) => {
    // making an app is creating (a key that may make nothing, or a person who may not, makes none here)
    if (!canCreate(ctx.user, 'App')) throw new HttpError(403, { code: 'err.apps.youMayNotCreateApps' });
    const server = findResource('Server', String(p.server ?? ''));
    if (!server) throw new HttpError(404, { code: 'err.apps.noServerNamedServer', params: { server: p.server } });
    // pointing an app at the server is Attach; an app that owns a project can stop and replace it, and it
    // reads files on the host into the app: Manage and Inspect on the server, as adopting a container asks
    //
    require_(ctx.user, { type: 'Server', id: server.id }, 'View', 'Attach');
    require_(ctx.user, { type: 'Server', id: server.id }, 'Manage', 'Inspect');
    if (p.container !== undefined) return adoptContainer(server, String(p.container), p.name, ctx);
    const project = String(p.project ?? '').trim();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(project))
      throw new HttpError(400, { code: 'err.apps.projectIsNotAComposeProject', params: { project } });
    const onServer = (x: App) => !x.config.swarm_id && findResource('Server', x.config.server_id)?.id === server.id;
    const taken = allResources('App').find((x) => onServer(x) && projectName(x) === project);
    if (taken)
      throw new HttpError(409, {
        code: 'err.apps.vAlreadyUsesTheProjectProject',
        params: { app: can(ctx.user, { type: 'App', id: taken.id }, 'View') ? taken.name : 'none', project, name: server.name },
      });
    const projects = await agent(server.id).call('docker.compose.projects', {}, { timeout: 30_000 });
    const pr = projects.find((x) => x.name === project);
    if (!pr) throw new HttpError(404, { code: 'err.apps.noComposeProjectProjectOnName', params: { project, name: server.name } });
    // only what compose itself lists, with the files its containers name; never labels an image wrote
    // (a container inherits its image's labels)
    if (pr.labels_from_image) throw new HttpError(409, { code: 'err.apps.projectSWorkingDirectoryOrFiles', params: { project } });
    const listed = new Set(pr.compose_files.map((f) => posix.normalize(f)));
    if (
      !pr.status ||
      !listed.size ||
      !(pr.config_files ?? []).length ||
      (pr.config_files ?? []).some((f) => !listed.has(posix.normalize(f))) ||
      listed.size !== new Set((pr.config_files ?? []).map((f) => posix.normalize(f))).size
    ) {
      throw new HttpError(409, { code: 'err.apps.dockerComposeLsDoesNotList', params: { project } });
    }
    const wd = pr.working_dir ? posix.normalize(pr.working_dir) : '';
    if (!wd || !posix.isAbsolute(wd)) throw new HttpError(400, { code: 'err.apps.theContainersOfProjectDoNot', params: { project } });
    const inside = (f: string) => {
      const r = posix.relative(wd, posix.resolve(wd, f));
      if (!r || r.startsWith('..') || posix.isAbsolute(r))
        throw new HttpError(400, { code: 'err.apps.fIsOutsideWdAApp', params: { f, wd } });
      return r;
    };
    const files = [...new Set((pr.config_files?.length ? pr.config_files : pr.compose_files).map(inside))];
    if (!files.length) throw new HttpError(400, { code: 'err.apps.projectNamesNoComposeFiles', params: { project } });
    const envFiles = [...new Set((pr.env_files ?? []).map(inside))];
    const name = String(p.name ?? '').trim() || project;
    const created = await createResource(
      'App',
      {
        name,
        description: `Adopted from the compose project ${project} on ${server.name}`,
        config: {
          source: 'host',
          server_id: server.id,
          directory: wd,
          files,
          project_name: project,
          env_files: envFiles.map((path) => ({ path, track: true })),
        },
      },
      ctx.user,
    );
    // it owns the running containers from now on, as if it had deployed them, and the files as they are now are
    // what runs (so a deploy with only_if_changed compares against them)
    const services = [
      ...new Map(
        containersOn(server.id)
          .filter((c) => c.project === project && c.service)
          .map((c) => [c.service!, { service_name: c.service!, container_name: c.name, image: c.image }]),
      ).values(),
    ];
    const fresh = await refreshAppCache(getResource('App', created.id));
    const fi = fresh.info;
    const compose = new Set(files);
    updateInfo('App', created.id, {
      deployed_project_name: project,
      deployed_services: services,
      latest_services: fi.latest_services?.length ? fi.latest_services : services,
      deployed_files: (fi.repo_files ?? []).filter((f) => compose.has(f.path)),
      deployed_file_digests: fi.latest_file_digests,
    });
    recordWrite(
      'AdoptApp',
      { type: 'App', id: created.id },
      ctx.user,
      `Created ${created.name} from the compose project ${project} on ${server.name} (${wd}: ${files.join(', ')})`,
    );
    await refreshContainers(server.id);
    return sanitize(getResource('App', created.id), ctx.user);
  });

  // refresh the cache when an app's source changes
  bus.on((e) => {
    if (e.type === 'resource' && e.target.type === 'App' && !e.deleted && !e.info) {
      const s = findResource('App', e.target.id);
      // refreshAppCache records its own repo_errors
      if (s && !s.info.repo_files) void refreshAppCache(s).catch(() => {});
    }
  });
  // app state changes ride on container changes: said when an app's state is not what was said last (perf: every
  // app on a server was said again on any container change there, to every browser). What was said last is any
  // state event's for the app, whoever emitted it (a deploy says Deploying itself)
  const said = new Map<string, string>();
  bus.on((e) => {
    if (e.type !== 'resource' || e.target.type !== 'App') return;
    if (e.deleted) said.delete(e.target.id);
    else if (e.state) said.set(e.target.id, e.state);
  });
  onContainersChanged((server_id) => {
    for (const s of allResources('App').filter((x) => appServerId(x) === server_id)) {
      const state = appState(s);
      if (said.get(s.id) === state) continue;
      bus.emit({ type: 'resource', target: { type: 'App', id: s.id }, state, info: undefined });
    }
  });
  // swarm apps: their services and tasks from the manager the monitor just polled (tasks on other nodes, replicas)
  onPoll(async (server) => {
    for (const s of allResources('App').filter((x) => x.config.swarm_id && x.info.deployed_project_name)) {
      if (appServerId(s) !== server.id) continue;
      // read again at the next poll
      await refreshSwarmApp(s).catch(() => {});
    }
  });
}

/**
 * Whether an app's auto update waits for one of its windows now (`auto_update_windows`), and when the next opens: kept
 * on its info for its page (`update_waits_for_window`, `next_window_at`), cleared once it does not wait.
 */
function noteWindow(s: App, waits: boolean) {
  const info = getResource('App', s.id).info;
  if (!waits) {
    if (info.update_waits_for_window) updateInfo('App', s.id, { update_waits_for_window: undefined, next_window_at: undefined });
    return;
  }
  const next = nextWindowStart(s.config.auto_update_windows ?? [], new Date(), core.config.timezone)?.getTime();
  if (!info.update_waits_for_window || info.next_window_at !== next)
    updateInfo('App', s.id, { update_waits_for_window: true, next_window_at: next });
}

/** Whether an app set to auto update holds a newer image for its next window now (outside each of its windows). */
const autoUpdateWaits = (s: App, at = new Date()) =>
  !!s.config.auto_update && updateWaitsForWindow(s.config.auto_update_windows, at, core.config.timezone);

/** Poll apps that want it for newer images, and auto update the ones that may. */
export async function pollAppsForUpdates() {
  const due = allResources('App').filter((s) => s.config.check_updates || s.config.auto_update);
  // a few at a time, each bounded, so a registry that hangs holds up no other app's check
  await eachBounded(due, async (was) => {
    // as it is when its turn comes
    const s = findResource('App', was.id);
    if (!s) return;
    const services = await checkAppForUpdate(s).catch(() => [] as string[]);
    if (!services.length || !s.config.auto_update) return noteWindow(s, false);
    // someone stopped it: an update would start it again. The newer image is brought by its next deploy
    if (lastLifecycle(s.id)?.down && !containersOf(s).some((c) => c.state === 'running')) return noteWindow(s, false);
    const now = getResource('App', s.id).info;
    const firstSeen = now.first_seen_update ?? Date.now();
    if (s.config.auto_update_delay_minutes && Date.now() - firstSeen < s.config.auto_update_delay_minutes * 60_000) return;
    // update only during its windows: outside them the newer image is found, shown and alerted on, and waits
    const waits = autoUpdateWaits(s);
    noteWindow(s, waits);
    if (waits) return;
    const skip = s.config.auto_update_except;
    // a newer tag Vigil cannot set (written in a git or on-host compose file) is reported and alerted, never applied:
    // redeploying the service would run the same tag
    const follow = (now.tag_updates ?? []).filter((t) => t.apply && !skip.includes(t.service)).map((t) => t.service);
    // one the registry did not answer for just now is known from an earlier check: it waits until it answers again
    const silent = new Set([...Object.keys(now.check_errors ?? {}), ...Object.keys(now.tag_errors ?? {})]);
    const moving = services.filter((x) => !silent.has(x) && ((now.digest_services ?? services).includes(x) || follow.includes(x)));
    if (!moving.length) return;
    const targets = s.config.auto_update_scope === 'all' ? undefined : moving.filter((x) => !skip.includes(x));
    if (targets && !targets.length) return;
    // held up by a scan of the same new images under the same policy: not tried again within the day
    if (heldByScan(s, appUpdateKey(s, targets, follow))) return;
    // an auto update deploys as whoever last saved the app, with what they may do now
    const runner = runnerFor(s);
    if (!runner) return;
    try {
      // marked as an auto update, so the AppAutoUpdated alert follows it whoever it runs as
      startExecution(
        'DeployApp',
        { app: s.id, services: targets, ...(follow.length ? { follow } : {}) },
        { user: runner, parent: AUTO_UPDATE },
      );
    } catch (e) {
      // a protected app's update waits for its approval (the request says so); any other refusal (busy, a permission
      // its runner lost) is tried again at the next poll, and said here meanwhile
      if (!(e instanceof ApprovalPending)) log.warn(`The auto update of ${s.name} did not start`, e);
    }
  });
}

/** what an app's auto update is for (its services, the tags they move to, when it was first seen) */
function appUpdateKey(s: App, services: string[] | undefined, follow: string[]): string {
  const info = getResource('App', s.id).info;
  const tags = (info.tag_updates ?? [])
    .filter((t) => follow.includes(t.service))
    .map((t) => `${t.service}=${t.to}`)
    .sort();
  return JSON.stringify([services ? [...services].sort() : '*', tags, info.first_seen_update ?? '']);
}

/**
 * The images an app's deploy is about to pull, scanned against the vulnerability policy (scan-gate.ts): an update's
 * services that moved (at their newer tag for the ones that follow one), or every service on any deploy. Their images
 * are those of the app's last read compose (unknown before it first deployed: nothing to scan then).
 */
async function appScanGate(
  s: App,
  ctx: ExecuteContext,
  o: {
    services?: string[];
    follow?: string[];
    kind: 'update' | 'deploy';
    rerun: { operation: string; params: Record<string, unknown> };
    images?: Record<string, string>;
  },
): Promise<boolean> {
  const info = s.info;
  const declared = info.latest_services?.length ? info.latest_services : (info.deployed_services ?? []);
  const follow = o.follow ?? [];
  const given = o.images ?? {};
  const names0 = o.services?.length
    ? o.services.map(String)
    : o.kind === 'update' && ctx.parent === AUTO_UPDATE
      ? [...new Set([...(info.services_with_update ?? []), ...follow])]
      : declared.map((x) => x.service_name);
  // a CI's images are what this deploy runs for those services: scanned as they are named
  const names = [...new Set([...names0, ...Object.keys(given)])];
  const registry = registryAuth(s.config.registry || 'docker.io', s.config.registry_account, tokensTo(s));
  const images = names.flatMap((name) => {
    const t = follow.includes(name) ? (info.tag_updates ?? []).find((x) => x.service === name && x.apply) : undefined;
    const image = given[name] ?? (t ? withTag(t.image, t.to) : declared.find((x) => x.service_name === name)?.image);
    return image ? [{ image, registry, service: name }] : [];
  });
  // the server is asked for only when there is something to scan (the deploy checks it again either way)
  return scanGate(
    {
      target: { type: 'App', id: s.id },
      server_id: images.length ? serverOf(s).id : '',
      images,
      kind: o.kind,
      rerun: o.rerun,
      updateKey: ctx.parent === AUTO_UPDATE ? appUpdateKey(s, o.services, follow) : undefined,
    },
    ctx,
  );
}
