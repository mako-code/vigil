/**
 * Secret syncs: a folder of an environment pushed to a repository's (or one of its environments') GitHub Actions
 * secrets, through the GitHub App.
 *
 * - The app's extra permissions (`secrets: write`, or `environments: write`) are asked for only by a sync
 *   (modules/github-app.ts `appSecretsRequest`); with no sync, nothing names them.
 * - A value leaves Vigil only as a sealed box to the repository's own public key (shared/node/sealed-box.ts): GitHub
 *   alone opens it. Nothing here logs or returns a value.
 * - GitHub never gives a value back. What it holds is judged by what Vigil pushed (`secret_sync_items`: the value's
 *   keyed digest from the secret manager and GitHub's `updated_at` right after the push) against what GitHub lists now.
 * - Nothing is pushed by itself: `planSync` says what a push would do (Pending), `applySync` does it (Apply).
 */
import type { SecretSync, SecretSyncAccess, SecretSyncConfig, SecretSyncDetail, SecretSyncItem, User } from '@vigil/shared';
import { githubNameFor, githubSecretNameOk, secretKey, SecretSyncConfigSchema, secretSyncPermissions, SYNC_NAME } from '@vigil/shared';
import { createHash } from 'node:crypto';
import { sealText } from '@vigil/shared/node/sealed-box';
import { audit } from './audit.ts';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { appGrants, appRepoIds, appSecretsRequest, refreshAppInstallations } from './modules/github-app.ts';
import { envOf, findEnv, listEnvs, listSecrets, openVersion, pathOf, valueIn, type SecretEnv } from './secret-store.ts';
import { getUser, HttpError } from './users.ts';

interface SyncRow {
  id: string;
  name: string;
  config: string;
  enabled: number;
  created_by: string;
  created_at: number;
  updated_at: number;
  last_push_at: number | null;
  last_push_by: string;
  last_run: string;
  last_error: string;
  checked_at: number | null;
  remote: string;
  check_error: string;
}
interface ItemRow {
  sync_id: string;
  name: string;
  source: string;
  digest: string;
  pushed_at: number;
  remote_updated_at: string;
}
interface Remote {
  name: string;
  updated_at: string;
}
const rowOf = (ident: string) =>
  core.db.get<SyncRow>(
    'SELECT * FROM secret_syncs WHERE id = ? OR name = ? COLLATE NOCASE ORDER BY (id = ?) DESC LIMIT 1',
    ident,
    ident,
    ident,
  );
const configOf = (r: SyncRow): SecretSyncConfig => ({
  ...SecretSyncConfigSchema.parse(json<Record<string, unknown>>(r.config, {})),
  enabled: !!r.enabled,
});
const itemsOf = (id: string) => core.db.all<ItemRow>('SELECT * FROM secret_sync_items WHERE sync_id = ? ORDER BY name', id);

export function getSyncRow(ident: unknown): SyncRow {
  const r = rowOf(String(ident ?? ''));
  if (!r) throw new HttpError(404, { code: 'err.secretSync.noSync', params: { name: String(ident ?? '').slice(0, 64) } });
  return r;
}

/** A sync's name and config as they may be saved. */
export function checkSync(name: unknown, config: unknown): { name: string; config: SecretSyncConfig } {
  const n = String(name ?? '').trim();
  if (!SYNC_NAME.test(n)) throw new HttpError(400, { code: 'err.secretSync.name' });
  const parsed = SecretSyncConfigSchema.safeParse(config);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new HttpError(400, { code: 'err.secretSync.notValid', params: { why: `${i?.path.join('.') ?? ''}: ${i?.message ?? ''}` } });
  }
  const c = parsed.data;
  const env = findEnv(c.source.environment);
  if (!env) throw new HttpError(404, { code: 'err.secretSync.noEnvironment', params: { name: c.source.environment } });
  c.source = { environment: env.slug, path: pathOf(c.source.path), recursive: c.source.recursive };
  // the repository's id is Core's to find (`pinRepository`), never a caller's to say
  c.dest = { ...c.dest, repository_id: '' };
  for (const [from, to] of Object.entries(c.rename))
    if (!githubSecretNameOk(to.toUpperCase())) throw new HttpError(400, { code: 'err.secretSync.badName', params: { name: to, from } });
  return { name: n, config: c };
}
/**
 * The repository a sync was saved for, by its id (through the GitHub App, which covers it). Empty while
 * no installation covers it: nothing can be pushed then, and the first push keeps the id it finds.
 */
