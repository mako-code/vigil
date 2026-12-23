/**
 * Vigil's own secret manager, its calls (secret-store.ts holds the store, secrets.ts fills values in at deploy).
 *
 *   environments   ListSecretEnvironments · CreateSecretEnvironment · UpdateSecretEnvironment ·
 *                  DeleteSecretEnvironment (destroys its data key) · RotateEnvironmentKey
 *   secrets        ListStoredSecrets (never a secret's value, for anyone) · GetSecret · SetSecrets (one change) ·
 *                  CreateSecret · DeleteSecret · MoveSecret · UpdateSecretSettings · GenerateSecretValue
 *   reading one    RevealSecret (one value, a write, audited; needs Reveal and, once a secrets password is set, an
 *                  unlocked session; an API key reads inside its own reveal paths)
 *   history        ListSecretVersions · DiffSecretVersions · RollbackSecret · ListSecretChanges · RevertSecretChange ·
 *                  CreateSecretSnapshot · ListSecretSnapshots · DeleteSecretSnapshot · PreviewEnvironmentAt ·
 *                  RestoreEnvironment
 *   waiting        a protected environment's changes wait as approval requests (modules/approvals.ts: ApproveRequest,
 *                  RejectRequest, WithdrawApprovalRequest; the engine is told through secret-store.ts ChangeGate)
 *   usage          ListSecretUses · ListResourcesWithChangedSecrets
 *   in and out     ExportSecrets (values: audited) · ImportSecrets
 *   access         ListSecretGrants · SetSecretGrant · DeleteSecretGrant · GetSecretsPolicy · SetSecretsPolicy
 *
 * `ListSecrets` is another call (diagnostics.ts: the names of Core's own and an agent's own secrets), so the list of
 * stored ones is ListStoredSecrets. An environment is named by its slug; `base` (or none) is the base one.
 */
import { holdProtection, noteBypass, ownBreakGlass } from '../approvals.ts';
import { hasCapability } from '../roles.ts';
import type { PermissionLevel, ResourceTarget, ResourceType, SecretGenerator, SecretRotation, User } from '@vigil/shared';
import {
  BASE_ENV,
  parseSecretPattern,
  PERMISSION_LEVELS,
  secretPatternMatches,
  secretKey,
  secretSearchPaths,
  SECRETS_TYPE,
  nextRuns,
  secretRef,
} from '@vigil/shared';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { read, startExecution, write, type ApiContext } from '../api.ts';
import { audit } from '../secret-audit.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { newId } from '../db.ts';
import { secretNamesHidden, whereLimited } from '../key-scope.ts';
import {
  can,
  canSecret,
  checkSecretPattern,
  isAdmin,
  maySeeLine,
  maySeeSecret,
  requireAdmin,
  requireSecret,
  secretGrants,
  secretGrantsOf,
  type SecretGrant,
  SECRETS_EVERYONE,
  secretPermissionsForList,
  secretsPermission,
} from '../permissions.ts';
import { allResources, findResource, hooksFor, runnerFor, stateOf } from '../resources.ts';
import {
  allUses,
  createEnv,
  createSnapshot,
  currentVersion,
  currentVersions,
  listedVersions,
  useCounts,
  type ListedVersion,
  deleteEnv,
  diffSince,
  dropGoneRotationEnvs,
  envOf,
  findSecret,
  generateValue,
  getChange,
  getSnapshot,
  listChanges,
  listEnvs,
  listSecrets,
  listSnapshots,
  listVersions,
  makesSecret,
  stayPlain,
  envsWithValues,
  markDeleted,
  moveSecret,
  nameOf,
  normGenerator,
  onSecretChangeApplied,
  openVersion,
  pathOf,
  restoreItems,
  rotateEnvKey,
  secretById,
  secretOf,
  secretsPolicy,
  setSecretKind,
  summaryOf,
  setSecretsPolicy,
  submitChange,
  updateEnv,
  updateSecretMeta,
  versionOpens,
  usesOfSecret,
  versionOf,
  type ChangeItem,
  type ChangeRow,
  type ChangeNote,
  type ChangeSource,
  type SecretEnv,
  type SecretRow,
  type VersionRow,
} from '../secret-store.ts';
import { changedSecrets, Interpolator, secretContext, type SecretsOf } from '../secrets.ts';
import { neverReveals, readsOnlyInRevealPaths, revealUnlocked, secretsPasswordSet } from '../secrets-lock.ts';
import { recordWrite } from '../updates.ts';
import { noteEndedShares } from './secret-shares.ts';
import { getUser, HttpError, SYSTEM_USER } from '../users.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { log } from '../log.ts';

/**
 * Who may make, change and delete secret environments: admins, and whoever holds a role with the capability
 * `secrets.environments.manage` (roles.ts). Rotating an environment's key and the grants on secrets stay the admins'.
 */
function requireEnvironmentManager(user: User) {
  if (!hasCapability(user, 'secrets.environments.manage')) requireAdmin(user);
}

const SYS: ResourceTarget = { type: 'System', id: '' };
/** One name a SetSecrets change sets, generates or removes (its folder `/` when not given). */
type SecretChangeInput = {
  path?: string;
  name: string;
  value?: string;
  generate?: boolean | Partial<SecretGenerator>;
  remove?: boolean;
  is_secret?: boolean;
  description?: string;
};
/** The run a change leaves, by how it was made (each is the name of the call that makes such a change). */
const CHANGE_OPERATION: Partial<Record<ChangeSource, string>> = {
  rollback: 'RollbackSecret',
  revert: 'RevertSecretChange',
  restore: 'RestoreEnvironment',
  rotation: 'RotateSecretNow',
  generate: 'GenerateSecretValue',
  import: 'ImportSecrets',
};
function recordChange(source: ChangeSource, by: User, summary: string) {
  switch (source) {
    case 'rollback':
      return recordWrite('RollbackSecret', SYS, by, summary);
    case 'revert':
      return recordWrite('RevertSecretChange', SYS, by, summary);
    case 'restore':
      return recordWrite('RestoreEnvironment', SYS, by, summary);
    case 'rotation':
      return recordWrite('RotateSecretNow', SYS, by, summary);
    case 'generate':
      return recordWrite('GenerateSecretValue', SYS, by, summary);
    case 'import':
      return recordWrite('ImportSecrets', SYS, by, summary);
    default:
      return recordWrite('SetSecrets', SYS, by, summary);
  }
}
/** the `parent` of a deploy started because a secret changed */
const SECRET_CHANGE = 'secret-change';
const rank = (l: PermissionLevel) => PERMISSION_LEVELS.indexOf(l);
/** How much of a digest a reader is shown: enough to tell two versions apart. */
const short = (digest: string) => digest.slice(0, 12);
function username(id: string, known?: string | null) {
  if (id === 'System') return 'Vigil';
  return (known === undefined ? getUser(id)?.username : known) ?? 'someone no longer here';
}

function authorsOf(ids: string[]) {
  const keys = [...new Set(ids.filter((id) => id && id !== 'System'))];
  const rows = keys.length
    ? core.db.all<{ id: string; username: string }>(
        'SELECT id, username FROM users WHERE id IN (SELECT value FROM json_each(?))',
        JSON.stringify(keys),
      )
    : [];
  const names = new Map(rows.map((row) => [row.id, row.username]));
  return (id: string) => username(id, names.get(id) ?? null);
}
const keyOfSecret = (s: Pick<SecretRow, 'path' | 'name'>) => secretKey(s.path, s.name);

/** a key that reaches only some resources, or reads only, is not shown that secrets exist (their names). */
const secretsHidden = secretNamesHidden;
/**
 * The most a person may do somewhere in an environment (any folder): what a page offers them there (New secret, an
 * environment to use in an app's settings). Each value is still checked by its own key when they act.
 */
function mostIn(user: User, env: SecretEnv, grants: SecretGrant[]): { level: PermissionLevel; reveal: boolean } {
  if (isAdmin(user)) return { level: 'Manage', reveal: !neverReveals(user) };
  let level: PermissionLevel = core.config.everyone_views ? 'View' : 'None';
  let reveal = false;
  for (const g of grants) {
    const p = parseSecretPattern(g.pattern);
    if (!p || (p.env === '*' ? env.protected : p.env !== env.slug)) continue;
    if (rank(g.level) > rank(level)) level = g.level;
    if (g.reveal) reveal = true;
  }
  // a key does no more than it was made for (permissions.ts: one that reaches only some resources, at most Use)
  const ks = user.key_scope;
  const limited = !!ks && whereLimited(ks.where);
  if (ks && ks.access === 'View' && rank(level) > rank('View')) level = 'View';
  if (limited && rank(level) > rank('Operate')) level = 'Operate';
  if (neverReveals(user) || (ks && !ks.reveal_paths?.length && readsOnlyInRevealPaths(user))) reveal = false;
  return { level, reveal };
}

type Target = { type: 'Server' | 'Swarm'; id: string; name: string };
/** Whether this person may know what is kept for one server or swarm (nothing there: a value for everywhere). */
const seesTarget = (user: User, type: string, id: string) => !type || can(user, { type: type as ResourceType, id }, 'View');
/** The server or swarm a call names, for whoever may see it: every call that takes one asks here. */
function targetOf(t: unknown, user: User): Target | undefined {
  if (t === undefined || t === null || t === '') return undefined;
  const x = t as { type?: string; id?: string };
  if (x.type !== 'Server' && x.type !== 'Swarm') throw new HttpError(400, { code: 'err.misc.aScopeIsAServerOr' });
  const r = core.db.get<{ id: string; name: string }>(
    'SELECT id, name FROM resources WHERE type = ? AND (id = ? OR name = ?)',
    x.type,
    x.id,
    x.id,
  );
  if (!r || !seesTarget(user, x.type, r.id))
    throw new HttpError(404, { code: 'err.noTypeId', params: { type: x.type, id: String(x.id ?? '') } });
  return { type: x.type, id: r.id, name: r.name };
}
const targetName = (type: string, id: string) =>
  core.db.get<{ name: string }>('SELECT name FROM resources WHERE type = ? AND id = ?', type, id)?.name ?? id;

/** May this session read a value it holds Reveal on: a key inside its own reveal paths, anyone else once unlocked. `said`: the name a refusal gives. */
export function requireReveal(user: User, env: SecretEnv, key: string, said = key) {
  if (neverReveals(user)) throw new HttpError(403, { code: 'err.secrets.neverHere' });
  // a key that reads only inside its reveal paths is told so, not to enter a secrets password that cannot help it
  const ks = user.key_scope;
  if (ks && !ks.ci && (ks.reveal_paths?.length || readsOnlyInRevealPaths(user))) {
    if (!ks.reveal_paths?.length)
      throw new HttpError(403, { code: 'err.secrets.keyHasNoRevealPaths', params: { key: said, env: env.name } });
    if (!ks.reveal_paths.some((p) => secretPatternMatches(p, env, key)))
      throw new HttpError(403, { code: 'err.secrets.outsideKeyRevealPaths', params: { key: said, env: env.name } });
  }
  if (!secretsPermission(user, env, key).reveal)
    throw new HttpError(403, { code: 'err.secrets.youNeedReveal', params: { key: said, env: env.name } });
  // a key's reveal paths were given by someone who had unlocked: the key itself needs no secrets password
  if (user.key_scope?.reveal_paths?.length) return;
  if (!revealUnlocked(user)) throw new HttpError(403, { code: 'err.secrets.unlockFirst' });
}

