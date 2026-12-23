/**
 * The generic calls every resource type has: List<Plural>, List<Plural>WithConfig, Get<Type>,
 * Get<Type>Busy, Count<Plural>, Create/Copy/Update/Rename/Delete<Type>, UpdateResourceDetails, and
 * export of a resource as sync YAML (the sync module fills in toYamlFor).
 */
import { secretPlace } from '../secrets.ts';
import type { Resource, ResourceType, User } from '@vigil/shared';
import { mergeNames } from '../merge-list.ts';
import { readCompose, RESOURCE_PLURALS, RESOURCE_TYPES, resourceKey } from '@vigil/shared';
import { read, write, busyFor, type ApiContext } from '../api.ts';
import { allows, can, canCreate, effectivePermission, isAdmin, require_, type Effective } from '../permissions.ts';
import {
  allResources,
  copyResource,
  createResource,
  deleteResource,
  findResource,
  getResource,
  renameResource,
  stateOf,
  toListItem,
  updateConfig,
  updateMeta,
} from '../resources.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { core } from '../core.ts';
import { seesSecrets } from '../secrets-lock.ts';
import { leakFindings, withoutLeaks } from '../leaks.ts';
import { log } from '../log.ts';

/**
 * A resource's declaration as Resource Sync writes it, secrets masked for every reader (the sync module fills
 * this in; it imports this one). Activity keep it before and after each change so the log can show a YAML diff.
 */
let toYamlFor: ((r: Resource) => string) | null = null;
export function setYamlWriter(fn: (r: Resource) => string) {
  toYamlFor = fn;
}
/** prev_yaml / current_yaml for a run; nothing when the writer is missing or fails (a log never blocks a write) */
function yamlOf(r: Resource | undefined, ...also: (Resource | undefined)[]): string {
  if (!r || !toYamlFor) return '';
  try {
    // without the credentials the leak scan finds in it (or in the other side of the change): leaks.ts withoutLeaks
    return withoutLeaks(toYamlFor(r), r, ...also);
  } catch (e) {
    log.error(`Could not write ${r.name} as YAML for its update`, e);
    return '';
  }
}
/** A resource's declaration as written (for a module that masks it itself). */
export const yamlFor = (r: Resource | undefined): string => {
  try {
    return r && toYamlFor ? toYamlFor(r) : '';
  } catch {
    return '';
  }
};

/** A blueprint's files as a non-admin reader may see it (the sync module fills this in). */
let syncText: ((text: string, user: User) => string) | null = null;
export function setSyncTextMasker(fn: (text: string, user: User) => string) {
  syncText = fn;
}

/**
 * Hide the secrets in a config (webhook secrets, an alerter's endpoint, a sync's files) from whoever does not see secrets
 * now: non-admins, and, once a secrets password is set, admins without a reveal grant (secrets-lock.ts). Tokens never
 * live in configs.
 */
export function sanitize<T extends ResourceType>(r: Resource<T>, user: User): Resource<T> {
  if (seesSecrets(user)) return r;
  const c = { ...(r.config as Record<string, unknown>) };
  if (typeof c.webhook_secret === 'string' && c.webhook_secret) c.webhook_secret = '********';
  const ep = c.endpoint as { params?: Record<string, unknown> } | undefined;
  // an alerter's endpoint is a credential in itself (a Slack, Discord or Teams webhook URL carries its token)
  if (ep?.params) c.endpoint = maskEndpoint(ep);
  if (r.type !== 'Blueprint') return { ...r, config: c as Resource<T>['config'] };
  // a sync's files (its own, and the files it read) with the secrets it holds masked
  const mask = (t: unknown) => (typeof t === 'string' && syncText ? syncText(t, user) : t);
  if (typeof c.file_contents === 'string') c.file_contents = mask(c.file_contents);
  const info = syncInfoFor(r.info as Record<string, unknown>, user);
  const remote = info.repo_files as { path: string; contents: string }[] | undefined;
  const shown = Array.isArray(remote) ? { ...info, repo_files: remote.map((f) => ({ ...f, contents: mask(f.contents) })) } : info;
  return { ...r, config: c as Resource<T>['config'], info: shown as Resource<T>['info'] };
}

