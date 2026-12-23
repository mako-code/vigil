/**
 * Upgrading Vigil itself from the app: agents and Core.
 *
 * Where versions come from (the release channel): the registry the release images are published to, read by Core and
 * nothing else. By default ghcr.io/mako-code/vigil-core and …/vigil-agent (VIGIL_UPDATE_REGISTRY moves both;
 * VIGIL_UPDATE_CORE_IMAGE and VIGIL_UPDATE_AGENT_IMAGE name each). Only full versions count (1.2.3; pre-releases when an
 * admin chooses them); Core reads them once a day (VIGIL_UPDATE_CHECK=false stops that) and when an admin presses
 * Check now. It never asks anywhere else.
 *
 * An upgrade: Core picks the version, reads its index digest from the registry and checks the cosign signature there
 * against the project's key (cosign.pub, bundled; VIGIL_UPDATE_KEY for another) before anything is pulled. An unsigned
 * image is refused unless an admin allowed unsigned images; a signature that does not verify is always refused. The
 * agent pulls that digest and starts a helper container (agent/internal/upgrade/helper.go) from its own image, which swaps
 * the agent's container for one on the new image with the same configuration, waits for it to connect to Core with the
 * same key (the handshake proves it), and removes the old one; or, when it does not connect in time, rolls back to the
 * old container, kept stopped until then. Core's own upgrade is the same dance after a backup of its database, its
 * helper also copying the database aside, and the Core that comes up (new, or old after a rollback) finishes the run.
 *
 * Who: Manage on a server upgrades its agent (several: Manage on each); Core only an admin. Limited API keys are refused
 * by the key rules (an agent upgrade needs Manage, which a View and operate key never has; Core needs an admin). An upgrade
 * across a major version needs `confirm_major`, which the app asks for naming the Upgrade guide; a server with
 * maintenance windows is upgraded only inside one, unless `anyway`.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentUpgradeResult } from '../openapi-results.ts';
import type { Resource, UpgradeChannel, UpgradeHow, User } from '@vigil/shared';
import { anyInMaintenance, crossesMajor, isNewer, majorLine, newestVersion, parseVersion, splitImageRef } from '@vigil/shared';
import { checkSignature, keyHint } from '@vigil/shared/node/cosign';
import { execute, read, startExecution, write, type ExecuteContext } from '../api.ts';
import { agent, connectionSummary, coreHostServer, localServerId, redial } from '../agents.ts';
import { core } from '../core.ts';
import { upgradeTimeoutS } from '../config.ts';
import { can, require_, requireAdmin } from '../permissions.ts';
import { allResources, findResource } from '../resources.ts';
import { recordWrite, UpdateLog } from '../updates.ts';
import { HttpError } from '../users.ts';
import { audit } from '../audit.ts';
import { channelErrorCode } from '@vigil/shared';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { registryTrust, repositoryReader } from '../registry.ts';

const env = (k: string) => process.env[`VIGIL_${k}`]?.trim() || undefined;
const DAY = 24 * 3600_000;
const RELEASE_NOTES = '/docs/prologue/release-notes';
const UPGRADE_GUIDE = '/docs/prologue/upgrade';
const UPGRADING_PAGE = '/docs/operations/upgrading';

// ------------------------------------------------------------------ the channel's configuration
export function channelConfig() {
  const registry = (env('UPDATE_REGISTRY') ?? 'ghcr.io/mako-code').replace(/^https?:\/\//, '').replace(/(?<!\/)\/+$/, '');
  const pullRegistry = (env('UPDATE_PULL_REGISTRY') ?? registry).replace(/^https?:\/\//, '').replace(/(?<!\/)\/+$/, '');
  const core_image = env('UPDATE_CORE_IMAGE') ?? `${registry}/vigil-core`;
  const agent_image = env('UPDATE_AGENT_IMAGE') ?? `${registry}/vigil-agent`;
  // the hosts pull the same repositories, by another name when VIGIL_UPDATE_PULL_REGISTRY gives one (a mirror)
  const pullName = (image: string) => (image.startsWith(`${registry}/`) ? `${pullRegistry}/${image.slice(registry.length + 1)}` : image);
  return {
    core_image,
    agent_image,
    pullName,
    auto_check: !/^(0|false|no|off)$/i.test(env('UPDATE_CHECK') ?? ''),
    timeout_s: upgradeTimeoutS(),
  };
}

/** the key release images are signed with: VIGIL_UPDATE_KEY (a file or the PEM itself), else the bundled cosign.pub */
function releaseKey(): string {
  const given = env('UPDATE_KEY');
  if (given) return given.includes('BEGIN PUBLIC KEY') ? given : readFileSync(given, 'utf8');
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [resolve(here, '../../../../cosign.pub'), '/app/cosign.pub']) if (existsSync(p)) return readFileSync(p, 'utf8');
  throw new Error('No release key: cosign.pub is not beside Core (set VIGIL_UPDATE_KEY)');
}

interface Settings {
  prereleases: boolean;
  allow_unsigned: boolean;
}
const settings = (): Settings => ({
  prereleases: false,
  allow_unsigned: false,
  ...(core.db.kvGet<Partial<Settings>>('upgrade_settings') ?? {}),
});