export async function pinRepository(c: SecretSyncConfig): Promise<SecretSyncConfig> {
  // no installation covers it yet: the first push finds the id
  const ids = await appRepoIds(c.dest.repository).catch(() => undefined);
  return { ...c, dest: { ...c.dest, repository_id: ids?.repository_id ?? '' } };
}
const bodyOf = (c: SecretSyncConfig) =>
  JSON.stringify({
    description: c.description,
    source: c.source,
    dest: c.dest,
    prefix: c.prefix,
    rename: c.rename,
    exclude: c.exclude,
    prune: c.prune,
  });
export function createSync(name: string, c: SecretSyncConfig, by: string): SyncRow {
  if (rowOf(name)) throw new HttpError(409, { code: 'err.secretSync.nameTaken', params: { name } });
  const id = newId();
  const now = Date.now();
  core.db.run(
    'INSERT INTO secret_syncs (id, name, config, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    name,
    bodyOf(c),
    c.enabled ? 1 : 0,
    by,
    now,
    now,
  );
  return getSyncRow(id);
}
export function updateSync(cur: SyncRow, name: string, c: SecretSyncConfig): SyncRow {
  const other = rowOf(name);
  if (other && other.id !== cur.id) throw new HttpError(409, { code: 'err.secretSync.nameTaken', params: { name } });
  const was = configOf(cur);
  // another place to push to (another name, or another repository under the name): what was pushed to the old one
  // says nothing of the new one
  if (
    was.dest.repository.toLowerCase() !== c.dest.repository.toLowerCase() ||
    was.dest.environment !== c.dest.environment ||
    (!!was.dest.repository_id && was.dest.repository_id !== c.dest.repository_id)
  ) {
    core.db.run('DELETE FROM secret_sync_items WHERE sync_id = ?', cur.id);
    core.db.run("UPDATE secret_syncs SET remote = '[]', checked_at = NULL, check_error = '' WHERE id = ?", cur.id);
  }
  core.db.run(
    'UPDATE secret_syncs SET name = ?, config = ?, enabled = ?, updated_at = ? WHERE id = ?',
    name,
    bodyOf(c),
    c.enabled ? 1 : 0,
    Date.now(),
    cur.id,
  );
  return getSyncRow(cur.id);
}
export const deleteSync = (id: string) => void core.db.run('DELETE FROM secret_syncs WHERE id = ?', id);

/** What the GitHub App holds for a sync's destination, as Core last heard. */
export function syncAccess(c: Pick<SecretSyncConfig, 'dest'>): SecretSyncAccess {
  const needed = secretSyncPermissions(c.dest);
  const g = appGrants(c.dest.repository, needed);
  return { needed, missing: g.missing, covered: g.covered, settings_url: g.settings_url };
}