/**
 * A sync's pending plan shows a scoped variable's value only to someone who can read the server or swarm
 * it is for (as ListStoredSecrets and the export do); otherwise the entry stays, its value shown as ********.
 */
function syncInfoFor(info: Record<string, unknown>, user: User): Record<string, unknown> {
  const ups = info.secret_changes as { target: { id: string }; log?: string; current?: string; proposed?: string }[] | undefined;
  if (!Array.isArray(ups) || !ups.length) return info;
  const readable = (key: string) => {
    const at = key.indexOf('@');
    if (at < 0) return true;
    const scope = key.slice(at + 1);
    const i = scope.indexOf(':');
    const type = scope.slice(0, i).toLowerCase() === 'swarm' ? 'Swarm' : 'Server';
    const target = findResource(type, scope.slice(i + 1));
    return !!target && can(user, { type, id: target.id }, 'View');
  };
  const mask = (t?: string) => t?.replace(/^([-+ ]?[^\S\r\n]*(?:-[^\S\r\n]+)?value: ).*$/gm, '$1"********"');
  return {
    ...info,
    secret_changes: ups.map((u) =>
      readable(String(u.target?.id ?? '')) ? u : { ...u, log: mask(u.log) ?? '', current: mask(u.current), proposed: mask(u.proposed) },
    ),
  };
}
/** An alerter endpoint with its credentials (and its URL, which often is one) shown as ******** */
export function maskEndpoint<E extends { params?: Record<string, unknown> }>(ep: E): E {
  return {
    ...ep,
    params: Object.fromEntries(
      Object.entries(ep.params ?? {}).map(([k, v]) => [k, (SECRET_FIELDS.has(k) || k === 'url') && v ? '********' : v]),
    ),
  };
}

export interface ListQuery {
  query?: {
    tags?: string[];
    tag_behavior?: 'All' | 'Any';
    names?: string[];
    templates?: 'Include' | 'Exclude' | 'Only';
    search?: string;
    specific?: Record<string, unknown>;
  };
  /** v2.3 pagination */
  limit?: number;
  offset?: number;
  sort?: string;
  sort_desc?: boolean;
}

function selectResources<T extends ResourceType, R>(
  type: T,
  user: User,
  q: ListQuery,
  select: (resource: Resource<T>, access: Effective | 'all') => R,
): R[] {
  let rs = allResources(type);
  const f = q.query ?? {};
  const templates = f.templates ?? 'Exclude';
  if (templates === 'Exclude') rs = rs.filter((r) => !r.template);
  if (templates === 'Only') rs = rs.filter((r) => r.template);
  if (f.tags?.length) {
    const tagIds = new Set(f.tags.map((t) => core.db.get<{ id: string }>('SELECT id FROM tags WHERE id = ? OR name = ?', t, t)?.id ?? t));
    rs = rs.filter((r) => (f.tag_behavior === 'Any' ? r.tags.some((t) => tagIds.has(t)) : [...tagIds].every((t) => r.tags.includes(t))));
  }
  if (f.names?.length) rs = rs.filter((r) => f.names!.includes(r.name) || f.names!.includes(r.id));
  if (f.search) {
    const terms = f.search.toLowerCase().split(/\s+/).filter(Boolean);
    rs = rs.filter((r) => terms.every((t) => r.name.toLowerCase().includes(t) || r.description.toLowerCase().includes(t)));
  }
  const all = isAdmin(user) && !user.key_scope;
  const rows: R[] = [];
  for (const resource of rs) {
    const access = all ? 'all' : effectivePermission(user, resource);
    if (access === 'all' || allows(access, 'View')) rows.push(select(resource, access));
  }
  return rows;
}

