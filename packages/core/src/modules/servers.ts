/**
 * Servers and the Docker on them: state, stats, system facts, processes, every container / image / network /
 * volume read, container executions, prunes, and keys.
 */
import { channelConfig } from './upgrades.ts';
import type { AppInfo, ContainerListItem, Resource, ResourceType, User } from '@vigil/shared';
import { splitImageRef } from '@vigil/shared';
import type { AgentInformationResult, CoreInfoResult } from '../openapi-results.ts';
import { AUTOHEAL, execute, onExecutionStart, read, write } from '../api.ts';
import {
  agent,
  connection,
  connectionSummary,
  dockerOff,
  dropConnection,
  isConnected,
  isPublicKey,
  keyBytes,
  keyProven,
  localServerId,
  pinServerKey,
  noteRetiredCoreKey,
  reconcileServer,
  retireCoreKeysOn,
  serverWithKey,
} from '../agents.ts';
import { core, setIdentity } from '../core.ts';
import { audit, auditReanchor } from '../audit.ts';
import { passwordSignIn } from '../sign-in.ts';
import { securityPolicy } from '../policy.ts';
import { containersOn, historicalStats, refreshContainers, serverLevels, snapshot } from '../monitor.ts';
import { tailscaleStatus } from '../tailscale.ts';
import { can, isAdmin, readableIds, require_, requireAdmin } from '../permissions.ts';
import {
  allResources,
  defineResourceType,
  findResource,
  getResource,
  resourceIndex,
  onSave,
  resourcesWhere,
  updateInfo,
} from '../resources.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { secretNamesHidden } from '../key-scope.ts';
import { everySecretValue, searchRedacted } from '../secrets.ts';
import { redactDeep } from '../secrets.ts';
import { containerSecrets, projectName } from './apps.ts';
import { lookForGone, volumesHere } from './volumes.ts';
import { generateIdentity, saveIdentity, fingerprint, nonce, verifyRotation } from '@vigil/shared/node/keys';
import { join } from 'node:path';
import { configForDb } from '../at-rest.ts';
import { agentNewer } from './upgrades.ts';

/**
 * A server whose agent runs with Docker off (VIGIL_DOCKER=off) takes no Docker work: the executions that need Docker
 * are refused before they start, and an app cannot be put on it. Upgrading its agent is not Docker's.
 */
const NOT_DOCKER = new Set(['UpgradeAgent']);
function refuseDockerOff(server: Resource<'Server'> | undefined, what?: { type: 'App'; name: string }) {
  if (!server || !dockerOff(server.id)) return;
  if (what) throw new HttpError(409, { code: 'err.servers.dockerOffNoDeploy', params: { name: server.name, what: what.name } });
  throw new HttpError(409, { code: 'err.servers.dockerOff', params: { name: server.name } });
}
/** The server an app runs on (none for a swarm's: its swarm decides). */
const serverOfConfig = (c: { server_id?: string; swarm_id?: string }) =>
  c.swarm_id || !c.server_id ? undefined : findResource('Server', c.server_id);

/** What takes a server's disk (docker system df): nothing of Docker's with Docker off. */
const diskUsage = (s: Resource<'Server'>) =>
  dockerOff(s.id) ? { LayersSize: 0, Images: [], Containers: [], Volumes: [], BuildCache: [] } : agent(s.id).call('docker.df', {});

function serverState(s: Resource<'Server'>) {
  if (!s.config.enabled) return 'Disabled';
  return isConnected(s.id) ? 'Ok' : 'NotOk';
}

defineResourceType('Server', {
  state: serverState,
  listInfo: (s) => {
    const snap = snapshot(s.id);
    const st = snap?.stats;
    const lv = serverLevels(s, st);
    const conn = connectionSummary(s.id);
    const noDocker = dockerOff(s.id);
    return {
      region: s.config.region,
      address: s.config.address,
      local: s.id === localServerId(),
      public_address: s.config.public_address,
      version: (s.info as { version?: string }).version,
      // a newer agent in the release channel (modules/upgrades.ts); the embedded agent upgrades with Core
      version_newer: s.id === localServerId() ? undefined : agentNewer((s.info as { version?: string }).version),
      connection: conn.connected ? conn.kind : undefined,
      error: conn.connected ? undefined : conn.error,
      // away: when its connection was lost (or, from before Core started, when it last connected)
      last_seen: conn.connected ? undefined : (conn.lost_at ?? (s.info as { last_seen?: number }).last_seen),
      cpu_perc: st?.cpu_perc,
      mem_perc: lv?.mem_perc,
      disk_perc: lv?.disk_perc,
      levels: lv ? { cpu: lv.cpu, mem: lv.mem, disk: lv.disk } : undefined,
      // not known before its containers were first read; none to know with Docker off
      containers: snap?.containers_at && !noDocker ? snap.containers.length : undefined,
      containers_running: snap?.containers_at && !noDocker ? snap.containers.filter((c) => c.state === 'running').length : undefined,
      // its agent runs with Docker off (VIGIL_DOCKER=off): sandboxes, a terminal and its usage, no containers
      docker: noDocker ? false : undefined,
      fingerprint: s.config.public_key ? fingerprint(s.config.public_key) : undefined,
    };
  },
  // whether an admin chose a server's address and bound its agent's key are facts of those acts, kept in
  // info (no API writes it) and read by the admission rules, never inferred from whoever saved the server last
  created: (s, user) => {
    const admin = vouches(s, user);
    updateInfo('Server', s.id, { address_by_admin: admin, ...(keyBytes(s.config.public_key) ? { key_bound_by_admin: admin } : {}) });
    reconcileServer(s.id);
  },
  updated: (s, prev, user) => {
    const admin = vouches(prev, user);
    const patch: Record<string, unknown> = {};
    // one key, however it is spelt (white space, base64's spellings): a save that keeps it keeps the fact
    // a key set on a record no admin made is pinned, never bound: only MarkServerSetUpByAdmin, which says
    // what it gives away, makes such a record an admin's
    const adminMade = (s.info as { created_by_admin?: boolean }).created_by_admin === true;
    if (keyBytes(s.config.public_key) !== keyBytes(prev.config.public_key)) {
      patch.key_bound_by_admin = admin && adminMade && !!keyBytes(s.config.public_key);
      // a key saved by hand ends any rotation's previous key
      patch.public_key_previous = null;
    }
    if (s.config.address !== prev.config.address || !!s.config.insecure_tls !== !!prev.config.insecure_tls) patch.address_by_admin = admin;
    if (Object.keys(patch).length) updateInfo('Server', s.id, patch);
    reconcileServer(s.id);
  },
  deleting: (s) => {
    if (s.id === localServerId()) throw new HttpError(409, { code: 'err.servers.thisIsCoreSOwnHost' });
    setTimeout(() => reconcileServer(s.id), 0);
  },
});

