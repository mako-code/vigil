/**
 * Resource Syncs: every resource, variable and user group declared in YAML files, one document per thing (`kind`,
 * `name`, `config`; resources named instead of their ids; defaults left out; packages/shared/src/sync-format.ts reads
 * and writes them). A sync reads its files from the UI, from Core's host, or from a git repo (cloned by the local
 * server's agent); its plan says what ApplyBlueprint would create, update and delete (with a readable diff for each update),
 * and ApplyBlueprint carries it out, then deploys what asks to be deployed, in the order the `after` lists give. SaveToBlueprint
 * writes the current state back into the files that declare it (managed mode), keeping their comments.
 *
 * Also the exports (ExportAllResources, ExportResources) and the plan of files someone sends (PlanBlueprintFiles,
 * what `vigil plan` and the blueprint-plan GitHub Action ask).
 */
import { trimTrailing } from '@vigil/shared/trim';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve as resolvePath } from 'node:path';
import { isMap, isScalar, isSeq, type Document, type Pair } from 'yaml';
import type { FileContents, Log, Resource, BlueprintInfo, ResourceTarget, ResourceType, SyncDiff, User } from '@vigil/shared';
import {
  CONFIG_SCHEMAS,
  EXECUTIONS,
  type ExecutionMeta,
  inferAppSource,
  matchesPattern,
  RESOURCE_META,
  RESOURCE_TYPES,
  secretKey,
  slugify,
  stepKindOf,
  referencedVariables,
} from '@vigil/shared';
import {
  appendYamlDocument,
  canonical as canon,
  configJsonSchema,
  withoutDefaults,
  documentsOf,
  identityOf,
  checkedDocument,
  declaresIt,
  editJsonDocument,
  editYamlDocuments,
  EditRefused,
  fileFor,
  isSyncFile,
  maybeMisnamed,
  namesIt,
  parseYamlDocs,
  problemText,
  readSyncFiles,
  referencesOf,
  removeYamlDocument,
  WRITTEN_NAME,
  yamlDocument,
  yamlFile,
  type DocKind,
  saysAlready,
  type DocumentEdit,
  type SyncFile,
  type SyncProblem,
  type Unread,
  type SkippedValue,
} from '@vigil/shared/sync-format';
import { busyFor, execute, read, startExecution, write, type ApiContext, type ExecuteContext } from '../api.ts';
import { agent, coreHostServer } from '../agents.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { json, newId } from '../db.ts';
import { can, canSecret, isAdmin, require_, requireAdmin } from '../permissions.ts';
import { refuseWhileOnlyApprovers } from '../approvals.ts';
import { refuseWhilePolicyNames } from '../policy.ts';
import {
  allResources,
  createResource,
  defineResourceType,
  deleteResource,
  findResource,
  getResource,
  hooksFor,
  onSave,
  stateOf,
  updateConfig,
  updateInfo,
  updateMeta,
} from '../resources.ts';
import { gitSource } from '../secrets.ts';
import {
  currentVersions,
  findEnv,
  findSecret,
  listEnvs,
  listSecrets,
  markDeleted,
  openVersion,
  versionOpens,
  setSecretKind,
  submitChange,
  updateSecretMeta,
} from '../secret-store.ts';
import { audit } from '../audit.ts';
import { applyRoleDocs, rolesToDocs, allRoles, type RoleDocChange } from '../roles.ts';
import { rememberBlueprintUsernames } from '../blueprint-usernames.ts';
import { seesSecrets } from '../secrets-lock.ts';
import { UpdateLog } from '../updates.ts';
import { HttpError, SYSTEM_USER } from '../users.ts';
import { listFor, maskEndpoint, sanitize, SECRET_FIELDS, setSyncTextMasker, setYamlWriter } from './resources-api.ts';
import { raise, resolve as resolveAlert } from './workflows.ts';
import { applyRef, checkRef, sayRef, type DeployRef } from './deploy-safety.ts';

type Obj = Record<string, unknown>;
const META = EXECUTIONS as Record<string, ExecutionMeta>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const now = () => Date.now();
const MASK = '********';
/** the name a blueprint's text written in the app goes by in problems and plans */
const UI_FILE = 'vigil.yaml';

/** Apply order: what others point at comes first (a channel may be for any of them). Deletes go the other way. */
const ORDER: ResourceType[] = ['Server', 'Swarm', 'Build', 'App', 'Sandbox', 'Workflow', 'Blueprint', 'NotificationChannel'];

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const nameOf = (type: ResourceType, idOrName: string) =>
  idOrName
    ? (core.db.get<{ name: string }>('SELECT name FROM resources WHERE type = ? AND id = ?', type, idOrName)?.name ?? idOrName)
    : idOrName;
const idOf = (type: ResourceType, idOrName: string) =>
  idOrName
    ? (core.db.get<{ id: string }>('SELECT id FROM resources WHERE type = ? AND (id = ? OR name = ?)', type, idOrName, idOrName)?.id ??
      idOrName)
    : idOrName;
const REF_KEYS: Record<string, ResourceType> = { server_id: 'Server', swarm_id: 'Swarm', build_id: 'Build' };
/** what exists of a type, by name (references in files are checked against it) */
const namesOf = (type: ResourceType) =>
  core.db.all<{ name: string }>('SELECT name FROM resources WHERE type = ? ORDER BY name', type).map((r) => r.name);

// =================================================================== configs ⇄ the files' words
/** A config whose resource references are names (the files' language). */
function idsToNames(type: ResourceType, config: unknown): Obj {
  const c = clone(config) as Obj;
  for (const [k, t] of Object.entries(REF_KEYS)) if (typeof c[k] === 'string') c[k] = nameOf(t, c[k] as string);
  if (Array.isArray(c.server_ids)) c.server_ids = c.server_ids.map((x) => nameOf('Server', String(x)));
  const svc = c.service as Obj | undefined;
  if (type === 'App' && svc && typeof svc.build_id === 'string' && svc.build_id) svc.build_id = nameOf('Build', svc.build_id);
  if (type === 'Workflow') {
    // a call's target and a checkout's server, by name (a group's too)
    const step = (x: Obj) => {
      if (Array.isArray(x.steps)) return (x.steps as Obj[]).forEach((y) => isObj(y) && step(y));
      if (typeof x.repo === 'string' && typeof x.server === 'string') return void (x.server = nameOf('Server', x.server));
      const meta = META[String(x.call ?? '')];
      const params = x.params as Obj | undefined;
      if (!meta || meta.target === 'System' || !meta.key || !isObj(params)) return;
      const { target } = meta;
      const several = params[`${meta.key}s`];
      if (Array.isArray(several)) params[`${meta.key}s`] = several.map((v) => (typeof v === 'string' ? nameOf(target, v) : v));
      if (typeof x.targets === 'string' && x.targets.trim()) return;
      const v = params[meta.key];
      if (typeof v === 'string') params[meta.key] = nameOf(meta.target, v);
    };
    for (const x of (c.steps as Obj[]) ?? []) if (isObj(x)) step(x);
  }
  if (type === 'Blueprint' && Array.isArray(c.only_tags)) c.only_tags = tagNames(c.only_tags.map(String));
  if (type === 'NotificationChannel') {
    for (const k of ['resources', 'skip_resources']) {
      if (Array.isArray(c[k]))
        c[k] = (c[k] as ResourceTarget[]).map((t) => (t.type === 'System' ? t : { ...t, id: nameOf(t.type as ResourceType, t.id) }));
    }
  }
  return c;
}
/** The other way, for what resolveRefs does not cover (notification channels' resource lists). */
function namesToIds(type: ResourceType, config: Obj): Obj {
  const c = clone(config);
  if (type === 'NotificationChannel') {
    for (const k of ['resources', 'skip_resources']) {
      if (Array.isArray(c[k]))
        c[k] = (c[k] as ResourceTarget[]).map((t) => (t.type === 'System' ? t : { ...t, id: idOf(t.type as ResourceType, t.id) }));
    }
  }
  return c;
}

const vstr = (v: unknown) => {
  const x = v as { major?: number; minor?: number; patch?: number } | undefined;
  return x && typeof x === 'object' ? `${x.major ?? 0}.${x.minor ?? 0}.${x.patch ?? 0}` : v;
};

function schemaOf(type: ResourceType) {
  return CONFIG_SCHEMAS[type];
}
/** As Core stores it: defaults filled, the type's own normalisation (resolveRefs aside: names stay names). */
function normalizeConfig(type: ResourceType, raw: unknown): Obj {
  const c = schemaOf(type).parse(raw ?? {}) as Obj;
  const norm = hooksFor(type).normalize;
  return (norm ? norm(c) : c) as Obj;
}
function defaultsOf(type: ResourceType): Obj {
  return normalizeConfig(type, {});
}

/** A names-space config in the files' words: `server` for `server_id`, a version as "1.2.3", an image as its reference. */
function wordsOf(type: ResourceType, c: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(c)) out[WRITTEN_NAME[k] ?? k] = v;
  if (type === 'Build' && 'version' in out) out.version = vstr(out.version);
  const svc = out.service as Obj | undefined;
  if (type === 'App' && svc) {
    const { build_id, build_version, ...rest } = svc;
    out.service = {
      ...rest,
      ...(build_id !== undefined ? { build: build_id } : {}),
      ...(build_version !== undefined ? { build_version: vstr(build_version) } : {}),
    };
    // the shorthand: an image app that says nothing but its image is written as `image:`
    const s2 = out.service as Obj;
    if (out.source === 'image' && Object.keys(s2).every((k) => k === 'image') && typeof s2.image === 'string') {
      out.image = s2.image;
      delete out.service;
      delete out.source;
    }
  }
  // written in Vigil with a repository or a folder kept beside: said, or a file without it reads as an app of those
  if (type === 'App' && out.source === undefined && typeof out.image !== 'string' && inferAppSource(out) !== 'vigil') out.source = 'vigil';
  // a step's `kind` is left out where its keys say it (a file reads it back the same: sync-format prepConfig)
  if (type === 'Workflow' && Array.isArray(out.steps)) {
    const plain = (x: unknown): unknown => {
      if (!isObj(x)) return x;
      const { kind, ...rest } = x;
      const y: Obj = Array.isArray(rest.steps) ? { ...rest, steps: rest.steps.map(plain) } : rest;
      return stepKindOf(y) === kind ? y : { kind, ...y };
    };
    out.steps = out.steps.map(plain);
  }
  return out;
}
/** A names-space config as a file writes it: defaults left out, in the files' words. */
function configToFile(type: ResourceType, config: Obj): Obj {
  const d = defaultsOf(type);
  const out: Obj = {};
  for (const [k, v] of Object.entries(config)) {
    if (canon(v) === canon(d[k])) continue;
    out[k] = v;
  }
  return wordsOf(type, withoutDefaults(out, configJsonSchema(type)) as Obj);
}

// =================================================================== tags
/** Tag ids for names, looking only (an unknown name matches nothing; nothing is created). */
const tagIdsKnown = (names: string[]) =>
  names.map((n) => core.db.get<{ id: string }>('SELECT id FROM tags WHERE id = ? OR name = ?', n, n)?.id ?? `missing:${n}`);
const tagNames = (ids: string[]) =>
  ids.map((id) => core.db.get<{ name: string }>('SELECT name FROM tags WHERE id = ? OR name = ?', id, id)?.name ?? id);
function tagIds(names: string[]): string[] {
  return names.map((n) => {
    const t = core.db.get<{ id: string }>('SELECT id FROM tags WHERE id = ? OR name = ?', n, n);
    if (t) return t.id;
    const id = newId();
    core.db.run('INSERT INTO tags (id, name, owner, color) VALUES (?, ?, ?, ?)', id, n, 'System', 'Slate');
    return id;
  });
}

// =================================================================== declarations and their documents
interface Decl {
  type: ResourceType;
  name: string;
  description: string;
  template: boolean;
  tags: string[];
  deploy: boolean;
  after: string[];
  /** names-space, full */
  config: Obj;
  /** its file names no `source`: the one in `config` is read off what it declares */
  source_inferred?: true;
  /** where a file declares it */
  file?: string;
  line?: number;
}

function declOf(r: Resource, o: { secrets?: boolean } = {}): Decl {
  const config = idsToNames(r.type, r.config);
  // Core's own host is Core's to know; it is neither exported nor compared
  if (r.type === 'Server') delete config.local;
  // a blueprint's switch for script steps is an admin's in Vigil: neither exported nor compared
  if (r.type === 'Blueprint') delete config.script_steps;
  // written as ******** (applied, it keeps the stored one), never left out: an empty one applied back
  // would remove it
  if (!o.secrets && typeof config.webhook_secret === 'string' && config.webhook_secret) config.webhook_secret = MASK;
  // an alerter's endpoint is masked the way the API masks it (******** keeps the stored value when applied)
  if (!o.secrets && config.endpoint && typeof config.endpoint === 'object')
    config.endpoint = maskEndpoint(config.endpoint as { params?: Record<string, unknown> });
  return {
    type: r.type,
    name: r.name,
    description: r.description,
    template: r.template,
    tags: tagNames(r.tags),
    deploy: false,
    after: [],
    config,
  };
}

/** every secret field at any depth as ********, a notification channel's endpoint as the API masks it */
function maskConfig(config: Obj): Obj {
  const deep = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(deep);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_FIELDS.has(k) && x ? MASK : deep(x)]));
    return v;
  };
  const c = deep(config) as Obj;
  if (isObj(c.endpoint)) c.endpoint = maskEndpoint(c.endpoint as { params?: Record<string, unknown> });
  return c;
}

/** A resource's document as an object, in the files' words (what export writes and commit-back keeps the files saying). */
function declDoc(d: Decl): Obj {
  const o: Obj = { kind: d.type, name: d.name };
  if (d.description) o.description = d.description;
  if (d.template) o.template = true;
  if (d.tags.length) o.tags = d.tags;
  if (d.deploy) o.deploy = true;
  if (d.after.length) o.after = d.after;
  const config = configToFile(d.type, d.config);
  // nothing but defaults: no config map at all
  if (Object.keys(config).length) o.config = config;
  return o;
}
const declToYaml = (d: Decl) => yamlDocument(declDoc(d));
/** The same with secrets shown as ******** (what plans and logs keep). */
const declToYamlMasked = (d: Decl) => declToYaml({ ...d, config: maskConfig(d.config) });

/** One value of a secret, as a file declares it or the store holds it. */
interface VarDecl {
  name: string;
  /** its folder (`/` unless said) */
  path: string;
  /** its environment's slug ('' is the base one) */
  env: string;
  /** undefined: not written (the stored value is kept) */
  value?: string;
  description: string;
  is_secret: boolean;
  /** a value for one server or swarm: "server:<name>" or "swarm:<name>"; none for the base value */
  scope?: string;
  /** the scope's resource as it is now (exports check the reader may see it) */
  scope_target?: { type: 'Server' | 'Swarm'; id: string };
  file?: string;
  line?: number;
}
/** what a blueprint plan and ApplyBlueprint know a value by: its environment, folder, name and target */
const varKey = (v: { name: string; path: string; env: string; scope?: string }) =>
  `${v.env || 'base'}:${secretKey(v.path, v.name)}${v.scope ? `@${v.scope}` : ''}`;
/** How a plan names a value: `NAME` at the root (as `${{ secrets.NAME }}` writes it), its key in a folder, then where. */
const planLabel = (v: VarDecl) =>
  `${v.path === '/' ? v.name : secretKey(v.path, v.name)}${v.env ? ` in ${v.env}` : ''}${v.scope ? ` (${v.scope})` : ''}`;
/**
 * A value's document (kind Secret). A secret's value is never written into a file (`mask`: shown as ******** in a plan
 * instead); a plain value is. Left out, a value keeps what Vigil holds.
 */
function secretDoc(v: VarDecl, o: { mask?: boolean } = {}): Obj {
  const doc: Obj = { kind: 'Secret', name: v.name };
  if (v.path !== '/') doc.path = v.path;
  if (v.env) doc.env = v.env;
  if (v.scope) doc.target = v.scope;
  if (v.description && !v.env && !v.scope) doc.description = v.description;
  if (!v.is_secret) doc.is_secret = false;
  if (v.value !== undefined && (!v.is_secret || o.mask)) doc.value = v.is_secret ? MASK : v.value;
  return doc;
}
const secretYaml = (v: VarDecl) => yamlDocument(secretDoc(v, { mask: true }));

