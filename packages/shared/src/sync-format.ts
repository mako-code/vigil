/**
 * A resource sync's files, read and written. The format is YAML: one document per resource with `kind`, `name` and
 * `config` (plus `description`, `template`, `tags`, `deploy`, `after`), usually one file each under `vigil/`, several
 * documents to a file allowed (`---`); a `.json` file is one document (JSON is YAML 1.2). Pure: Core reads a sync with
 * it, and the CLI validates files with it offline (`vigil validate`).
 *
 * Every problem names its file, line and column and is a coded message (`err.sync.*`, English and German in
 * i18n/core), so the app shows it in the reader's language and the CLI prints it as `file:line:col  words`.
 *
 * YAML's surprises are closed here, against the schema of what each value is: a string field keeps its text as written
 * (`tag: 1.10` stays "1.10", `sha: 5e12345` stays "5e12345"), a boolean is only true or false, a value that starts with
 * `*` (and a secret reference inside braces) gets its own message, YAML 1.2 is the only version (a `%YAML 1.1` line is ignored), top-level `x-` keys
 * are left out and anchors and merge keys (`<<: *base`) work inside a document, as in compose files.
 *
 * Two shorthands: an image app's `image` written as its reference, and `environment` written as a map.
 */
import {
  Document,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  parseAllDocuments,
  Scalar,
  YAMLMap,
  YAMLSeq,
  type Node,
  type Pair,
} from 'yaml';
import { RESOURCE_META, RESOURCE_TYPES, type ResourceType } from './common.ts';
import { CONFIG_SCHEMAS, inferAppSource, RoleConfigSchema, RoleDocSchema, SecretDeclSchema, stepKindOf } from './resources.ts';
import { secretKey } from './secret-paths.ts';
import { composeEnvLine, readComposeEnvLine } from './compose-env.ts';
import { EXECUTIONS, type ExecutionMeta } from './executions.ts';
import { coreText } from './i18n/core.ts';
import type { Locale } from './i18n/locales.ts';

type Obj = Record<string, unknown>;
type JS = Record<string, any>;
type Path = (string | number)[];
export interface SyncFile {
  path: string;
  contents: string;
}
interface Pos {
  line: number;
  col: number;
}
/** One thing wrong with a blueprint's files: where, and a coded message (English and German in i18n/core). */
export interface SyncProblem {
  level: 'error' | 'warning';
  file: string;
  line?: number;
  col?: number;
  code: string;
  params: Record<string, unknown>;
}
/** A file that was not read in full: text that did not parse, or something in it that declares nothing as it is. */
export interface Unread {
  file: string;
  problems: SyncProblem[];
  /** its text, when that did not parse or is no text: what it names may be declared there */
  text?: string;
  /** a declaration of Vigil's with a mistake in it, not a file of another tool */
  ours?: true;
}
/** A secret's value for one environment, server or swarm that is not there, or not named as one. */
export interface SkippedValue {
  file: string;
  line?: number;
  col?: number;
  path: string;
  name: string;
}
export type DocKind = ResourceType | 'Secret' | 'UserGroup' | 'Role';
export const DOC_KINDS: readonly DocKind[] = [...RESOURCE_TYPES, 'Secret', 'UserGroup', 'Role'];
/** what is not a resource: a secret's value, a group, a role */
const isResourceKind = (k: DocKind): k is ResourceType => k !== 'Secret' && k !== 'UserGroup' && k !== 'Role';

interface Placed {
  file: string;
  line: number;
  col: number;
  /** the document's index in its file */
  doc: number;
}
/** A resource as a file declares it: names stand in for ids, `config` in Vigil's own keys, parsed (defaults filled). */
interface ReadResource extends Placed {
  kind: ResourceType;
  name: string;
  description: string;
  template: boolean;
  tags: string[];
  deploy: boolean;
  after: string[];
  config: Obj;
  /** an app whose file names no `source`: the one in `config` is read off what it declares */
  source_inferred?: true;
}
/** One value of a secret (kind `Secret`): its name in its folder, for the base environment, one environment, or one server or swarm. */
interface ReadSecret extends Placed {
  name: string;
  /** its folder: `/` unless said */
  path: string;
  /** an environment's slug; '' is the base one */
  env: string;
  /** "server:<name>" or "swarm:<name>": its value there only (always a base value) */
  target?: string;
  /** undefined: not written (the stored value is kept; a file never needs to hold a secret) */
  value?: string;
  description: string;
  /** a secret unless it says `is_secret: false` */
  is_secret: boolean;
}
/** A role (kind `Role`): its config as the roles API reads it (RoleDocSchema). */
interface ReadRole extends Placed {
  name: string;
  role: { kind: 'Role'; name: string; config: Obj };
}
interface ReadGroup extends Placed {
  name: string;
  everyone: boolean;
  users: string[];
  all: Record<string, { level: string; specific: string[] }>;
  permissions: { target: { type: string; id: string }; level: string; specific: string[] }[];
}
export interface ReadResult {
  resources: ReadResource[];
  secrets: ReadSecret[];
  groups: ReadGroup[];
  roles: ReadRole[];
  problems: SyncProblem[];
  /**
   * Files that were not read in full, another tool's among them. In a walked folder they are no problem by themselves:
   * whoever takes something for left out asks whether one of them may declare it.
   */
  unread: Unread[];
  /** values left out because what they say of their place is not one: declared all the same */
  skipped: SkippedValue[];
  /** each file read and how many documents it declares */
  files: { path: string; declares: number }[];
}
export interface ReadOptions {
  /** unknown keys: an error (`vigil validate`) or a warning (the app's plan, so an old file never stops a fleet) */
  unknownKeys?: 'error' | 'warning';
  /**
   * What exists besides what the files declare (Core: every resource's name): a reference to neither is an error.
   * Without it (offline), a reference is checked against the kinds the files declare, as a warning.
   */
  known?: (type: ResourceType) => string[];
  /** files found by walking a folder: one that declares nothing (no `kind` anywhere: a compose file) is left out */
  walked?: (path: string) => boolean;
}

// ------------------------------------------------------------------ files
/** The files a blueprint reads when it walks a folder. */
export const isSyncFile = (name: string) => /\.(ya?ml|json)$/i.test(name);
/** Whether a file it leaves out may be one of them under a wrong name (`db.yaml.bak`, `db.yamll`, `db.txt`). */
export const maybeMisnamed = (name: string) => !isSyncFile(name) && /\.(ya?ml|json)[^a-z~]|\.(y[a-z]{1,4}|txt)$/i.test(name);
/** The line that tells an editor (the YAML extension, yaml-language-server) which schema a file follows. */
const schemaLine = (url: string) => `# yaml-language-server: $schema=${url.replace(/(?<!\/)\/+$/, '')}/schema/vigil.json`;
/** Where export and commit-back put a resource: `apps/shop.yaml`, `secrets.yaml`, `groups/developers.yaml`, `roles/deployers.yaml`. */
export function fileFor(kind: DocKind, name: string): string {
  const safe = name.replace(/[^\w.@-]+/g, '-').replace(/^\.+/, '') || 'unnamed';
  if (kind === 'Secret') return 'secrets.yaml';
  if (kind === 'UserGroup') return `groups/${safe}.yaml`;
  if (kind === 'Role') return `roles/${safe}.yaml`;
  return `${RESOURCE_META[kind].slug}/${safe}.yaml`;
}

// ------------------------------------------------------------------ the schema, navigated
const schemaCache = new Map<string, JS>();
/** A resource type's config as JSON Schema (from zod, the input side: defaults are optional). */
export function configJsonSchema(type: ResourceType): JS {
  let s = schemaCache.get(type);
  if (!s) {
    try {
      s = CONFIG_SCHEMAS[type].toJSONSchema({ io: 'input', unrepresentable: 'any', target: 'draft-7' });
      delete s.$schema;
    } catch {
      s = { type: 'object' };
    }
    schemaCache.set(type, s);
  }
  return s;
}
function branches(s: JS | undefined): JS[] {
  if (!s || typeof s !== 'object') return [];
  const alt = s.anyOf ?? s.oneOf;
  if (Array.isArray(alt)) return alt.flatMap(branches);
  return [s];
}
/** what a value may be here: string, number, boolean, object, array, null; null when anything goes */
function kindsOf(s: JS | undefined): Set<string> | null {
  const bs = branches(s);
  if (!bs.length) return null;
  const out = new Set<string>();
  for (const b of bs) {
    if (b.type) for (const t of [b.type].flat()) out.add(t === 'integer' ? 'number' : t);
    else if ('const' in b) out.add(b.const === null ? 'null' : typeof b.const);
    else if (Array.isArray(b.enum)) for (const e of b.enum) out.add(e === null ? 'null' : typeof e);
    else if (b.properties) out.add('object');
    else return null;
  }
  return out;
}
/** the schema of a key (or an item) under a schema; undefined when it has none */
function childSchema(s: JS | undefined, key: string | number): JS | undefined {
  const found: JS[] = [];
  for (const b of branches(s)) {
    if (typeof key === 'number' || b.type === 'array') {
      if (b.items && typeof b.items === 'object') found.push(b.items);
    } else if (b.properties && key in b.properties) found.push(b.properties[key]);
    else if (b.additionalProperties && typeof b.additionalProperties === 'object') found.push(b.additionalProperties);
  }
  return found.length === 0 ? undefined : found.length === 1 ? found[0] : { anyOf: found };
}
/** the keys a map may have here; null when any key is allowed (or the schema says nothing) */
function knownKeys(s: JS | undefined): string[] | null {
  const bs = branches(s).filter((b) => b.type === 'object' || b.properties);
  if (!bs.length) return null;
  const keys = new Set<string>();
  for (const b of bs) {
    if (!b.properties || b.additionalProperties) return null;
    for (const k of Object.keys(b.properties)) keys.add(k);
  }
  return [...keys];
}