/**
 * Whether a save is an admin's decision about this server. The platform's (a sync applying, Core's own create when an
 * admin's onboarding key brings an agent) is, only on a record an admin made: the save rule refuses it the
 * key and address of any other, so a sync never binds a key on a non-admin's record.
 */
function vouches(s: Resource<'Server'>, user: User) {
  if (user.id === 'System') return (s.info as { created_by_admin?: boolean }).created_by_admin === true;
  return !!(user.admin || user.super_admin);
}

/**
 * At the sink of every save (create, update, rename, copy, a sync's apply):
 * - `local` is not a setting: Core marks the server it runs on itself (agents.ts), and no save marks or unmarks one,
 *   the platform's included (a sync applies as the platform).
 * - one agent is one server: a key pinned on one server is never pinned on another.
 * - on an existing server, only an admin changes the pinned key, and only an admin repoints a server that has no
 *   pinned key (the next agent at the new address would be trusted on first use). With a key pinned, a new address
 *   or TLS setting still reaches only that same agent.
 */
onSave('Server', (next, prev, user) => {
  if (!!next.config.local !== !!prev?.config.local) throw new HttpError(403, { code: 'err.servers.onlyCoreMarksTheServerIt' });
  const key = (next.config.public_key ?? '').trim();
  // follow-up: a key is a key or nothing. Text that is not one (`!!!`) has no bytes, would count as "no change"
  // and yet as "a key is pinned", and would let a Write user rename, repoint and then clear a waiting server.
  if (key && !isPublicKey(key)) throw new HttpError(400, { code: 'err.servers.thatIsNotAnAgentKey' });
  // keys compare as bytes everywhere (a respelling is not a change)
  const keyChanged = keyBytes(key) !== keyBytes(prev?.config.public_key);
  // whether a key is pinned is asked of its bytes too, never of the text
  const pinned = !!keyBytes(prev?.config.public_key);
  if (key && keyChanged) {
    const other = serverWithKey(key, prev?.id);
    if (other) throw new HttpError(409, { code: 'err.agents.thatKeyIsTheAgentOf', params: { name: other.name } });
  }
  if (!prev) return;
  const moved = next.config.address !== prev.config.address || !!next.config.insecure_tls !== !!prev.config.insecure_tls;
  if (user.id === 'System') {
    // a sync applies as the platform; on a record an admin did not make, its key and address stay an admin's
    // call (a sync declaring a key there would land the agent an admin onboards in someone else's record)
    if ((keyChanged || moved) && (prev.info as { created_by_admin?: boolean }).created_by_admin !== true) {
      throw new HttpError(403, { code: 'err.servers.aSyncDoesNotSetThe', params: { name: prev.name } });
    }
    return;
  }
  if (user.admin || user.super_admin) return;
  if (keyChanged) throw new HttpError(403, { code: 'err.servers.onlyAdminsChangeAServerS' });
  // an admin's server is claimed by its name (waiting for its agent by any onboarding
  // key, with a key pinned by a privileged one), and whether it has an address is a setting the same person may change
  // and change back: naming an admin's server is setting it up. A non-admin's own record is never claimed by name.
  if (next.name !== prev.name && (prev.info as { created_by_admin?: boolean }).created_by_admin === true) {
    throw new HttpError(403, { code: 'err.servers.onlyAdminsRenameNameAnAgent', params: { name: prev.name } });
  }
  if (moved && !pinned) throw new HttpError(403, { code: 'err.servers.onlyAdminsPointNameSomewhereElse', params: { name: prev.name } });
  // only a key its agent proved binds the server to it: until then, moving it is an admin's call
  if (moved && keyBytes((prev.info as { public_key_seen?: string }).public_key_seen) !== keyBytes(prev.config.public_key))
    throw new HttpError(403, { code: 'err.servers.nameSPinnedKeyHasNot', params: { name: prev.name } });
});