function versionOut(v: VersionRow, s: SecretRow, author: (id: string) => string) {
  return {
    env_id: v.env_id,
    version: v.version,
    digest: short(v.digest),
    removed: !!v.removed,
    current: v.superseded_at === null,
    created_at: v.created_at,
    created_by: author(v.created_by),
    change_id: v.change_id,
    ...(v.target_type ? { target: { type: v.target_type, id: v.target_id }, target_name: targetName(v.target_type, v.target_id) } : {}),
    // a plain value is shown to whoever may read it; a secret's never is, here
    ...(!s.is_secret && !v.sealed && !v.removed ? { value: v.value } : {}),
  };
}

function secretListing(user: User, envs: SecretEnv[]) {
  const permission = secretPermissionsForList(user);
  const canRead = (env: SecretEnv, s: Pick<SecretRow, 'name' | 'path' | 'is_secret'>) =>
    maySeeSecret(user, env, keyOfSecret(s), s.is_secret, permission);
  const visible = (s: Pick<SecretRow, 'name' | 'path' | 'is_secret'>) => envs.some((env) => canRead(env, s));

  function describe(s: SecretRow, cur: ListedVersion[], uses: number) {
    const key = keyOfSecret(s);
    const values: Record<string, { version: number; digest: string; updated_at: number; updated_by: string; value?: string }> = {};
    const access: Record<string, { level: PermissionLevel; reveal: boolean }> = {};
    for (const e of envs) {
      const p = permission(e, key);
      if (rank(p.level) < rank('View')) continue;
      access[e.slug] = { level: p.level, reveal: p.reveal };
      const v = cur.find((x) => x.env_id === e.id && !x.target_type);
      if (v)
        values[e.slug] = {
          version: v.version,
          digest: short(v.digest),
          updated_at: v.created_at,
          updated_by: username(v.created_by, v.username),
          ...(!s.is_secret && v.plain != null ? { value: v.plain } : {}),
        };
    }
    const overrides = access[BASE_ENV]
      ? cur.flatMap((v) => {
          if (!v.target_type) return [];
          const target = { type: v.target_type, id: v.target_id };
          if (!can(user, target, 'View')) return [];
          return [
            {
              target,
              target_name: targetName(v.target_type, v.target_id),
              version: v.version,
              digest: short(v.digest),
              updated_at: v.created_at,
              ...(!s.is_secret && v.plain != null ? { value: v.plain } : {}),
            },
          ];
        })
      : [];
    return {
      id: s.id,
      path: s.path,
      name: s.name,
      key,
      is_secret: s.is_secret,
      description: s.description,
      generator: s.generator,
      rotation: s.rotation,
      rotated_at: s.rotated_at,
      created_at: s.created_at,
      updated_at: s.updated_at,
      values,
      overrides,
      access,
      uses,
    };
  }
  return { visible, describe, canRead };
}

/** A change's comment and what Core's own change does (its note, a code the UI words in the reader's language). */
export function noteOf(c: Pick<ChangeRow, 'comment' | 'items'>): { comment: string; note?: ChangeNote } {
  const note = c.items.find((i) => i.note)?.note;
  return note ? { comment: c.comment, note } : { comment: c.comment };
}

/** Which lines of a change this person may be told of: a name they may see, and a server they may see where it has one. */
function linesFor(user: User, envs: SecretEnv[]) {
  const permission = secretPermissionsForList(user);
  const byId = new Map(envs.map((e) => [e.id, e]));
  return (c: ChangeRow) => {
    const env = byId.get(c.env_id);
    // an environment that is gone has nobody's grants to ask: its names are the admins'
    return c.items.filter((i) => (env ? maySeeLine(user, env, i, permission) : isAdmin(user)));
  };
}

function changesOut(changes: ChangeRow[], user: User, envs: SecretEnv[]) {
  const linesOf = linesFor(user, envs);
  const author = authorsOf(changes.flatMap((c) => [c.user_id, c.applied_by]));
  const byId = new Map(envs.map((e) => [e.id, e]));
  return changes.map((c) => {
    const env = byId.get(c.env_id);
    const shown = linesOf(c);
    return {
      id: c.id,
      ts: c.ts,
      by: author(c.user_id),
      by_id: c.user_id,
      env: env?.slug ?? c.env_id,
      // '' once the environment is gone: the UI says so in the reader's language
      env_name: env?.name ?? '',
      // the words name only what the reader may see
      summary: shown.length === c.items.length || !env ? c.summary : summaryOf(env, shown, c.source),
      status: c.status,
      ...noteOf(c),
      source: c.source,
      approval_id: c.approval_id,
      applied_at: c.applied_at,
      applied_by: c.applied_by ? author(c.applied_by) : '',
      ...(c.status === 'pending' ? { draft_digest: c.draft_digest } : {}),
      items: shown.map((i) => ({
        path: i.path,
        name: i.name,
        key: secretKey(i.path, i.name),
        kind: i.kind,
        version: i.version,
        prev_version: i.prev_version,
        digest: short(i.digest),
        ...(i.made_secret ? { made_secret: true } : {}),
        ...(i.target_type ? { target: { type: i.target_type, id: i.target_id }, target_name: targetName(i.target_type, i.target_id) } : {}),
      })),
    };
  });
}

function sourceOf(ctx: ApiContext, p: object): ChangeSource {
  const source = 'source' in p ? p.source : undefined;
  if (source === 'cli') return 'cli';
  return source === 'ui' || (!ctx.user.key_scope && ctx.session) ? 'ui' : 'api';
}

/** What a change answers: applied or waiting, and which names (never a value); `plain`, the names that stay plain values. */
const resultOut = (r: ReturnType<typeof submitChange>, user: User, plain: string[] = []) => ({
  status: r.status,
  change_id: r.change?.id ?? null,
  ...(plain.length ? { plain } : {}),
  ...(r.change ? { change: changesOut([r.change], user, listEnvs())[0] } : {}),
});

/** Use, Write and the rest are asked per name: every line of a change is the caller's to write in that environment. */
function requireWriteAll(user: User, env: SecretEnv, items: ChangeItem[]) {
  for (const i of items) {
    const key = secretKey(pathOf(i.path), nameOf(i.name));
    requireSecret(user, env, key, 'Manage');
    // a plain name made a secret by its new value is sealed wherever it has one, as UpdateSecretSettings does it
    const s = findSecret(pathOf(i.path), i.name);
    if (s && makesSecret(s, i)) for (const e of envsWithValues(s)) requireSecret(user, e, key, 'Manage');
    // an override is a value for one server or swarm: writing it there needs the place too, as scoped values did
    if (i.target && !isAdmin(user) && !can(user, { type: i.target.type as ResourceType, id: i.target.id }, 'Manage'))
      throw new HttpError(403, {
        code: 'err.permissions.youNeedLevelOnThis',
        params: { level: 'Manage', specific: 'none', type: i.target.type },
      });
  }
}

// ------------------------------------------------------------------ after a change: the notice
/** An app or deployment whose secrets changed since its deploy: its row says so, and an alert stays open until it deploys. */
function noteSecretsChanged(type: 'App', id: string, o: { redeploy?: boolean } = {}) {
  const r = findResource(type, id);
  if (!r) return;
  const names = changedSecrets(r);
  const target = { type, id: r.id };
  if (!names.length) {
    resolveAlert(target, 'SecretsChangedSinceDeploy');
    bus.emit({ type: 'resource', target, state: stateOf(r), info: hooksFor(type).listInfo?.(r) });
    return;
  }
  raiseAlert(target, 'SecretsChangedSinceDeploy', 'Warning', { names, count: names.length }, { key: 'secrets' });
  bus.emit({ type: 'resource', target, state: stateOf(r), info: hooksFor(type).listInfo?.(r) });
  const cfg = r.config as {
    deploy_on?: { secret_change?: boolean };
    secret_environment?: string;
    server_id?: string;
    swarm_id?: string;
    protected?: boolean;
  };
  if (!o.redeploy || !cfg.deploy_on?.secret_change) return;
  // never by itself where a person must look first: a protected environment's values, a protected app or deployment
  const env = envOfResource(r.config);
  if (cfg.protected || env?.protected) return;
  const runner = runnerFor(r);
  if (!runner) return;
  try {
    startExecution('DeployApp', { app: r.id }, { user: runner, parent: SECRET_CHANGE });
  } catch (e) {
    // busy, or its runner may not: the notice stays, and says what is waiting
    log.warn(`${r.name} was not deployed again after its secrets changed: ${(e as Error).message}`);
  }
}
function envOfResource(config: unknown): SecretEnv | undefined {
  const ctx = secretContext(config as SecretsOf);
  return ctx.env_missing ? undefined : listEnvs().find((e) => e.id === ctx.env_id);
}

function afterChange(c: ChangeRow, by: User) {
  const env = listEnvs().find((e) => e.id === c.env_id);
  const names = c.items.map((i) => secretKey(i.path, i.name));
  // a change of plain values only is a variable's; anything that touches a secret is a secret's
  const secret = c.items.some((i) => secretById(i.secret_id)?.is_secret !== false);
  const type =
    c.source === 'rollback'
      ? 'secret.rolled_back'
      : c.source === 'rotation'
        ? 'secret.rotated'
        : secret
          ? 'secret.changed'
          : 'variable.changed';
  const summary = `${c.summary}${c.user_id !== by.id ? ` (asked for by ${username(c.user_id)})` : ''}`;
  // the run of the change (a sync's run is its own Update already), and the audit event beside it
  const update = c.source === 'sync' ? undefined : recordChange(c.source, by, summary);
  audit({
    type,
    actor: by,
    summary,
    run_id: update?.id,
    target: { type: 'SecretEnvironment', id: env?.slug ?? c.env_id, name: env?.name },
    data: {
      operation: CHANGE_OPERATION[c.source] ?? 'SetSecrets',
      change_id: c.id,
      env: env?.slug ?? c.env_id,
      names,
      count: names.length,
      source: c.source,
      is_secret: secret,
    },
  });
  // which resources were deployed with one of these: their notice, and where they ask for it a deploy
  const ids = new Set(c.items.map((i) => i.secret_id));
  const touched = new Map<string, { type: 'App'; id: string }>();
  for (const u of allUses())
    if (ids.has(u.secret_id) && u.resource_type === 'App')
      touched.set(`${u.resource_type}:${u.resource_id}`, { type: u.resource_type, id: u.resource_id });
  // a rotation that only tells (`then: notice`) deploys nothing
  const quiet = c.source === 'rotation' && c.items.every((i) => secretById(i.secret_id)?.rotation.then !== 'redeploy');
  for (const t of touched.values()) noteSecretsChanged(t.type, t.id, { redeploy: !quiet });
}