/** The words a file writes for a config key that names another resource, mapped to Vigil's key (and back). */
const CONFIG_WORDS: Record<string, string> = { server: 'server_id', swarm: 'swarm_id', servers: 'server_ids' };
export const WRITTEN_NAME: Record<string, string> = Object.fromEntries(Object.entries(CONFIG_WORDS).map(([a, b]) => [b, a]));

/** The schema's key for a key as written at a path (a reference's word, an image app's service's `build`). */
function schemaKey(type: ResourceType | undefined, path: Path, key: string): string {
  if (path.length === 1 && path[0] === 'config' && key in CONFIG_WORDS) return CONFIG_WORDS[key];
  if (type === 'App' && path.length === 2 && path[1] === 'service' && key === 'build') return 'build_id';
  return key;
}
/** the written key for a schema key at a path (what a "did you mean" offers) */
function writtenKey(type: ResourceType | undefined, path: Path, key: string): string {
  if (path.length === 1 && path[0] === 'config' && key in WRITTEN_NAME) return WRITTEN_NAME[key];
  if (type === 'App' && path.length === 2 && path[1] === 'service' && key === 'build_id') return 'build';
  return key;
}
/** a version is written "1.2.3" where the schema has its parts */
const versionAt = (type: ResourceType | undefined, path: Path) =>
  path[0] === 'config' &&
  ((type === 'Build' && path[path.length - 1] === 'version') ||
    (type === 'App' && path[1] === 'service' && path[path.length - 1] === 'build_version'));

// ------------------------------------------------------------------ documents' own shapes
const str = { type: 'string' };
const bool = { type: 'boolean' };
const strings = { type: 'array', items: str };
function headSchema(type: ResourceType): JS {
  return {
    type: 'object',
    properties: {
      kind: str,
      name: str,
      description: str,
      template: bool,
      tags: strings,
      deploy: bool,
      after: strings,
      config: configJsonSchema(type),
    },
  };
}
const SECRET_SCHEMA: JS = {
  type: 'object',
  properties: { kind: str, name: str, path: str, env: str, target: str, is_secret: bool, description: str, value: str },
};
const roleConfig = (() => {
  try {
    const j = RoleConfigSchema.toJSONSchema({ io: 'input', unrepresentable: 'any', target: 'draft-7' });
    delete j.$schema;
    return j;
  } catch {
    return { type: 'object' };
  }
})();
export const ROLE_SCHEMA: JS = { type: 'object', properties: { kind: str, name: str, config: roleConfig } };
const LEVEL = { type: 'string', enum: ['None', 'View', 'Operate', 'Manage'] };
const GRANT = { anyOf: [LEVEL, { type: 'object', properties: { level: LEVEL, specific: strings } }] };
const GROUP_SCHEMA: JS = {
  type: 'object',
  properties: {
    kind: str,
    name: str,
    everyone: bool,
    users: strings,
    all: { type: 'object', properties: Object.fromEntries([...RESOURCE_TYPES, 'System'].map((t) => [t, GRANT])) },
    permissions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { target: { type: 'object', properties: { type: str, id: str } }, level: LEVEL, specific: strings },
      },
    },
  },
};

/** `App`, as written: the kinds are the API's type names. */
function kindOf(word: unknown): DocKind | undefined {
  return typeof word === 'string' && (DOC_KINDS as readonly string[]).includes(word) ? (word as DocKind) : undefined;
}

// ------------------------------------------------------------------ small helpers
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
/** the closest of some words to one written (a typo), when one is close */
function didYouMean(word: string, among: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const w of among) {
    const d = levenshtein(word.toLowerCase(), w.toLowerCase());
    if (d < bestD) [best, bestD] = [w, d];
  }
  const limit = word.length <= 4 ? 1 : word.length <= 8 ? 2 : 3;
  return best !== undefined && bestD <= limit ? best : undefined;
}
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const shown = (v: unknown) => (typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v)));
const listNames = (names: string[]) => (names.length > 8 ? `${names.slice(0, 8).join(', ')}, …` : names.join(', '));
const lastKey = (path: Path) => String([...path].reverse().find((x) => typeof x === 'string') ?? '');

/** `file:line:col  words` (or `file  words` without a position), in a language */
export function problemText(p: SyncProblem, locale: Locale = 'en'): string {
  const at = p.line ? `${p.file}:${p.line}:${p.col ?? 1}` : p.file;
  return `${at ? `${at}  ` : ''}${coreText(p.code, p.params, locale)}`;
}

// ------------------------------------------------------------------ parsing
type Ranged = Node & { range?: [number, number, number] };
/** YAML 1.2 only: a %YAML directive is read as a comment (the same length, so every position stays). */
const pin12 = (text: string) => text.replace(/^%YAML[^\n]*/gm, (m) => `#${m.slice(1)}`);

/** A YAML file's documents with a line counter (its text with any %YAML line made a comment). */
export function parseYamlDocs(text: string): { docs: Document[]; lc: LineCounter; text: string } {
  const src = pin12(text);
  const lc = new LineCounter();
  const docs = parseAllDocuments(src, {
    version: '1.2',
    merge: true,
    lineCounter: lc,
    keepSourceTokens: true,
    uniqueKeys: true,
    prettyErrors: false,
  } as never) as unknown;
  return { docs: (Array.isArray(docs) ? docs : [docs]) as Document[], lc, text: src };
}

// ------------------------------------------------------------------ positions
const keyOf = (path: Path) => path.map(String).join('\u0000');
/** Where a document's values are, by written path: a key's position and its value's. */
class Positions {
  key = new Map<string, Pos>();
  value = new Map<string, Pos>();
  doc: Pos = { line: 1, col: 1 };
  /** the nearest known position of a path (in Vigil's keys or the written ones), walking up to the document */
  at(path: Path, prefer: 'key' | 'value' = 'value', type?: ResourceType): Pos {
    for (let n = path.length; n > 0; n--) {
      const p = path
        .slice(0, n)
        .map((seg, i) => (typeof seg === 'string' ? writtenKey(type, ['config', ...path.slice(1, i)].slice(0, i), seg) : seg));
      for (const cand of [p, path.slice(0, n)]) {
        const k = keyOf(cand);
        const hit = prefer === 'key' ? (this.key.get(k) ?? this.value.get(k)) : (this.value.get(k) ?? this.key.get(k));
        if (hit) return hit;
      }
    }
    return this.doc;
  }
}

// ------------------------------------------------------------------ reading YAML against the schema
interface Walk {
  doc: Document;
  lc: LineCounter;
  pos: Positions;
  type?: ResourceType;
  text: string;
  problem: (path: Path, code: string, params: Record<string, unknown>) => void;
}
const ABSENT = Symbol('absent');
const posOf = (lc: LineCounter, offset: number): Pos => {
  const p = lc.linePos(offset);
  return { line: p.line, col: p.col };
};

/** A YAML node as a value, the schema deciding what a plain scalar is. */
function walk(w: Walk, node: unknown, schema: JS | undefined, path: Path, seen: Set<unknown> = new Set()): unknown {
  if (node === null || node === undefined) return ABSENT;
  if (isAlias(node)) {
    const target = node.resolve(w.doc);
    // `- *.example.org` reads as an alias in YAML: an anchor that is not there is said, never dropped quietly
    if (!target) {
      w.problem(path, 'err.sync.valueStartsWithStar', { key: lastKey(path) || 'value', text: `*${node.source}` });
      return ABSENT;
    }
    if (seen.has(target)) return ABSENT;
    return walk(w, target, schema, path, new Set([...seen, target]));
  }
  const n = node as Ranged;
  if (n.range && !w.pos.value.has(keyOf(path))) w.pos.value.set(keyOf(path), posOf(w.lc, n.range[0]));
  const kinds = kindsOf(schema);
  if (isScalar(n)) {
    const v = n.value;
    if (n.type === 'PLAIN') {
      const text = String(n.source ?? '');
      if (v === null) return text === '' || text === '~' || /^null$/i.test(text) ? ABSENT : v;
      // the text as written where the schema has text: 1.10, 0800, 5e12345, an all-digit commit
      if (kinds && kinds.has('string') && !kinds.has('number') && (typeof v === 'number' || typeof v === 'boolean')) return text;
      if (versionAt(w.type, path) && typeof v === 'number') return text;
      if (typeof v === 'number' && !Number.isFinite(v)) return text;
    }
    if (kinds && kinds.size === 1 && kinds.has('boolean') && typeof v !== 'boolean') {
      w.problem(path, 'err.sync.notBoolean', { key: lastKey(path), value: shown(n.type === 'PLAIN' ? n.source : v) });
      return ABSENT;
    }
    return v;
  }
  if (isSeq(n)) {
    const out: unknown[] = [];
    n.items.forEach((it, i) => {
      const v = walk(w, it, childSchema(schema, i), [...path, i], seen);
      if (v !== ABSENT) out.push(v);
    });
    return out;
  }
  if (isMap(n)) {
    // the shorthand: `environment` written as a map, where the schema has text (KEY=value lines, quoted where compose
    // would cut the value or take its own quotes off)
    if (kinds && kinds.has('string') && !kinds.has('object') && lastKey(path) === 'environment') {
      const lines: string[] = [];
      for (const it of n.items) {
        const k = isScalar(it.key) ? String(it.key.value) : '';
        let v = it.value as unknown;
        if (isAlias(v)) v = v.resolve(w.doc);
        if (v === null || v === undefined || (isScalar(v) && v.value === null)) lines.push(`${k}=`);
        else if (isScalar(v)) lines.push(composeEnvLine(k, v.type === 'PLAIN' ? String(v.source ?? v.value) : String(v.value)));
        else w.problem([...path, k], 'err.sync.wrongType', { key: k, expected: 'string', value: '…' });
      }
      return lines.length ? `${lines.join('\n')}\n` : '';
    }
    const out: Obj = {};
    const merged: Pair[] = [];
    for (const it of n.items) {
      if (!isPair(it)) continue;
      if (isMergeKey(it)) {
        const sources = isSeq(it.value) ? it.value.items : [it.value];
        for (const s of sources) {
          const m = isAlias(s) ? s.resolve(w.doc) : s;
          if (isMap(m)) merged.push(...(m.items as Pair[]));
          else w.problem(path, 'err.sync.mergeNeedsAMap', {});
        }
        continue;
      }
      const k = String(isScalar(it.key) ? it.key.value : it.key);
      if (path.length === 0 && k.startsWith('x-')) continue;
      const kr = (it.key as Ranged)?.range;
      if (kr) w.pos.key.set(keyOf([...path, k]), posOf(w.lc, kr[0]));
      const v = walk(w, it.value, childSchema(schema, schemaKey(w.type, path, k)), [...path, k], seen);
      if (v !== ABSENT) out[k] = v;
    }
    // merged keys: the map's own win, then the first source that has one
    for (const it of merged) {
      const k = String(isScalar(it.key) ? it.key.value : it.key);
      if (k in out || (path.length === 0 && k.startsWith('x-'))) continue;
      const v = walk(w, it.value, childSchema(schema, schemaKey(w.type, path, k)), [...path, k], seen);
      if (v !== ABSENT) out[k] = v;
    }
    return out;
  }
  return ABSENT;
}
const isMergeKey = (it: Pair) => isScalar(it.key) && (it.key.value === '<<' || (it.key as { source?: string }).source === '<<');

