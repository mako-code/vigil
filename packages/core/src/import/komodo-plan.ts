/**
 * Komodo → Vigil, as pure functions over what Komodo's API returned (komodo.ts) and what Vigil has (VigilView): the
 * preview's rows (`planKomodo`), and each thing's config in Vigil's own model (`appOfStack`, `workflowOfProcedure`…),
 * which the import (modules/importer.ts) creates. Nothing here reads the store, the network or the clock.
 *
 *   Stack                 → App (compose written in Vigil, files on its server, or a git repository)
 *   Deployment            → App from an image (one service), or from a Vigil build
 *   Build (+ its Builder) → Build on its server, or on a build machine (an AWS builder becomes one)
 *   Repo                  → Workflow with a checkout step
 *   Procedure             → Workflow of call steps (EXECUTION_MAP; a stage of several is a parallel group)
 *   Action                → Workflow with one script step, turned off (Komodo's script API is not Vigil's)
 *   ResourceSync          → Blueprint of the same repository (skipped by default: its files are TOML)
 *   Variable              → a secret at the root (`[[NAME]]` everywhere → `${{ secrets.NAME }}`)
 *   Alerter               → Notification channel (its address a secret)
 *   git/registry accounts → Vigil's accounts (their tokens sealed)
 *   Server                → a Vigil server (matched, or made ahead of its agent)
 *   Tag                   → tag; users → not imported
 *
 * Every value from an environment, a secret build argument or an endpoint's address becomes a secret: the config
 * that is created names it (`${{ secrets… }}`) and holds no value.
 */
import {
  ALERT_TYPES,
  hasSecretRef,
  MaintenanceWindowSchema,
  nextRuns,
  parseEnv,
  referencedVariables,
  SECRET_NAME,
  secretKey,
  secretRef,
  slugify,
  type ImportChoice,
  type ImportDetail,
  type ImportRow,
  type ImportWarning,
} from '@vigil/shared';
import { readComposeEnv, secretEnvLine } from '@vigil/shared/compose-env';
import type { KAccount, KomodoSnapshot, KResource, KVariable } from './komodo.ts';

/** what a value may be at most (the secret store's limit) */
const VALUE_MAX = 64 * 1024;

/** What Vigil has, as the planner needs it: names taken, servers and apps to match, what earlier imports made. */
export interface VigilView {
  names: Record<'Server' | 'App' | 'Build' | 'Workflow' | 'Blueprint' | 'NotificationChannel', Set<string>>;
  servers: { id: string; name: string; address: string }[];
  apps: { id: string; name: string; server_id: string; project: string }[];
  /** `domain|username` */
  git: Set<string>;
  registries: Set<string>;
  /** tag name → id */
  tags: Map<string, string>;
  machines: Set<string>;
  /** secret keys (`/NAME`, `/apps/web/KEY`) that exist */
  secrets: Set<string>;
  /**
   * The keys among them that an import from this same tool did not make (a person's, a sync's, another
   * tool's): a value from the source never replaces one, and no imported thing reads its values from their folder.
   * Left out: every secret that exists counts as one.
   */
  foreign?: Set<string>;
  /** the secret folders the things Vigil has read their values from (`secret_path`) */
  folders?: Set<string>;
  /** the names Core holds as its own secrets (VIGIL_SECRET_<NAME>): a bare reference reads Core's */
  cores?: Set<string>;
  /** by row id: what an earlier import of this Komodo made, and whether it is still there */
  imported: Map<string, { type: string; id: string; name: string; present: boolean }>;
}

/** How the import names what it made, while it makes it: filled in kind by kind (servers first). */
export interface Resolver {
  /** the Vigil server a Komodo server became (by its Komodo id), or undefined */
  server(komodoId: string): { id: string; name: string } | undefined;
  /** the Vigil name of what a Komodo resource became (`Stack`, `Build`, `Procedure`…, by its Komodo id) */
  name(kind: string, komodoId: string): string | undefined;
  id(kind: string, komodoId: string): string | undefined;
}

// ------------------------------------------------------------------ text: [[VARIABLE]] and environments
const KOMODO_VAR = /\[\[([A-Za-z0-9_.-]{1,200})\]\]/g;
const HAS_VAR = /\[\[[A-Za-z0-9_.-]{1,200}\]\]/;
/**
 * Which names a text from the source may come to name as secrets. A `[[NAME]]` becomes a reference only
 * for a variable that comes over in this import (or came over in an earlier one): any other name would read whatever
 * Vigil holds under it, which the tool was never given. A name Core holds as its own secret is named by its key at
 * the root (`${{ secrets['/NAME'] }}`), since the bare name reads Core's.
 */
export interface RefRules {
  variable(name: string): boolean;
  cores(name: string): boolean;
}
/** no name becomes a reference */
export const NO_REFS: RefRules = { variable: () => false, cores: () => false };
export function refRules(variables: Iterable<string>, cores: Iterable<string> = []): RefRules {
  const v = new Set(variables);
  const c = new Set(cores);
  return { variable: (n) => v.has(n), cores: (n) => c.has(n) };
}
/** the reference for a variable at the root: its bare name, or its key where the bare name is Core's own */
const rootRef = (name: string, rules: RefRules) => secretRef(rules.cores(name) ? secretKey('/', name) : name);

/**
 * `[[NAME]]` → `${{ secrets.NAME }}` for the variables that come over (Komodo's variables are secrets at the root);
 * every other `[[NAME]]` stays as written and is said (`left`). Pure.
 */
export function rewriteVariables(text: string, rules: RefRules = NO_REFS): { text: string; n: number; left: string[] } {
  let n = 0;
  const left = new Set<string>();
  const out = String(text ?? '').replace(KOMODO_VAR, (whole, name: string) => {
    if (!rules.variable(name)) {
      left.add(name);
      return whole;
    }
    n++;
    return rootRef(name, rules);
  });
  return { text: out, n, left: [...left] };
}
/** how many `[[NAME]]` a text has */
const countVariables = (text: unknown) => (typeof text === 'string' ? (text.match(KOMODO_VAR) ?? []).length : 0);

/**
 * How many texts of what the source returned (at any depth) hold a reference to a secret as Vigil writes
 * one (`${{ secrets.… }}`). No other tool writes that: in Komodo it means nothing, and brought over it would have
 * Vigil fill in a secret of its own, in a compose file, a command, or the address an alert is sent to. Pure.
 */
export function foreignRefs(v: unknown, depth = 0): number {
  if (typeof v === 'string') return hasSecretRef(v) ? 1 : 0;
  if (!v || typeof v !== 'object' || depth > 12) return 0;
  let n = 0;
  for (const x of Array.isArray(v) ? v : Object.values(v)) n += foreignRefs(x, depth + 1);
  return n;
}
/**
 * Asked again of what the import is about to make: the references in a config that are neither a
 * variable that comes over nor a value of its own folder. Pure.
 */
export function strayRefs(config: unknown, allowed: (ref: string) => boolean, out = new Set<string>(), depth = 0): string[] {
  if (typeof config === 'string') {
    if (hasSecretRef(config)) for (const ref of referencedVariables(config)) if (!allowed(ref)) out.add(ref);
  } else if (config && typeof config === 'object' && depth <= 12)
    for (const x of Array.isArray(config) ? config : Object.values(config)) strayRefs(x, allowed, out, depth + 1);
  return [...out];
}
/** what a thing made from `values` in `folder` may name: those values, and the variables that come over */
export const ownRefs = (rules: RefRules, folder: string, values: { path: string; name: string }[]) => {
  const own = new Set(values.flatMap((x) => [x.path === folder ? x.name : '', secretKey(x.path, x.name)]).filter(Boolean));
  return (ref: string) =>
    own.has(ref) ||
    (ref.startsWith('/') ? !ref.slice(1).includes('/') && rules.variable(ref.slice(1)) : rules.variable(ref) && !rules.cores(ref));
};

/** What one thing's texts did with their `[[NAME]]`s: how many became references, and the names left as written. */
function rewriter(rules: RefRules) {
  let n = 0;
  const left = new Set<string>();
  return {
    text(t: unknown, max = 100_000): string {
      const r = rewriteVariables(typeof t === 'string' ? t.slice(0, max) : '', rules);
      n += r.n;
      for (const x of r.left) left.add(x);
      return r.text;
    },
    env(e: EnvOut) {
      n += e.rewritten;
      for (const x of e.left) left.add(x);
    },
    warnings(): ImportWarning[] {
      const names = [...left];
      return [
        ...(n ? [{ code: 'variablesRewritten' as const, params: { n } }] : []),
        ...(names.length
          ? [{ code: 'variableNotImported' as const, params: { names: `${names.slice(0, 5).join(', ')}${names.length > 5 ? '…' : ''}` } }]
          : []),
      ];
    },
  };
}
type Rewriter = ReturnType<typeof rewriter>;