interface ChannelState {
  checked_at?: number;
  /** the registry's own words (English), shown as a detail */
  error?: string;
  /** why, in Vigil's own words (err.upgrades.channelUnread): the channel's registry gave no token (it may be
   * private: Vigil reads it without a login), did not answer, or something else */
  error_code?: 'private' | 'unreachable' | 'other';
  core?: { latest?: string; tags: number };
  agent?: { latest?: string; tags: number };
}
const channelState = (): ChannelState => core.db.kvGet<ChannelState>('upgrade_channel') ?? {};

/** what GetUpgradeStatus says of the channel */
function channel(): UpgradeChannel {
  const c = channelConfig();
  const s = settings();
  return {
    core_image: c.core_image,
    agent_image: c.agent_image,
    prereleases: s.prereleases,
    allow_unsigned: s.allow_unsigned,
    auto_check: c.auto_check,
    ...channelState(),
  };
}

/** the newest agent version, when it is newer than `v` */
export function agentNewer(v: string | undefined): string | undefined {
  const latest = channelState().agent?.latest;
  return latest && isNewer(latest, v) ? latest : undefined;
}

/**
 * An admin's registry may be private and plain http: the channel's hosts are trusted as VIGIL_REGISTRY_ALLOW's are, but
 * only a host the admin named (VIGIL_UPDATE_REGISTRY, VIGIL_UPDATE_CORE_IMAGE, VIGIL_UPDATE_AGENT_IMAGE). The
 * default ghcr.io is never listed, so it is asked over https only, at a public address, for the channel and for
 * every update rule that reads its tags.
 */
export function trustChannel() {
  const c = channelConfig();
  const named = [
    env('UPDATE_REGISTRY') ? c.core_image : '',
    env('UPDATE_REGISTRY') ? c.agent_image : '',
    env('UPDATE_CORE_IMAGE') ?? '',
    env('UPDATE_AGENT_IMAGE') ?? '',
  ];
  for (const image of named.filter(Boolean)) {
    const host = splitImageRef(image)?.domain;
    if (host && host !== 'docker.io' && !registryTrust.allow.includes(host.toLowerCase()))
      registryTrust.allow = [...registryTrust.allow, host.toLowerCase()];
  }
}

/** Read the channel now: each repository's tags, the newest version in each. */
async function checkChannel(): Promise<ChannelState> {
  trustChannel();
  const c = channelConfig();
  const s = settings();
  const out: ChannelState = { checked_at: Date.now() };
  const errors: string[] = [];
  for (const [k, image] of [
    ['core', c.core_image],
    ['agent', c.agent_image],
  ] as const) {
    try {
      const { tags } = await repositoryReader(image).tags();
      out[k] = { latest: newestVersion(tags, { prereleases: s.prereleases }), tags: tags.length };
    } catch (e) {
      const m = (e as Error).message;
      out.error_code ??= channelErrorCode(m);
      // the channel has no registry account to pick (Vigil reads it without a login): the registry's words
      // without that advice; error_code's message says what can be done
      errors.push(
        `${image}: ${m.replace(/: the repository may be private, pick its registry account$/, '').replace(/: pick the registry account in its settings$/, '')}`,
      );
    }
  }
  if (errors.length) out.error = errors.join('; ');
  core.db.kvSet('upgrade_channel', out);
  return out;
}

/**
 * A version of an image, ready to pull: its index digest read from the registry and its signature checked. Throws
 * with the reason when it may not be used.
 */
async function resolveRelease(
  kind: 'agent' | 'core',
  version: string,
  log: (line: string) => void,
): Promise<{ image: string; digest: string; pull: string; signed: boolean }> {
  trustChannel();
  const c = channelConfig();
  const image = kind === 'core' ? c.core_image : c.agent_image;
  const reg = repositoryReader(image);
  const m = await reg.manifest(version);
  if (!m) throw new Error(`${image} has no version ${version}`);
  log(`${image}:${version} is ${m.digest}`);
  const key = releaseKey();
  const sig = await checkSignature(
    { referrers: reg.referrers, blob: reg.blob, manifest: async (r) => (await reg.manifest(r))?.body },
    m.digest,
    key,
  );
  if (sig.ok) log(`Signature checked: ${sig.detail} (key ${keyHint(key).slice(0, 12)}…)`);
  else if (sig.signed)
    throw new Error(`The signature of ${image}:${version} does not verify with Vigil's release key: ${sig.detail}. Nothing was pulled.`);
  else if (!settings().allow_unsigned)
    throw new Error(
      `${image}:${version} is not signed (${sig.detail}). Nothing was pulled. An admin can allow unsigned images in Settings › Core.`,
    );
  else log(`${image}:${version} is not signed; an admin allows unsigned images, so it is used`);
  return { image, digest: m.digest, pull: `${c.pullName(image)}@${m.digest}`, signed: sig.ok };
}

/**
 * The signature names a digest, not a version, so a registry could offer an older signed release
 * under a newer version's tag. The image pulled says its own version (VIGIL_VERSION, set when the release was built and
 * covered by the signed digest); it must be the version chosen, or nothing is started.
 */
