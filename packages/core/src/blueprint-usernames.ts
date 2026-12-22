/**
 * The usernames blueprints give access to.
 *
 * A blueprint's files name people by username: a UserGroup's `users`, a Role's `bindings.users`. A name is what a file
 * can say: it is written by hand, kept in git, exported by name, and applied to installs whose ids are their own. So
 * every apply looks each name up again, and a name the files hold that no account has (its account was deleted, or is
 * yet to be made) would be anyone's to take: the next apply would hand them the group or the role.
 *
 * Such a name is reserved. Only an admin's act gives it to an account: one they create or invite, one a SCIM connection
 * provisions, a directory account. What a person does by themselves (renaming their account, signing up, a first
 * sign-in through a provider) does not get it: those three ask `reservedByBlueprint`. Core remembers each blueprint's
 * names whenever it reads its files (one record in `kv`); a blueprint that is gone holds none.
 */
import { core } from './core.ts';
import { findResource } from './resources.ts';

const KEY = 'blueprint-usernames';
/** blueprint id → the usernames its files name, lower case */
type Held = Record<string, string[]>;
const held = (): Held => core.db.kvGet<Held>(KEY) ?? {};

/** The usernames a blueprint's files name now (what it named before is forgotten). */
export function rememberBlueprintUsernames(blueprint_id: string, names: Iterable<string>, keep = false) {
  const before = keep ? (held()[blueprint_id] ?? []) : [];
  const now = [...new Set([...before, ...names].map((n) => String(n).trim().toLowerCase()).filter(Boolean))].sort();
  core.db.tx(() => {
    const all = held();
    if (JSON.stringify(all[blueprint_id] ?? []) === JSON.stringify(now)) return;
    if (now.length) all[blueprint_id] = now;
    else delete all[blueprint_id];
    core.db.kvSet(KEY, all);
  });
}

/**
 * Whether a blueprint that exists names this username (usernames compare without case), so that a person may not take
 * it for themselves. Not for the account that has it already (`except_user_id`): changing its case is theirs to do.
 */
export function reservedByBlueprint(username: string, except_user_id = ''): boolean {
  const name = username.trim().toLowerCase();
  if (!name) return false;
  const by = Object.entries(held()).filter(([, names]) => names.includes(name));
  if (!by.some(([id]) => findResource('Blueprint', id))) return false;
  return !(except_user_id && core.db.get('SELECT 1 FROM users WHERE username = ? AND id = ?', name, except_user_id));
}
