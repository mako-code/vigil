/**
 * The importer (Settings › Import, `vigil import`): a setup brought over from another tool. Each source reads
 * itself and is mapped onto Vigil's model: Komodo (import/komodo.ts, import/komodo-plan.ts), and the compose-shaped
 * ones through one shape (import/found.ts): compose folders on a server (import/folders.ts, read by Vigil's own
 * agent), Portainer (import/portainer.ts), Arcane (import/arcane.ts).
 *
 *   ConnectImportSource { source, address, key, secret?, fingerprint?, plain_http? } | { source: folders, server, folder }
 *                                       read the tool (nothing in Vigil changes): the preview, and a session that
 *                                       holds the key in memory for this import
 *   GetImportPreview { session }        the preview again, with what the import did so far
 *   RunImport { session, environment?, choices?, tokens? }   an execution: everything chosen, in one run, resumable
 *                                       and idempotent by the source's ids (import_items); `tokens`: the passwords of
 *                                       accounts the source never returns, sealed as they are stored
 *   HandOverImport { session, rows? }   an execution: the old tool told to stop managing what came over (auto update,
 *                                       polling, webhooks, schedules), by its own API (a folder: nothing to call, the
 *                                       last page's checklist)
 *   EndImport { session }               forget the session and its key now
 *   ListImportedItems { source? }       what imports brought over (the source-id map)
 *
 * Security (docs/EVIDENCE.md › Importer, komodo-import-attacks.test.ts): admins only, every call. The key is held in this process's memory by
 * the session only (never in the store, a run, the audit log, a log line or an error), the session belongs to the
 * person who opened it and ends after IDLE_MS unused, at EndImport, or when Core stops. Every value that comes over is
 * a secret (sealed, versioned) in the environment the person picks; the preview carries names and counts, never a
 * value. Imported scripts and compose files are data: nothing runs, deploys or pulls during an import, and running
 * containers are not touched (an app takes over its project at its first deploy in Vigil).
 *
 * What the source says is an attacker's to choose. For every source, not Komodo alone:
 *   - no text and no value from a source may name a secret of Vigil's (`foreignRefs`: the row is left out), and a
 *     source's own variable syntax becomes a reference only for a variable that comes over (`RefRules`); what the
 *     import is about to make is asked once more (`strayRefs`) before it is made;
 *   - a value from a source never replaces or shadows a secret it did not make (`VigilView.foreign`, `folderFor`);
 *   - nothing that sends, runs or starts by itself comes over turned on: channels, schedules, webhooks, auto update;
 *   - a container is taken over only by its id, never one of a compose project or a swarm (app-adopt.ts);
 *   - a key goes over plain http to another host only when the person said so (`plain_http`).
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  BuildMachineSchema,
  IMPORT_KEY_PAIR,
  IMPORT_SOURCE_NAMES,
  IMPORT_SOURCE_REACH,
  IMPORT_SOURCES,
  IMPORT_SOURCES_READY,
  pollEvery,
  secretKey,
  type ImportedItem,
  type ImportOutcome,
  type ImportPreview,
  type ImportRow,
  type ImportSource,
  type Log,
  type Resource,
  type ResourceType,
  type User,
} from '@vigil/shared';
import { execute, read, write, type ApiContext, type ExecuteContext } from '../api.ts';
import { agent, isConnected } from '../agents.ts';
import { audit } from '../audit.ts';
import { core } from '../core.ts';
import { newId } from '../db.ts';
import { leakFindings } from '../leaks.ts';
import { containersOn, refreshContainers } from '../monitor.ts';
import { requireAdmin } from '../permissions.ts';
import { allResources, createResource, findResource, getResource, updateConfig, updateInfo } from '../resources.ts';
import { envOf, findSecret, listEnvs, submitChange, type ChangeItem } from '../secret-store.ts';
import { GIT_TOKEN_PURPOSE, REGISTRY_TOKEN_PURPOSE } from '../secrets.ts';
import { addLogScrubber } from '../updates.ts';
import { HttpError } from '../users.ts';
import { sealStored } from '../vault.ts';
import { takeOverRefusal } from './app-adopt.ts';
import { KOMODO_HAND_OVER, KomodoClient, readKomodo, type KomodoSnapshot, type KResource } from '../import/komodo.ts';
import {
  appOfDeployment,
  appOfStack,
  blueprintOfSync,
  buildOf,
  channelOfAlerter,
  choiceFor,
  findIn,
  machineOfBuilder,
  NO_REFS,
  ownRefs,
  planKomodo,
  projectOf,
  secretOfVariable,
  setLeakCounter,
  strayRefs,
  workflowOfAction,
  workflowOfProcedure,
  workflowOfRepo,
  type RefRules,
  type Resolver,
  type VigilView,
} from '../import/komodo-plan.ts';
import {
  CertificateNotTrusted,
  plainHttpAway,
  shownAddress,
  SourceError,
  sourceAddress,
  type SourceAddress,
} from '../import/source-http.ts';
import { appOfFound, planFound, sharedValues, type Found, type FoundResolver } from '../import/found.ts';
import { foundOfFolders } from '../import/folders.ts';
import { portainerHandOver, readPortainer, type PortainerSnapshot } from '../import/portainer.ts';
import { arcaneHandOver, readArcane, type ArcaneSnapshot } from '../import/arcane.ts';

/** a session unused this long is forgotten, its key with it */
const IDLE_MS = 30 * 60_000;
/** sessions at once (each holds a snapshot of a tool in memory) */
const MAX_SESSIONS = 4;
/** a key or secret longer than this is no key */
const KEY_MAX = 512;

/** What a compose-shaped source read: its Found, and what its hand-over needs of the source's own answers. */
type FoundSnapshot = {
  found: Found;
  portainer?: PortainerSnapshot;
  arcane?: ArcaneSnapshot;
  folder?: { server_id: string; server: string; path: string };
};

interface Session {
  id: string;
  user_id: string;
  source: ImportSource;
  /** the tool's address (an API source); a folder source has none */
  address?: SourceAddress;
  /** where it was read, as Vigil shows it: the address, or server:folder */
  where: string;
  /** a digest of where: which instance of the tool (import_items.instance) */
  instance: string;
  /** held in memory for this import only */
  key: { key: string; secret: string };
  /** an account's password given for this import (RunImport tokens), held while the run uses it */
  tokens: string[];
  snapshot: KomodoSnapshot | FoundSnapshot;
  preview: ImportPreview;
  outcomes: ImportOutcome[];
  handed: string[];
  running: boolean;
  used_at: number;
}
const sessions = new Map<string, Session>();
/** the people whose connect is reading a tool now (each holds up to a snapshot in memory while it does) */
const connecting = new Set<string>();
/** a hand-over tells the tool one thing per call: longer in all than a read */
const HAND_OVER_DEADLINE = 15 * 60_000;
/** the comment of the secret change an import makes: which tool, where (what `VigilView.foreign` knows its own by) */
const changeComment = (s: Pick<Session, 'source' | 'where'>) =>
  `Imported from ${s.source === 'folders' ? 'compose folders' : IMPORT_SOURCE_NAMES[s.source]} at ${s.where}`;

/** every key and secret a live session holds: taken out of every run's log (updates.ts), whatever wrote it there */
function scrubKeys(text: string): string {
  let out = text;
  for (const s of sessions.values()) {
    for (const v of [s.key.key, s.key.secret, ...s.tokens]) if (v.length >= 6 && out.includes(v)) out = out.split(v).join('********');
  }
  return out;
}

function forget(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  // the strings themselves stay until the collector takes them; nothing points at them from here on
  s.key = { key: '', secret: '' };
  s.tokens = [];
  sessions.delete(id);
}
function sweep(now = Date.now()) {
  for (const s of [...sessions.values()]) if (!s.running && now - s.used_at > IDLE_MS) forget(s.id);
}

/** the session, for the person who opened it (an admin's own: another admin's is not theirs to use) */
function sessionOf(id: unknown, user: User): Session {
  sweep();
  const s = typeof id === 'string' ? sessions.get(id) : undefined;
  if (!s || s.user_id !== user.id) throw new HttpError(404, { code: 'err.import.noSession' });
  s.used_at = Date.now();
  return s;
}

/** Only admins import: it makes every kind of thing, accounts and secrets. An API key needs Manage. */
function requireImporter(user: User) {
  requireAdmin(user);
  if (user.key_scope && user.key_scope.access !== 'Manage') throw new HttpError(403, { code: 'err.import.manageKey' });
}

