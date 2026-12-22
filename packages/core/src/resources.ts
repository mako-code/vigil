/**
 * Resources, generically: store, read, list, create, update (a partial config merged over the current one and
 * validated by the type's schema), rename, copy, delete. Each type registers its hooks (live state, list facts,
 * create/delete side effects) with defineResourceType; everything else is shared.
 */
import type { InfoOf, PermissionLevelAndSpecifics, Resource, ResourceListItem, ResourceType, User } from '@vigil/shared';
import { CONFIG_SCHEMAS, inferAppSource, matchesPattern, patternProblem, RESOURCE_TYPES, resourceNameProblem } from '@vigil/shared';
import { bus } from './bus.ts';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { forgetRecent, getUser, HttpError, SYSTEM_USER, userForKey } from './users.ts';
import { can, personCan } from './permissions.ts';
import { inKeyWhere, keyOfRef, limitedKey, limitedKeyRef } from './key-scope.ts';
import { configForDb, infoForDb, openConfig, openInfo } from './at-rest.ts';
import { log } from './log.ts';

interface ResourceRow {
  id: string;
  type: string;
  name: string;
  description: string;
  template: number;
  tags: string;
  config: string;
  info: string;
  base_permission: string;
  created_at: number;
  updated_at: number;
}

export interface TypeHooks<T extends ResourceType = ResourceType> {
  /** the live state shown in lists and headers */
  state?: (r: Resource<T>) => string;
  /** facts for list rows and cards */
  listInfo?: (r: Resource<T>) => Record<string, unknown>;
  /** after create (and copy) */
  created?: (r: Resource<T>, user: User) => void | Promise<void>;
  /** before delete; throw to refuse */
  deleting?: (r: Resource<T>, user: User) => void | Promise<void>;
  /** after the config changed */
  updated?: (r: Resource<T>, prev: Resource<T>, user: User) => void | Promise<void>;
  /** normalise a config before it is stored */
  normalize?: (config: any) => any;
}

/**
 * A rule a create, a config change and a rename of a type must pass before anything is stored (throw to refuse).
 * Several modules may add one for the same type; every one is asked. `prev` is undefined on create.
 */
export type SaveGuard<T extends ResourceType = ResourceType> = (
  next: { name: string; config: Resource<T>['config'] },
  prev: Resource<T> | undefined,
  user: User,
) => void;
const saveGuards = new Map<ResourceType, SaveGuard[]>();
export function onSave<T extends ResourceType>(type: T, g: SaveGuard<T>) {
  saveGuards.set(type, [...(saveGuards.get(type) ?? []), g as unknown as SaveGuard]);
}
/**
 * A change about to be stored, asked of the approvals engine (approvals.ts `gateChange`): a config save by a person or
 * a blueprint (never Core's own bookkeeping), a rename, a delete. It throws to hold the change; nothing is stored then.
 */
export type ChangeAsked =
  | { kind: 'config'; prev: Resource; config: unknown; partial: Record<string, unknown>; changed: string[]; user: User }
  | { kind: 'rename'; prev: Resource; name: string; user: User }
  | { kind: 'delete'; prev: Resource; user: User };
let changeGate: ((c: ChangeAsked) => void) | undefined;
export const setChangeGate = (g: (c: ChangeAsked) => void) => void (changeGate = g);

function guardSave(type: ResourceType, next: { name: string; config: unknown }, prev: Resource | undefined, user: User) {
  for (const g of saveGuards.get(type) ?? []) g(next as never, prev as never, user);
}

/**
 * Who a resource's unattended work runs as (schedules, webhooks, auto updates, redeploys after a build, startup
 * runs). It is whoever last saved it: Core records that itself in `info.saved_by` (no API writes info), on every
 * create, config change and rename. An admin's (or the platform's) runs as System; anyone else's runs as them, with
 * their permissions as they are at that moment; a saver who is gone or disabled stops it (null).
 */
export function runnerFor(r: Resource): User | null {
  const { saved_by: by, saved_key } = r.info;
  // nobody known (no evidence when it was backfilled): nobody runs it until someone saves it
  if (!by) return null;
  if (by === 'System') return SYSTEM_USER;
  // saved with a limited API key, it runs as that key (its access and where), never as its whole person;
  // the key revoked or expired, nobody runs it until someone saves it again
  if (saved_key) {
    const k = userForKey(keyOfRef(by, saved_key));
    return k && k.id === by ? k : null;
  }
  const u = getUser(by);
  if (!u || !u.enabled) return null;
  return u.admin || u.super_admin ? SYSTEM_USER : u;
}
/**
 * Whether the last save of a resource was an admin's (or the platform's), whoever it runs as. The GitHub
 * App reads a repository only for such a resource, as only admins browse with it. A record from before Core kept the
 * last saver: its runner, when that is an admin (any later save by someone else would have made them the runner).
 */