type Wanted = { source: string; digest: string; secret_id: string };
interface Source {
  wanted: Map<string, Wanted>;
  unusable: { name: string; source: string }[];
  /** the names several secrets give, with those secrets */
  clashes: Map<string, string[]>;
  /** secrets a nearer folder has one of the same name for, which is the one pushed */
  covered: { name: string; source: string; by: string }[];
}
/** What Vigil has for a sync now: each GitHub name with the secret it comes from and its value's digest (never the value). */
function sourceOf(c: SecretSyncConfig, env: SecretEnv): Source {
  const usable: (Wanted & { name: string; own: string; depth: number })[] = [];
  const unusable: { name: string; source: string }[] = [];
  const skip = new Set(c.exclude);
  for (const s of listSecrets({ path: c.source.path, recursive: c.source.recursive })) {
    if (skip.has(s.name)) continue;
    const hit = valueIn(s, { env_id: env.id, path: s.path, scopes: [] });
    if (!hit) continue;
    const gh = githubNameFor(c, s.name);
    const source = `${s.path === '/' ? '' : s.path}/${s.name}`;
    if (!githubSecretNameOk(gh)) unusable.push({ name: gh, source });
    else
      usable.push({
        name: gh,
        source,
        digest: hit.version.digest,
        secret_id: s.id,
        own: s.name,
        depth: s.path.split('/').filter(Boolean).length,
      });
  }
  // one name on GitHub holds one secret. A folder's own wins over one of the same name further down. Where several
  // others give the same (in capitals, renamed onto each other, or of the same name in two folders beside each other)
  // none is pushed: whichever Vigil picked, the other's value would stand under its name
  const wanted: Source['wanted'] = new Map();
  const clashes: Source['clashes'] = new Map();
  const covered: Source['covered'] = [];
  for (const [name, all] of Map.groupBy(usable, (x) => x.name)) {
    const near = Math.min(...all.map((x) => x.depth));
    const [first, second] = all.filter((x) => x.depth === near);
    if (!second && all.every((x) => x.own === first!.own)) {
      wanted.set(name, first!);
      for (const x of all) if (x !== first) covered.push({ name, source: x.source, by: first!.source });
    } else
      clashes.set(
        name,
        all.map((x) => x.source),
      );
  }
  return { wanted, unusable, clashes, covered };
}