/** The resource a scope names, if it exists now. */
function scopeTarget(scope: string): { type: 'Server' | 'Swarm'; id: string } | undefined {
  const i = scope.indexOf(':');
  const type = scope.slice(0, i) === 'swarm' ? 'Swarm' : 'Server';
  const name = scope.slice(i + 1);
  const id = core.db.get<{ id: string }>('SELECT id FROM resources WHERE type = ? AND (name = ? OR id = ?)', type, name, name)?.id;
  return id ? { type, id } : undefined;
}
/** A non-admin sees plain values only, ones they may read in their environment, and a server's own only as its reader. */
function varVisible(v: VarDecl, user: User): boolean {
  return user.admin || user.super_admin || (!v.is_secret && varListed(v, user));
}
/** May this person know of it: View on it in its environment, and on the server or swarm it is for. */
function varListed(v: VarDecl, user: User): boolean {
  if (user.admin || user.super_admin) return true;
  const env = findEnv(v.env || 'base');
  if (!env || !canSecret(user, env, secretKey(v.path, v.name), 'View')) return false;
  return !v.scope_target || can(user, v.scope_target, 'View');
}

interface GroupDecl {
  name: string;
  everyone: boolean;
  users: string[];
  all: Record<string, { level: string; specific: string[] }>;
  permissions: { target: { type: string; id: string }; level: string; specific: string[] }[];
  file?: string;
  line?: number;
}
function groupDoc(g: GroupDecl): Obj {
  const o: Obj = { kind: 'UserGroup', name: g.name };
  if (g.everyone) o.everyone = true;
  if (g.users.length) o.users = g.users;
  const all: Obj = {};
  for (const [t, p] of Object.entries(g.all))
    if (p.level !== 'None' || p.specific.length) all[t] = p.specific.length ? { level: p.level, specific: p.specific } : p.level;
  if (Object.keys(all).length) o.all = all;
  if (g.permissions.length)
    o.permissions = g.permissions.map((p) =>
      p.specific.length ? { target: p.target, level: p.level, specific: p.specific } : { target: p.target, level: p.level },
    );
  return o;
}
const groupToYaml = (g: GroupDecl) => yamlDocument(groupDoc(g));
const hasAccount = (u: string) => !!core.db.get('SELECT 1 FROM users WHERE username = ? OR id = ?', u, u);
const sameGroup = (a: GroupDecl, b: GroupDecl) =>
  canon({ ...a, file: undefined, line: undefined }) === canon({ ...b, file: undefined, line: undefined });

// =================================================================== the text a reader may see
/** Syncs whose files Core itself is writing now (a commit, a blueprint applying another): no masked save-back guard. */
const coreWrites = new Set<string>();
async function coreWrite<T>(id: string, f: () => Promise<T>): Promise<T> {
  coreWrites.add(id);
  try {
    return await f();
  } finally {
    coreWrites.delete(id);
  }
}

/**
 * (its file sink): a sync's YAML as a reader who does not see secrets sees it. A file may hold secrets
 * (webhook secrets, alerter endpoints, a variable's value, every server's scoped values). Secret fields at any depth,
 * an endpoint's URL, a secret variable's value and a scoped value for a server or swarm the reader cannot read are
 * shown as ********; the rest of the text, comments included, stays as written.
 */
function syncTextFor(text: string, user: User): string {
  if (!text || seesSecrets(user)) return text;
  let parsed: ReturnType<typeof parseYamlDocs>;
  try {
    parsed = parseYamlDocs(text);
    if (parsed.docs.some((d) => d.errors.length)) throw new Error('not YAML');
  } catch {
    // not YAML: hide the values of keys that are secrets anywhere
    return text.replace(
      /^([^\S\r\n]*(?:-[^\S\r\n]*)?"?(?:webhook_secret|token|smtp_password|secret|password|api_key|value|url)"?\s*:\s*).+$/gm,
      `$1"${MASK}"`,
    );
  }
  let changed = false;
  const secretVars = new Set(
    listSecrets()
      .filter((x) => x.is_secret)
      .map((x) => x.name),
  );
  const set = (doc: Document, node: unknown) => {
    if (isScalar(node) && typeof node.value === 'string' && node.value && node.value !== MASK) {
      node.value = MASK;
      node.type = 'QUOTE_DOUBLE';
      changed = true;
    } else if (isScalar(node) && (typeof node.value === 'number' || typeof node.value === 'boolean')) void doc;
  };
  const deep = (doc: Document, node: unknown) => {
    if (isSeq(node)) node.items.forEach((x) => deep(doc, x));
    if (!isMap(node)) return;
    for (const it of node.items as Pair[]) {
      const k = isScalar(it.key) ? String(it.key.value) : '';
      if (SECRET_FIELDS.has(k)) set(doc, it.value);
      else if (k === 'endpoint' && isMap(it.value)) {
        const params = it.value.get('params', true);
        if (isMap(params))
          for (const p of params.items as Pair[])
            if (isScalar(p.key) && (SECRET_FIELDS.has(String(p.key.value)) || p.key.value === 'url')) set(doc, p.value);
        deep(doc, it.value);
      } else deep(doc, it.value);
    }
  };
  for (const doc of parsed.docs) {
    const c = doc.contents;
    if (!isMap(c)) continue;
    if (c.get('kind') === 'Secret') {
      // a value is masked unless it is plain, and a server's own unless the reader may read that server
      const name = String(c.get('name') ?? '');
      const secret = c.get('is_secret') !== false || secretVars.has(name);
      const t = c.get('target');
      const target = typeof t === 'string' && /^(server|swarm):/i.test(t) ? scopeTarget(t.toLowerCase().replace(/\s+/g, '')) : undefined;
      if (secret || (typeof t === 'string' && t && (!target || !can(user, target, 'View')))) set(doc, c.get('value', true));
      continue;
    }
    deep(doc, c);
  }
  if (!changed) return text;
  return `# Shown with secrets as ******** (they are kept as they are)\n${parsed.docs.map((d) => d.toString({ lineWidth: 0 } as never)).join('')}`;
}

/**
 * A resource's document for a run's prev_yaml / current_yaml: what export writes, with every secret field masked
 * at any depth (Read users see updates) and an alerter's endpoint masked as the API masks it.
 */
function resourceYamlForUpdate(r: Resource): string {
  const d = declOf(r, { secrets: true });
  const config = maskConfig(d.config);
  // a sync's own text holds secrets too; a run is kept once for every reader, so it shows the text as a
  // reader with no other grant would see it
  if (r.type === 'Blueprint' && typeof config.file_contents === 'string')
    config.file_contents = syncTextFor(config.file_contents, NO_GRANTS);
  return declToYaml({ ...d, config });
}
/** A reader with no grants of their own (what a run, kept for every reader, may show). */
const NO_GRANTS = { id: '\u0000no-grants', username: 'reader', admin: false, super_admin: false, enabled: true } as unknown as User;

// =================================================================== the current state
/** A blueprint that holds its text in the UI (or has no source yet) is never part of a blueprint. */
function syncIncluded(config: Obj): boolean {
  const contentsEmpty = !String(config.file_contents ?? '').trim();
  return contentsEmpty && (!!config.files_on_host || !!config.repo);
}

/** Every value the store holds now: per secret its base value, each environment's, each server's or swarm's (by name). */
function currentVariables(): (VarDecl & { value: string })[] {
  const envs = new Map(listEnvs().map((e) => [e.id, e]));
  const out: (VarDecl & { value: string })[] = [];
  for (const s of listSecrets()) {
    for (const v of currentVersions(s.id).sort(
      (a, b) => Number(!!a.target_type) - Number(!!b.target_type) || Number(a.env_id !== 'base') - Number(b.env_id !== 'base'),
    )) {
      const env = envs.get(v.env_id);
      if (!env) continue;
      let scope: Pick<VarDecl, 'scope' | 'scope_target'> = {};
      if (v.target_type) {
        const rname = core.db.get<{ name: string }>(
          'SELECT name FROM resources WHERE type = ? AND id = ?',
          v.target_type,
          v.target_id,
        )?.name;
        if (!rname) continue;
        scope = {
          scope: `${v.target_type.toLowerCase()}:${rname}`,
          scope_target: { type: v.target_type as 'Server' | 'Swarm', id: v.target_id },
        };
      }
      out.push({
        name: s.name,
        path: s.path,
        env: env.id === 'base' ? '' : env.slug,
        // (one whose data key is gone stands empty: an entry that declares a value sets it again)
        value: versionOpens(v) ? openVersion(v) : '',
        description: scope.scope || env.id !== 'base' ? '' : s.description,
        is_secret: s.is_secret,
        ...scope,
      });
    }
  }
  return out;
}

function currentGroups(): (GroupDecl & { id: string })[] {
  return core.db.all<{ id: string; name: string; data: string }>('SELECT * FROM user_groups ORDER BY name').map((r) => {
    const d = json<{ everyone?: boolean; users?: string[]; all?: Record<string, { level: string; specific?: string[] }> }>(r.data, {});
    const perms = core.db
      .all<{ resource_type: string; resource_id: string; level: string; specific: string }>(
        "SELECT * FROM permissions WHERE user_type = 'UserGroup' AND user_id = ? ORDER BY resource_type, resource_id",
        r.id,
      )
      .filter((p) => p.level !== 'None' || json<string[]>(p.specific, []).length)
      .map((p) => ({
        target: { type: p.resource_type, id: nameOf(p.resource_type as ResourceType, p.resource_id) },
        level: p.level,
        specific: json<string[]>(p.specific, []),
      }));
    return {
      id: r.id,
      name: r.name,
      everyone: !!d.everyone,
      users: (d.users ?? [])
        .map((u) => core.db.get<{ username: string }>('SELECT username FROM users WHERE id = ?', u)?.username ?? u)
        .sort(),
      all: Object.fromEntries(
        Object.entries(d.all ?? {})
          .filter(([, p]) => p && (p.level !== 'None' || (p.specific ?? []).length))
          .map(([t, p]) => [t, { level: p.level, specific: p.specific ?? [] }]),
      ),
      permissions: perms.sort((a, b) => `${a.target.type}:${a.target.id}`.localeCompare(`${b.target.type}:${b.target.id}`)),
    };
  });
}

// =================================================================== exports
export interface ExportOptions {
  manage_resources?: boolean;
  tags?: string[];
  include_secrets?: boolean;
  manage_user_groups?: boolean;
}
interface ExportDoc {
  kind: DocKind;
  name: string;
  doc: Obj;
  /** how the files know it (identityOf): a resource by kind and name, a secret's value by key, environment and target */
  key: string;
  /** what the config's left-out keys mean (commit-back writes a default where an anchor would say otherwise) */
  defaults?: Obj;
  tags?: string[];
}
/**
 * Every document a reader may see. `secrets`: config secrets as they are (an admin who may see them now: seesSecrets);
 * otherwise as ******** (which keep the stored value when applied). A secret's value is never written (left out, the
 * value Vigil holds is kept); a plain value is.
 */
function exportDocs(user: User, o: ExportOptions & { secrets?: boolean }): ExportDoc[] {
  const docs: ExportDoc[] = [];
  if (o.manage_resources !== false) {
    const want = new Set(tagIdsKnown(o.tags ?? []));
    for (const type of ORDER) {
      for (const r of listFor(type, user, { query: { templates: 'Include' } })) {
        if (want.size && ![...want].every((t) => r.tags.includes(t))) continue;
        if (type === 'Blueprint' && !syncIncluded(r.config as Obj)) continue;
        const d = declOf(r, { secrets: !!o.secrets });
        const doc = declDoc(d);
        docs.push({ kind: type, name: r.name, doc, key: identityOf(type, doc), defaults: wordsOf(type, defaultsOf(type)), tags: d.tags });
      }
    }
  }
  if (o.include_secrets) {
    for (const v of currentVariables().filter((x) => varVisible(x, user))) {
      const doc = secretDoc(v);
      docs.push({ kind: 'Secret', name: v.name, doc, key: identityOf('Secret', doc) });
    }
  }
  if (o.manage_user_groups && user.admin) {
    for (const g of currentGroups())
      docs.push({ kind: 'UserGroup', name: g.name, doc: groupDoc(g), key: identityOf('UserGroup', { name: g.name }) });
    for (const r of rolesToDocs()) docs.push({ kind: 'Role', name: r.name, doc: roleDoc(r), key: identityOf('Role', { name: r.name }) });
  }
  return docs;
}
const schemaUrl = () => trimTrailing(core.config.public_url, '/');
/** A role's document with what it says by default left out. */
function roleDoc(r: { kind: 'Role'; name: string; config: Obj }): Obj {
  const c = r.config as {
    description?: string;
    all?: Obj;
    targets?: Obj[];
    capabilities?: string[];
    bindings?: { users: string[]; groups: string[] };
  };
  const config: Obj = {};
  if (c.description) config.description = c.description;
  if (c.all && Object.keys(c.all).length)
    config.all = Object.fromEntries(
      Object.entries(c.all).map(([t, g]) => [
        t,
        (g as { specific: string[] }).specific.length
          ? g
          : (g as { level: string }).level === 'None'
            ? g
            : { level: (g as { level: string }).level },
      ]),
    );
  if (c.targets?.length)
    config.targets = c.targets.map((t) =>
      (t as { specific: string[] }).specific.length ? t : { type: t.type, name: t.name, level: t.level },
    );
  if (c.capabilities?.length) config.capabilities = c.capabilities;
  if (c.bindings && (c.bindings.users.length || c.bindings.groups.length))
    config.bindings = {
      ...(c.bindings.users.length ? { users: c.bindings.users } : {}),
      ...(c.bindings.groups.length ? { groups: c.bindings.groups } : {}),
    };
  return { kind: 'Role', name: r.name, ...(Object.keys(config).length ? { config } : {}) };
}
/** The documents as one file, or as one file each (`<plural>/<name>.yaml`, secrets together in secrets.yaml). */
function exportFiles(docs: ExportDoc[], layout: 'one' | 'files'): { yaml: string; files?: { path: string; contents: string }[] } {
  const yaml = yamlFile(
    docs.map((d) => yamlDocument(d.doc)),
    schemaUrl(),
  );
  if (layout !== 'files') return { yaml };
  const by = new Map<string, string[]>();
  for (const d of docs)
    (by.get(fileFor(d.kind, d.name)) ?? by.set(fileFor(d.kind, d.name), []).get(fileFor(d.kind, d.name))!).push(yamlDocument(d.doc));
  return { yaml, files: [...by.entries()].map(([path, ds]) => ({ path, contents: yamlFile(ds, schemaUrl()) })) };
}

// =================================================================== reading a sync's files
interface Declared {
  resources: Map<ResourceType, Decl[]>;
  variables: VarDecl[];
  groups: GroupDecl[];
  roles: { name: string; doc: { kind: 'Role'; name: string; config: Obj }; file: string; line: number }[];
  problems: SyncProblem[];
  unread: Unread[];
  skipped: SkippedValue[];
}

/** Read files against Core's state: references to what exists or what the files declare. */
function readDeclared(files: FileContents[], o: { walked?: Set<string>; unknownKeys?: 'error' | 'warning' } = {}): Declared {
  const r = readSyncFiles(files as SyncFile[], {
    unknownKeys: o.unknownKeys ?? 'warning',
    known: namesOf,
    walked: (p) => o.walked?.has(p) ?? false,
  });
  const d: Declared = {
    resources: new Map(ORDER.map((t) => [t, []])),
    variables: [],
    groups: [],
    roles: [],
    problems: r.problems,
    unread: r.unread,
    skipped: r.skipped,
  };
  for (const x of r.resources) {
    let config: Obj;
    try {
      // back in names: normalising a type may have looked its references up (a swarm's servers)
      config = idsToNames(x.kind, normalizeConfig(x.kind, x.config));
    } catch (e) {
      d.problems.push({
        level: 'error',
        file: x.file,
        line: x.line,
        col: x.col,
        code: 'err.sync.invalid',
        params: { key: 'config', message: (e as Error).message.split('\n')[0] },
      });
      continue;
    }
    if (x.kind === 'Server') delete config.local;
    d.resources.get(x.kind)!.push({
      type: x.kind,
      name: x.name,
      description: x.description,
      template: x.template,
      tags: x.tags,
      deploy: x.deploy,
      after: x.after,
      config,
      ...(x.source_inferred ? { source_inferred: true as const } : {}),
      file: x.file,
      line: x.line,
    });
  }
  for (const v of r.secrets)
    d.variables.push({
      name: v.name,
      path: v.path,
      env: v.env,
      ...(v.value !== undefined ? { value: v.value } : {}),
      description: v.description,
      is_secret: v.is_secret,
      ...(v.target ? { scope: v.target } : {}),
      file: v.file,
      line: v.line,
    });
  for (const g of r.groups)
    d.groups.push({
      name: g.name,
      everyone: g.everyone,
      users: g.users,
      all: g.all,
      permissions: expandPermissionPatterns(g.permissions),
      file: g.file,
      line: g.line,
    });
  for (const x of r.roles) d.roles.push({ name: x.name, doc: x.role, file: x.file, line: x.line });
  return d;
}