// ------------------------------------------------------------------ checking a document's keys
/** Keys the schema does not know, at any depth: each reported at its line, with the closest known key. */
function checkKeys(
  type: ResourceType | undefined,
  value: unknown,
  schema: JS | undefined,
  path: Path,
  where: string,
  report: (path: Path, code: string, params: Record<string, unknown>) => void,
  drop: (path: Path) => void,
) {
  if (Array.isArray(value)) {
    value.forEach((x, i) => checkKeys(type, x, childSchema(schema, i), [...path, i], where, report, drop));
    return;
  }
  if (!isObj(value)) return;
  const known = knownKeys(schema);
  for (const [k, v] of Object.entries(value)) {
    if (path.length === 0 && (k.startsWith('x-') || k === '$schema')) continue;
    // the shorthand: an app written as its image alone (prepConfig makes it an image app's service)
    if (type === 'App' && path.length === 1 && path[0] === 'config' && k === 'image') continue;
    const sk = schemaKey(type, path, k);
    // Vigil's own word for a reference (`server_id`) is not the file's (`server`): one word for each thing
    const internal = writtenKey(type, path, sk) !== k;
    if (known && (!known.includes(sk) || internal)) {
      const writable = known.map((x) => writtenKey(type, path, x));
      const suggest = internal ? writtenKey(type, path, sk) : didYouMean(k, writable);
      const at = path.filter((x) => typeof x === 'string' && x !== 'config').join('.');
      report([...path, k], suggest ? 'err.sync.unknownKeyMaybe' : 'err.sync.unknownKey', {
        key: k,
        where: at ? `${where} ${at}` : where,
        suggest: suggest ?? '',
      });
      drop([...path, k]);
      continue;
    }
    checkKeys(type, v, childSchema(schema, sk), [...path, k], where, report, drop);
  }
}
function deleteAt(o: unknown, path: Path) {
  let cur = o as Record<string | number, unknown>;
  for (const p of path.slice(0, -1)) {
    cur = cur?.[p] as Record<string | number, unknown>;
    if (!cur || typeof cur !== 'object') return;
  }
  if (cur && typeof cur === 'object') delete cur[path[path.length - 1]];
}

/**
 * A value without what its schema says by default, below the top (a stage's `enabled: true`, a check's `interval_s`):
 * what export writes and commit-back compares, so a file says only what differs.
 */
/** of a union's branches, the one a value's `kind` names (a workflow's step), when exactly one does */
function branchFor(s: JS | undefined, value: Obj): JS | undefined {
  const bs = branches(s);
  if (bs.length < 2 || typeof value.kind !== 'string') return s;
  const hit = bs.filter((b) => {
    const k = b.properties?.kind;
    return k && (k.const === value.kind || (Array.isArray(k.enum) && k.enum.includes(value.kind)));
  });
  return hit.length === 1 ? hit[0] : s;
}
export function withoutDefaults(value: unknown, schema: JS | undefined): unknown {
  if (Array.isArray(value)) return value.map((x, i) => withoutDefaults(x, childSchema(schema, i)));
  if (!isObj(value)) return value;
  schema = branchFor(schema, value);
  const out: Obj = {};
  for (const [k, v] of Object.entries(value)) {
    const cs = childSchema(schema, k);
    const bs = branches(cs);
    const own = cs && 'default' in cs ? cs.default : bs.length === 1 && 'default' in bs[0] ? bs[0].default : undefined;
    if (own !== undefined && canonical(own) === canonical(v)) continue;
    out[k] = withoutDefaults(v, cs);
  }
  return out;
}

// ------------------------------------------------------------------ a config into Vigil's keys
const vobj = (v: unknown) => {
  if (typeof v !== 'string') return v;
  const [major = 0, minor = 0, patch = 0] = v
    .replace(/^v/, '')
    .split('.')
    .map((n) => Number(n) || 0);
  return { major, minor, patch };
};
/**
 * A config as written into Vigil's keys, names still names: `server` → `server_id`, a version "1.2.3" → its parts, a
 * app's `image` written alone → an image app's service, its service's `build` → `build_id`.
 */
function prepConfig(type: ResourceType, raw: unknown): Obj {
  const c: Obj = isObj(raw) ? clone(raw) : {};
  for (const [from, to] of Object.entries(CONFIG_WORDS)) {
    if (from in c) {
      c[to] = c[from];
      delete c[from];
    }
  }
  if (type === 'Build' && 'version' in c) c.version = vobj(c.version);
  // a workflow's steps may leave `kind` out: their keys say it
  if (type === 'Workflow' && Array.isArray(c.steps)) {
    const kinded = (x: unknown): unknown => {
      if (!isObj(x)) return x;
      const k = stepKindOf(x);
      return { ...x, kind: k, ...(k === 'parallel' && Array.isArray(x.steps) ? { steps: x.steps.map(kinded) } : {}) };
    };
    c.steps = c.steps.map(kinded);
  }
  if (type === 'App') {
    // the shorthand: `image: nginx:1.27` is an image app of that image
    if (typeof c.image === 'string') {
      c.service = { ...(isObj(c.service) ? c.service : {}), image: c.image };
      c.source ??= 'image';
      delete c.image;
    }
    // no `source`: what it declares says it (a repository, an image, a folder), before the schema fills in its default
    c.source ??= inferAppSource(c);
    const svc = c.service;
    if (isObj(svc)) {
      if ('build' in svc) {
        svc.build_id = svc.build;
        delete svc.build;
      }
      if ('build_version' in svc) svc.build_version = vobj(svc.build_version);
    }
  }
  return c;
}

// ------------------------------------------------------------------ zod's issues in plain words
type Issue = {
  code: string;
  path: PropertyKey[];
  message: string;
  maximum?: unknown;
  minimum?: unknown;
  expected?: string;
  values?: unknown[];
  options?: unknown[];
  errors?: Issue[][];
};
function issueProblem(issue: Issue, input: unknown): { code: string; params: Record<string, unknown> } {
  const path = issue.path.filter((x): x is string | number => typeof x !== 'symbol');
  const key = lastKey(path) || 'config';
  let value: unknown = input;
  for (const p of path) value = isObj(value) || Array.isArray(value) ? (value as Record<string | number, unknown>)[p] : undefined;
  const you = value === undefined ? '' : shown(value);
  if (issue.code === 'too_big' && issue.maximum !== undefined)
    return { code: 'err.sync.tooBig', params: { key, max: String(issue.maximum), value: you } };
  if (issue.code === 'too_small' && issue.minimum !== undefined)
    return { code: 'err.sync.tooSmall', params: { key, min: String(issue.minimum), value: you } };
  if (issue.code === 'invalid_value' || issue.code === 'invalid_enum_value')
    return {
      code: 'err.sync.notOneOf',
      params: { key, options: (issue.values ?? issue.options ?? []).map(String).join(', '), value: you },
    };
  if (issue.code === 'invalid_type' && issue.expected) {
    if (value === undefined) return { code: 'err.sync.missing', params: { key } };
    // the type's code: both languages say it (err.sync.wrongType)
    return { code: 'err.sync.wrongType', params: { key, expected: issue.expected, value: you } };
  }
  return { code: 'err.sync.invalid', params: { key, message: issue.message.split('\n')[0] } };
}

/** A config parsed by its type's schema (defaults filled); problems at their paths (Vigil's keys). */
function parseConfig(
  type: ResourceType,
  prepared: Obj,
): { config?: Obj; issues: { path: Path; code: string; params: Record<string, unknown> }[] } {
  const schema = CONFIG_SCHEMAS[type];
  const r = schema.safeParse(prepared);
  if (r.success) return { config: r.data as Obj, issues: [] };
  return {
    issues: (r.error?.issues ?? []).map((i) => {
      // a union says which of its branches came closest: the first one's first issue is the plainest
      const inner = i.code === 'invalid_union' && i.errors?.[0]?.[0] ? { ...i.errors[0][0], path: [...i.path, ...i.errors[0][0].path] } : i;
      return { path: inner.path.filter((x): x is string | number => typeof x !== 'symbol'), ...issueProblem(inner, prepared) };
    }),
  };
}