const instanceOf = (where: string) => createHash('sha256').update(`vigil-import:${where.toLowerCase()}`).digest('hex').slice(0, 16);
const isKomodo = (snap: Session['snapshot']): snap is KomodoSnapshot => !('found' in snap);
const foundOf = (s: Pick<Session, 'snapshot'>) => (s.snapshot as FoundSnapshot).found;
/** the tool's name, as people know it (a product's) */
const toolOf = (s: Pick<Session, 'source'>) => (s.source === 'folders' ? 'the folder' : IMPORT_SOURCE_NAMES[s.source]);

// ------------------------------------------------------------------ what Vigil has
function vigilView(source: ImportSource, instance: string, comment: string): VigilView {
  const names = (type: ResourceType) => new Set(allResources(type).map((r) => r.name));
  const accounts = (table: 'git_accounts' | 'registry_accounts') =>
    new Set(
      core.db.all<{ domain: string; username: string }>(`SELECT domain, username FROM ${table}`).map((a) => `${a.domain}|${a.username}`),
    );
  const imported = new Map<string, { type: string; id: string; name: string; present: boolean }>();
  for (const it of importedItems(source, instance))
    imported.set(`${it.kind}:${it.source_id}`, { type: it.target_type, id: it.target_id, name: it.target_name, present: it.present });
  return {
    names: {
      Server: names('Server'),
      App: names('App'),
      Build: names('Build'),
      Workflow: names('Workflow'),
      Blueprint: names('Blueprint'),
      NotificationChannel: names('NotificationChannel'),
    },
    servers: allResources('Server').map((s) => ({ id: s.id, name: s.name, address: s.config.address })),
    apps: allResources('App').map((a) => ({
      id: a.id,
      name: a.name,
      server_id: a.config.server_id,
      project: a.config.project_name || a.name,
    })),
    git: accounts('git_accounts'),
    registries: accounts('registry_accounts'),
    tags: new Map(core.db.all<{ id: string; name: string }>('SELECT id, name FROM tags').map((t) => [t.name, t.id])),
    machines: new Set(core.db.all<{ name: string }>('SELECT name FROM build_machines').map((m) => m.name)),
    secrets: new Set(
      core.db
        .all<{ path: string; name: string }>('SELECT path, name FROM secrets WHERE deleted_at IS NULL')
        .map((x) => secretKey(x.path, x.name)),
    ),
    // the secrets with a value that an import from this tool at this address did not write
    foreign: new Set(
      core.db
        .all<{ path: string; name: string }>(
          `SELECT s.path, s.name FROM secrets s WHERE s.deleted_at IS NULL AND EXISTS (
             SELECT 1 FROM secret_versions v LEFT JOIN secret_changes c ON c.id = v.change_id
              WHERE v.secret_id = s.id AND NOT (c.source IS 'import' AND c.comment IS ?))`,
          comment,
        )
        .map((x) => secretKey(x.path, x.name)),
    ),
    folders: new Set(
      core.db.all<{ p: string | null }>("SELECT DISTINCT json_extract(config, '$.secret_path') AS p FROM resources").map((x) => x.p || '/'),
    ),
    cores: new Set(Object.keys(core.config.secrets)),
    imported,
  };
}

interface ItemRow {
  source: string;
  instance: string;
  kind: string;
  source_id: string;
  source_name: string;
  target_type: string;
  target_id: string;
  target_name: string;
  run_id: string;
  imported_at: number;
  handed_over_at: number | null;
}
/** whether what an import made is still in Vigil */
function present(type: string, id: string): boolean {
  switch (type) {
    case 'GitAccount':
      return !!core.db.get('SELECT 1 FROM git_accounts WHERE id = ?', id);
    case 'RegistryAccount':
      return !!core.db.get('SELECT 1 FROM registry_accounts WHERE id = ?', id);
    case 'Tag':
      return !!core.db.get('SELECT 1 FROM tags WHERE id = ?', id);
    case 'BuildMachine':
      return !!core.db.get('SELECT 1 FROM build_machines WHERE name = ?', id);
    case 'Secret':
      return !!core.db.get('SELECT 1 FROM secrets WHERE id = ? AND deleted_at IS NULL', id);
    default:
      return !!findResource(type as ResourceType, id);
  }
}
function importedItems(source?: string, instance?: string): ImportedItem[] {
  const rows = core.db.all<ItemRow>(
    `SELECT * FROM import_items ${source ? `WHERE source = ?${instance ? ' AND instance = ?' : ''}` : ''} ORDER BY imported_at DESC LIMIT 10000`,
    ...(source ? [source, ...(instance ? [instance] : [])] : []),
  );
  return rows.map((r) => ({ ...r, source: r.source as ImportSource, present: present(r.target_type, r.target_id) }));
}
function remember(s: Session, row: ImportRow, target: { type: string; id: string; name: string }, run_id: string) {
  const [kind, ...rest] = row.id.split(':');
  core.db.run(
    `INSERT INTO import_items (source, instance, kind, source_id, source_name, target_type, target_id, target_name, run_id, imported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, instance, kind, source_id) DO UPDATE SET source_name = excluded.source_name, target_type = excluded.target_type, target_id = excluded.target_id, target_name = excluded.target_name, run_id = excluded.run_id, imported_at = excluded.imported_at, handed_over_at = NULL`,
    s.source,
    s.instance,
    kind,
    rest.join(':'),
    row.name.slice(0, 200),
    target.type,
    target.id,
    target.name,
    run_id,
    Date.now(),
  );
}

// ------------------------------------------------------------------ connect: read the tool, plan, nothing written
function previewOf(s: Pick<Session, 'id' | 'source' | 'address' | 'snapshot' | 'instance' | 'where'>): ImportPreview {
  const view = vigilView(s.source, s.instance, changeComment(s));
  const snap = s.snapshot;
  const plan = isKomodo(snap) ? planKomodo(snap, view) : planFound(snap.found, view, s.source === 'folders' ? 'imported' : s.source);
  const notes = [...(s.address && plainHttpAway(s.address) ? [{ code: 'plainHttp' as const }] : []), ...plan.notes];
  const folder = isKomodo(snap) ? undefined : snap.folder;
  return {
    session: s.id,
    source: s.source,
    address: s.where,
    version: isKomodo(snap) ? snap.version : snap.found.version,
    admin: isKomodo(snap) ? snap.admin : snap.found.admin,
    rows: plan.rows,
    notes,
    environments: listEnvs().map((e) => ({ slug: e.slug, name: e.name, protected: !!e.protected })),
    expires_at: Date.now() + IDLE_MS,
    hand_over: s.source === 'folders' ? 'checklist' : 'api',
    ...(folder ? { folder } : {}),
  };
}

/** a source's refusal in Vigil's words (a code with its params): never the key, never what the source said in full */
function refusal(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  if (e instanceof CertificateNotTrusted)
    return new HttpError(409, { code: 'err.import.certificate', params: { fingerprint: e.fingerprint, subject: e.subject || '-' } });
  if (e instanceof SourceError) {
    if (e.kind === 'status' && (e.status === 401 || e.status === 403)) return new HttpError(400, { code: 'err.import.keyRefused' });
    if (e.kind === 'status' && e.status === 404) return new HttpError(400, { code: 'err.import.notTheTool' });
    return new HttpError(400, { code: 'err.import.sourceSaid', params: { why: e.message.slice(0, 300) } });
  }
  return new HttpError(400, { code: 'err.import.sourceSaid', params: { why: 'it did not answer as it should' } });
}