/** A permission may name resources by regex ("\^web-.*$\"): one permission per match. */
function expandPermissionPatterns(perms: GroupDecl['permissions']): GroupDecl['permissions'] {
  const out: GroupDecl['permissions'] = [];
  for (const p of perms) {
    const id = p.target.id;
    if (id.startsWith('\\') && id.endsWith('\\') && id.length > 2 && RESOURCE_TYPES.includes(p.target.type as ResourceType)) {
      for (const r of allResources(p.target.type as ResourceType))
        if (matchesPattern(r.name, id)) out.push({ ...p, target: { type: p.target.type, id: r.name } });
    } else out.push(p);
  }
  return out
    .filter((p) => p.level !== 'None' || p.specific.length)
    .sort((a, b) => `${a.target.type}:${a.target.id}`.localeCompare(`${b.target.type}:${b.target.id}`));
}

// =================================================================== plans
type Op =
  | { kind: 'Create'; decl: Decl }
  | { kind: 'Update'; id: string; decl: Decl; keys: string[]; description: boolean; tags: boolean; template: boolean }
  | { kind: 'Delete'; type: ResourceType; id: string; name: string };
type VarOp = { kind: 'Create' | 'Update' | 'Delete'; v: VarDecl & { value: string } };
type GroupOp = { kind: 'Create' | 'Update'; g: GroupDecl; id?: string } | { kind: 'Delete'; id: string; name: string };

interface Plan {
  ops: Op[];
  varOps: VarOp[];
  groupOps: GroupOp[];
  /** the role documents to apply (applyRoleDocs), when the files declare roles and the sync manages groups */
  roleDocs?: { kind: 'Role'; name: string; config: Obj }[];
  deploys: { type: 'App'; name: string; reason: string; after: string[] }[];
  resource_changes: SyncDiff[];
  secret_changes: SyncDiff[];
  group_changes: SyncDiff[];
  /** what the files say that is wrong or set aside, at file:line:col */
  problems: SyncProblem[];
  /** what the files declare of kinds this sync does not manage (include_* off): said, never applied */
  unmanaged: { resources?: number; secrets?: number; user_groups?: number };
}

/** past this many pairs of lines, what changed is not matched line by line (memory and time grow with their product) */
const DIFF_CELLS = 4_000_000;
/** of a change that large, this many lines of each side are shown */
const DIFF_SHOWN = 200;
/** A short unified diff of two texts (2 lines of context). A very large change is cut, and says by how much. */
export function unifiedDiff(a: string, b: string, aLabel = 'current', bLabel = 'proposed'): string {
  const x = a.split('\n');
  const y = b.split('\n');
  // what both begin and end with is not compared again
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const n = x.length - head - tail;
  const m = y.length - head - tail;
  const ops: { t: ' ' | '-' | '+' | '@'; s: string }[] = x.slice(Math.max(0, head - 2), head).map((s) => ({ t: ' ', s }));
  if (n * m > DIFF_CELLS) {
    for (const s of x.slice(head, head + Math.min(n, DIFF_SHOWN))) ops.push({ t: '-', s });
    for (const s of y.slice(head, head + Math.min(m, DIFF_SHOWN))) ops.push({ t: '+', s });
    const more = [n - DIFF_SHOWN, m - DIFF_SHOWN].map((k) => Math.max(0, k));
    ops.push({ t: '@', s: `@@ cut here: ${more[0]} more lines removed, ${more[1]} more lines added` });
  } else {
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i]![j] = x[head + i] === y[head + j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[head + i] === y[head + j]) (ops.push({ t: ' ', s: x[head + i++]! }), j++);
      else if (i < n && (j >= m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) ops.push({ t: '-', s: x[head + i++]! });
      else ops.push({ t: '+', s: y[head + j++]! });
    }
  }
  for (const s of x.slice(x.length - tail, x.length - tail + 2)) ops.push({ t: ' ', s });
  const keep = new Set<number>();
  ops.forEach((o, k) => {
    if (o.t !== ' ') for (let d = -2; d <= 2; d++) keep.add(k + d);
  });
  const out = [`--- ${aLabel}`, `+++ ${bLabel}`];
  let last = -1;
  ops.forEach((o, k) => {
    if (!keep.has(k)) return;
    if (last >= 0 && k > last + 1) out.push('@@');
    out.push(o.t === '@' ? o.s : `${o.t}${o.s}`);
    last = k;
  });
  return out.join('\n');
}

/** What an app of each source is deployed from, as its config holds it. */
const DEPLOYS_FROM: Record<string, (c: Obj) => unknown> = {
  vigil: (c) => String(c.compose ?? '').trim(),
  git: (c) => c.repo,
  host: (c) => c.directory,
  image: (c) => (c.service as Obj | undefined)?.image || (c.service as Obj | undefined)?.build_id,
};
/** A channel's endpoint as a file says it, each ******** the value Vigil holds (of the same kind of endpoint): for comparing. */
function endpointToCompare(declared: unknown, stored: unknown): unknown {
  const d = declared as { type?: string; params?: Obj } | undefined;
  const s = stored as { type?: string; params?: Obj } | undefined;
  if (!d?.params || !s?.params || d.type !== s.type) return declared;
  return { ...d, params: Object.fromEntries(Object.entries(d.params).map(([k, v]) => [k, v === MASK ? s.params![k] : v])) };
}

const tagMatch = (tagNamesOf: string[], match: string[]) => match.every((t) => tagNamesOf.includes(t));
/** Whether a workflow's steps, as a file declares them, hold a script step (in a group too). */
function declaresScript(steps: unknown, depth = 0): boolean {
  if (!Array.isArray(steps) || depth > 8) return false;
  return steps.some((s) => isObj(s) && (stepKindOf(s) === 'script' || 'source' in s || declaresScript(s.steps, depth + 1)));
}

/**
 * How a declaration would run something on Core's own host (`server`: it runs
 * there; `swarm`: on a swarm that server is part of; `checkout`, `call`: a workflow's step there), or nothing.
 * The server Core's own agent is (`local`) is Core's host: an app there mounts Core's data folder, a checkout's
 * commands run there as Core's user, a call on that server acts on it. `local` holds its names and ids; a server
 * written as an input (`\${{ inputs.X }}`) is whichever one the run is given, so it counts.
 */
function onCoresHost(type: ResourceType, config: Obj, local: Set<string>, swarms: Map<string, string[]>): string | undefined {
  const isLocal = (v: unknown) => typeof v === 'string' && !!v && (local.has(v) || v.includes('${{'));
  if (type === 'Server') return undefined;
  if (isLocal(config.server_id) || (Array.isArray(config.server_ids) && config.server_ids.some(isLocal))) return 'server';
  if (typeof config.swarm_id === 'string' && (swarms.get(config.swarm_id) ?? []).some(isLocal)) return 'swarm';
  if (type !== 'Workflow') return undefined;
  const walk = (steps: unknown, depth: number): string | undefined => {
    if (!Array.isArray(steps) || depth > 8) return undefined;
    for (const s of steps) {
      if (!isObj(s)) continue;
      const kind = stepKindOf(s);
      if (kind === 'checkout' && isLocal(s.server)) return 'checkout';
      if (kind === 'call') {
        const params = isObj(s.params) ? s.params : {};
        const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[String(s.call ?? '')];
        const named = [
          params.server,
          ...(meta?.target === 'Server' && meta.key
            ? [params[meta.key], ...(Array.isArray(params[`${meta.key}s`]) ? (params[`${meta.key}s`] as unknown[]) : [])]
            : []),
        ];
        if (named.some(isLocal)) return 'call';
        const pattern = meta?.target === 'Server' ? String(s.targets || params.pattern || '') : '';
        if (pattern && [...local].some((n) => matchesPattern(n, pattern))) return 'call';
      }
      const inner = walk(s.steps, depth + 1);
      if (inner) return inner;
    }
    return undefined;
  };
  return walk(config.steps, 0);
}

const where = (x: { file?: string; line?: number }) => ({ file: x.file ?? '', ...(x.line ? { line: x.line, col: 1 } : {}) });

