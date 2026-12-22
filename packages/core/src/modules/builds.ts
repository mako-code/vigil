/**
 * Builds: RunBuild where the build runs (its Runs on: a server, a build machine of Settings › Build machines, or Core's own
 * host; build-machines.ts leases it), a clone or a Dockerfile written here, pre-build, docker build with args, secrets
 * and labels, the tags (latest / version / major.minor / major / commit / custom), a push to every image registry,
 * versions that count up, BuildInfo, a redeploy after the build, the Dockerfile read from (and committed to) its
 * repository, versions and monthly stats. One build by `build`, or several by `builds` or `pattern`.
 */
import { createHash } from 'node:crypto';
import type { BuildInfo, BuildSpec, BuildState, CommandSpec, GitSource, Log, Resource, ResourceType, User, Version } from '@vigil/shared';
import { hasSecretRef, parseEnv, replaceSecretRefs, slugify, versionIsNone, versionString } from '@vigil/shared';
import { ApprovalPending, busyFor, cancelRunning, execute, manyOrOne, read, startExecution, write, type ExecuteContext } from '../api.ts';
import { agent, coreHostServer, isConnected } from '../agents.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { json } from '../db.ts';
import { isAdmin, readableIds, require_ } from '../permissions.ts';
import {
  allResources,
  checkKeySave,
  defineResourceType,
  findResource,
  attachStillHolds,
  getResource,
  hooksFor,
  noteSave,
  onSave,
  runnerFor,
  stateOf,
  updateConfig,
  updateInfo,
} from '../resources.ts';
import { ADMIN_PEER, commitMessage, gitSource, Interpolator, registryAuth, scopeOf, withheldNote, type TokenTo } from '../secrets.ts';
import { recordWrite } from '../updates.ts';
import { sanitize } from './resources-api.ts';
import { checkRunsOn, leaseFor, setUpByAdmin, type BuildLease } from './build-machines.ts';
import { applyRef, checkRef, noteOnUpdate, sayRef, type DeployRef } from './deploy-safety.ts';
import { HttpError } from '../users.ts';
import { queueAfter } from '../work-queue.ts';

type Build = Resource<'Build'>;

// ------------------------------------------------------------------ small shared pieces
/** Words of an argument as a shell would split them (quotes kept together, not passed on). */
export function splitWords(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  let any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur || any) out.push(cur);
      cur = '';
      any = false;
    } else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