// ------------------------------------------------------------------ references
/** Text a run fills in (`${{ inputs.X }}`, `${{ secrets.X }}`, `${{ steps.X }}`): what it names is decided then. */
const filledLater = (v: unknown): v is string => typeof v === 'string' && v.includes('${{');
/** Every name a config points at: where it is (Vigil's keys) and the kind it names. */
export function referencesOf(type: ResourceType, c: Obj): { path: Path; kind: ResourceType; name: string; later?: true }[] {
  const out: { path: Path; kind: ResourceType; name: string; later?: true }[] = [];
  const one = (path: Path, kind: ResourceType, v: unknown) => typeof v === 'string' && v && out.push({ path, kind, name: v });
  /** in a workflow's step a name may be filled in as it runs (`${{ inputs.app }}`): nothing to look up before (`later`) */
  const inStep = (path: Path, kind: ResourceType, v: unknown) =>
    filledLater(v) ? void out.push({ path, kind, name: v, later: true }) : void one(path, kind, v);
  one(['server_id'], 'Server', c.server_id);
  one(['swarm_id'], 'Swarm', c.swarm_id);
  if (Array.isArray(c.server_ids)) c.server_ids.forEach((x, i) => one(['server_ids', i], 'Server', x));
  const svc = c.service as Obj | undefined;
  if (type === 'App' && isObj(svc)) one(['service', 'build_id'], 'Build', svc.build_id);
  if (type === 'Workflow') {
    // a call's target (unless a pattern picks them) and a checkout's server, in a group too
    const step = (x: Obj, path: Path) => {
      if (x.kind === 'parallel' || Array.isArray(x.steps))
        return ((x.steps as Obj[]) ?? []).forEach((y, j) => y && step(y, [...path, 'steps', j]));
      if (x.kind === 'checkout' || 'repo' in x) return inStep([...path, 'server'], 'Server', x.server);
      const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[String(x.call ?? '')];
      const params = x.params as Obj | undefined;
      if (!meta || meta.target === 'System' || !meta.key || !params || (typeof x.targets === 'string' && x.targets.trim())) return;
      inStep([...path, 'params', meta.key], meta.target, params[meta.key]);
    };
    ((c.steps as Obj[]) ?? []).forEach((x, i) => x && typeof x === 'object' && step(x, ['steps', i]));
  }
  if (type === 'NotificationChannel') {
    for (const k of ['resources', 'skip_resources']) {
      if (Array.isArray(c[k]))
        (c[k] as { type?: string; id?: string }[]).forEach(
          (t, i) => t && (RESOURCE_TYPES as readonly string[]).includes(t.type ?? '') && one([k, i, 'id'], t.type as ResourceType, t.id),
        );
    }
  }
  return out;
}

// ------------------------------------------------------------------ the reader
interface Pending {
  kind: DocKind;
  value: Obj;
  file: string;
  pos: Positions;
  doc: number;
  /** a value in it did not read: its keys are still checked, but it declares nothing */
  broken?: boolean;
}

/** Read a blueprint's files: every declaration with its place, and every problem at file:line:col. */
export function readSyncFiles(files: SyncFile[], o: ReadOptions = {}): ReadResult {
  const problems: SyncProblem[] = [];
  const out: ReadResult = { resources: [], secrets: [], groups: [], roles: [], problems, unread: [], skipped: [], files: [] };
  const pending: Pending[] = [];
  const unknownLevel = o.unknownKeys ?? 'warning';
  for (const f of files) {
    if (!f.contents.trim()) {
      // nothing at all in it (a write that was cut off): a document commented out is another thing
      out.unread.push({ file: f.path, problems: [{ level: 'error', file: f.path, code: 'err.sync.emptyFile', params: {} }] });
      continue;
    }
    if (!isSyncFile(f.path) && f.path !== 'file_contents') {
      problems.push({ level: 'error', file: f.path, code: 'err.sync.notYaml', params: {} });
      continue;
    }
    const before = pending.length;
    readYaml(f, pending, out, o.walked?.(f.path) ?? false);
    // (checked by itself, as `vigil validate` does, a file of ours with a mistake in it is an error)
    const last = out.unread.at(-1);
    if (unknownLevel === 'error' && last?.ours && last.file === f.path)
      problems.push(...last.problems.filter((p) => !problems.includes(p)));
    if (pending.length > before || !o.walked?.(f.path)) out.files.push({ path: f.path, declares: pending.length - before });
  }

  // a resource declared twice is an error naming both places
  const firstOf = new Map<string, Pending>();
  const keep: Pending[] = [];
  for (const p of pending) {
    const name = typeof p.value.name === 'string' ? p.value.name.trim() : '';
    const k = identityOf(p.kind, p.value);
    const first = name ? firstOf.get(k) : undefined;
    if (!first) {
      if (name) firstOf.set(k, p);
      keep.push(p);
      continue;
    }
    problems.push({
      level: 'error',
      file: p.file,
      ...p.pos.doc,
      code: 'err.sync.declaredTwice',
      params: { kind: p.kind, name: p.kind === 'Secret' ? secretLabel(p.value) : name, other: `${first.file}:${first.pos.doc.line}` },
    });
  }

  // the names each kind has, declared here, for references
  const declared = new Map<string, Set<string>>();
  for (const p of keep)
    if (typeof p.value.name === 'string') (declared.get(p.kind) ?? declared.set(p.kind, new Set()).get(p.kind)!).add(p.value.name.trim());

  for (const p of keep) {
    const type = isResourceKind(p.kind) ? p.kind : undefined;
    const push = (
      level: 'error' | 'warning',
      path: Path,
      code: string,
      params: Record<string, unknown>,
      prefer: 'key' | 'value' = 'value',
    ) => problems.push({ level, file: p.file, ...p.pos.at(path, prefer, type), code, params });
    const name = typeof p.value.name === 'string' ? p.value.name.trim() : '';
    if (!name) {
      push('error', ['name'], 'err.sync.noName', { kind: p.kind });
      continue;
    }
    const place = { file: p.file, line: p.pos.doc.line, col: p.pos.doc.col, doc: p.doc };
    const report = (path: Path, code: string, params: Record<string, unknown>) => push(unknownLevel, path, code, params, 'key');
    const drop = (path: Path) => deleteAt(p.value, path);
    if (p.kind === 'Secret') {
      checkKeys(undefined, p.value, SECRET_SCHEMA, [], 'secret', report, drop);
      if (p.broken) continue;
      readSecret(p, place, out, push);
      continue;
    }
    if (p.kind === 'Role') {
      checkKeys(undefined, p.value, ROLE_SCHEMA, [], 'role', report, drop);
      if (p.broken) continue;
      const r = RoleDocSchema.safeParse({ kind: 'Role', name, config: isObj(p.value.config) ? p.value.config : {} });
      if (!r.success) {
        const i = r.error.issues[0];
        const at = (i?.path ?? []).filter((x): x is string | number => typeof x !== 'symbol');
        push('error', at, 'err.sync.invalid', { key: String(at[at.length - 1] ?? 'config'), message: i?.message ?? '' });
        continue;
      }
      out.roles.push({ name, role: r.data as ReadRole['role'], ...place });
      continue;
    }
    if (p.kind === 'UserGroup') {
      checkKeys(undefined, p.value, GROUP_SCHEMA, [], 'user group', report, drop);
      if (p.broken) continue;
      out.groups.push({ name, ...readGroup(p.value), ...place });
      continue;
    }
    const t = type!;
    checkKeys(t, p.value, headSchema(t), [], RESOURCE_META[t].word.replace(/_/g, ' '), report, drop);
    if (p.broken) continue;
    // Core's own host is Core's to know: never a setting a file declares
    if (t === 'Server' && isObj(p.value.config) && 'local' in p.value.config) {
      push('warning', ['config', 'local'], 'err.sync.localIsNotASetting', {}, 'key');
      delete p.value.config.local;
    }
    const parsed = parseConfig(t, prepConfig(t, p.value.config));
    if (!parsed.config) {
      for (const i of parsed.issues) push('error', ['config', ...i.path], i.code, i.params);
      continue;
    }
    const config = parsed.config;
    if (t === 'Server') delete config.local;
    const declares = isObj(p.value.config) ? p.value.config : {};
    // an image written alone (`image:`) says it is an image app
    const source_inferred = t === 'App' && declares.source === undefined && typeof declares.image !== 'string';
    for (const ref of referencesOf(t, config)) {
      if (ref.later || declared.get(ref.kind)?.has(ref.name)) continue;
      const known = o.known?.(ref.kind);
      if (known?.includes(ref.name)) continue;
      // offline, a reference is checked only against a kind the files declare
      if (!known && !declared.get(ref.kind)?.size) continue;
      const names = [...new Set([...(declared.get(ref.kind) ?? []), ...(known ?? [])])].sort();
      push(known ? 'error' : 'warning', ['config', ...ref.path], names.length ? 'err.sync.noSuchResource' : 'err.sync.noSuchResourceNone', {
        kind: ref.kind,
        name: ref.name,
        names: listNames(names),
      });
    }
    out.resources.push({
      kind: t,
      name,
      description: typeof p.value.description === 'string' ? p.value.description : '',
      template: p.value.template === true,
      tags: Array.isArray(p.value.tags) ? p.value.tags.map(String) : [],
      deploy: p.value.deploy === true,
      after: Array.isArray(p.value.after) ? p.value.after.map(String) : [],
      config,
      ...(source_inferred ? { source_inferred: true as const } : {}),
      ...place,
    });
  }
  for (const r of out.resources) {
    for (const a of r.after) {
      if (declared.get('App')?.has(a) ?? false) continue;
      problems.push({
        level: 'warning',
        file: r.file,
        line: r.line,
        col: r.col,
        code: 'err.sync.afterNotDeclared',
        params: { name: r.name, after: a },
      });
    }
  }
  // as a person reads them: file by file in the order given, then line by line
  const order = new Map(files.map((f, i) => [f.path, i]));
  problems.sort(
    (a, b) => (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0) || (a.line ?? 0) - (b.line ?? 0) || (a.col ?? 0) - (b.col ?? 0),
  );
  return out;
}