export function savedLastByAdmin(r: Resource): { ok: boolean; by?: string } {
  const info = r.info;
  const by = info.last_saved_by ?? info.saved_by;
  if (!by) return { ok: false };
  if (by === 'System') return { ok: true, by: 'Vigil' };
  const u = getUser(by);
  if (!u) return { ok: false, by: 'someone no longer here' };
  // an admin's limited API key is no admin's look
  if (info.last_saved_key) return { ok: false, by: `${u.username}'s limited API key` };
  return { ok: u.enabled && !!(u.admin || u.super_admin), by: u.username };
}
/**
 * Attach is asked of whoever points a resource at a server or a swarm. It must still hold when the
 * resource runs, whoever starts the run (Operate on the resource is theirs to have): checked against the last saver.
 */
export function attachStillHolds(r: Resource, target: { type: ResourceType; id: string }, name: string) {
  const saver = runnerFor(r);
  if (!saver) throw new HttpError(403, { code: 'err.resources.whoeverLastSavedNameIsGone', params: { name: r.name } });
  if (saver.id === 'System') return;
  if (can(saver, target, 'View', 'Attach')) return;
  // saved with a limited key, the key is what lacks it (its where, or its access), not its person: say so
  const ks = limitedKey(saver);
  if (ks && personCan(saver, target, 'View', 'Attach')) {
    throw new HttpError(403, {
      code: 'err.resources.keyWhoLastSavedNoReach',
      params: { key: ks.name, username: saver.username, name: r.name, type: target.type, name2: name },
    });
  }
  throw new HttpError(403, {
    code: 'err.resources.usernameWhoLastSavedNameNo',
    params: { username: saver.username, name: r.name, name2: name },
  });
}

/**
 * Config fields that run nothing (the addresses shown as links, which alerts it sends). A limited key may
 * change these where it may not change what runs.
 */
export const quietField = (k: string) => k === 'links' || /alert/.test(k);

/**
 * A save with a limited API key makes that key the resource's runner (runnerFor), and its runs need Attach
 * on the server or swarm it runs on (attachStillHolds). A key that cannot hold that there would stop the
 * resource for everyone: the save is refused up front, naming the key and the place. `changed` (the config fields
 * the save changes) lets a change of quiet fields only through; undefined is a save of what runs (a rename, files).
 */
export function checkKeySave(r: Pick<Resource, 'name'> & { config: unknown }, user: User, changed?: string[]) {
  const ks = limitedKey(user);
  if (!ks) return;
  if (changed && changed.every(quietField)) return;
  for (const ref of refsOf(r.config as Record<string, unknown>)) {
    if (ref.type !== 'Server' && ref.type !== 'Swarm') continue;
    if (can(user, ref, 'View', 'Attach')) continue;
    const place = core.db.get<{ name: string }>('SELECT name FROM resources WHERE type = ? AND id = ?', ref.type, ref.id)?.name ?? ref.id;
    throw new HttpError(403, {
      code: inKeyWhere(ks.where, ref) ? 'err.resources.keyCannotAttach' : 'err.resources.keyReachesNotPlace',
      params: { key: ks.name, name: r.name, type: ref.type, place },
    });
  }
}
function savedBy(id: string, user: User) {
  core.db.run(
    "UPDATE resources SET info = json_set(info, '$.saved_by', ?, '$.saved_key', ?) WHERE id = ?",
    user.id,
    limitedKeyRef(user),
    id,
  );
}
/**
 * Someone changed what a resource does (its config, its name, its files): from now on it runs as them. An admin's
 * change keeps it running as whoever set it up (never a silent rise to System for stages, commands or files the
 * admin did not write), unless that person can no longer run it: then the admin takes it over.
 */
export function noteSave(r: Resource, user: User) {
  // whoever saved it last, admin or not (savedLastByAdmin): an admin's save approves what it reads with
  // the GitHub App, and anyone else's withdraws that until an admin saves it again
  core.db.run(
    "UPDATE resources SET info = json_set(info, '$.last_saved_by', ?, '$.last_saved_key', ?) WHERE id = ?",
    user.id,
    limitedKeyRef(user),
    r.id,
  );
  // a server has no stages, commands or files of anyone's to inherit: an admin's own save takes it over (one
  // save by a Write user would otherwise withhold Core's tokens from it for good). The platform's save (a sync
  // applying) never does: what a sync touches is not an admin's look at that server.
  const takesOver = r.type === 'Server' && user.id !== 'System';
  // a resource a limited key saved runs as that key; a person's own save (or a Manage key on all resources)
  // takes it over, so what a key could not run runs again
  const cur = getResource(r.type, r.id) as Resource;
  const keySaved = !!cur.info.saved_key && !limitedKey(user);
  if ((user.admin || user.super_admin) && !takesOver && !keySaved && runnerFor(cur) !== null) return;
  savedBy(r.id, user);
}
/**
 * At start, a record that lacks the facts of how it came to be (an admin made it; for a server, an admin chose its
 * address and bound its agent's key) gets them from the evidence of those acts, never from who saved it last, and
 * "made by an admin" only from positive evidence (an absent or changed grant row is not a record of anything; an admin
 * edits grants like any other):
 * - made by an admin: an admin's onboarding key brought a server's agent (the key's `onboarded` list), or the record's own creation in the activity log (Create, Copy, or a deployment from a container) was
 *   the platform's or an admin's (an admin as that person is now); with no such entry (retention took it), only when no
 *   user holds any grant on the record at all;
 * - a server's address chosen by an admin: as made by an admin;
 * - a server's key bound by an admin: an admin's onboarding key brought its agent (the key's `onboarded` list), or an
 *   admin made it and a key is pinned.
 * A wrong "no" fails closed and is one click for an admin to cure (MarkServerSetUpByAdmin). Each server is named in
 * Core's log, with why.
 */