/** Where every name stands, from what Vigil has, what it pushed and what GitHub listed when it was last asked. */
function planSync(r: SyncRow): SecretSyncItem[] {
  const c = configOf(r);
  const env = findEnv(c.source.environment);
  const { wanted, unusable, clashes, covered }: Source = env
    ? sourceOf(c, env)
    : { wanted: new Map(), unusable: [], clashes: new Map(), covered: [] };
  const pushed = new Map(itemsOf(r.id).map((i) => [i.name, i]));
  const remote = new Map(json<Remote[]>(r.remote, []).map((x) => [x.name.toUpperCase(), x]));
  const asked = r.checked_at !== null;
  const out: SecretSyncItem[] = [];
  for (const [name, w] of wanted) {
    const p = pushed.get(name);
    const rem = remote.get(name);
    let state: SecretSyncItem['state'];
    if (!p) state = 'new';
    else if (asked && !rem) state = 'missing';
    else if (p.digest !== w.digest) state = 'changed';
    else if (rem && p.remote_updated_at && rem.updated_at !== p.remote_updated_at) state = 'drifted';
    else state = 'in_sync';
    out.push({
      name,
      source: w.source,
      state,
      pushed_at: p?.pushed_at ?? null,
      remote_updated_at: rem?.updated_at ?? '',
      ...(!p && rem ? { replaces: true } : {}),
    });
  }
  for (const [name, p] of pushed)
    if (!wanted.has(name) && !clashes.has(name))
      out.push({ name, source: p.source, state: 'removed', pushed_at: p.pushed_at, remote_updated_at: remote.get(name)?.updated_at ?? '' });
  for (const [name, rem] of remote)
    if (!wanted.has(name) && !pushed.has(name) && !clashes.has(name))
      out.push({ name, source: '', state: 'unmanaged', pushed_at: null, remote_updated_at: rem.updated_at });
  // what GitHub holds under a name that clashes stays as it is, also what was pushed there before
  for (const [name, sources] of clashes)
    for (const source of sources)
      out.push({
        name,
        source,
        state: 'clash',
        clashes_with: sources.filter((x) => x !== source),
        pushed_at: pushed.get(name)?.pushed_at ?? null,
        remote_updated_at: remote.get(name)?.updated_at ?? '',
      });
  for (const x of covered)
    out.push({ name: x.name, source: x.source, state: 'covered', clashes_with: [x.by], pushed_at: null, remote_updated_at: '' });
  for (const u of unusable) out.push({ name: u.name, source: u.source, state: 'unusable', pushed_at: null, remote_updated_at: '' });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
/**
 * What a push would do now, as one word: every name that waits, where it stands and the keyed digest of
 * the value it would send. Whoever pushes with the word they were shown pushes that, or nothing.
 */
function planWord(r: SyncRow, items: SecretSyncItem[]): string {
  const c = configOf(r);
  const env = findEnv(c.source.environment);
  const wanted = env ? sourceOf(c, env).wanted : new Map<string, { digest: string }>();
  const lines = items
    .filter((i) => isPending(i, c.prune))
    .map((i) => `${i.name}\u0000${i.state}\u0000${wanted.get(i.name)?.digest ?? ''}`)
    .sort();
  return createHash('sha256')
    .update(`${r.id}\u0000${c.dest.repository.toLowerCase()}\u0000${c.dest.environment}\n`)
    .update(lines.join('\n'))
    .digest('hex')
    .slice(0, 32);
}
const isPending = (i: SecretSyncItem, prune: boolean) =>
  i.state === 'new' || i.state === 'changed' || i.state === 'missing' || i.state === 'drifted' || (prune && i.state === 'removed');

function syncView(r: SyncRow, items = planSync(r)): SecretSync {
  const c = configOf(r);
  return {
    ...c,
    id: r.id,
    name: r.name,
    created_by: getUser(r.created_by)?.username ?? '',
    created_at: r.created_at,
    updated_at: r.updated_at,
    last_push_at: r.last_push_at,
    last_push_by: r.last_push_by ? (getUser(r.last_push_by)?.username ?? '') : '',
    last_run: r.last_run,
    last_error: r.last_error,
    checked_at: r.checked_at,
    check_error: r.check_error,
    pending: items.filter((i) => isPending(i, c.prune)).length,
    drift: items.filter((i) => i.state === 'missing' || i.state === 'drifted').length,
    source_protected: !!findEnv(c.source.environment)?.protected,
  };
}
export const syncDetail = (r: SyncRow): SecretSyncDetail => {
  const items = planSync(r);
  return { ...syncView(r, items), items, plan: planWord(r, items) };
};
export const listSyncs = (): SecretSync[] =>
  core.db.all<SyncRow>('SELECT * FROM secret_syncs ORDER BY name COLLATE NOCASE').map((r) => syncView(r));

const base = (c: SecretSyncConfig) =>
  c.dest.environment ? `/environments/${encodeURIComponent(c.dest.environment)}/secrets` : '/actions/secrets';

/** A refusal that says what the app lacks and where to give it, when GitHub (or what Core knows) says a permission is missing. */
function refuseAccess(c: SecretSyncConfig, o: { asked?: boolean } = {}): never {
  const a = syncAccess(c);
  if (!a.covered) throw new HttpError(409, { code: 'err.secretSync.notCovered', params: { repository: c.dest.repository } });
  throw new HttpError(409, {
    code: 'err.secretSync.permissionMissing',
    params: {
      permissions: (a.missing.length || !o.asked ? a.missing : Object.keys(a.needed)).join(', ') || Object.keys(a.needed).join(', '),
      repository: c.dest.repository,
      url: a.settings_url,
    },
  });
}
async function call<T = Record<string, unknown>>(c: SecretSyncConfig, path: string, o: { method?: string; body?: unknown } = {}) {
  let r: Awaited<ReturnType<typeof appSecretsRequest<T>>>;
  try {
    r = await appSecretsRequest<T>(c.dest.repository, secretSyncPermissions(c.dest), `${base(c)}${path}`, o);
  } catch (e) {
    // the installation has not granted what a sync needs: said with where to grant it
    if (e instanceof HttpError && e.code === 'err.githubApp.theInstallationHasNotGrantedPerms') refuseAccess(c, { asked: true });
    throw e;
  }
  if (!r) refuseAccess(c);
  if (r.status === 403) refuseAccess(c, { asked: true });
  return r;
}

/** Ask GitHub what it holds now (names and when each last changed; never a value), and keep the answer. */
export async function checkSyncRemote(r: SyncRow): Promise<SyncRow> {
  const c = configOf(r);
  try {
    // a permission accepted on GitHub a moment ago is known here once the installations are read again
    if (syncAccess(c).missing.length) await refreshAppInstallations().catch(() => {});
    const all: Remote[] = [];
    for (let page = 1; page <= 20; page++) {
      const a = await call<{ total_count?: number; secrets?: { name?: string; updated_at?: string }[] }>(c, `?per_page=100&page=${page}`);
      if (a.status === 404)
        throw new HttpError(404, {
          code: c.dest.environment ? 'err.secretSync.noGithubEnvironment' : 'err.secretSync.noRepository',
          params: { repository: c.dest.repository, environment: c.dest.environment },
        });
      if (a.status !== 200 || !Array.isArray(a.json?.secrets))
        throw new HttpError(502, { code: 'err.secretSync.githubAnswered', params: { status: a.status } });
      for (const s of a.json.secrets)
        if (typeof s.name === 'string') all.push({ name: s.name.toUpperCase(), updated_at: String(s.updated_at ?? '') });
      if (a.json.secrets.length < 100) break;
    }
    core.db.run("UPDATE secret_syncs SET remote = ?, checked_at = ?, check_error = '' WHERE id = ?", JSON.stringify(all), Date.now(), r.id);
  } catch (e) {
    core.db.run('UPDATE secret_syncs SET check_error = ? WHERE id = ?', (e as Error).message.slice(0, 500), r.id);
    throw e;
  }
  return getSyncRow(r.id);
}

export interface SyncRun {
  written: string[];
  removed: string[];
  left: string[];
}
/**
 * Push what waits: each new, changed, missing or drifted name sealed to the repository's key and written; with
 * `prune`, each name Vigil pushed and no longer has removed. `only` narrows it to some names. Values are opened one
 * at a time, sealed at once, and never kept or said.
 */
export async function applySync(
  r: SyncRow,
  by: User,
  o: { only?: string[]; plan?: string; mayPush?: (holder: SecretEnv, key: string, is_secret: boolean) => void } = {},
): Promise<SyncRun> {
  let c = configOf(r);
  if (!c.enabled) throw new HttpError(409, { code: 'err.secretSync.off', params: { name: r.name } });
  const env = envOf(c.source.environment);
  // to the repository this sync was saved for, by its id. One that only has the name now (the first was
  // renamed, moved or deleted, and someone made another) gets nothing
  const there = await appRepoIds(c.dest.repository).catch(() => undefined);
  if (!there) refuseAccess(c);
  if (c.dest.repository_id && c.dest.repository_id !== there.repository_id)
    throw new HttpError(409, { code: 'err.secretSync.otherRepository', params: { repository: c.dest.repository, name: r.name } });
  if (!c.dest.repository_id) {
    c = { ...c, dest: { ...c.dest, repository_id: there.repository_id } };
    core.db.run('UPDATE secret_syncs SET config = ? WHERE id = ?', bodyOf(c), r.id);
  }
  r = await checkSyncRemote(getSyncRow(r.id));
  const { wanted } = sourceOf(c, env);
  const only = o.only?.length ? new Set(o.only.map((n) => n.toUpperCase())) : undefined;
  const plan = planSync(r);
  // pushed with the plan its person was shown, it pushes that plan or nothing
  if (o.plan !== undefined && o.plan !== planWord(r, plan))
    throw new HttpError(409, { code: 'err.secretSync.changedSince', params: { name: r.name } });
  const todo = plan.filter((i) => isPending(i, c.prune) && (!only || only.has(i.name)));
  // a push is an export. Every value it would send is asked for as a read of that value is (Reveal, and
  // the secrets password when one is set), before anything is sent
  if (o.mayPush) {
    const envs = new Map(listEnvs().map((e) => [e.id, e]));
    for (const i of todo) {
      const w = i.state === 'removed' ? undefined : wanted.get(i.name);
      const secret = w ? listSecrets().find((x) => x.id === w.secret_id) : undefined;
      const hit = secret ? valueIn(secret, { env_id: env.id, path: secret.path, scopes: [] }) : undefined;
      if (secret && hit) o.mayPush(envs.get(hit.env_id) ?? env, secretKey(secret.path, secret.name), !!secret.is_secret);
    }
  }
  const run: SyncRun = { written: [], removed: [], left: [] };
  let error = '';
  try {
    const key = todo.some((i) => i.state !== 'removed') ? await call<{ key_id?: string; key?: string }>(c, '/public-key') : undefined;
    if (key && (key.status !== 200 || typeof key.json?.key !== 'string' || !key.json.key_id))
      throw new HttpError(502, { code: 'err.secretSync.githubAnswered', params: { status: key.status } });
    for (const i of todo) {
      if (i.state === 'removed') {
        const d = await call(c, `/${encodeURIComponent(i.name)}`, { method: 'DELETE' });
        if (d.status !== 204 && d.status !== 404)
          throw new HttpError(502, { code: 'err.secretSync.githubAnswered', params: { status: d.status } });
        core.db.run('DELETE FROM secret_sync_items WHERE sync_id = ? AND name = ?', r.id, i.name);
        run.removed.push(i.name);
        continue;
      }
      const w = wanted.get(i.name);
      const secret = w ? listSecrets().find((s) => s.id === w.secret_id) : undefined;
      const hit = secret ? valueIn(secret, { env_id: env.id, path: secret.path, scopes: [] }) : undefined;
      if (!w || !hit) continue;
      const put = await call(c, `/${encodeURIComponent(i.name)}`, {
        method: 'PUT',
        body: { encrypted_value: sealText(openVersion(hit.version), key!.json!.key!), key_id: String(key!.json!.key_id) },
      });
      if (put.status !== 201 && put.status !== 204)
        throw new HttpError(502, { code: 'err.secretSync.githubAnswered', params: { status: put.status } });
      // when GitHub says it changed, read back: a later change there is then seen as drift
      const got = await call<{ updated_at?: string }>(c, `/${encodeURIComponent(i.name)}`);
      core.db.run(
        'INSERT INTO secret_sync_items (sync_id, name, source, digest, pushed_at, remote_updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(sync_id, name) DO UPDATE SET source = excluded.source, digest = excluded.digest, pushed_at = excluded.pushed_at, remote_updated_at = excluded.remote_updated_at',
        r.id,
        i.name,
        w.source,
        hit.version.digest,
        Date.now(),
        String(got.json?.updated_at ?? ''),
      );
      run.written.push(i.name);
    }
  } catch (e) {
    error = (e as Error).message.slice(0, 500);
    throw e;
  } finally {
    run.left = todo.map((i) => i.name).filter((n) => !run.written.includes(n) && !run.removed.includes(n));
    core.db.run(
      'UPDATE secret_syncs SET last_push_at = ?, last_push_by = ?, last_error = ? WHERE id = ?',
      run.written.length || run.removed.length ? Date.now() : r.last_push_at,
      run.written.length || run.removed.length ? by.id : r.last_push_by,
      error,
      r.id,
    );
    if (run.written.length || run.removed.length) {
      // values left Vigil (sealed to GitHub): which names and where to, never a value
      audit({
        action: 'secret_sync.pushed',
        outcome: error ? 'failure' : 'success',
        actor: by,
        target: { type: 'SecretSync', id: r.id, name: r.name },
        details: {
          sync: r.name,
          env: env.slug,
          path: c.source.path,
          dest: `${c.dest.repository}${c.dest.environment ? ` (${c.dest.environment})` : ''}`,
          names: run.written,
          count: run.written.length,
          removed: run.removed.length,
        },
      });
    }
    // checkSyncRemote records its own check_error
    await checkSyncRemote(getSyncRow(r.id)).catch(() => {});
  }
  return run;
}

/** Every sync that is on is looked at again (the hourly job): what GitHub holds now, so drift shows without a visit. */
export async function checkAllSyncs() {
  // checkSyncRemote records its own check_error
  for (const r of core.db.all<SyncRow>('SELECT * FROM secret_syncs WHERE enabled = 1')) await checkSyncRemote(r).catch(() => {});
}