async function connect(
  p: {
    source?: unknown;
    address?: unknown;
    key?: unknown;
    secret?: unknown;
    fingerprint?: unknown;
    plain_http?: unknown;
    server?: unknown;
    folder?: unknown;
  },
  ctx: ApiContext,
): Promise<ImportPreview> {
  requireImporter(ctx.user);
  const source = String(p.source ?? '') as ImportSource;
  if (!(IMPORT_SOURCES as readonly string[]).includes(source))
    throw new HttpError(400, { code: 'err.import.unknownSource', params: { source: String(p.source ?? '').slice(0, 40) } });
  if (!IMPORT_SOURCES_READY.includes(source)) throw new HttpError(400, { code: 'err.import.notYet', params: { source } });
  if (IMPORT_SOURCE_REACH[source] === 'folder') return connectFolder(source, p, ctx);
  const pair = IMPORT_KEY_PAIR.includes(source);
  const key = typeof p.key === 'string' ? p.key.trim() : '';
  const secret = pair && typeof p.secret === 'string' ? p.secret.trim() : '';
  if (!key || (pair && !secret)) throw new HttpError(400, { code: pair ? 'err.import.keyAndSecret' : 'err.import.key' });
  if (key.length > KEY_MAX || secret.length > KEY_MAX || /[\r\n\0]/.test(key + secret))
    throw new HttpError(400, { code: 'err.import.keyShape' });
  let address: SourceAddress;
  try {
    address = sourceAddress(p.address, p.fingerprint);
  } catch (e) {
    throw refusal(e);
  }
  // over plain http to another host the key is read by whoever sits between: only when the person said so
  if (plainHttpAway(address) && p.plain_http !== true)
    throw new HttpError(409, { code: 'err.import.plainHttp', params: { address: shownAddress(address) } });
  return reading(ctx.user, async () => {
    if (source === 'komodo') return { snapshot: await readKomodo(new KomodoClient(address, { key, secret })) };
    if (source === 'portainer') {
      const r = await readPortainer(address, key);
      return { snapshot: { found: r.found, portainer: r.raw } };
    }
    const r = await readArcane(address, key);
    return { snapshot: { found: r.found, arcane: r.raw } };
  }).then(({ snapshot }) => open({ source, address, where: shownAddress(address), snapshot, key: { key, secret } }, ctx.user));
}

/**
 * One connect per person at a time, and those under way count as sessions (each reads a whole tool into
 * memory before it is one); a second connect replaces the person's session. `read` reads the tool; its refusal is
 * said in Vigil's words.
 */
async function reading<T>(user: User, read: () => Promise<T>): Promise<T> {
  sweep();
  if (connecting.has(user.id)) throw new HttpError(429, { code: 'err.import.busy' });
  for (const s of [...sessions.values()]) if (s.user_id === user.id && !s.running) forget(s.id);
  if (sessions.size + connecting.size >= MAX_SESSIONS) throw new HttpError(429, { code: 'err.import.busy' });
  connecting.add(user.id);
  try {
    return await read();
  } catch (e) {
    throw refusal(e);
  } finally {
    connecting.delete(user.id);
  }
}
function open(o: Pick<Session, 'source' | 'address' | 'where' | 'snapshot' | 'key'>, user: User): ImportPreview {
  const id = `imp_${randomBytes(18).toString('base64url')}`;
  const base = { ...o, id, instance: instanceOf(o.where) };
  const s: Session = {
    ...base,
    user_id: user.id,
    tokens: [],
    preview: previewOf(base),
    outcomes: [],
    handed: [],
    running: false,
    used_at: Date.now(),
  };
  sessions.set(id, s);
  return s.preview;
}

/** a folder on a server Vigil reaches: its agent reads the compose folders there (no key: nothing but files) */
async function connectFolder(source: ImportSource, p: { server?: unknown; folder?: unknown }, ctx: ApiContext): Promise<ImportPreview> {
  const server = typeof p.server === 'string' && p.server ? findResource('Server', p.server) : undefined;
  if (!server) throw new HttpError(400, { code: 'err.import.noServer' });
  const folder = typeof p.folder === 'string' ? p.folder.trim().replace(/(?<!\/)\/+$/, '') || '/' : '';
  if (!folder.startsWith('/') || folder.length > 1024 || /[\r\n\0]/.test(folder) || folder.split('/').includes('..'))
    throw new HttpError(400, { code: 'err.import.folderShape' });
  if (!isConnected(server.id)) throw new HttpError(409, { code: 'err.import.serverOffline', params: { server: server.name } });
  const { read, projects } = await reading(ctx.user, async () => {
    let read;
    try {
      read = await agent(server.id).call('files.compose_folders', { dir: folder }, { timeout: 60_000 });
    } catch (e) {
      throw new HttpError(400, { code: 'err.import.folderUnread', params: { why: String((e as Error).message ?? e).slice(0, 300) } });
    }
    // what runs there (which folder each compose project runs from): none when Docker is off or the call fails
    const projects = await agent(server.id)
      .call('docker.compose.projects', {}, { timeout: 30_000 })
      .catch(() => []);
    return { read, projects: Array.isArray(projects) ? projects : [] };
  });
  const found = foundOfFolders({ id: server.id, name: server.name }, read, projects);
  return open(
    {
      source,
      where: `${server.name}:${read.dir}`,
      snapshot: { found, folder: { server_id: server.id, server: server.name, path: read.dir } },
      key: { key: '', secret: '' },
    },
    ctx.user,
  );
}

// ------------------------------------------------------------------ the import
/** n and its noun, for the run's English words ("1 value", "2 values") */
const nOf = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const line = (stage: string, text: string, success = true): Log => ({
  stage,
  command: '',
  stdout: success ? text : '',
  stderr: success ? '' : text,
  success,
  start_ts: Date.now(),
  end_ts: Date.now(),
});

/** Kinds in the order they are made: what is named by what comes after it first. */
const ORDER = [
  'Tag',
  'Server',
  'GitAccount',
  'RegistryAccount',
  'Builder',
  'Variable',
  'Build',
  'Stack',
  'Deployment',
  'Repo',
  'Action',
  'Procedure',
  'ResourceSync',
  'Alerter',
];
/** the same for a compose-shaped source (found.ts) */
const FOUND_ORDER = ['Server', 'GitAccount', 'RegistryAccount', 'SharedEnv', 'App'];
/** an account's password given for the import: a line of text, as long as a token is */
const TOKEN_MAX = 4096;

async function runImport(p: { session?: unknown; environment?: unknown; choices?: unknown; tokens?: unknown }, ctx: ExecuteContext) {
  const s = sessionOf(p.session, ctx.user);
  if (s.running) throw new HttpError(409, { code: 'err.import.running' });
  // passwords the source never returns, given now: held for this run only (scrubbed from its log as the key is)
  const tokens = new Map<string, string>();
  for (const [row, t] of Object.entries(p.tokens && typeof p.tokens === 'object' ? (p.tokens as Record<string, unknown>) : {}).slice(
    0,
    500,
  )) {
    if (typeof t !== 'string' || !t.trim()) continue;
    if (t.length > TOKEN_MAX || /[\r\n\0]/.test(t)) throw new HttpError(400, { code: 'err.import.tokenShape' });
    tokens.set(row, t.trim());
  }
  const run_id = ctx.update.update.id;
  const env = envOf(typeof p.environment === 'string' && p.environment ? p.environment : 'base');
  // a session that says it runs is never swept, and holds its key and these passwords until it ends: from
  // here on everything that can throw is inside `guarded`, whose end clears them
  s.running = true;
  s.tokens = [...tokens.values()];
  let finished = false;
  const release = () => {
    if (finished) return;
    s.running = false;
    s.tokens = [];
    tokens.clear();
    s.used_at = Date.now();
  };
  try {
    return await runImportOf(s, p, ctx, tokens, run_id, env, () => {
      finished = true;
    });
  } finally {
    release();
  }
}