/** `held`: what is left out and may be declared in what could not be read, by identityOf: not deleted */
function planOf(sync: Resource<'Blueprint'>, declared: Declared, held: ReadonlyMap<string, unknown> = new Map()): Plan {
  const c = sync.config;
  const match = tagNames(c.only_tags);
  const plan: Plan = {
    ops: [],
    varOps: [],
    groupOps: [],
    deploys: [],
    resource_changes: [],
    secret_changes: [],
    group_changes: [],
    problems: [...declared.problems],
    unmanaged: {},
  };
  // a kind the files declare but the sync was not asked to manage: its Pending says so instead of "nothing to apply"
  const declaredResources = [...declared.resources.values()].reduce((n, xs) => n + xs.length, 0);
  if (!c.manage_resources && declaredResources) plan.unmanaged.resources = declaredResources;
  if (!c.include_secrets && declared.variables.length) plan.unmanaged.secrets = new Set(declared.variables.map((v) => v.name)).size;
  if (!c.manage_user_groups && declared.groups.length) plan.unmanaged.user_groups = declared.groups.length;

  // Core's own servers by name and id, and each swarm's servers (as Vigil holds them, and as the files declare them)
  const local = new Set(
    allResources('Server')
      .filter((s) => s.config.local)
      .flatMap((s) => [s.id, s.name]),
  );
  const swarms = new Map<string, string[]>();
  for (const s of allResources('Swarm')) for (const k of [s.id, s.name]) swarms.set(k, (s.config.server_ids ?? []).map(String));
  for (const d of declared.resources.get('Swarm') ?? [])
    swarms.set(d.name, [...(swarms.get(d.name) ?? []), ...(Array.isArray(d.config.server_ids) ? d.config.server_ids.map(String) : [])]);
  if (c.manage_resources) {
    for (const type of ORDER) {
      const decls = declared.resources
        .get(type)!
        .filter((d) => tagMatch(d.tags, match) && (type !== 'Blueprint' || syncIncluded(d.config)));
      const all = allResources(type);
      const byName = new Map(all.map((r) => [r.name, r]));
      for (const d0 of decls) {
        let d = d0;
        const cur = byName.get(d.name);
        // a script step runs on Core's host as Core. Whoever writes the files declares one only when an
        // admin turned that on for this blueprint; the switch itself is never a file's to set
        // (a workflow an admin made in Vigil, written into the files by Commit, is what Vigil already holds: only a
        // declaration that would make or change one is refused)
        const scripted = type === 'Workflow' && !c.script_steps && declaresScript(d.config.steps);
        const noScripts = () =>
          void plan.problems.push({
            level: 'error',
            ...where(d),
            code: 'err.sync.scriptStepsAreOff',
            params: { name: d.name, blueprint: sync.name },
          });
        // the same switch holds everything else the files would run on Core's own host (what the
        // declaration says, or where the resource is now: a change to an app that runs there is one too)
        const hostWhy = c.script_steps
          ? undefined
          : (onCoresHost(type, d.config, local, swarms) ?? (cur ? onCoresHost(type, cur.config as Obj, local, swarms) : undefined));
        const noHost = () =>
          void plan.problems.push({
            level: 'error',
            ...where(d),
            code: 'err.sync.coresHostIsOff',
            params: { type, name: d.name, blueprint: sync.name, why: hostWhy ?? '' },
          });
        if (type === 'Blueprint' && 'script_steps' in d.config) {
          if (d.config.script_steps === true) {
            plan.problems.push({ level: 'error', ...where(d), code: 'err.sync.scriptStepsIsNotAFilesToSet', params: { name: d.name } });
            continue;
          }
          const { script_steps: _never, ...rest } = d.config;
          d = { ...d, config: rest };
        }
        // no `source` in its file: a saved app keeps the one it has, and a file with nothing for that one is told to say it
        if (cur && d.source_inferred) {
          const saved = String((cur.config as Obj).source);
          if (saved !== d.config.source && !DEPLOYS_FROM[saved]?.(d.config))
            plan.problems.push({
              level: 'warning',
              ...where(d),
              code: 'err.sync.sourceKept',
              params: { name: d.name, saved, declared: String(d.config.source) },
            });
          d = { ...d, config: { ...d.config, source: saved } };
        }
        // a webhook secret written as ******** is the stored one (none yet: none); an endpoint's masked
        // fields are kept by updateConfig itself, and none are there to keep for a new channel
        if (d.config.webhook_secret === MASK)
          d = { ...d, config: { ...d.config, webhook_secret: cur ? ((cur.config as Obj).webhook_secret ?? '') : '' } };
        if (!cur && type === 'NotificationChannel') {
          const ep = d.config.endpoint as { params?: Obj } | undefined;
          const params = Object.fromEntries(Object.entries(ep?.params ?? {}).map(([k, v]) => [k, v === MASK ? '' : v]));
          d = { ...d, config: { ...d.config, endpoint: { ...ep, params } } };
        }
        const later = referencesOf(type, d.config).filter((r) => r.later);
        const sayLater = () => {
          if (later.length)
            plan.problems.push({
              level: 'warning',
              ...where(d),
              code: 'err.sync.decidedAsItRuns',
              params: { name: d.name, refs: [...new Set(later.map((r) => r.name))].slice(0, 5).join(', ') },
            });
        };
        if (!cur) {
          if (scripted) {
            noScripts();
            continue;
          }
          if (hostWhy) {
            noHost();
            continue;
          }
          plan.ops.push({ kind: 'Create', decl: d });
          sayLater();
          const proposed = declToYamlMasked(d);
          plan.resource_changes.push({ target: { type, id: '' }, name: d.name, kind: 'Create', log: proposed, proposed, ...where(d) });
          continue;
        }
        if (cur.id === sync.id) continue;
        const now_ = declOf(cur, { secrets: true });
        const said =
          type === 'NotificationChannel' ? { ...d.config, endpoint: endpointToCompare(d.config.endpoint, now_.config.endpoint) } : d.config;
        // a channel Vigil 1.1.3 made before what it is for holds that name where an id belongs: written again
        const ids = type === 'NotificationChannel' ? namesToIds(type, now_.config) : undefined;
        // a map of an environment has no say in whether its last line ends
        const lined = (k: string, v: unknown) => (k === 'environment' && typeof v === 'string' ? v.replace(/\n$/, '') : v);
        const keys = Object.keys({ ...said, ...now_.config }).filter(
          (k) =>
            canon(lined(k, said[k])) !== canon(lined(k, now_.config[k])) ||
            (!!ids && (k === 'resources' || k === 'skip_resources') && canon(ids[k]) !== canon((cur.config as Obj)[k])),
        );
        const description = d.description !== now_.description;
        const template = d.template !== now_.template;
        const tags = canon([...d.tags].sort()) !== canon([...now_.tags].sort());
        if (!keys.length && !description && !template && !tags) continue;
        if (scripted) {
          noScripts();
          continue;
        }
        // tags and a description run nothing
        if (hostWhy && keys.length) {
          noHost();
          continue;
        }
        plan.ops.push({ kind: 'Update', id: cur.id, decl: d, keys, description, tags, template });
        if (keys.length) sayLater();
        const current = declToYamlMasked(now_);
        const proposed = declToYamlMasked(d);
        const changes = [
          ...(description ? ['description'] : []),
          ...(tags ? ['tags'] : []),
          ...(template ? ['template'] : []),
          ...keys.map((k) => `config.${WRITTEN_NAME[k] ?? k}`),
        ];
        plan.resource_changes.push({
          target: { type, id: cur.id },
          name: d.name,
          kind: 'Update',
          log: unifiedDiff(current, proposed),
          current,
          proposed,
          changes,
          ...where(d),
        });
      }
      if (c.delete) {
        const names = new Set(declared.resources.get(type)!.map((d) => d.name));
        for (const r of all) {
          if (r.id === sync.id || names.has(r.name)) continue;
          if (!tagMatch(tagNames(r.tags), match)) continue;
          if (type === 'Blueprint' && !syncIncluded(r.config as Obj)) continue;
          if (held.has(identityOf(type, { name: r.name }))) continue;
          plan.ops.push({ kind: 'Delete', type, id: r.id, name: r.name });
          const current = declToYaml(declOf(r));
          plan.resource_changes.push({ target: { type, id: r.id }, name: r.name, kind: 'Delete', log: current, current });
        }
      }
    }
    // deploys: what asks for it and was created, changed, or is not running
    for (const type of ['App'] as const) {
      for (const d of declared.resources.get(type)!) {
        if (!d.deploy || !tagMatch(d.tags, match)) continue;
        const cur = findResource(type, d.name);
        const op = plan.ops.find(
          (o) => o.kind !== 'Delete' && (o as { decl: Decl }).decl.type === type && (o as { decl: Decl }).decl.name === d.name,
        );
        let reason = '';
        if (!cur || op?.kind === 'Create') reason = 'deploy on creation';
        else if (op?.kind === 'Update' && op.keys.length) reason = 'app config has changed';
        else {
          const st = stateOf(cur);
          if (['Down', 'Stopped', 'Dead', 'Created'].includes(st)) reason = `app is ${st.toLowerCase()}`;
        }
        if (reason) plan.deploys.push({ type, name: d.name, reason, after: d.after });
      }
    }
  }

  if (c.include_secrets) {
    // entries are known by environment, folder, name and target: no value ever stands in for another
    const all = currentVariables();
    const cur = new Map(all.map((v) => [varKey(v), v]));
    const keys = new Set<string>();
    const declaredNames = (type: ResourceType) => new Set((declared.resources.get(type) ?? []).map((d) => d.name));
    // whether a name is a secret is the secret's own: an entry that says it plain decides, else it is one
    const kind = new Map<string, boolean>();
    for (const v of declared.variables) kind.set(secretKey(v.path, v.name), (kind.get(secretKey(v.path, v.name)) ?? true) && v.is_secret);
    const unsure: (SkippedValue & { env?: true })[] = [...declared.skipped];
    for (const v0 of declared.variables) {
      let v: VarDecl = { ...v0, is_secret: kind.get(secretKey(v0.path, v0.name)) ?? v0.is_secret };
      // a value skipped is still declared: with deletes on, the stored ones it may mean are not taken for left out
      const skipped = (env?: true) => void unsure.push({ ...where(v), path: v.path, name: v.name, ...(env ? { env } : {}) });
      if (v.env && !findEnv(v.env)) {
        skipped(true);
        plan.problems.push({ level: 'warning', ...where(v), code: 'err.sync.noSuchEnv', params: { name: planLabel(v), env: v.env } });
        continue;
      }
      if (v.scope) {
        const i = v.scope.indexOf(':');
        const type: ResourceType = v.scope.slice(0, i) === 'swarm' ? 'Swarm' : 'Server';
        if (!scopeTarget(v.scope) && !declaredNames(type).has(v.scope.slice(i + 1))) {
          skipped();
          plan.problems.push({
            level: 'warning',
            ...where(v),
            code: 'err.sync.noScopeTarget',
            params: { name: v.name, kind: type, target: v.scope.slice(i + 1) },
          });
          continue;
        }
        v = { ...v, description: '' };
      }
      const k = varKey(v);
      if (keys.has(k)) continue;
      keys.add(k);
      const now_ = cur.get(k);
      // a value left out keeps the stored one; a secret with none stored yet says so (and is not made empty)
      if (v.value === undefined && !now_) {
        if (v.is_secret)
          plan.problems.push({ level: 'warning', ...where(v), code: 'err.sync.secretHasNoValue', params: { name: planLabel(v) } });
        if (v.is_secret || v.scope || v.env) continue;
      }
      // a secret written as ******** (shown masked) keeps the stored value
      const full = {
        ...v,
        value: v.value === undefined || (v.value === MASK && now_ && (now_.is_secret || v.is_secret)) ? (now_?.value ?? '') : v.value,
      };
      const label = planLabel(v);
      const plainEntry = !v.scope && !v.env;
      if (!now_) {
        plan.varOps.push({ kind: 'Create', v: full });
        plan.secret_changes.push({
          target: { type: 'Secret', id: k },
          name: label,
          kind: 'Create',
          log: secretYaml(full),
          proposed: secretYaml(full),
          ...where(v),
        });
      } else if (now_.value !== full.value || now_.is_secret !== full.is_secret || (plainEntry && now_.description !== full.description)) {
        plan.varOps.push({ kind: 'Update', v: full });
        const changes = [
          ...(now_.value !== full.value ? ['value'] : []),
          ...(plainEntry && now_.description !== full.description ? ['description'] : []),
          ...(now_.is_secret !== full.is_secret ? ['is_secret'] : []),
        ];
        const a = secretYaml(now_);
        const b = secretYaml(full).replace(
          /^(value: )"\*{8}"$/m,
          now_.value !== full.value && (full.is_secret || now_.is_secret) ? '$1"********" # changed' : '$&',
        );
        plan.secret_changes.push({
          target: { type: 'Secret', id: k },
          name: label,
          kind: 'Update',
          log: unifiedDiff(a, b),
          current: a,
          proposed: b,
          changes,
          ...where(v),
        });
      }
    }
    if (c.delete) {
      for (const v of all) {
        if (keys.has(varKey(v))) continue;
        // (a mistyped environment may mean the base one too: `env: base` says it; a server or swarm never does)
        const maybe = unsure.find((x) => x.name === v.name && x.path === v.path && (x.env || v.env || v.scope));
        if (maybe) {
          const { file, line, col } = maybe;
          plan.problems.push({ level: 'warning', file, line, col, code: 'err.sync.valueKept', params: { name: planLabel(v) } });
          continue;
        }
        if (held.has(keyOfValue(v))) continue;
        plan.varOps.push({ kind: 'Delete', v });
        plan.secret_changes.push({
          target: { type: 'Secret', id: varKey(v) },
          name: planLabel(v),
          kind: 'Delete',
          log: secretYaml(v),
          current: secretYaml(v),
        });
      }
    }
  }

  if (c.manage_user_groups) {
    const cur = new Map(currentGroups().map((g) => [g.name, g]));
    const names = new Set<string>();
    for (const g0 of declared.groups) {
      const { file: _f, line: _l, ...g } = g0;
      names.add(g.name);
      const ghosts = g.users.filter((u) => !hasAccount(u));
      if (ghosts.length)
        plan.problems.push({
          level: 'warning',
          ...where(g0),
          code: 'err.sync.groupNamesMissing',
          params: { name: g.name, what: ghosts.join(', ') },
        });
      const now_ = cur.get(g.name);
      if (!now_) {
        plan.groupOps.push({ kind: 'Create', g });
        plan.group_changes.push({
          target: { type: 'UserGroup', id: g.name },
          name: g.name,
          kind: 'Create',
          log: groupToYaml(g),
          proposed: groupToYaml(g),
          ...where(g0),
        });
        continue;
      }
      const { id, ...rest } = now_;
      if (sameGroup(rest, { ...g, users: g.users.filter(hasAccount) })) continue;
      plan.groupOps.push({ kind: 'Update', g, id });
      const a = groupToYaml(rest);
      const b = groupToYaml(g);
      plan.group_changes.push({
        target: { type: 'UserGroup', id },
        name: g.name,
        kind: 'Update',
        log: unifiedDiff(a, b),
        current: a,
        proposed: b,
        ...where(g0),
      });
    }
    if (c.delete) {
      for (const g of cur.values()) {
        if (names.has(g.name) || held.has(identityOf('UserGroup', { name: g.name }))) continue;
        plan.groupOps.push({ kind: 'Delete', id: g.id, name: g.name });
        const { id: _id, ...rest } = g;
        plan.group_changes.push({
          target: { type: 'UserGroup', id: g.id },
          name: g.name,
          kind: 'Delete',
          log: groupToYaml(rest),
          current: groupToYaml(rest),
        });
      }
    }
    // roles (kind Role): what applyRoleDocs would do, asked dry; a person, group or resource a role names that is not
    // there is said, and the rest of it still applies
    if (declared.roles.length || (c.delete && allRoles().length)) {
      // (a role held is as it is now)
      const kept = rolesToDocs().filter((r) => held.has(identityOf('Role', { name: r.name })));
      const docs = [...declared.roles.map((r) => r.doc), ...kept];
      let changes: RoleDocChange[] = [];
      try {
        changes = applyRoleDocs(docs, { by: SYSTEM_USER.id, delete_others: c.delete, dry: true });
      } catch (e) {
        plan.problems.push({
          level: 'error',
          file: declared.roles[0]?.file ?? '',
          ...(declared.roles[0] ? { line: declared.roles[0].line, col: 1 } : {}),
          code: 'err.sync.invalid',
          params: { key: 'Role', message: (e as Error).message },
        });
      }
      const now = new Map(rolesToDocs().map((r) => [r.name, r]));
      for (const ch of changes) {
        const decl = declared.roles.find((r) => r.name.toLowerCase() === ch.name.toLowerCase());
        const cur = now.get(ch.name);
        const current = cur ? yamlDocument(roleDoc(cur)) : undefined;
        const proposed = decl ? yamlDocument(roleDoc(decl.doc)) : undefined;
        plan.group_changes.push({
          target: { type: 'Role', id: ch.name },
          name: ch.name,
          kind: ch.kind,
          log: current && proposed ? unifiedDiff(current, proposed) : (proposed ?? current ?? ''),
          ...(current ? { current } : {}),
          ...(proposed ? { proposed } : {}),
          ...(decl ? where(decl) : {}),
        } as SyncDiff);
        for (const m of ch.missing)
          plan.problems.push({
            level: 'warning',
            ...(decl ? where(decl) : { file: '' }),
            code: 'err.sync.roleNamesMissing',
            params: { name: ch.name, what: m },
          });
      }
      // a role gives people what it names (Manage on everything, bound to anyone): files that would make,
      // change or remove one are an admin's to allow, with the same switch
      if (changes.length && !c.script_steps) {
        const first = declared.roles.find((r) => changes.some((ch) => ch.name.toLowerCase() === r.name.toLowerCase())) ?? declared.roles[0];
        plan.problems.push({
          level: 'error',
          ...(first ? where(first) : { file: '' }),
          code: 'err.sync.rolesAreOff',
          params: {
            names: changes
              .map((ch) => ch.name)
              .slice(0, 8)
              .join(', '),
            blueprint: sync.name,
          },
        });
        plan.group_changes = plan.group_changes.filter((g) => g.target.type !== 'Role');
      } else if (changes.length) plan.roleDocs = docs;
    }
  }
  return plan;
}

// =================================================================== sources
function sourceKind(c: { files_on_host?: unknown; repo?: unknown }): 'ui' | 'host' | 'git' {
  return c.files_on_host ? 'host' : c.repo ? 'git' : 'ui';
}
const hostBase = (sync: Resource<'Blueprint'>) => join(core.config.data_dir, 'blueprints', slugify(sync.name));
/** Its checkout on Core's host: by its name, and by its id too when an older blueprint's name makes the same folder. */
function agentDir(sync: Resource<'Blueprint'>): string {
  const dir = slugify(sync.name);
  const older = allResources('Blueprint').some(
    (b) =>
      b.id !== sync.id &&
      slugify(b.name) === dir &&
      (b.created_at < sync.created_at || (b.created_at === sync.created_at && b.id < sync.id)),
  );
  return `blueprints/${dir}${older ? `-${sync.id.slice(0, 8)}` : ''}`;
}

function localServerId(): string {
  // Core's own host is the server its in-process agent serves, never one whose config says `local`
  const s = coreHostServer();
  if (!s)
    throw new Error(
      "Git syncs are read on Core's own host; it is not connected here (VIGIL_LOCAL_AGENT is off, or the server is disabled)",
    );
  return s.id;
}

/** A blueprint's repository is read and committed on Core's own host only (localServerId): its tokens stay with Core. */
function gitOf(sync: Resource<'Blueprint'>, ref?: DeployRef) {
  const c = sync.config;
  const to = { server: localServerId() };
  // the GitHub App only when an admin saved it last
  return applyRef(gitSource(c, { ...to, resources: [sync] }), ref);
}

/** a folder's YAML files, walked (a file there that declares nothing, a compose file, is left out when read) */
function readHostTree(root: string, rel: string, files: FileContents[], errors: FileContents[], walked: Set<string>) {
  const p = isAbsolute(rel) ? rel : resolvePath(root, rel);
  if (!existsSync(p)) {
    errors.push({ path: rel, contents: 'No such file or folder' });
    return;
  }
  const st = statSync(p);
  if (st.isDirectory()) {
    for (const e of readdirSync(p).sort()) {
      if (e === '.git' || e === 'node_modules') continue;
      const full = join(p, e);
      const name = isAbsolute(rel) ? full : relative(root, full);
      if (statSync(full).isDirectory()) readHostTree(root, name, files, errors, walked);
      else if (isSyncFile(e)) {
        files.push({ path: name, contents: readFileSync(full, 'utf8') });
        walked.add(name);
      }
    }
  } else files.push({ path: rel, contents: readFileSync(p, 'utf8') });
}

async function readAgentTree(
  server: string,
  base: string,
  rel: string,
  files: FileContents[],
  errors: FileContents[],
  walked: Set<string>,
) {
  const peer = agent(server);
  const dir = rel === '.' || !rel ? base : `${base}/${rel}`;
  let entries: { name: string; dir: boolean }[] = [];
  try {
    entries = (await peer.call('files.list', { dir })).entries;
  } catch {
    entries = [];
  }
  if (!entries.length) {
    const r = await peer
      .call('files.read', { dir: base, paths: [rel] })
      .catch((e: Error) => ({ files: [], errors: [{ path: rel, contents: e.message }] }));
    files.push(...r.files);
    errors.push(...r.errors);
    return;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = rel === '.' || !rel ? e.name : `${rel}/${e.name}`;
    if (e.dir) await readAgentTree(server, base, p, files, errors, walked);
    else if (isSyncFile(e.name)) {
      const r = await peer.call('files.read', { dir: base, paths: [p] });
      files.push(...r.files);
      errors.push(...r.errors);
      walked.add(p);
    }
  }
}

interface Fetched {
  files: FileContents[];
  errors: FileContents[];
  /** files found by walking a folder (not named by a resource path) */
  walked: Set<string>;
  /** what of the last fetch holds a delete beside the files read (lookBeside); undefined: read now, so looked for now */
  beside?: Beside;
  hash?: string;
  message?: string;
  logs: Log[];
}

/** Reads one path. One that holds no blueprint file, where leaving out deletes, is an error: a disk that is not mounted reads as an empty folder. */
async function declaring(deletes: boolean, path: string, files: FileContents[], errors: FileContents[], read: () => Promise<void> | void) {
  const before = files.length + errors.length;
  await read();
  if (deletes && files.length + errors.length === before)
    errors.push({ path, contents: 'No blueprint file is there, so nothing is deleted' });
}

/** The sync's files from its source. Git syncs are fetched only when `fetch` (else the last fetched files). */
async function fetchSource(sync: Resource<'Blueprint'>, fetch: boolean, signal?: AbortSignal, ref?: DeployRef): Promise<Fetched> {
  const c = sync.config;
  const kind = sourceKind(c);
  const paths = c.paths.length ? c.paths : ['.'];
  const walked = new Set<string>();
  if (kind === 'ui') return { files: [{ path: UI_FILE, contents: c.file_contents }], errors: [], walked, logs: [] };
  if (kind === 'host') {
    const files: FileContents[] = [];
    const errors: FileContents[] = [];
    const base = hostBase(sync);
    for (const p of c.paths.length ? c.paths : [base])
      await declaring(c.delete, p, files, errors, () => readHostTree(base, p, files, errors, walked));
    return { files, errors, walked, logs: [] };
  }
  const info = sync.info as SyncInfo;
  if (!fetch && !ref && info.repo_files)
    return {
      files: info.repo_files,
      errors: info.repo_errors ?? [],
      walked: new Set(info.walked ?? []),
      beside: info.beside ?? {},
      hash: info.pending_commit,
      message: info.pending_commit_message,
      logs: [],
    };
  const server = localServerId();
  const dir = agentDir(sync);
  const g = await agent(server).call('git.ensure', { dir, git: gitOf(sync, ref) }, { timeout: 180_000, signal });
  if (g.logs.some((l) => !l.success))
    throw Object.assign(
      new Error(
        g.logs
          .filter((l) => !l.success)
          .map((l) => l.stderr || l.stdout)
          .join('\n')
          .trim() || 'git failed',
      ),
      { logs: g.logs },
    );
  const files: FileContents[] = [];
  const errors: FileContents[] = [];
  for (const p of paths) await declaring(c.delete, p, files, errors, () => readAgentTree(server, dir, p, files, errors, walked));
  return { files, errors, walked, hash: g.hash, message: g.message, logs: g.logs };
}

// =================================================================== refresh
interface Computed {
  plan?: Plan;
  /** what of it the files and Vigil say differently, by identityOf */
  differs?: Set<string>;
  fetched?: Fetched;
  error?: string;
  problems?: SyncProblem[];
  /** what the files declare, by identityOf, and in which file */
  declares?: Record<string, string>;
  /** a file that may declare more than was read */
  partly?: boolean;
}
/**
 * What is held: what a blueprint's files declare that Vigil has had. Commit takes a document out only when what it
 * declares was in Vigil and is gone: one never there is new in the files (pushed since, not applied yet).
 */