/** Where a thing's values go and what its texts may name. `folder`: its own, when the plan chose one. */
export interface Into {
  rules: RefRules;
  folder?: string;
}
const NOWHERE: Into = { rules: NO_REFS };

/** an environment is read up to this many characters and this many values */
const ENV_MAX = 256 * 1024;
const ENV_VALUES_MAX = 500;

export interface EnvOut {
  /** the environment as Vigil keeps it: every value a secret's reference, nothing in clear */
  environment: string;
  /** the values, for the secrets in `folder` */
  values: { path: string; name: string; value: string }[];
  rewritten: number;
  /** the `[[NAME]]`s left as written (no variable of that name comes over) */
  left: string[];
  warnings: ImportWarning[];
}
/**
 * A Komodo environment (KEY=value lines, as Komodo stores them: before interpolation) as Vigil keeps it: each plain
 * value a secret in `folder` named by its key (`KEY=${{ secrets.KEY }}`), a value with `[[VAR]]` in it rewritten in
 * place (it names a secret already), an empty one kept empty. Comments and blank lines go. Pure.
 *
 * `explicit`: the references name the folder (`${{ secrets['/builds/x/KEY'] }}`), for what has no folder of its own.
 * `file`: it becomes an app's env file, so a value stands in a line that gives it back whole (one that no line holds is
 * left out and said); `compose`: Komodo wrote its lines into a file compose read, so `${NAME}` in them is filled in as
 * compose did, from the lines above.
 */