export function pulledVersionRefusal(image: string, pulled: string | undefined, want: string): string | undefined {
  const a = parseVersion(pulled);
  const b = parseVersion(want);
  if (a && b && a.raw === b.raw) return undefined;
  return `${image} says it is ${pulled ? `version ${pulled}` : 'no version'}, not ${want}: a registry offered another release under this version's tag. Nothing was started.`;
}

/** the servers whose agent is being upgraded now (one upgrade at a time on a server) */
const upgrading = new Set<string>();
const busyRefusal = (s: Resource<'Server'>) =>
  upgrading.has(s.id) ? `${s.name}'s agent is being upgraded already: wait for that run to end` : undefined;

// ------------------------------------------------------------------ how each runs
const howCache = new Map<string, { at: number; how: UpgradeHow }>();
/** How a server's agent runs (cached a minute): the embedded one upgrades with Core */
async function agentHow(s: Resource<'Server'>, fresh = false): Promise<UpgradeHow> {
  if (s.id === localServerId())
    return { kind: 'embedded', code: 'embedded', reason: "This server's agent runs inside Core: it upgrades with Core" };
  const hit = howCache.get(s.id);
  if (hit && !fresh && Date.now() - hit.at < 60_000) return hit.how;
  const how = await agent(s.id).call('upgrade.how', { kind: 'agent' }, { timeout: 15_000 });
  howCache.set(s.id, { at: Date.now(), how });
  return how;
}
let coreHowNow: UpgradeHow = { kind: 'other', code: 'unknown', reason: 'Not known yet' };
async function coreHow(): Promise<UpgradeHow> {
  const host = coreHostServer();
  if (!host)
    return (coreHowNow = {
      kind: 'other',
      code: 'no-agent',
      reason: 'Core runs no agent of its own (VIGIL_LOCAL_AGENT is off), so it cannot see the container it runs in',
    });
  try {
    coreHowNow = await agent(host.id).call('upgrade.how', { kind: 'core' }, { timeout: 15_000 });
  } catch (e) {
    coreHowNow = { kind: 'other', reason: (e as Error).message };
  }
  return coreHowNow;
}

// ------------------------------------------------------------------ rules before a run
const enabledWindows = (s: Resource<'Server'>) => (s.config.maintenance_windows ?? []).filter((w) => w.enabled);
/** a server with maintenance windows is upgraded inside one, unless `anyway` */
function windowRefusal(s: Resource<'Server'>, anyway?: boolean): string | undefined {
  const ws = enabledWindows(s);
  if (!ws.length || anyway || anyInMaintenance(ws, new Date(), core.config.timezone)) return undefined;
  return `${s.name} is outside its maintenance windows: upgrade it in one, or now anyway`;
}
function majorRefusal(what: string, from: string | undefined, to: string, confirmed?: boolean): string | undefined {
  if (confirmed || !from || !parseVersion(from)) return undefined;
  if (!crossesMajor(from, to)) return undefined;
  return `Going from ${from} to ${to} crosses a major version (${majorLine(from)} to ${majorLine(to)}): read the Upgrade guide (${UPGRADE_GUIDE}) and confirm to upgrade ${what}`;
}
const targetVersion = (kind: 'agent' | 'core', given?: unknown) => {
  if (typeof given === 'string' && given.trim()) {
    if (!parseVersion(given)) throw new HttpError(400, { code: 'err.upgrades.givenIsNotAVersionLike', params: { given } });
    return given.trim();
  }
  const latest = channelState()[kind]?.latest;
  if (!latest)
    throw new HttpError(409, { code: 'err.upgrades.noVVersionIsKnownYet', params: { kind, error: channelState().error || 'none' } });
  return latest;
};

// ------------------------------------------------------------------ one agent
interface AgentRun {
  version?: string;
  anyway?: boolean;
  confirm_major?: boolean;
  timeout_s?: number;
}
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), res()), { once: true });
  });