const HELD = (id: string) => `blueprint.held:${id}`;
const heldOf = (id: string) => new Set(core.db.kvGet<string[]>(HELD(id)) ?? []);
type SyncInfo = BlueprintInfo & { walked?: string[]; beside?: Beside };
/** what Vigil has of the kinds a blueprint manages, by identityOf */
const inVigil = (sync: Resource<'Blueprint'>) =>
  new Set([
    ...ORDER.flatMap((t) => namesOf(t).map((name) => identityOf(t, { name }))),
    ...(sync.config.include_secrets ? currentVariables().map((v) => identityOf('Secret', secretDoc({ ...v, value: undefined }))) : []),
    ...(sync.config.manage_user_groups
      ? [
          ...currentGroups().map((g) => identityOf('UserGroup', { name: g.name })),
          ...allRoles().map((r) => identityOf('Role', { name: r.name })),
        ]
      : []),
  ]);
/** `partly`: not every file was read in full, so what is not declared now is still held */
function noteHeld(sync: Resource<'Blueprint'>, declares: string[], there: Set<string>, partly: boolean) {
  const before = heldOf(sync.id);
  const next = [...new Set([...declares.filter((k) => before.has(k) || there.has(k)), ...(partly ? before : [])])].sort();
  if (canon(next) !== canon([...before].sort())) core.db.kvSet(HELD(sync.id), next);
}

/**
 * What each document of a managed blueprint's files said when the files and Vigil last said the same, as a digest. Commit
 * writes over a document that still says it (Vigil moved on); one that says something else was changed in the files
 * since and never applied.
 */
const AGREED = (id: string) => `blueprint.agreed:${id}`;
const agreedOf = (id: string) => core.db.kvGet<Record<string, string>>(AGREED(id)) ?? {};
const digest = (v: unknown) => createHash('sha256').update(canon(v)).digest('base64url');
function noteAgreed(
  sync: Resource<'Blueprint'>,
  files: FileContents[],
  declares: Record<string, string>,
  differs: Set<string>,
  there: Set<string>,
) {
  const before = agreedOf(sync.id);
  // (what was not read this time, and is still in Vigil, said what it said)
  const next = Object.fromEntries(Object.entries(before).filter(([k]) => k in declares || there.has(k)));
  const declaring = new Set(Object.values(declares));
  const seen = new Set<string>();
  for (const f of files) {
    if (!declaring.has(f.path)) continue;
    for (const d of documentsOf(f.contents)) {
      if (!d.key || seen.has(d.key)) continue;
      seen.add(d.key);
      if (!differs.has(d.key)) next[d.key] = digest(d.value);
    }
  }
  if (canon(next) !== canon(before)) core.db.kvSet(AGREED(sync.id), next);
}

// =================================================================== what may be declared where Vigil cannot read it
/**
 * Where each thing a blueprint's files declare was declared when they were last read, by identityOf. It says what a file
 * that is empty now, or a Git LFS pointer, or no text any more, held then.
 */
const PLACES = (id: string) => `blueprint.places:${id}`;
type Places = Record<string, string>;
function placesOf(sync: Resource<'Blueprint'>): Places {
  // (text written in the app is a person's own edit: emptied, it declares nothing)
  if (sourceKind(sync.config) === 'ui') return {};
  const noted = core.db.kvGet<Places>(PLACES(sync.id));
  if (noted) return noted;
  // not noted yet (an older Vigil read them): from the files as they were last read
  const files = (sync.info as SyncInfo).repo_files ?? [];
  return Object.fromEntries(files.flatMap((f) => documentsOf(f.contents).flatMap((d) => (d.key && d.name ? [[d.key, f.path]] : []))));
}
function notePlaces(sync: Resource<'Blueprint'>, declares: Places, there: Set<string>) {
  if (sourceKind(sync.config) === 'ui') return;
  const before = placesOf(sync);
  const next = { ...Object.fromEntries(Object.entries(before).filter(([k]) => there.has(k))), ...declares };
  if (canon(next) !== canon(core.db.kvGet(PLACES(sync.id)) ?? null)) core.db.kvSet(PLACES(sync.id), next);
}
const keyOfValue = (v: VarDecl) => identityOf('Secret', secretDoc({ ...v, value: undefined }));
/** something not in the files as they were read: by identityOf, and by its name */
interface Missing {
  key: string;
  name: string;
}
/** Everything a plan deletes. */
const deletedBy = (plan: Plan): Missing[] => [
  ...plan.ops.flatMap((o) => (o.kind === 'Delete' ? [{ key: identityOf(o.type, { name: o.name }), name: o.name }] : [])),
  ...plan.varOps.flatMap((o) => (o.kind === 'Delete' ? [{ key: keyOfValue(o.v), name: o.v.name }] : [])),
  ...plan.groupOps.flatMap((o) => (o.kind === 'Delete' ? [{ key: identityOf('UserGroup', { name: o.name }), name: o.name }] : [])),
  ...plan.group_changes.flatMap((d) =>
    d.kind === 'Delete' && d.target.type === 'Role' ? [{ key: identityOf('Role', { name: d.name }), name: d.name }] : [],
  ),
];
/**
 * Why something missing may be declared all the same: a file whose text did not parse names it, or the file that declared
 * it when it was last read is still there and declares nothing now (empty, a pointer, no text, its `kind` gone).
 */
function mayStand(m: Missing, places: Places, unread: Unread[]): SyncProblem | undefined {
  const place = places[m.key];
  const at =
    (place !== undefined && unread.find((u) => normalize(u.file) === normalize(place))) ||
    unread.find((u) => u.text !== undefined && namesIt(u.text, m.name));
  return at ? at.problems[0] : undefined;
}
/** a path with nothing there yet, as its error says it: Commit writes the first file */
const NOT_THERE = /ENOENT|EISDIR|ENOTDIR|not a directory|No such file|, so nothing is deleted$/;
/** what holds a delete and is in no file the blueprint reads, by identityOf */
type Beside = Record<string, SyncProblem>;
/** a file with a wrong name is looked into up to this size, and this many of them */
const BESIDE_BYTES = 64 * 1024;
const BESIDE_FILES = 50;
/** Whether a file lies under the blueprint's resource paths as they are now. */
function inPaths(sync: Resource<'Blueprint'>): (file: string) => boolean {
  const paths = sync.config.paths.length ? sync.config.paths : [sourceKind(sync.config) === 'host' ? hostBase(sync) : '.'];
  const roots = paths.map((p) => normalize(p).replace(/\/$/, ''));
  return (file) => roots.some((r) => r === '.' || normalize(file) === r || normalize(file).startsWith(`${r}/`));
}
/**
 * For what is missing and whose own file is gone: that file under a name Vigil does not read, beside where it was, or
 * behind a link to a folder in a repository (links there are not walked). Only then is anything read that is not a
 * blueprint's file by its name.
 */
async function lookBeside(sync: Resource<'Blueprint'>, f: Fetched, missing: Missing[], places: Places): Promise<Beside> {
  const kind = sourceKind(sync.config);
  const out: Beside = {};
  if (kind === 'ui') return out;
  const read = new Set(f.files.map((x) => normalize(x.path)));
  const under = inPaths(sync);
  const gone = missing.flatMap((m) => {
    const place = places[m.key];
    return place !== undefined && !read.has(normalize(place)) && under(place) ? [{ ...m, place }] : [];
  });
  if (!gone.length) return out;
  const git = kind === 'git' ? { peer: agent(localServerId()), dir: agentDir(sync) } : undefined;
  if (git) {
    const r = await git.peer.call('files.read', { dir: git.dir, paths: [...new Set(gone.map((m) => m.place))] });
    const text = new Map(r.files.map((x) => [x.path, x.contents]));
    const refused = new Set(r.errors.filter((x) => !NOT_THERE.test(x.contents)).map((x) => x.path));
    for (const m of gone)
      if (refused.has(m.place) || namesIt(text.get(m.place) ?? '', m.name))
        out[m.key] = { level: 'error', file: dirname(m.place), code: 'err.sync.linkedFolder', params: {} };
  }
  const folders = new Map<string, Promise<{ name: string; size: number }[]>>();
  const list = async (dir: string) => {
    if (git) {
      const r = await git.peer.call('files.list', { dir: dir === '.' ? git.dir : `${git.dir}/${dir}` }).catch(() => ({ entries: [] }));
      return r.entries.filter((e) => !e.dir && maybeMisnamed(e.name));
    }
    const at = resolvePath(hostBase(sync), dir);
    const names = (await readdir(at).catch(() => [])).filter(maybeMisnamed).slice(0, 1000);
    const sized = await Promise.all(names.map(async (name) => ({ name, st: await stat(join(at, name)).catch(() => undefined) })));
    return sized.flatMap(({ name, st }) => (st?.isFile() ? [{ name, size: st.size }] : []));
  };
  // (one that cannot be read never was a file of the blueprint)
  const contents = async (path: string) =>
    git
      ? (await git.peer.call('files.read', { dir: git.dir, paths: [path] })).files[0]?.contents
      : readFile(resolvePath(hostBase(sync), path), 'utf8').catch(() => undefined);
  const texts = new Map<string, string | undefined>();
  for (const m of gone) {
    if (out[m.key]) continue;
    const dir = dirname(m.place);
    const stem = basename(m.place).replace(/\.[^.]+$/, '');
    if (!folders.has(dir)) folders.set(dir, list(dir));
    for (const e of await folders.get(dir)!) {
      if (!e.name.startsWith(`${stem}.`) || e.size > BESIDE_BYTES) continue;
      const path = join(dir, e.name);
      if (!texts.has(path)) {
        if (texts.size >= BESIDE_FILES) break;
        texts.set(path, await contents(path));
      }
      if (!declaresIt(texts.get(path) ?? '', m.name)) continue;
      out[m.key] = { level: 'error', file: path, code: 'err.sync.misnamed', params: { names: m.name } };
      break;
    }
  }
  return out;
}

/** Errors in the files stop the plan (nothing is applied in part); warnings are said beside it. */
function planFiles(
  sync: Resource<'Blueprint'>,
  files: FileContents[],
  walked: Set<string>,
  beside: Beside = {},
): {
  plan?: Plan;
  problems: SyncProblem[];
  error?: string;
  usernames?: string[];
  declares?: Record<string, string>;
  differs?: Set<string>;
  partly?: boolean;
  /** what it deletes */
  missing?: Missing[];
} {
  const declared = readDeclared(files, { walked });
  const errors = declared.problems.filter((p) => p.level === 'error');
  if (errors.length) return { problems: declared.problems, error: errors.map((p) => problemText(p)).join('\n') };
  // a file of the folder with a mistake in it is said; what the others declare still applies
  const said = new Map(declared.unread.filter((u) => u.ours).map((u) => [u.file, { ...u.problems[0]!, level: 'warning' as const }]));
  const mistakes = declared.unread.some((u) => u.ours);
  // everyone the files give something to, in a group or as a role's holder (nobody, while groups and roles are not
  // this blueprint's to apply)
  const usernames = sync.config.manage_user_groups
    ? [
        ...declared.groups.flatMap((g) => g.users),
        ...declared.roles.flatMap((r) => {
          const users = (r.doc.config?.bindings as { users?: unknown } | undefined)?.users;
          return Array.isArray(users) ? users.filter((u): u is string => typeof u === 'string') : [];
        }),
      ]
    : [];
  let plan = planOf(sync, declared);
  // what may be declared where Vigil cannot read it is not taken for left out: that delete is held, and only that one
  const places = placesOf(sync);
  const missing = deletedBy(plan);
  const held = new Map<string, SyncProblem>();
  for (const m of missing) {
    const why = mayStand(m, places, declared.unread) ?? beside[m.key];
    if (why) held.set(m.key, why);
  }
  if (held.size) {
    plan = planOf(sync, declared, held);
    const by = new Map<string, { why: SyncProblem; names: string[] }>();
    for (const m of missing) {
      const why = held.get(m.key);
      if (why) (by.get(why.file) ?? by.set(why.file, { why, names: [] }).get(why.file)!).names.push(m.name);
    }
    for (const [file, { why, names }] of by) {
      if (!said.has(file)) plan.problems.push({ ...why, level: 'warning' });
      const shown = [...new Set(names)].sort();
      plan.problems.push({
        ...why,
        level: 'warning',
        code: 'err.sync.deletesHeld',
        params: { names: `${shown.slice(0, 8).join(', ')}${shown.length > 8 ? ', …' : ''}` },
      });
    }
  }
  plan.problems.unshift(...said.values());
  const partly = mistakes || held.size > 0;
  const declares: Record<string, string> = Object.fromEntries([
    ...[...declared.resources.values()].flat().map((d) => [identityOf(d.type, { name: d.name }), d.file]),
    ...declared.variables.map((v) => [keyOfValue(v), v.file]),
    ...declared.groups.map((g) => [identityOf('UserGroup', { name: g.name }), g.file]),
    ...declared.roles.map((r) => [identityOf('Role', { name: r.name }), r.file]),
  ]);
  // files that declare a script step with the switch off (or the switch itself) are refused whole, like
  // files that cannot be read: the page says why, and nothing of them is applied
  const REFUSALS = [
    'err.sync.scriptStepsAreOff',
    'err.sync.scriptStepsIsNotAFilesToSet',
    'err.sync.coresHostIsOff',
    'err.sync.rolesAreOff',
  ];
  const refused = plan.problems.filter((p) => p.level === 'error' && REFUSALS.includes(p.code ?? ''));
  if (refused.length) return { problems: plan.problems, error: refused.map((p) => problemText(p)).join('\n'), usernames, declares, partly };
  const differs = new Set([
    ...plan.ops.flatMap((o) => (o.kind === 'Delete' ? [] : [identityOf(o.decl.type, { name: o.decl.name })])),
    ...plan.varOps.map((o) => keyOfValue(o.v)),
    ...plan.group_changes.map((d) => identityOf(d.target.type, { name: d.name })),
    // what this blueprint does not manage, or not with these tags, was not compared
    ...[...declared.resources.values()]
      .flat()
      .flatMap((d) =>
        sync.config.manage_resources && tagMatch(d.tags, tagNames(sync.config.only_tags)) ? [] : [identityOf(d.type, { name: d.name })],
      ),
  ]);
  return { plan, problems: plan.problems, usernames, declares, differs, partly, missing: missing.filter((m) => !held.has(m.key)) };
}

/** The blueprint with its deletes off: for files that were read in part, where what is missing may still be declared. */
const keepsAll = (sync: Resource<'Blueprint'>, f: Fetched | undefined): Resource<'Blueprint'> =>
  f?.errors.length ? { ...sync, config: { ...sync.config, delete: false } } : sync;

async function compute(sync: Resource<'Blueprint'>, fetch: boolean, signal?: AbortSignal, ref?: DeployRef): Promise<Computed> {
  let fetched: Fetched | undefined;
  try {
    fetched = await fetchSource(sync, fetch, signal, ref);
    const planned = keepsAll(sync, fetched);
    let r = planFiles(planned, fetched.files, fetched.walked, fetched.beside);
    if (!fetched.beside) {
      fetched.beside = r.missing?.length ? await lookBeside(sync, fetched, r.missing, placesOf(sync)) : {};
      if (Object.keys(fetched.beside).length) r = planFiles(planned, fetched.files, fetched.walked, fetched.beside);
    }
    // the blueprint's own files, read and understood, say who they name now; ones that were not leave what was known
    // (a name stays reserved while its blueprint cannot be read). Files someone only sends to be planned never get here
    if (r.usernames && !fetched.errors.length) rememberBlueprintUsernames(sync.id, r.usernames, r.partly);
    return { plan: r.plan, problems: r.problems, error: r.error, declares: r.declares, differs: r.differs, partly: r.partly, fetched };
  } catch (e) {
    return { error: (e as Error).message, fetched };
  }
}

const planCount = (i: Partial<BlueprintInfo>) =>
  (i.resource_changes?.length ?? 0) + (i.secret_changes?.length ?? 0) + (i.group_changes?.length ?? 0) + (i.pending_deploy?.to_deploy ?? 0);

