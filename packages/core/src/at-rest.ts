/**
 * Secrets at rest: every secret the database keeps is sealed with the vault key
 * (vault.ts: AES-256-GCM, keys/vault.key apart from the database). What is sealed here:
 *
 *   - a resource's own webhook secret (`webhook_secret` in any config);
 *   - an alerter's endpoint: its URL (a Slack, Discord or Teams webhook URL is its token), token, SMTP password and
 *     signing secret;
 *   - a resource sync's YAML written in the UI (`file_contents`: a managed sync's commit writes every secret into it)
 *     and what it read and plans (`repo_files`, the plan's diffs: they hold the values it declares);
 *   - a person's TOTP secret, and one being set up (`users.totp_secret`, kv `totp_pending:*`).
 *
 * Each is kept as `vault:` + the sealed blob, bound to what it is (its purpose names the field and the variable or
 * resource it belongs to, so a blob moved to another row does not open there). A value without the mark is not one
 * Core wrote (every write seals; no store from before 1.0 is read or sealed at start): it does not open,
 * and stands as a value nobody knows, like any other that does not open.
 *
 * Core opens them itself (no unlock step), each time one is needed: no opened value is kept in this process.
 *
 * What an approval request keeps to be carried out is sealed the same way where it is written (approvals.ts).
 *
 * The values of Vigil's own secret manager are not here: secret-store.ts seals each under its environment's data key.
 */
import { randomBytes } from 'node:crypto';
import { core } from './core.ts';
import { json } from './db.ts';
import { isSealedStored, openStored, sealStored } from './vault.ts';
import { log } from './log.ts';

// ------------------------------------------------------------------ one value
/** A secret as the database keeps it: sealed and marked (an empty value stays empty). */
export function sealValue(plain: string, purpose: string): string {
  return plain ? sealStored(plain, purpose) : '';
}

/** The value back, opened for this one use (nothing in this process keeps it). One that is not sealed does not open. */
export function openValue(stored: string, purpose: string): string {
  if (!stored) return '';
  return openStored(stored, purpose);
}

const isSealed = isSealedStored;

/**
 * A value in a resource that does not open here (typed as `vault:…` by someone with Manage before this
 * fix, moved from another row, or sealed with a vault key this Core does not have) never stops a read: it stands as
 * a random value nobody knows (a webhook signed with it is refused; an alerter sends nowhere), said once in the log,
 * and is entered again. Throwing here once stopped every list holding the resource, and Core itself, at every start.
 */