async function upgradeAgentOn(s: Resource<'Server'>, p: AgentRun, ctx: ExecuteContext): Promise<'upgraded' | 'current'> {
  const busy = busyRefusal(s);
  if (busy) throw new Error(busy);
  upgrading.add(s.id);
  try {
    return await upgradeAgentRun(s, p, ctx);
  } finally {
    upgrading.delete(s.id);
  }
}
async function upgradeAgentRun(s: Resource<'Server'>, p: AgentRun, ctx: ExecuteContext): Promise<'upgraded' | 'current'> {
  const u = ctx.update;
  const from = connectionSummary(s.id).version;
  const to = targetVersion('agent', p.version);
  // the channel may have moved since the call was checked: a major version still needs its confirmation
  const major = majorRefusal(`${s.name}'s agent`, from, to, p.confirm_major);
  if (major) throw new Error(major);
  u.stage(`${s.name}: the version`, '');
  u.out(`${s.name}'s agent runs ${from ?? 'an unknown version'}; the channel's is ${to}`);
  if (from && !isNewer(to, from)) {
    u.out(`Nothing to do: ${s.name} already runs ${from}`);
    u.end(true);
    return 'current';
  }
  const how = await agentHow(s, true);
  if (how.kind !== 'container') throw new Error(`${s.name} cannot be upgraded from here: ${how.reason}. ${HAND_AGENT}`);
  u.out(`It runs in the container ${how.container} (${how.image})`);
  u.end(true);

  u.stage(`${s.name}: the image and its signature`, '');
  const rel = await resolveRelease('agent', to, (l) => u.out(l));
  u.end(true);

  u.stage(`${s.name}: pull ${rel.pull}`, `docker pull ${rel.pull}`);
  const pulled = await agent(s.id).call(
    'upgrade.pull',
    { image: rel.pull, kind: 'agent' },
    { onEvent: u.onStream, timeout: 0, signal: ctx.signal },
  );
  u.out(`Pulled ${pulled.id.slice(0, 19)}${pulled.version ? `, version ${pulled.version}` : ''}`);
  const wrong = pulledVersionRefusal(rel.pull, pulled.version, to);
  if (wrong) {
    u.err(wrong);
    u.end(false);
    throw new Error(wrong);
  }
  u.end(true);

  const timeout_s = Math.min(Math.max(Number(p.timeout_s) || channelConfig().timeout_s, 10), 900);
  u.stage(`${s.name}: swap the container`, `${how.container} → ${rel.pull}`);
  const started = Date.now();
  const st = await agent(s.id).call('upgrade.start', { image: rel.pull, version: to, from, kind: 'agent', timeout_s }, { timeout: 60_000 });
  u.out(
    `The helper ${st.helper} stops ${st.container}, keeps it stopped, starts the new one and waits up to ${timeout_s} s for it to connect`,
  );

  // the new agent (or, after a rollback, the old one) connects with the server's pinned key: the handshake proves it
  const deadline = started + (timeout_s + 60) * 1000;
  let back: 'new' | 'old' | undefined;
  while (Date.now() < deadline && !ctx.signal.aborted) {
    const c = connectionSummary(s.id);
    if (c.connected && (c.since ?? 0) > started + 500) {
      if (c.version === to) back = 'new';
      else if (c.version === from) back = 'old';
      if (back) break;
    }
    if (!c.connected) redial(s.id);
    await sleep(1000, ctx.signal);
  }
  if (!back) {
    u.err(
      `Neither the new agent nor the old one connected within ${timeout_s + 60} s. The helper ${st.helper} on ${s.name} holds what happened (docker logs ${st.helper}).`,
    );
    u.end(false);
    throw new Error(`${s.name}'s agent did not come back`);
  }
  u.out(back === 'new' ? `The new agent ${to} connected with ${s.name}'s key` : `The old agent ${from} connected again`);
  // the helper's own account, then it goes
  let fin: Awaited<ReturnType<typeof finishHelper>> | undefined;
  for (let i = 0; i < 40 && !ctx.signal.aborted; i++) {
    // not finished, or not answering yet: asked again
    fin = await finishHelper(s.id, st.helper).catch(() => undefined);
    if (fin?.done) break;
    await sleep(1500, ctx.signal);
  }
  if (fin?.log) u.out(fin.log.trim());
  howCache.delete(s.id);
  if (back === 'new' && fin?.result?.ok !== false) {
    u.end(true);
    return 'upgraded';
  }
  u.end(false);
  throw new Error(
    `${s.name} was not upgraded${fin?.result?.rolled_back ? `; it was rolled back to ${from}` : ''}: ${fin?.result?.why ?? 'the old agent came back'}`,
  );
}
const finishHelper = (server: string, helper: string) => agent(server).call('upgrade.finish', { helper }, { timeout: 30_000 });

const HAND_AGENT =
  'To upgrade it by hand: pull ghcr.io/mako-code/vigil-agent at the new version and start it again with the same settings and the same keys folder (/etc/vigil); see Upgrading Vigil in the documentation';

// ------------------------------------------------------------------ Core
interface CoreUpgradeMark {
  run_id: string;
  from: string;
  to: string;
  helper: string;
  server: string;
  started_at: number;
  timeout_s: number;
  /** the image it went to, as the hosts pull it (by digest) */
  image?: string;
}
const CORE_MARK = 'core_upgrade';
/** the newest version Core was upgraded to from the app, and the image line that runs it */
const CORE_UPGRADED = 'core_upgraded';
interface CoreUpgraded {
  from: string;
  to: string;
  image?: string;
  at: number;
}

/** At boot, before interrupted runs are closed: the run of a Core upgrade this Core finishes. */
export function pendingCoreUpgrade(): string[] {
  const m = core.db.kvGet<CoreUpgradeMark | null>(CORE_MARK);
  return m?.run_id ? [m.run_id] : [];
}

