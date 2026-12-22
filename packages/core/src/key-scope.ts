/**
 * An API key's scope: what a request signed in with a key may do. The key's row says its access (Read
 * only, View and operate, Manage) and where it reaches (resources and tags; empty is everywhere its person reaches).
 * `userFromApiKey` (users.ts) hands every request a User carrying it (`key_scope`); permissions.ts caps and filters
 * by it, api.ts refuses the calls beyond its access, and these words say which limit a refusal hit.
 */
import type { KeyAccess, KeyScope, KeyWhere, ResourceType, User } from '@vigil/shared';
import { KEY_ACCESS, KEY_ACCESS_WORD, RESOURCE_TYPES } from '@vigil/shared';
import { createHash } from 'node:crypto';
import { core } from './core.ts';
import { json } from './db.ts';
import { HttpError } from './users.ts';

export const whereLimited = (w: KeyWhere | undefined) => !!(w && ((w.resources?.length ?? 0) > 0 || (w.tags?.length ?? 0) > 0));
/**
 * Whether the caller is a key that is not told which secrets exist: one that only reads, or reaches only chosen
 * resources. It learns no secret's name: not a stored one's (but inside its own reveal paths), not one from Core's or
 * an agent's environment.
 */
export const secretNamesHidden = (user: User): boolean => {
  const ks = user.key_scope;
  return !!ks && (ks.access === 'View' || whereLimited(ks.where));
};

/** A key that is not its person's whole self: below Manage, or reaching only some resources. */
export const limitedKey = (user: User | undefined): KeyScope | undefined => {
  const ks = user?.key_scope;
  return ks && (ks.access !== 'Manage' || whereLimited(ks.where)) ? ks : undefined;
};

/**
 * A resource saved with a limited key records which key (a hash of its id, as a resource's info is shown
 * to its readers) so its unattended runs act as that key (resources.ts runnerFor). Null for anything else.
 */
const refOf = (key: string) => createHash('sha256').update(`vigil-saved-key:${key}`).digest('base64url').slice(0, 32);
export const limitedKeyRef = (user: User): string | null => {
  const ks = limitedKey(user);
  return ks ? refOf(ks.key) : null;
};
/** The key a ref names among its person's keys (undefined when it was revoked). */
export function keyOfRef(user_id: string, ref: string): string | undefined {
  return core.db.all<{ key: string }>('SELECT key FROM api_keys WHERE user_id = ?', user_id).find((k) => refOf(k.key) === ref)?.key;
}

/** Whether the target is inside the key's where (always, when it names none). */
export function inKeyWhere(where: KeyWhere | undefined, target: { type: ResourceType; id: string }): boolean {
  if (!whereLimited(where)) return true;
  if (where!.resources?.some((r) => r.type === target.type && r.id === target.id)) return true;
  if (where!.tags?.length) {
    const row = core.db.get<{ tags: string }>('SELECT tags FROM resources WHERE id = ? AND type = ?', target.id, target.type);
    const tags = json<string[]>(row?.tags ?? '[]', []);
    if (tags.some((t) => where!.tags!.includes(t))) return true;
  }
  return false;
}

/** "View and operate, on 2 resources and the tag prod": the key's limit in a person's words. */
export function keyLimitWords(ks: KeyScope): string {
  const access = KEY_ACCESS_WORD[ks.access];
  if (!whereLimited(ks.where)) return `${access}, on all resources`;
  const n = ks.where.resources?.length ?? 0;
  const tagNames = (ks.where.tags ?? []).map((id) => core.db.get<{ name: string }>('SELECT name FROM tags WHERE id = ?', id)?.name ?? id);
  const parts = [
    n ? `${n} resource${n === 1 ? '' : 's'}` : '',
    tagNames.length ? `the tag${tagNames.length === 1 ? '' : 's'} ${tagNames.join(', ')}` : '',
  ].filter(Boolean);
  return `${access}, on ${parts.join(' and ')}`;
}