export function backfillOrigin() {
  const creation = (r: Resource) =>
    core.db.get<{ operator: string }>(
      "SELECT operator FROM runs WHERE target_type = ? AND target_id = ? AND (operation IN ('Create' || ?, 'Copy' || ?) OR (? = 'App' AND operation = 'AdoptApp')) ORDER BY start_ts ASC LIMIT 1",
      r.type,
      r.id,
      r.type,
      r.type,
      r.type,
    );
  const anyGrant = (r: Resource) =>
    !!core.db.get("SELECT 1 FROM permissions WHERE user_type = 'User' AND resource_type = ? AND resource_id = ?", r.type, r.id);
  const byAdmin = (operator: string) => {
    if (operator === 'System') return true;
    const u = getUser(operator);
    return !!u && !!(u.admin || u.super_admin);
  };
  let onboarded: Set<string> | undefined;
  const wasOnboarded = (id: string) => {
    onboarded ??= new Set(
      core.db.all<{ data: string }>('SELECT data FROM onboarding_keys').flatMap((k) => {
        try {
          const ids = (JSON.parse(k.data) as { onboarded?: unknown }).onboarded;
          return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
        } catch {
          return [];
        }
      }),
    );
    return onboarded.has(id);
  };
  for (const r of allRows()) {
    const info = r.info as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    let why = 'kept';
    let made = info.created_by_admin === true;
    if (info.created_by_admin === undefined) {
      const c = creation(r);
      // an admin's onboarding key made the server, or claimed one only an admin's record could be: the platform's
      const onboardedHere = r.type === 'Server' && wasOnboarded(r.id);
      // Core's own host is the platform's by definition
      const local = r.type === 'Server' && core.db.kvGet<string>('local_server_id') === r.id;
      // with no creation in the log, a server is not known to be an admin's (grants are no record of it, and
      // groups and all-server levels grant too): false, and MarkServerSetUpByAdmin is the one click that says otherwise
      made = onboardedHere || local || (c ? byAdmin(c.operator) : r.type === 'Server' ? false : !anyGrant(r));
      why = onboardedHere
        ? "an admin's onboarding key brought its agent"
        : local
          ? "it is Core's own host"
          : c
            ? `its creation in the activity log was ${made ? "an admin's or the platform's" : "someone else's"}`
            : r.type === 'Server'
              ? "no creation in the log: not known to be an admin's (an admin can mark it)"
              : made
                ? 'no creation in the log, and nobody holds a grant on it'
                : 'no creation in the log, and a user holds a grant on it';
      patch.created_by_admin = made;
    }
    if (r.type === 'Server') {
      // a key is pinned when it has bytes (text that is not base64 is no key)
      const key = Buffer.from(String((r.config as { public_key?: string }).public_key ?? '').trim(), 'base64').length > 0;
      if (info.address_by_admin === undefined) patch.address_by_admin = made;
      if (info.key_bound_by_admin === undefined) patch.key_bound_by_admin = key && (wasOnboarded(r.id) || made);
      if (Object.keys(patch).length) {
        log.info(
          `Upgrade: server ${r.name}: made by an admin ${made}, key bound by an admin ${patch.key_bound_by_admin ?? info.key_bound_by_admin} (${why})`,
        );
      }
    }
    if (Object.keys(patch).length)
      core.db.run('UPDATE resources SET info = ? WHERE id = ?', infoForDb(r.type, r.id, { ...info, ...patch }), r.id);
  }
}
function allRows(): Resource[] {
  return RESOURCE_TYPES.flatMap((t) => allResources(t) as Resource[]);
}

export function backfillSavedBy() {
  core.db.run(`UPDATE resources SET info = json_set(info, '$.saved_by', COALESCE((
    SELECT u.operator FROM runs u WHERE u.target_type = resources.type AND u.target_id = resources.id
      AND (u.operation IN ('Create' || resources.type, 'Update' || resources.type, 'Rename' || resources.type, 'Copy' || resources.type)
        OR (resources.type = 'App' AND u.operation = 'AdoptApp'))
      -- an admin's rename does not make them the saver (as renameResource does it now)
      AND NOT (u.operation = 'Rename' || resources.type AND EXISTS (SELECT 1 FROM users x WHERE x.id = u.operator
        AND (json_extract(x.data, '$.admin') = 1 OR json_extract(x.data, '$.super_admin') = 1)))
    ORDER BY u.start_ts DESC LIMIT 1),
    -- else the person Core granted Write and every specific when they created it (non-admins only get that row)
    (SELECT p.user_id FROM permissions p WHERE p.user_type = 'User' AND p.resource_type = resources.type AND p.resource_id = resources.id
      AND p.level = 'Manage' ORDER BY p.rowid LIMIT 1),
    -- else nobody: it runs again once someone saves it (no evidence is never System)
    ''))
    WHERE json_extract(info, '$.saved_by') IS NULL`);
}