function readGroup(g: Obj): Omit<ReadGroup, keyof Placed | 'name'> {
  const all: ReadGroup['all'] = {};
  for (const [t, p] of Object.entries(isObj(g.all) ? g.all : {})) {
    const v =
      typeof p === 'string'
        ? { level: p, specific: [] }
        : {
            level: String((p as Obj).level ?? 'None'),
            specific: Array.isArray((p as Obj).specific) ? ((p as Obj).specific as unknown[]).map(String) : [],
          };
    if (v.level !== 'None' || v.specific.length) all[t] = v;
  }
  const permissions = (Array.isArray(g.permissions) ? (g.permissions as Obj[]) : []).filter(isObj).map((p) => ({
    target: { type: String((p.target as Obj)?.type ?? ''), id: String((p.target as Obj)?.id ?? '') },
    level: String(p.level ?? 'None'),
    specific: Array.isArray(p.specific) ? p.specific.map(String) : [],
  }));
  return {
    everyone: g.everyone === true,
    users: (Array.isArray(g.users) ? g.users : []).map(String).sort(),
    all,
    permissions,
  };
}

/** A secret's value as written: its folder, environment and target checked (SecretDeclSchema), its value only when given. */
function readSecret(
  p: Pending,
  place: Placed,
  out: ReadResult,
  push: (level: 'error' | 'warning', path: Path, code: string, params: Record<string, unknown>) => void,
) {
  const v = p.value;
  const r = SecretDeclSchema.safeParse({ ...v, kind: undefined, value: v.value === undefined || v.value === null ? '' : String(v.value) });
  if (!r.success) {
    const i = r.error.issues[0];
    const key = String(i?.path?.[0] ?? 'name');
    push('error', [key], 'err.sync.invalid', { key, message: i?.message ?? '' });
    return;
  }
  const e = r.data;
  const env = e.env === 'base' ? '' : e.env;
  const skipped = () => void out.skipped.push({ file: place.file, line: place.line, col: place.col, path: e.path, name: e.name });
  let target: string | undefined;
  if (e.target) {
    const m = /^\s*(server|swarm)\s*:\s*(.+?)\s*$/i.exec(e.target);
    if (!m) {
      // never applied as the base value: that would overwrite it everywhere
      push('warning', ['target'], 'err.sync.badScope', { name: e.name });
      skipped();
      return;
    }
    target = `${m[1].toLowerCase()}:${m[2]}`;
    if (env) {
      push('warning', ['target'], 'err.sync.envAndTarget', { name: e.name });
      skipped();
      return;
    }
  }
  const value = v.value === undefined || v.value === null ? undefined : String(v.value);
  out.secrets.push({
    name: e.name,
    path: e.path,
    env,
    ...(target ? { target } : {}),
    ...(value !== undefined ? { value } : {}),
    description: e.description,
    is_secret: e.is_secret,
    ...place,
  });
}
/** how two documents are the same thing: a resource, group or role by its name; a secret's value by its key, environment and target */
export function identityOf(kind: string, v: Obj): string {
  if (kind !== 'Secret') return `${kind}\u0000${typeof v.name === 'string' ? v.name.trim() : ''}`;
  const path = typeof v.path === 'string' && v.path ? v.path : '/';
  const env = typeof v.env === 'string' && v.env !== 'base' ? v.env : '';
  return `Secret\u0000${secretKey(path, String(v.name ?? ''))}\u0000${env}\u0000${typeof v.target === 'string' ? v.target.replace(/\s+/g, '').toLowerCase() : ''}`;
}
const secretLabel = (v: Obj) => {
  const path = typeof v.path === 'string' && v.path ? v.path : '/';
  return `${path === '/' ? String(v.name ?? '') : secretKey(path, String(v.name ?? ''))}${v.env ? ` (${v.env})` : ''}${v.target ? ` (${v.target})` : ''}`;
};