async function runImportOf(
  s: Session,
  p: { choices?: unknown },
  ctx: ExecuteContext,
  tokens: Map<string, string>,
  run_id: string,
  env: ReturnType<typeof envOf>,
  ended: () => void,
) {
  const asked = (p.choices && typeof p.choices === 'object' ? p.choices : {}) as Record<string, { choice?: unknown; into?: unknown }>;
  const komodo = isKomodo(s.snapshot);
  const S = s.snapshot as KomodoSnapshot;
  const F = komodo ? undefined : foundOf(s);
  // the preview again, against Vigil as it is now (an earlier run may have made some of it)
  s.preview = previewOf(s);
  const rows = new Map(s.preview.rows.map((r) => [r.id, r]));
  const decided = new Map([...rows.values()].map((r) => [r.id, choiceFor(r, asked[r.id])]));
  const outcomes = new Map<string, ImportOutcome>();
  /** what each row is in Vigil (made now, merged into, or made by an earlier import) */
  const made = new Map<string, { type: string; id: string; name: string }>();
  for (const r of rows.values()) if (r.done) made.set(r.id, r.done);
  const wanted = (id: string) => {
    const r = rows.get(id);
    if (!r || r.done) return false;
    return decided.get(id)?.choice !== 'skip';
  };
  // names are known before anything is made (the preview's), ids once it is
  const resolve: Resolver = {
    server: (kid) => {
      const m = made.get(`Server:${kid}`);
      return m ? { id: m.id, name: m.name } : undefined;
    },
    name: (kind, kid) => {
      const id = `${kind}:${kid}`;
      if (made.has(id)) return made.get(id)!.name;
      const r = rows.get(id);
      return r && wanted(id) && decided.get(id)?.choice === 'import' ? r.target_name : undefined;
    },
    id: (kind, kid) => made.get(`${kind}:${kid}`)?.id,
  };
  const done = (row: ImportRow, status: ImportOutcome['status'], target?: { type: string; id: string; name: string }, error?: string) => {
    outcomes.set(row.id, { row: row.id, status, ...(target ? { target } : {}), ...(error ? { error } : {}) });
    if (target && (status === 'imported' || status === 'merged')) {
      made.set(row.id, target);
      remember(s, row, target, run_id);
    }
  };
  const tagIds = (k: KResource) => k.tags.map((t) => made.get(`Tag:${t}`)?.id).filter((x): x is string => !!x);
  const push = (l: Log) => ctx.update.push(l);
  const fresh = new Set<string>();
  // a [[NAME]] becomes a reference only for a variable that comes over in this run, or came over before
  const cores = new Set(Object.keys(core.config.secrets));
  const rules: RefRules = {
    variable: (name) => {
      const r = rows.get(`Variable:${name}`);
      return !!r && (!!r.done || wanted(r.id));
    },
    cores: (name) => cores.has(name),
  };
  // a merged app keeps the values it reads: one of Komodo's goes to its folder only under a name that
  // resolves to nothing there now (not in the folder, not in a folder above it, not as a secret of Core's own)
  const have = new Set(
    core.db
      .all<{ path: string; name: string }>('SELECT path, name FROM secrets WHERE deleted_at IS NULL')
      .map((x) => secretKey(x.path, x.name)),
  );
  const resolvesNow = (folder: string, name: string) => {
    if (cores.has(name)) return true;
    for (let f = folder; ; f = f.slice(0, f.lastIndexOf('/')) || '/') {
      if (have.has(secretKey(f, name))) return true;
      if (f === '/') return false;
    }
  };
  /** where a row's values go: the folder the preview chose, or the folder of the app it merges into */
  const intoOf = (r: ImportRow, d: { choice: string; into?: string }) => {
    const merged = d.choice === 'merge' && d.into ? findResource('App', d.into) : undefined;
    return { rules, folder: merged ? (merged.config as { secret_path?: string }).secret_path || '/' : r.folder, merged: !!merged };
  };
  const kept: Record<string, number> = {};
  const foundResolve: FoundResolver = {
    server: (fid) => {
      const m = made.get(`Server:${fid}`);
      return m ? { id: m.id, name: m.name } : undefined;
    },
    shared: (fid) => {
      const id = `SharedEnv:${fid}`;
      return made.has(id) || wanted(id) ? (rows.get(id)?.folder ?? made.get(id)?.name) : undefined;
    },
    account: (fid) => {
      const a = F?.accounts.find((x) => x.id === fid);
      if (!a) return undefined;
      const id = `${a.kind === 'git' ? 'GitAccount' : 'RegistryAccount'}:${fid}`;
      const there = core.db.get(
        `SELECT 1 FROM ${a.kind === 'git' ? 'git_accounts' : 'registry_accounts'} WHERE domain = ? AND username = ?`,
        a.domain,
        a.username,
      );
      return made.has(id) || there || (wanted(id) && tokens.has(id)) ? a.username : undefined;
    },
  };
  const order = komodo ? ORDER : FOUND_ORDER;

  try {
    push(
      line(
        'Import',
        `Importing from ${s.source === 'folders' ? 'the compose folders at' : `${IMPORT_SOURCE_NAMES[s.source]} ${(komodo ? S.version : F!.version) || ''} at`} ${s.where}: ${[...decided.values()].filter((d) => d.choice !== 'skip').length} of ${rows.size} things chosen. Values go to the ${env.name} environment as secrets.`.replace(
          / {2}/g,
          ' ',
        ),
      ),
    );
    for (const r of rows.values()) if (r.done) outcomes.set(r.id, { row: r.id, status: 'already', target: r.done });

    // the values first (secrets the configs made below name): one change in the chosen environment
    const items: ChangeItem[] = [];
    const valuesFor: Record<string, number> = {};
    const add = (rowId: string, vs: { path: string; name: string; value: string; description?: string }[]) => {
      for (const x of vs)
        items.push({
          path: x.path,
          name: x.name,
          value: x.value,
          is_secret: true,
          ...(x.description ? { description: x.description } : {}),
        });
      valuesFor[rowId] = (valuesFor[rowId] ?? 0) + vs.length;
    };
    for (const kind of order) {
      for (const r of [...rows.values()].filter((x) => x.id.startsWith(`${kind}:`) && wanted(x.id))) {
        const kid = r.id.slice(kind.length + 1);
        const d = decided.get(r.id)!;
        if (!komodo) {
          if (kind === 'SharedEnv') {
            const x = F!.shared.find((y) => y.id === kid);
            if (x) add(r.id, sharedValues({ ...x, folder: r.folder ?? x.folder }));
          }
          if (kind === 'App') {
            const a = F!.apps.find((y) => y.id === kid);
            if (!a) continue;
            const into = intoOf(r, d);
            const all = appOfFound(F!, a, foundResolve, { name: r.target_name, folder: into.folder }).secrets;
            // a merged app: only the names it does not read a value under already
            const mine = into.merged ? all.filter((x) => !resolvesNow(x.path, x.name)) : all;
            if (into.merged && mine.length !== all.length) kept[r.id] = all.length - mine.length;
            add(r.id, mine);
          }
          continue;
        }
        if (kind === 'Variable') {
          const x = S.variables.find((v) => v.name === kid);
          if (x) add(r.id, [secretOfVariable(x)]);
        }
        const k = findIn(S, kind, kid);
        if (!k) continue;
        const into = intoOf(r, d);
        if (kind === 'Stack' || kind === 'Deployment') {
          const all = (kind === 'Stack' ? appOfStack(S, k, undefined, into) : appOfDeployment(S, k, undefined, into)).secrets;
          // a merged app: only the names it does not read a value under already
          const mine = into.merged ? all.filter((x) => !resolvesNow(x.path, x.name)) : all;
          if (into.merged && mine.length !== all.length) kept[r.id] = all.length - mine.length;
          add(r.id, mine);
        }
        if (kind === 'Build') add(r.id, buildOf(S, k, undefined, into).secrets);
        if (kind === 'Repo') add(r.id, workflowOfRepo(k, resolve, into).secrets);
        if (kind === 'Alerter') add(r.id, channelOfAlerter(k, undefined, into).secrets);
      }
    }
    if (items.length) {
      const res = submitChange({ env, items, user: ctx.user, source: 'import', comment: changeComment(s) });
      const status = res.change?.status ?? 'applied';
      push(
        line(
          'Secrets',
          status === 'pending'
            ? `${nOf(items.length, 'value')} wait for approval in ${env.name} (a protected environment): what names them is imported, and works once the change is approved.`
            : `${nOf(items.length, 'value')} written as secrets in ${env.name}.`,
        ),
      );
      for (const r of rows.values()) {
        if (!r.id.startsWith('Variable:') || !wanted(r.id)) continue;
        const sec = findSecret('/', r.id.slice('Variable:'.length));
        done(r, 'imported', { type: 'Secret', id: sec?.id ?? '', name: r.target_name });
      }
    }

    for (const kind of order) {
      if (kind === 'Variable') continue;
      for (const r of [...rows.values()].filter((x) => x.id.startsWith(`${kind}:`) && wanted(x.id))) {
        if (ctx.signal.aborted) throw new Error('Cancelled');
        const kid = r.id.slice(kind.length + 1);
        const d = decided.get(r.id)!;
        try {
          const c: Ctx = {
            s,
            S,
            resolve,
            made,
            ctx,
            tagIds,
            push,
            values: valuesFor[r.id] ?? 0,
            kept: kept[r.id] ?? 0,
            fresh,
            into: intoOf(r, d),
            found: foundResolve,
            tokens,
          };
          const t = komodo ? await importOne(kind, kid, r, d, c) : await importFound(kind, kid, r, d, c);
          if (t) done(r, d.choice === 'merge' ? 'merged' : 'imported', t);
        } catch (e) {
          const why = e instanceof HttpError ? e.message : (e as Error).message;
          done(r, 'failed', undefined, why.slice(0, 400));
          push(line(r.kind, `${r.name}: not imported (${why.slice(0, 400)})`, false));
        }
      }
    }
    for (const r of rows.values()) if (!outcomes.has(r.id)) outcomes.set(r.id, { row: r.id, status: 'skipped' });
  } finally {
    s.outcomes = [...outcomes.values()];
    s.running = false;
    s.tokens = [];
    tokens.clear();
    s.used_at = Date.now();
    ended();
    const count = s.outcomes.filter((o) => o.status === 'imported' || o.status === 'merged').length;
    const failed = s.outcomes.filter((o) => o.status === 'failed').length;
    audit({
      action: 'import.completed',
      outcome: failed ? 'failure' : 'success',
      actor: ctx.user,
      run_id,
      target: { type: 'System', id: '', name: IMPORT_SOURCE_NAMES[s.source] },
      details: {
        operation: 'RunImport',
        kind: s.source,
        address: s.where,
        count,
        rows: s.outcomes.length,
        env: env.slug,
        ...(failed ? { error: `${failed} failed` } : {}),
      },
    });
  }
  const sum = (st: string) => s.outcomes.filter((o) => o.status === st).length;
  push(
    line(
      'Done',
      `${sum('imported')} imported, ${sum('merged')} merged into what Vigil had, ${sum('already')} imported before, ${sum('skipped')} left out${sum('failed') ? `, ${sum('failed')} failed` : ''}. Nothing was deployed and no container was touched: each app takes over its containers at its first deploy in Vigil.`,
      sum('failed') === 0,
    ),
  );
}