const hooks = new Map<ResourceType, TypeHooks>();
export function defineResourceType<T extends ResourceType>(type: T, h: TypeHooks<T>) {
  hooks.set(type, { ...hooks.get(type), ...(h as TypeHooks) });
}
export const hooksFor = (type: ResourceType) => hooks.get(type) ?? {};

/** the names sync files write for the fields that name another resource (sync-format.ts WRITTEN_NAME): the API takes them too */
const CONFIG_ALIASES: Record<string, string> = { server: 'server_id', swarm: 'swarm_id', servers: 'server_ids' };

/**
 * a config's keys are the type's own: an unknown one is refused with its name (it was dropped without a word,
 * so a typo saved an empty field). The names sync files write (`server: local`) are taken for their fields. A key
 * the stored config already holds is let through (a client sending back what it read).
 */
function checkConfigKeys(type: ResourceType, raw: unknown, stored?: Record<string, unknown>): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const shape = (CONFIG_SCHEMAS[type] as { shape?: Record<string, unknown> }).shape;
  if (!shape) return raw;
  const out = { ...(raw as Record<string, unknown>) };
  for (const [alias, key] of Object.entries(CONFIG_ALIASES)) {
    if (!(alias in out) || alias in shape || !(key in shape)) continue;
    if (out[key] !== undefined && JSON.stringify(out[key]) !== JSON.stringify(out[alias]))
      throw new HttpError(400, { code: 'err.resources.giveKeyOrAliasNotBoth', params: { key, alias } });
    out[key] = out[alias];
    delete out[alias];
  }
  const unknown = Object.keys(out).filter((k) => !(k in shape) && !(stored && k in stored));
  if (unknown.length)
    throw new HttpError(400, { code: 'err.resources.notSettings', params: { n: unknown.length, type, unknown: unknown.join(', ') } });
  return out;
}

function parseConfig(type: ResourceType, raw: unknown) {
  const schema = CONFIG_SCHEMAS[type] as { parse: (x: unknown) => unknown };
  // a new app that does not say where its compose comes from: from what it names (inferAppSource)
  if (type === 'App' && raw && typeof raw === 'object' && (raw as { source?: unknown }).source === undefined)
    raw = { ...(raw as object), source: inferAppSource(raw as Record<string, unknown>) };
  try {
    const c = resolveRefs(schema.parse(raw ?? {}) as Record<string, unknown>);
    return hooksFor(type).normalize ? hooksFor(type).normalize!(c) : c;
  } catch (e) {
    const issues = (e as { issues?: { path: (string | number)[]; message: string }[] }).issues;
    throw new HttpError(400, issues ? issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : (e as Error).message);
  }
}

/** Config fields that name other resources are stored as ids; a name given in their place is resolved. */
const REFS: Record<string, ResourceType> = { server_id: 'Server', swarm_id: 'Swarm', build_id: 'Build', server_ids: 'Server' };
function resolveRefs(c: Record<string, unknown>): Record<string, unknown> {
  const fix = (type: ResourceType, v: unknown) => {
    if (typeof v !== 'string' || !v) return v;
    const r = core.db.get<{ id: string }>('SELECT id FROM resources WHERE type = ? AND (id = ? OR name = ?)', type, v, v);
    return r?.id ?? v;
  };
  for (const [k, type] of Object.entries(REFS)) {
    if (Array.isArray(c[k])) c[k] = (c[k] as unknown[]).map((v) => fix(type, v));
    else if (k in c) c[k] = fix(type, c[k]);
  }
  // nested: an image app's build
  const svc = c.service as { build_id?: unknown } | undefined;
  if (svc && typeof svc === 'object' && svc.build_id) svc.build_id = fix('Build', svc.build_id);
  return c;
}

/** Every reference a config makes: the field, the type it points at and the id (after resolveRefs). */
export function refsOf(c: Record<string, unknown>): { field: string; type: ResourceType; id: string }[] {
  const out: { field: string; type: ResourceType; id: string }[] = [];
  for (const [k, type] of Object.entries(REFS)) {
    const v = c[k];
    if (Array.isArray(v)) for (const x of v) typeof x === 'string' && x && out.push({ field: k, type, id: x });
    else if (typeof v === 'string' && v) out.push({ field: k, type, id: v });
  }
  // nested: an image app's build (resolveRefs resolves the same field)
  const svc = c.service as { build_id?: unknown } | undefined;
  if (svc && typeof svc === 'object' && typeof svc.build_id === 'string' && svc.build_id)
    out.push({ field: 'service.build_id', type: 'Build', id: svc.build_id });
  return out;
}