/** Once the local agent is up: finish the run of a Core upgrade, with the helper's account and this Core's version. */
export async function finishCoreUpgrade() {
  const m = core.db.kvGet<CoreUpgradeMark | null>(CORE_MARK);
  if (!m?.run_id) return;
  const u = UpdateLog.reopen(m.run_id);
  core.db.kvSet(CORE_MARK, null);
  if (!u) return;
  const mine = core.config.version;
  u.stage('Core started again', '');
  u.out(`This Core runs ${mine}`);
  let fin: Awaited<ReturnType<typeof finishHelper>> | undefined;
  const deadline = Date.now() + (m.timeout_s + 120) * 1000;
  while (Date.now() < deadline) {
    // not finished, or not answering yet: asked again
    fin = await finishHelper(m.server, m.helper).catch(() => undefined);
    if (fin?.done) break;
    await sleep(2000);
  }
  if (fin?.log) u.out(fin.log.trim());
  rmSync(join(core.config.data_dir, 'upgrade', 'result.json'), { force: true });
  // the database copy the helper made is never left behind, however the helper ended
  rmSync(join(core.config.data_dir, 'upgrade', 'before'), { recursive: true, force: true });
  const ok = mine === m.to && fin?.result?.ok !== false && !!fin?.done;
  if (ok) {
    const prev = core.db.kvGet<CoreUpgraded | null>(CORE_UPGRADED);
    if (!prev || !isNewer(prev.to, m.to))
      core.db.kvSet(CORE_UPGRADED, { from: m.from, to: m.to, image: m.image, at: Date.now() } satisfies CoreUpgraded);
    // how Core runs is a fact for the note, not needed for it
    const how = await coreHow().catch(() => undefined);
    const advice = how ? composeAdvice(how, mine) : undefined;
    if (advice?.after) u.out(advice.after.text);
  }
  u.end(ok);
  if (ok) u.finish(true);
  else
    u.fail(
      new Error(
        mine === m.from
          ? `Core was rolled back to ${m.from}: ${fin?.result?.why ?? 'the new Core did not come up'}`
          : (fin?.result?.why ?? `The upgrade helper ${m.helper} did not say how it ended`),
      ),
    );
}

/** the commands that upgrade a Core run from a checkout (Settings › Core shows them; Upgrading Vigil lists the same) */
export const HAND_CORE_COMMANDS = ['git pull', 'npm ci', 'npm run agent:go', 'npm run build -w web', 'npm run docs:build'];
const HAND_CORE = [
  'Core runs from a checkout here, not in a container from the vigil-core image, so it is upgraded by hand:',
  ...HAND_CORE_COMMANDS.map((c) => `  ${c}`),
  'then restart Core. Back up first (Settings › Backups), and read the Upgrade guide for the versions in between.',
].join('\n');

/** Core goes forward only (a version it runs, or an older one, is refused) */
function coreTargetRefusal(from: string, to: string): string | undefined {
  if (!parseVersion(from) || isNewer(to, from)) return undefined;
  return to === from || parseVersion(to)?.raw === parseVersion(from)?.raw
    ? `Core already runs ${from}`
    : `Core runs ${from}: going back to ${to} is not an upgrade (restore a backup made by ${to} instead; see Upgrading Vigil)`;
}

/**
 * Core run by `docker compose`: its file still names the old image after an upgrade from the app. A plain
 * `docker compose up` leaves the container alone (it carries compose's labels, so compose sees no change), but whenever
 * compose makes it again (`AGAIN`) the old version comes back. What to change, before an upgrade (`to` given) and after one
 * (the container the helper made carries the version it replaced).
 */
const AGAIN = 'the next time compose makes the container again (after a change to the file, a down and up, or with --force-recreate)';
export function composeAdvice(how: UpgradeHow, version: string, to?: string) {
  if (how.kind !== 'container' || !how.compose) return undefined;
  const c = how.compose;
  const file = c.files[0] ?? `the compose file of the project ${c.project}`;
  const where = `${file}${c.files.length > 1 ? ` (with ${c.files.slice(1).join(', ')})` : ''}, service ${c.service}`;
  const name = channelConfig().pullName(channelConfig().core_image);
  const out: {
    file: string;
    service: string;
    project: string;
    files: string[];
    before?: { line: string; text: string };
    after?: { line: string; tag_line: string; from: string; text: string };
  } = { file, service: c.service, project: c.project, files: c.files };
  if (to) {
    const line = `image: ${name}:${to}`;
    out.before = {
      line,
      text: `Core runs from ${where}; after the upgrade, change its image line to ${name}@<digest> (Settings › Core shows it then) or the new tag (the line below), or ${version} comes back ${AGAIN}.`,
    };
  }
  const from = how.upgraded_from;
  if (from && how.image && /@sha256:[0-9a-f]{64}$/.test(how.image)) {
    const line = `image: ${how.image}`;
    const tag_line = `image: ${name}:${version}`;
    out.after = {
      line,
      tag_line,
      from,
      text: `Core runs from ${where}, and was upgraded from ${from} to ${version} here; change its image line to the one below (or the new tag, ${tag_line}), or ${from} comes back ${AGAIN}.`,
    };
  }
  return out;
}

/**
 * At start: a Core older than the newest it was upgraded to from the app was started again from an old image (most
 * often `docker compose up` with a file that still names it). One alert, open until Core runs that version again.
 */