interface Ctx {
  s: Session;
  S: KomodoSnapshot;
  resolve: Resolver;
  made: Map<string, { type: string; id: string; name: string }>;
  ctx: ExecuteContext;
  tagIds: (k: KResource) => string[];
  push: (l: Log) => void;
  values: number;
  /** a merge: the values left as the app has them */
  kept: number;
  /** servers whose containers were read again in this run */
  fresh: Set<string>;
  /** what this row's texts may name, and where its values went */
  into: { rules: RefRules; folder?: string };
  /** a compose-shaped source: how what it made is named */
  found: FoundResolver;
  /** RunImport's tokens, by row */
  tokens: Map<string, string>;
}

/**
 * Asked of what is about to be made: a config from a source names only the variables that come over and
 * the values of its own folder. Anything else is a reference the source wrote itself (or one a rule of the mapping
 * let through): the row fails, and nothing is made of it.
 */
function refuseStrayRefs(config: unknown, allowed: (ref: string) => boolean) {
  const stray = strayRefs(config, allowed);
  if (stray.length)
    throw new Error(
      `it names ${stray
        .slice(0, 3)
        .map((x) => `secrets ${x}`)
        .join(', ')}, which did not come over from the tool: Vigil would fill in a secret of its own`,
    );
}
const NO_REF = () => false;

/** One row into Vigil. Returns what it is now, or undefined when nothing was to be made. */
async function importOne(
  kind: string,
  kid: string,
  r: ImportRow,
  d: { choice: string; into?: string },
  c: Ctx,
): Promise<{ type: string; id: string; name: string } | undefined> {
  const { S, resolve, ctx, push } = c;
  const user = ctx.user;
  if (kind === 'Tag') {
    const t = S.tags.find((x) => x.id === kid);
    if (!t) return undefined;
    const had = core.db.get<{ id: string }>('SELECT id FROM tags WHERE name = ?', t.name);
    if (had) return { type: 'Tag', id: had.id, name: t.name };
    const id = newId();
    core.db.run('INSERT INTO tags (id, name, owner, color) VALUES (?, ?, ?, ?)', id, t.name, user.id, 'Slate');
    push(line('Tags', `Tag ${t.name}`));
    return { type: 'Tag', id, name: t.name };
  }
  if (kind === 'GitAccount' || kind === 'RegistryAccount') {
    const list = kind === 'GitAccount' ? S.git_accounts : S.registry_accounts;
    const a = list.find((x) => x.id === kid);
    if (!a) return undefined;
    const table = kind === 'GitAccount' ? 'git_accounts' : 'registry_accounts';
    // kept sealed with the vault's key, never as Komodo returned it
    const sealed = sealStored(a.token, kind === 'GitAccount' ? GIT_TOKEN_PURPOSE : REGISTRY_TOKEN_PURPOSE);
    const had = core.db.get<{ id: string }>(`SELECT id FROM ${table} WHERE domain = ? AND username = ?`, a.domain, a.username);
    const id = had?.id ?? newId();
    if (had) core.db.run(`UPDATE ${table} SET token = ? WHERE id = ?`, sealed, id);
    else if (table === 'git_accounts')
      core.db.run(
        'INSERT INTO git_accounts (id, domain, https, username, token) VALUES (?, ?, ?, ?, ?)',
        id,
        a.domain,
        a.https === false ? 0 : 1,
        a.username,
        sealed,
      );
    else core.db.run('INSERT INTO registry_accounts (id, domain, username, token) VALUES (?, ?, ?, ?)', id, a.domain, a.username, sealed);
    audit({
      action: had ? 'provider_account.updated' : 'provider_account.created',
      actor: user,
      run_id: ctx.update.update.id,
      target: { type: kind, id, name: `${a.username}@${a.domain}` },
      details: { operation: 'RunImport', username: a.username, address: a.domain, source: 'import' },
    });
    push(
      line(
        'Accounts',
        `${kind === 'GitAccount' ? 'Git' : 'Registry'} account ${a.username} on ${a.domain}${had ? ' (its token replaced)' : ''}, its token sealed`,
      ),
    );
    return { type: kind, id, name: r.target_name };
  }
  const k = findIn(S, kind, kid);
  if (!k) return undefined;
  if (kind === 'Server') {
    if (d.choice === 'merge' && d.into) {
      const into = findResource('Server', d.into);
      if (!into) throw new Error('the server it was to merge into is gone');
      push(line('Servers', `${k.name} is ${into.name} in Vigil`));
      return { type: 'Server', id: into.id, name: into.name };
    }
    // made ahead of its agent: an outbound agent that connects with an admin's onboarding key and this name takes it
    const config = {
      address: '',
      region: String(k.config.region ?? '').slice(0, 100),
      public_address: String(k.config.external_address ?? '').slice(0, 500),
      enabled: true,
    };
    refuseStrayRefs(config, NO_REF);
    const made = await createResource('Server', { name: r.target_name, description: k.description, tags: c.tagIds(k), config }, user);
    push(line('Servers', `${made.name}: made, waiting for Vigil's agent (the import's last page has the command that installs it)`));
    return { type: 'Server', id: made.id, name: made.name };
  }
  if (kind === 'Builder') {
    const m = BuildMachineSchema.parse({ ...machineOfBuilder(k), name: r.target_name });
    refuseStrayRefs(m, NO_REF);
    const { kind: mk, name, ...config } = m;
    if (core.db.get('SELECT 1 FROM build_machines WHERE name = ?', name)) throw new Error(`a build machine named ${name} exists`);
    const now = Date.now();
    core.db.run(
      'INSERT INTO build_machines (name, kind, config, info, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      name,
      mk,
      JSON.stringify(config),
      '{}',
      user.username,
      now,
      now,
    );
    push(line('Build machines', `${name} (AWS, ${m.kind === 'aws' ? m.region : ''}): give it a machine image that runs Vigil's agent`));
    return { type: 'BuildMachine', id: name, name };
  }
  if (kind === 'Build') {
    const b = buildOf(S, k, resolve, c.into);
    refuseStrayRefs(b.config, ownRefs(c.into.rules, c.into.folder ?? '', b.secrets));
    const made = await createResource(
      'Build',
      { name: r.target_name, description: k.description, tags: c.tagIds(k), config: b.config },
      user,
    );
    push(line('Builds', `${made.name}${c.values ? ` (${nOf(c.values, 'secret build argument')} as secrets)` : ''}`));
    return { type: 'Build', id: made.id, name: made.name };
  }
  if (kind === 'Stack' || kind === 'Deployment') {
    const out = kind === 'Stack' ? appOfStack(S, k, resolve, c.into) : appOfDeployment(S, k, resolve, c.into);
    if (d.choice === 'merge' && d.into) {
      const into = findResource('App', d.into);
      if (!into) throw new Error('the app it was to merge into is gone');
      push(
        line(
          'Apps',
          `${k.name} is ${into.name} in Vigil: its settings stay as they are${c.values ? `; ${nOf(c.values, 'value')} written to its folder as secrets` : ''}${c.kept ? `; ${nOf(c.kept, 'value')} left as ${into.name} has ${c.kept === 1 ? 'it' : 'them'} (a name it reads a value under already)` : ''}`,
        ),
      );
      return { type: 'App', id: into.id, name: into.name };
    }
    refuseStrayRefs(out.config, ownRefs(c.into.rules, c.into.folder ?? '', out.secrets));
    const app = await createResource(
      'App',
      { name: r.target_name, description: k.description, tags: c.tagIds(k), config: out.config },
      user,
    );
    const words = [`${app.name}${c.values ? ` (${nOf(c.values, 'value')} as secrets in ${out.config.secret_path})` : ''}`];
    const server = out.config.server_id as string;
    if (kind === 'Stack' && server) {
      // it owns the running project from now on, as an adopted app does: its first deploy is Vigil's
      const project = projectOf(k);
      // what runs there now (once per server and run)
      if (isConnected(server) && !c.fresh.has(server)) {
        c.fresh.add(server);
        // what runs there is read again at the next tick
        await refreshContainers(server).catch(() => undefined);
      }
      words.push(adoptedProject(app.id, server, project));
    }
    if (kind === 'Deployment' && out.container && server) {
      // the container Komodo runs is set aside at the app's first deploy and removed once it went well (app-adopt.ts).
      // the name is Komodo's word. Only a lone container is taken, as AdoptApp takes one: never one of a
      // compose project or a swarm, and by its id once it was seen (handOver asks again at the deploy).
      words.push(await adoptContainer(app.id, server, out.container, 'Komodo'));
    }
    push(line('Apps', words.join('; ')));
    return { type: 'App', id: app.id, name: app.name };
  }
  if (kind === 'Repo' || kind === 'Procedure' || kind === 'Action') {
    const repo = kind === 'Repo' ? workflowOfRepo(k, resolve, c.into) : undefined;
    const out = repo ? { ...repo, warnings: [] } : kind === 'Procedure' ? workflowOfProcedure(S, k, resolve) : workflowOfAction(k);
    refuseStrayRefs(out.config, repo ? ownRefs(c.into.rules, c.into.folder ?? '', repo.secrets) : NO_REF);
    const wf = await createResource(
      'Workflow',
      { name: r.target_name, description: k.description, tags: c.tagIds(k), config: out.config },
      user,
    );
    const left = out.warnings.filter((w) => w.code === 'callNotMapped' || w.code === 'callTargetMissing').length;
    push(
      line(
        'Workflows',
        `${wf.name}${kind === 'Action' ? ': its script step is off until you port it' : ''}${kind === 'Procedure' && left ? `: ${nOf(left, 'step')} left out (no counterpart in Vigil, or what they name was not imported)` : ''}${'schedules' in out.config && out.config.schedules.length ? '; its schedules are off' : ''}`,
      ),
    );
    return { type: 'Workflow', id: wf.id, name: wf.name };
  }
  if (kind === 'ResourceSync') {
    const config = blueprintOfSync(S, k).config;
    refuseStrayRefs(config, NO_REF);
    const bp = await createResource('Blueprint', { name: r.target_name, description: k.description, tags: c.tagIds(k), config }, user);
    push(
      line(
        'Blueprints',
        `${bp.name}: of the same repository; it neither manages nor deletes anything until you say so, and reads YAML files only`,
      ),
    );
    return { type: 'Blueprint', id: bp.id, name: bp.name };
  }
  if (kind === 'Alerter') {
    const out = channelOfAlerter(k, resolve, c.into);
    refuseStrayRefs(out.config, ownRefs(NO_REFS, c.into.folder ?? '', out.secrets));
    const ch = await createResource(
      'NotificationChannel',
      { name: r.target_name, description: k.description, tags: c.tagIds(k), config: out.config },
      user,
    );
    push(
      line(
        'Notification channels',
        `${ch.name} (${out.config.endpoint.type})${out.secrets.length ? ', its address a secret' : ''}: turned off until you have looked at where it sends`,
      ),
    );
    return { type: 'NotificationChannel', id: ch.id, name: ch.name };
  }
  return undefined;
}