export function listFor<T extends ResourceType>(type: T, user: User, q: ListQuery = {}) {
  return selectResources(type, user, q, (r) => r);
}

function listItems<T extends ResourceType>(type: T, user: User, q: ListQuery) {
  return selectResources(type, user, q, (r, access) => {
    const row = toListItem(r);
    row.permission_level = access === 'all' ? 'Manage' : access.level;
    if (type === 'Server') row.can_terminal = access === 'all' || access.specific.has('Terminal');
    if (type === 'Server' || type === 'Swarm') row.can_attach = access === 'all' || access.specific.has('Attach');
    return row;
  });
}

/**
 * The order `sort` asks for: numbers (and booleans) as numbers, text as people read it ("web-2" before "web-10"),
 * nothing (missing, null) last in either direction, ties by name.
 */
export function compareByField(k: string, desc = false) {
  const val = (x: { name?: string; info?: unknown }) => {
    const own = (x as Record<string, unknown>)[k];
    return own ?? ((x.info ?? {}) as Record<string, unknown>)[k];
  };
  return (a: { name?: string; info?: unknown }, b: { name?: string; info?: unknown }) => {
    const x = val(a);
    const y = val(b);
    const none = (v: unknown) => v === undefined || v === null || v === '';
    if (none(x) || none(y)) return none(x) === none(y) ? String(a.name ?? '').localeCompare(String(b.name ?? '')) : none(x) ? 1 : -1;
    const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : NaN);
    const nx = num(x);
    const ny = num(y);
    const c =
      !Number.isNaN(nx) && !Number.isNaN(ny)
        ? nx - ny
        : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
    return (desc ? -c : c) || String(a.name ?? '').localeCompare(String(b.name ?? ''));
  };
}

function page<T>(xs: T[], q: ListQuery) {
  const from = q.offset ?? 0;
  return xs.slice(from, q.limit ? from + q.limit : undefined);
}

/**
 * an app's compose text that does not read as a compose file is saved (a draft may be half done) but said at
 * once, not first at its deploy as a parse error.
 */
function saveWarnings(r: { type: ResourceType; config: unknown }): string[] {
  if (r.type !== 'App') return [];
  const c = r.config as { compose?: string; source?: string };
  if (!c.compose?.trim() || (c.source ?? 'vigil') !== 'vigil') return [];
  const e = readCompose(c.compose).error;
  return e
    ? [`The compose file does not read: ${e.replace(/(?<![.:\s])[.:\s]+$/, '')}. It was saved; a deploy fails until it is fixed.`]
    : [];
}
/** `leaks` for an app (an empty list when its text holds none); nothing for any other type. */
/** `leaks_fixable`: whether this person may make a finding a secret (Manage on a new name in the resource's environment and folder). */
const withLeaks = (r: { type: ResourceType; config: unknown }, user?: User) =>
  r.type === 'App' ? { leaks: leakFindings(r), leaks_fixable: secretPlace(r.config, user).may } : {};

/**
 * What a save says back beside the resource: `warnings` (words), and for an app `leaks`, the
 * credentials written out in its compose text or environment (leaks.ts: the field, the line, a masked excerpt; the
 * save is never refused for them). Get<Type> carries the same list.
 */
const withWarnings = <T extends object>(out: T, r: { type: ResourceType; config: unknown }, user?: User) => {
  const warnings = saveWarnings(r);
  return { ...out, ...(warnings.length ? { warnings } : {}), ...withLeaks(r, user) };
};