/**
 * Rotate a connected server's agent key, in two steps on the session already authenticated as this server's agent.
 * The agent proposes a new key with a signature by it over a challenge Core made for this server and this
 * rotation; only a key so proven is pinned (a key the agent does not hold, another host's one, is refused), and being
 * proven it is marked seen at once (no reconnect). The agent keeps its key in use until Core, having pinned the new
 * one, tells it to switch; an agent without `keys.propose` is skipped with nothing changed on either side. If the switch fails, Core goes back to the old key.
 */
/** servers whose key is being rotated now: one rotation per server at a time */
const rotating = new Set<string>();
async function rotateKey(s: Resource<'Server'>): Promise<string> {
  if (rotating.has(s.id)) throw new HttpError(409, { code: 'err.servers.aKeyRotationOfNameIs', params: { name: s.name } });
  rotating.add(s.id);
  try {
    return await rotateKeyNow(s);
  } finally {
    rotating.delete(s.id);
  }
}
async function rotateKeyNow(s: Resource<'Server'>): Promise<string> {
  const challenge = `${s.id}:${nonce()}`;
  let r: { public_key?: unknown; proof?: unknown };
  try {
    r = await agent(s.id).call('keys.propose', { challenge });
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err.code === 'unknown_method' || /Unknown method/.test(err.message ?? '')) {
      throw new HttpError(409, { code: 'err.servers.nameSAgentIsOlderThan', params: { name: s.name } });
    }
    throw e;
  }
  const public_key = typeof r?.public_key === 'string' ? r.public_key.trim() : '';
  if (!public_key || typeof r.proof !== 'string' || !verifyRotation(public_key, challenge, r.proof)) {
    throw new HttpError(502, { code: 'err.servers.nameSAgentAnsweredAKey', params: { name: s.name } });
  }
  const before = getResource('Server', s.id).config.public_key;
  // the old key stays this server's until the rotation is settled (nobody else may pin it)
  if (before) updateInfo('Server', s.id, { public_key_previous: before });
  try {
    pinServerKey(s, public_key);
  } catch (e) {
    updateInfo('Server', s.id, { public_key_previous: null });
    throw e;
  }
  try {
    await agent(s.id).call('keys.commit', { public_key });
  } catch (e) {
    const err = e as { code?: string; message?: string };
    // only this call's own pin is ever undone
    const ours = keyBytes(getResource('Server', s.id).config.public_key) === keyBytes(public_key);
    if (err.code === 'disconnected' || err.code === 'timeout' || err.code === 'cancelled') {
      // no answer, so the agent may or may not have switched. Core keeps the new
      // key and drops the connection: an agent that switched connects with the new key; one that did not is asked, when
      // it connects with the old one, to switch to the key it proposed (only it holds that), and anyone else is refused
      if (ours) dropConnection(s.id);
      throw new HttpError(502, { code: 'err.servers.nameSAgentDidNotAnswer', params: { name: s.name, error: err.message } });
    }
    if (ours && before) {
      try {
        pinServerKey(getResource('Server', s.id), before);
        updateInfo('Server', s.id, { public_key_previous: null });
      } catch (pinErr) {
        // the old key became another record's: keep the new pin and say so; an admin settles it
        throw new HttpError(409, {
          code: 'err.servers.nameSAgentRefusedToSwitch',
          params: { name: s.name, error: (pinErr as Error).message },
        });
      }
    }
    throw new HttpError(502, {
      code: 'err.servers.nameSAgentRefusedToSwitch2',
      params: { name: s.name, error: err.message, v: before ? ` (${fingerprint(before)})` : '' },
    });
  }
  keyProven(s.id, public_key);
  return public_key;
}

/** The server named in params, checked for the level and specific permission. */
export function serverFor(
  p: Record<string, unknown>,
  user: User,
  level: 'View' | 'Operate' | 'Manage' = 'View',
  specific?: 'Logs' | 'Inspect' | 'Terminal' | 'Processes' | 'Attach',
) {
  const s = getResource('Server', String(p.server ?? ''));
  require_(user, { type: 'Server', id: s.id }, level, specific);
  return s;
}

/** Compose project names are local to a server. A deployed or adopted project takes priority over a draft. */
const projectKey = (server: string, project: string) => server + '/' + project;
const projectOwner = resourceIndex('App', (apps) => {
  const owners = new Map<string, { type: 'App'; id: string; name: string }>();
  for (const app of apps) {
    if (!app.config.server_id || app.config.swarm_id) continue;
    const key = projectKey(app.config.server_id, projectName(app));
    if (!owners.has(key) || (app.info as AppInfo).deployed_project_name) {
      owners.set(key, { type: 'App', id: app.id, name: app.name });
    }
  }
  return owners;
});

export function owner(c: ContainerListItem, server_id: string) {
  return c.project ? projectOwner(projectKey(server_id, c.project)) : undefined;
}

/**
 * A swarm task's container (com.docker.swarm.service.name) belongs to its service: the swarm app whose namespace it
 * carries (one that deployed that project), or else the swarm itself.
 * Among same-named owners on several swarms, the one on a swarm this server manages wins; otherwise only a single
 * candidate is named. `service` is the app's compose service name for an app's task, else the swarm service's.
 */