/** An account with its token, sealed with the vault's key (never as the source returned it). Its id. */
function saveAccount(
  kind: 'GitAccount' | 'RegistryAccount',
  a: { domain: string; username: string; https?: boolean },
  token: string,
  c: Pick<Ctx, 'ctx' | 'push'>,
): string {
  const table = kind === 'GitAccount' ? 'git_accounts' : 'registry_accounts';
  const sealed = sealStored(token, kind === 'GitAccount' ? GIT_TOKEN_PURPOSE : REGISTRY_TOKEN_PURPOSE);
  const had = core.db.get<{ id: string }>(`SELECT id FROM ${table} WHERE domain = ? AND username = ?`, a.domain, a.username);
  const id = had?.id ?? newId();
  if (had) core.db.run(`UPDATE ${table} SET token = ? WHERE id = ?`, sealed, id);
  else if (table === 'git_accounts')
    core.db.run(
      'INSERT INTO git_accounts (id, domain, https, username, token) VALUES (?, ?, ?, ?, ?)',
      id,
      a.domain,
      a.https === false ? 0 : 1,
      a.username,
      sealed,
    );
  else core.db.run('INSERT INTO registry_accounts (id, domain, username, token) VALUES (?, ?, ?, ?)', id, a.domain, a.username, sealed);
  audit({
    action: had ? 'provider_account.updated' : 'provider_account.created',
    actor: c.ctx.user,
    run_id: c.ctx.update.update.id,
    target: { type: kind, id, name: `${a.username}@${a.domain}` },
    details: { operation: 'RunImport', username: a.username, address: a.domain, source: 'import' },
  });
  c.push(
    line(
      'Accounts',
      `${kind === 'GitAccount' ? 'Git' : 'Registry'} account ${a.username} on ${a.domain}${had ? ' (its token replaced)' : ''}, its token sealed`,
    ),
  );
  return id;
}

/**
 * The app owns the running compose project from now on, as an adopted app does (its first deploy is Vigil's): what
 * runs of it is its state. The words for the run's log. (Read the server's containers again first: `fresh`.)
 */
function adoptedProject(appId: string, server: string, project: string): string {
  const services = [
    ...new Map(
      containersOn(server)
        .filter((x) => x.project === project && x.service)
        .map((x) => [x.service!, { service_name: x.service!, container_name: x.name, image: x.image }]),
    ).values(),
  ];
  if (services.length) {
    updateInfo('App', appId, { deployed_project_name: project, deployed_services: services, latest_services: services });
    return `runs as the compose project ${project} (${nOf(services.length, 'service')}), taken over in place`;
  }
  return isConnected(server)
    ? `nothing of the compose project ${project} runs on its server now`
    : `its server's agent is not connected yet: its first deploy takes over the compose project ${project}`;
}

/**
 * The container the old tool runs an image app as, set aside at the app's first deploy and removed once it went well
 * (app-adopt.ts). the name is the tool's word. Only a lone container is taken, as AdoptApp takes one:
 * never one of a compose project or a swarm, and by its id once it was seen (handOver asks again at the deploy).
 */
async function adoptContainer(appId: string, server: string, name: string, tool: string): Promise<string> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) return `the name ${tool} gives its container is no container name: nothing is taken over`;
  if (!isConnected(server)) {
    updateInfo('App', appId, { adopted_container: name });
    return `its server's agent is not connected yet: its first deploy replaces the container ${name}, when that is a container of its own (not one of a compose project or a swarm)`;
  }
  // no container of that name: its first deploy makes it
  const inspect = await agent(server)
    .call('docker.container.inspect', { name }, { timeout: 30_000 })
    .catch(() => undefined);
  const why = inspect?.Id ? takeOverRefusal(inspect) : undefined;
  if (!inspect?.Id) return `no container ${name} runs on its server now: its first deploy starts it as new`;
  if (why) return `the container ${name} is not taken over (${why}): its first deploy starts a container of its own`;
  updateInfo('App', appId, { adopted_container: String(inspect.Id) });
  return `its first deploy replaces the container ${name}`;
}