/**
 * The rule for pointing a resource at another: the caller needs Attach on what it points at (a server or a
 * swarm for apps and builds; a build for an image app). A reference that does not resolve is refused. Only references that are new or changed are
 * checked, so an admin's arrangement survives a later edit of something else.
 */
export function checkRefs(config: Record<string, unknown>, prev: Record<string, unknown> | undefined, user: User) {
  const before = new Set((prev ? refsOf(prev) : []).map((r) => `${r.field}:${r.id}`));
  for (const r of refsOf(config)) {
    const target = core.db.get<{ id: string; name: string }>('SELECT id, name FROM resources WHERE type = ? AND id = ?', r.type, r.id);
    if (!target) throw new HttpError(400, { code: 'err.resources.fieldNoTypeNamed', params: { field: r.field, type: r.type, id: r.id } });
    if (before.has(`${r.field}:${r.id}`)) continue;
    if (!can(user, { type: r.type, id: r.id }, 'View', 'Attach')) {
      throw new HttpError(403, { code: 'err.resources.needAttachOn', params: { type: r.type, name: target.name } });
    }
  }
}

/**
 * Perf: every resource of a type, read once and kept until the resources table changes. The
 * monitor, its hooks and the event handlers ask for every app and deployment on each poll and each container change,
 * and reading the rows, checking each config against its schema and resolving its references was most of Core's work
 * at rest. Triggers on the table let a type's list go when one of its rows changes, and every list when a resource is
 * added, removed or renamed (a config's references resolve by name) or a transaction is rolled back; the triggers are
 * temp ones, on Core's own connection (the only one that writes). A config is also kept by its stored text, so a list
 * read again after one row changed checks only that row's config. Every read gets copies of its own: what a caller
 * changes is never what the next one reads.
 */