const note = (stage: string, text: string, success = true): Log => ({
  stage,
  command: '',
  stdout: success ? text : '',
  stderr: success ? '' : text,
  success,
  start_ts: Date.now(),
  end_ts: Date.now(),
});
const allOk = (logs: Log[]) => logs.length > 0 && logs.every((l) => l.success);
const unquote = (v: string) => v.replace(/^(["'])(.*)\1$/, '$2');

/** The last finished run of these operations on a target: true (ok), false (failed), or undefined (none). */
function lastRunOk(type: ResourceType, id: string, operations: string[]): boolean | undefined {
  const row = core.db.get<{ success: number }>(
    `SELECT success FROM runs WHERE target_type = ? AND target_id = ? AND status = 'Complete' AND operation IN (${operations.map(() => '?').join(',')}) ORDER BY start_ts DESC LIMIT 1`,
    type,
    id,
    ...operations,
  );
  return row ? !!row.success : undefined;
}

// ------------------------------------------------------------------ image names and tags
const imageSafe = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, '-')
    .replace(/^[-.]+|(?<![-.])[-.]+$/g, '') || 'image';

/** registry/org/name for one registry entry; a short name when it names no account (local only). */
function fullImageName(reg: { domain: string; organization: string; account: string }, short: string) {
  // a registry's repositories are lowercase, whatever the account's name is written like (Acme-Bot signs in as itself)
  if (reg.domain && reg.organization && reg.account) return `${reg.domain}/${reg.organization.toLowerCase()}/${short}`;
  if (reg.domain && reg.account) return `${reg.domain}/${reg.account.toLowerCase()}/${short}`;
  return short;
}

function imageNames(b: Build): string[] {
  const short = imageSafe(b.config.image_name || b.name);
  if (!b.config.registries.length) return [short];
  return [...new Set(b.config.registries.map((r) => fullImageName(r, short)))];
}

export function imageTags(b: Build, version: Version, names: string[], commit?: string, additional: string[] = []): string[] {
  const c = b.config;
  const post = c.image_tag ? `-${c.image_tag}` : '';
  const tags: string[] = [];
  for (const n of names) {
    if (c.image_tag) tags.push(`${n}:${c.image_tag}`);
    if (c.tag_latest) tags.push(`${n}:latest${post}`);
    if (c.tag_version)
      tags.push(`${n}:${versionString(version)}${post}`, `${n}:${version.major}.${version.minor}${post}`, `${n}:${version.major}${post}`);
    if (c.tag_commit && commit) tags.push(`${n}:${commit}${post}`);
    for (const t of additional) tags.push(`${n}:${t}`);
  }
  // with nothing asked for, the image still gets a tag
  if (!tags.length) for (const n of names) tags.push(`${n}:latest`);
  return [...new Set(tags)];
}

const isGit = (b: Build) => !!b.config.repo;
const isUiDockerfile = (b: Build) => !b.config.files_on_host && !isGit(b);

/** The image an app of this build runs at a version (version 0.0.0 means the build's current version). */
export function buildImageOf(b: Build, version?: Version) {
  const v = version && !versionIsNone(version) ? version : b.config.version;
  const reg = b.config.registries[0];
  const short = imageSafe(b.config.image_name || b.name);
  const name = reg ? fullImageName(reg, short) : short;
  const post = b.config.image_tag ? `-${b.config.image_tag}` : '';
  const hash = (b.info as BuildInfo).built_commit;
  let tag: string;
  if (b.config.tag_version) tag = `${versionString(v)}${post}`;
  else if (isGit(b) && b.config.tag_commit && hash) tag = `${hash.slice(0, 7)}${post}`;
  else if (b.config.image_tag) tag = b.config.image_tag;
  else tag = 'latest';
  return { image: `${name}:${tag}`, version: v };
}

// ------------------------------------------------------------------ builds
/** The first of these servers that is enabled and connected. */
function connectedServer(id: string): Resource<'Server'> | undefined {
  const s = id ? findResource('Server', id) : undefined;
  return s && s.config.enabled && isConnected(s.id) ? s : undefined;
}
const buildParam = (p: { build?: string }) => getResource('Build', String(p.build ?? ''));

/** The build's git source (the GitHub App only when an admin saved it). */
function gitOf(b: Build, to: TokenTo): GitSource | undefined {
  return b.config.repo ? gitSource(b.config, { ...to, resources: [b] }) : undefined;
}

/**
 * Tokens for work where a build runs go to the server it runs on; a lease with no server is a build
 * machine, which only admins make and point. `held` collects what was kept back.
 */
const leaseTokens = (lease: BuildLease, held: string[]): TokenTo => ({
  server: lease.server_id ?? ADMIN_PEER,
  withheld: (a) => held.push(a),
});
function sayWithheld(ctx: ExecuteContext, held: string[], server: string | undefined) {
  if (held.length) ctx.update.push(note('Accounts', withheldNote(held, server)));
  held.length = 0;
}

/** Which repo and branch a checkout holds: a different one is cloned fresh (a single-branch clone cannot switch). */
const sourceKey = (g: GitSource) =>
  createHash('sha256').update(`${g.provider}|${g.https}|${g.repo}|${g.branch}`).digest('hex').slice(0, 10);

/** The agent directory a build works in. */
function buildDir(b: Build) {
  if (b.config.files_on_host) return b.config.build_path || '.';
  return `builds/${slugify(b.name)}`;
}

function buildState(b: Build): BuildState {
  if (busyFor({ type: 'Build', id: b.id }).building) return 'Building';
  const ok = lastRunOk('Build', b.id, ['RunBuild']);
  return ok === false ? 'Failed' : 'Ok';
}

defineResourceType('Build', {
  state: buildState,
  listInfo: (b) => {
    const info = b.info as BuildInfo;
    return {
      version: versionString(b.config.version),
      last_built_at: info.last_built_at,
      server_id: b.config.server_id || undefined,
      server_name: b.config.server_id ? findResource('Server', b.config.server_id)?.name : undefined,
      build_machine: b.config.build_machine || undefined,
      files_on_host: b.config.files_on_host,
      dockerfile_contents: isUiDockerfile(b),
      git_provider: b.config.git_provider,
      repo: b.config.repo,
      branch: b.config.branch,
      repo_link: b.config.repo ? `https://${b.config.git_provider || 'github.com'}/${b.config.repo}` : undefined,
      built_commit: info.built_commit,
      latest_commit: info.latest_commit,
      image: imageNames(b)[0],
      registries: b.config.registries.map((r) => r.domain),
    };
  },
  deleting: async (b) => {
    // the build's folder (and its Dockerfile's cached checkout) go with it, on the server it builds on (Core's own host
    // when it names none). Files on a host are someone's folder and stay; a build machine's folders are on a machine
    // Vigil does not keep a line to.
    if (b.config.files_on_host || b.config.build_machine) return;
    const ids = [b.config.server_id || coreHostServer()?.id];
    const dir = buildDir(b);
    // another build whose name makes the same folder keeps it
    const shared = allResources('Build').some((x) => x.id !== b.id && !x.config.files_on_host && buildDir(x) === dir);
    let cache: string | undefined;
    try {
      const git = gitOf(b, { server: ADMIN_PEER });
      if (git) cache = `${b.id}-${sourceKey(git)}`;
    } catch {
      // a build with no git source has no cache to remove
    }
    for (const id of new Set(ids.filter((x): x is string => !!x && isConnected(x)))) {
      // removed again when the next build clears the folder
      if (!shared)
        await agent(id)
          .call('files.remove', { dir })
          .catch(() => {});
      // removed again when the next build clears the cache
      if (cache)
        await agent(id)
          .call('files.remove', { dir: '.cache/builds', path: cache })
          .catch(() => {});
    }
  },
});

/**
 * A line of extra arguments as `docker build` (or an app's `docker compose`) gets them. It is split into words as written, each
 * reference held whole, and only then filled in: a value is one argument or a part of one, whatever spaces and quotes
 * it holds, and never an option of its own.
 */
export function argWords(line: string, ip: Pick<Interpolator, 'arg'>): string[] {
  const refs: string[] = [];
  const HOLD = '\u0000';
  const held = replaceSecretRefs(line.replaceAll(HOLD, ''), (_ref, whole) => `${HOLD}${refs.push(whole) - 1}${HOLD}`);
  return splitWords(held).map((w) => ip.arg(w.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => refs[Number(i)]!)));
}

/**
 * KEY=value lines (build arguments, secrets, labels) with their references filled in. A line is read first and its value
 * filled in after: a secret with a ` #` or quotes of its own is the value whole, never a comment or a quoting.
 */
function filledPairs(text: string, ip: Interpolator, where: string): { key: string; value: string }[] {
  // refused as one text: a value with a line break, whichever line names it
  ip.forLines(text, where);
  return text.split('\n').flatMap((line) => {
    const own = parseEnv(line)[0];
    if (own && !hasSecretRef(own.key)) return [{ key: own.key, value: ip.text(unquote(own.value)) }];
    // a line that is one reference: what it holds is the line
    return parseEnv(ip.text(line)).map((e) => ({ key: e.key, value: unquote(e.value) }));
  });
}

/** The agent's spec for one build, interpolated (the Interpolator remembers the secrets it used). */
function buildSpec(b: Build, ip: Interpolator, dir: string, tags: string[]): BuildSpec {
  const c = b.config;
  const cmd = (x: { path: string; command: string; shell_mode: boolean }): CommandSpec | undefined =>
    x.command.trim() ? { cwd: x.path, ...ip.forCommand(x.command, x.shell_mode) } : undefined;
  return {
    name: b.name,
    dir,
    // a Dockerfile is read line by line: a value adds no instruction of its own
    dockerfile_contents: isUiDockerfile(b) ? ip.forLines(c.dockerfile, 'a Dockerfile') : undefined,
    build_path: c.files_on_host ? '.' : c.build_path || '.',
    dockerfile_path: c.dockerfile_path || 'Dockerfile',
    tags,
    build_args: filledPairs(c.build_args, ip, "a build's arguments").map((e) => `${e.key}=${e.value}`),
    secret_args: filledPairs(c.secret_args, ip, "a build's secret arguments").map((e) => ({ id: e.key, value: e.value })),
    labels: [...filledPairs(c.labels, ip, "a build's labels").map((e) => `${e.key}=${e.value}`), `vigil.build=${b.id}`],
    extra_args: c.extra_args.flatMap((a) => argWords(a, ip)),
    use_buildx: c.use_buildx,
    push: false,
    registries: [],
    before_build: cmd(c.before_build),
    // the agent fills in its own secrets (${{ secrets.NAME }} Core left) unless the build turned interpolation off
    skip_secret_interp: c.skip_secret_interp || undefined,
  };
}

async function runBuild(b: Build, ctx: ExecuteContext, ref?: DeployRef) {
  // said at once, before anything is waited for: a push asks which ref a running build is of (webhooks.ts)
  if (ref) noteOnUpdate(ctx.update, { ref });
  const version: Version = b.config.bump_version ? { ...b.config.version, patch: b.config.version.patch + 1 } : { ...b.config.version };
  ctx.update.setVersion(version);
  const ip = new Interpolator(b.config.skip_secret_interp, [], { runner: runnerFor(b) });
  // the source is read once it is known where it goes (a token only to a server an admin set up)
  let git: GitSource | undefined;
  const redactList = () => ip.redactList(git?.token ? [git.token] : []);
  const lease = await leaseFor(b, ctx);
  // the server it runs on decides which scoped variables apply
  ip.setScope(scopeOf({ server_id: lease.server_id }));
  const held: string[] = [];
  let ok = false;
  let hash: string | undefined;
  let message: string | undefined;
  let size: number | undefined;
  try {
    git = applyRef(gitOf(b, leaseTokens(lease, held)), ref);
    sayWithheld(ctx, held, lease.server_id);
    if (git) sayRef(ctx.update, ref, 'Building');
    const dir = buildDir(b);
    if (git) {
      const mark = ctx.update.mark();
      const key = `${lease.label}:${sourceKey(git)}`;
      const reclone = (b.info as { checkout_key?: string }).checkout_key !== key;
      const g = await lease.peer.call(
        'git.ensure',
        { dir, git, reclone, redact: redactList() },
        { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
      );
      ctx.update.settle(mark, g.logs);
      if (!allOk(g.logs)) return;
      updateInfo('Build', b.id, { checkout_key: key });
      hash = g.hash;
      message = g.message;
    }
    const names = imageNames(b);
    const tags = imageTags(b, version, names, hash?.slice(0, 7));
    const spec = buildSpec(b, ip, dir, tags);
    spec.redact = redactList();
    if (ip.blocked()) throw new HttpError(403, ip.blocked()!.replace('nothing was deployed', 'nothing was built'));
    if (ip.blocked()) throw new HttpError(403, ip.blocked()!.replace('nothing was deployed', 'nothing was run'));
    if (ip.missing.size) ctx.update.push(note('Secrets', `Not defined: ${[...ip.missing].join(', ')}. They were left as written.`));
    // before_build runs before the Dockerfile is looked for (a pre-build step may write it), so Core runs it here
    if (spec.before_build) {
      const pre = spec.before_build;
      spec.before_build = undefined;
      const pm = ctx.update.mark();
      // the build's folder may not exist yet (a build written here, no repo): the agent makes it, inside its root only;
      // files on a host are the host's own folder and are never created
      const log = await lease.peer.call(
        'command.run',
        {
          cwd: joinPath(dir, pre.cwd),
          command: pre.command,
          shell_mode: pre.shell_mode,
          env: pre.env,
          own_env: pre.own_env,
          stage: 'Pre build',
          redact: spec.redact,
          skip_secret_interp: spec.skip_secret_interp,
          mkdir: !b.config.files_on_host,
        },
        { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
      );
      ctx.update.settle(pm, [log]);
      if (!log.success) return;
    }
    const mark = ctx.update.mark();
    const r = await lease.peer.call('build.run', spec, { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream });
    ctx.update.settle(mark, r.logs);
    if (!allOk(r.logs)) return;
    // the image's size where it was built, kept with this version (best effort: the build stands without it)
    if (tags[0]) {
      const img = await lease.peer.call('docker.image.inspect', { name: tags[0] }, { timeout: 30_000 }).catch(() => undefined);
      if (typeof img?.Size === 'number' && img.Size > 0) size = img.Size;
    }
    // push each registry's tags under its own login
    for (const reg of b.config.registries) {
      const name = fullImageName(reg, imageSafe(b.config.image_name || b.name));
      if (name === imageSafe(b.config.image_name || b.name)) continue;
      const auth = registryAuth(reg.domain, reg.account, leaseTokens(lease, held));
      sayWithheld(ctx, held, lease.server_id);
      const mine = tags.filter((t) => t.startsWith(`${name}:`));
      const pm = ctx.update.mark();
      const logs = await lease.peer.call(
        'deploy.image.push',
        { tags: mine, registry: auth, redact: redactList() },
        { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
      );
      ctx.update.settle(pm, logs);
      if (!allOk(logs)) return;
    }
    ok = true;
    const info: Partial<BuildInfo> = {
      last_built_at: Date.now(),
      built_commit: hash,
      built_commit_message: message,
      built_files: isUiDockerfile(b) ? b.config.dockerfile : r.dockerfile ? redactText(r.dockerfile, redactList()) : undefined,
      latest_commit: hash ?? (b.info as BuildInfo).latest_commit,
      latest_commit_message: message ?? (b.info as BuildInfo).latest_commit_message,
    };
    updateInfo('Build', b.id, { ...info, built_tags: tags, built_version: version });
    if (b.config.bump_version) await updateConfig('Build', b.id, { version }, ctx.user, { saver: false });
  } finally {
    // a lease not given back ends with its connection
    await lease.release().catch(() => {});
  }
  if (ok) redeployAfterBuild(getResource('Build', b.id), ctx);
  return { commit_hash: hash, ...(ok && size ? { image_size: size } : {}) };
}

const redactText = (t: string, secrets: string[]) => {
  let out = t;
  for (const s of [...secrets].filter((x) => x.length >= 3).sort((a, b) => b.length - a.length)) out = out.split(s).join('«secret»');
  return out;
};

/**
 * redeploy_after_build: image apps of this build that follow its latest version are deployed again. One that is busy
 * (an earlier build's redeploy, say) is deployed once it is free, at the version the build has then: several builds in
 * a row end up on the last one.
 */
function redeployAfterBuild(b: Build, ctx: ExecuteContext) {
  const ds = allResources('App').filter(
    (d) =>
      d.config.source === 'image' &&
      d.config.service.redeploy_after_build &&
      d.config.service.build_id === b.id &&
      versionIsNone(d.config.service.build_version),
  );
  for (const d of ds) {
    const job = { name: 'DeployApp', params: { app: d.id }, parent: ctx.update.id };
    try {
      // as whoever set the app to follow this build, not as the platform
      const runner = runnerFor(d);
      if (!runner) throw new Error('whoever last saved it is gone or disabled');
      const started = startExecution(job.name, job.params, { user: runner, parent: job.parent });
      ctx.update.push(note('Redeploy', `Redeploying ${d.name} (update ${started.update.id})`));
    } catch (e) {
      if (e instanceof HttpError && e.status === 409 && !(e instanceof ApprovalPending)) {
        queueAfter({ type: 'App', id: d.id }, 'DeployApp:build', job);
        ctx.update.push(note('Redeploy', `${d.name} is busy: it is redeployed once it is free`));
        continue;
      }
      // the build itself went well: say what did not start without failing it
      ctx.update.push(note('Redeploy', `Could not start a redeploy of ${d.name}: ${(e as Error).message}`));
    }
  }
}

/**
 * Where a build's files are read from for ReadBuildSource and written by WriteBuildFile: the server it runs on. A build
 * on a build machine, or on Core's own host, reads a git build's repository in Core's own cache (links out of the
 * checkout are refused by the agent), for builds an admin set up only; files on a host are on its server only.
 */
function cacheServer(b: Build): string {
  if (b.config.server_id) {
    const s = connectedServer(b.config.server_id);
    if (!s)
      throw new HttpError(503, {
        code: 'err.builds.serverNotConnected',
        params: { name: findResource('Server', b.config.server_id)?.name ?? b.config.server_id },
      });
    // its folder is on that host: its last saver must still hold Attach there, as a build of it asks
    attachStillHolds(b, { type: 'Server', id: s.id }, s.name);
    return s.id;
  }
  if (b.config.files_on_host) throw new HttpError(400, { code: 'err.builds.filesOnAHostNeedAServer', params: { name: b.name } });
  if (!setUpByAdmin(b)) throw new HttpError(403, { code: 'err.builds.pickAServerToRead' });
  const s = coreHostServer();
  if (!s) throw new HttpError(503, { code: 'err.builds.noServerIsConnectedToRead' });
  return s.id;
}

const buildCacheDir = (b: Build, git: GitSource) => `.cache/builds/${b.id}-${sourceKey(git)}`;

const joinPath = (...parts: string[]) =>
  parts
    .map((p, i) => (i === 0 ? p.replace(/(?<!\/)\/+$/, '') : p.replace(/^\.?\/+|(?<!\/)\/+$/g, '')))
    .filter((p) => p && p !== '.')
    .join('/') || '.';

async function refreshBuildCache(b: Build) {
  const info: Partial<BuildInfo> = {};
  if (isUiDockerfile(b)) {
    info.remote_path = undefined;
    info.repo_files = b.config.dockerfile;
    info.repo_error = undefined;
  } else if (b.config.files_on_host) {
    const server = cacheServer(b);
    const path = b.config.dockerfile_path || 'Dockerfile';
    const r = await agent(server).call('files.read', { dir: b.config.build_path || '.', paths: [path] }, { timeout: 60_000 });
    info.remote_path = joinPath(b.config.build_path || '.', path);
    info.repo_files = r.files[0]?.contents;
    info.repo_error = r.errors[0]?.contents;
  } else {
    const server = cacheServer(b);
    const git = gitOf(b, { server })!;
    const checkout = buildCacheDir(b, git);
    const path = joinPath(b.config.build_path || '.', b.config.dockerfile_path || 'Dockerfile');
    try {
      const r = await agent(server).call(
        'compose.files',
        { dir: checkout, git, checkout_dir: checkout, files: [path] },
        { timeout: 120_000 },
      );
      info.remote_path = path;
      info.repo_files = r.files[0]?.contents;
      info.repo_error = r.errors[0]?.contents;
      if (r.hash) {
        info.latest_commit = r.hash;
        info.latest_commit_message = r.message;
      }
    } catch (e) {
      info.repo_error = (e as Error).message;
    }
  }
  return updateInfo('Build', b.id, { ...info, refreshed_at: Date.now() } as Record<string, unknown>);
}

// ------------------------------------------------------------------ register
export function registerBuilds() {
  // ---------------------------------------------------------------- builds
  // `ref` (a tag or a branch a webhook trigger matched) builds that ref instead of the branch's head
  // one build (`build`), or several (`builds`: names or ids, or a name `pattern`): a run each under this one
  manyOrOne('RunBuild', (p: { build: string; ref?: DeployRef }, ctx) => runBuild(buildParam(p), ctx, checkRef(p.ref)));
  execute('CancelBuild', async (p: { build: string }, ctx) => {
    const b = buildParam(p);
    const n = cancelRunning({ type: 'Build', id: b.id }, ['RunBuild']);
    ctx.update.push(note('Cancel', n ? `Cancelled the running build of ${b.name}.` : `${b.name} is not building.`));
  });

  const readableBuild = (p: { build?: string }, user: User) => {
    const b = buildParam(p);
    require_(user, { type: 'Build', id: b.id }, 'View');
    return b;
  };
  // only the builds the caller may view are counted (a deleted build's runs count for admins alone)
  read('GetBuildStats', (p: { page?: number }, ctx) => {
    const may = readableIds(ctx.user, 'Build');
    const DAY = 86_400_000;
    const now = Date.now();
    const close = now - (now % DAY) + DAY - (p.page ?? 0) * 30 * DAY;
    const open = close - 30 * DAY;
    const days = new Map<number, { ts: number; count: number; time: number }>();
    for (let t = open; t < close; t += DAY) days.set(t, { ts: t, count: 0, time: 0 });
    const rows = core.db.all<{ start_ts: number; end_ts: number | null; target_id: string }>(
      "SELECT start_ts, end_ts, target_id FROM runs WHERE operation = 'RunBuild' AND start_ts >= ? AND start_ts < ? AND end_ts IS NOT NULL",
      open,
      close,
    );
    for (const r of rows) {
      if (may !== 'all' && !may.has(r.target_id)) continue;
      const d = days.get(r.start_ts - (r.start_ts % DAY));
      if (!d) continue;
      d.count++;
      d.time += (r.end_ts! - r.start_ts) / 3_600_000;
    }
    const list = [...days.values()].sort((a, b) => a.ts - b.ts);
    return { total_count: list.reduce((s, d) => s + d.count, 0), total_time: list.reduce((s, d) => s + d.time, 0), days: list };
  });
  read('ListBuildVersions', (p: { build: string; major?: number; minor?: number; patch?: number; limit?: number }, ctx) => {
    const b = readableBuild(p, ctx.user);
    // never a run's logs, which may be megabytes each: only what a version's row shows
    const rows = core.db.iterate<{ id: string; start_ts: number; end_ts: number | null; data: string }>(
      "SELECT id, start_ts, end_ts, json_object('version', json_extract(data, '$.version'), 'commit_hash', json_extract(data, '$.commit_hash'), 'operator_name', json_extract(data, '$.operator_name'), 'image_size', json_extract(data, '$.image_size')) AS data FROM runs WHERE target_type = 'Build' AND target_id = ? AND operation = 'RunBuild' AND status = 'Complete' AND success = 1 ORDER BY start_ts DESC",
      b.id,
    );
    const seen = new Set<string>();
    const out: {
      version: Version;
      ts: number;
      run_id: string;
      commit_hash?: string;
      operator?: string;
      size?: number;
      duration_ms?: number;
    }[] = [];
    for (const r of rows) {
      const d = json<{ version?: Version; commit_hash?: string; operator_name?: string; image_size?: number }>(r.data, {});
      const v = d.version;
      if (!v || versionIsNone(v)) continue;
      if (p.major !== undefined && v.major !== p.major) continue;
      if (p.minor !== undefined && v.minor !== p.minor) continue;
      if (p.patch !== undefined && v.patch !== p.patch) continue;
      const k = versionString(v);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        version: v,
        ts: r.start_ts,
        run_id: r.id,
        commit_hash: d.commit_hash,
        operator: d.operator_name,
        size: d.image_size,
        duration_ms: r.end_ts ? r.end_ts - r.start_ts : undefined,
      });
      if (p.limit && out.length >= p.limit) break;
    }
    return out;
  });
  read('ListCommonBuildFlags', (_p, ctx) => {
    const seen = new Set<string>([
      '--no-cache',
      '--pull',
      '--platform linux/amd64',
      '--platform linux/arm64',
      '--target',
      '--network host',
      '--progress plain',
      '--ssh default',
    ]);
    for (const b of allResources('Build')) {
      try {
        require_(ctx.user, { type: 'Build', id: b.id }, 'View');
      } catch {
        continue;
      }
      for (const a of b.config.extra_args) seen.add(a);
    }
    return [...seen].sort();
  });
  // Vigil: the image a deployment of this build would run, and every tag the next build applies
  read('GetBuildImages', (p: { build: string }, ctx) => {
    const b = readableBuild(p, ctx.user);
    const next = b.config.bump_version ? { ...b.config.version, patch: b.config.version.patch + 1 } : b.config.version;
    return {
      names: imageNames(b),
      deploy: buildImageOf(b).image,
      next_version: next,
      next_tags: imageTags(b, next, imageNames(b), (b.info as BuildInfo).latest_commit?.slice(0, 7)),
    };
  });

  write('ReadBuildSource', async (p: { build: string }, ctx) => {
    const b = readableBuild(p, ctx.user);
    return sanitize(await refreshBuildCache(b), ctx.user);
  });
  write('WriteBuildFile', async (p: { build: string; contents: string; message?: string }, ctx) => {
    const b = buildParam(p);
    require_(ctx.user, { type: 'Build', id: b.id }, 'Manage');
    if (isUiDockerfile(b)) throw new HttpError(400, { code: 'err.builds.nameSDockerfileIsWrittenHere', params: { name: b.name } });
    // a text copied from where its secrets are hidden (redactText): the mark is no value
    if (String(p.contents).includes('«secret»'))
      throw new HttpError(400, { code: 'err.apps.hiddenSecretInText', params: { hidden: '«secret»' } });
    const path = b.config.dockerfile_path || 'Dockerfile';
    // the writer becomes its runner: a limited key must reach where it builds
    checkKeySave(b, ctx.user);
    if (b.config.files_on_host) {
      const log = await agent(cacheServer(b)).call('files.write', { dir: b.config.build_path || '.', path, contents: p.contents });
      if (!log.success) throw new HttpError(400, log.stderr.trim() || 'Could not write the Dockerfile');
      recordWrite(
        'WriteBuildFile',
        { type: 'Build', id: b.id },
        ctx.user,
        `Wrote ${joinPath(b.config.build_path || '.', path)} on the host`,
      );
      // the Dockerfile decides what builds: the writer becomes the saver
      noteSave(b, ctx.user);
    } else {
      const server = cacheServer(b);
      const held: string[] = [];
      const git = gitOf(b, { server, withheld: (a) => held.push(a) })!;
      const full = joinPath(b.config.build_path || '.', path);
      const r = await agent(server).call(
        'git.commit',
        {
          dir: buildCacheDir(b, git),
          git,
          message: commitMessage(p.message, `Vigil: update ${full}`),
          files: [{ path: full, contents: p.contents }],
        },
        { timeout: 120_000 },
      );
      const failed = r.logs.find((l) => !l.success);
      if (failed)
        throw new HttpError(400, {
          code: 'err.apps.stageStderrV',
          params: { stage: failed.stage, stderr: failed.stderr.trim(), v: held.length ? ` ${withheldNote(held, server)}` : '' },
        });
      recordWrite('WriteBuildFile', { type: 'Build', id: b.id }, ctx.user, `Committed ${full} (${r.hash?.slice(0, 8)})`, {
        commit_hash: r.hash,
      });
      noteSave(b, ctx.user);
    }
    return sanitize(await refreshBuildCache(getResource('Build', b.id)), ctx.user);
  });

  // empty the clones kept to read files from (apps, builds, blueprints, browsing); the next refresh clones again
  execute('ClearGitCache', async (_p, ctx) => {
    const servers = allResources('Server').filter((s) => isConnected(s.id));
    for (const s of servers) {
      const log = await agent(s.id)
        .call('files.remove', { dir: '.cache' }, { timeout: 120_000, signal: ctx.signal })
        .catch((e: Error) => note('Remove files', e.message, false));
      ctx.update.push({ ...log, stage: `Clear ${s.name}` });
    }
    if (!servers.length) ctx.update.push(note('Clear the git cache', 'No server is connected'));
  });

  // ---------------------------------------------------------------- live state
  // a run starting or ending moves the state: say so once the busy flag has changed
  bus.on((e) => {
    if (e.type !== 'action_state') return;
    const t = e.target.type;
    if (t !== 'Build') return;
    const r = findResource(t, e.target.id);
    if (r) bus.emit({ type: 'resource', target: { type: t, id: r.id }, state: stateOf(r), info: hooksFor(t).listInfo?.(r) });
  });
  // Runs on: a server or a build machine, never both; a machine only an admin's build may use unless it says any_build.
  // files on a host are read and written on the build's server; Core's own host is for admins
  onSave('Build', (next, prev, user) => {
    checkRunsOn(next.config, prev?.config, isAdmin(user));
    if (isAdmin(user) || !next.config.files_on_host) return;
    const c = next.config as Record<string, unknown>;
    const q = prev?.config as Record<string, unknown> | undefined;
    if (
      q &&
      ['files_on_host', 'server_id', 'build_machine', 'build_path', 'dockerfile_path'].every(
        (k) => JSON.stringify(c[k]) === JSON.stringify(q[k]),
      )
    )
      return;
    if (!next.config.server_id) throw new HttpError(403, { code: 'err.builds.filesOnAHostAreRead' });
  });
  // the Dockerfile and the repo's head are read again when where they come from changes
  const SOURCE = [
    'repo',
    'branch',
    'commit',
    'git_provider',
    'git_account',
    'files_on_host',
    'build_path',
    'dockerfile_path',
    'dockerfile',
    'server_id',
    'build_machine',
  ] as const;
  defineResourceType('Build', {
    // refreshBuildCache records its own repo_error
    created: (b) => void refreshBuildCache(b).catch(() => {}),
    updated: (b, prev) => {
      const c = b.config as Record<string, unknown>;
      const q = prev.config as Record<string, unknown>;
      // refreshBuildCache records its own repo_error
      if (SOURCE.some((k) => JSON.stringify(c[k]) !== JSON.stringify(q[k]))) void refreshBuildCache(b).catch(() => {});
    },
  });
}