const unopened = new Map<string, string>(); // `purpose \0 stored` → the stand-in
const unopenedBack = new Map<string, string>(); // the stand-in → what is stored
function openOrUnknown(stored: string, purpose: string): string {
  try {
    return openValue(stored, purpose);
  } catch (e) {
    const k = `${purpose}\u0000${stored}`;
    let stand = unopened.get(k);
    if (!stand) {
      log.error(`${(e as Error).message} (until then it is a value nobody knows)`);
      stand = `unopened-${randomBytes(18).toString('base64url')}`;
      unopened.set(k, stand);
      unopenedBack.set(stand, stored);
    }
    return stand;
  }
}
/** Whether a stored value opens as this field's (the row's own seal). */
function opensAs(stored: string, purpose: string): boolean {
  try {
    openValue(stored, purpose);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ resources
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** An alerter endpoint's fields that are credentials (its URL often is one). */
const ENDPOINT_SECRETS = ['url', 'token', 'smtp_password', 'secret'] as const;
/** A blueprint's info that holds the values it read and plans to write. */
const SYNC_INFO_SEALED = ['repo_files', 'repo_errors', 'resource_changes', 'secret_changes', 'group_changes'] as const;

const cfgPurpose = (id: string, field: string) => `resource:${id}:${field}`;

/** Walk a config's secret fields: `f(value, purpose)` gives what to keep there. A copy; the config is not changed. */
function mapConfig(type: string, id: string, config: unknown, f: (v: string, purpose: string) => string): unknown {
  if (!isObj(config)) return config;
  const c: Obj = { ...config };
  if (typeof c.webhook_secret === 'string' && c.webhook_secret) c.webhook_secret = f(c.webhook_secret, cfgPurpose(id, 'webhook_secret'));
  if (type === 'Blueprint' && typeof c.file_contents === 'string' && c.file_contents)
    c.file_contents = f(c.file_contents, cfgPurpose(id, 'file_contents'));
  if (isObj(c.endpoint) && isObj(c.endpoint.params)) {
    const params: Obj = { ...c.endpoint.params };
    for (const k of ENDPOINT_SECRETS)
      if (typeof params[k] === 'string' && params[k]) params[k] = f(params[k] as string, cfgPurpose(id, `endpoint.${k}`));
    c.endpoint = { ...c.endpoint, params };
  }
  return c;
}

/**
 * A config as the database keeps it (JSON text): its secret fields sealed. A config comes here opened (what Core and
 * people work with), so a value that looks sealed was typed that way: it is kept as it is only when it is this very
 * field's own seal, and sealed as typed otherwise.
 */
export function configForDb(type: string, id: string, config: unknown): string {
  return JSON.stringify(
    mapConfig(type, id, config, (v, p) => {
      // a value that did not open, saved back untouched: what is stored stays (the right vault key may come back)
      const kept = unopenedBack.get(v);
      if (kept !== undefined) return kept;
      return isSealed(v) && opensAs(v, p) ? v : sealValue(v, p);
    }),
  );
}
/** A config as Core uses it: its sealed fields opened (one that does not open: openOrUnknown). */
export function openConfig(type: string, id: string, config: unknown): unknown {
  return mapConfig(type, id, config, (v, p) => openOrUnknown(v, p));
}

/** A resource's info as the database keeps it (JSON text): a blueprint's read files and plan sealed. */
export function infoForDb(type: string, id: string, info: unknown): string {
  if (type !== 'Blueprint' || !isObj(info)) return JSON.stringify(info ?? {});
  const o: Obj = { ...info };
  for (const k of SYNC_INFO_SEALED) {
    if (o[k] === undefined || typeof o[k] === 'string') continue;
    o[k] = sealValue(JSON.stringify(o[k]), cfgPurpose(id, `info.${k}`));
  }
  return JSON.stringify(o);
}
export function openInfo(type: string, id: string, info: unknown): unknown {
  if (type !== 'Blueprint' || !isObj(info)) return info;
  const o: Obj = { ...info };
  for (const k of SYNC_INFO_SEALED) {
    if (o[k] === undefined) continue;
    // kept unsealed (not Core's own write): left out, as one that does not open
    if (typeof o[k] !== 'string' || !isSealed(o[k] as string)) {
      o[k] = undefined;
      continue;
    }
    // one that does not open is left out (Core reads the files and makes the plan again)
    const text = openOrUnknown(o[k] as string, cfgPurpose(id, `info.${k}`));
    o[k] = text.startsWith('unopened-') ? undefined : json(text, undefined);
  }
  return o;
}

// ------------------------------------------------------------------ TOTP
export const totpPurpose = (user_id: string) => `totp:${user_id}`;

// ------------------------------------------------------------------ a new vault key
/** Rotation (modules/vault-rotate.ts): a stored value sealed again with the current key, or as it was. */
export type Reseal = (stored: string, purpose: string) => string;

/** Every value this file keeps sealed, sealed again (`re`); in the caller's transaction. */
export function resealAtRest(re: Reseal) {
  for (const r of core.db.all<{ id: string; type: string; config: string; info: string }>('SELECT id, type, config, info FROM resources')) {
    const cfg = json<unknown>(r.config, undefined);
    if (cfg !== undefined) {
      const next = JSON.stringify(mapConfig(r.type, r.id, cfg, (v, p) => (isSealed(v) ? re(v, p) : v)));
      if (next !== JSON.stringify(cfg)) core.db.run('UPDATE resources SET config = ? WHERE id = ?', next, r.id);
    }
    const info = json<unknown>(r.info, undefined);
    if (r.type === 'Blueprint' && isObj(info)) {
      const o: Obj = { ...info };
      for (const k of SYNC_INFO_SEALED)
        if (typeof o[k] === 'string' && isSealed(o[k] as string)) o[k] = re(o[k] as string, cfgPurpose(r.id, `info.${k}`));
      const next = JSON.stringify(o);
      if (next !== JSON.stringify(info)) core.db.run('UPDATE resources SET info = ? WHERE id = ?', next, r.id);
    }
  }
  for (const u of core.db.all<{ id: string; totp_secret: string }>(
    'SELECT id, totp_secret FROM users WHERE totp_secret IS NOT NULL AND totp_secret != ?',
    '',
  )) {
    if (!isSealed(u.totp_secret)) continue;
    const next = re(u.totp_secret, totpPurpose(u.id));
    if (next !== u.totp_secret) core.db.run('UPDATE users SET totp_secret = ? WHERE id = ?', next, u.id);
  }
  // directory sign-in's bind password (ldap.ts)
  const ldap = core.db.kvGet<{ bind_password?: string }>('ldap_settings');
  if (ldap?.bind_password && isSealed(ldap.bind_password)) {
    const next = re(ldap.bind_password, 'ldap:bind_password');
    if (next !== ldap.bind_password) core.db.kvSet('ldap_settings', { ...ldap, bind_password: next });
  }
  for (const k of core.db.all<{ key: string; value: string }>("SELECT key, value FROM kv WHERE key LIKE 'totp_pending:%'")) {
    const p = json<{ secret?: string; at?: number }>(k.value, {});
    if (!p.secret || !isSealed(p.secret)) continue;
    const next = re(p.secret, totpPurpose(k.key.slice('totp_pending:'.length)));
    if (next !== p.secret) core.db.kvSet(k.key, { ...p, secret: next });
  }
}