interface TypeList {
  list: Resource[];
  byId: Map<string, Resource>;
  byName: Map<string, Resource>;
}
const lists = new Map<string, TypeList>();
const parsedConfigs = new Map<string, { text: string; config: unknown }>();
let watchedDb: unknown = null;
function forget(type?: string) {
  if (type) lists.delete(type);
  else {
    lists.clear();
    parsedConfigs.clear();
  }
}
function watchStore() {
  if (watchedDb === core.db.sql) return;
  const sql = core.db.sql;
  sql.function('vigil_resources_changed', (type: unknown, names: unknown) => (forget(names ? undefined : String(type)), 0));
  sql.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS vigil_resources_added AFTER INSERT ON main.resources BEGIN SELECT vigil_resources_changed(NEW.type, 1); END;
    CREATE TEMP TRIGGER IF NOT EXISTS vigil_resources_removed AFTER DELETE ON main.resources BEGIN SELECT vigil_resources_changed(OLD.type, 1); END;
    CREATE TEMP TRIGGER IF NOT EXISTS vigil_resources_renamed AFTER UPDATE OF id, type, name ON main.resources BEGIN SELECT vigil_resources_changed(NEW.type, 1); END;
    CREATE TEMP TRIGGER IF NOT EXISTS vigil_resources_changed AFTER UPDATE ON main.resources BEGIN SELECT vigil_resources_changed(NEW.type, 0); END;
  `);
  core.db.onRollback(() => forget());
  watchedDb = sql;
  forget();
}

/** a copy of JSON-shaped data (plain objects, arrays, values; undefined kept), much cheaper than structuredClone */
function copy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(copy) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v)) o[k] = copy((v as Record<string, unknown>)[k]);
    return o as T;
  }
  return v;
}

function configOf(type: ResourceType, r: ResourceRow): unknown {
  const kept = parsedConfigs.get(r.id);
  if (kept && kept.text === r.config) return copy(kept.config);
  // its secrets are kept sealed (at-rest.ts): opened here, so the rest of Core works with them as typed
  let config: unknown = openConfig(type, r.id, json(r.config, {}));
  try {
    config = parseConfig(type, config);
  } catch {
    // a stored config that no longer parses is shown as stored (the next save checks it)
  }
  parsedConfigs.set(r.id, { text: r.config, config: copy(config) });
  return config;
}

export function rowToResource<T extends ResourceType>(r: ResourceRow): Resource<T> {
  watchStore();
  const type = r.type as T;
  const config = configOf(type, r);
  return {
    id: r.id,
    type,
    name: r.name,
    description: r.description,
    template: !!r.template,
    tags: json<string[]>(r.tags, []),
    config: config as Resource<T>['config'],
    info: openInfo(type, r.id, json(r.info, {})) as Resource<T>['info'],
    base_permission: json<PermissionLevelAndSpecifics>(r.base_permission, { level: 'None', specific: [] }),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function typeList(type: ResourceType): TypeList {
  watchStore();
  let l = lists.get(type);
  if (!l) {
    const list = core.db
      .all<ResourceRow>('SELECT * FROM resources WHERE type = ? ORDER BY name COLLATE NOCASE', type)
      .map((r) => rowToResource(r) as Resource);
    l = { list, byId: new Map(list.map((r) => [r.id, r])), byName: new Map(list.map((r) => [r.name, r])) };
    lists.set(type, l);
  }
  return l;
}

/** Find a resource by id or name (an id first). */
export function findResource<T extends ResourceType>(type: T, idOrName: string): Resource<T> | undefined {
  if (!idOrName) return undefined;
  const l = typeList(type);
  const r = l.byId.get(idOrName) ?? l.byName.get(idOrName);
  return r ? (copy(r) as Resource<T>) : undefined;
}

export function getResource<T extends ResourceType>(type: T, idOrName: string): Resource<T> {
  const r = findResource(type, idOrName);
  if (!r) throw new HttpError(404, { code: 'err.noTypeNamed', params: { type, ref: idOrName } });
  return r;
}

export function allResources<T extends ResourceType>(type: T): Resource<T>[] {
  return typeList(type).list.map((r) => copy(r) as Resource<T>);
}

/** Derive a lookup from one resource type. Writes and rollbacks retire it with the list it was built from.
 * Build only from these rows, without changing them. Reads return a copy of the selected value. */
export function resourceIndex<T extends ResourceType, V>(
  type: T,
  build: (rows: readonly Readonly<Resource<T>>[]) => ReadonlyMap<string, V>,
) {
  const indexes = new WeakMap<TypeList, ReadonlyMap<string, V>>();
  return (key: string): V | undefined => {
    const current = typeList(type);
    let index = indexes.get(current);
    if (!index) {
      index = build(current.list as Resource<T>[]);
      indexes.set(current, index);
    }
    return copy(index.get(key));
  };
}

/** The resources of a type `test` says yes to (copies of them): only those are copied (`test` only reads). */
export function resourcesWhere<T extends ResourceType>(type: T, test: (r: Readonly<Resource<T>>) => boolean): Resource<T>[] {
  return typeList(type)
    .list.filter((x) => test(x as Resource<T>))
    .map((r) => copy(r) as Resource<T>);
}

/**
 * What a batch pattern picks of a type, among the resources the user may read. The pattern is checked
 * first (a part the linear engine does not run is a 400), and only the names the user may read are matched, so a
 * pattern says nothing about the others, not even by its time.
 */
export function batchMatches<T extends ResourceType>(type: T, pattern: string, user: User): Resource<T>[] {
  const problem = patternProblem(pattern);
  if (problem) throw new HttpError(400, { code: 'err.resources.thePatternDoesNotRunProblem', params: { problem } });
  return allResources(type)
    .filter((r) => can(user, { type, id: r.id }, 'View'))
    .filter((r) => matchesPattern(r.name, pattern));
}

export function resourceName(type: ResourceType, id: string): string | undefined {
  return core.db.get<{ name: string }>('SELECT name FROM resources WHERE type = ? AND id = ?', type, id)?.name;
}

export function stateOf(r: Resource): string {
  return hooksFor(r.type).state?.(r) ?? 'Unknown';
}

export function toListItem<T extends ResourceType>(r: Resource<T>): ResourceListItem<T> {
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    description: r.description,
    template: r.template,
    tags: r.tags,
    state: stateOf(r) as ResourceListItem<T>['state'],
    info: hooksFor(r.type).listInfo?.(r) ?? {},
    updated_at: r.updated_at,
  };
}

/**
 * A name as every type takes it (shared resourceNameProblem, the rule the creation flows ask): given, at most 120
 * characters, and, as a name is shown in terminals and pages, so control characters (escape
 * sequences) and invisible format characters (direction overrides, zero widths, line and paragraph separators) are
 * not a name's.
 */
function validName(name: string) {
  const problem = resourceNameProblem('', name);
  if (problem) throw new HttpError(400, problem);
  return name.trim();
}

export async function createResource<T extends ResourceType>(
  type: T,
  o: { name: string; config?: unknown; description?: string; tags?: string[]; template?: boolean },
  user: User,
): Promise<Resource<T>> {
  if (!RESOURCE_TYPES.includes(type)) throw new HttpError(400, { code: 'err.resources.unknownResourceTypeType', params: { type } });
  const name = validName(o.name);
  const typeProblem = resourceNameProblem(type, name);
  if (typeProblem) throw new HttpError(400, typeProblem);
  if (findResource(type, name)) throw new HttpError(409, { code: 'err.resources.typeNamedExists', params: { type, name } });
  const config = parseConfig(type, checkConfigKeys(type, o.config ?? {}));
  checkRefs(config as Record<string, unknown>, undefined, user);
  guardSave(type, { name, config }, undefined, user);
  const now = Date.now();
  const id = newId();
  core.db.run(
    'INSERT INTO resources (id, type, name, description, template, tags, config, info, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    type,
    name,
    o.description ?? '',
    o.template ? 1 : 0,
    JSON.stringify(o.tags ?? []),
    configForDb(type, id, config),
    // who made it, as a fact of its creation: later saves never change it
    JSON.stringify({ saved_by: user.id, last_saved_by: user.id, created_by_admin: !!(user.admin || user.super_admin) }),
    now,
    now,
  );
  // the creator can always manage what they made
  if (!user.admin && user.id !== 'System') {
    core.db.run(
      'INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
      newId(),
      'User',
      user.id,
      type,
      id,
      'Manage',
      JSON.stringify(['Attach', 'Terminal', 'Inspect', 'Logs', 'Processes']),
    );
  }
  const r = getResource(type, id);
  await hooksFor(type).created?.(r, user);
  bus.emit({ type: 'resource', target: { type, id }, created: true, state: stateOf(r) });
  return getResource(type, id);
}

/** Merge a partial config over the current one, validate, store. Returns the new resource and what changed. */
export async function updateConfig<T extends ResourceType>(
  type: T,
  idOrName: string,
  partial: Record<string, unknown>,
  user: User,
  o: { saver?: boolean } = {},
): Promise<{ resource: Resource<T>; prev: Resource<T>; changed: string[] }> {
  const prev = getResource(type, idOrName);
  const base = prev.config as Record<string, unknown>;
  partial = checkConfigKeys(type, partial, base) as Record<string, unknown>;
  const merged = deepMerge(base, partial);
  // a masked secret sent back unchanged keeps its value
  for (const k of ['webhook_secret'])
    if ((merged as Record<string, unknown>)[k] === '********') (merged as Record<string, unknown>)[k] = base[k];
  // a masked endpoint field sent back unchanged keeps its value
  const mep = (merged as { endpoint?: { params?: Record<string, unknown> } }).endpoint?.params;
  const bep = (base as { endpoint?: { params?: Record<string, unknown> } }).endpoint?.params;
  if (mep && bep) {
    // a stored secret never follows the endpoint to a new address: a changed URL or mail host needs them again
    // another endpoint type is a new address too, and a secret left out of the change (the merge keeps the
    // stored one) follows it as surely as one sent back as ********
    const mtype = (merged as { endpoint?: { type?: string } }).endpoint?.type;
    const btype = (base as { endpoint?: { type?: string } }).endpoint?.type;
    const moved =
      (mep.url !== '********' && (mep.url ?? '') !== (bep.url ?? '')) ||
      (mep.smtp_host !== '********' && (mep.smtp_host ?? '') !== (bep.smtp_host ?? '')) ||
      (mtype ?? '') !== (btype ?? '');
    const given = ((partial as { endpoint?: { params?: Record<string, unknown> } }).endpoint?.params ?? {}) as Record<string, unknown>;
    const kept = ['token', 'smtp_password', 'secret'].filter((k) => bep[k] && (given[k] === undefined || given[k] === '********'));
    if (moved && kept.length)
      throw new HttpError(400, { code: 'err.resources.theAddressChangedGiveKeptAgain', params: { kept: kept.join(' and ') } });
    for (const [k, v] of Object.entries(mep)) if (v === '********') mep[k] = bep[k];
  }
  const config = parseConfig(type, merged);
  checkRefs(config as Record<string, unknown>, base, user);
  guardSave(type, { name: prev.name, config }, prev as Resource, user);
  const changed = Object.keys(partial).filter((k) => JSON.stringify((config as Record<string, unknown>)[k]) !== JSON.stringify(base[k]));
  const quiet = changed.every(quietField);
  if (o.saver !== false) checkKeySave({ name: prev.name, config }, user, changed);
  // approvals: a protected app's config change waits for its approval (it throws; nothing is stored)
  if (o.saver !== false) changeGate?.({ kind: 'config', prev: prev as Resource, config, partial, changed, user });
  core.db.run('UPDATE resources SET config = ?, updated_at = ? WHERE id = ?', configForDb(type, prev.id, config), Date.now(), prev.id);
  // a person's change makes them the saver; Core's own bookkeeping (a version bump after a build) does not
  // a limited key's change of quiet fields only (links, alerts) leaves who runs it as it was
  if (o.saver !== false && !(quiet && limitedKey(user))) noteSave(prev as Resource, user);
  const resource = getResource(type, prev.id);
  await hooksFor(type).updated?.(resource, prev, user);
  // the time of the change goes with it, so a list sorted by last change moves the row as it lands. (No `info` here:
  // listeners read an event with info as an info-only change, the scheduler among them.)
  bus.emit({ type: 'resource', target: { type, id: prev.id }, state: stateOf(resource), meta: { updated_at: resource.updated_at } });
  return { resource, prev, changed };
}

function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur))
      out[k] = deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

export function updateInfo<T extends ResourceType>(type: T, id: string, patch: Partial<InfoOf[T]>) {
  const r = getResource(type, id);
  const info = { ...r.info, ...patch };
  core.db.run('UPDATE resources SET info = ? WHERE id = ?', infoForDb(type, r.id, info), r.id);
  const next = getResource(type, r.id);
  bus.emit({ type: 'resource', target: { type, id: r.id }, state: stateOf(next), info: hooksFor(type).listInfo?.(next) });
  return next;
}

export function updateMeta(
  type: ResourceType,
  idOrName: string,
  meta: { description?: string; tags?: string[]; template?: boolean; base_permission?: PermissionLevelAndSpecifics },
) {
  const r = getResource(type, idOrName);
  if (meta.description !== undefined) core.db.run('UPDATE resources SET description = ? WHERE id = ?', meta.description, r.id);
  if (meta.tags !== undefined) core.db.run('UPDATE resources SET tags = ? WHERE id = ?', JSON.stringify(meta.tags), r.id);
  if (meta.template !== undefined) core.db.run('UPDATE resources SET template = ? WHERE id = ?', meta.template ? 1 : 0, r.id);
  if (meta.base_permission !== undefined)
    core.db.run('UPDATE resources SET base_permission = ? WHERE id = ?', JSON.stringify(meta.base_permission), r.id);
  core.db.run('UPDATE resources SET updated_at = ? WHERE id = ?', Date.now(), r.id);
  const next = getResource(type, r.id);
  bus.emit({
    type: 'resource',
    target: { type, id: r.id },
    state: stateOf(next),
    meta: { description: next.description, tags: next.tags, template: next.template, updated_at: next.updated_at },
  });
  return next;
}

export function renameResource(type: ResourceType, idOrName: string, name: string, user: User) {
  const r = getResource(type, idOrName);
  const n = validName(name);
  // a new name holds to the rule a new resource's does
  if (n !== r.name) {
    const typeProblem = resourceNameProblem(type, n);
    if (typeProblem) throw new HttpError(400, typeProblem);
  }
  if (n !== r.name && findResource(type, n)) throw new HttpError(409, { code: 'err.resources.typeNamedExists', params: { type, name: n } });
  guardSave(type, { name: n, config: r.config }, r as Resource, user);
  checkKeySave(r, user);
  // approvals: a protected app's rename waits for its approval
  if (n !== r.name) changeGate?.({ kind: 'rename', prev: r as Resource, name: n, user });
  core.db.run('UPDATE resources SET name = ?, updated_at = ? WHERE id = ?', n, Date.now(), r.id);
  // a rename is a save
  noteSave(r as Resource, user);
  bus.emit({ type: 'resource', target: { type, id: r.id }, meta: { name: n, updated_at: Date.now() } });
  return getResource(type, r.id);
}

export async function deleteResource(type: ResourceType, idOrName: string, user: User) {
  const r = getResource(type, idOrName);
  // a server something still runs on is not deleted from under it (what used it broke later, with a
  // raw id). The person is told what uses it: by name where they may read it, as a count where not.
  if (type === 'Server') {
    const users = dependents(type, r.id);
    if (users.length) {
      const seen = users.filter((d) => can(user, { type: d.type, id: d.id }, 'View'));
      const named = seen
        .slice(0, 5)
        .map((d) => d.name)
        .join(', ');
      const more = users.length - seen.slice(0, 5).length;
      // the names (Core's list, no words of either language in it); a count of the rest through its own message
      throw new HttpError(409, {
        code: 'err.resources.stillUsed',
        params: { name: r.name, names: named, shown: Math.min(seen.length, 5), more, n: users.length, type },
      });
    }
  }
  // approvals: a protected app's delete waits for its approval
  changeGate?.({ kind: 'delete', prev: r as Resource, user });
  await hooksFor(type).deleting?.(r, user);
  core.db.tx(() => {
    core.db.run('DELETE FROM resources WHERE id = ?', r.id);
    core.db.run('DELETE FROM deploy_history WHERE target_type = ? AND target_id = ?', type, r.id);
    core.db.run('DELETE FROM permissions WHERE resource_type = ? AND resource_id = ?', type, r.id);
  });
  forgetRecent(type, r.id);
  bus.emit({ type: 'resource', target: { type, id: r.id }, deleted: true });
  return r;
}

export async function copyResource<T extends ResourceType>(type: T, idOrName: string, name: string, user: User): Promise<Resource<T>> {
  const src = getResource(type, idOrName);
  // a copy of a server is a new server: never Core's own host, and its agent pins its own key (one agent, one server)
  const config = type === 'Server' ? { ...(src.config as Record<string, unknown>), local: false, public_key: '' } : src.config;
  return createResource(type, { name, config, description: src.description, tags: src.tags }, user);
}

/** Every resource that names another (a server, a swarm, a build) by id. */
export function dependents(type: ResourceType, id: string): { type: ResourceType; id: string; name: string }[] {
  const keys: Partial<Record<ResourceType, string[]>> = {
    Server: ['server_id', 'server_ids'],
    Swarm: ['swarm_id'],
    Build: ['build_id'],
  };
  const fields = keys[type];
  if (!fields) return [];
  const out: { type: ResourceType; id: string; name: string }[] = [];
  for (const r of core.db.all<ResourceRow>('SELECT * FROM resources')) {
    const c = r.config;
    if (fields.some((f) => c.includes(`"${f}":"${id}"`) || (c.includes(`"${f}":[`) && c.includes(`"${id}"`))))
      out.push({ type: r.type as ResourceType, id: r.id, name: r.name });
  }
  return out;
}