// ------------------------------------------------------------------ rotation on a schedule
/** When a secret is next made again: the first time its schedule comes round after it last was. */
function nextRotation(s: SecretRow, from = new Date(s.rotated_at || s.created_at)): Date | undefined {
  const schedule = String(s.rotation.schedule ?? '').trim();
  if (!schedule) return undefined;
  return scheduleNext(schedule, from);
}
function scheduleNext(schedule: string, from: Date): Date | undefined {
  // "every 30 days" and the like: a span from the last time (cron cannot say it)
  const m = /^every\s+(\d+)\s*(day|week|hour)s?$/i.exec(schedule);
  if (m) {
    const unit = m[2].toLowerCase() === 'day' ? 86_400_000 : m[2].toLowerCase() === 'week' ? 7 * 86_400_000 : 3_600_000;
    const n = Number(m[1]);
    return n >= 1 && n <= 10_000 ? new Date(from.getTime() + n * unit) : undefined;
  }
  // in English or cron, read as every other schedule is, in Core's zone (a schedule that does not read rotates never: its
  // save refused it)
  for (const format of ['English', 'Cron'] as const) {
    const next = nextRuns(format, schedule, core.config.timezone, 1, from).runs[0];
    if (next) return next;
  }
  return undefined;
}
/** Why a schedule gives no rotation, in words: cron's reason when it has cron's five or six fields, else English's. */
function rotationProblem(schedule: string): string {
  if (/^every\s+\d+\s*(day|week|hour)s?$/i.test(schedule)) return 'the number must be 1 to 10000';
  const format = /^\S+(\s+\S+){4,5}$/.test(schedule) ? 'Cron' : 'English';
  return nextRuns(format, schedule, core.config.timezone, 1).error ?? 'it would never run';
}

/** One secret made again now, in each environment its rotation names (none named: each it has a value in). */
function rotateSecret(s: SecretRow, by: User, source: ChangeSource = 'rotation') {
  const want = new Set((s.rotation.envs ?? []).map((e) => (e === '' ? BASE_ENV : e)));
  const cur = currentVersions(s.id).filter((v) => !v.target_type);
  const out: { env: string; status: string }[] = [];
  for (const env of listEnvs()) {
    if (want.size ? !want.has(env.slug) : !cur.some((v) => v.env_id === env.id)) continue;
    const r = submitChange({ env, items: [{ path: s.path, name: s.name, value: generateValue(s.generator) }], user: by, source });
    out.push({ env: env.slug, status: r.status });
  }
  core.db.run('UPDATE secrets SET rotated_at = ? WHERE id = ?', Date.now(), s.id);
  return out;
}

/** Every secret whose schedule has come round is made again (Core asks once a minute). */
function runDueRotations(at = new Date()): number {
  let n = 0;
  for (const s of listSecrets()) {
    const next = nextRotation(s);
    if (!next || next.getTime() > at.getTime()) continue;
    try {
      rotateSecret(s, SYSTEM_USER);
      n++;
    } catch (e) {
      log.error(`${keyOfSecret(s)} was not rotated: ${(e as Error).message}`);
      // not tried again every minute: its next time is counted from now
      core.db.run('UPDATE secrets SET rotated_at = ? WHERE id = ?', Date.now(), s.id);
    }
  }
  return n;
}

// ------------------------------------------------------------------ in and out
const FORMATS = ['dotenv', 'json', 'yaml'] as const;
type Format = (typeof FORMATS)[number];
const formatOf = (f: unknown): Format => {
  const x = (f ?? 'dotenv') as Format;
  if (!FORMATS.includes(x)) throw new HttpError(400, { code: 'err.secrets.format', params: { formats: FORMATS.join(', ') } });
  return x;
};
/** A value as a .env line holds it whole: quoted when it has anything a reader of .env files would trip over. */
const dotenvValue = (v: string) =>
  /^[A-Za-z0-9_@%+=:,./-]*$/.test(v)
    ? v
    : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\$/g, '\\$')}"`;
function writeOut(values: Record<string, string>, format: Format): string {
  if (format === 'json') return `${JSON.stringify(values, null, 2)}\n`;
  if (format === 'yaml') return toYaml(values);
  return Object.entries(values)
    .map(([k, v]) => `${k}=${dotenvValue(v)}\n`)
    .join('');
}
/** What an import does to one name. `made_secret`: it is plain now, and becomes a secret with the value. */
type ImportLine = { name: string; key: string; kind: 'new' | 'changed' | 'same'; made_secret?: boolean };
/** What a text to import holds, and (a .env text) the numbers of the lines that say no value Vigil can read. */
interface ReadIn {
  values: Record<string, string>;
  unread: number[];
}
/** a record no name is special in (`__proto__` is a name like any other) */
const noValues = (): Record<string, string> => Object.create(null) as Record<string, string>;
/**
 * A .env text as the tools that read such files do: `KEY=value` lines, `export` allowed in front, `#` comments, a
 * value in double quotes with its escapes (\n, \", \\, \$) and over several lines, one in single quotes as it is. A line
 * that is none of these is named by its number, never by what it holds (it may be part of a secret).
 */