export function swarmTaskOf(
  c: ContainerListItem,
  server_id: string,
): { service: string; swarm_service: string; owner?: { type: ResourceType; id: string; name: string } } | undefined {
  const svc = c.labels?.['com.docker.swarm.service.name'];
  if (!svc) return undefined;
  const ns = c.labels?.['com.docker.stack.namespace'];
  const short = ns && svc.startsWith(`${ns}_`) ? svc.slice(ns.length + 1) : svc;
  const here = resourcesWhere('Swarm', (sw) =>
    sw.config.server_ids.some((r) => r === server_id || findResource('Server', r)?.id === server_id),
  );
  const pick = <T extends { config: { swarm_id: string } }>(xs: T[]): T | undefined =>
    xs.find((x) => here.some((sw) => sw.id === x.config.swarm_id)) ?? (xs.length === 1 ? xs[0] : undefined);
  if (ns) {
    const st = pick(
      resourcesWhere('App', (s) => !!s.config.swarm_id && (s.info as { deployed_project_name?: string }).deployed_project_name === ns),
    );
    if (st) return { service: short, swarm_service: svc, owner: { type: 'App', id: st.id, name: st.name } };
  }
  const sw = here[0];
  return { service: short, swarm_service: svc, owner: sw ? { type: 'Swarm', id: sw.id, name: sw.name } : undefined };
}

/** owner(), and for a swarm task's container its service's owner (swarmTaskOf). */
export function ownerOn(c: ContainerListItem, server_id: string) {
  return owner(c, server_id) ?? swarmTaskOf(c, server_id)?.owner;
}