/** One row of a compose-shaped source (found.ts) into Vigil. */
async function importFound(
  kind: string,
  kid: string,
  r: ImportRow,
  d: { choice: string; into?: string },
  c: Ctx,
): Promise<{ type: string; id: string; name: string } | undefined> {
  const F = foundOf(c.s);
  const user = c.ctx.user;
  if (kind === 'Server') {
    const k = F.servers.find((x) => x.id === kid);
    if (!k) return undefined;
    if (d.choice === 'merge' && d.into) {
      const into = findResource('Server', d.into);
      if (!into) throw new Error('the server it was to merge into is gone');
      c.push(line('Servers', `${k.name} is ${into.name} in Vigil`));
      return { type: 'Server', id: into.id, name: into.name };
    }
    // made ahead of its agent: an outbound agent that connects with an admin's onboarding key and this name takes it
    const config = { address: '', enabled: true };
    const made = await createResource('Server', { name: r.target_name, config }, user);
    c.push(line('Servers', `${made.name}: made, waiting for Vigil's agent (the import's last page has the command that installs it)`));
    return { type: 'Server', id: made.id, name: made.name };
  }
  if (kind === 'GitAccount' || kind === 'RegistryAccount') {
    const a = F.accounts.find((x) => x.id === kid);
    if (!a) return undefined;
    const token = c.tokens.get(r.id);
    if (!token) {
      c.push(
        line(
          'Accounts',
          `${a.username} on ${a.domain}: left out, no password or token given (${toolOf(c.s)} never returns it): add it in Settings › Git and registry accounts`,
        ),
      );
      return undefined;
    }
    // the password was typed for this import, and the address is the tool's word: the account signs in
    // over https, never over plain http because the tool read its repository so (a person sets that, on the account)
    if (kind === 'GitAccount' && a.https === false)
      c.push(
        line(
          'Accounts',
          `${a.username} on ${a.domain}: ${toolOf(c.s)} reads it over plain http. The account is made for https, so the password you gave is not sent in clear: change that on the account in Settings › Git and registry accounts if plain http is what you mean`,
        ),
      );
    return { type: kind, id: saveAccount(kind, { ...a, https: true }, token, c), name: r.target_name };
  }
  if (kind === 'SharedEnv') {
    const x = F.shared.find((y) => y.id === kid);
    if (!x) return undefined;
    const folder = r.folder ?? x.folder;
    const first = sharedValues({ ...x, folder })[0];
    const sec = first ? findSecret(folder, first.name) : undefined;
    c.push(line('Secrets', `${x.name}: ${nOf(c.values, 'value')} in ${folder}, read first by every app that came over with it`));
    return { type: 'Secret', id: sec?.id ?? '', name: folder };
  }
  if (kind === 'App') {
    const a = F.apps.find((y) => y.id === kid);
    if (!a) return undefined;
    if (d.choice === 'merge' && d.into) {
      const into = findResource('App', d.into);
      if (!into) throw new Error('the app it was to merge into is gone');
      c.push(
        line(
          'Apps',
          `${a.name} is ${into.name} in Vigil: its settings stay as they are${c.values ? `; ${nOf(c.values, 'value')} written to its folder as secrets` : ''}${c.kept ? `; ${nOf(c.kept, 'value')} left as ${into.name} has ${c.kept === 1 ? 'it' : 'them'} (a name it reads a value under already)` : ''}`,
        ),
      );
      return { type: 'App', id: into.id, name: into.name };
    }
    const out = appOfFound(F, a, c.found, { name: r.target_name, folder: c.into.folder });
    // what it names is its own values, and the shared folder's that came over with it
    const sharedAt = a.shared ? c.found.shared(a.shared) : undefined;
    const shared = a.shared ? F.shared.find((x) => x.id === a.shared) : undefined;
    const own = ownRefs(NO_REFS, out.config.secret_path as string, [
      ...out.secrets,
      ...(shared && sharedAt ? sharedValues({ ...shared, folder: sharedAt }) : []),
    ]);
    refuseStrayRefs(out.config, own);
    const app = await createResource('App', { name: r.target_name, config: out.config }, user);
    const words = [`${app.name}${c.values ? ` (${nOf(c.values, 'value')} as secrets in ${out.config.secret_path})` : ''}`];
    const server = out.config.server_id as string;
    if (server && a.source !== 'image') {
      if (isConnected(server) && !c.fresh.has(server)) {
        c.fresh.add(server);
        // what runs there is read again at the next tick
        await refreshContainers(server).catch(() => undefined);
      }
      words.push(adoptedProject(app.id, server, a.project));
    }
    if (server && a.source === 'image' && a.container)
      words.push(await adoptContainer(app.id, server, a.container, IMPORT_SOURCE_NAMES[c.s.source]));
    if (a.source === 'host') words.push(`its files stay in ${a.directory}`);
    c.push(line('Apps', words.join('; ')));
    return { type: 'App', id: app.id, name: app.name };
  }
  return undefined;
}

// ------------------------------------------------------------------ hand-over
/**
 * A source that checked an imported app's repository for new commits by itself (Portainer's GitOps polling, Arcane's
 * auto sync) has stopped doing so: Vigil's Check for new commits takes over, at the interval the import kept
 * (`deploy_on.poll_interval_s`), so a push still deploys. Said in the run; a change that waits for approval, or is
 * refused, is said too, for the person to turn on.
 */
async function takeOverPolling(s: Session, it: ImportedItem, ctx: ExecuteContext) {
  if (isKomodo(s.snapshot) || it.kind !== 'App' || it.target_type !== 'App') return;
  const found = s.snapshot.found.apps.find((a) => a.id === it.source_id);
  if (found?.git?.poll_s === undefined) return;
  const app = findResource('App', it.target_id);
  if (!app || app.config.source !== 'git' || app.config.deploy_on.poll) return;
  try {
    await updateConfig('App', app.id, { deploy_on: { poll: true } }, ctx.user);
    const every = Math.round(pollEvery(getResource('App', app.id).config.deploy_on, core.config.resource_poll_interval_s) / 60);
    ctx.update.push(
      line(
        'Hand over',
        `${app.name}: Check for new commits is on in Vigil (every ${every} minute${every === 1 ? '' : 's'}), as the tool's own checking is off`,
      ),
    );
  } catch (e) {
    ctx.update.push(
      line(
        'Hand over',
        `${app.name}: Check for new commits was not turned on (${refusal(e).message.slice(0, 300)}): turn it on in its settings, under When to deploy`,
        false,
      ),
    );
  }
}

async function handOver(p: { session?: unknown; rows?: unknown }, ctx: ExecuteContext) {
  const s = sessionOf(p.session, ctx.user);
  if (s.running) throw new HttpError(409, { code: 'err.import.running' });
  s.running = true;
  try {
    return await handOverOf(s, p, ctx);
  } finally {
    // whatever threw, the session does not stay running (one that does is never swept, its key never forgotten)
    s.running = false;
  }
}