export function checkCoreDowngrade() {
  const up = core.db.kvGet<CoreUpgraded | null>(CORE_UPGRADED);
  const mine = core.config.version;
  if (!up?.to || !parseVersion(mine)) return;
  if (isNewer(up.to, mine)) {
    const line = up.image ? `image: ${up.image}` : `image: ${channelConfig().pullName(channelConfig().core_image)}:${up.to}`;
    raiseAlert({ type: 'System', id: '' }, 'CoreDowngraded', 'Warning', {
      running: mine,
      upgraded_to: up.to,
      line,
      fix: `Core runs ${mine}, but it was upgraded to ${up.to} before: an older image was started again, often by docker compose up with a file that still names it. Change the image line of Core's compose file to ${line} and run docker compose up -d, or upgrade Core again in Settings › Core.`,
      fix_said: { code: 'alert.coreDowngradedFix', params: { mine, to: up.to, line } },
    });
  } else resolveAlert({ type: 'System', id: '' }, 'CoreDowngraded');
}

// ------------------------------------------------------------------ the calls
function serverFor(ref: unknown, _user: User): Resource<'Server'> {
  const s = findResource('Server', String(ref ?? ''));
  if (!s) throw new HttpError(404, { code: 'err.upgrades.noServerNamedRef', params: { ref: String(ref ?? '(none given)') } });
  return s;
}