function readDotenv(given: string): ReadIn {
  const out = noValues();
  // (a file saved with a byte order mark: it is no part of the first name)
  const text = given.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const re =
    /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*=(?:[ \t]*(?:"((?:[^"\\]|\\[\s\S])*)"|'([^']*)')[ \t]*(?:#.*)?|([^\r\n]*))$/gm;
  const read_ = new Set<number>();
  // the line a match starts on, counted on from the match before it
  let line = 1;
  let counted = 0;
  for (const m of text.matchAll(re)) {
    for (; counted < m.index; counted++) if (text[counted] === '\n') line++;
    // a name no secret can have is not read either: the rest of the file still is
    if (m[1].length > 120) continue;
    const lines = m[0].split('\n').length;
    for (let i = 0; i < lines; i++) read_.add(line + i);
    if (m[2] !== undefined)
      out[m[1]] = m[2].replace(/\\([\s\S])/g, (_x, c: string) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c));
    else if (m[3] !== undefined) out[m[1]] = m[3];
    // unquoted: up to a comment that follows a space (the whole of it may be one: `KEY= # set me` is empty)
    else out[m[1]] = (m[4] ?? '').replace(/(?<!\s)\s+#[^]*$/, '').trim();
  }
  const unread = text.split('\n').flatMap((l, i) => (/^\s*(#|$)/.test(l) || read_.has(i + 1) ? [] : [i + 1]));
  return { values: out, unread };
}
function readIn(text: string, format: Format): ReadIn {
  if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) throw new HttpError(400, { code: 'err.secrets.importTooLarge' });
  let o: unknown;
  if (format === 'dotenv') return readDotenv(text);
  try {
    // a value is kept as it is written: 0123, 1.10 and a number of twenty digits are not the numbers they read as
    o =
      format === 'json'
        ? JSON.parse(text.replace(/^\ufeff/, ''), ((_k: string, x: unknown, at: { source?: string }) =>
            typeof x === 'number' ? (at.source ?? String(x)) : x) as (k: string, x: unknown) => unknown)
        : parseYaml(text, { schema: 'failsafe' });
  } catch (e) {
    throw new HttpError(400, { code: 'err.secrets.importUnreadable', params: { why: (e as Error).message.split('\n')[0] } });
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new HttpError(400, { code: 'err.secrets.importShape' });
  const out = noValues();
  for (const [k, v] of Object.entries(o)) {
    if (v === null || typeof v === 'object') throw new HttpError(400, { code: 'err.secrets.importShape' });
    out[k] = String(v);
  }
  return { values: out, unread: [] };
}

/**
 * What a folder holds as a process would get it: each name visible from the folder (its own, then each folder
 * above's, the nearest first), with the environment's value or else the base one, references filled in.
 */
function effectiveValues(user: User, env: SecretEnv, path: string, o: { inherit: boolean; target?: Target }) {
  const { visible } = secretListing(user, listEnvs());
  const names = new Map<string, SecretRow>();
  for (const p of o.inherit ? secretSearchPaths(path) : [path])
    for (const s of listSecrets({ path: p })) if (!names.has(s.name)) names.set(s.name, s);
  // reading out is asked as Reveal (a secret) or View (a plain value), of each name and of every one it refers to
  const ip = new Interpolator(false, o.target ? [{ type: o.target.type, id: o.target.id }] : [], {
    of: { secret_environment: env.id === BASE_ENV ? '' : env.slug, secret_path: path },
  });
  const envs = new Map(listEnvs().map((e) => [e.id, e]));
  const values: Record<string, string> = {};
  const secretNames = new Set<string>();
  const secret: string[] = [];
  const checked = new Set<string>();
  for (const name of [...names.keys()].sort()) {
    const text = ip.text(secretRef(name));
    if (!ip.used.get(name)?.secret_id) continue;
    for (const [ref, u] of ip.used) {
      if (checked.has(ref)) continue;
      // one of Core's own secrets inside a value (by its key, `/NAME`): read out as a base secret of that name is
      if (u.source === 'core' && ref.startsWith('/')) {
        checked.add(ref);
        requireReveal(user, envs.get(BASE_ENV)!, ref);
        secretNames.add(ref);
      }
      if (!u.secret_id) continue;
      checked.add(ref);
      const s = secretById(u.secret_id)!;
      const holder = envs.get(u.env_id)!;
      // a refusal says no name they may not know of: the folder it is in, when that is this one or one above it
      const said = visible(s) ? keyOfSecret(s) : secretSearchPaths(path).includes(s.path) ? s.path : path;
      if (s.is_secret) {
        requireReveal(user, holder, keyOfSecret(s), said);
        secretNames.add(keyOfSecret(s));
      } else requireSecret(user, holder, keyOfSecret(s), 'View', said);
    }
    values[name] = text;
    // a secret, or a plain value that holds one: what a reader of its output must never be shown
    if (ip.redactList().some((x) => x === text)) secret.push(name);
  }
  return { values, secret, secretNames: [...secretNames], skipped: [...ip.missing].filter((n) => !names.has(n) || visible(names.get(n)!)) };
}

/**
 * Deleting or moving a secret takes its value out of every environment at once, with no draft to approve.
 * Where one of them is protected that is nobody's to do alone, an admin's neither: only inside their break-glass
 * window, where it is counted and written to the audit log like every other action that went through.
 */
function passProtected(user: User, guarded: SecretEnv[], key: string, operation: string) {
  if (!guarded.length) return;
  const bg = ownBreakGlass(user);
  if (!bg)
    throw new HttpError(409, { code: 'err.secrets.removeProtectedFirst', params: { key, envs: guarded.map((e) => e.name).join(', ') } });
  for (const e of guarded) noteBypass(bg, user, { type: 'SecretEnvironment', id: e.id, name: e.name }, operation, { names: [key] });
}

// ------------------------------------------------------------------ the calls
export function startSecretRotation() {
  dropGoneRotationEnvs();
  setInterval(() => {
    try {
      runDueRotations();
    } catch (e) {
      log.error('Secret rotation did not run', e);
    }
  }, 60_000).unref();
}

export function registerSecretsApi() {
  onSecretChangeApplied(afterChange);
  registerEnvironments();
  registerSecretValues();
  registerReadingOne();
  registerHistory();
  registerUsage();
  registerInOut();
  registerAccess();
}

/** Secret environments: listed, made, changed, deleted and their keys rotated. */
function registerEnvironments() {
  read(
    'ListSecretEnvironments',
    (_p, ctx) => {
      const envs = listEnvs();
      const grants = isAdmin(ctx.user) ? [] : secretGrantsOf(ctx.user);
      const counts = new Map(
        core.db
          .all<{ env_id: string; n: number }>(
            "SELECT env_id, COUNT(DISTINCT secret_id) AS n FROM secret_versions WHERE superseded_at IS NULL AND removed = 0 AND target_type = '' GROUP BY env_id",
          )
          .map((r) => [r.env_id, r.n]),
      );
      const pending = new Map(
        core.db
          .all<{ env_id: string; n: number }>("SELECT env_id, COUNT(*) AS n FROM secret_changes WHERE status = 'pending' GROUP BY env_id")
          .map((r) => [r.env_id, r.n]),
      );
      return {
        environments: envs.map((e) => ({
          id: e.id,
          slug: e.slug,
          name: e.name,
          position: e.position,
          protected: e.protected,
          base: e.id === BASE_ENV,
          created_at: e.created_at,
          updated_at: e.updated_at,
          secrets: counts.get(e.id) ?? 0,
          pending: pending.get(e.id) ?? 0,
          may: mostIn(ctx.user, e, grants),
          ...(isAdmin(ctx.user) ? { data_key_id: e.data_key_id } : {}),
        })),
        // a fresh install has only the base one: these are offered, never made by themselves
        suggested: envs.length === 1 ? ['Development', 'Staging', 'Production'] : [],
      };
    },
    {
      summary:
        'Every secret environment, the base one first, with how many secrets have a value in it, how many changes wait, and the most you may do somewhere in it (`may`: level and Reveal).',
    },
  );
  write(
    'CreateSecretEnvironment',
    (p: { name?: string; slug?: string; protected?: boolean; position?: number }, ctx) => {
      requireEnvironmentManager(ctx.user);
      const e = createEnv(p);
      recordWrite(
        'CreateSecretEnvironment',
        SYS,
        ctx.user,
        `Made the secret environment ${e.name} (${e.slug})${e.protected ? ', protected' : ''}`,
      );
      return { id: e.id, slug: e.slug, name: e.name, protected: e.protected, position: e.position };
    },
    {
      summary:
        'Make a secret environment with its own data key. Admins, or a role that manages secret environments (`secrets.environments.manage`).',
      params: { name: 'string', slug: 'string?', protected: 'boolean?' },
    },
  );
  write(
    'UpdateSecretEnvironment',
    (p: { env?: string; name?: string; protected?: boolean; position?: number }, ctx) => {
      requireEnvironmentManager(ctx.user);
      const cur = envOf(p.env);
      if (cur.id === BASE_ENV && p.protected) throw new HttpError(400, { code: 'err.secrets.baseIsNeverProtected' });
      // unprotecting is someone else's to decide (or a break-glass window's). What else the call asks for
      // (a name, a place in the order) is made first: it weakens nothing
      const unprotect = p.protected === false && cur.protected;
      const said = (e: typeof cur, weaker: string[] = []) =>
        recordWrite(
          'UpdateSecretEnvironment',
          SYS,
          ctx.user,
          `Changed the secret environment ${cur.name}${p.name !== undefined && e.name !== cur.name ? `: named ${e.name}` : ''}${e.protected !== cur.protected ? `: ${e.protected ? 'protected (its changes wait for approval; a grant must name it)' : 'no longer protected'}` : ''}`,
          {},
          {
            target: { type: 'SecretEnvironment', id: cur.id, name: e.name },
            details: {
              policy: 'secret_environment',
              env: cur.slug,
              ...(e.protected !== cur.protected ? { changes: [e.protected ? 'protected' : 'unprotected'] } : {}),
              ...(weaker.length ? { reason: `weakened: ${weaker.join(', ')}` } : {}),
            },
          },
        );
      let e = updateEnv(cur, { name: p.name, protected: unprotect ? undefined : p.protected, position: p.position });
      if (unprotect) {
        let weaker: string[];
        try {
          weaker = holdProtection(
            'UpdateSecretEnvironment',
            { type: 'SecretEnvironment', id: cur.id },
            { env: cur.slug, protected: false },
            ctx.user,
            undefined,
          );
        } catch (held) {
          if (e.name !== cur.name || e.position !== cur.position) said(e);
          throw held;
        }
        e = updateEnv(e, { protected: false });
        said(e, weaker);
      } else said(e);
      return { id: e.id, slug: e.slug, name: e.name, protected: e.protected, position: e.position };
    },
    {
      summary:
        'Rename, reorder, protect or unprotect a secret environment. Unprotecting one answers 202 with `approval_request`: someone else decides it under its approval policy (the admins when it has none), or an admin does it inside a break-glass window. Admins, or a role that manages secret environments (`secrets.environments.manage`).',
      params: { env: 'string', name: 'string?', protected: 'boolean?', position: 'number?' },
    },
  );
  write(
    'DeleteSecretEnvironment',
    (p: { env?: string; confirm?: string }, ctx) => {
      requireEnvironmentManager(ctx.user);
      const e = envOf(p.env);
      if (e.id === BASE_ENV) throw new HttpError(400, { code: 'err.secrets.baseStays' });
      if (p.confirm !== e.slug) throw new HttpError(400, { code: 'err.secrets.confirmWithSlug', params: { slug: e.slug } });
      const users = (['Server', 'Swarm', 'App'] as const).flatMap((t) =>
        allResources(t)
          .filter((r) => (r.config as { secret_environment?: string }).secret_environment === e.slug)
          .map((r) => `${t.toLowerCase()} ${r.name}`),
      );
      if (users.length)
        throw new HttpError(409, {
          code: 'err.secrets.environmentInUse',
          params: { name: e.name, users: users.slice(0, 8).join(', '), n: users.length },
        });
      // deleting a protected environment takes its protection with it (made again under the same name it is anyone's)
      if (e.protected)
        holdProtection(
          'DeleteSecretEnvironment',
          { type: 'SecretEnvironment', id: e.id },
          { env: e.slug, confirm: e.slug },
          ctx.user,
          undefined,
          { deleted: true },
        );
      const gone = deleteEnv(e);
      // the share links made from its values ended with it (secret-shares.ts): said in the audit log, by this admin
      noteEndedShares(ctx.user);
      recordWrite(
        'DeleteSecretEnvironment',
        SYS,
        ctx.user,
        `Deleted the secret environment ${e.name} (${e.slug}) and destroyed its data key: ${gone.versions} version${gone.versions === 1 ? '' : 's'} of ${gone.secrets} secret${gone.secrets === 1 ? '' : 's'} can no longer be read`,
      );
      return { ok: true, ...gone };
    },
    {
      summary:
        'Delete a secret environment and destroy its data key: every value it held is unreadable from then on. `confirm` is its slug. A protected one answers 202 with `approval_request`: someone else decides it, as for unprotecting it. Admins, or a role that manages secret environments (`secrets.environments.manage`).',
      params: { env: 'string', confirm: 'string' },
    },
  );
  write(
    'RotateEnvironmentKey',
    (p: { env?: string }, ctx) => {
      requireAdmin(ctx.user);
      if (secretsPasswordSet() && !revealUnlocked(ctx.user)) throw new HttpError(403, { code: 'err.secrets.unlockFirst' });
      const e = envOf(p.env);
      const n = rotateEnvKey(e);
      const after = envOf(e.id);
      const summary = `Made a new data key for the secret environment ${e.name} (${e.data_key_id} → ${after.data_key_id}) and sealed its ${n} value${n === 1 ? '' : 's'} again with it`;
      const done = recordWrite('RotateEnvironmentKey', SYS, ctx.user, summary);
      audit({
        type: 'vault.rotated',
        actor: ctx.user,
        summary,
        run_id: done.id,
        target: { type: 'SecretEnvironment', id: e.slug, name: e.name },
        data: { operation: 'RotateEnvironmentKey', env: e.slug, count: n, was: e.data_key_id, key: after.data_key_id },
      });
      return { ok: true, resealed: n, data_key_id: after.data_key_id };
    },
    {
      summary:
        "Seal one environment's values again under a new data key (after its key may have leaked). Admins only; needs unlocked secrets once a secrets password is set.",
      params: { env: 'string' },
    },
  );
}

/** Values: set, made, generated, moved, deleted, and their settings. */
function registerSecretValues() {
  read(
    'CountStoredSecrets',
    (_p, ctx) => {
      const { visible } = secretListing(ctx.user, listEnvs());
      let total = 0;
      const names = core.db.iterate<{ path: string; name: string; is_secret: number }>(
        'SELECT path, name, is_secret FROM secrets WHERE deleted_at IS NULL',
      );
      for (const { path, name, is_secret } of names) {
        if (visible({ path, name, is_secret: !!is_secret })) total++;
      }
      return { total };
    },
    { summary: 'Count the names visible to you across all folders, including plain variables. Each name counts once across environments.' },
  );
  read(
    'ListStoredSecrets',
    (p: { env?: string; path?: string; recursive?: boolean }, ctx) => {
      const envs = p.env !== undefined && p.env !== null ? [envOf(p.env)] : listEnvs();
      const listing = secretListing(ctx.user, envs);
      const path = p.path === undefined ? undefined : pathOf(p.path);
      const visible = listSecrets().filter(listing.visible);
      const here =
        path === undefined
          ? visible
          : visible.filter((s) => s.path === path || (p.recursive && (path === '/' || s.path.startsWith(`${path}/`))));
      // the folders right under this one that hold something this person may see
      const under = path ?? '/';
      const folders = new Map<string, number>();
      for (const s of visible) {
        if (s.path === under || !(under === '/' ? s.path.startsWith('/') : s.path.startsWith(`${under}/`))) continue;
        const next = s.path.slice(under === '/' ? 1 : under.length + 1).split('/')[0];
        const f = under === '/' ? `/${next}` : `${under}/${next}`;
        folders.set(f, (folders.get(f) ?? 0) + 1);
      }
      const ids = here.map((s) => s.id);
      const versions = listedVersions(ids);
      const uses = useCounts(ids);
      return {
        path: under,
        folders: [...folders]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([f, n]) => ({ path: f, name: f.slice(f.lastIndexOf('/') + 1), secrets: n })),
        secrets: here.map((s) => listing.describe(s, versions.get(s.id) ?? [], uses.get(s.id) ?? 0)),
      };
    },
    {
      summary:
        "The secrets of a folder (or all), with where each has a value. A secret's value is never in this answer, for anyone: RevealSecret reads one. Plain values are shown.",
      params: { env: 'string?', path: 'string?', recursive: 'boolean?' },
    },
  );
  read(
    'GetSecret',
    (p: { path?: string; name?: string; id?: string }, ctx) => {
      const s = secretOf(p);
      const envs = listEnvs();
      const listing = secretListing(ctx.user, envs);
      if (!listing.visible(s)) throw new HttpError(404, { code: 'err.secrets.noSecret', params: { key: String(p.id ?? keyOfSecret(s)) } });
      const uses = usesOfSecret(s.id);
      const next = nextRotation(s);
      return {
        ...listing.describe(s, listedVersions([s.id]).get(s.id) ?? [], uses.length),
        next_rotation: next ? next.getTime() : null,
        used_by: uses
          .filter((u) => can(ctx.user, { type: u.resource_type, id: u.resource_id }, 'View'))
          .map((u) => {
            const r = findResource(u.resource_type, u.resource_id);
            return {
              target: { type: u.resource_type, id: u.resource_id },
              name: r?.name ?? u.resource_id,
              ref: u.ref,
              env: envs.find((e) => e.id === u.env_id)?.slug ?? u.env_id,
              deployed_at: u.deployed_at,
              changed: r ? changedSecrets(r).includes(u.ref) : false,
            };
          }),
        pending: changesOut(
          listChanges({ status: 'pending', secret_id: s.id }).concat(
            listChanges({ status: 'pending' }).filter((c) => c.items.some((i) => !i.secret_id && i.path === s.path && i.name === s.name)),
          ),
          ctx.user,
          envs,
        ),
      };
    },
    {
      summary: 'One secret: what it is, where it has a value (digests, never a secret value), what uses it, what waits.',
      params: { path: 'string', name: 'string' },
    },
  );

  const setSecrets = (
    p: { env?: string; target?: unknown; changes?: SecretChangeInput[]; comment?: string; source?: string },
    ctx: ApiContext,
    source?: ChangeSource,
    generator?: SecretGenerator,
  ) => {
    const env = envOf(p.env);
    const target = targetOf(p.target, ctx.user);
    if (!Array.isArray(p.changes) || !p.changes.length) throw new HttpError(400, { code: 'err.secrets.nothingToChange' });
    const items: ChangeItem[] = p.changes.map((c) => {
      const path = pathOf(c?.path);
      const name = nameOf(c?.name);
      const base = {
        path,
        name,
        ...(target ? { target: { type: target.type, id: target.id } } : {}),
        is_secret: c.is_secret,
        description: c.description,
        generator,
      };
      if (c.remove) return { ...base, remove: true };
      if (c.generate) return { ...base, value: generateValue(c.generate === true ? findSecret(path, name)?.generator : c.generate) };
      // what a list shows in a secret's place is not a value: sent back, it would overwrite the secret with eight stars
      if (c.value === '********' && c.is_secret !== false && findSecret(path, name)?.is_secret !== false)
        throw new HttpError(400, { code: 'err.secrets.thatIsTheMask', params: { key: secretKey(path, name) } });
      return { ...base, value: c.value };
    });
    requireWriteAll(ctx.user, env, items);
    const plain = stayPlain(items);
    return resultOut(submitChange({ env, items, user: ctx.user, source: source ?? sourceOf(ctx, p), comment: p.comment }), ctx.user, plain);
  };
  write(
    'SetSecrets',
    (
      p: {
        env?: string;
        target?: { type: 'Server' | 'Swarm'; id: string };
        changes: SecretChangeInput[];
        comment?: string;
        source?: string;
      },
      ctx,
    ) => setSecrets(p, ctx),
    {
      summary:
        'One change to an environment: set, generate or remove values of names in folders. Needs Manage on each. In a protected environment the change waits (status "pending", with its `approval_id`) until someone else approves its request. With `target`, the values are for that server or swarm only (base environment). `is_secret: true` makes a name that is plain a secret, with every earlier version of it (Manage wherever it has a value); left out, a new name is a secret and any other stays what it is. `plain` in the answer: the names that stay plain values, which everyone with View on them reads.',
      params: {
        env: 'string',
        changes: '[{ path, name, value? | generate? | remove?, is_secret?, description? }]',
        target: '{ type: "Server" | "Swarm", id }?',
        comment: 'string?',
        source: 'string?',
      },
    },
  );
  write(
    'CreateSecret',
    (
      p: {
        path?: string;
        name?: string;
        env?: string;
        value?: string;
        generate?: boolean | Partial<SecretGenerator>;
        is_secret?: boolean;
        description?: string;
        generator?: Partial<SecretGenerator>;
      },
      ctx,
    ) => {
      const path = pathOf(p.path);
      const name = nameOf(p.name);
      requireSecret(ctx.user, envOf(p.env), secretKey(path, name), 'Manage');
      if (findSecret(path, name)) throw new HttpError(409, { code: 'err.secrets.exists', params: { key: secretKey(path, name) } });
      const generator = p.generator ? normGenerator(p.generator) : undefined;
      const value = p.generate ? generateValue(p.generate === true ? generator : p.generate) : (p.value ?? '');
      const r = setSecrets(
        { env: p.env, changes: [{ path, name, value, is_secret: p.is_secret !== false, description: p.description }] },
        ctx,
        undefined,
        generator,
      );
      const s = findSecret(path, name);
      return { ...r, id: s?.id ?? null, key: secretKey(path, name) };
    },
    {
      summary: 'Make a secret (or a plain value, `is_secret: false`) with its first value in an environment (default: base).',
      params: {
        path: 'string',
        name: 'string',
        env: 'string?',
        value: 'string?',
        generate: 'boolean | generator?',
        is_secret: 'boolean?',
        description: 'string?',
      },
    },
  );
  write(
    'GenerateSecretValue',
    (p: { path?: string; name?: string; env?: string; target?: unknown; generator?: Partial<SecretGenerator> }, ctx) => {
      const s = secretOf(p);
      const r = setSecrets(
        {
          env: p.env,
          target: p.target,
          changes: [{ path: s.path, name: s.name, generate: p.generator ? normGenerator(p.generator) : normGenerator(s.generator) }],
        },
        ctx,
        'generate',
      );
      return r;
    },
    {
      summary:
        'A new random value for a secret in an environment, made by its generator (or the one given): password, hex, base64url, uuid or words. The value is not in the answer.',
      params: { path: 'string', name: 'string', env: 'string', generator: '{ kind, length?, alphabet? }?' },
    },
  );
  write(
    'DeleteSecret',
    (p: { path?: string; name?: string; id?: string }, ctx) => {
      const s = secretOf(p);
      const envs = listEnvs();
      const cur = currentVersions(s.id);
      const key = keyOfSecret(s);
      const holding = envs.filter((e) => cur.some((v) => v.env_id === e.id));
      for (const e of holding.length ? holding : [envOf(BASE_ENV)]) requireSecret(ctx.user, e, key, 'Manage');
      // where changes wait, a deletion is a change like any other: its value is removed there first (a change that waits)
      const guarded = holding.filter((e) => e.protected);
      passProtected(ctx.user, guarded, key, 'DeleteSecret');
      for (const e of holding) {
        const items = cur
          .filter((v) => v.env_id === e.id)
          .map((v) => ({
            path: s.path,
            name: s.name,
            remove: true,
            ...(v.target_type ? { target: { type: v.target_type, id: v.target_id } } : {}),
          }));
        submitChange({ env: e, items, user: ctx.user, source: sourceOf(ctx, p), comment: `Deleted ${key}`, apply: true });
      }
      markDeleted(s);
      recordWrite(
        'DeleteSecret',
        SYS,
        ctx.user,
        `Deleted ${s.is_secret ? 'the secret' : 'the value'} ${key}${holding.length ? ` (it had a value in ${holding.map((e) => e.name).join(', ')})` : ''}`,
      );
      return { ok: true } as const;
    },
    {
      summary:
        'Delete a secret: its value is removed in every environment (each a version, so a restore brings it back). Needs Manage on it in each.',
      params: { path: 'string', name: 'string' },
    },
  );
  write(
    'MoveSecret',
    (p: { path?: string; name?: string; id?: string; to_path?: string; to_name?: string }, ctx) => {
      const s = secretOf(p);
      const to_path = pathOf(p.to_path ?? s.path);
      const to_name = nameOf(p.to_name ?? s.name);
      const from = keyOfSecret(s);
      const to = secretKey(to_path, to_name);
      const holding = listEnvs().filter((e) => currentVersions(s.id).some((v) => v.env_id === e.id));
      for (const e of holding.length ? holding : [envOf(BASE_ENV)]) {
        requireSecret(ctx.user, e, from, 'Manage');
        requireSecret(ctx.user, e, to, 'Manage');
      }
      if (from === to) return { ok: true, key: to };
      // its history goes with it: a place where the mover holds Reveal gives them no value they may not read here
      const versions = listVersions(s.id).filter((v) => !v.removed);
      for (const e of envsWithValues(s)) {
        const sealed = s.is_secret || versions.some((v) => v.env_id === e.id && v.sealed);
        if (sealed && secretsPermission(ctx.user, e, to).reveal) requireReveal(ctx.user, e, from);
      }
      const guarded = holding.filter((e) => e.protected);
      passProtected(ctx.user, guarded, from, 'MoveSecret');
      moveSecret(s, to_path, to_name);
      recordWrite(
        'MoveSecret',
        SYS,
        ctx.user,
        `Moved ${from} to ${to}. What names it as ${secretRef(s.name)} from another folder, or as ${secretRef(from)}, no longer finds it`,
      );
      for (const u of usesOfSecret(s.id)) if (u.resource_type === 'App') noteSecretsChanged(u.resource_type, u.resource_id);
      return { ok: true, key: to };
    },
    {
      summary:
        'Move a secret to another folder, or rename it. Its history goes with it. Needs Manage on both places in every environment it has a value in.',
      params: { path: 'string', name: 'string', to_path: 'string?', to_name: 'string?' },
    },
  );
  write(
    'UpdateSecretSettings',
    (
      p: {
        path?: string;
        name?: string;
        id?: string;
        description?: string;
        is_secret?: boolean;
        generator?: Partial<SecretGenerator>;
        rotation?: Partial<SecretRotation>;
      },
      ctx,
    ) => {
      const s = secretOf(p);
      const key = keyOfSecret(s);
      const envs = listEnvs();
      const holding = envs.filter((e) => currentVersions(s.id).some((v) => v.env_id === e.id));
      const writable = envs.filter((e) => canSecret(ctx.user, e, key, 'Manage'));
      if (!writable.length) requireSecret(ctx.user, envOf(BASE_ENV), key, 'Manage');
      const said: string[] = [];
      let rotation: SecretRotation | undefined;
      if (p.rotation !== undefined) {
        const schedule = String(p.rotation.schedule ?? '').trim();
        const slugs = [...new Set((p.rotation.envs ?? []).map((e) => envOf(e).slug))];
        if (schedule && !scheduleNext(schedule, new Date()))
          throw new HttpError(400, { code: 'err.secrets.rotationSchedule', params: { schedule, error: rotationProblem(schedule) } });
        // a rotation writes values: whoever sets it may write them in every environment it will, and whoever takes one
        // out of it decides over that one too
        const was = s.rotation.schedule ? (s.rotation.envs ?? []) : undefined;
        const inIt = (l: string[]) => (l.length ? envs.filter((e) => l.includes(e.slug)) : holding);
        for (const e of new Set([...inIt(slugs), ...(was ? inIt(was.map((x) => x || BASE_ENV)) : [])]))
          requireSecret(ctx.user, e, key, 'Manage');
        rotation = { schedule, envs: slugs, then: p.rotation.then === 'redeploy' ? 'redeploy' : 'notice' };
        said.push(schedule ? `rotates ${schedule}` : 'no longer rotates');
      }
      const generator = p.generator !== undefined ? normGenerator(p.generator) : undefined;
      // how the next value is made, wherever one is: every environment with a value, and each it is rotated in
      if (generator)
        for (const e of envs)
          if (holding.includes(e) || s.rotation.envs?.some((x) => (x || BASE_ENV) === e.slug)) requireSecret(ctx.user, e, key, 'Manage');
      if (generator) said.push(`generator ${generator.kind}`);
      if (p.description !== undefined) said.push('description');
      if (p.is_secret !== undefined && !!p.is_secret !== s.is_secret) {
        // every version changes with it, those of an environment that has no value now too
        const every = envsWithValues(s);
        for (const e of every) requireSecret(ctx.user, e, key, 'Manage');
        // a plain value is shown to everyone who may read it: making a secret plain is reading it
        if (!p.is_secret) for (const e of every) requireReveal(ctx.user, e, key);
        setSecretKind(s, !!p.is_secret);
        said.push(p.is_secret ? 'now a secret (its values are sealed)' : 'now plain (its values are shown)');
        if (!p.is_secret)
          audit({
            type: 'secret.revealed',
            actor: ctx.user,
            summary: `${ctx.user.username} made the secret ${key} plain: its values are shown to everyone who may read it`,
            target: { type: 'Secret', id: s.id, name: key },
            data: { operation: 'UpdateSecretSettings', count: 1, names: [key], reason: 'made_plain' },
          });
        audit({
          type: 'secret.changed',
          actor: ctx.user,
          summary: `${key} is ${p.is_secret ? 'a secret' : 'plain'} now`,
          target: { type: 'Secret', id: s.id, name: key },
          data: { operation: 'UpdateSecretSettings', is_secret: !!p.is_secret },
        });
      }
      updateSecretMeta(s, { description: p.description, generator, rotation });
      // a schedule set now counts from now
      if (rotation?.schedule) core.db.run('UPDATE secrets SET rotated_at = ? WHERE id = ?', Date.now(), s.id);
      if (said.length) recordWrite('UpdateSecretSettings', SYS, ctx.user, `Changed ${key}: ${said.join(', ')}`);
      return { ok: true };
    },
    {
      summary: "A secret's own settings: its description, whether it is a secret, how its value is generated, when it rotates.",
      params: {
        path: 'string',
        name: 'string',
        description: 'string?',
        is_secret: 'boolean?',
        generator: '{ kind, length?, alphabet? }?',
        rotation: '{ schedule, envs, then: "notice" | "redeploy" }?',
      },
    },
  );
  write(
    'RotateSecretNow',
    (p: { path?: string; name?: string; id?: string }, ctx) => {
      const s = secretOf(p);
      const key = keyOfSecret(s);
      const want = (s.rotation.envs ?? []).length
        ? s.rotation.envs!.map((e) => envOf(e))
        : listEnvs().filter((e) => currentVersions(s.id).some((v) => v.env_id === e.id && !v.target_type));
      for (const e of want) requireSecret(ctx.user, e, key, 'Manage');
      return { ok: true, environments: rotateSecret(s, ctx.user) };
    },
    {
      summary: 'Make a secret again now with its generator, in every environment its rotation names.',
      params: { path: 'string', name: 'string' },
    },
  );
}

/** One value read out (recorded). */
function registerReadingOne() {
  write(
    'RevealSecret',
    (p: { path?: string; name?: string; id?: string; env?: string; target?: unknown; version?: number }, ctx) => {
      const s = secretOf(p);
      const env = envOf(p.env);
      const key = keyOfSecret(s);
      if (s.is_secret && secretsHidden(ctx.user) && !ctx.user.key_scope?.reveal_paths?.length)
        throw new HttpError(404, { code: 'err.secrets.noSecret', params: { key: String(p.id ?? key) } });
      const target = targetOf(p.target, ctx.user);
      requireSecret(ctx.user, env, key, 'View');
      if (s.is_secret) requireReveal(ctx.user, env, key);
      const v =
        p.version !== undefined
          ? versionOf(s.id, env.id, Number(p.version), target?.type ?? '', target?.id ?? '')
          : currentVersion(s.id, env.id, target?.type ?? '', target?.id ?? '');
      if (!v || v.removed) throw new HttpError(404, { code: 'err.secrets.noValueThere', params: { key, env: env.name } });
      // a version sealed while the name was a secret stays one, whatever the name is now
      const sealed = s.is_secret || !!v.sealed;
      if (sealed) requireReveal(ctx.user, env, key);
      const value = openVersion(v);
      if (sealed) {
        // a write: a run that names it, and the audit event beside it (who, which, from where; never the value)
        const summary = `${ctx.user.username} read ${key} in ${env.name}${target ? ` for ${target.type.toLowerCase()} ${target.name}` : ''} (version ${v.version})${ctx.user.key_scope ? ` with the API key ${ctx.user.key_scope.name}` : ''}`;
        const done = recordWrite('RevealSecret', SYS, ctx.user, summary);
        audit({
          type: 'secret.revealed',
          actor: ctx.user,
          summary,
          run_id: done.id,
          target: { type: 'Secret', id: s.id, name: key },
          data: {
            operation: 'RevealSecret',
            count: 1,
            names: [key],
            env: env.slug,
            version: v.version,
            ...(target ? { scope: `${target.type}:${target.name}` } : {}),
            ...(ctx.user.key_scope ? { key_name: ctx.user.key_scope.name } : {}),
          },
        });
      }
      return { key, env: env.slug, version: v.version, is_secret: s.is_secret, value };
    },
    {
      summary:
        'One value as typed. A write: it is recorded (who, which, from where; never the value). Needs Reveal on it and, once a secrets password is set, an unlocked session (UnlockSecrets); an API key reads inside its own reveal paths. Never over MCP.',
      params: { path: 'string', name: 'string', env: 'string', target: '{ type, id }?', version: 'number?' },
    },
  );
}

/** Versions, changes, snapshots: what a value or an environment was, and going back. */
function registerHistory() {
  read(
    'ListSecretVersions',
    (p: { path?: string; name?: string; id?: string; env?: string; target?: unknown }, ctx) => {
      const s = secretOf(p);
      const envs = listEnvs();
      const listing = secretListing(ctx.user, envs);
      if (!listing.visible(s)) throw new HttpError(404, { code: 'err.secrets.noSecret', params: { key: String(p.id ?? keyOfSecret(s)) } });
      const env = p.env !== undefined && p.env !== null ? envOf(p.env) : undefined;
      const target = targetOf(p.target, ctx.user);
      const readable = new Map(envs.filter((e) => listing.canRead(e, s)).map((e) => [e.id, e.slug]));
      const versions = listVersions(s.id, env?.id, target).filter(
        (v) => readable.has(v.env_id) && seesTarget(ctx.user, v.target_type, v.target_id),
      );
      const author = authorsOf(versions.map((v) => v.created_by));
      return versions.map((v) => ({ ...versionOut(v, s, author), env: readable.get(v.env_id)! }));
    },
    {
      summary: "A secret's versions, newest first: who wrote each, when, in which change, its digest. No secret value.",
      params: { path: 'string', name: 'string', env: 'string?' },
    },
  );
  read(
    'DiffSecretVersions',
    (
      p: { path?: string; name?: string; id?: string; env?: string; target?: unknown; from?: number; to?: number; values?: boolean },
      ctx,
    ) => {
      const s = secretOf(p);
      const env = envOf(p.env);
      const key = keyOfSecret(s);
      if (s.is_secret && secretsHidden(ctx.user))
        throw new HttpError(404, { code: 'err.secrets.noSecret', params: { key: String(p.id ?? key) } });
      requireSecret(ctx.user, env, key, 'View');
      const target = targetOf(p.target, ctx.user);
      const get = (n: unknown) => {
        const v = versionOf(s.id, env.id, Number(n), target?.type ?? '', target?.id ?? '');
        if (!v) throw new HttpError(404, { code: 'err.secrets.noVersion', params: { key, version: String(n) } });
        return v;
      };
      const a = get(p.from);
      const b = get(p.to);
      const side = (v: VersionRow) => ({
        version: v.version,
        digest: short(v.digest),
        removed: !!v.removed,
        created_at: v.created_at,
        created_by: username(v.created_by),
      });
      let values;
      if (p.values) {
        // values only for who may read them, and each such read is recorded
        if (s.is_secret || a.sealed || b.sealed) {
          requireReveal(ctx.user, env, key);
          audit({
            type: 'secret.revealed',
            actor: ctx.user,
            summary: `${ctx.user.username} compared the values of ${key} in ${env.name} (versions ${a.version} and ${b.version})`,
            target: { type: 'Secret', id: s.id, name: key },
            data: {
              operation: 'DiffSecretVersions',
              count: 1,
              names: [key],
              env: env.slug,
              from: String(a.version),
              to: String(b.version),
            },
          });
        }
        values = { from: a.removed ? null : openVersion(a), to: b.removed ? null : openVersion(b) };
      }
      return {
        key,
        env: env.slug,
        from: side(a),
        to: side(b),
        same: a.removed === b.removed && a.digest === b.digest,
        ...(values ? { values } : {}),
      };
    },
    {
      summary:
        'Two versions of a secret compared by digest (the same, or not). With `values: true` and Reveal, the two values too (recorded as a read).',
      params: { path: 'string', name: 'string', env: 'string', from: 'number', to: 'number', values: 'boolean?' },
    },
  );
  write(
    'RollbackSecret',
    (p: { path?: string; name?: string; id?: string; env?: string; target?: unknown; to_version?: number; comment?: string }, ctx) => {
      const s = secretOf(p);
      const env = envOf(p.env);
      const key = keyOfSecret(s);
      const target = targetOf(p.target, ctx.user);
      const v = versionOf(s.id, env.id, Number(p.to_version), target?.type ?? '', target?.id ?? '');
      if (!v) throw new HttpError(404, { code: 'err.secrets.noVersion', params: { key, version: String(p.to_version) } });
      // put back into a name that is plain now, a sealed value would be shown
      if (v.sealed && !s.is_secret) requireReveal(ctx.user, env, key);
      const item: ChangeItem = {
        path: s.path,
        name: s.name,
        ...(target ? { target: { type: target.type, id: target.id } } : {}),
        ...(v.removed ? { remove: true } : { value: openVersion(v) }),
      };
      requireWriteAll(ctx.user, env, [item]);
      return resultOut(
        submitChange({
          env,
          items: [item],
          user: ctx.user,
          source: 'rollback',
          comment: p.comment,
          note: { code: 'rollback', version: v.version },
        }),
        ctx.user,
      );
    },
    {
      summary:
        "A secret's value put back to what an earlier version held: written as a new version (history is never rewritten). Waits where the environment is protected.",
      params: { path: 'string', name: 'string', env: 'string', to_version: 'number' },
    },
  );
  read(
    'ListSecretChanges',
    (p: { env?: string; status?: ChangeRow['status']; path?: string; name?: string; limit?: number; before?: number }, ctx) => {
      const envs = listEnvs();
      const env = p.env !== undefined && p.env !== null ? envOf(p.env) : undefined;
      const s = p.name ? findSecret(pathOf(p.path), nameOf(p.name)) : undefined;
      if (p.name && !s) return [];
      // a change with no line for the reader is an admin's only
      const linesOf = linesFor(ctx.user, envs);
      const only = isAdmin(ctx.user) ? undefined : (c: ChangeRow) => linesOf(c).length > 0;
      const changes = listChanges({ env_id: env?.id, status: p.status, secret_id: s?.id, limit: p.limit, before: p.before, only });
      return changesOut(changes, ctx.user, envs);
    },
    {
      summary: 'The changes of an environment (or all), newest first: who, when, which names, applied or waiting. No values.',
      params: { env: 'string?', status: 'string?', limit: 'number?', before: 'number?' },
    },
  );
  write(
    'RevertSecretChange',
    (p: { id?: string; comment?: string }, ctx) => {
      const c = getChange(String(p.id ?? ''));
      if (!c) throw new HttpError(404, { code: 'err.secrets.noChange' });
      if (c.status !== 'applied' || !c.items.length) throw new HttpError(409, { code: 'err.secrets.onlyAppliedReverts' });
      const env = envOf(c.env_id);
      const items: ChangeItem[] = c.items.map((i) => {
        const prev = i.prev_version ? versionOf(i.secret_id, env.id, i.prev_version, i.target_type, i.target_id) : undefined;
        const target = i.target_type ? { target: { type: i.target_type, id: i.target_id } } : {};
        const s = secretById(i.secret_id);
        // the name may be another secret's since: what that change wrote is gone, and nothing else is touched for it
        if (!s) throw new HttpError(409, { code: 'err.secrets.changedSecretGone', params: { key: secretKey(i.path, i.name) } });
        const at = { path: s.path, name: s.name };
        if (prev?.sealed && !s.is_secret) requireReveal(ctx.user, env, keyOfSecret(s));
        return prev && !prev.removed ? { ...at, ...target, value: openVersion(prev) } : { ...at, ...target, remove: true };
      });
      requireWriteAll(ctx.user, env, items);
      return resultOut(
        submitChange({
          env,
          items,
          user: ctx.user,
          source: 'revert',
          comment: p.comment,
          note: { code: 'revert', of: c.ts },
        }),
        ctx.user,
      );
    },
    {
      summary:
        'Undo one applied change: every value it wrote goes back to what it was before it, as new versions. Refused when a secret it wrote is gone, also when another has its name now.',
      params: { id: 'string' },
    },
  );
  // approvals: a waiting change is decided as its request (ApproveRequest, RejectRequest, WithdrawApprovalRequest: modules/approvals.ts)

  write(
    'CreateSecretSnapshot',
    (p: { env?: string; label?: string }, ctx) => {
      const env = envOf(p.env);
      requireSecret(ctx.user, env, '/_', 'Manage');
      const s = createSnapshot(env, String(p.label ?? ''), ctx.user.id);
      recordWrite('CreateSecretSnapshot', SYS, ctx.user, `Named ${env.name} as it is now: ${s.label}`);
      return { id: s.id, env: env.slug, ts: s.ts, label: s.label };
    },
    {
      summary: 'Name an environment as it is now (a label for this moment), to restore to later.',
      params: { env: 'string', label: 'string' },
    },
  );
  read(
    'ListSecretSnapshots',
    (p: { env?: string }, ctx) => {
      const envs = listEnvs();
      const env = p.env !== undefined && p.env !== null ? envOf(p.env) : undefined;
      return listSnapshots(env?.id)
        .filter((s) => {
          const e = envs.find((x) => x.id === s.env_id);
          return !!e && canSecret(ctx.user, e, '/_', 'View');
        })
        .map((s) => ({ id: s.id, env: envs.find((e) => e.id === s.env_id)!.slug, ts: s.ts, label: s.label, made_by: username(s.made_by) }));
    },
    { summary: 'The named moments of an environment (or all).', params: { env: 'string?' } },
  );
  write(
    'DeleteSecretSnapshot',
    (p: { id?: string }, ctx) => {
      const s = getSnapshot(String(p.id ?? ''));
      if (!s) throw new HttpError(404, { code: 'err.secrets.noSnapshot' });
      requireSecret(ctx.user, envOf(s.env_id), '/_', 'Manage');
      core.db.run('DELETE FROM secret_snapshots WHERE id = ?', s.id);
      recordWrite('DeleteSecretSnapshot', SYS, ctx.user, `Removed the snapshot label ${s.label} (no version is removed with it)`);
      return { ok: true };
    },
    { summary: 'Remove a named moment (only the label: every version stays).', params: { id: 'string' } },
  );
  const momentOf = (p: { env?: string; ts?: number; snapshot?: string }) => {
    const env = envOf(p.env);
    if (p.snapshot) {
      const s = getSnapshot(String(p.snapshot));
      if (!s || s.env_id !== env.id) throw new HttpError(404, { code: 'err.secrets.noSnapshot' });
      return { env, ts: s.ts, label: s.label };
    }
    const ts = Number(p.ts);
    if (!Number.isFinite(ts) || ts <= 0 || ts > Date.now()) throw new HttpError(400, { code: 'err.secrets.aMomentInThePast' });
    return { env, ts, label: new Date(ts).toISOString() };
  };
  read(
    'PreviewEnvironmentAt',
    (p: { env?: string; ts?: number; snapshot?: string }, ctx) => {
      const { env, ts } = momentOf(p);
      const { canRead } = secretListing(ctx.user, [env]);
      return {
        env: env.slug,
        ts,
        changes: diffSince(env.id, ts)
          .filter((d) => canRead(env, d) && seesTarget(ctx.user, d.target_type, d.target_id))
          .map((d) => ({
            path: d.path,
            name: d.name,
            key: secretKey(d.path, d.name),
            since: d.since,
            would: d.kind,
            version_then: d.version_then,
            version_now: d.version_now,
            digest_then: short(d.digest_then),
            digest_now: short(d.digest_now),
            ...(d.target_type
              ? { target: { type: d.target_type, id: d.target_id }, target_name: targetName(d.target_type, d.target_id) }
              : {}),
          })),
      };
    },
    {
      summary:
        'How an environment at a moment (a time, or a snapshot) differs from now: what going back would set and remove. Digests only.',
      params: { env: 'string', ts: 'number?', snapshot: 'string?' },
    },
  );
  write(
    'RestoreEnvironment',
    (p: { env?: string; ts?: number; snapshot?: string; comment?: string }, ctx) => {
      const { env, ts, label } = momentOf(p);
      const items = restoreItems(env.id, ts);
      if (!items.length) return { status: 'unchanged', change_id: null };
      // (a name they may not know of is not said)
      const { canRead } = secretListing(ctx.user, [env]);
      if (items.some((i) => !canRead(env, findSecret(i.path, i.name) ?? { ...i, is_secret: true }))) {
        requireSecret(ctx.user, env, '/', 'Manage', '/**');
        throw new HttpError(403, { code: 'err.secrets.youNeedLevel', params: { level: 'Manage', key: '/**', env: env.name } });
      }
      requireWriteAll(ctx.user, env, items);
      // put back into a name that is plain now, a sealed value would be shown
      for (const i of items) if (i.opens) requireReveal(ctx.user, env, secretKey(i.path, i.name));
      const note: ChangeNote = { code: 'restore', at: ts, ...(p.snapshot ? { snapshot: label } : {}) };
      return resultOut(submitChange({ env, items, user: ctx.user, source: 'restore', comment: p.comment, note }), ctx.user);
    },
    {
      summary:
        'Put an environment back as it was at a moment (a time, or a snapshot): one change that writes new versions. Needs Manage on every name it touches; waits where the environment is protected.',
      params: { env: 'string', ts: 'number?', snapshot: 'string?' },
    },
  );
}

/** Where values are used: which apps were deployed with which. */
function registerUsage() {
  read(
    'ListSecretUses',
    (p: { path?: string; name?: string }, ctx) => {
      const envs = listEnvs();
      const listing = secretListing(ctx.user, envs);
      const only = p.name ? findSecret(pathOf(p.path), nameOf(p.name)) : undefined;
      if (p.name && !only) return [];
      const folder = !p.name && p.path !== undefined ? pathOf(p.path) : undefined;
      const changed = new Map<string, string[]>();
      return allUses()
        .filter((u) => !only || u.secret_id === only.id)
        .flatMap((u) => {
          const s = secretById(u.secret_id);
          const r = findResource(u.resource_type, u.resource_id);
          if (!s || s.deleted_at || !r || !listing.visible(s) || !can(ctx.user, { type: r.type, id: r.id }, 'View')) return [];
          if (folder !== undefined && s.path !== folder && !(folder === '/' || s.path.startsWith(`${folder}/`))) return [];
          const k = `${r.type}:${r.id}`;
          if (!changed.has(k)) changed.set(k, changedSecrets(r));
          return [
            {
              id: s.id,
              path: s.path,
              name: s.name,
              key: keyOfSecret(s),
              ref: u.ref,
              target: { type: r.type, id: r.id },
              target_name: r.name,
              env: envs.find((e) => e.id === u.env_id)?.slug ?? u.env_id,
              deployed_at: u.deployed_at,
              changed: changed.get(k)!.includes(u.ref),
            },
          ];
        });
    },
    {
      summary: 'Which apps were deployed with which secrets (one secret, a folder, or all), and whether its value changed since.',
      params: { path: 'string?', name: 'string?' },
    },
  );
  read(
    'ListResourcesWithChangedSecrets',
    (_p, ctx) => {
      const out: { target: { type: string; id: string }; name: string; names: string[] }[] = [];
      for (const type of ['App'] as const) {
        for (const r of allResources(type)) {
          if (!can(ctx.user, { type, id: r.id }, 'View')) continue;
          const names = changedSecrets(r);
          if (names.length) out.push({ target: { type, id: r.id }, name: r.name, names });
        }
      }
      return out;
    },
    { summary: 'The apps running with a value that has changed since their last deploy.' },
  );
}

/** Values in and out as text: export (recorded) and import. */
function registerInOut() {
  write(
    'ExportSecrets',
    (p: { env?: string; path?: string; format?: string; inherit?: boolean; target?: unknown }, ctx) => {
      const env = envOf(p.env);
      const path = pathOf(p.path);
      const format = formatOf(p.format);
      const { values, secret, secretNames, skipped } = effectiveValues(ctx.user, env, path, {
        inherit: p.inherit !== false,
        target: targetOf(p.target, ctx.user),
      });
      if (secretNames.length) {
        const summary = `${ctx.user.username} exported ${secretNames.length} secret${secretNames.length === 1 ? '' : 's'} of ${env.name} from ${path}, values included${ctx.user.key_scope ? ` with the API key ${ctx.user.key_scope.name}` : ''}: ${secretNames.join(', ')}`;
        const done = recordWrite('ExportSecrets', SYS, ctx.user, summary);
        audit({
          type: 'secret.exported',
          actor: ctx.user,
          summary,
          run_id: done.id,
          target: { type: 'SecretEnvironment', id: env.slug, name: env.name },
          data: {
            operation: 'ExportSecrets',
            with_secrets: true,
            env: env.slug,
            path,
            format,
            count: secretNames.length,
            names: secretNames,
            ...(ctx.user.key_scope ? { key_name: ctx.user.key_scope.name } : {}),
          },
        });
      }
      return {
        env: env.slug,
        path,
        format,
        count: Object.keys(values).length,
        names: Object.keys(values),
        secret,
        skipped,
        text: writeOut(values, format),
        values,
      };
    },
    {
      summary:
        "A folder's values in an environment as a process there would get them (the environment's value, else the base one; names from the folders above too unless `inherit: false`), as dotenv, json or yaml. A write: it is recorded with every name. Needs Reveal on each secret and an unlocked session, or an API key's reveal paths.",
      params: { env: 'string', path: 'string?', format: 'dotenv | json | yaml', inherit: 'boolean?' },
    },
  );
  write(
    'ImportSecrets',
    (
      p: {
        env?: string;
        path?: string;
        text?: string;
        format?: string;
        is_secret?: boolean;
        dry_run?: boolean;
        comment?: string;
        target?: unknown;
        source?: string;
      },
      ctx,
    ) => {
      const env = envOf(p.env);
      const path = pathOf(p.path);
      const target = targetOf(p.target, ctx.user);
      const { values, unread } = readIn(String(p.text ?? ''), formatOf(p.format));
      const items: ChangeItem[] = Object.entries(values).map(([name, value]) => ({
        path,
        name: nameOf(name),
        value,
        is_secret: p.is_secret,
        ...(target ? { target: { type: target.type, id: target.id } } : {}),
      }));
      // (a preview of a text with no line it can read says which those are)
      if (!items.length && !(p.dry_run && unread.length)) throw new HttpError(400, { code: 'err.secrets.nothingToChange' });
      requireWriteAll(ctx.user, env, items);
      const plain = stayPlain(items);
      // what it would do, by name: new, changed (by digest) or the same
      const diff: ImportLine[] = items.map((i) => {
        const s = findSecret(i.path, i.name);
        const cur = s ? currentVersion(s.id, env.id, target?.type ?? '', target?.id ?? '') : undefined;
        const made = makesSecret(s, i) ? { made_secret: true } : {};
        return { name: i.name, key: secretKey(i.path, i.name), kind: !cur || cur.removed ? 'new' : 'changed', ...made };
      });
      if (p.dry_run) {
        // the same, by digest: nothing is written, and no value leaves
        const same = new Set(
          items
            .filter((i) => {
              const s = findSecret(i.path, i.name);
              const cur = s ? currentVersion(s.id, env.id, target?.type ?? '', target?.id ?? '') : undefined;
              return !!s && !!cur && !cur.removed && !makesSecret(s, i) && sameValue(s, cur, i.value!);
            })
            .map((i) => i.name),
        );
        return {
          status: 'preview' as const,
          changes: diff.map((d): ImportLine => (same.has(d.name) ? { ...d, kind: 'same' } : d)),
          ...(plain.length ? { plain } : {}),
          unread,
        };
      }
      const r = submitChange({ env, items, user: ctx.user, source: 'import', comment: p.comment });
      const touched = new Set((r.change?.items ?? []).map((i) => i.name));
      return {
        ...resultOut(r, ctx.user, plain),
        changes: diff.map((d): ImportLine => (touched.has(d.name) ? d : { ...d, kind: 'same' })),
        unread,
      };
    },
    {
      summary:
        'Set many values at once from a dotenv, json or yaml text: one change. `dry_run: true` answers what it would do (new, changed, the same) without doing it. A new name is a secret unless `is_secret: false`, and any other stays what it is; `plain` names those that stay plain values, which everyone with View on them reads. `is_secret: true` makes them secrets, with every earlier version (`made_secret`). `unread`: the numbers of the lines of a dotenv text that hold no `NAME=value` Vigil can read, and so are not imported.',
      params: {
        env: 'string',
        path: 'string?',
        text: 'string',
        format: 'dotenv | json | yaml',
        is_secret: 'boolean?',
        dry_run: 'boolean?',
      },
    },
  );
}

/** Who may do what with secrets, and the secrets policy. */
function registerAccess() {
  read(
    'ListSecretGrants',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      const groups = new Map(core.db.all<{ id: string; name: string }>('SELECT id, name FROM user_groups').map((g) => [g.id, g.name]));
      return secretGrants().map((g) => ({
        ...g,
        subject_name:
          g.subject.type === SECRETS_EVERYONE
            ? 'Everyone'
            : g.subject.type === 'User'
              ? (getUser(g.subject.id)?.username ?? '(gone)')
              : (groups.get(g.subject.id) ?? '(gone)'),
      }));
    },
    {
      summary:
        'Who may do what with secrets: every grant (a person, a group or everyone; an environment and a path pattern; a level; Reveal). Admins only.',
    },
  );
  write(
    'SetSecretGrant',
    (p: { subject?: { type?: string; id?: string }; pattern?: string; level?: PermissionLevel; reveal?: boolean }, ctx) => {
      requireAdmin(ctx.user);
      const pattern = checkSecretPattern(p.pattern);
      const env = pattern.slice(0, pattern.indexOf(':'));
      if (env !== '*') envOf(env);
      const level = (p.level ?? 'View') as PermissionLevel;
      if (!PERMISSION_LEVELS.includes(level)) throw new HttpError(400, { code: 'err.secrets.grantLevel' });
      const type = p.subject?.type;
      let id = String(p.subject?.id ?? '');
      let who = 'everyone';
      if (type === 'User') {
        const u = getUser(id) ?? core.db.get<{ id: string }>('SELECT id FROM users WHERE username = ?', id);
        if (!u) throw new HttpError(404, { code: 'err.users.noSuchUser' });
        id = u.id;
        who = getUser(id)?.username ?? id;
      } else if (type === 'UserGroup') {
        const g = core.db.get<{ id: string; name: string }>('SELECT id, name FROM user_groups WHERE id = ? OR name = ?', id, id);
        if (!g) throw new HttpError(404, { code: 'err.usersAdmin.noGroupIdent', params: { ident: id } });
        id = g.id;
        who = `the group ${g.name}`;
      } else if (type === SECRETS_EVERYONE) {
        id = '';
        // everyone reading values as typed is no access control at all
        if (p.reveal) throw new HttpError(400, { code: 'err.secrets.everyoneNeverReveals' });
      } else throw new HttpError(400, { code: 'err.secrets.grantSubject' });
      const specific = JSON.stringify(p.reveal ? ['Reveal'] : []);
      if (level === 'None' && !p.reveal)
        core.db.run(
          'DELETE FROM permissions WHERE user_type = ? AND user_id = ? AND resource_type = ? AND resource_id = ?',
          type,
          id,
          SECRETS_TYPE,
          pattern,
        );
      else {
        core.db.run(
          'INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_type, user_id, resource_type, resource_id) DO UPDATE SET level = excluded.level, specific = excluded.specific',
          newId(),
          type,
          id,
          SECRETS_TYPE,
          pattern,
          level,
          specific,
        );
      }
      recordWrite(
        'SetSecretGrant',
        SYS,
        ctx.user,
        `Secrets ${pattern}: ${who} ${level === 'None' && !p.reveal ? 'no longer has a grant' : `has ${level === 'Operate' ? 'Use' : level}${p.reveal ? ' and Reveal' : ''}`}`,
      );
      return { ok: true };
    },
    {
      summary:
        'Give a person, a group or everyone a level on secrets matching `environment:path pattern` (`production:/shop/**`, `*:/**` for every unprotected environment): None, View, Operate (Use) or Manage, and Reveal. Admins only.',
      params: {
        subject: '{ type: "User" | "UserGroup" | "Everyone", id }',
        pattern: 'string',
        level: 'None | View | Operate | Manage',
        reveal: 'boolean?',
      },
    },
  );
  write(
    'DeleteSecretGrant',
    (p: { id?: string }, ctx) => {
      requireAdmin(ctx.user);
      const g = secretGrants().find((x) => x.id === p.id);
      if (!g) throw new HttpError(404, { code: 'err.secrets.noGrant' });
      core.db.run('DELETE FROM permissions WHERE id = ? AND resource_type = ?', g.id, SECRETS_TYPE);
      recordWrite(
        'DeleteSecretGrant',
        SYS,
        ctx.user,
        `Secrets ${g.pattern}: removed a grant of ${g.level === 'Operate' ? 'Use' : g.level}${g.reveal ? ' and Reveal' : ''}`,
      );
      return { ok: true };
    },
    { summary: 'Remove one grant on secrets. Admins only.', params: { id: 'string' } },
  );
  read(
    'GetSecretsPolicy',
    () => {
      const policy = secretsPolicy();
      const everyone = secretGrants().find((g) => g.subject.type === SECRETS_EVERYONE && g.pattern === EVERYONE_PATTERN);
      return { sharing: policy.sharing, default_use: everyone && rank(everyone.level) >= rank('Operate') ? 'everyone' : 'nobody' } as const;
    },
    {
      summary:
        'The policy for secrets: whether share links are allowed (and for how long at most), and whether everyone may use secrets of unprotected environments.',
    },
  );
  write(
    'SetSecretsPolicy',
    (p: { sharing?: { enabled?: boolean; max_hours?: number; require_sign_in?: boolean }; default_use?: 'everyone' | 'nobody' }, ctx) => {
      requireAdmin(ctx.user);
      const said: string[] = [];
      const before = secretsPolicy();
      if (p.sharing) {
        const after = setSecretsPolicy({
          sharing: {
            ...(p.sharing.enabled !== undefined ? { enabled: !!p.sharing.enabled } : {}),
            ...(p.sharing.max_hours !== undefined ? { max_hours: Number(p.sharing.max_hours) } : {}),
            ...(p.sharing.require_sign_in !== undefined ? { require_sign_in: !!p.sharing.require_sign_in } : {}),
          },
        });
        if (after.sharing.enabled !== before.sharing.enabled)
          said.push(after.sharing.enabled ? 'share links are allowed' : 'share links are turned off (those not yet opened stop working)');
        if (after.sharing.max_hours !== before.sharing.max_hours) said.push(`a share link lasts at most ${after.sharing.max_hours} hours`);
        if (after.sharing.require_sign_in !== before.sharing.require_sign_in)
          said.push(
            after.sharing.require_sign_in ? 'a share link opens only for someone signed in' : 'a share link opens without signing in',
          );
        // turned off: what was shared and not yet opened is destroyed
        if (!after.sharing.enabled) core.db.run('DELETE FROM secret_shares');
      }
      if (p.default_use === 'everyone' || p.default_use === 'nobody') {
        setDefaultUse(p.default_use === 'everyone');
        said.push(
          p.default_use === 'everyone'
            ? 'everyone may use the secrets of unprotected environments'
            : 'nobody may use secrets without a grant of their own',
        );
      }
      if (said.length) recordWrite('SetSecretsPolicy', SYS, ctx.user, `Secrets policy: ${said.join('; ')}`);
      return { ok: true };
    },
    {
      summary:
        'Change the policy for secrets: share links on or off, their longest life, whether opening one needs a sign-in; whether everyone may use secrets of unprotected environments. Admins only.',
      params: { sharing: '{ enabled?, max_hours?, require_sign_in? }?', default_use: 'everyone | nobody ?' },
    },
  );
}