export function envToSecrets(
  text: unknown,
  folder: string,
  o: { explicit?: boolean; rules?: RefRules; file?: 'compose' | 'container' } = {},
): EnvOut {
  const out: string[] = [];
  const values: EnvOut['values'] = [];
  const warnings: ImportWarning[] = [];
  const rules = o.rules ?? NO_REFS;
  const left = new Set<string>();
  let rewritten = 0;
  let cut = false;
  const known = new Map<string, string>();
  const whole = typeof text === 'string' ? text : '';
  if (whole.length > ENV_MAX) cut = true;
  for (const { key, value: raw } of parseEnv(whole.slice(0, ENV_MAX))) {
    let value = raw.replace(/^(["'])(.*)\1$/s, '$2');
    if (HAS_VAR.test(value)) {
      const r = rewriteVariables(raw, rules);
      for (const x of r.left) left.add(x);
      // it names a variable that comes over: the line stays, with the reference in it. One that names none is a value
      // like any other (a secret, as it is written)
      if (r.n) {
        rewritten += r.n;
        out.push(`${key}=${r.text}`);
        continue;
      }
    }
    if (o.file === 'compose') {
      const read = readComposeEnv([`${key}=${value}`], known).values.get(key);
      if (read === undefined) {
        warnings.push({ code: 'envUnresolved', params: { name: key.slice(0, 80) } });
        known.delete(key);
        continue;
      }
      known.set(key, (value = read));
    }
    if (!value) {
      out.push(`${key}=`);
      continue;
    }
    if (!SECRET_NAME.test(key)) {
      warnings.push({ code: 'nameUnread', params: { name: key.slice(0, 80) } });
      continue;
    }
    if (value.length > VALUE_MAX) {
      warnings.push({ code: 'valueTooLong', params: { name: key } });
      continue;
    }
    // by its key where the bare name would read something else: Core's own secret of that name
    const ref = o.explicit || rules.cores(key) ? secretRef(secretKey(folder, key)) : secretRef(key);
    const line = o.file ? secretEnvLine(key, ref, value) : `${key}=${ref}`;
    if (line === undefined) {
      warnings.push({ code: 'envNotHeld', params: { name: key } });
      continue;
    }
    if (values.length >= ENV_VALUES_MAX) {
      cut = true;
      break;
    }
    values.push({ path: folder, name: key, value });
    out.push(line);
  }
  if (cut) warnings.push({ code: 'environmentCut', params: { n: values.length } });
  return { environment: out.join('\n'), values, rewritten, left: [...left], warnings };
}

// ------------------------------------------------------------------ names
const MAX_NAME = 120;
/** a name not taken among `taken` (Vigil's and the plan's own): the name, else name-komodo, name-komodo-2… */
function freeName(name: string, taken: Set<string>): string {
  const base = name.trim().slice(0, MAX_NAME - 12) || 'imported';
  if (!taken.has(base)) return base;
  for (let i = 1; i < 1000; i++) {
    const n = i === 1 ? `${base}-komodo` : `${base}-komodo-${i}`;
    if (!taken.has(n)) return n;
  }
  return `${base}-${taken.size}`;
}
/** a folder segment for a name (letters, digits, _ . -) */
const folderOf = (name: string) => slugify(name).replace(/^\.+/, '') || 'imported';
export const appFolder = (app: string) => `/apps/${folderOf(app)}`;
const buildFolder = (build: string) => `/builds/${folderOf(build)}`;
const workflowFolder = (wf: string) => `/workflows/${folderOf(wf)}`;
const channelFolder = (ch: string) => `/notifications/${folderOf(ch)}`;

export const hostOf = (address: unknown) => {
  try {
    return new URL(String(address ?? '')).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return String(address ?? '')
      .replace(/^[a-z]+:\/\//i, '')
      .replace(/[:/][^]*$/, '')
      .toLowerCase();
  }
};
const str = (v: unknown, max = 100_000) => (typeof v === 'string' ? v.slice(0, max) : '');
const strs = (v: unknown, max = 200): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max) : typeof v === 'string' && v ? [v] : [];
const bool = (v: unknown, d = false) => (typeof v === 'boolean' ? v : d);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const cmd = (v: any, w: Rewriter) => ({ path: str(v?.path, 4096), command: w.text(v?.command), shell_mode: bool(v?.shell_mode) });
/** a repository as the preview says it: owner/name on github.com, with its host anywhere else */
const shownRepo = (g: { git_provider: string; repo: string }) =>
  g.repo && g.git_provider && g.git_provider !== 'github.com' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(g.repo)
    ? `${g.git_provider}/${g.repo}`
    : g.repo;
const version = (v: any) => ({
  major: Math.max(0, Math.trunc(num(v?.major, 0))),
  minor: Math.max(0, Math.trunc(num(v?.minor, 0))),
  patch: Math.max(0, Math.trunc(num(v?.patch, 0))),
});

// ------------------------------------------------------------------ the plan
export interface Plan {
  rows: ImportRow[];
  notes: ImportWarning[];
}

/** A Komodo resource of a kind, found by id or name (Komodo's params take either). Pure. */
export function findIn(s: KomodoSnapshot, kind: string, ref: string): KResource | undefined {
  const list = listOf(s, kind);
  return list.find((r) => r.id === ref) ?? list.find((r) => r.name === ref);
}
function listOf(s: KomodoSnapshot, kind: string): KResource[] {
  switch (kind) {
    case 'Server':
      return s.servers;
    case 'Stack':
      return s.stacks;
    case 'Deployment':
      return s.deployments;
    case 'Build':
      return s.builds;
    case 'Builder':
      return s.builders;
    case 'Repo':
      return s.repos;
    case 'Procedure':
      return s.procedures;
    case 'Action':
      return s.actions;
    case 'ResourceSync':
      return s.syncs;
    case 'Alerter':
      return s.alerters;
    default:
      return [];
  }
}

const dedupe = (ws: ImportWarning[]) => {
  const seen = new Set<string>();
  return ws.filter((w) => {
    const k = `${w.code}:${JSON.stringify(w.params ?? {})}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** The preview: every thing found, what it becomes and the choice suggested. Pure. */
export function planKomodo(s: KomodoSnapshot, v: VigilView): Plan {
  const rows: ImportRow[] = [];
  const notes: ImportWarning[] = [];
  if (!s.admin) notes.push({ code: 'notAdmin' });
  for (const t of s.truncated) notes.push({ code: 'truncated', params: { kind: t.kind, n: t.read } });
  const taken = Object.fromEntries(Object.entries(v.names).map(([k, set]) => [k, new Set(set)])) as VigilView['names'];
  /** a row's earlier import, when there was one */
  const earlier = (row: ImportRow): ImportRow => {
    const was = v.imported.get(row.id);
    if (!was) return row;
    if (was.present)
      return {
        ...row,
        target_name: was.name,
        done: { type: was.type, id: was.id, name: was.name },
        choices: ['skip'],
        choice: 'skip',
        warnings: [{ code: 'alreadyImported' }],
      };
    return { ...row, warnings: [{ code: 'importedThenRemoved' }, ...row.warnings] };
  };
  const name = (type: keyof VigilView['names'], wanted: string, warnings: ImportWarning[], id: string) => {
    // an earlier import keeps its name (it is that thing), whatever is taken now
    const was = v.imported.get(id);
    if (was?.present) return was.name;
    const n = freeName(wanted, taken[type]);
    taken[type].add(n);
    if (n !== wanted.trim()) warnings.push({ code: 'nameTaken', params: { name: n } });
    return n;
  };
  /**
   * A row, as the preview shows it. `from`: what the source returned for it. when that names a secret of
   * Vigil's, the row can only be left out.
   */
  const push = (r: ImportRow, from?: unknown) => {
    const n = from === undefined ? 0 : foreignRefs(from);
    const row: ImportRow = n
      ? {
          ...r,
          choices: ['skip'],
          choice: 'skip',
          merge_options: undefined,
          warnings: [{ code: 'foreignReference', params: { n } }, ...r.warnings],
        }
      : r;
    if (n) delete row.merge_options;
    rows.push(earlier({ ...row, warnings: dedupe(row.warnings) }));
  };
  // a secret an import from this tool did not make is never replaced unasked, and no thing that comes
  // over reads its values from a folder that holds one (or that another thing reads its own from)
  const foreign = v.foreign ?? v.secrets;
  const foreignFolders = new Set([...foreign].map((key) => key.slice(0, key.lastIndexOf('/')) || '/'));
  const folders = new Set(v.folders ?? []);
  const folderFor = (base: string, id: string, warnings: ImportWarning[]): string | undefined => {
    if (v.imported.get(id)?.present) return undefined;
    const free = (f: string) => !folders.has(f) && !foreignFolders.has(f);
    let f = base;
    for (let i = 1; !free(f) && i < 1000; i++) f = i === 1 ? `${base}-komodo` : `${base}-komodo-${i}`;
    folders.add(f);
    if (f !== base) warnings.push({ code: 'folderTaken', params: { folder: f } });
    return f;
  };
  // the variables that come over (as the preview suggests): only these become references
  const cores = v.cores ?? new Set<string>();
  const variableComes = (x: KVariable) => {
    const masked = x.is_secret && (!s.admin || /^#+$/.test(x.value));
    return SECRET_NAME.test(x.name) && !masked && x.value.length <= VALUE_MAX && !foreignRefs(x.value);
  };
  const comes = new Set<string>();
  for (const x of s.variables) {
    const was = v.imported.get(`Variable:${x.name}`);
    if (was?.present || (variableComes(x) && !foreign.has(secretKey('/', x.name)))) comes.add(x.name);
  }
  const rules: RefRules = { variable: (n) => comes.has(n), cores: (n) => cores.has(n) };

  // servers: matched by name or by address, else made ahead of their agents
  /** the Vigil server a server row lands in, as suggested (for matching apps) */
  const landsIn = new Map<string, string>();
  for (const k of s.servers) {
    const id = `Server:${k.id}`;
    const warnings: ImportWarning[] = [];
    const byName = v.servers.find((x) => x.name === k.name);
    const host = hostOf(k.config.address);
    const byHost = host ? v.servers.find((x) => hostOf(x.address) === host) : undefined;
    const match = byName ?? byHost;
    const options = [...(match ? [match] : []), ...v.servers.filter((x) => x !== match)].map((x) => ({ id: x.id, name: x.name }));
    const target_name = match ? match.name : name('Server', k.name, warnings, id);
    if (match) landsIn.set(id, match.id);
    const was = v.imported.get(id);
    if (was?.present) landsIn.set(id, was.id);
    push(
      {
        id,
        group: 'servers',
        kind: 'Server',
        name: k.name,
        target: 'Server',
        target_name,
        detail: match ? { code: 'serverMatch', params: { name: match.name } } : { code: 'serverAhead' },
        choices: options.length ? ['import', 'merge', 'skip'] : ['import', 'skip'],
        choice: match ? 'merge' : 'import',
        ...(options.length ? { merge_options: options } : {}),
        warnings,
      },
      [k.config.region, k.config.external_address, k.description],
    );
  }
  const serverRow = (id: string) => (id && s.servers.some((x) => x.id === id) ? `Server:${id}` : undefined);

  // tags
  for (const t of s.tags) {
    const had = v.tags.has(t.name);
    push({
      id: `Tag:${t.id}`,
      group: 'tags',
      kind: 'Tag',
      name: t.name,
      target: 'Tag',
      target_name: t.name,
      detail: { code: 'tag' },
      choices: had ? ['merge', 'skip'] : ['import', 'skip'],
      choice: had ? 'merge' : 'import',
      ...(had ? { merge_options: [{ id: v.tags.get(t.name)!, name: t.name }] } : {}),
      warnings: [],
    });
  }

  // accounts (an admin's key reads them, tokens in clear; Komodo's config-file ones by name only)
  const account = (group: 'git' | 'registries', a: KAccount, have: Set<string>) => {
    const exists = have.has(`${a.domain}|${a.username}`);
    push({
      id: `${group === 'git' ? 'GitAccount' : 'RegistryAccount'}:${a.id}`,
      group,
      kind: group === 'git' ? 'Git account' : 'Registry account',
      name: `${a.username} @ ${a.domain}`,
      target: group === 'git' ? 'GitAccount' : 'RegistryAccount',
      target_name: `${a.username} @ ${a.domain}`,
      detail: { code: 'account', params: { domain: a.domain } },
      choices: ['import', 'skip'],
      choice: exists ? 'skip' : 'import',
      warnings: exists ? [{ code: 'accountExists' }] : [],
    });
  };
  for (const a of s.git_accounts) account('git', a, v.git);
  for (const a of s.registry_accounts) account('registries', a, v.registries);
  for (const [group, list] of [
    ['git', s.config_git],
    ['registries', s.config_registries],
  ] as const) {
    for (const a of list) {
      push({
        id: `${group === 'git' ? 'GitConfig' : 'RegistryConfig'}:${a.domain}/${a.username}`,
        group,
        kind: group === 'git' ? 'Git account' : 'Registry account',
        name: `${a.username} @ ${a.domain}`,
        target: 'none',
        target_name: '',
        choices: ['skip'],
        choice: 'skip',
        warnings: [{ code: 'accountFromConfig', params: { domain: a.domain, username: a.username } }],
      });
    }
  }

  // variables: secrets at the root (a secret one is masked for a key that is not an admin's)
  for (const x of s.variables) {
    const warnings: ImportWarning[] = [];
    const masked = x.is_secret && (!s.admin || /^#+$/.test(x.value));
    if (masked) warnings.push({ code: 'valueMasked', params: { name: x.name } });
    const ok = SECRET_NAME.test(x.name);
    if (!ok) warnings.push({ code: 'nameUnread', params: { name: x.name } });
    if (x.value.length > VALUE_MAX) warnings.push({ code: 'valueTooLong', params: { name: x.name } });
    const exists = v.secrets.has(secretKey('/', x.name));
    if (exists) warnings.push({ code: 'secretExists' });
    const can = ok && !masked && x.value.length <= VALUE_MAX;
    // one that Vigil has and no import from this tool made is left out unless the person asks for it
    const suggested = can && !(exists && foreign.has(secretKey('/', x.name)));
    push(
      {
        id: `Variable:${x.name}`,
        group: 'secrets',
        kind: 'Variable',
        name: x.name,
        target: 'Secret',
        target_name: secretKey('/', x.name),
        detail: { code: 'secretAt', params: { key: secretKey('/', x.name) } },
        choices: can ? ['import', 'skip'] : ['skip'],
        choice: suggested ? 'import' : 'skip',
        warnings,
      },
      x.value,
    );
  }

  // build machines: an AWS builder becomes one; a server builder is its server; an address is Komodo's own agent
  const machines = new Set(v.machines);
  for (const b of s.builders) {
    if (str(b.config.type) !== 'Aws') continue;
    const id = `Builder:${b.id}`;
    let n = v.imported.get(id)?.present ? v.imported.get(id)!.name : machineName(b.name);
    if (!v.imported.get(id)?.present) for (let i = 2; machines.has(n); i++) n = `${machineName(b.name).slice(0, 58)}-${i}`;
    machines.add(n);
    push(
      {
        id,
        group: 'builds',
        kind: 'Builder',
        name: b.name,
        target: 'BuildMachine',
        target_name: n,
        detail: { code: 'awsMachine' },
        choices: ['import', 'skip'],
        choice: 'import',
        warnings: [{ code: 'machineImage' }],
      },
      [b.config, b.description],
    );
  }

  // builds
  for (const b of s.builds) {
    const id = `Build:${b.id}`;
    const warnings: ImportWarning[] = [];
    const builder = s.builders.find((x) => x.id === b.config.builder_id);
    const btype = str(builder?.config.type);
    if (!builder) warnings.push({ code: 'noBuilder' });
    else if (btype === 'Url') warnings.push({ code: 'builderAddress', params: { name: builder.name } });
    const target_name = name('Build', b.name, warnings, id);
    const folder = folderFor(buildFolder(target_name), id, warnings);
    const out = buildOf(s, b, undefined, { rules, folder });
    if (out.secrets.length) warnings.push({ code: 'valuesToSecrets', params: { n: out.secrets.length } });
    warnings.push(...out.warnings);
    const repo = repoOf(s, b.config);
    const server =
      btype === 'Server' ? serverRow(strs(builder?.config.params?.server_ids ?? builder?.config.params?.server_id)[0] ?? '') : undefined;
    push(
      {
        id,
        group: 'builds',
        kind: 'Build',
        name: b.name,
        target: 'Build',
        target_name,
        detail: { code: 'build', params: { repo: shownRepo(repo) || '-' } },
        choices: ['import', 'skip'],
        choice: 'import',
        warnings,
        hand_over: true,
        ...(server ? { server_row: server } : {}),
        ...(folder ? { folder } : {}),
      },
      [b.config, b.description],
    );
  }

  // stacks and deployments: apps (one already in Vigil under its name, or running its project there, can be merged)
  const mergeable = (server: string | undefined, project: string | undefined, appName: string) => {
    const at = server ? landsIn.get(server) : undefined;
    return v.apps.filter((a) => a.name === appName || (!!at && !!project && a.server_id === at && a.project === project));
  };
  for (const k of s.stacks) {
    const id = `Stack:${k.id}`;
    const warnings: ImportWarning[] = [];
    const server = serverRow(str(k.config.server_id));
    if (str(k.config.swarm_id)) warnings.push({ code: 'swarmNotImported' });
    else if (!server) warnings.push({ code: 'noServer' });
    const merge = mergeable(server, projectOf(k), k.name);
    const target_name = name('App', k.name, warnings, id);
    const folder = folderFor(appFolder(target_name), id, warnings);
    const out = appOfStack(s, k, undefined, { rules, folder });
    warnings.push(...out.warnings, ...leakWarning(out.config));
    const detail: ImportDetail =
      out.config.source === 'git'
        ? { code: 'gitApp', params: { repo: shownRepo(out.config as unknown as { git_provider: string; repo: string }) } }
        : out.config.source === 'host'
          ? { code: 'hostApp', params: { directory: out.config.directory } }
          : { code: 'composeApp' };
    push(
      {
        id,
        group: 'apps',
        kind: 'Stack',
        name: k.name,
        target: 'App',
        target_name,
        detail,
        choices: merge.length ? ['import', 'merge', 'skip'] : ['import', 'skip'],
        choice: 'import',
        ...(merge.length ? { merge_options: merge.map((a) => ({ id: a.id, name: a.name })) } : {}),
        warnings,
        hand_over: true,
        ...(server ? { server_row: server } : {}),
        ...(folder ? { folder } : {}),
      },
      [k.config, k.description],
    );
  }
  for (const k of s.deployments) {
    const id = `Deployment:${k.id}`;
    const warnings: ImportWarning[] = [];
    const server = serverRow(str(k.config.server_id));
    if (str(k.config.swarm_id)) warnings.push({ code: 'swarmNotImported' });
    else if (!server) warnings.push({ code: 'noServer' });
    const merge = mergeable(undefined, undefined, k.name);
    const target_name = name('App', k.name, warnings, id);
    const folder = folderFor(appFolder(target_name), id, warnings);
    const out = appOfDeployment(s, k, undefined, { rules, folder });
    warnings.push(...out.warnings);
    // the container its first deploy sets aside and replaces is the one the source names: said by name
    if (server && out.container) warnings.push({ code: 'takesContainer', params: { name: out.container.slice(0, 200) } });
    const image = out.build ? (findIn(s, 'Build', out.build)?.name ?? '-') : out.config.service?.image || '-';
    push(
      {
        id,
        group: 'apps',
        kind: 'Deployment',
        name: k.name,
        target: 'App',
        target_name,
        detail: { code: 'imageApp', params: { image } },
        choices: merge.length ? ['import', 'merge', 'skip'] : ['import', 'skip'],
        choice: 'import',
        ...(merge.length ? { merge_options: merge.map((a) => ({ id: a.id, name: a.name })) } : {}),
        warnings,
        hand_over: true,
        ...(server ? { server_row: server } : {}),
        ...(folder ? { folder } : {}),
      },
      [k.config, k.description],
    );
  }

  // workflows: repos, procedures, actions
  for (const k of s.repos) {
    const id = `Repo:${k.id}`;
    const warnings: ImportWarning[] = [];
    const server = serverRow(str(k.config.server_id));
    if (!server) warnings.push({ code: 'noServer' });
    const target_name = name('Workflow', k.name, warnings, id);
    const folder = folderFor(workflowFolder(target_name), id, warnings);
    const out = workflowOfRepo(k, undefined, { rules, folder });
    if (out.secrets.length || out.rewritten) warnings.push({ code: 'repoEnv', params: { n: out.secrets.length + out.rewritten } });
    warnings.push(...out.warnings);
    if (str(k.config.builder_id)) warnings.push({ code: 'repoBuild' });
    push(
      {
        id,
        group: 'workflows',
        kind: 'Repo',
        name: k.name,
        target: 'Workflow',
        target_name,
        detail: {
          code: 'checkoutWorkflow',
          params: { repo: shownRepo({ git_provider: str(k.config.git_provider), repo: str(k.config.repo) }) || '-' },
        },
        choices: ['import', 'skip'],
        choice: 'import',
        warnings,
        hand_over: true,
        ...(server ? { server_row: server } : {}),
        ...(folder ? { folder } : {}),
      },
      [k.config, k.description],
    );
  }
  for (const k of s.procedures) {
    const id = `Procedure:${k.id}`;
    const warnings: ImportWarning[] = [];
    // as many stages and steps as the workflow takes (workflowOfProcedure), each read once
    let stagesKept = 0;
    for (const st of stagesOf(k)) {
      let kept = false;
      for (const e of executionsOf(st)) {
        // The preview only needs the call kind. Resolving each target here scans entire resource lists for unused params.
        const type = str(e?.execution?.type, 100);
        if (type === 'None') continue;
        const mapping = executionMapping(type);
        if ('skip' in mapping) warnings.push(mapping.skip);
        else {
          kept = true;
          if (type.startsWith('Batch')) warnings.push({ code: 'callPattern', params: { call: type } });
        }
      }
      if (kept) stagesKept++;
    }
    warnings.push(...scheduleOf(k.config).warnings);
    const target_name = name('Workflow', k.name, warnings, id);
    push(
      {
        id,
        group: 'workflows',
        kind: 'Procedure',
        name: k.name,
        target: 'Workflow',
        target_name,
        detail: { code: 'callsWorkflow', params: { n: stagesKept } },
        choices: ['import', 'skip'],
        choice: 'import',
        warnings,
        hand_over: true,
      },
      [k.config, k.description],
    );
  }
  for (const k of s.actions) {
    const id = `Action:${k.id}`;
    const warnings: ImportWarning[] = [{ code: 'scriptToPort' }, ...scheduleOf(k.config).warnings];
    const target_name = name('Workflow', k.name, warnings, id);
    push(
      {
        id,
        group: 'workflows',
        kind: 'Action',
        name: k.name,
        target: 'Workflow',
        target_name,
        detail: { code: 'scriptWorkflow' },
        choices: ['import', 'skip'],
        choice: 'import',
        warnings,
        hand_over: true,
      },
      [k.config, k.description],
    );
  }

  // resource syncs: blueprints, skipped unless asked (their files are TOML)
  for (const k of s.syncs) {
    const id = `ResourceSync:${k.id}`;
    const warnings: ImportWarning[] = [{ code: 'tomlSync' }];
    if (bool(k.config.managed) || bool(k.config.delete)) warnings.push({ code: 'syncManages' });
    const target_name = name('Blueprint', k.name, warnings, id);
    push(
      {
        id,
        group: 'blueprints',
        kind: 'ResourceSync',
        name: k.name,
        target: 'Blueprint',
        target_name,
        detail: { code: 'blueprintGit', params: { repo: shownRepo(repoOf(s, k.config)) || '-' } },
        choices: ['import', 'skip'],
        choice: 'skip',
        warnings,
        hand_over: true,
      },
      [k.config, k.description],
    );
  }

  // alerters: notification channels
  for (const k of s.alerters) {
    const id = `Alerter:${k.id}`;
    const warnings: ImportWarning[] = [];
    const target_name = name('NotificationChannel', k.name, warnings, id);
    const folder = folderFor(channelFolder(target_name), id, warnings);
    const out = channelOfAlerter(k, undefined, { folder });
    warnings.push(...out.warnings, ...(out.secrets.length ? [{ code: 'endpointSecret' as const }] : []));
    push(
      {
        id,
        group: 'channels',
        kind: 'Alerter',
        name: k.name,
        target: 'NotificationChannel',
        target_name,
        detail: { code: 'channel', params: { type: out.config.endpoint.type } },
        choices: ['import', 'skip'],
        choice: 'import',
        warnings,
        ...(folder ? { folder } : {}),
      },
      [k.config, k.description],
    );
  }

  if (s.people)
    push({
      id: 'People:all',
      group: 'people',
      kind: 'User',
      name: String(s.people),
      target: 'none',
      target_name: '',
      detail: { code: 'people', params: { n: s.people } },
      choices: ['skip'],
      choice: 'skip',
      warnings: [{ code: 'peopleNotImported', params: { n: s.people } }],
    });
  return { rows, notes };
}

/** a procedure's stages and a stage's steps, as many as a workflow takes */
const stagesOf = (k: KResource): any[] => (Array.isArray(k.config.stages) ? k.config.stages.slice(0, 200) : []);
const executionsOf = (st: any): any[] => (Array.isArray(st?.executions) ? st.executions.slice(0, 100) : []);

/** a build machine's name from a builder's (BUILD_MACHINE_NAME: lower case letters, digits and -) */
const machineName = (n: string) =>
  slugify(n)
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|(?<!-)-+$/g, '')
    .slice(0, 63) || 'builder';

/**
 * The leak scanner's verdict on an app's own text, set by the importer (a scan needs Core's scanner: modules/importer.ts
 * sets it once at boot, so this file stays free of Core). Counts only.
 */
let scanLeaks: (config: Record<string, unknown>) => number = () => 0;
export const setLeakCounter = (f: typeof scanLeaks) => void (scanLeaks = f);
const leakWarning = (config: Record<string, unknown>): ImportWarning[] => {
  const n = scanLeaks(config);
  return n ? [{ code: 'leaks', params: { n } }] : [];
};

// ------------------------------------------------------------------ apps
/** the compose project a stack runs as: its project name, else the name it was deployed under, else its name */
export const projectOf = (k: KResource) => str(k.config.project_name) || str(k.info.deployed_project_name) || k.name;

/** a stack's or build's repository: its own fields, or those of the Repo it links */
function repoOf(s: KomodoSnapshot, c: Record<string, any>) {
  const linked = str(c.linked_repo) ? findIn(s, 'Repo', str(c.linked_repo)) : undefined;
  const g = linked ? linked.config : c;
  return {
    git_provider: str(g.git_provider) || 'github.com',
    git_https: bool(g.git_https, true),
    git_account: str(g.git_account),
    repo: str(g.repo),
    branch: str(g.branch) || 'main',
    commit: str(g.commit),
  };
}

export interface AppOut {
  config: Record<string, any> & { source: string; repo: string; directory: string; service?: Record<string, any> };
  secrets: { path: string; name: string; value: string }[];
  warnings: ImportWarning[];
  /** a deployment's build (its Komodo id), when its image is one */
  build?: string;
  /** the container a deployment runs as (taken over at its first deploy) */
  container?: string;
}

/** A Komodo stack as a Vigil app. `into`: what its texts may name, and its secrets' folder (its name's by default). Pure. */
export function appOfStack(s: KomodoSnapshot, k: KResource, r: Resolver | undefined, into: Into = NOWHERE): AppOut {
  const c = k.config;
  const warnings: ImportWarning[] = [];
  const folder = into.folder ?? appFolder(k.name);
  const w = rewriter(into.rules);
  const env = envToSecrets(c.environment, folder, { rules: into.rules, file: 'compose' });
  w.env(env);
  warnings.push(...env.warnings);
  if (env.values.length) warnings.push({ code: 'valuesToSecrets', params: { n: env.values.length } });
  const repo = repoOf(s, c);
  const onHost = bool(c.files_on_host);
  const git = !onHost && !!repo.repo;
  const source = onHost ? 'host' : git ? 'git' : 'vigil';
  const compose = w.text(c.file_contents);
  const wrapper = w.text(c.compose_cmd_wrapper);
  const before_deploy = cmd(c.pre_deploy, w);
  const after_deploy = cmd(c.post_deploy, w);
  warnings.push(...w.warnings());
  // files on the host or in git: Komodo's own copy of them (what it last read) says whether they use [[VAR]]
  if (source !== 'vigil') {
    const files = [
      ...(Array.isArray(k.info.remote_contents) ? k.info.remote_contents : []),
      ...(Array.isArray(k.info.deployed_contents) ? k.info.deployed_contents : []),
    ];
    const n = files.slice(0, 100).reduce((a: number, f: any) => a + countVariables(f?.contents), 0);
    if (n) warnings.push({ code: 'filesStillSay', params: { n } });
  }
  if (bool(c.auto_update)) warnings.push({ code: 'autoUpdateOff' });
  const server = r?.server(str(c.server_id));
  const config = {
    source,
    server_id: server?.id ?? '',
    project_name: projectOf(k),
    links: strs(c.links, 50),
    compose: source === 'vigil' ? compose : '',
    environment: env.environment,
    directory: source === 'host' || source === 'git' ? str(c.run_directory, 4096) : '',
    files: strs(c.file_paths, 50),
    env_file: str(c.env_file_path) || '.env',
    env_files: (Array.isArray(c.additional_env_files) ? c.additional_env_files : [])
      .slice(0, 50)
      .map((f: any) => (typeof f === 'string' ? { path: f, track: true } : { path: str(f?.path, 4096), track: bool(f?.track, true) }))
      .filter((f: { path: string }) => f.path),
    pull: bool(c.auto_pull, true),
    compose_build: bool(c.run_build),
    recreate: bool(c.destroy_before_deploy) ? 'always' : 'changed',
    untracked_services: strs(c.ignore_services, 100),
    up_args: strs(c.extra_args, 100),
    build_args: strs(c.build_extra_args, 100),
    command_wrapper: wrapper,
    command_wrapper_for: strs(c.compose_cmd_wrapper_include, 50),
    before_deploy,
    after_deploy,
    registry: str(c.registry_provider),
    registry_account: str(c.registry_account),
    check_updates: bool(c.poll_for_updates),
    // off until Komodo no longer updates it (the hand-over), so the two never update it at once
    auto_update: false,
    auto_update_scope: bool(c.auto_update_all_services) ? 'all' : 'changed',
    auto_update_except: strs(c.auto_update_skip_services, 100),
    skip_secret_interp: bool(c.skip_secret_interp),
    secret_path: folder,
    ...(git ? { ...repo, checkout_dir: str(c.clone_path, 4096), fresh_clone: bool(c.reclone) } : { repo: '' }),
    alerts_on: bool(c.send_alerts, true),
  };
  return { config, secrets: env.values, warnings };
}

const SIGNALS = new Set(['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGTERM']);
const RESTARTS = new Set(['no', 'on-failure', 'always', 'unless-stopped']);
/** A Komodo deployment (one container) as a Vigil image app. Pure. */
export function appOfDeployment(s: KomodoSnapshot, k: KResource, r: Resolver | undefined, into: Into = NOWHERE): AppOut {
  const c = k.config;
  const warnings: ImportWarning[] = [];
  const folder = into.folder ?? appFolder(k.name);
  const w = rewriter(into.rules);
  const env = envToSecrets(c.environment, folder, { rules: into.rules, file: 'container' });
  w.env(env);
  warnings.push(...env.warnings);
  if (env.values.length) warnings.push({ code: 'valuesToSecrets', params: { n: env.values.length } });
  const image = c.image && typeof c.image === 'object' ? c.image : {};
  const fromBuild = image.type === 'Build' ? str(image.params?.build_id ?? image.params?.build) : '';
  const build = fromBuild ? findIn(s, 'Build', fromBuild) : undefined;
  if (build) warnings.push({ code: 'imageFromBuild', params: { build: build.name } });
  const labels = w.text(c.labels);
  const command = w.text(c.command);
  warnings.push(...w.warnings());
  if (bool(c.auto_update)) warnings.push({ code: 'autoUpdateOff' });
  const container = str(c.custom_name, 255) || k.name;
  const restart = str(c.restart);
  const signal = str(c.termination_signal);
  const server = r?.server(str(c.server_id));
  const config = {
    source: 'image',
    server_id: server?.id ?? '',
    links: strs(c.links, 50),
    environment: env.environment,
    service: {
      name: slugify(k.name).replace(/^[^a-z0-9]+/, '') || 'app',
      image: build ? '' : str(image.params?.image, 1000),
      build_id: build ? (r?.id('Build', build.id) ?? '') : '',
      build_version: build ? version(image.params?.version) : { major: 0, minor: 0, patch: 0 },
      redeploy_after_build: false,
      container_name: container,
      ports: str(c.ports),
      volumes: str(c.volumes),
      networks: str(c.network) || 'bridge',
      restart: RESTARTS.has(restart) ? restart : 'unless-stopped',
      command,
      labels,
      replicas: Math.max(0, Math.min(1000, Math.trunc(num(c.replicas, 1)))),
      stop_signal: SIGNALS.has(signal) ? signal : 'SIGTERM',
      stop_timeout_s: Math.max(0, Math.min(3600, Math.trunc(num(c.termination_timeout, 10)))),
    },
    registry_account: str(c.image_registry_account),
    check_updates: bool(c.poll_for_updates),
    auto_update: false,
    up_args: strs(c.extra_args, 100),
    skip_secret_interp: bool(c.skip_secret_interp),
    secret_path: folder,
    alerts_on: bool(c.send_alerts, true),
    directory: '',
    repo: '',
  };
  return { config, secrets: env.values, warnings, build: build?.id, container };
}

// ------------------------------------------------------------------ builds and build machines
/** A Komodo build as a Vigil build (secret build arguments as secrets in the build's folder). Pure. */
export function buildOf(s: KomodoSnapshot, k: KResource, r: Resolver | undefined, into: Into = NOWHERE) {
  const c = k.config;
  const w = rewriter(into.rules);
  const builder = s.builders.find((x) => x.id === c.builder_id);
  const btype = str(builder?.config.type);
  const serverId = btype === 'Server' ? strs(builder?.config.params?.server_ids ?? builder?.config.params?.server_id)[0] : undefined;
  const secretArgs = envToSecrets(c.secret_args, into.folder ?? buildFolder(k.name), { explicit: true, rules: into.rules });
  w.env(secretArgs);
  const before_build = cmd(c.pre_build, w);
  const dockerfile = w.text(c.dockerfile);
  const build_args = w.text(c.build_args);
  const labels = w.text(c.labels);
  const regs = Array.isArray(c.image_registry)
    ? c.image_registry
    : c.image_registry && typeof c.image_registry === 'object'
      ? [c.image_registry]
      : [];
  const { git_provider, git_https, git_account, repo, branch, commit } = repoOf(s, c);
  return {
    config: {
      server_id: serverId ? (r?.server(serverId)?.id ?? '') : '',
      build_machine: btype === 'Aws' && builder ? (r?.name('Builder', builder.id) ?? '') : '',
      version: version(c.version),
      bump_version: bool(c.auto_increment_version, true),
      image_name: str(c.image_name, 500),
      image_tag: str(c.image_tag, 200),
      tag_latest: bool(c.include_latest_tag, true),
      tag_version: bool(c.include_version_tags, true),
      tag_commit: bool(c.include_commit_tag, true),
      links: strs(c.links, 50),
      git_provider,
      git_https,
      git_account,
      repo,
      branch,
      commit,
      files_on_host: bool(c.files_on_host),
      build_path: str(c.build_path, 4096) || '.',
      dockerfile_path: str(c.dockerfile_path, 4096) || 'Dockerfile',
      registries: regs
        .slice(0, 20)
        .map((x: any) => ({ domain: str(x?.domain, 253), account: str(x?.account, 200), organization: str(x?.organization, 200) }))
        .filter((x: { domain: string }) => x.domain),
      skip_secret_interp: bool(c.skip_secret_interp),
      use_buildx: bool(c.use_buildx),
      extra_args: strs(c.extra_args, 100),
      before_build,
      dockerfile,
      build_args,
      secret_args: secretArgs.environment,
      labels,
    },
    secrets: secretArgs.values,
    warnings: [...secretArgs.warnings, ...w.warnings()],
  };
}

/** An AWS builder as a build machine (Vigil's agent on the instance: its AMI must run Vigil's agent). Pure. */
export function machineOfBuilder(k: KResource) {
  const p = k.config.params ?? {};
  return {
    kind: 'aws' as const,
    description: k.description.slice(0, 500),
    region: str(p.region, 50) || 'us-east-1',
    instance_type: str(p.instance_type, 50) || 'c5.2xlarge',
    disk_gb: Math.max(8, Math.min(16384, Math.trunc(num(p.volume_gb, 20)))),
    // never the source's machine image or boot script: the image runs the old tool's agent, the script
    // runs as root on every machine a build starts, and a build machine is handed Core's git and registry tokens
    ami_id: '',
    subnet_id: str(p.subnet_id, 100),
    key_pair_name: str(p.key_pair_name, 255),
    assign_public_ip: bool(p.assign_public_ip, true),
    reach_by_public_ip: bool(p.use_public_ip),
    security_group_ids: strs(p.security_group_ids, 20),
    user_data: '',
  };
}

// ------------------------------------------------------------------ workflows
/** A schedule as Vigil reads it, or why not (Komodo writes English and Cron schedules, as Vigil does). Pure. */
function scheduleOf(c: Record<string, any>): {
  schedules: { format: 'English' | 'Cron'; schedule: string; timezone: string; enabled: boolean }[];
  warnings: ImportWarning[];
} {
  const schedule = str(c.schedule, 500).trim();
  if (!schedule) return { schedules: [], warnings: [] };
  const format = str(c.schedule_format) === 'Cron' ? 'Cron' : 'English';
  const tz = str(c.schedule_timezone, 100);
  if (nextRuns(format, schedule, tz, 1).error) return { schedules: [], warnings: [{ code: 'scheduleUnread', params: { schedule } }] };
  return { schedules: [{ format, schedule, timezone: tz, enabled: true }], warnings: [{ code: 'scheduleOff' }] };
}

type Mapped =
  | { call: string; params: Record<string, unknown>; pattern?: boolean; skip?: undefined }
  | { skip: ImportWarning; call?: undefined; pattern?: undefined };
interface CallMap {
  /** Vigil's call */
  call: string;
  /** the Komodo param naming the target, the target's Komodo kind, and Vigil's param for it */
  key?: string;
  kind?: string;
  vkey?: string;
  /** params passed on as they are (`from:to` renames one) */
  pass?: string[];
  extra?: Record<string, unknown>;
}
const on = (call: string, key: string, kind: string, vkey: string, more: Partial<CallMap> = {}): CallMap => ({
  call,
  key,
  kind,
  vkey,
  ...more,
});
const app = (call: string, key: 'stack' | 'deployment', more: Partial<CallMap> = {}) =>
  on(call, key, key === 'stack' ? 'Stack' : 'Deployment', 'app', more);
const server = (call: string, more: Partial<CallMap> = {}) => on(call, 'server', 'Server', 'server', more);
/**
 * Komodo's executions and Vigil's: the same work under Vigil's names, the target named as Vigil names it. A `Batch…`
 * call names a `pattern` instead (it then matches the names in Vigil). `null`: no counterpart (the step is left out
 * and the preview says so). docs/site/operations/import.md lists this table.
 */
export const EXECUTION_MAP: Record<string, CallMap | null> = {
  None: null,
  DeployStack: app('DeployApp', 'stack'),
  BatchDeployStack: { call: 'DeployApp' },
  DeployStackIfChanged: app('DeployApp', 'stack', { extra: { only_if_changed: true } }),
  BatchDeployStackIfChanged: { call: 'DeployApp', extra: { only_if_changed: true } },
  PullStack: app('PullApp', 'stack'),
  BatchPullStack: { call: 'PullApp' },
  StartStack: app('StartApp', 'stack'),
  RestartStack: app('RestartApp', 'stack'),
  StopStack: app('StopApp', 'stack'),
  DestroyStack: app('DestroyApp', 'stack'),
  BatchDestroyStack: { call: 'DestroyApp' },
  RunStackService: app('RunAppService', 'stack', { pass: ['service', 'command'] }),
  Deploy: app('DeployApp', 'deployment'),
  BatchDeploy: { call: 'DeployApp' },
  PullDeployment: app('PullApp', 'deployment'),
  StartDeployment: app('StartApp', 'deployment'),
  RestartDeployment: app('RestartApp', 'deployment'),
  StopDeployment: app('StopApp', 'deployment'),
  DestroyDeployment: app('DestroyApp', 'deployment'),
  BatchDestroyDeployment: { call: 'DestroyApp' },
  RunBuild: on('RunBuild', 'build', 'Build', 'build'),
  BatchRunBuild: { call: 'RunBuild' },
  CancelBuild: on('CancelBuild', 'build', 'Build', 'build'),
  CloneRepo: on('RunWorkflow', 'repo', 'Repo', 'workflow'),
  PullRepo: on('RunWorkflow', 'repo', 'Repo', 'workflow'),
  BatchCloneRepo: { call: 'RunWorkflow' },
  BatchPullRepo: { call: 'RunWorkflow' },
  RunProcedure: on('RunWorkflow', 'procedure', 'Procedure', 'workflow'),
  BatchRunProcedure: { call: 'RunWorkflow' },
  RunAction: on('RunWorkflow', 'action', 'Action', 'workflow'),
  BatchRunAction: { call: 'RunWorkflow' },
  RunSync: on('ApplyBlueprint', 'sync', 'ResourceSync', 'blueprint'),
  CommitSync: on('SaveToBlueprint', 'sync', 'ResourceSync', 'blueprint'),
  TestAlerter: on('TestNotificationChannel', 'alerter', 'Alerter', 'channel'),
  SendAlert: { call: 'SendAlert', pass: ['level', 'message', 'details'] },
  StartContainer: server('StartContainer', { pass: ['container'] }),
  RestartContainer: server('RestartContainer', { pass: ['container'] }),
  PauseContainer: server('PauseContainer', { pass: ['container'] }),
  UnpauseContainer: server('UnpauseContainer', { pass: ['container'] }),
  StopContainer: server('StopContainer', { pass: ['container'] }),
  DestroyContainer: server('DestroyContainer', { pass: ['container'] }),
  StartAllContainers: server('StartAllContainers'),
  RestartAllContainers: server('RestartAllContainers'),
  PauseAllContainers: server('PauseAllContainers'),
  UnpauseAllContainers: server('UnpauseAllContainers'),
  StopAllContainers: server('StopAllContainers'),
  PruneContainers: server('PruneContainers'),
  DeleteNetwork: server('DeleteNetwork', { pass: ['name:network'] }),
  PruneNetworks: server('PruneNetworks'),
  DeleteImage: server('DeleteImage', { pass: ['name:image'] }),
  PruneImages: server('PruneImages'),
  DeleteVolume: server('DeleteVolume', { pass: ['name:volume'] }),
  PruneVolumes: server('PruneVolumes'),
  PruneDockerBuilders: server('PruneBuildCache'),
  PruneBuildx: server('PruneBuildCache'),
  PruneSystem: server('PruneSystem'),
  ClearRepoCache: { call: 'ClearGitCache' },
  GlobalAutoUpdate: { call: 'RunAutoUpdates' },
  RotateAllServerKeys: { call: 'RotateAllServerKeys' },
  Sleep: { call: 'Sleep', pass: ['duration_ms'] },
  // no counterpart: pausing an app (Vigil stops instead), a repository built on a builder, cancelling a procedure or
  // an action (Vigil cancels a run by its id), Komodo's own database and keys, swarms (not imported)
  PauseStack: null,
  UnpauseStack: null,
  PauseDeployment: null,
  UnpauseDeployment: null,
  BuildRepo: null,
  BatchBuildRepo: null,
  CancelRepoBuild: null,
  CancelProcedure: null,
  CancelAction: null,
  BackupCoreDatabase: null,
  RotateCoreKeys: null,
  RemoveSwarmNodes: null,
  UpdateSwarmNode: null,
  RemoveSwarmStacks: null,
  RemoveSwarmServices: null,
  CreateSwarmConfig: null,
  RotateSwarmConfig: null,
  RemoveSwarmConfigs: null,
  CreateSwarmSecret: null,
  RotateSwarmSecret: null,
  RemoveSwarmSecrets: null,
};

function executionMapping(type: string): CallMap | { skip: ImportWarning } {
  const mapped = Object.hasOwn(EXECUTION_MAP, type) ? EXECUTION_MAP[type] : undefined;
  return mapped ?? { skip: { code: 'callNotMapped', params: { call: type || '?' } } };
}

/**
 * One Komodo execution as a Vigil call step's call and params, or why it is left out. `r` undefined: planning (the
 * targets are assumed to come over; only calls with no counterpart are said). Pure.
 */
export function mapExecution(s: KomodoSnapshot, e: { type?: unknown; params?: any }, r: Resolver | undefined): Mapped {
  const type = str(e?.type, 100);
  const m = executionMapping(type);
  if ('skip' in m) return m;
  const p = (e.params && typeof e.params === 'object' ? e.params : {}) as Record<string, unknown>;
  const params: Record<string, unknown> = { ...(m.extra ?? {}) };
  for (const f of m.pass ?? []) {
    const [from, to] = f.split(':') as [string, string?];
    const val = p[from];
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean')
      params[to ?? from] = typeof val === 'string' ? val.slice(0, 4096) : val;
  }
  if (type.startsWith('Batch')) return { call: m.call, params: { ...params, pattern: str(p.pattern, 500) }, pattern: true };
  if (!m.key) return { call: m.call, params };
  const ref = str(p[m.key], 500);
  const found = findIn(s, m.kind!, ref);
  if (!r) return { call: m.call, params: { ...params, [m.vkey!]: found?.name ?? ref } };
  const named = found ? (m.kind === 'Server' ? r.server(found.id)?.name : r.name(m.kind!, found.id)) : undefined;
  if (!named) return { skip: { code: 'callTargetMissing', params: { name: found?.name ?? ref } } };
  return { call: m.call, params: { ...params, [m.vkey!]: named } };
}

/** A procedure as a workflow: a stage of one execution is a call step, of several a parallel group (they ran at once). */
export function workflowOfProcedure(s: KomodoSnapshot, k: KResource, r: Resolver) {
  const warnings: ImportWarning[] = [];
  const steps: Record<string, unknown>[] = [];
  for (const st of stagesOf(k)) {
    const leaves: Record<string, unknown>[] = [];
    for (const ex of executionsOf(st)) {
      if (str(ex?.execution?.type) === 'None') continue;
      const m = mapExecution(s, ex?.execution ?? {}, r);
      if (m.skip) {
        warnings.push(m.skip);
        continue;
      }
      leaves.push({
        kind: 'call',
        name: '',
        enabled: bool(ex?.enabled, true) && bool(st?.enabled, true),
        continue_on_error: false,
        call: m.call,
        params: m.params,
        targets: '',
      });
    }
    if (!leaves.length) continue;
    if (leaves.length === 1) steps.push({ ...leaves[0], name: str(st?.name, 120) });
    else
      steps.push({ kind: 'parallel', name: str(st?.name, 120), enabled: bool(st?.enabled, true), continue_on_error: false, steps: leaves });
  }
  const sched = scheduleOf(k.config);
  warnings.push(...sched.warnings);
  return {
    config: {
      steps,
      schedules: sched.schedules,
      // off as a whole until Komodo's schedule is off (the hand-over), so the work never runs twice
      schedules_enabled: false,
      alert_on_schedule: bool(k.config.schedule_alert),
      alert_on_failure: bool(k.config.failure_alert, true),
      webhook_enabled: false,
    },
    warnings: dedupe(warnings),
  };
}

/** A repo as a workflow of one checkout step on its server (its environment as secrets in the workflow's folder). */
export function workflowOfRepo(k: KResource, r: Resolver | undefined, into: Into = NOWHERE) {
  const c = k.config;
  const server = r?.server(str(c.server_id));
  const w = rewriter(into.rules);
  const env = envToSecrets(c.environment, into.folder ?? workflowFolder(k.name), { rules: into.rules });
  // Komodo takes a folder of its own or any path on the server; a checkout stays inside the agent's folder
  const path = str(c.path, 4096).trim();
  const inside = !/^[/~]|(^|[\\/])\.\.([\\/]|$)/.test(path);
  const pull = cmd(c.on_pull, w);
  const clone = cmd(c.on_clone, w);
  const commands = [
    clone.command && clone.command !== pull.command ? `# Komodo ran this after the first clone (on_clone):\n${clone.command}` : '',
    pull.command,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    config: {
      steps: [
        {
          kind: 'checkout',
          name: 'Check out',
          enabled: true,
          continue_on_error: false,
          server: server?.name ?? '',
          git_provider: str(c.git_provider) || 'github.com',
          git_https: bool(c.git_https, true),
          git_account: str(c.git_account),
          repo: str(c.repo, 500),
          branch: str(c.branch, 200) || 'main',
          commit: str(c.commit, 100),
          path: inside ? path : '',
          commands,
        },
      ],
      schedules_enabled: false,
      webhook_enabled: false,
    },
    secrets: env.values,
    /** the `[[NAME]]`s of its environment that name a variable (the environment itself is not written by a checkout) */
    rewritten: env.rewritten,
    warnings: [...env.warnings, ...w.warnings(), ...(inside ? [] : [{ code: 'settingLeft' as const, params: { setting: 'path' } }])],
  };
}

/** The words that open an imported Action's script (code stays English, as logs do). */
const ACTION_HEADER = (name: string) =>
  [
    `// Imported from Komodo (the Action "${name.replace(/[\r\n]/g, ' ')}"). This step is turned off.`,
    "// Komodo's `komodo` client is not Vigil's `vigil` client: port the calls below (the API reference, in your",
    "// account's menu, lists Vigil's), then turn the step on. Nothing here ran during the import.",
    '',
  ].join('\n');

/** An action as a workflow of one script step, turned off; its arguments (KEY=value) become inputs without values. */
export function workflowOfAction(k: KResource) {
  const c = k.config;
  const sched = scheduleOf(c);
  const format = str(c.arguments_format);
  const inputs =
    !format || format === 'KeyValue'
      ? parseEnv(str(c.arguments))
          .filter((a) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(a.key))
          .slice(0, 50)
          .map((a) => ({
            name: a.key,
            default: '',
            description: "One of the Komodo Action's arguments: give its value when you run the workflow.",
          }))
      : [];
  return {
    config: {
      inputs,
      steps: [
        {
          kind: 'script',
          name: 'Script',
          enabled: false,
          continue_on_error: false,
          source: ACTION_HEADER(k.name) + str(c.file_contents, 512 * 1024),
          timeout_s: 3600,
        },
      ],
      schedules: sched.schedules,
      schedules_enabled: false,
      alert_on_schedule: bool(c.schedule_alert),
      alert_on_failure: bool(c.failure_alert, true),
      webhook_enabled: false,
    },
    warnings: sched.warnings,
  };
}

/** A resource sync as a blueprint of the same files: never managing, never deleting, until a person says so. Pure. */
export function blueprintOfSync(s: KomodoSnapshot, k: KResource) {
  const c = k.config;
  return {
    config: {
      ...repoOf(s, c),
      files_on_host: bool(c.files_on_host),
      paths: strs(c.resource_path, 50),
      managed: false,
      delete: false,
      only_tags: strs(c.match_tags, 50),
      include_secrets: false,
      file_contents: '',
    },
  };
}

// ------------------------------------------------------------------ notification channels
/** Komodo's alert types and Vigil's (the same name where Vigil has the type; an app's for a stack's or deployment's). */
const ALERT_MAP: Record<string, string> = {
  Test: 'Test',
  SwarmUnhealthy: 'SwarmUnhealthy',
  ServerUnreachable: 'ServerUnreachable',
  ServerCpu: 'ServerCpu',
  ServerMem: 'ServerMem',
  ServerDisk: 'ServerDisk',
  ServerVersionMismatch: 'ServerVersionMismatch',
  ContainerStateChange: 'ContainerStateChange',
  DeploymentStateChange: 'AppStateChange',
  StackStateChange: 'AppStateChange',
  DeploymentImageUpdateAvailable: 'AppImageUpdateAvailable',
  StackImageUpdateAvailable: 'AppImageUpdateAvailable',
  DeploymentAutoUpdated: 'AppAutoUpdated',
  StackAutoUpdated: 'AppAutoUpdated',
  AwsBuilderTerminationFailed: 'BuildMachineLeftRunning',
  ResourceSyncPendingUpdates: 'BlueprintChangesPending',
  BuildFailed: 'BuildFailed',
  ProcedureFailed: 'WorkflowFailed',
  ActionFailed: 'WorkflowFailed',
  ScheduleRun: 'ScheduleRun',
  Custom: 'Custom',
};
const TARGET_KIND: Record<string, string> = {
  Stack: 'App',
  Deployment: 'App',
  Server: 'Server',
  Build: 'Build',
  Repo: 'Workflow',
  Procedure: 'Workflow',
  Action: 'Workflow',
  ResourceSync: 'Blueprint',
  Alerter: 'NotificationChannel',
};

/** An alerter as a notification channel: its address (or Pushover's token and user) a secret it names. Pure. */
export function channelOfAlerter(k: KResource, r: Resolver | undefined, into: { folder?: string } = {}) {
  const c = k.config;
  const warnings: ImportWarning[] = [];
  const ep = c.endpoint && typeof c.endpoint === 'object' ? c.endpoint : {};
  const type = ['Custom', 'Slack', 'Discord', 'Ntfy', 'Pushover'].includes(str(ep.type)) ? str(ep.type) : 'Custom';
  const url = str(ep.params?.url, 4096);
  const folder = into.folder ?? channelFolder(k.name);
  const secrets: { path: string; name: string; value: string }[] = [];
  const params: Record<string, unknown> = {};
  if (type === 'Pushover') {
    // Komodo keeps Pushover as one address (…/messages.json?token=…&user=…); Vigil keeps the token and the user key
    let token = '';
    let user = '';
    try {
      const u = new URL(url);
      token = u.searchParams.get('token') ?? '';
      user = u.searchParams.get('user') ?? '';
    } catch {
      // not a URL: no token in it
    }
    if (token) secrets.push({ path: folder, name: 'TOKEN', value: token });
    if (user) secrets.push({ path: folder, name: 'USER', value: user });
    params.token = token ? secretRef(secretKey(folder, 'TOKEN')) : '';
    params.chat_id = user ? secretRef(secretKey(folder, 'USER')) : '';
  } else {
    if (url) secrets.push({ path: folder, name: 'URL', value: url });
    params.url = url ? secretRef(secretKey(folder, 'URL')) : '';
    if (type === 'Ntfy' && str(ep.params?.email)) params.email = str(ep.params.email, 500);
  }
  const types = strs(c.alert_types, 100);
  const mapped = [
    ...new Set(types.map((t) => ALERT_MAP[t]).filter((t): t is string => !!t && (ALERT_TYPES as readonly string[]).includes(t))),
  ];
  const lost = types.filter((t) => !ALERT_MAP[t]);
  if (lost.length) warnings.push({ code: 'alertTypesUnmapped', params: { types: lost.join(', ').slice(0, 300) } });
  const targets = (list: unknown) =>
    (Array.isArray(list) ? list : []).slice(0, 500).flatMap((t: any) => {
      const vt = TARGET_KIND[str(t?.type)];
      if (!vt || !r) return [];
      const id = str(t?.type) === 'Server' ? r.server(str(t?.id))?.id : r.id(str(t?.type), str(t?.id));
      return id ? [{ type: vt, id }] : [];
    });
  const windows = (Array.isArray(c.maintenance_windows) ? c.maintenance_windows : []).slice(0, 50).flatMap((w: unknown) => {
    const p = MaintenanceWindowSchema.safeParse(w);
    return p.success ? [p.data] : [];
  });
  // off until a person has looked at where it sends: turned on, every alert it listens for goes to the
  // address the source gave
  warnings.push({ code: 'channelOff' });
  return {
    config: {
      enabled: false,
      endpoint: { type, params },
      // types Vigil has no counterpart for are left out; a list with nothing left would send every type: Test only then
      alert_types: mapped.length || !types.length ? mapped : ['Test'],
      resources: targets(c.resources),
      skip_resources: targets(c.except_resources),
      maintenance_windows: windows,
    },
    secrets,
    warnings,
  };
}

/** a variable as the secret it becomes */
export const secretOfVariable = (x: KVariable) => ({ path: '/', name: x.name, value: x.value, description: x.description.slice(0, 500) });

/** The choice for a row from what the person asked (a choice the row does not offer is its default). Pure. */
export function choiceFor(
  row: ImportRow,
  asked: { choice?: unknown; into?: unknown } | undefined,
): { choice: ImportChoice; into?: string } {
  const c =
    typeof asked?.choice === 'string' && (row.choices as string[]).includes(asked.choice) ? (asked.choice as ImportChoice) : row.choice;
  if (c !== 'merge') return { choice: c };
  const into =
    typeof asked?.into === 'string' && row.merge_options?.some((o) => o.id === asked.into) ? asked.into : row.merge_options?.[0]?.id;
  return into ? { choice: 'merge', into } : { choice: row.choices.includes('import') ? 'import' : 'skip' };
}