/** what is kept of a fetch: the files are read from it until the next one */
const asFetched = (f: Fetched): Partial<SyncInfo> => ({
  repo_files: f.files,
  repo_errors: f.errors,
  pending_commit: f.hash,
  pending_commit_message: f.message,
  walked: [...f.walked],
  beside: f.beside ?? {},
});
/** Store what was found, only when it changed (an info write tells every browser). */
function store(sync: Resource<'Blueprint'>, r: Computed) {
  const prev = sync.info as SyncInfo;
  const next: Partial<SyncInfo> = {
    resource_changes: r.plan?.resource_changes ?? [],
    secret_changes: r.plan?.secret_changes ?? [],
    group_changes: r.plan?.group_changes ?? [],
    pending_deploy: r.plan
      ? {
          to_deploy: r.plan.deploys.length,
          log: r.plan.deploys
            .map((d) => `${d.type} ${d.name}: ${d.reason}${d.after.length ? ` (after ${d.after.join(', ')})` : ''}`)
            .join('\n'),
        }
      : { to_deploy: 0, log: '' },
    plan_error: r.error ?? (r.fetched?.errors.length ? r.fetched.errors.map((e) => `${e.path}: ${e.contents}`).join('\n') : undefined),
    problems: r.problems ?? [],
    unmanaged: r.plan?.unmanaged ?? {},
  };
  // files that could not be read, or in part, say nothing of what they no longer declare
  if (r.declares) {
    const there = inVigil(sync);
    noteHeld(sync, Object.keys(r.declares), there, !!r.partly || !!r.fetched?.errors.length);
    notePlaces(sync, r.declares, there);
    if (r.differs && r.fetched) noteAgreed(sync, r.fetched.files, r.declares, r.differs, there);
  }
  if (sourceKind(sync.config) === 'git' && r.fetched) Object.assign(next, asFetched(r.fetched));
  else if (sourceKind(sync.config) !== 'git') {
    next.repo_files = r.fetched?.files.filter((f) => f.path !== UI_FILE || sourceKind(sync.config) !== 'ui');
  }
  const keys = Object.keys(next) as (keyof typeof next)[];
  const same = keys.every((k) => canon(prev[k as keyof typeof prev] ?? null) === canon(next[k] ?? null));
  if (!same) updateInfo('Blueprint', sync.id, next as Obj);
  const n = planCount(next);
  // changes wait only in a plan that was made: a blueprint whose files fail to plan is Failed (its state), not pending
  if (sync.config.alert_while_pending && n > 0 && !next.plan_error)
    raise({ type: 'Blueprint', id: sync.id }, 'BlueprintChangesPending', 'Ok', { id: sync.id, name: sync.name, count: n });
  else if (planCount(prev) > 0 || prev.plan_error) resolveAlert({ type: 'Blueprint', id: sync.id }, 'BlueprintChangesPending');
  return getResource('Blueprint', sync.id);
}

const refreshing = new Map<string, Promise<unknown>>();
async function refresh(idOrName: string, fetch = false) {
  const sync = getResource('Blueprint', idOrName);
  const k = `${sync.id}:${fetch}`;
  if (refreshing.has(k)) return refreshing.get(k);
  const p = (async () => store(getResource('Blueprint', sync.id), await compute(sync, fetch)))().finally(() => refreshing.delete(k));
  refreshing.set(k, p);
  return p;
}

let debounce: ReturnType<typeof setTimeout> | null = null;
function refreshAllSoon() {
  if (debounce) return;
  debounce = setTimeout(() => {
    debounce = null;
    // refresh records its own plan_error
    for (const s of allResources('Blueprint')) void refresh(s.id).catch(() => {});
  }, 600);
}

// =================================================================== applying
async function applyPlan(sync: Resource<'Blueprint'>, plan: Plan, ctx: ExecuteContext, only?: { type?: ResourceType; names?: string[] }) {
  const user = SYSTEM_USER;
  const pick = (type: ResourceType, name: string) =>
    (!only?.type || only.type === type) && (!only?.names?.length || only.names.includes(name));
  // asked for resources by type or name, it applies those and nothing else: secrets, groups and roles are no resources
  const all = !only?.type && !only?.names?.length;
  // before each change: the rest of Core gets its turn (a cancel among it), and a cancelled run changes nothing more
  const cancelled = async () => {
    await new Promise((r) => setImmediate(r));
    return ctx.signal.aborted;
  };
  let failures = 0;
  const note = (ok: boolean, line: string) => {
    if (ok) ctx.update.out(line);
    else {
      failures++;
      ctx.update.err(line);
    }
  };

  // resources, in dependency order; deletes last, the other way round
  for (const type of ORDER) {
    const ops = plan.ops.filter(
      (o) => o.kind !== 'Delete' && (o as { decl: Decl }).decl.type === type && pick(type, (o as { decl: Decl }).decl.name),
    );
    if (!ops.length) continue;
    ctx.update.stage(`${RESOURCE_META[type].plural}`, `${ops.length} to apply`);
    let ok = true;
    for (const o of ops) {
      if (await cancelled()) break;
      const d = (o as { decl: Decl }).decl;
      try {
        if (o.kind === 'Create') {
          await createResource(
            type,
            { name: d.name, description: d.description, tags: tagIds(d.tags), template: d.template, config: namesToIds(type, d.config) },
            user,
          );
          note(true, `created ${type} ${d.name}`);
        } else if (o.kind === 'Update') {
          const cfg = namesToIds(type, d.config);
          if (o.keys.length) {
            const partial = Object.fromEntries(o.keys.map((k) => [k, cfg[k]]));
            await coreWrite(o.id, () => updateConfig(type, o.id, partial, user));
          }
          if (o.description || o.tags || o.template)
            updateMeta(type, o.id, {
              description: o.description ? d.description : undefined,
              tags: o.tags ? tagIds(d.tags) : undefined,
              template: o.template ? d.template : undefined,
            });
          note(
            true,
            `updated ${type} ${d.name}: ${[...(o.description ? ['description'] : []), ...(o.tags ? ['tags'] : []), ...(o.template ? ['template'] : []), ...o.keys].join(', ')}`,
          );
        }
      } catch (e) {
        ok = false;
        note(false, `failed on ${type} ${d.name}: ${(e as Error).message}`);
      }
    }
    ctx.update.end(ok);
  }

  // secrets and user groups (groups name resources, so they come after them)
  const vops = all ? plan.varOps : [];
  if (vops.length) {
    ctx.update.stage('Secrets', `${vops.length} to apply`);
    let ok = true;
    for (const o of vops) {
      if (await cancelled()) break;
      const v = o.v;
      const label = `${secretKey(v.path, v.name)}${v.env ? ` in ${v.env}` : ''}${v.scope ? ` for ${v.scope}` : ''}`;
      try {
        const env = findEnv(v.env || 'base');
        if (!env) throw new Error(`there is no environment ${v.env}`);
        // the server or swarm may have been made by this run: found now, by name
        const t = v.scope ? scopeTarget(v.scope) : undefined;
        if (v.scope && !t) throw new Error(`there is no ${v.scope.replace(':', ' named ')}`);
        const was = findSecret(v.path, v.name);
        if (o.kind !== 'Delete' && was && was.is_secret !== v.is_secret) {
          // a secret made plain is readable by everyone: once a secrets password is set, only a run by
          // someone who sees secrets now may do it (otherwise it stays a secret)
          if (was.is_secret && !seesSecrets(ctx.user)) {
            note(
              false,
              `${label} stays a secret: making a secret plain needs the secrets password (unlock secrets, then run the blueprint again)`,
            );
            ok = false;
            continue;
          }
          setSecretKind(was, v.is_secret);
        }
        const r = submitChange({
          env,
          items: [
            {
              path: v.path,
              name: v.name,
              ...(t ? { target: t } : {}),
              ...(o.kind === 'Delete' ? { remove: true } : { value: v.value, is_secret: v.is_secret, description: v.description }),
            },
          ],
          user: ctx.user,
          source: 'sync',
        });
        const sec = findSecret(v.path, v.name);
        // the last value of a name removed: the name goes with it
        if (o.kind === 'Delete' && sec && r.status === 'applied' && !currentVersions(sec.id).length) markDeleted(sec);
        if (o.kind !== 'Delete' && sec && !v.scope && !v.env && sec.description !== v.description)
          updateSecretMeta(sec, { description: v.description });
        // a protected environment's values wait for whoever applies them, a sync's like anyone's
        note(
          true,
          r.status === 'pending'
            ? `${label}: the change waits (the environment is protected)`
            : `${o.kind === 'Delete' ? 'removed' : o.kind === 'Create' ? 'set' : 'updated'} ${label}`,
        );
      } catch (e) {
        ok = false;
        note(false, `failed on ${label}: ${(e as Error).message}`);
      }
    }
    ctx.update.end(ok);
  }
  const gops = all ? plan.groupOps : [];
  if (gops.length) {
    ctx.update.stage('User groups', `${gops.length} to apply`);
    let ok = true;
    for (const o of gops) {
      if (await cancelled()) break;
      try {
        if (o.kind === 'Delete') {
          refuseWhilePolicyNames({ id: String(o.id), name: o.name });
          refuseWhileOnlyApprovers({ id: String(o.id), name: o.name });
          core.db.tx(() => {
            core.db.run('DELETE FROM user_groups WHERE id = ?', o.id);
            core.db.run("DELETE FROM permissions WHERE user_type = 'UserGroup' AND user_id = ?", o.id);
          });
          note(true, `deleted user group ${o.name}`);
          continue;
        }
        const g = o.g;
        const users = g.users
          .map(
            (u) =>
              core.db.get<{ id: string }>('SELECT id FROM users WHERE username = ? OR id = ? ORDER BY (id = ?) DESC LIMIT 1', u, u, u)?.id,
          )
          .filter((x): x is string => !!x);
        const missing = g.users.filter((u) => !hasAccount(u));
        const data = JSON.stringify({ everyone: g.everyone, users, all: g.all, updated_at: now() });
        const id = o.kind === 'Update' && o.id ? o.id : newId();
        core.db.tx(() => {
          if (o.kind === 'Create') core.db.run('INSERT INTO user_groups (id, name, data) VALUES (?, ?, ?)', id, g.name, data);
          else core.db.run('UPDATE user_groups SET data = ? WHERE id = ?', data, id);
          core.db.run("DELETE FROM permissions WHERE user_type = 'UserGroup' AND user_id = ?", id);
          for (const p of g.permissions) {
            const rid = RESOURCE_TYPES.includes(p.target.type as ResourceType)
              ? idOf(p.target.type as ResourceType, p.target.id)
              : p.target.id;
            core.db.run(
              'INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
              newId(),
              'UserGroup',
              id,
              p.target.type,
              rid,
              p.level,
              JSON.stringify(p.specific),
            );
          }
        });
        note(
          true,
          `${o.kind === 'Create' ? 'created' : 'updated'} user group ${g.name}${missing.length ? ` (no such users: ${missing.join(', ')})` : ''}`,
        );
      } catch (e) {
        ok = false;
        note(false, `failed on user group: ${(e as Error).message}`);
      }
    }
    ctx.update.end(ok);
  }

  if (plan.roleDocs && all && !ctx.signal.aborted) {
    ctx.update.stage('Roles', `${plan.group_changes.filter((d) => d.target.type === 'Role').length} to apply`);
    try {
      const done = applyRoleDocs(plan.roleDocs, { by: ctx.user.id, delete_others: sync.config.delete });
      for (const ch of done)
        note(
          true,
          `${ch.kind === 'Create' ? 'created' : ch.kind === 'Update' ? 'updated' : 'deleted'} role ${ch.name}${ch.missing.length ? ` (not there, left out: ${ch.missing.join(', ')})` : ''}`,
        );
      ctx.update.end(true);
    } catch (e) {
      note(false, `failed on roles: ${(e as Error).message}`);
      ctx.update.end(false);
    }
  }

  const deletes = plan.ops.filter((o): o is Extract<Op, { kind: 'Delete' }> => o.kind === 'Delete' && pick(o.type, o.name));
  if (deletes.length) {
    ctx.update.stage('Deletes', `${deletes.length} to delete`);
    let ok = true;
    for (const type of [...ORDER].reverse()) {
      for (const o of deletes.filter((x) => x.type === type)) {
        if (await cancelled()) break;
        try {
          await deleteResource(type, o.id, user);
          note(true, `deleted ${type} ${o.name}`);
        } catch (e) {
          ok = false;
          note(false, `failed to delete ${type} ${o.name}: ${(e as Error).message}`);
        }
      }
    }
    ctx.update.end(ok);
  }

  // deploys, in rounds: each waits for what it is declared to come after
  const deploys = plan.deploys.filter((d) => pick(d.type, d.name));
  if (!all) {
    const picked = plan.ops.filter((o) => (o.kind === 'Delete' ? pick(o.type, o.name) : pick(o.decl.type, o.decl.name))).length;
    const roles = plan.group_changes.filter((d) => d.target.type === 'Role').length;
    const count = (n: number, one: string) => (n ? [`${n} ${one}${n === 1 ? '' : 's'}`] : []);
    const left = [
      ...count(plan.ops.length - picked, 'resource change'),
      ...count(plan.varOps.length, 'secret change'),
      ...count(plan.groupOps.length, 'user group change'),
      ...count(plan.roleDocs ? roles : 0, 'role change'),
      ...count(plan.deploys.length - deploys.length, 'deploy'),
    ];
    const t = now();
    if (left.length)
      ctx.update.push({
        stage: 'Left out',
        command: '',
        stdout: `This run was asked for ${[only?.type, only?.names?.join(', ')].filter(Boolean).join(' ')} only. Left out: ${left.join(', ')}.`,
        stderr: '',
        success: true,
        start_ts: t,
        end_ts: t,
      });
  }
  if (deploys.length && !ctx.signal.aborted) {
    ctx.update.stage('Deploy', `${deploys.length} to deploy`);
    const names = new Set(deploys.map((d) => d.name));
    const done = new Map<string, boolean>();
    let round = 0;
    let ok = true;
    while (done.size < deploys.length && !ctx.signal.aborted) {
      round++;
      const ready = deploys.filter((d) => !done.has(d.name) && d.after.filter((a) => names.has(a)).every((a) => done.has(a)));
      if (!ready.length) {
        const stuck = deploys.filter((d) => !done.has(d.name)).map((d) => d.name);
        note(false, `These wait on each other and were not deployed: ${stuck.join(', ')}`);
        ok = false;
        break;
      }
      const results = await Promise.all(
        ready.map(async (d) => {
          const blocked = d.after.filter((a) => names.has(a) && done.get(a) === false);
          if (blocked.length) {
            note(false, `skipped ${d.type.toLowerCase()} ${d.name}: ${blocked.join(', ')} did not deploy`);
            return [d.name, false] as const;
          }
          try {
            const started = startExecution('DeployApp', { app: d.name }, { user: ctx.user, parent: ctx.update.id });
            const u = await started.done;
            note(
              u.success,
              `${u.success ? 'deployed' : 'failed to deploy'} ${d.type.toLowerCase()} ${d.name} in round ${round} (${d.reason}; update ${u.id})`,
            );
            return [d.name, u.success] as const;
          } catch (e) {
            note(false, `could not deploy ${d.type.toLowerCase()} ${d.name}: ${(e as Error).message}`);
            return [d.name, false] as const;
          }
        }),
      );
      for (const [n, s] of results) {
        done.set(n, s);
        if (!s) ok = false;
      }
    }
    ctx.update.end(ok);
  }
  return failures;
}

// =================================================================== commit
/**
 * The files rewritten to say what Core holds now. Each resource, variable and group is edited in the file that
 * declares it (comments, order and anchors kept; editYamlDocument), a new one goes to `<plural>/<name>.yaml` beside
 * the sync's first path (or at the end of the sync's one file), and one that no longer exists leaves its file (a file
 * left with nothing in it is removed). Secrets never go into the files: config secrets are written as ******** (which
 * keep the stored value) and a secret variable's value is left out (which keeps the stored one).
 */