async function handOverOf(s: Session, p: { rows?: unknown }, ctx: ExecuteContext) {
  const asked = Array.isArray(p.rows) ? new Set(p.rows.filter((x): x is string => typeof x === 'string')) : undefined;
  const snap = s.snapshot;
  const tool = IMPORT_SOURCE_NAMES[s.source];
  const handable = (it: ImportedItem) => {
    if (isKomodo(snap)) return !!KOMODO_HAND_OVER[it.kind];
    return it.kind === 'App' && !!snap.found.apps.find((a) => a.id === it.source_id)?.hand_over;
  };
  const items = importedItems(s.source, s.instance).filter((it) => handable(it) && (!asked || asked.has(`${it.kind}:${it.source_id}`)));
  const komodo = isKomodo(snap) && s.address ? new KomodoClient(s.address, s.key, { deadlineMs: HAND_OVER_DEADLINE }) : undefined;
  /**
   * Portainer: the stacks handed over before this run, and in it as each is (a GitOps source stops polling once
   * nothing else deploys from it). one that this run has yet to hand over, or fails to, is not among them.
   */
  const handed = new Set(
    importedItems(s.source, s.instance)
      .filter((x) => x.kind === 'App' && x.handed_over_at)
      .map((x) => x.source_id),
  );
  const until = Date.now() + HAND_OVER_DEADLINE;
  let ok = 0;
  let failed = 0;
  /** what each source said it did, for the run's log */
  const one = async (it: ImportedItem): Promise<string> => {
    if (komodo) {
      const h = KOMODO_HAND_OVER[it.kind]!;
      await komodo.write(h.call, { id: it.source_id, config: h.config });
      return `Komodo's ${Object.keys(h.config).join(', ')} turned off`;
    }
    const f = snap as FoundSnapshot;
    if (f.portainer && s.address) {
      handed.add(it.source_id);
      try {
        return await portainerHandOver(s.address, s.key.key, f.portainer, it.source_id, handed, until);
      } catch (e) {
        handed.delete(it.source_id);
        throw e;
      }
    }
    if (f.arcane && s.address) return arcaneHandOver(s.address, s.key.key, f.arcane, it.source_id, until);
    throw new Error('nothing to call');
  };
  try {
    for (const it of items) {
      if (ctx.signal.aborted) break;
      try {
        const words = await one(it);
        core.db.run(
          'UPDATE import_items SET handed_over_at = ? WHERE source = ? AND instance = ? AND kind = ? AND source_id = ?',
          Date.now(),
          it.source,
          it.instance,
          it.kind,
          it.source_id,
        );
        s.handed.push(`${it.kind}:${it.source_id}`);
        ok++;
        ctx.update.push(line('Hand over', `${it.source_name} (${it.kind}): ${words}`));
        await takeOverPolling(s, it, ctx);
      } catch (e) {
        failed++;
        ctx.update.push(
          line('Hand over', `${it.source_name} (${it.kind}): ${tool} did not take it (${refusal(e).message.slice(0, 300)})`, false),
        );
      }
    }
  } finally {
    s.running = false;
    audit({
      action: 'import.handed_over',
      outcome: failed ? 'failure' : 'success',
      actor: ctx.user,
      run_id: ctx.update.update.id,
      target: { type: 'System', id: '', name: tool },
      details: {
        operation: 'HandOverImport',
        kind: s.source,
        address: s.where,
        count: ok,
        ...(failed ? { error: `${failed} failed` } : {}),
      },
    });
  }
  if (s.source === 'folders')
    ctx.update.push(
      line(
        'Hand over',
        'Compose folders have no API to call: nothing acts on them but a person. The last page of the import lists what to do by hand.',
      ),
    );
  else if (!items.length)
    ctx.update.push(
      line('Hand over', `Nothing imported from this ${tool} to hand over (only what it updates, polls or syncs by itself is).`),
    );
  else
    ctx.update.push(
      line(
        'Done',
        `${ok} of ${items.length} handed over. ${tool} keeps them, and stops updating, polling and running them by itself; remove them in ${tool} once Vigil runs them (never with a delete or destroy there: that stops their containers).`,
        failed === 0,
      ),
    );
}

// ------------------------------------------------------------------ the calls
export function startImportCleanup() {
  setInterval(() => sweep(), 60_000).unref();
}

export function registerImporter() {
  addLogScrubber(scrubKeys);
  // the leak scanner over an imported app's own text, as on any save (counts only)
  setLeakCounter((config) => leakFindings({ type: 'App', config }).length);
  write(
    'ConnectImportSource',
    (
      p: {
        source: 'komodo' | 'portainer' | 'arcane' | 'folders';
        address?: string;
        key?: string;
        secret?: string;
        fingerprint?: string;
        plain_http?: boolean;
        server?: string;
        folder?: string;
      },
      ctx,
    ) => connect(p, ctx),
    {
      summary:
        "Read another tool to import from (admins): source (komodo, portainer, arcane), its address and key (Komodo: and its secret; used for this import only: held in memory, never stored or logged), fingerprint (the SHA-256 of a certificate you confirmed), plain_http (true: send the key over plain http to another host, which is refused until you say so); or source folders, a server (id or name) whose agent is connected and an absolute folder there (/opt/stacks), read by Vigil's own agent. Nothing in Vigil changes: answers the preview (what was found, what it becomes, warnings) and a session for RunImport and HandOverImport. A certificate that does not check is refused with its fingerprint.",
      params: {
        source: "'komodo' | 'portainer' | 'arcane' | 'folders'",
        address: 'string?',
        key: 'string?',
        secret: 'string?',
        fingerprint: 'string?',
        plain_http: 'boolean?',
        server: 'string?',
        folder: 'string?',
      },
    },
  );
  read(
    'GetImportPreview',
    (p: { session?: string }, ctx) => {
      requireImporter(ctx.user);
      const s = sessionOf(p.session, ctx.user);
      return {
        ...s.preview,
        expires_at: s.used_at + IDLE_MS,
        outcomes: s.outcomes,
        handed: s.handed,
        running: s.running,
        servers: nextServers(s),
      };
    },
    {
      summary:
        "An import session's preview, what its run did (row by row) and its servers: whether Vigil's agent connected to each. Names and counts only.",
      params: { session: 'string' },
    },
  );
  write(
    'EndImport',
    (p: { session?: string }, ctx) => {
      requireImporter(ctx.user);
      const s = sessionOf(p.session, ctx.user);
      if (s.running) throw new HttpError(409, { code: 'err.import.running' });
      forget(s.id);
      return { ok: true };
    },
    {
      summary: 'Forget an import session and the key it holds, now (it is forgotten after 30 minutes unused anyway).',
      params: { session: 'string' },
    },
  );
  read(
    'ListImportedItems',
    (p: { source?: string }, ctx) => {
      requireImporter(ctx.user);
      return importedItems(typeof p.source === 'string' && p.source ? p.source : undefined);
    },
    {
      summary:
        'What imports brought over: the source, its kind and id there, what it became in Vigil (and whether it still is), the run, and when the old tool was told to stop managing it.',
      params: { source: 'string?' },
    },
  );
  execute('RunImport', (p, ctx) => runImport(p, ctx), {
    summary:
      "Import what a session found (admins): environment (where values go as secrets; default base), choices: { [row id]: { choice: import | skip | merge, into?: id } } over the preview's, tokens: { [row id]: password } for the accounts the source never returns (the rows with ask_token; sealed as they are stored, never in the run). One run; what was imported before (by its id in the source) is left as it is, so it resumes and repeats safely. Nothing is deployed and no container is touched.",
    params: { session: 'string', environment: 'string?', choices: 'Record<string, { choice, into? }>?', tokens: 'Record<string, string>?' },
    check: (p, ctx) => {
      requireImporter(ctx.user);
      sessionOf(p.session, ctx.user);
      if (typeof p.environment === 'string' && p.environment) envOf(p.environment);
    },
  });
  execute('HandOverImport', (p, ctx) => handOver(p, ctx), {
    summary:
      "Tell the old tool to stop managing what was imported from it (admins): Komodo: auto update, polling for updates, webhooks and schedules off on each stack, deployment, build, repo, procedure, action and sync; Portainer: a git stack's auto update off (its environment read again and sent back as it is), and on 2.45 its GitOps source's polling once nothing but handed-over stacks deploys from it (asked of Portainer then; an administrator's key); Arcane: a project's git sync's auto sync off and its webhooks turned off (2.17: each read again and sent back as it is). Compose folders: nothing to call (the last page's checklist). rows: the rows to hand over (default: all). The tool keeps them and nothing is destroyed.",
    params: { session: 'string', rows: 'string[]?' },
    check: (p, ctx) => {
      requireImporter(ctx.user);
      sessionOf(p.session, ctx.user);
    },
  });
}

/** the servers the import made or matched, and whether Vigil's agent is on each (the last page) */
function nextServers(s: Session) {
  const out: { row: string; server_id: string; name: string; connected: boolean; was_at: string; made: boolean }[] = [];
  for (const it of importedItems(s.source, s.instance)) {
    if (it.kind !== 'Server' || !it.present) continue;
    const r: Resource<'Server'> | undefined = findResource('Server', it.target_id);
    if (!r) continue;
    const snap = s.snapshot;
    const at = isKomodo(snap)
      ? snap.servers.find((x) => x.id === it.source_id)?.config.address
      : snap.found.servers.find((x) => x.id === it.source_id)?.address;
    out.push({
      row: `Server:${it.source_id}`,
      server_id: r.id,
      name: r.name,
      connected: isConnected(r.id),
      was_at: String(at ?? '')
        .replace(/\/\/[^@/]*@/, '//')
        .slice(0, 300),
      made: !r.config.address && !r.config.local && !isConnected(r.id),
    });
  }
  return out;
}