export function registerResourceApi() {
  for (const type of RESOURCE_TYPES) {
    const plural = RESOURCE_PLURALS[type];
    const key = resourceKey(type);
    // every call on one resource names it by its type's key (`app`, `server`, `sync`…): its id or its name
    const ref = (p: Record<string, unknown>) => String(p[key] ?? '');

    read(
      `List${plural}`,
      (p: ListQuery, ctx: ApiContext) => {
        let items = listItems(type, ctx.user, p);
        if (p.sort) items = items.sort(compareByField(p.sort, p.sort_desc));
        return page(items, p);
      },
      { summary: `List ${plural.toLowerCase()} you can read, with their state` },
    );
    read(`List${plural}WithConfig`, (p: ListQuery, ctx) => {
      const rows = selectResources(type, ctx.user, p, (r) => sanitize(r, ctx.user));
      return page(p.sort ? rows.sort(compareByField(p.sort, p.sort_desc)) : rows, p);
    });
    read(
      `Get${type}`,
      (p, ctx) => {
        const r = getResource(type, ref(p));
        require_(ctx.user, { type, id: r.id }, 'View');
        // with what the leak scan finds in its text now (masked), so its page says so whenever it is opened
        return {
          ...sanitize(r, ctx.user),
          state: stateOf(r),
          permission: summarizePermission(ctx.user, type, r.id),
          ...withLeaks(r, ctx.user),
        };
      },
      { params: { [key]: 'id or name' } },
    );
    read(`Get${type}Busy`, (p, ctx) => {
      const r = getResource(type, ref(p));
      require_(ctx.user, { type, id: r.id }, 'View');
      return busyFor({ type, id: r.id });
    });
    read(`Count${plural}`, (_p, ctx) => {
      const counts: Record<string, number> = { total: 0 };
      for (const r of listFor(type, ctx.user)) {
        counts.total++;
        const s = stateOf(r);
        counts[s] = (counts[s] ?? 0) + 1;
      }
      return counts;
    });

    write(
      `Create${type}`,
      async (
        p: { name: string; config?: unknown; description?: string; tags?: string[]; template?: boolean; from_template?: string },
        ctx,
      ) => {
        if (!canCreate(ctx.user, type)) throw new HttpError(403, { code: 'err.resourcesApi.mayNotCreate', params: { type } });
        let config = p.config;
        if (p.from_template) {
          const t = getResource(type, p.from_template);
          require_(ctx.user, { type, id: t.id }, 'View');
          config = { ...(t.config as object), ...((p.config as object) ?? {}) };
        }
        const r = await createResource(type, { ...p, config }, ctx.user);
        recordWrite(`Create${type}`, { type, id: r.id }, ctx.user, `Created ${type.toLowerCase()} ${r.name}`, {
          prev_yaml: '',
          current_yaml: yamlOf(r),
        });
        return withWarnings(sanitize(r, ctx.user), r, ctx.user);
      },
    );
    write(`Copy${type}`, async (p: { name: string }, ctx) => {
      if (!canCreate(ctx.user, type)) throw new HttpError(403, { code: 'err.resourcesApi.mayNotCreate', params: { type } });
      const src = getResource(type, ref(p));
      require_(ctx.user, { type, id: src.id }, 'View');
      const r = await copyResource(type, src.id, p.name, ctx.user);
      recordWrite(`Copy${type}`, { type, id: r.id }, ctx.user, `Copied ${src.name} to ${r.name}`, {
        prev_yaml: '',
        current_yaml: yamlOf(r),
      });
      return sanitize(r, ctx.user);
    });
    write(`Update${type}`, async (p: { config: Record<string, unknown> }, ctx) => {
      const cur = getResource(type, ref(p));
      require_(ctx.user, { type, id: cur.id }, 'Manage');
      const { resource, prev, changed } = await updateConfig(type, cur.id, p.config ?? {}, ctx.user);
      if (changed.length) {
        // the declaration before and after, as Resource Sync writes it (secrets masked: Read users see updates)
        const before = yamlOf(prev as Resource, resource as Resource);
        const after = yamlOf(resource as Resource, prev as Resource);
        recordWrite(`Update${type}`, { type, id: cur.id }, ctx.user, `Changed ${changed.join(', ')}`, {
          prev_yaml: before || withoutLeaks(JSON.stringify(pick(prev.config, changed), null, 2), prev as Resource, resource as Resource),
          current_yaml:
            after || withoutLeaks(JSON.stringify(pick(resource.config, changed), null, 2), prev as Resource, resource as Resource),
        });
      }
      return withWarnings(sanitize(resource, ctx.user), resource, ctx.user);
    });
    write(`Rename${type}`, (p: { name: string }, ctx) => {
      const cur = getResource(type, ref(p));
      require_(ctx.user, { type, id: cur.id }, 'Manage');
      const before = yamlOf(cur);
      const r = renameResource(type, cur.id, p.name, ctx.user);
      recordWrite(`Rename${type}`, { type, id: r.id }, ctx.user, `Renamed ${cur.name} to ${r.name}`, {
        prev_yaml: before,
        current_yaml: yamlOf(r),
      });
      return sanitize(r, ctx.user);
    });
    write(`Delete${type}`, async (p: Record<string, unknown>, ctx) => {
      const cur = getResource(type, ref(p));
      require_(ctx.user, { type, id: cur.id }, 'Manage');
      const before = yamlOf(cur);
      const r = await deleteResource(type, cur.id, ctx.user);
      recordWrite(`Delete${type}`, { type, id: r.id }, ctx.user, `Deleted ${type.toLowerCase()} ${r.name}`, {
        prev_yaml: before,
        current_yaml: '',
      });
      return sanitize(r, ctx.user);
    });
  }

  write(
    'UpdateResourceDetails',
    (
      p: {
        target: { type: ResourceType; id: string };
        description?: string;
        tags?: string[];
        was_tags?: string[];
        template?: boolean;
        base_permission?: { level: 'None' | 'View' | 'Operate' | 'Manage'; specific: [] };
      },
      ctx,
    ) => {
      const cur = getResource(p.target.type, p.target.id);
      require_(ctx.user, { type: p.target.type, id: cur.id }, 'Manage');
      if (p.base_permission && !ctx.user.admin) throw new HttpError(403, { code: 'err.resourcesApi.onlyAdminsSetBasePermissions' });
      const before = yamlOf(cur);
      const { was_tags, ...meta } = p;
      if (meta.tags && was_tags) meta.tags = mergeNames(cur.tags, was_tags, meta.tags);
      const r = updateMeta(p.target.type, cur.id, meta);
      const after = yamlOf(r);
      recordWrite(
        'UpdateResourceDetails',
        { type: p.target.type, id: cur.id },
        ctx.user,
        `Updated ${Object.keys(meta)
          .filter((k) => k !== 'target')
          .join(', ')}`,
        before !== after ? { prev_yaml: before, current_yaml: after } : {},
      );
      return sanitize(r, ctx.user);
    },
  );

  read(
    'ListAllResources',
    (_p, ctx) => {
      const out: Record<string, unknown[]> = {};
      for (const t of RESOURCE_TYPES) out[t] = listItems(t, ctx.user, { query: { templates: 'Include' } });
      return out;
    },
    { summary: 'Every resource you can read, by type (for search and the dashboard)' },
  );
}

export const SECRET_FIELDS = new Set(['webhook_secret', 'token', 'smtp_password', 'secret', 'password', 'api_key']);
/** a copy of the changed fields with secret fields masked (they are recorded in Activity that Read users see) */
function pick(o: unknown, keys: string[]) {
  const mask = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(mask);
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_FIELDS.has(k) && x ? '********' : mask(x)]));
    return v;
  };
  const r: Record<string, unknown> = {};
  for (const k of keys)
    r[k] = SECRET_FIELDS.has(k) && (o as Record<string, unknown>)[k] ? '********' : mask((o as Record<string, unknown>)[k]);
  return r;
}

function summarizePermission(user: User, type: ResourceType, id: string) {
  const e = effectivePermission(user, { type, id });
  return { level: e.level, specific: [...e.specific] };
}