export const keyRefusal = (ks: KeyScope, what: string) =>
  new HttpError(403, { code: 'err.keyScope.theApiKeyNameIsLimited', params: { name: ks.name, keyLimitWords: keyLimitWords(ks), what } });

/** Account and admin things (a password, a second factor, a linked sign-in) are a Manage, unscoped key's only. */
export function refuseLimitedKey(user: User, what: string) {
  const ks = limitedKey(user);
  if (ks) throw keyRefusal(ks, what);
}

/**
 * A shell (a command of the caller's own, in a container or on a host) is a Manage key's only, as Terminal and
 * Attach are (permissions.ts). For an execution that takes a command in its params (RunAppService's command).
 */
export function refuseKeyShell(user: User, what: string) {
  const ks = user.key_scope;
  if (ks && ks.access !== 'Manage') throw keyRefusal(ks, what);
}

/**
 * A person's own account (its keys, password, name, sign-in) is changed by a Manage key on all resources
 * only. A limited key may revoke itself.
 */
export const ACCOUNT_WRITES = new Set([
  'CreateApiKey',
  'DeleteApiKey',
  'UpdateUserPassword',
  'UpdateUsername',
  'EnableApiKey',
  'UpdateApiKeyNetworks',
  'RevokeMySession',
  'RevokeMyOtherSessions',
  'SignOutEverywhere',
]);

/** Checks and normalises a new key's scope: an access word, resources that exist (by name or id), tags that exist. */
export function parseKeyScope(
  p: { access?: unknown; resources?: unknown; tags?: unknown },
  find: (type: ResourceType, ref: string) => { id: string } | undefined,
): { access: KeyAccess; where: KeyWhere } {
  const access = (p.access ?? 'Manage') as KeyAccess;
  if (!KEY_ACCESS.includes(access))
    throw new HttpError(400, { code: 'err.keyScope.aKeySAccessIsOne', params: { KEY_ACCESS: KEY_ACCESS.join(', ') } });
  const where: KeyWhere = {};
  if (p.resources !== undefined) {
    if (!Array.isArray(p.resources)) throw new HttpError(400, { code: 'err.keyScope.resourcesIsAListOfType' });
    const seen = new Set<string>();
    where.resources = [];
    for (const r of p.resources as { type?: string; id?: string; name?: string }[]) {
      const type = r?.type as ResourceType;
      if (!RESOURCE_TYPES.includes(type))
        throw new HttpError(400, { code: 'err.resources.unknownResourceTypeType', params: { type: r?.type } });
      const ref = String(r.id ?? r.name ?? '');
      const found = find(type, ref);
      if (!found) throw new HttpError(404, { code: 'err.noTypeNamed', params: { type: type, ref } });
      const k = `${type}:${found.id}`;
      if (!seen.has(k)) where.resources.push({ type, id: found.id });
      seen.add(k);
    }
    if (!where.resources.length) delete where.resources;
  }
  if (p.tags !== undefined) {
    if (!Array.isArray(p.tags)) throw new HttpError(400, { code: 'err.keyScope.tagsIsAListOfTag' });
    where.tags = [];
    for (const t of p.tags as string[]) {
      const row = core.db.get<{ id: string }>('SELECT id FROM tags WHERE id = ? OR name = ?', String(t), String(t));
      if (!row) throw new HttpError(404, { code: 'err.keyScope.noTagNamedT', params: { t } });
      if (!where.tags.includes(row.id)) where.tags.push(row.id);
    }
    if (!where.tags.length) delete where.tags;
  }
  return { access, where };
}

/**
 * The name of the key Core makes for one script step of a workflow run (`workflow-run:<run>:<step>`,
 * modules/workflows.ts). A call that comes with it is that run's (approvals.ts), and Core removes what is left of them
 * when it starts, so no key a person makes carries the name.
 */
export const WORKFLOW_KEY_PREFIX = 'workflow-run:';