/** Text of another tool: Kubernetes (`apiVersion`), or a template's own lines and values (Helm, Jinja). */
const otherTools = (text: string) =>
  /^[ \t]*(?:-[ \t]+)?["']?apiVersion["']?[ \t]*:/m.test(text) || /^[ \t]*(?:-[ \t]+)?(?:[\w.-]+:[ \t]+)?\{[{%]/m.test(text);
/** Text that does not parse and declares one of Vigil's kinds, at a document's top or as a list item's first key. */
function saysKind(all: string): boolean {
  const text = all.replace(/^\ufeff/, '');
  if (otherTools(text)) return false;
  const words = [
    ...text.matchAll(/^(?:- +)?["']?kind["']?[ \t]*:[ \t]*["']?(\w+)["']?[ \t\r]*(?:#.*)?$/gm),
    ...text.matchAll(/^\s*\{\s*(?:"(?:name|\$schema)"\s*:\s*"[^"]*"\s*,\s*)*"kind"\s*:\s*"(\w+)"/g),
  ];
  return words.some(([, word]) => (DOC_KINDS as readonly string[]).includes(word!));
}
/** Whether a name stands in a text by itself (`shop`, never the one in `shop-db` or `shop.example.com`). */
export function namesIt(text: string, name: string): boolean {
  if (!text.includes(name) && !text.includes('\0')) return false;
  const word = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_-]|[\\p{L}\\p{N}_]\\.)${word}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])`, 'u').test(
    text.replaceAll('\0', ''),
  );
}
/** Whether a file Vigil does not read by its name declares something of this name, or means to and does not parse. */
export const declaresIt = (text: string, name: string): boolean =>
  !text.includes('\0') &&
  namesIt(text, name) &&
  documentsOf(text).some((d) => (d.broken ? saysKind(text) : d.name === name && !!kindOf(d.kind)));

function readYaml(f: SyncFile, pending: Pending[], out: Pick<ReadResult, 'problems' | 'unread'>, walked: boolean) {
  // UTF-16 or no text at all: YAML has no zero byte
  const zero = f.contents.indexOf('\0');
  if (zero >= 0) {
    const before = f.contents.slice(0, zero).split('\n');
    const at = { line: before.length, col: before[before.length - 1]!.length + 1 };
    const p: SyncProblem = { level: 'error', file: f.path, ...at, code: 'err.sync.notUtf8', params: {} };
    if (!walked) out.problems.push(p);
    out.unread.push({
      file: f.path,
      problems: [p],
      text: f.contents,
      ...(saysKind(f.contents.replace(/[\ufffd\ufeff\0]/g, '')) ? { ours: true as const } : {}),
    });
    return;
  }
  const { docs, lc, text } = parseYamlDocs(f.contents);
  const found: Pending[] = [];
  const local: SyncProblem[] = [];
  /** what says that a document was not read at all, or declares nothing */
  const unread: SyncProblem[] = [];
  let anyKind = false;
  const textLines = docs.some((d) => d.errors.length) ? text.split('\n') : [];
  docs.forEach((doc, di) => {
    const first = local.length;
    const refLines = new Set<number>();
    for (const e of doc.errors) {
      const at = posOf(lc, e.pos[0]);
      const word = text
        .slice(e.pos[0], e.pos[0] + 64)
        .split('\n')[0]
        .trim();
      const lineText = textLines[(at?.line ?? 1) - 1] ?? '';
      // `params: { url: ${{ secrets.HOOK }} }`: braces inside braces or brackets end the value; quoted, it is one
      const ref = /(?<!["'])\$\{\{[^{}\n]*\}\}/.exec(lineText)?.[0];
      if (
        ref &&
        /[{[][^{[]*\$\{\{/.test(lineText.replace(/\$\{\{[^{}\n]*\}\}/g, (m, i: number) => (i === lineText.indexOf(ref) ? m : '')))
      ) {
        if (!refLines.has(at?.line ?? 0))
          local.push({
            level: 'error',
            file: f.path,
            line: at?.line,
            col: lineText.indexOf(ref) + 1 || at?.col,
            code: 'err.sync.secretRefNeedsQuotes',
            params: { text: ref },
          });
        refLines.add(at?.line ?? 0);
      } else if (e.code === 'BAD_ALIAS' || (e.code === 'MISSING_CHAR' && word.startsWith('*')) || word.startsWith('*')) {
        // `pattern: *` reads as an alias in YAML
        const km = /^\s*(?:-\s*)?([\w.-]+)\s*:/.exec(lineText);
        local.push({
          level: 'error',
          file: f.path,
          line: at?.line,
          col: at?.col,
          code: 'err.sync.valueStartsWithStar',
          params: { key: km?.[1] ?? 'value', text: word || '*' },
        });
      } else if (e.code === 'DUPLICATE_KEY') {
        const km = /^\s*(?:-\s*)?([\w.$-]+)\s*:/.exec(lineText);
        local.push({
          level: 'error',
          file: f.path,
          line: at?.line,
          col: at?.col,
          code: 'err.sync.duplicateKey',
          params: { key: km?.[1] ?? '' },
        });
      } else
        local.push({
          level: 'error',
          file: f.path,
          line: at.line,
          col: at.col,
          code: 'err.sync.yamlSyntax',
          params: { message: e.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '') },
        });
    }
    if (doc.errors.length) {
      unread.push(...local.slice(first));
      return;
    }
    const contents = doc.contents as Ranged | null;
    if (contents === null || (isScalar(contents) && contents.value === null)) return;
    const at = posOf(lc, contents.range?.[0] ?? 0);
    if (!isMap(contents)) {
      const pointer = isScalar(contents) && /^version https:\/\/git-lfs\./.test(String(contents.value));
      const code = pointer ? 'err.sync.lfsPointer' : 'err.sync.notADocument';
      const p: SyncProblem = { level: 'error', file: f.path, ...at, code, params: {} };
      local.push(p);
      unread.push(p);
      return;
    }
    const kindNode = contents.items.find((it) => isScalar(it.key) && it.key.value === 'kind');
    const word = kindNode && isScalar(kindNode.value) ? kindNode.value.value : undefined;
    if (word === undefined) {
      const p: SyncProblem = { level: 'error', file: f.path, ...at, code: 'err.sync.noKind', params: { kinds: DOC_KINDS.join(', ') } };
      local.push(p);
      unread.push(p);
      return;
    }
    const kind = kindOf(word);
    // Kubernetes has a Secret and a Role too, with their name under metadata
    if (walked && contents.has('apiVersion') && !(kind && contents.has('name'))) {
      unread.push({
        level: 'error',
        file: f.path,
        ...at,
        code: 'err.sync.unknownKind',
        params: { kind: shown(word), kinds: DOC_KINDS.join(', ') },
      });
      return;
    }
    anyKind = true;
    if (!kind) {
      const suggest = didYouMean(String(word), DOC_KINDS);
      const kp = kindNode?.value ? posOf(lc, (kindNode.value as Ranged).range?.[0] ?? 0) : at;
      local.push({
        level: 'error',
        file: f.path,
        ...kp,
        code: suggest ? 'err.sync.unknownKindMaybe' : 'err.sync.unknownKind',
        params: { kind: shown(word), kinds: DOC_KINDS.join(', '), suggest: suggest ?? '' },
      });
      return;
    }
    const pos = new Positions();
    pos.doc = at;
    const type = isResourceKind(kind) ? kind : undefined;
    const schema = type ? headSchema(type) : kind === 'Secret' ? SECRET_SCHEMA : kind === 'Role' ? ROLE_SCHEMA : GROUP_SCHEMA;
    const w: Walk = {
      doc,
      lc,
      pos,
      type,
      text,
      problem: (path, code, params) => local.push({ level: 'error', file: f.path, ...pos.at(path, 'value', type), code, params }),
    };
    const before = local.length;
    const value = walk(w, contents, schema, []);
    // a name with a letter that is not UTF-8 is not the name it was
    if (isObj(value) && typeof value.name === 'string' && value.name.includes('\ufffd'))
      unread.push({ level: 'error', file: f.path, ...pos.at(['name']), code: 'err.sync.notUtf8', params: {} });
    // a document with a value that does not read is not applied in part (its keys are still checked)
    if (isObj(value)) found.push({ kind, value, file: f.path, pos, doc: di, ...(local.length > before ? { broken: true } : {}) });
  });
  // a file found by walking a folder that declares nothing at all is someone else's YAML (a compose file), or one of
  // ours with a mistake in it: whoever reads the folder decides what that means (`unread`)
  const broken = docs.some((d) => d.errors.length);
  if (unread.length)
    out.unread.push({
      file: f.path,
      problems: unread,
      ...(broken ? { text } : {}),
      ...(broken && saysKind(text) ? { ours: true } : {}),
    });
  if (walked && !anyKind) return;
  out.problems.push(...local);
  pending.push(...found);
}

// ================================================================== writing
/** A document's keys in the order a person reads them. */
const HEAD_ORDER = [
  'kind',
  'name',
  'path',
  'env',
  'target',
  'description',
  'template',
  'tags',
  'deploy',
  'after',
  'value',
  'is_secret',
  'everyone',
  'users',
  'all',
  'permissions',
  'provider_groups',
  'config',
];
function ordered(o: Obj): Obj {
  const out: Obj = {};
  for (const k of HEAD_ORDER) if (k in o) out[k] = o[k];
  for (const k of Object.keys(o)) if (!(k in out)) out[k] = o[k];
  return out;
}
/** Short lists of plain values on one line (`tags: [production]`), maps and everything else in blocks. */
function styled(doc: Document, flowMaps = true) {
  /** what a value takes on one line, or Infinity when it cannot be one (multi-line text) */
  const width = (n: unknown): number => {
    if (isScalar(n)) return typeof n.value === 'string' && n.value.includes('\n') ? Infinity : String(n.value ?? '').length + 2;
    if (isSeq(n)) return n.items.reduce<number>((w, x) => w + width(x), 4);
    if (isMap(n))
      return (n.items as Pair[]).reduce<number>(
        (w, it) => w + String(isScalar(it.key) ? it.key.value : '').length + 2 + width(it.value),
        4,
      );
    return Infinity;
  };
  const visit = (n: unknown, depth: number, key: string, item = false) => {
    if (isSeq(n)) {
      const plain = n.items.every((x) => isScalar(x) && (typeof x.value !== 'string' || !x.value.includes('\n')));
      if (plain && width(n) <= 64) onOneLine(n);
      n.items.forEach((x) => visit(x, depth + 1, key, true));
    } else if (isMap(n)) {
      // a small map below the document's own keys and its config reads best on one line ({ type: Sleep, params: … });
      // a list's item stays a block (`- execution: { … }`)
      if (flowMaps && !item && depth >= 2 && key !== 'config' && n.items.length && width(n) <= 64) {
        const flowAll = (x: unknown) => {
          if (isSeq(x) || isMap(x)) {
            onOneLine(x);
            for (const it of x.items) flowAll(isPair(it) ? it.value : it);
          }
        };
        flowAll(n);
        return;
      }
      for (const it of n.items as Pair[]) visit(it.value, depth + 1, String(isScalar(it.key) ? it.key.value : ''));
    } else if (isScalar(n) && typeof n.value === 'string' && n.value.includes('\n'))
      // a block of nothing but white space does not say how much of it is the text
      n.type = /\S/.test(n.value) ? 'BLOCK_LITERAL' : 'QUOTE_DOUBLE';
  };
  visit(doc.contents, 0, '');
}
/** A list on one line: without the padding maps on one line have (`[main, dev]` beside `{ push: [main] }`). */
function onOneLine(n: YAMLMap | YAMLSeq) {
  n.flow = true;
  const pad = isSeq(n) ? '' : ' ';
  const draw = n.toString;
  // the library pads both alike, so each says its own as it is written: the finished text is never searched for brackets,
  // which stand in people's own text too (`[ -f x ]` in a script)
  Object.defineProperty(n, 'toString', {
    value(this: typeof n, ctx?: object, ...rest: []) {
      return draw.call(this, (ctx ? { ...ctx, flowCollectionPadding: pad } : ctx) as never, ...rest);
    },
  });
}
/** One document as YAML text: keys in reading order, multi-line text as a block (`|`), short lists in a line. */
export function yamlDocument(o: Obj): string {
  const doc = new Document(ordered(o), { version: '1.2' } as never);
  styled(doc);
  return doc.toString({ lineWidth: 0, blockQuote: 'literal' });
}
/** Documents as one file: the schema line (when given), then each document after `---`. */
export function yamlFile(docs: string[], schemaUrl?: string): string {
  // one line end only: a document may end in a text whose own blank lines count (`|+`)
  const body = docs.map((d) => d.replace(/\n$/, '')).join('\n---\n');
  return `${schemaUrl ? `${schemaLine(schemaUrl)}\n` : ''}${body}${docs.length ? '\n' : ''}`;
}

// ================================================================== editing a file in place (commit-back)
interface Splice {
  from: number;
  to: number;
  text: string;
}
const lineStart = (src: string, at: number) => src.lastIndexOf('\n', at - 1) + 1;
const lineEnd = (src: string, at: number) => {
  const e = src.indexOf('\n', at);
  return e < 0 ? src.length : e + 1;
};
/** `key: value` as block YAML lines, indented to a column (the first line not indented: it goes where the key was) */
function pairText(key: string, v: unknown, indent: number): string {
  const doc = new Document({ [key]: v }, { version: '1.2' } as never);
  styled(doc);
  const lines = doc.toString({ lineWidth: 0, blockQuote: 'literal' }).replace(/\n$/, '').split('\n');
  return lines.map((l, i) => (i === 0 || !l ? l : ' '.repeat(indent) + l)).join('\n');
}
/** a value in flow style (inside `{ … }` or `[ … ]`) */
function flowText(v: unknown): string {
  const doc = new Document(v, { version: '1.2' } as never);
  const mark = (n: unknown) => {
    if (isSeq(n) || isMap(n)) {
      onOneLine(n);
      for (const it of n.items) mark(isPair(it) ? it.value : it);
    } else if (isScalar(n) && typeof n.value === 'string' && n.value.includes('\n')) n.type = 'QUOTE_DOUBLE';
  };
  mark(doc.contents);
  return doc.toString({ lineWidth: 0 }).replace(/\n$/, '');
}

/**
 * A document rewritten to say `want` (its whole value, in the file's words), keeping everything else of the file:
 * other documents, comments, the order of keys, anchors, the style of what did not change. Every change is spliced
 * into the text where it is: a changed value into its own text range (as `image-tags.ts` does for compose files), a
 * new key after the last one of its map, a removed key's lines taken out. A value that comes from an anchor or a merge
 * key (`<<: *base`) is never edited there: the document gets a key of its own instead. `defaults`: what a key left out
 * means (where a merge supplies another value for it, the default is written as the document's own key).
 */
export const editYamlDocument = (text: string, index: number, want: Obj, defaults: Obj = {}): string =>
  editYamlDocuments(text, [{ index, want, defaults }]);
export interface DocumentEdit {
  index: number;
  want: Obj;
  defaults?: Obj;
}
/**
 * Several documents of one file at once (each at most once): the file is read and written once, whatever it holds. What
 * comes out is read back before it is handed over: a document that does not say what it was asked to is written whole,
 * and when that does not either, this throws (EditRefused) and the file stays as it is.
 */
export function editYamlDocuments(text: string, edits: DocumentEdit[]): string {
  const careful = spliceDocuments(text, edits);
  const before = valuesOf(text);
  // a document that does not read is left alone
  if (careful === text && edits.every((e) => !before[e.index] || readsBack(before[e.index], e))) return text;
  const wrong = (out: string) => {
    const after = valuesOf(out);
    if (after.length !== before.length) return edits;
    const asked = new Map(edits.map((e) => [e.index, e]));
    // a document beside that reads otherwise was reached by an edit of the ones around it
    if (after.some((v, i) => !asked.has(i) && canonical(v) !== canonical(before[i]))) return edits;
    return edits.filter((e) => !readsBack(after[e.index], e));
  };
  let bad = wrong(careful);
  if (!bad.length) return careful;
  const whole = new Set(bad.map((e) => e.index));
  const out = spliceDocuments(text, edits, whole);
  bad = wrong(out);
  if (bad.length) throw new EditRefused(String(bad[0]!.want.name ?? ''));
  return out;
}
/** A document that cannot be written so that it reads back as asked. */
export class EditRefused extends Error {
  resource: string;
  constructor(resource: string) {
    super(`${resource} cannot be written so that it reads back the same`);
    this.resource = resource;
  }
}
/** Whether a file's documents say already what is asked of them (the file is read once). */
export function saysAlready(text: string): (edit: DocumentEdit) => boolean {
  const values = valuesOf(text);
  return (edit) => readsBack(values[edit.index], edit);
}
/** One document as YAML text that reads back as asked, or none at all (EditRefused). */
export function checkedDocument(want: Obj): string {
  const text = yamlDocument(want);
  if (!readsBack(valuesOf(text)[0], { index: 0, want })) throw new EditRefused(String(want.name ?? ''));
  return text;
}
/** A `.json` file rewritten to say `want`: JSON still, its keys in their order, its layout and byte order mark kept. */
export function editJsonDocument(text: string, edit: DocumentEdit): string {
  if (readsBack(valuesOf(text)[0], edit)) return text;
  const arrange = (cur: unknown, want: unknown, key = ''): unknown => {
    if (key === 'environment' && isObj(cur) && typeof want === 'string') {
      const lines = Object.entries(cur).map(([k, v]) => composeEnvLine(k, String(v ?? '')));
      return lines.join('\n') === want.replace(/\n$/, '') ? cur : want;
    }
    if (Array.isArray(cur) && Array.isArray(want)) return want.map((x, i) => arrange(cur[i], x));
    if (!isObj(cur) || !isObj(want)) return want;
    const out: Obj = {};
    for (const [k, v] of Object.entries(cur)) {
      if (k in want) out[k] = arrange(v, want[k], k);
      else if (!key && (k.startsWith('x-') || k === '$schema') && 'kind' in want) out[k] = v;
    }
    return { ...out, ...Object.fromEntries(Object.entries(want).filter(([k]) => !(k in out))) };
  };
  const mark = text.startsWith('\ufeff') ? '\ufeff' : '';
  const body = text.slice(mark.length);
  let cur: unknown;
  try {
    cur = JSON.parse(body);
  } catch {
    // what Vigil reads and JSON does not have (a comma after the last key)
    cur = parseYamlDocs(body).docs[0]?.toJS();
  }
  const indent = body.trim().includes('\n') ? (/^[ \t]+(?=")/m.exec(body)?.[0] ?? '  ') : undefined;
  const out = `${mark}${JSON.stringify(arrange(cur, edit.want), null, indent)}${body.slice(body.trimEnd().length).includes('\n') ? '\n' : ''}`;
  if (!readsBack(valuesOf(out)[0], edit)) throw new EditRefused(String(edit.want.name ?? ''));
  return out;
}
/** Each document of a file as its reader has it, before any default is filled in (undefined: it does not read). */
function valuesOf(text: string): (Obj | undefined)[] {
  const pending: Pending[] = [];
  readYaml({ path: 'x.yaml', contents: text }, pending, { problems: [], unread: [] }, false);
  const out: (Obj | undefined)[] = parseYamlDocs(text).docs.map(() => undefined);
  for (const p of pending) if (!p.broken) out[p.doc] = p.value;
  return out;
}
/** Whether a document as read says what was asked: no more than that, but for a default written out. */
function readsBack(got: Obj | undefined, { want, defaults }: DocumentEdit): boolean {
  if (!got) return false;
  // a map in which every key says its default says nothing
  const isDefault = (g: unknown, d: unknown): boolean =>
    canonical(g) === canonical(d) || (isObj(g) && isObj(d) && Object.keys(g).every((k) => k in d && isDefault(g[k], d[k])));
  const same = (g: unknown, w: unknown, defs: unknown, key: string): boolean => {
    if (isObj(g) && isObj(w)) {
      const d = isObj(defs) ? defs : {};
      return [...new Set([...Object.keys(g), ...Object.keys(w)])].every((k) => {
        if (key === '' && k === '$schema') return true;
        if (w[k] === undefined || w[k] === null) return g[k] === undefined || (k in d && isDefault(g[k], d[k]));
        return same(g[k], w[k], d[k], k);
      });
    }
    if (Array.isArray(g) && Array.isArray(w)) return g.length === w.length && g.every((x, i) => same(x, w[i], undefined, key));
    if (key === 'environment' && typeof g === 'string' && typeof w === 'string') return g.replace(/\n$/, '') === w.replace(/\n$/, '');
    return canonical(g) === canonical(w);
  };
  return same(got, want, defaults, '');
}
/** The file with its documents edited in place, the ones of `whole` written from their first line to their last. */
function spliceDocuments(text: string, edits: DocumentEdit[], whole?: Set<number>): string {
  const { docs, text: src } = parseYamlDocs(text);
  const splices: Splice[] = [];
  for (const e of edits) {
    const doc = docs[e.index];
    const at = (doc?.contents as Ranged | null | undefined)?.range;
    if (whole?.has(e.index) && doc && at) {
      const from = at[0];
      const onItsLine = !src.slice(lineStart(src, from), from).trim();
      const end = docs[e.index + 1] ? src.lastIndexOf('\n---', docs[e.index + 1]!.range![0]) + 1 : src.length;
      splices.push({
        from: onItsLine ? lineStart(src, from) : from,
        to: Math.max(at[1], end),
        text: `${onItsLine ? '' : '\n'}${yamlDocument(e.want)}`,
      });
    } else editDocument(doc, src, e.want, e.defaults ?? {}, splices);
  }
  if (!splices.length) return text;
  // two put in at one place stay in the order they were found (a map's last key before its parent's next one)
  const at = new Map(splices.map((s, i) => [s, i]));
  splices.sort((a, b) => a.from - b.from || a.to - b.to || at.get(a)! - at.get(b)!);
  const out: string[] = [];
  let from = 0;
  for (const s of splices) {
    out.push(src.slice(from, s.from), s.text);
    from = s.to;
  }
  return restoreDirectives(text, `${out.join('')}${src.slice(from)}`);
}
function editDocument(doc: Document | undefined, src: string, want: Obj, defaults: Obj, splices: Splice[]) {
  if (!doc || doc.errors.length || !isMap(doc.contents)) return;
  const js = (n: unknown): unknown => (n === null || n === undefined ? undefined : (n as { toJS: (d: Document) => unknown }).toJS(doc));
  const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
  const range = (n: unknown) => (n as Ranged | null)?.range;
  /** text in lines of its own (`|`, `>`): its range takes in the line end after it, so it is never replaced in its place alone */
  const isBlockText = (n: unknown) => isScalar(n) && (n.type === 'BLOCK_LITERAL' || n.type === 'BLOCK_FOLDED');
  /** a map or a list in lines of its own: the same holds for it */
  const isBlock = (n: unknown) => isBlockText(n) || ((isMap(n) || isSeq(n)) && !n.flow);

  const scalarText = (n: Scalar, v: unknown, flow: boolean): string | undefined => {
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v !== 'string' || v.includes('\n')) return undefined;
    // eslint-disable-next-line no-control-regex
    if (n.type === 'QUOTE_SINGLE' && !/[\x00-\x1f]/.test(v)) return `'${v.replace(/'/g, "''")}'`;
    if (n.type === 'QUOTE_SINGLE' || n.type === 'QUOTE_DOUBLE') return JSON.stringify(v);
    if (n.type !== 'PLAIN') return undefined;
    const plain =
      /^[A-Za-z_./~^$-][\w ./:@+~^=$*,()'-]*$/.test(v) &&
      !/[: ]$|: | #|^-(?:$| |--)|^\.\.\./.test(v) &&
      !/^(true|false|null|~)$/i.test(v) &&
      // a number to YAML: -1, .5, -.inf
      !/^-?\.?(?:\d|inf$|nan$)/i.test(v) &&
      !(flow && /[,[\]{}]/.test(v));
    return plain ? v : JSON.stringify(v);
  };
  /** the value as Vigil reads it: a plain value is its text where text is wanted (1.10); environment as a map is lines */
  const readsAs = (k: string, cur: unknown, v: unknown): boolean => {
    if (same(js(cur), v)) return true;
    if (isScalar(cur) && cur.type === 'PLAIN' && typeof v === 'string' && String(cur.source ?? '') === v) return true;
    if (isSeq(cur) && Array.isArray(v) && cur.items.length === v.length) return cur.items.every((it, i) => readsAs(k, it, v[i]));
    if (isMap(cur) && k === 'environment' && typeof v === 'string') return envLines(cur) === v.replace(/\n$/, '');
    return false;
  };
  const envLines = (m: YAMLMap) =>
    (m.items as Pair[])
      .map((it) =>
        composeEnvLine(
          isScalar(it.key) ? String(it.key.value) : '',
          isScalar(it.value) ? String(it.value.type === 'PLAIN' ? (it.value.source ?? it.value.value ?? '') : (it.value.value ?? '')) : '',
        ),
      )
      .join('\n');
  const envMap = (v: string): Obj | undefined => {
    // only lines a map says back exactly, each name once: anything else (a comment, another way of quoting) stays lines
    const read = v
      .replace(/\n$/, '')
      .split('\n')
      .map((l) => (/^[A-Za-z_][\w.-]*=/.test(l) ? readComposeEnvLine(l) : undefined));
    if (!read.every((x) => x !== undefined) || new Set(read.map((x) => x.key)).size !== read.length) return undefined;
    return Object.fromEntries(read.map((x) => [x.key, x.value]));
  };

  /** a block map's pair: from its key to the end of its value's last line; `alone`: nothing but its indentation stands before it */
  const pairSpan = (pair: Pair): { from: number; to: number; indent: number; alone: boolean } => {
    const kr = range(pair.key)!;
    const ls = lineStart(src, kr[0]);
    const alone = /^\s*$/.test(src.slice(ls, kr[0]));
    const vr = range(pair.value);
    const end = vr ? Math.max(vr[1], kr[1]) : kr[1];
    // a block value's range ends where its last content ends: the rest of that line goes with it
    let to = lineEnd(src, Math.max(end - 1, kr[1]));
    if (vr && vr[1] > 0 && src[vr[1] - 1] === '\n') to = vr[1];
    return { from: kr[0], to, indent: kr[0] - ls, alone };
  };

  const reconcile = (node: YAMLMap, wantMap: Obj, defs: Obj, top: boolean): boolean => {
    // a flow map (`{ push: [main] }`) is written again whole, in flow, when its shape changes
    const own = new Map<string, Pair>();
    const merged = new Map<string, unknown>();
    for (const it of node.items as Pair[]) {
      if (isMergeKey(it)) {
        for (const s of isSeq(it.value) ? it.value.items : [it.value]) {
          const m = isAlias(s) ? s.resolve(doc) : s;
          if (isMap(m))
            for (const mi of m.items as Pair[])
              if (isScalar(mi.key) && !merged.has(String(mi.key.value))) merged.set(String(mi.key.value), js(mi.value));
        }
        continue;
      }
      if (isScalar(it.key)) own.set(String(it.key.value), it);
    }
    const adds: [string, unknown][] = [];
    const removes: Pair[] = [];
    const local: Splice[] = [];
    for (const [k, v] of Object.entries(wantMap)) {
      const pair = own.get(k);
      if (!pair) {
        if (!(merged.has(k) && same(merged.get(k), v))) adds.push([k, v]);
        continue;
      }
      const cur = pair.value;
      if (readsAs(k, cur, v)) continue;
      if (isAlias(cur) || !range(cur)) {
        // never the anchor: this document's own value instead of the alias
        replaceValue(pair, v, node.flow ?? false, local);
        continue;
      }
      if (isMap(cur) && (isObj(v) || (k === 'environment' && typeof v === 'string' && envMap(v)))) {
        const target = isObj(v) ? v : envMap(v as string)!;
        if (cur.flow) {
          const sub: Splice[] = [];
          const ok = reconcileInto(cur, target, isObj(defs[k]) ? (defs[k] as Obj) : {}, sub);
          if (ok) local.push(...sub);
          else local.push({ from: range(cur)![0], to: range(cur)![1], text: flowText(target) });
        } else reconcileInto(cur, target, isObj(defs[k]) ? (defs[k] as Obj) : {}, local, true);
        continue;
      }
      if (
        isSeq(cur) &&
        Array.isArray(v) &&
        cur.items.length === v.length &&
        !cur.flow &&
        cur.items.every((it) => !isAlias(it) && range(it) && !isBlockText(it))
      ) {
        cur.items.forEach((it, i) => {
          const want = v[i];
          if (readsAs(k, it, want)) return;
          if (isMap(it) && isObj(want) && !it.flow) reconcileInto(it, want, {}, local);
          else if (isScalar(it) && scalarText(it, want, false) !== undefined)
            local.push({ from: range(it)![0], to: range(it)![1], text: scalarText(it, want, false)! });
          else
            local.push({ from: range(it)![0], to: range(it)![1], text: `${flowText(want)}${src[range(it)![1] - 1] === '\n' ? '\n' : ''}` });
        });
        continue;
      }
      if (isScalar(cur)) {
        const t = scalarText(cur, v, !!node.flow);
        if (t !== undefined) {
          local.push({ from: range(cur)![0], to: range(cur)![1], text: t });
          continue;
        }
      }
      replaceValue(pair, v, node.flow ?? false, local);
    }
    for (const [k, pair] of own) {
      if (k in wantMap || (top && (k.startsWith('x-') || k === '$schema'))) continue;
      // a key the merge also supplies keeps its own key, now saying the default
      if (merged.has(k) && k in defs && !same(merged.get(k), defs[k])) replaceValue(pair, defs[k], node.flow ?? false, local);
      else removes.push(pair);
    }
    for (const [k, mv] of merged) if (!(k in wantMap) && !own.has(k) && k in defs && !same(mv, defs[k])) adds.push([k, defs[k]]);
    if (node.flow && (adds.length || removes.length)) return false;
    const kept = (node.items as Pair[]).filter((p) => !removes.includes(p));
    if (removes.length && !kept.length && !node.flow) {
      // none of its keys is left: the new ones in the place of all of them
      const s = pairSpan(removes[0]!);
      const text = adds.map(([k, v], i) => `${i ? ' '.repeat(s.indent) : ''}${pairText(k, v, s.indent)}\n`).join('');
      splicesOut.push({ from: s.from, to: pairSpan(removes[removes.length - 1]!).to, text: text || '{}\n' });
      return true;
    }
    const covered = new Set<Pair>();
    for (const pair of removes) {
      if (covered.has(pair)) continue;
      const s = pairSpan(pair);
      if (s.alone) local.push({ from: s.from - s.indent, to: s.to, text: '' });
      else {
        // it stands after a list item's dash: the next key that stays takes its place, and any removed between go with it
        const next = kept.find((p) => (range(p.key)?.[0] ?? 0) > s.from);
        const to = next ? range(next.key)![0] : s.to;
        for (const p of removes) if (range(p.key)![0] > s.from && range(p.key)![0] < to) covered.add(p);
        local.push({ from: s.from, to, text: '' });
      }
    }
    if (adds.length) {
      const last = kept[kept.length - 1];
      if (last) {
        const s = pairSpan(last);
        const ind = (range(last.key)?.[0] ?? 0) - lineStart(src, range(last.key)?.[0] ?? 0);
        const at = s.to;
        const pre = src[at - 1] === '\n' || at === 0 ? '' : '\n';
        local.push({ from: at, to: at, text: `${pre}${adds.map(([k, v]) => ' '.repeat(ind) + pairText(k, v, ind)).join('\n')}\n` });
      } else {
        // an empty map (`config: {}`): written again with its keys
        const r = range(node)!;
        local.push({ from: r[0], to: r[1], text: flowText(Object.fromEntries(adds)) });
      }
    }
    splicesOut.push(...local);
    return true;
  };
  let splicesOut = splices;
  const reconcileInto = (n: YAMLMap, target: Obj, defs: Obj, into: Splice[], _block = false): boolean => {
    const keep = splicesOut;
    splicesOut = into;
    const ok = reconcile(n, target, defs, false);
    splicesOut = keep;
    return ok;
  };
  const replaceValue = (pair: Pair, v: unknown, inFlow: boolean, into: Splice[]) => {
    const cur = pair.value as Ranged | null;
    const k = String(isScalar(pair.key) ? pair.key.value : '');
    const vr = cur && !isAlias(cur) ? cur.range : (cur as Ranged | null)?.range;
    const blockish = (Array.isArray(v) || isObj(v) || (typeof v === 'string' && v.includes('\n'))) && !inFlow;
    if (!blockish && vr && !isBlock(cur)) {
      into.push({
        from: vr[0],
        to: vr[1],
        text:
          Array.isArray(v) || isObj(v)
            ? flowText(v)
            : typeof v === 'string'
              ? (scalarText(new Scalar(v), v, inFlow) ?? JSON.stringify(v))
              : String(v),
      });
      return;
    }
    if (inFlow) {
      if (vr) into.push({ from: vr[0], to: vr[1], text: flowText(v) });
      return;
    }
    const s = pairSpan(pair);
    into.push({ from: s.from, to: s.to, text: `${pairText(k, v, s.indent)}\n` });
  };

  reconcile(doc.contents as YAMLMap, want, defaults, true);
}
/** a %YAML line made a comment for reading is put back as it was */
function restoreDirectives(original: string, edited: string): string {
  return original.includes('%YAML') ? edited.replace(/^#YAML[^\n]*/gm, (m) => `%${m.slice(1)}`) : edited;
}
/** A file without one of its documents (null when nothing but comments would be left: remove the file). */
export function removeYamlDocument(text: string, index: number): string | null {
  const { docs, text: src } = parseYamlDocs(text);
  const doc = docs[index];
  // (a parsed document always has its range: one without is not one to take out)
  if (!doc?.range) return text;
  const next = docs[index + 1];
  const from = doc.range[0];
  const to = next?.range ? next.range[0] : src.length;
  let out = `${src.slice(0, from)}${src.slice(to)}`;
  if (index === 0 && next) out = out.replace(/^((?:\s*#[^\n]*\n)*)\s*---[ \t]*\n/, '$1');
  out = restoreDirectives(text, out);
  return out.split('\n').every((l) => !l.trim() || l.trim().startsWith('#') || l.trim() === '---') ? null : out;
}
/** A file with a document added at its end. */
export function appendYamlDocument(text: string, docText: string): string {
  if (!text.trim()) return docText;
  return `${text}${text.endsWith('\n') ? '' : '\n'}---\n${docText}`;
}

/** JSON with sorted keys: two values equal as data compare equal as text. */
export function canonical(v: unknown): string {
  return (
    JSON.stringify(v, (_k, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x)) ??
    'undefined'
  );
}

/** The documents a file holds as read (merges resolved): their kind and name, for finding where a resource lives. */
export function documentsOf(
  text: string,
): { kind?: string; name?: string; key?: string; config?: Obj; value?: Obj; broken?: true; index: number }[] {
  const { docs } = parseYamlDocs(text);
  return docs.map((d, index) => {
    if (d.errors.length) return { index, broken: true as const };
    if (!isMap(d.contents)) return { index };
    const v = d.toJS() as Obj;
    // a name is its text as written, as the reader has it (1.10, 007)
    const name = d.contents.get('name', true);
    if (isScalar(name) && name.type === 'PLAIN' && name.value !== null) v.name = String(name.source ?? name.value);
    const kind = typeof v.kind === 'string' ? v.kind : undefined;
    return {
      kind,
      name: typeof v.name === 'string' ? v.name : undefined,
      key: kind ? identityOf(kind, v) : undefined,
      ...(isObj(v.config) ? { config: v.config } : {}),
      value: v,
      index,
    };
  });
}