export function registerUpgrades() {
  trustChannel();

  read(
    'GetUpgradeStatus',
    async (_p, ctx) => {
      const how = ctx.user.admin || ctx.user.super_admin ? await coreHow() : coreHowNow;
      const v = core.config.version;
      const latest = channelState().core?.latest;
      return {
        channel: channel(),
        core: {
          version: v,
          how,
          newer: latest && isNewer(latest, v) ? latest : undefined,
          crosses_major: !!latest && isNewer(latest, v) && crossesMajor(v, latest),
          by_hand: how.kind === 'container' ? undefined : HAND_CORE,
          by_hand_commands: how.kind === 'container' ? undefined : HAND_CORE_COMMANDS,
          compose: composeAdvice(how, v, latest && isNewer(latest, v) ? latest : undefined),
        },
        key: (() => {
          try {
            return { hint: keyHint(releaseKey()) };
          } catch (e) {
            return { error: (e as Error).message };
          }
        })(),
        release_notes: RELEASE_NOTES,
        upgrade_guide: UPGRADE_GUIDE,
        upgrading: UPGRADING_PAGE,
      };
    },
    {
      summary:
        "Vigil's release channel (the newest Core and agent, when it was read), this Core's version, how it runs and whether it can be upgraded from the app, the release key's hint",
    },
  );

  /** One server's agent: its version, the newest, how it runs (and so whether the app can upgrade it), its windows. */
  read(
    'GetAgentUpgrade',
    async (p: { server: string }, ctx): Promise<AgentUpgradeResult> => {
      const s = serverFor(p.server, ctx.user);
      require_(ctx.user, { type: 'Server', id: s.id }, 'View');
      const conn = connectionSummary(s.id);
      const version = conn.version ?? (s.info as { version?: string }).version;
      const newer = agentNewer(version);
      let how: UpgradeHow;
      try {
        how =
          conn.connected || s.id === localServerId()
            ? await agentHow(s)
            : { kind: 'other', code: 'not-connected', name: s.name, reason: `${s.name} is not connected` };
      } catch (e) {
        how = { kind: 'other', reason: (e as Error).message };
      }
      const ws = enabledWindows(s);
      return {
        server: s.id,
        version,
        newer,
        crosses_major: !!newer && !!version && crossesMajor(version, newer),
        how,
        by_hand: how.kind === 'other' ? HAND_AGENT : undefined,
        windows: ws.length,
        in_window: ws.length ? anyInMaintenance(ws, new Date(), core.config.timezone) : undefined,
        may: can(ctx.user, { type: 'Server', id: s.id }, 'Manage'),
      };
    },
    {
      summary:
        "One server's agent: its version, the newest in the release channel, how it runs (a container the app can upgrade, the one inside Core, or by hand), its maintenance windows, and whether the caller may upgrade it",
      params: { server: 'id or name' },
    },
  );

  write(
    'UpdateUpgradeSettings',
    (p: Partial<Settings>, ctx) => {
      requireAdmin(ctx.user);
      const cur = settings();
      const next: Settings = {
        prereleases: typeof p.prereleases === 'boolean' ? p.prereleases : cur.prereleases,
        allow_unsigned: typeof p.allow_unsigned === 'boolean' ? p.allow_unsigned : cur.allow_unsigned,
      };
      core.db.kvSet('upgrade_settings', next);
      const said = [
        next.prereleases !== cur.prereleases ? (next.prereleases ? 'pre-releases are offered' : 'pre-releases are not offered') : '',
        next.allow_unsigned !== cur.allow_unsigned
          ? next.allow_unsigned
            ? 'unsigned images are allowed'
            : 'unsigned images are refused'
          : '',
      ].filter(Boolean);
      if (!said.length) return channel();
      const run = recordWrite('UpdateUpgradeSettings', { type: 'System', id: '' }, ctx.user, `Upgrades: ${said.join(', ')}`);
      // whether Core takes an image nobody signed is a security setting (audit-map.ts AUDIT_DIRECT); pre-releases are not
      if (next.allow_unsigned !== cur.allow_unsigned) {
        audit({
          action: 'policy.changed',
          actor: ctx.user,
          target: { type: 'System', id: 'upgrade_settings', name: 'Upgrade settings' },
          details: {
            operation: 'UpdateUpgradeSettings',
            policy: 'upgrades',
            changes: ['allow_unsigned'],
            from: String(cur.allow_unsigned),
            to: String(next.allow_unsigned),
          },
          run_id: run.id,
        });
      }
      return channel();
    },
    {
      summary:
        'Admins: whether pre-releases count as the newest version, and whether unsigned release images are allowed (a signature that does not verify is always refused)',
      params: { prereleases: 'boolean', allow_unsigned: 'boolean' },
    },
  );

  execute('CheckForUpgrades', async (_p, ctx) => {
    ctx.update.stage('Read the release channel', '');
    const c = channelConfig();
    ctx.update.out(`Reading ${c.core_image} and ${c.agent_image}`);
    const st = await checkChannel();
    if (st.core) ctx.update.out(`Core: ${st.core.latest ?? 'no version'} is the newest (this Core runs ${core.config.version})`);
    if (st.agent) ctx.update.out(`Agents: ${st.agent.latest ?? 'no version'} is the newest`);
    if (st.error) ctx.update.err(st.error);
    ctx.update.end(!st.error);
    if (st.error && !st.core && !st.agent)
      throw new HttpError(502, { code: 'err.upgrades.channelUnread', params: { why: st.error_code ?? 'other', detail: st.error } });
  });

  execute(
    'UpgradeAgent',
    async (p: AgentRun & { server: string }, ctx) => {
      const s = serverFor(p.server, ctx.user);
      await upgradeAgentOn(s, p, ctx);
    },
    {
      check: (p: AgentRun & { server: string }, ctx) => {
        const s = serverFor(p.server, ctx.user);
        if (s.id === localServerId()) throw new HttpError(409, { code: 'err.upgrades.nameSAgentRunsInsideCore', params: { name: s.name } });
        if (!connectionSummary(s.id).connected)
          throw new HttpError(409, { code: 'err.upgrades.nameIsNotConnected', params: { name: s.name } });
        const busy = busyRefusal(s);
        if (busy) throw new HttpError(409, busy);
        const w = windowRefusal(s, p.anyway);
        if (w) throw new HttpError(409, w);
        const to = targetVersion('agent', p.version);
        const m = majorRefusal(`${s.name}'s agent`, connectionSummary(s.id).version, to, p.confirm_major);
        if (m) throw new HttpError(409, m);
      },
    },
  );

  execute(
    'UpgradeAgents',
    async (p: AgentRun & { servers?: string[]; pause_s?: number }, ctx) => {
      const list = batchServers(p, ctx.user);
      const pause = Math.min(Math.max(Number(p.pause_s ?? 10), 0), 600);
      ctx.update.stage('Plan', '');
      ctx.update.out(
        list.length
          ? `One at a time, ${pause} s apart, stopping at the first that fails: ${list.map((s) => s.name).join(', ')}`
          : 'No agent here is behind the channel',
      );
      ctx.update.end(true);
      let done = 0;
      for (const [i, s] of list.entries()) {
        if (ctx.signal.aborted) return;
        const w = windowRefusal(s, p.anyway);
        if (w) {
          ctx.update.stage(`${s.name}: skipped`, '');
          ctx.update.out(w);
          ctx.update.end(true);
          continue;
        }
        const r = await upgradeAgentOn(s, { ...p, version: undefined }, ctx);
        if (r === 'upgraded') done++;
        if (i < list.length - 1 && pause) await sleep(pause * 1000, ctx.signal);
      }
      ctx.update.stage('Done', '');
      ctx.update.out(`${done} of ${list.length} upgraded`);
      ctx.update.end(true);
    },
    {
      check: (p: AgentRun & { servers?: string[] }, ctx) => {
        const list = batchServers(p, ctx.user);
        for (const s of list) require_(ctx.user, { type: 'Server', id: s.id }, 'Manage');
        const to = targetVersion('agent');
        for (const s of list) {
          const m = majorRefusal('these agents', connectionSummary(s.id).version, to, p.confirm_major);
          if (m) throw new HttpError(409, m);
        }
      },
    },
  );

  execute(
    'UpgradeCore',
    async (p: { version?: string; confirm_major?: boolean; timeout_s?: number }, ctx) => {
      const u = ctx.update;
      const from = core.config.version;
      const to = targetVersion('core', p.version);
      const refused = coreTargetRefusal(from, to) ?? majorRefusal('Core', from, to, p.confirm_major);
      if (refused) throw new Error(refused);
      const how = await coreHow();
      if (how.kind !== 'container') throw new Error(how.reason ?? HAND_CORE);
      const host = coreHostServer()!;
      u.stage('The version', '');
      u.out(`Core runs ${from} in the container ${how.container} (${how.image}); the channel's is ${to}`);
      u.end(true);

      u.stage('The image and its signature', '');
      const rel = await resolveRelease('core', to, (l) => u.out(l));
      u.end(true);

      // the database first, encrypted as every backup is (Settings › Backups)
      u.stage('Back up the database', 'BackupCoreDatabase');
      const b = startExecution('BackupCoreDatabase', {}, { user: ctx.user, parent: `upgrade:${u.id}` });
      const done = await b.done;
      u.out(`${done.success ? 'Backed up' : 'The backup failed'}: /activity/${done.id}`);
      u.end(done.success);
      if (!done.success) throw new Error('The backup failed, so Core was not upgraded');

      u.stage(`Pull ${rel.pull}`, `docker pull ${rel.pull}`);
      const pulled = await agent(host.id).call(
        'upgrade.pull',
        { image: rel.pull, kind: 'core' },
        { onEvent: u.onStream, timeout: 0, signal: ctx.signal },
      );
      const wrong = pulledVersionRefusal(rel.pull, pulled.version, to);
      if (wrong) {
        u.err(wrong);
        u.end(false);
        throw new Error(wrong);
      }
      u.end(true);

      const timeout_s = Math.min(Math.max(Number(p.timeout_s) || Math.max(channelConfig().timeout_s, 180), 30), 900);
      u.stage('Swap the container', `${how.container} → ${rel.pull}`);
      const helper = `${how.container}-upgrade`;
      const mark: CoreUpgradeMark = { run_id: u.id, from, to, helper, server: host.id, started_at: Date.now(), timeout_s, image: rel.pull };
      const advice = composeAdvice(how, from, to);
      if (advice?.before) u.out(advice.before.text);
      core.db.kvSet(CORE_MARK, mark);
      u.out(
        `The helper ${helper} stops this Core, keeps its container stopped, copies the database aside, starts Core ${to} on the same data and waits up to ${timeout_s} s for its health check; the Core that comes up finishes this run.`,
      );
      u.flush();
      try {
        await agent(host.id).call('upgrade.start', { image: rel.pull, version: to, from, kind: 'core', timeout_s }, { timeout: 60_000 });
      } catch (e) {
        core.db.kvSet(CORE_MARK, null);
        throw e;
      }
      u.flush();
      // this Core is stopped by the helper; should the helper end first, its account is the answer
      for (;;) {
        await sleep(3000, ctx.signal);
        if (ctx.signal.aborted) return;
        // not finished, or not answering yet: asked again
        const fin = await finishHelper(host.id, helper).catch(() => undefined);
        if (fin?.done) {
          core.db.kvSet(CORE_MARK, null);
          if (fin.log) u.out(fin.log.trim());
          u.end(false);
          throw new Error(fin.result?.why ?? 'The upgrade helper ended before it stopped Core');
        }
      }
    },
    {
      check: (p: { version?: string; confirm_major?: boolean }, ctx) => {
        requireAdmin(ctx.user);
        if (coreHowNow.kind !== 'container')
          throw new HttpError(
            409,
            coreHowNow.kind === 'other' && /checkout|not run in a container/i.test(coreHowNow.reason ?? '')
              ? HAND_CORE
              : `Core cannot be upgraded from here: ${coreHowNow.reason}. ${HAND_CORE}`,
          );
        if (core.db.kvGet<CoreUpgradeMark | null>(CORE_MARK)) throw new HttpError(409, { code: 'err.upgrades.anUpgradeOfCoreIsAlready' });
        const to = targetVersion('core', p.version);
        const m = coreTargetRefusal(core.config.version, to) ?? majorRefusal('Core', core.config.version, to, p.confirm_major);
        if (m) throw new HttpError(409, m);
      },
    },
  );
}