export function registerServers() {
  // Docker off: nothing that needs Docker starts on the server, nor an app's run there
  onExecutionStart((name, target) => {
    if (target.type === 'Server' && !NOT_DOCKER.has(name)) refuseDockerOff(findResource('Server', target.id));
    if (target.type === 'App') {
      const r = findResource(target.type, target.id);
      if (r) refuseDockerOff(serverOfConfig(r.config), { type: target.type, name: r.name });
    }
  });
  // and no app or deployment is put on it (a save that leaves one where it was is not refused: it can be moved off)
  for (const type of ['App'] as const) {
    onSave(type, (next, prev) => {
      const to = serverOfConfig(next.config);
      if (!to || (prev && serverOfConfig(prev.config)?.id === to.id)) return;
      refuseDockerOff(to, { type, name: next.name });
    });
  }
  read('GetServerState', (p: { server: string }, ctx) => {
    const s = serverFor(p, ctx.user);
    return { status: serverState(s), ...connectionSummary(s.id) };
  });
  read('GetAgentInformation', async (p: { server: string }, ctx): Promise<AgentInformationResult> => {
    const s = serverFor(p, ctx.user);
    const c = connectionSummary(s.id);
    return {
      ...c,
      public_key: s.config.public_key,
      fingerprint: s.config.public_key ? fingerprint(s.config.public_key) : undefined,
      version: c.connected ? (await agent(s.id).call('agent.version', {})).version : undefined,
    };
  });
  read('GetServerSystem', (p, ctx) => agent(serverFor(p, ctx.user).id).call('system.info', {}));
  read('GetServerStats', async (p: { server: string }, ctx) => {
    const s = serverFor(p, ctx.user);
    return snapshot(s.id)?.stats ?? (await agent(s.id).call('system.stats', {}));
  });
  read('GetServerStatsHistory', (p: { server: string; since?: number; hours?: number; points?: number }, ctx) => {
    const s = serverFor(p, ctx.user);
    const since = p.since ?? Date.now() - (p.hours ?? 1) * 3_600_000;
    return historicalStats(s.id, since, p.points ?? 600);
  });
  read('ListServerProcesses', (p, ctx) => agent(serverFor(p, ctx.user, 'View', 'Processes').id).call('system.processes', {}));
  read('GetCoreInfo', (_p, ctx): CoreInfoResult => ({
    title: core.config.title,
    ...(isAdmin(ctx.user) ? { tailscale: tailscaleStatus } : {}),
    logo_url: core.config.logo_url,
    version: core.config.version,
    // the agent's image at this Core's version, as hosts pull it from the release channel (never `latest`)
    agent_image: `${channelConfig().pullName(channelConfig().agent_image)}:${core.config.version}`,
    public_key: core.identity.pub,
    fingerprint: fingerprint(core.identity.pub),
    webhook_base_url: `${core.config.public_url}/listener`,
    public_url: core.config.public_url,
    everyone_views: core.config.everyone_views,
    read_only_ui: core.config.read_only_ui,
    no_confirm_dialogs: core.config.no_confirm_dialogs,
    admins_create_only: core.config.admins_create_only,
    // who may make an account (the first person always may)
    local_registration: passwordSignIn() && !core.config.disable_user_registration && securityPolicy().accounts.sign_up === 'approval',
    password_min_length: securityPolicy().password.min_length,
    monitoring_interval_s: core.config.monitoring_interval_s,
    resource_poll_interval_s: core.config.resource_poll_interval_s,
    timezone: core.config.timezone,
    uptime_s: Math.round((Date.now() - core.started_at) / 1000),
    // names only, and none for a key that is not told which secrets exist
    secrets: secretNamesHidden(ctx.user) ? [] : Object.keys(core.config.secrets),
  }));

  // ---------------------------------------------------------------- docker reads
  const containers = (p: Record<string, unknown>, user: User) => {
    const s = serverFor(p, user);
    return isConnected(s.id) ? containersOn(s.id) : [];
  };
  read('ListContainers', (p: { server: string }, ctx) => containers(p, ctx.user));
  read('CountContainers', (_p, ctx) => {
    const ids = readableIds(ctx.user, 'Server');
    const r = { total: 0, running: 0, stopped: 0, unhealthy: 0, unknown: 0 };
    for (const s of allResources('Server')) {
      if (ids !== 'all' && !ids.has(s.id)) continue;
      for (const c of containersOn(s.id)) {
        r.total++;
        if (c.state === 'running') r.running++;
        else if (c.state === 'exited' || c.state === 'created') r.stopped++;
        else r.unknown++;
        if (c.health === 'unhealthy') r.unhealthy++;
      }
    }
    return r;
  });
  // a container's inspect holds what it was started with, resolved secrets among it: hidden as everywhere else
  const inspectContainer = async (p: { server: string; container: string }, ctx: { user: User }) =>
    redactDeep(
      await agent(serverFor(p, ctx.user, 'View', 'Inspect').id).call('docker.container.inspect', { name: p.container }),
      everySecretValue(),
    );
  read('InspectContainer', (p: { server: string; container: string }, ctx) => inspectContainer(p, ctx));
  // a container's log read through its server hides what the live stream of the same container hides
  read('GetContainerLog', async (p: { server: string; container: string; tail?: number; timestamps?: boolean }, ctx) => {
    const s = serverFor(p, ctx.user, 'View', 'Logs');
    const lines = await agent(s.id).call('docker.container.logs', {
      name: p.container,
      tail: Math.min(p.tail ?? 500, 20_000),
      timestamps: p.timestamps ?? true,
    });
    return redactDeep(lines, containerSecrets(s.id, String(p.container ?? '')));
  });
  // searched here, after the secrets are hidden (the agent's own search matched the raw lines: a term
  // that is a guess at a secret answered yes or no)
  read(
    'SearchContainerLog',
    async (
      p: { server: string; container: string; terms: string[]; combinator?: 'And' | 'Or'; invert?: boolean; timestamps?: boolean },
      ctx,
    ) => {
      const s = serverFor(p, ctx.user, 'View', 'Logs');
      const lines = await agent(s.id).call(
        'docker.container.logs',
        { name: p.container, tail: 50_000, timestamps: p.timestamps ?? true },
        { timeout: 120_000 },
      );
      return searchRedacted(lines, containerSecrets(s.id, String(p.container ?? '')), p.terms, p.combinator, p.invert);
    },
  );
  read('GetContainerStats', (p: { server: string; containers?: string[] }, ctx) =>
    none(serverFor(p, ctx.user), (s) => agent(s.id).call('docker.container.stats', { names: p.containers })),
  );
  read('FindContainerOwner', (p: { server: string; container: string }, ctx) => {
    const s = serverFor(p, ctx.user);
    const c = containersOn(s.id).find((x) => x.name === p.container || x.id === p.container);
    const o = c ? ownerOn(c, s.id) : undefined;
    return o && can(ctx.user, { type: o.type, id: o.id }, 'View') ? o : null;
  });
  // a server whose agent runs with Docker off has none of these: its lists are empty (an inspect is refused, coded)
  // (each read keeps serverFor(p…) on its first line: the API reference reads its params from there, openapi.ts)
  const none = <T>(s: Resource<'Server'>, read: (s: Resource<'Server'>) => Promise<T[]>): Promise<T[]> =>
    dockerOff(s.id) ? Promise.resolve([]) : read(s);
  read('ListImages', (p: { server: string }, ctx) => none(serverFor(p, ctx.user), (s) => agent(s.id).call('docker.images', {})));
  read('ListNetworks', (p: { server: string }, ctx) => none(serverFor(p, ctx.user), (s) => agent(s.id).call('docker.networks', {})));
  read('ListVolumes', (p: { server: string; sizes?: boolean }, ctx) =>
    none(serverFor(p, ctx.user), async (s) => {
      const vols = await agent(s.id).call('docker.volumes', { sizes: p.sizes });
      volumesHere(
        s.id,
        vols.map((v) => v.name),
      );
      return vols;
    }),
  );
  read('InspectImage', (p: { server: string; image: string }, ctx) =>
    agent(serverFor(p, ctx.user, 'View', 'Inspect').id).call('docker.image.inspect', { name: p.image }),
  );
  read('InspectNetwork', (p: { server: string; network: string }, ctx) =>
    agent(serverFor(p, ctx.user, 'View', 'Inspect').id).call('docker.network.inspect', { name: p.network }),
  );
  read('InspectVolume', (p: { server: string; volume: string }, ctx) =>
    agent(serverFor(p, ctx.user, 'View', 'Inspect').id).call('docker.volume.inspect', { name: p.volume }),
  );
  read('ListImageHistory', (p: { server: string; image: string }, ctx) =>
    agent(serverFor(p, ctx.user).id).call('docker.image.history', { name: p.image }),
  );
  read('BrowseVolume', (p: { server: string; volume: string; path?: string }, ctx) =>
    agent(serverFor(p, ctx.user, 'View', 'Inspect').id).call(
      'docker.volume.browse',
      { name: p.volume, path: p.path ?? '/' },
      { timeout: 120_000 },
    ),
  );
  read('ReadVolumeFile', async (p: { server: string; volume: string; path: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'View', 'Inspect');
    const file = await agent(s.id).call('docker.volume.read', { name: p.volume, path: p.path }, { timeout: 120_000 });
    // a volume holds an app's data as it is (nothing in it is redacted), and Inspect on the server reads
    // every app's volumes there. The audit log says who read which file: the volume and the path, never the contents
    audit({
      action: 'volume.file_read',
      actor: ctx.user,
      target: { type: 'Server', id: s.id, name: s.name },
      details: { resource: `Volume ${p.volume}`, path: String(p.path) },
    });
    return file;
  });
  read('ListComposeProjects', async (p: { server: string }, ctx) => {
    const s = serverFor(p, ctx.user);
    const projects = await none(s, (x) => agent(x.id).call('docker.compose.projects', {}));
    return projects.map((pr) => {
      const owner = projectOwner(projectKey(s.id, pr.name));
      return {
        ...pr,
        app_id: owner && can(ctx.user, { type: 'App', id: owner.id }, 'View') ? owner.id : undefined,
        owned: !!owner || undefined,
      };
    });
  });
  read('GetDockerDiskUsage', (p, ctx) => diskUsage(serverFor(p, ctx.user)));
  read('CheckImageForUpdate', (p: { server: string; image: string }, ctx) => {
    const s = serverFor(p, ctx.user);
    // an image reference and nothing else (the agent asks its engine about it by name)
    const image = String(p.image ?? '').trim();
    if (!splitImageRef(image) || image.startsWith('-')) throw new HttpError(400, { code: 'err.servers.thatIsNotAnImageReference' });
    return agent(s.id).call('docker.image.check_update', { image }, { timeout: 60_000 });
  });

  // ---------------------------------------------------------------- container executions
  /** How long a stop may take: the time asked for, or else the container's own, and a minute for Docker around it. */
  const stopTime = async (sid: string, container: string, time?: number) => {
    const own =
      time ??
      (await agent(sid)
        .call('docker.container.inspect', { name: container }, { timeout: 20_000 })
        .then(
          (i) => Number((i as { Config?: { StopTimeout?: number } }).Config?.StopTimeout ?? 10),
          // one that is not there says so when it is acted on
          () => 10,
        ));
    // below 0 Docker waits for ever
    return own < 0 ? 0 : Math.max(120, own + 60) * 1000;
  };
  const containerAction = (name: string, action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'remove') =>
    execute(name, async (p: { server: string; container: string; signal?: string; time?: number; reason?: string }, ctx) => {
      const s = getResource('Server', p.server);
      // autoheal's restarts say why (container-care.ts)
      if (ctx.parent === AUTOHEAL && typeof p.reason === 'string')
        ctx.update.push({
          stage: 'Unhealthy',
          command: '',
          stdout: p.reason.slice(0, 500),
          stderr: '',
          success: true,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      ctx.update.push(
        await agent(s.id).call(
          'docker.container.action',
          { name: p.container, action, signal: p.signal, time: p.time },
          { timeout: action === 'stop' || action === 'restart' ? await stopTime(s.id, p.container, p.time) : 120_000 },
        ),
      );
      await refreshContainers(s.id);
    });
  containerAction('StartContainer', 'start');
  containerAction('RestartContainer', 'restart');
  containerAction('PauseContainer', 'pause');
  containerAction('UnpauseContainer', 'unpause');
  containerAction('StopContainer', 'stop');
  containerAction('DestroyContainer', 'remove');
  const allAction = (name: string, action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause') =>
    execute(name, async (p: { server: string }, ctx) => {
      const s = getResource('Server', p.server);
      ctx.update.pushAll(await agent(s.id).call('docker.containers.action', { action }, { timeout: 1_800_000 }));
      await refreshContainers(s.id);
    });
  allAction('StartAllContainers', 'start');
  allAction('RestartAllContainers', 'restart');
  allAction('PauseAllContainers', 'pause');
  allAction('UnpauseAllContainers', 'unpause');
  allAction('StopAllContainers', 'stop');
  const prune = (name: string, what: 'containers' | 'networks' | 'images' | 'volumes' | 'builders' | 'system') =>
    execute(
      name,
      async (p: { server: string; all?: boolean }, ctx) => {
        const s = getResource('Server', p.server);
        const mark = ctx.update.mark();
        ctx.update.settle(mark, [
          await agent(s.id).call('docker.prune', { what, all: p.all }, { timeout: 600_000, onEvent: ctx.update.onStream }),
        ]);
        await refreshContainers(s.id);
        if (what === 'volumes') await lookForGone(s.id);
      },
      { type: '{ server: string; all?: boolean }' },
    );
  prune('PruneContainers', 'containers');
  prune('PruneNetworks', 'networks');
  prune('PruneImages', 'images');
  prune('PruneVolumes', 'volumes');
  prune('PruneBuildCache', 'builders');
  prune('PruneSystem', 'system');
  execute('DeleteNetwork', async (p: { server: string; network: string }, ctx) => {
    ctx.update.push(await agent(getResource('Server', p.server).id).call('docker.network.remove', { name: p.network }));
  });
  execute('DeleteImage', async (p: { server: string; image: string; force?: boolean }, ctx) => {
    ctx.update.push(await agent(getResource('Server', p.server).id).call('docker.image.remove', { name: p.image, force: p.force }));
  });
  execute('DeleteVolume', async (p: { server: string; volume: string; force?: boolean }, ctx) => {
    const s = getResource('Server', p.server);
    ctx.update.push(await agent(s.id).call('docker.volume.remove', { name: p.volume, force: p.force }));
    await lookForGone(s.id);
  });
  // pull an image and create networks, volumes and containers from the UI
  execute(
    'PullImage',
    async (p: { server: string; image: string; account?: string }, ctx) => {
      const { registryForImage, withheldNote } = await import('../secrets.ts');
      const s = getResource('Server', p.server);
      // a Core-held token goes only to a server an admin set up
      const held: string[] = [];
      const registry = registryForImage(p.image, p.account, { server: s.id, withheld: (a) => held.push(a) });
      if (held.length)
        ctx.update.push({
          stage: 'Accounts',
          command: '',
          stdout: withheldNote(held, s.id),
          stderr: '',
          success: true,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      const mark = ctx.update.mark();
      ctx.update.settle(mark, [
        await agent(s.id).call('docker.image.pull', { image: p.image, registry }, { timeout: 1_800_000, onEvent: ctx.update.onStream }),
      ]);
    },
    { target: (p) => ({ type: 'Server', id: getResource('Server', p.server).id }) },
  );
  execute(
    'CreateContainer',
    async (p: { server: string; spec: Record<string, unknown>; start?: boolean }, ctx) => {
      // an arbitrary create body is root on the host: it needs Manage on the server, like the server's other writes
      require_(ctx.user, { type: 'Server', id: getResource('Server', p.server).id }, 'Manage');
      const mark = ctx.update.mark();
      const r = await agent(getResource('Server', p.server).id).call(
        'docker.container.create',
        { spec: p.spec, start: p.start },
        { timeout: 1_800_000, onEvent: ctx.update.onStream },
      );
      ctx.update.settle(mark, [r.log]);
      await refreshContainers(getResource('Server', p.server).id);
    },
    { target: (p) => ({ type: 'Server', id: getResource('Server', p.server).id }) },
  );
  write(
    'CreateNetwork',
    async (p: { server: string; name: string; driver?: string; subnet?: string; attachable?: boolean; internal?: boolean }, ctx) => {
      const s = serverFor(p, ctx.user, 'Manage');
      const log = await agent(s.id).call('docker.network.create', p);
      if (!log.success) throw new HttpError(400, log.stderr.trim());
      recordWrite('CreateNetwork', { type: 'Server', id: s.id }, ctx.user, `Created network ${p.name}`);
      return log;
    },
  );
  write('CreateVolume', async (p: { server: string; name: string; driver?: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'Manage');
    const log = await agent(s.id).call('docker.volume.create', { name: p.name, driver: p.driver });
    if (!log.success) throw new HttpError(400, log.stderr.trim());
    recordWrite('CreateVolume', { type: 'Server', id: s.id }, ctx.user, `Created volume ${p.name}`);
    return log;
  });

  // ---------------------------------------------------------------- keys
  write('RotateServerKeys', async (p: { server: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'Manage');
    const public_key = await rotateKey(s);
    recordWrite('RotateServerKeys', { type: 'Server', id: s.id }, ctx.user, `New key ${fingerprint(public_key)}`);
    return { public_key, fingerprint: fingerprint(public_key) };
  });
  write('UpdateServerPublicKey', (p: { server: string; public_key: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'Manage');
    // a pinned key is what binds a server to its agent; clearing or replacing it (and then pointing the
    // server at an agent of one's own) takes the server over, with everything attached to it
    requireAdmin(ctx.user);
    const next = String(p.public_key ?? '').trim();
    if (next && !isPublicKey(next)) throw new HttpError(400, { code: 'err.servers.thatIsNotAnAgentKey' });
    const other = next ? serverWithKey(next, s.id) : undefined;
    if (other) throw new HttpError(409, { code: 'err.agents.thatKeyIsTheAgentOf', params: { name: other.name } });
    const cfg = { ...s.config, public_key: next };
    core.db.run('UPDATE resources SET config = ? WHERE id = ?', configForDb('Server', s.id, cfg), s.id);
    // bound only on a record an admin made (anyone else's needs MarkServerSetUpByAdmin first)
    updateInfo('Server', s.id, {
      key_bound_by_admin: !!next && (s.info as { created_by_admin?: boolean }).created_by_admin === true,
      public_key_previous: null,
    });
    reconcileServer(s.id);
    recordWrite(
      'UpdateServerPublicKey',
      { type: 'Server', id: s.id },
      ctx.user,
      p.public_key ? `Pinned ${fingerprint(p.public_key)}` : 'Cleared the pinned key: the next key seen is trusted',
    );
    return { ok: true };
  });
  // the facts admission reads are set by an admin's deliberate act, recorded, never by a
  // save. Binding a key (the one pinned now, never one the browser sends) is for a server an admin set up; a server a
  // non-admin added is first marked as an admin's, knowingly, or removed.
  write('BindServerKey', (p: { server: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'Manage');
    requireAdmin(ctx.user);
    if (!keyBytes(s.config.public_key)) throw new HttpError(400, { code: 'err.servers.nameHasNoAgentKeyPinned', params: { name: s.name } });
    if ((s.info as { created_by_admin?: boolean }).created_by_admin !== true) {
      throw new HttpError(409, { code: 'err.servers.nameWasAddedBySomeoneWho', params: { name: s.name } });
    }
    updateInfo('Server', s.id, { key_bound_by_admin: true });
    recordWrite(
      'BindServerKey',
      { type: 'Server', id: s.id },
      ctx.user,
      `Bound the pinned key ${fingerprint(s.config.public_key)} to its agent`,
    );
    return { ok: true, fingerprint: fingerprint(s.config.public_key) };
  });
  write('MarkServerSetUpByAdmin', (p: { server: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'Manage');
    requireAdmin(ctx.user);
    const key = !!keyBytes(s.config.public_key);
    updateInfo('Server', s.id, { created_by_admin: true, address_by_admin: true, ...(key ? { key_bound_by_admin: true } : {}) });
    recordWrite(
      'MarkServerSetUpByAdmin',
      { type: 'Server', id: s.id },
      ctx.user,
      `Marked ${s.name} as set up by an admin${key ? `; its pinned key ${fingerprint(s.config.public_key)} is bound to its agent` : ''}`,
    );
    return { ok: true };
  });
  // only servers with rotate_keys, enabled and connected; the others
  // are skipped and said so. A failure on one server is logged and the rest go on.
  execute('RotateAllServerKeys', async (_p, ctx) => {
    requireAdmin(ctx.user);
    const skipped: string[] = [];
    let rotated = 0;
    for (const s of allResources('Server')) {
      const why = !s.config.rotate_keys
        ? 'key rotation is off'
        : !s.config.enabled
          ? 'disabled'
          : !isConnected(s.id)
            ? 'not connected'
            : '';
      if (why) {
        skipped.push(`${s.name}: ${why}`);
        continue;
      }
      rotated++;
      try {
        const public_key = await rotateKey(s);
        ctx.update.push({
          stage: s.name,
          command: 'keys.rotate',
          stdout: `New key ${fingerprint(public_key)}`,
          stderr: '',
          success: true,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      } catch (e) {
        ctx.update.push({
          stage: s.name,
          command: 'keys.rotate',
          stdout: '',
          stderr: (e as Error).message,
          success: false,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      }
    }
    ctx.update.push({
      stage: 'Skipped',
      command: '',
      stdout: skipped.length ? skipped.join('\n') : 'None',
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
    if (!rotated)
      ctx.update.push({
        stage: 'Rotate server keys',
        command: '',
        stdout: 'No server has key rotation on and is connected.',
        stderr: '',
        success: true,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
  });
  execute('RotateCoreKeys', async (_p, ctx) => {
    requireAdmin(ctx.user);
    const next = generateIdentity();
    // tell every connected agent to trust the new key before switching
    for (const s of allResources('Server')) {
      if (!isConnected(s.id)) continue;
      try {
        await agent(s.id).call('keys.trust_core', { public_key: next.pub });
        ctx.update.push({
          stage: s.name,
          command: 'trust new core key',
          stdout: 'Trusts the new key',
          stderr: '',
          success: true,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      } catch (e) {
        ctx.update.push({
          stage: s.name,
          command: 'trust new core key',
          stdout: '',
          stderr: (e as Error).message,
          success: false,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      }
    }
    const old = core.identity.pub;
    saveIdentity(join(core.config.data_dir, 'keys'), next, 'core.pem');
    setIdentity(next);
    // the audit log's anchors are signed by Core's key: the newest ones are signed again by the new one
    auditReanchor();
    ctx.update.push({
      stage: 'Switch',
      command: '',
      stdout: `Core's key is now ${fingerprint(next.pub)}`,
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
    // the old key is retired everywhere. An agent that is away is asked when it next
    // connects; one that does not trust the new key keeps the old one (its only one) and says so.
    noteRetiredCoreKey(old);
    const away: string[] = [];
    for (const s of allResources('Server')) {
      const c = connection(s.id);
      if (!c || c.peer.isClosed) {
        if (s.config.enabled && s.id !== localServerId()) away.push(s.name);
        continue;
      }
      for (const r of await retireCoreKeysOn(s.id, c.peer))
        ctx.update.push({
          stage: s.name,
          command: 'retire old core key',
          stdout: r.ok ? r.text : '',
          stderr: r.ok ? '' : r.text,
          success: r.ok,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
    }
    if (away.length) {
      ctx.update.push({
        stage: 'Not connected',
        command: '',
        stdout: '',
        stderr: `${away.join(', ')}: not connected, so ${away.length === 1 ? 'it trusts' : 'they trust'} only the old key ${fingerprint(old)}. Give ${away.length === 1 ? 'its agent' : 'their agents'} the new key (VIGIL_CORE_PUBLIC_KEYS) to connect again.`,
        success: false,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
    }
  });
}

const secretNames = new Map<string, { at: number; names: string[] }>();
/**
 * The names of a server's agent-local secrets (VIGIL_SECRET_* in the agent's environment; never their values),
 * cached a few seconds. An agent that is not connected, or too old to answer, has none.
 */
export async function agentSecretNames(server_id: string): Promise<string[]> {
  const c = secretNames.get(server_id);
  if (c && Date.now() - c.at < 5_000) return c.names;
  if (!isConnected(server_id)) return [];
  const names = await agent(server_id)
    .call('secrets.list', {}, { timeout: 10_000 })
    .then((xs) => (Array.isArray(xs) ? xs.filter((x): x is string => typeof x === 'string') : []))
    .catch(() => [] as string[]);
  secretNames.set(server_id, { at: Date.now(), names });
  return names;
}