const sameValue = (s: SecretRow, cur: VersionRow, value: string) =>
  s.is_secret ? versionOpens(cur) && openVersion(cur) === value : cur.value === value;

/** The grant every install starts with: everyone may use (and so read the names of) secrets of unprotected environments. */
const EVERYONE_PATTERN = '*:/**';
function setDefaultUse(on: boolean) {
  if (on) {
    core.db.run(
      'INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_type, user_id, resource_type, resource_id) DO UPDATE SET level = excluded.level',
      newId(),
      SECRETS_EVERYONE,
      '',
      SECRETS_TYPE,
      EVERYONE_PATTERN,
      'Operate',
      '[]',
    );
  } else
    core.db.run(
      'DELETE FROM permissions WHERE user_type = ? AND resource_type = ? AND resource_id = ?',
      SECRETS_EVERYONE,
      SECRETS_TYPE,
      EVERYONE_PATTERN,
    );
}
/**
 * At start, once: the default grant. Whoever could save an app could always use every value by name; that stays so
 * for unprotected environments until an admin says otherwise (SetSecretsPolicy `default_use`). Nobody gets a protected
 * environment this way.
 */
export function ensureDefaultSecretGrant() {
  if (core.db.kvGet<boolean>('secrets_default_grant')) return;
  setDefaultUse(true);
  core.db.kvSet('secrets_default_grant', true);
}