/** the servers an UpgradeAgents run takes: those named, else every agent behind the channel the app can upgrade */
function batchServers(p: { servers?: string[] }, user: User): Resource<'Server'>[] {
  if (Array.isArray(p.servers) && p.servers.length) {
    return p.servers.map((r) => {
      const s = serverFor(r, user);
      if (s.id === localServerId()) throw new HttpError(409, { code: 'err.upgrades.nameSAgentRunsInsideCore2', params: { name: s.name } });
      return s;
    });
  }
  return allResources('Server').filter(
    (s) =>
      s.config.enabled &&
      s.id !== localServerId() &&
      connectionSummary(s.id).connected &&
      !!agentNewer(connectionSummary(s.id).version) &&
      can(user, { type: 'Server', id: s.id }, 'Manage'),
  );
}

/** the daily check (VIGIL_UPDATE_CHECK=false turns it off), and what Core knows of how it runs */
export function startUpgradeChecks() {
  void coreHow();
  if (!channelConfig().auto_check) return;
  const due = () => {
    const last = channelState().checked_at ?? 0;
    // the channel records its own error (Settings › Core shows it)
    if (Date.now() - last >= DAY) void checkChannel().catch(() => {});
  };
  // a while after start (Core has settled), then every hour asks whether a day has passed
  setTimeout(due, 5 * 60_000).unref();
  setInterval(due, 3600_000).unref();
}