function commitPlan(o: {
  files: FileContents[];
  docs: ExportDoc[];
  /** where new files go, relative to the files' paths ('' for the top); a single file when it ends in .yaml */
  target: string;
  /** may a declared document that is not among `docs` be removed (a kind this sync manages, its tags matching) */
  removable: (kind: DocKind, doc: Obj) => boolean;
  /** how a declared document stands to what Vigil and the files last agreed on; undefined: that is not known */
  moved: (key: string, value: Obj) => boolean | undefined;
  /** what is not in the files as they were read, and may be declared where Vigil cannot read it: why, by its key */
  hidden: Map<string, SyncProblem>;
  /** was a document taken out of the files, and that not applied yet */
  takenOut: (key: string) => boolean;
  /** what the plan of these files would change, by its key (undefined: they give no plan) */
  differs?: Set<string>;
  /** files that were not read in full, by path: nothing new is put into one */
  unread: Map<string, SyncProblem>;
}): { write: FileContents[]; remove: string[]; left: string[]; unsure: string[]; noRoom: string[]; mayStand: string[] } {
  const text = new Map(o.files.map((f) => [f.path, f.contents]));
  const placed = new Map<string, { file: string; index: number; value: Obj; config?: Obj }>();
  for (const f of o.files) {
    for (const d of documentsOf(f.contents)) {
      if (!d.kind || !d.name || !d.key) continue;
      if (!placed.has(d.key)) placed.set(d.key, { file: f.path, index: d.index, value: d.value ?? {}, config: d.config });
    }
  }
  const touched = new Set<string>();
  const wanted = new Set<string>();
  const appends = new Map<string, string[]>();
  const edits = new Map<string, DocumentEdit[]>();
  /** changed in the files and not applied: left as they are; written over without knowing what they said before; not put anywhere */
  const [left, unsure, noRoom, mayStand]: [string[], string[], string[], string[]] = [[], [], [], []];
  const readings = new Map<string, (edit: DocumentEdit) => boolean>();
  const says = (file: string) => readings.get(file) ?? readings.set(file, saysAlready(text.get(file)!)).get(file)!;
  const isJson = (path: string) => /\.json$/i.test(path);
  const edited = (file: string, xs: DocumentEdit[]) => {
    const cur = text.get(file)!;
    try {
      // (YAML in a file named .json stays the YAML it is)
      const json = isJson(file) && /^\ufeff?\s*\{/.test(cur) && parseYamlDocs(cur).docs.length === 1;
      return json ? editJsonDocument(cur, xs[0]!) : editYamlDocuments(cur, xs);
    } catch (e) {
      throw e instanceof EditRefused ? new HttpError(400, { code: 'err.sync.cannotWrite', params: { name: e.resource, file } }) : e;
    }
  };
  for (const d of o.docs) {
    wanted.add(d.key);
    const at = placed.get(d.key);
    if (at) {
      const config = d.doc.config as Obj | undefined;
      // a file that leaves an app's source to what it declares goes on doing so
      const unsaid =
        d.kind === 'App' && at.config && !('source' in at.config) && config?.source === inferAppSource({ ...config, source: undefined });
      const { source: _said, ...rest } = config ?? {};
      // whether and after what a file deploys its app is the file's alone: Vigil holds neither
      const own: Obj =
        d.kind === 'App' ? Object.fromEntries(['deploy', 'after'].flatMap((k) => (k in at.value ? [[k, at.value[k]]] : []))) : {};
      // a name in a group that has no account yet is the file's too: it is reserved for who comes
      if (d.kind === 'UserGroup' && Array.isArray(at.value.users)) {
        const [said, held] = [at.value.users.map(String), (d.doc.users as string[] | undefined) ?? []];
        const users = [...said.filter((u) => held.includes(u) || !hasAccount(u)), ...held.filter((u) => !said.includes(u))];
        if (users.length) own.users = users;
      }
      const want = { ...d.doc, ...own, ...(unsaid ? { config: rest } : {}) };
      const edit = { index: at.index, want, defaults: d.defaults ? { config: d.defaults } : {} };
      const moved = o.moved(d.key, at.value);
      if (moved !== false && !says(at.file)(edit)) {
        (moved ? left : unsure).push(`${d.kind} ${d.name} (${at.file})`);
        if (moved) continue;
      }
      // JSON is written anew: only when there is something to say (a secret in it is taken out all the same)
      if (isJson(at.file) && o.differs && !o.differs.has(d.key) && !JSON.stringify(want).includes(MASK)) continue;
      (edits.get(at.file) ?? edits.set(at.file, []).get(at.file)!).push(edit);
      continue;
    }
    const hidden = o.hidden.get(d.key);
    if (hidden) {
      mayStand.push(`${d.kind} ${d.name} (${problemText(hidden)})`);
      continue;
    }
    if (o.takenOut(d.key)) {
      left.push(`${d.kind} ${d.name}`);
      continue;
    }
    const single = /\.(ya?ml|json)$/i.test(o.target);
    const path = single ? o.target : [o.target.replace(/(?<!\/)\/+$/, ''), fileFor(d.kind, d.name)].filter((x) => x && x !== '.').join('/');
    // JSON holds one document
    if (isJson(path)) {
      noRoom.push(`${d.kind} ${d.name}`);
      continue;
    }
    const full = o.unread.get(normalize(path));
    if (full) {
      mayStand.push(`${d.kind} ${d.name} (${problemText(full)})`);
      continue;
    }
    try {
      (appends.get(path) ?? appends.set(path, []).get(path)!).push(checkedDocument(d.doc));
    } catch (e) {
      throw e instanceof EditRefused ? new HttpError(400, { code: 'err.sync.cannotWrite', params: { name: d.name, file: path } }) : e;
    }
  }
  for (const [file, xs] of edits) {
    const before = text.get(file)!;
    const after = edited(file, xs);
    if (after === before) continue;
    text.set(file, after);
    touched.add(file);
  }
  // documents that say what no longer exists, last first so the indices stay
  const removals = [...placed.entries()].filter(([k]) => !wanted.has(k)).sort((a, b) => b[1].index - a[1].index);
  const remove: string[] = [];
  for (const [k, at] of removals) {
    const kind = k.split('\u0000')[0];
    const cur = text.get(at.file);
    if (cur === undefined) continue;
    const doc = parseYamlDocs(cur).docs[at.index]?.toJS() as Obj | undefined;
    if (!doc || !o.removable(kind as DocKind, doc)) continue;
    if (o.moved(k, at.value)) {
      left.push(`${kind} ${String(doc.name ?? '')} (${at.file})`);
      continue;
    }
    const next = removeYamlDocument(cur, at.index);
    touched.add(at.file);
    if (next === null) {
      text.delete(at.file);
      remove.push(at.file);
    } else text.set(at.file, next);
  }
  for (const [path, docs] of appends) {
    const cur = text.get(path);
    if (cur === undefined) text.set(path, yamlFile(docs, schemaUrl()));
    else
      text.set(
        path,
        docs.reduce((t, d) => appendYamlDocument(t, d), cur),
      );
    touched.add(path);
  }
  return {
    write: [...touched].filter((p) => text.has(p)).map((p) => ({ path: p, contents: text.get(p)! })),
    remove: remove.filter((p) => !text.has(p)),
    left,
    unsure,
    noRoom,
    mayStand,
  };
}

async function commitSync(sync: Resource<'Blueprint'>, user: User, log: UpdateLog) {
  const c = sync.config;
  const kind = sourceKind(c);
  const fresh = kind === 'ui' && !c.file_contents.trim();
  if (!c.managed && !fresh) throw new HttpError(400, { code: 'err.sync.turnOnManagedModeToCommit' });
  const docs = exportDocs(SYSTEM_USER, {
    secrets: false,
    manage_resources: c.manage_resources,
    tags: c.only_tags,
    include_secrets: c.include_secrets,
    manage_user_groups: c.manage_user_groups,
  });
  const fetched = await fetchSource(sync, kind === 'git');
  const reading = readDeclared(fetched.files, { walked: fetched.walked });
  const match = tagNames(c.only_tags);
  const managed = (k: DocKind) =>
    k === 'Secret' ? c.include_secrets : k === 'UserGroup' || k === 'Role' ? c.manage_user_groups : c.manage_resources;
  // what the export left out still exists when it is a resource whose tags this sync does not match: its document stays
  // what is in the files and was never in Vigil is someone's new work, not something deleted here: it stays, and is said
  const held = heldOf(sync.id);
  const news: string[] = [];
  const removable = (k: DocKind, doc: Obj) => {
    if (!managed(k)) return false;
    if (!held.has(identityOf(k, doc))) {
      if (!RESOURCE_TYPES.includes(k as ResourceType) || !findResource(k as ResourceType, String(doc.name ?? '')))
        news.push(`${k} ${String(doc.name ?? '')}`);
      return false;
    }
    if (k === 'Secret' || k === 'UserGroup' || k === 'Role') return true;
    if (findResource(k, String(doc.name ?? ''))) return false;
    const tags = Array.isArray(doc.tags) ? doc.tags.map(String) : [];
    if (!tagMatch(tags, match)) return false;
    return k !== 'Blueprint' || !String((doc.config as Obj | undefined)?.file_contents ?? '').trim();
  };
  const first = c.paths.find((p) => !/\.json$/i.test(p)) ?? c.paths[0] ?? '';
  const target = kind === 'ui' ? UI_FILE : first === '.' ? '' : first;
  const files = fetched.files.filter(
    (f) => f.path === UI_FILE || !fetched.walked.has(f.path) || documentsOf(f.contents).some((d) => d.kind),
  );
  const agreed = agreedOf(sync.id);
  const moved = (key: string, value: Obj) => (agreed[key] ? agreed[key] !== digest(value) : undefined);
  // what the files do not say, as far as they could be read: written new, but for what may be declared where they could
  // not be (it would be there twice once that is mended), and what somebody took out and nobody applied
  const places = placesOf(sync);
  const said = new Set(files.flatMap((f) => documentsOf(f.contents).flatMap((d) => (d.key ? [d.key] : []))));
  const missing = docs.filter((d) => !said.has(d.key));
  const unreadable = fetched.errors.filter((e) => !NOT_THERE.test(e.contents));
  const beside = await lookBeside(sync, fetched, missing, places);
  const hidden = new Map<string, SyncProblem>();
  // (another tool's file may name it, a template say: that is no declaration)
  const unread = reading.unread.map((u) => (u.ours ? u : { ...u, text: undefined }));
  for (const m of missing) {
    const at = places[m.key] ?? '';
    const e = unreadable.find(
      (x) => at && (normalize(at) === normalize(x.path) || x.path === '.' || normalize(at).startsWith(`${normalize(x.path)}/`)),
    );
    const why =
      mayStand(m, places, unread) ??
      beside[m.key] ??
      (e ? { level: 'error' as const, file: e.path, code: 'err.sync.notRead', params: { why: e.contents } } : undefined);
    if (why) hidden.set(m.key, why);
  }
  const under = inPaths(sync);
  const takenOut = (key: string) => c.delete && !fetched.errors.length && !!agreed[key] && !!places[key] && under(places[key]);
  const out = commitPlan({
    files,
    docs,
    target,
    removable,
    moved,
    hidden,
    takenOut,
    differs: files.some((f) => /\.json$/i.test(f.path)) ? planFiles(sync, fetched.files, fetched.walked).differs : undefined,
    unread: new Map(
      reading.unread.flatMap((u) => (u.problems[0]?.code === 'err.sync.emptyFile' ? [] : [[normalize(u.file), u.problems[0]!]])),
    ),
  });
  // what is written reads: a mistake that was not there before is not put into the files
  const placeless = (p: SyncProblem) => canon([p.file, p.code, { ...p.params, other: undefined }]);
  const known = new Set(reading.problems.map((p) => placeless(p)));
  const written = new Map(files.filter((f) => !out.remove.includes(f.path)).map((f) => [f.path, f]));
  for (const f of out.write) written.set(f.path, f);
  const broken = readDeclared([...written.values()]).problems.find(
    (p) =>
      p.level === 'error' &&
      out.write.some((f) => f.path === p.file) &&
      !p.code.startsWith('err.sync.noSuchResource') &&
      !known.has(placeless(p)),
  );
  if (broken) throw new HttpError(400, { code: 'err.sync.commitWouldBreak', params: { problem: problemText(broken) } });
  const shown = out.write.map((f) => `# ${f.path}\n${syncTextFor(f.contents, NO_GRANTS)}`).join('\n');
  log.push({
    stage: 'Resources',
    command: '',
    stdout:
      [shown, ...out.remove.map((p) => `# ${p}: removed`)].filter(Boolean).join('\n') ||
      (out.left.length || out.noRoom.length || out.mayStand.length ? 'Nothing else to write.' : 'The files already say this.'),
    stderr: '',
    success: true,
    start_ts: now(),
    end_ts: now(),
  });
  const some = (names: string[]) => `${names.slice(0, 20).join(', ')}${names.length > 20 ? ` and ${names.length - 20} more` : ''}`;
  const say = (stage: string, stdout: string) =>
    log.push({ stage, command: '', stdout, stderr: '', success: true, start_ts: now(), end_ts: now() });
  if (news.length)
    say(
      'Not applied yet',
      `The files declare what Vigil never had, so it stays in them: ${some(news)}. Apply the blueprint to make it, or take it out of the files.`,
    );
  if (out.left.length)
    say(
      'Changed in the files',
      `Changed in the files and not applied yet, so left as the files say: ${some(out.left)}. What Vigil holds for it was not written. Apply the blueprint to take the files' version, or change the file to say what you want to keep.`,
    );
  if (out.unsure.length)
    say(
      'Written over',
      `The files and Vigil differed here since before Vigil kept track, so what the files said was replaced: ${some(out.unsure)}. If somebody changed the files, their version is in the file's history.`,
    );
  if (out.mayStand.length)
    say(
      'May be declared already',
      `Not written, because a file that cannot be read may declare it already: ${some(out.mayStand)}. Mend that file, or take it away, and commit again.`,
    );
  if (out.noRoom.length)
    say(
      'Not written',
      `A .json file holds one document, so there is no file for ${some(out.noRoom)}. Add a folder or a .yaml file to the blueprint's resource paths.`,
    );
  if (!out.write.length && !out.remove.length) {
    await refresh(sync.id, kind === 'git');
    return;
  }
  if (kind === 'ui') {
    await coreWrite(sync.id, () =>
      updateConfig('Blueprint', sync.id, { file_contents: out.write.find((f) => f.path === UI_FILE)?.contents ?? '' }, user),
    );
    log.push({
      stage: 'Write',
      command: '',
      stdout: 'Wrote the YAML into the blueprint.',
      stderr: '',
      success: true,
      start_ts: now(),
      end_ts: now(),
    });
  } else if (kind === 'host') {
    const base = hostBase(sync);
    for (const f of out.write) {
      const file = isAbsolute(f.path) ? f.path : join(base, f.path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, f.contents);
    }
    for (const p of out.remove) rmSync(isAbsolute(p) ? p : join(base, p), { force: true });
    log.push({
      stage: 'Write',
      command: base,
      stdout: [...out.write.map((f) => `Wrote ${f.path}`), ...out.remove.map((p) => `Removed ${p}`)].join('\n'),
      stderr: '',
      success: true,
      start_ts: now(),
      end_ts: now(),
    });
  } else {
    const mark = log.mark();
    const r = await agent(localServerId()).call(
      'git.commit',
      {
        dir: agentDir(sync),
        git: gitOf(sync),
        message: `[Vigil] ${user.username}: Commit resource sync ${sync.name}`,
        files: out.write,
        ...(out.remove.length ? { remove: out.remove } : {}),
      },
      { onEvent: log.onStream, timeout: 180_000 },
    );
    log.settle(mark, r.logs);
    if (r.hash) log.update.commit_hash = r.hash;
    if (r.logs.some((l) => !l.success)) throw new Error('The commit did not go through');
  }
  await refresh(sync.id, true);
}

// =================================================================== a plan of files someone sends
const MAX_PLAN_FILES = 500;
const MAX_PLAN_BYTES = 4 * 1024 * 1024;
/**
 * What applying these files to a sync would change, against Core now, with the sync's own settings: never applied.
 * The reader sees what the sync's Pending shows them: a change to something they cannot read shows its name only.
 */
function planForReader(sync: Resource<'Blueprint'>, files: FileContents[], user: User) {
  const r = planFiles(sync, files, new Set());
  const readable = (d: SyncDiff) => {
    const t = d.target as { type: string; id: string };
    if (t.type === 'Secret') {
      if (user.admin || user.super_admin) return true;
      // the key is env:/path/name@target: a plain value its reader may read in that environment (and on that server)
      const m = /^([^:]*):(.*?)(?:@(.*))?$/.exec(t.id);
      if (!m) return false;
      const [, envSlug, key, scope] = m;
      const slash = key.lastIndexOf('/');
      const path = slash <= 0 ? '/' : key.slice(0, slash);
      const s = findSecret(path, key.slice(slash + 1));
      if (!s || s.is_secret) return false;
      const env = findEnv(envSlug);
      const target = scope ? scopeTarget(scope) : undefined;
      return !!env && canSecret(user, env, key, 'View') && (!scope || (!!target && can(user, target, 'View')));
    }
    if (t.type === 'UserGroup' || t.type === 'Role') return !!user.admin;
    return !t.id || can(user, { type: t.type as ResourceType, id: t.id }, 'View');
  };
  const scrub = (ds: SyncDiff[]) =>
    ds.map((d) =>
      readable(d) ? d : { ...d, log: '', current: undefined, proposed: d.kind === 'Delete' ? undefined : d.proposed, changes: undefined },
    );
  const p = r.plan;
  return {
    blueprint: sync.name,
    ok: !r.error,
    problems: r.problems.map((x) => ({ ...x, text: problemText(x) })),
    resource_changes: scrub(p?.resource_changes ?? []),
    secret_changes: scrub(p?.secret_changes ?? []),
    group_changes: user.admin
      ? (p?.group_changes ?? [])
      : (p?.group_changes ?? []).map((d) => ({ ...d, log: '', current: undefined, proposed: undefined })),
    deploys: p?.deploys ?? [],
    unmanaged: p?.unmanaged ?? {},
    changes: p ? p.resource_changes.length + p.secret_changes.length + p.group_changes.length + p.deploys.length : 0,
  };
}

// =================================================================== register
export function registerSync() {
  // Activity record each resource's declaration before and after a change, written as this module writes it
  setYamlWriter(resourceYamlForUpdate);
  setSyncTextMasker(syncTextFor);
  // a sync declares resources as the platform: making one, changing it and renaming it are for admins only, checked
  // before anything is stored (Manage on one is not a way in)
  onSave('Blueprint', (_next, prev, user) => {
    if (isAdmin(user)) return;
    throw new HttpError(403, {
      code: prev ? 'err.automation.onlyAdminsCanChangeType' : 'err.automation.onlyAdminsCanCreateType',
      params: { type: 'Blueprint' },
    });
  });
  // its own folder on Core's host carries its name: renamed, the folder goes with it (never over one that is there)
  onSave('Blueprint', (next, prev) => {
    if (!prev || next.name === prev.name || sourceKind(prev.config) !== 'host') return;
    const [from, to] = [hostBase(prev), hostBase({ ...prev, name: next.name })];
    if (from !== to && existsSync(from) && !existsSync(to)) renameSync(from, to);
  });
  // a sync's text holding secrets is shown masked to an admin without a reveal grant; saved back as shown
  // it would write ******** over them for good. Sent back unchanged it keeps the text as it is; changed, it needs the
  // secrets password first (the text itself is then shown)
  onSave('Blueprint', (next, prev, user) => {
    const before = prev?.config.file_contents ?? '';
    if (!prev || !before || seesSecrets(user) || coreWrites.has(prev.id)) return;
    const shown = syncTextFor(before, user);
    if (shown === before) return;
    const now = next.config.file_contents ?? '';
    if (now === shown) {
      (next.config as { file_contents: string }).file_contents = before;
      return;
    }
    if (now !== before) throw new HttpError(403, { code: 'err.sync.thisSyncSFilesHoldSecrets' });
  });
  defineResourceType('Blueprint', {
    state: (r) => {
      if (busyFor(r).applying) return 'Applying';
      const i = r.info as BlueprintInfo;
      if (sourceKind(r.config) === 'ui' && !String(r.config.file_contents ?? '').trim()) return 'Unknown';
      if (i.plan_error) return 'Failed';
      if (planCount(i) > 0) return 'Pending';
      const last = core.db.get<{ success: number }>(
        "SELECT success FROM runs WHERE target_type = 'Blueprint' AND target_id = ? AND operation = 'ApplyBlueprint' AND status = 'Complete' ORDER BY start_ts DESC LIMIT 1",
        r.id,
      );
      return last && !last.success ? 'Failed' : 'Ok';
    },
    listInfo: (r) => {
      const i = r.info as BlueprintInfo;
      const all = [...(i.resource_changes ?? []), ...(i.secret_changes ?? []), ...(i.group_changes ?? [])];
      return {
        source: sourceKind(r.config),
        repo: r.config.repo || undefined,
        branch: r.config.branch,
        managed: r.config.managed,
        last_synced_at: i.last_synced_at,
        last_applied_commit: i.last_applied_commit,
        pending: all.length,
        creates: all.filter((d) => d.kind === 'Create').length,
        updates: all.filter((d) => d.kind === 'Update').length,
        deletes: all.filter((d) => d.kind === 'Delete').length,
        to_deploy: i.pending_deploy?.to_deploy ?? 0,
        plan_error: i.plan_error ? i.plan_error.split('\n')[0].slice(0, 200) : undefined,
      };
    },
  });

  // ---------------------------------------------------------------- reads
  read(
    'ExportAllResources',
    (p: ExportOptions & { layout?: 'one' | 'files' }, ctx: ApiContext) => {
      // everything this person may read leaves Vigil as files: said in the audit log, and said twice when its config
      // secrets are as typed (a secret's value is never written into a file)
      const secrets = seesSecrets(ctx.user);
      audit({ action: 'export.resources', actor: ctx.user, details: { operation: 'ExportAllResources', with_secrets: secrets } });
      if (secrets) audit({ action: 'secret.exported', actor: ctx.user, details: { operation: 'ExportAllResources', with_secrets: true } });
      return exportFiles(exportDocs(ctx.user, { ...p, secrets }), p.layout === 'files' ? 'files' : 'one');
    },
    {
      summary:
        'Every resource you can read as blueprint YAML (one document each), with secrets (their values only when plain), user groups and roles when asked: as one file, or with layout "files" one file per resource.',
    },
  );
  read(
    'ExportResources',
    (p: { targets?: ResourceTarget[]; user_groups?: string[]; include_secrets?: boolean }, ctx) => {
      const docs: string[] = [];
      const targets = p.targets ?? [];
      const secrets = seesSecrets(ctx.user);
      for (const type of ORDER) {
        for (const t of targets.filter((x) => x.type === type)) {
          const r = findResource(type, t.id);
          if (!r) continue;
          require_(ctx.user, { type, id: r.id }, 'View');
          docs.push(declToYaml(declOf(r, { secrets })));
        }
      }
      if ((p.user_groups ?? []).length) {
        requireAdmin(ctx.user);
        for (const g of currentGroups().filter((x) => p.user_groups!.includes(x.name) || p.user_groups!.includes(x.id)))
          docs.push(groupToYaml(g));
      }
      if (p.include_secrets) {
        // the secrets these resources use (a secret's value is never written)
        const text = docs.join('\n');
        const named = new Set(referencedVariables(text));
        const used = currentVariables().filter(
          (v) => (named.has(v.name) || named.has(secretKey(v.path, v.name))) && varListed(v, ctx.user),
        );
        for (const v of used) docs.push(yamlDocument(secretDoc(v)));
      }
      audit({
        action: 'export.resources',
        actor: ctx.user,
        details: { operation: 'ExportResources', count: targets.length, with_secrets: secrets },
      });
      if (secrets && docs.length)
        audit({
          action: 'secret.exported',
          actor: ctx.user,
          details: { operation: 'ExportResources', count: targets.length, with_secrets: true },
        });
      return { yaml: yamlFile(docs, schemaUrl()) };
    },
    {
      summary: 'The resources named, as blueprint YAML (one document each), with the secrets they use when asked (values only when plain).',
    },
  );
  /** the files a blueprint reads right now (UI, host or the last git fetch), file by file */
  read('GetBlueprintFiles', async (p: { blueprint: string }, ctx) => {
    const s = getResource('Blueprint', p.blueprint);
    require_(ctx.user, { type: 'Blueprint', id: s.id }, 'View');
    const f = await fetchSource(s, false).catch(
      (e) => ({ files: [], errors: [{ path: '', contents: (e as Error).message }], walked: new Set<string>(), logs: [] }) as Fetched,
    );
    // a walked file that declares nothing (a compose file beside the sync's) is not one of the sync's; one with a
    // mistake in it is, and one that declared something when it was last read
    const broken = new Set(readDeclared(f.files, { walked: f.walked }).unread.flatMap((u) => (u.ours ? [u.file] : [])));
    const places = new Set(Object.values(placesOf(s)));
    const files = f.files.filter(
      (x) => !f.walked.has(x.path) || broken.has(x.path) || places.has(x.path) || documentsOf(x.contents).some((d) => d.kind),
    );
    return {
      source: sourceKind(s.config),
      files: files.map((x) => ({ ...x, contents: syncTextFor(x.contents, ctx.user) })),
      errors: f.errors,
      base: sourceKind(s.config) === 'host' ? hostBase(s) : undefined,
    };
  });
  read(
    'PlanBlueprintFiles',
    (p: { blueprint: string; files: { path: string; contents: string }[] }, ctx) => {
      const s = getResource('Blueprint', p.blueprint);
      require_(ctx.user, { type: 'Blueprint', id: s.id }, 'View');
      const files = Array.isArray(p.files) ? p.files : [];
      if (files.length > MAX_PLAN_FILES || files.reduce((n, f) => n + String(f?.contents ?? '').length, 0) > MAX_PLAN_BYTES)
        throw new HttpError(413, { code: 'err.sync.tooManyFiles', params: { max: MAX_PLAN_FILES } });
      const clean = files
        .filter((f) => f && typeof f.path === 'string' && typeof f.contents === 'string')
        .map((f) => ({ path: f.path.slice(0, 512), contents: f.contents }));
      return planForReader(s, clean, ctx.user);
    },
    {
      summary:
        "What applying these files to a blueprint would change, against Core now and with the blueprint's settings; never applies anything. Needs View on the blueprint.",
      params: { sync: 'string', files: '{ path, contents }[]' },
    },
  );

  // ---------------------------------------------------------------- writes
  write('RefreshBlueprintPlan', async (p: { blueprint: string }, ctx) => {
    const s = getResource('Blueprint', p.blueprint);
    require_(ctx.user, { type: 'Blueprint', id: s.id }, 'Operate');
    await refresh(s.id, true);
    // as every read returns it: webhook secret masked, a scoped value only for those who can read its server
    return sanitize(getResource('Blueprint', s.id), ctx.user);
  });
  write('WriteBlueprintFile', async (p: { blueprint: string; paths?: string; file_path?: string; contents: string }, ctx) => {
    const s = getResource('Blueprint', p.blueprint);
    require_(ctx.user, { type: 'Blueprint', id: s.id }, 'Manage');
    // writing a sync's files or committing it changes what it declares: admins only, like editing it
    requireAdmin(ctx.user);
    const kind = sourceKind(s.config);
    const log = new UpdateLog('WriteSyncContents', { type: 'Blueprint', id: s.id }, ctx.user);
    try {
      if (kind === 'ui') {
        await updateConfig('Blueprint', s.id, { file_contents: p.contents ?? '' }, ctx.user);
        log.push({ stage: 'Write', command: '', stdout: 'Saved the YAML.', stderr: '', success: true, start_ts: now(), end_ts: now() });
      } else {
        const rel = [p.paths, p.file_path].filter((x) => x && x !== '.').join('/');
        if (!rel) throw new HttpError(400, { code: 'err.sync.sayWhichFileToWrite' });
        if (kind === 'host') {
          const base = hostBase(s);
          const file = isAbsolute(rel) ? resolvePath(rel) : resolvePath(base, rel);
          // only inside what the sync reads: its folders, its files, or its own folder under Core's data
          const roots = [base, ...s.config.paths.map((x) => (isAbsolute(x) ? resolvePath(x) : resolvePath(base, x)))];
          if (!roots.some((r) => file === r || file.startsWith(r.endsWith('/') ? r : `${r}/`)))
            throw new HttpError(403, { code: 'err.sync.fileIsOutsideThisSyncS', params: { file } });
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, p.contents ?? '');
          log.push({ stage: 'Write', command: file, stdout: `Wrote ${file}`, stderr: '', success: true, start_ts: now(), end_ts: now() });
        } else {
          const mark = log.mark();
          const r = await agent(localServerId()).call(
            'git.commit',
            {
              dir: agentDir(s),
              git: gitOf(s),
              message: `[Vigil] ${ctx.user.username}: Commit ${rel}`,
              files: [{ path: rel, contents: p.contents ?? '' }],
            },
            { onEvent: log.onStream, timeout: 180_000 },
          );
          log.settle(mark, r.logs);
          if (r.hash) log.update.commit_hash = r.hash;
        }
      }
      await refresh(s.id, kind === 'git');
      return log.finish();
    } catch (e) {
      return log.fail(e);
    }
  });
  // ---------------------------------------------------------------- executions
  // `ref` (a tag, a branch a webhook trigger matched, or a commit `vigil apply --ref` names) reads the files at that
  // ref instead of the branch's head
  execute('ApplyBlueprint', async (p: { blueprint: string; resource_type?: ResourceType; resources?: string[]; ref?: DeployRef }, ctx) => {
    const s = getResource('Blueprint', p.blueprint);
    const ref = sourceKind(s.config) === 'git' ? checkRef(p.ref) : undefined;
    sayRef(ctx.update, ref, 'Applying');
    ctx.update.stage('Read the files', sourceKind(s.config));
    const r = await compute(s, true, ctx.signal, ref);
    if (r.fetched?.logs.length)
      for (const l of r.fetched.logs) ctx.update.out(`${l.stage}: ${(l.stdout || l.stderr).trim().split('\n').pop() ?? ''}`);
    if (r.error || !r.plan) {
      ctx.update.err(r.error ?? 'Nothing to read');
      ctx.update.end(false);
      // a run at another ref does not replace what the branch's head says
      if (!ref) store(s, r);
      throw new Error(r.error ?? 'Nothing to read');
    }
    const plan = r.plan;
    const unread = r.fetched?.errors ?? [];
    for (const e of unread) ctx.update.err(`${e.path}: ${e.contents}`);
    if (unread.length && s.config.delete)
      ctx.update.err('Not every path could be read, so nothing is deleted: what is missing may be declared there.');
    ctx.update.out(
      `${r.fetched?.files.length ?? 0} file${r.fetched?.files.length === 1 ? '' : 's'}${r.fetched?.hash ? ` at ${r.fetched.hash.slice(0, 8)}` : ''}: ${plan.resource_changes.length} resource changes, ${plan.secret_changes.length} secret changes, ${plan.group_changes.length} user group changes, ${plan.deploys.length} to deploy`,
    );
    for (const w of plan.problems) ctx.update.err(`warning: ${problemText(w)}`);
    ctx.update.end(!unread.length);
    const n = plan.ops.length + plan.varOps.length + plan.groupOps.length + (plan.roleDocs ? 1 : 0) + plan.deploys.length;
    if (!n)
      ctx.update.push({
        stage: 'Nothing to do',
        command: '',
        stdout: plan.problems.some((x) => x.code === 'err.sync.deletesHeld')
          ? 'What could be read of the files already matches.'
          : 'Everything already matches the files.',
        stderr: '',
        success: true,
        start_ts: now(),
        end_ts: now(),
      });
    const failures = n ? await applyPlan(keepsAll(s, r.fetched), plan, ctx, { type: p.resource_type, names: p.resources }) : 0;
    const after = getResource('Blueprint', s.id);
    updateInfo('Blueprint', s.id, {
      last_synced_at: now(),
      last_applied_commit: r.fetched?.hash,
      last_applied_message: r.fetched?.message,
      // the plan made next is made of what was just applied (another ref's files are not the branch's)
      ...(!ref && r.fetched && sourceKind(s.config) === 'git' ? asFetched(r.fetched) : {}),
    } as Partial<SyncInfo>);
    if (r.fetched?.hash) ctx.update.update.commit_hash = r.fetched.hash;
    await refresh(after.id, false);
    if (failures) throw new Error(`${failures} change${failures === 1 ? '' : 's'} did not apply`);
    if (unread.length) throw new Error(`Applied what could be read; ${unread.map((e) => e.path).join(', ')} could not be`);
  });
  // writing a sync's files or committing it changes what it declares: admins only, like editing it, refused before a
  // run is recorded
  execute(
    'SaveToBlueprint',
    async (p: { blueprint: string }, ctx) => {
      await commitSync(getResource('Blueprint', p.blueprint), ctx.user, ctx.update);
    },
    {
      check: (p: { blueprint: string }, ctx) => {
        require_(ctx.user, { type: 'Blueprint', id: getResource('Blueprint', p.blueprint).id }, 'Manage');
        requireAdmin(ctx.user);
      },
    },
  );
}

export function startBlueprintRefresh() {
  // ---------------------------------------------------------------- keeping plans current
  bus.on((e) => {
    if (e.type === 'resource' && e.deleted && e.target.type === 'Blueprint')
      for (const key of [HELD(e.target.id), AGREED(e.target.id), PLACES(e.target.id)]) core.db.run('DELETE FROM kv WHERE key = ?', key);
    if (e.type !== 'resource' || e.info) return; // info writes (states, plans) never change a plan
    // refresh records its own plan_error
    if (e.target.type === 'Blueprint' && !e.deleted) void refresh(e.target.id, !!e.created).catch(() => {});
    refreshAllSoon();
  });
  const poll = () => {
    // refresh records its own plan_error
    for (const s of allResources('Blueprint')) void refresh(s.id, sourceKind(s.config) === 'git').catch(() => {});
  };
  setTimeout(() => refreshAllSoon(), 3000).unref();
  setInterval(poll, Math.max(60, core.config.resource_poll_interval_s) * 1000).unref();
}
