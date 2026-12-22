/**
 * Secrets and provider accounts as executions need them: `${{ secrets.NAME }}` interpolation over Vigil's secret store
 * (secret-store.ts) and Core's own secrets, the secret values to redact, and the token for a git or registry account
 * (from the store, then Core's config; never sent to the browser).
 *
 * What `${{ secrets.NAME }}` resolves to, most specific first:
 *   1. Core's own secrets (its environment, VIGIL_SECRET_*);
 *   2. a value handed to this one run (`overlay`: a CI job's, never stored);
 *   3. the value for the server or swarm the work runs on (an override);
 *   4. the value in the resource's secret environment;
 *   5. the base value.
 * A bare name is looked for in the resource's folder (`secret_path`), then in each folder above it; `${{ secrets['/a/b/NAME'] }}`
 * names one folder. What is left unresolved goes to the agent as written, which fills in its own secrets.
 *
 * An opened value lives in the Interpolator that asked for it, so for one execution: nothing in this process keeps a
 * secret's value between two of them.
 */
import type { GitSource, RegistryAuth, Resource, ResourceType, User } from '@vigil/shared';
import {
  BASE_ENV,
  commandSecrets,
  joinCommand,
  interpolate,
  interpolateForCompose,
  redact,
  referencedVariables,
  RESOURCE_TYPES,
  lineBreakRefusal,
  refWithLineBreak,
  scriptEscape,
  secretForms,
  secretKey,
  type Interpolated,
  SECRET_REF_START,
  hasSecretRef,
  secretRef,
  imageRegistry,
} from '@vigil/shared';
import { connection, serverOfPeer } from './agents.ts';
import { core } from './core.ts';
import { canSecret } from './permissions.ts';
import { keyRefusal, limitedKey } from './key-scope.ts';
import { findResource, onSave, quietField, runnerFor, savedLastByAdmin } from './resources.ts';
import { everyStoredSecretValue, findEnv, listEnvs, lookup, openVersion, usesOf, type Lookup, type SecretEnv } from './secret-store.ts';
import { HttpError } from './users.ts';
import { isSealedStored, openStored } from './vault.ts';
import { runValues } from './run-values.ts';

/** Where a value applies: one server or one swarm. */
export interface VariableScope {
  type: 'Server' | 'Swarm';
  id: string;
}

/**
 * The scopes a resource runs in, most specific first: a swarm resource's swarm, then its server. A resource on
 * neither (or a call made for no resource) gets the environment's and the base values only.
 */
export function scopeOf(o: { server_id?: string; swarm_id?: string } | undefined): VariableScope[] {
  if (!o) return [];
  const out: VariableScope[] = [];
  if (o.swarm_id) out.push({ type: 'Swarm', id: o.swarm_id });
  if (o.server_id) out.push({ type: 'Server', id: o.server_id });
  return out;
}

/** What of a config says where its secrets come from. */
export interface SecretsOf {
  server_id?: string;
  swarm_id?: string;
  /** its own environment (a slug); empty: its swarm's or server's */
  secret_environment?: string;
  /** the folder a bare name is looked for in first */
  secret_path?: string;
}
export interface SecretContext {
  /** the environment's id; `base` when none is set */
  env_id: string;
  /** the slug asked for, when no environment has it (a deleted one): nothing of the store resolves until it is fixed */
  env_missing?: string;
  path: string;
  scopes: VariableScope[];
}

/**
 * The environment and folder a resource reads its secrets from: its own `secret_environment`, else its swarm's, else
 * its server's, else the base values only; its own `secret_path`, else the root.
 */
export function secretContext(o: SecretsOf | undefined, scopes: VariableScope[] = scopeOf(o)): SecretContext {
  let slug = o?.secret_environment || '';
  if (!slug) {
    for (const s of scopes) {
      const r = s?.id ? findResource(s.type, s.id) : undefined;
      slug = ((r?.config as SecretsOf | undefined)?.secret_environment ?? '') || '';
      if (slug) break;
    }
  }
  const env = slug ? findEnv(slug) : undefined;
  return { env_id: env?.id ?? BASE_ENV, ...(slug && !env ? { env_missing: slug } : {}), path: o?.secret_path || '/', scopes };
}

interface Resolved {
  value: string;
  is_secret: boolean;
  /** every secret value that went into it (itself, and each secret it refers to) */
  secrets: string[];
}
export interface InterpolatorOptions {
  /** the config that says the environment and the folder (an app's, a deployment's) */
  of?: SecretsOf;
  /**
   * Who the values are filled in for: Use is asked of them on every secret (and every secret one refers to). `null`
   * is nobody (whoever saved the resource is gone): nothing of the store resolves. Left out: Core's own work, not asked.
   */
  runner?: User | null;
  /** values for this one run, above every stored one (never kept) */
  overlay?: Map<string, { value: string; is_secret: boolean }>;
}
/** A secret refers to others at most this deep. */
export const REFERENCE_DEPTH = 5;

export class Interpolator {
  readonly secrets = new Set<string>();
  readonly missing = new Set<string>();
  /** secrets (by key) the runner may not use: left as written, and a deploy stops on them */
  readonly refused = new Set<string>();
  /** what was filled in from the store, by reference: the digests a deploy records */
  readonly used = new Map<string, { secret_id: string; env_id: string; digest: string; source: Lookup['source'] | 'core' | 'run' }>();
  private skip: boolean;
  private ctx: SecretContext;
  private of: SecretsOf | undefined;
  private runner: User | null | undefined;
  private overlay: InterpolatorOptions['overlay'];
  /** opened values, for this Interpolator's life only (one execution) */
  private cache = new Map<string, Resolved | null>();
  private refusedRefs = new Set<string>();
  private envs: Map<string, SecretEnv> | null = null;

  /** `scope`: where the work runs (scopeOf(config)); its own values are preferred over the environment's and the base ones */
  constructor(skip = false, scope: VariableScope | VariableScope[] = [], o: InterpolatorOptions = {}) {
    this.skip = skip;
    this.of = o.of;
    this.runner = o.runner;
    this.overlay = o.overlay;
    this.ctx = secretContext(o.of, Array.isArray(scope) ? scope : [scope]);
  }
  /** Where the work runs, once that is known (a build's builder is leased after its interpolator is made). */
  setScope(scope: VariableScope | VariableScope[]) {
    this.ctx = secretContext(this.of, Array.isArray(scope) ? scope : [scope]);
    this.cache.clear();
  }
  /** The environment this reads (for the run's note). */
  get context(): SecretContext {
    return this.ctx;
  }

  private envOf(id: string): SecretEnv | undefined {
    this.envs ??= new Map(listEnvs().map((e) => [e.id, e]));
    return this.envs.get(id);
  }

  /** One reference, from a folder: its value with every reference inside it filled in, or null when nothing has it. */
  private resolve(ref: string, from: string, chain: string[]): Resolved | null {
    const top = chain.length === 0;
    if (!ref.includes('/')) {
      const own = core.config.secrets[ref];
      if (own !== undefined) {
        // Use is asked of the runner here too, as of a base value of that name at the root (`base:/NAME`): Core's own
        // secrets live in no environment, so without this whoever may save a resource read every one of them, also
        // where Use is given by grant only
        if (this.runner !== undefined) {
          const key = secretKey('/', ref);
          const base = this.envOf(BASE_ENV);
          if (!this.runner || !base || !canSecret(this.runner, base, key, 'Operate')) {
            this.refused.add(key);
            if (top) this.refusedRefs.add(ref);
            return null;
          }
        }
        this.used.set(top ? ref : secretKey('/', ref), { secret_id: '', env_id: '', digest: '', source: 'core' });
        return { value: own, is_secret: true, secrets: own ? [own] : [] };
      }
      const given = this.overlay?.get(ref);
      if (given) {
        if (top) this.used.set(ref, { secret_id: '', env_id: '', digest: '', source: 'run' });
        return { value: given.value, is_secret: given.is_secret, secrets: given.is_secret && given.value ? [given.value] : [] };
      }
    }
    const ck = `${from}\u0000${ref}`;
    if (top && this.cache.has(ck)) return this.cache.get(ck)!;
    if (this.ctx.env_missing) return null;
    const hit = lookup(ref, { ...this.ctx, path: from });
    if (!hit) {
      if (top) this.cache.set(ck, null);
      return null;
    }
    const key = secretKey(hit.secret.path, hit.secret.name);
    if (this.runner !== undefined) {
      const env = this.envOf(hit.env_id);
      if (!this.runner || !env || !canSecret(this.runner, env, key, 'Operate')) {
        this.refused.add(key);
        if (top) this.refusedRefs.add(ref);
        return null;
      }
    }
    if (chain.includes(key))
      throw new HttpError(400, { code: 'err.secrets.referenceCycle', params: { chain: [...chain, key].join(' → ') } });
    if (chain.length >= REFERENCE_DEPTH)
      throw new HttpError(400, {
        code: 'err.secrets.referencesTooDeep',
        params: { chain: [...chain, key].join(' → '), depth: REFERENCE_DEPTH },
      });
    const raw = openVersion(hit.version);
    const inner = referencedVariables(raw);
    let value = raw;
    let is_secret = hit.secret.is_secret;
    const secrets: string[] = [];
    if (inner.length) {
      const vars = new Map<string, { value: string; is_secret: boolean }>();
      for (const n of inner) {
        const r = this.resolve(n, hit.secret.path, [...chain, key]);
        if (!r) continue;
        vars.set(n, { value: r.value, is_secret: r.is_secret });
        // a value that holds a secret is one, wherever it is printed
        if (r.is_secret) is_secret = true;
        secrets.push(...r.secrets);
      }
      value = interpolate(raw, vars).text;
    }
    if (is_secret && value) secrets.push(value);
    // by the reference as written (looked for again from the resource's folder), a referred one by its key
    this.used.set(top ? ref : key, { secret_id: hit.secret.id, env_id: hit.env_id, digest: hit.version.digest, source: hit.source });
    const out = { value, is_secret, secrets };
    if (top) this.cache.set(ck, out);
    return out;
  }

  /** The values a text's references resolve to here (only those it names are opened). */
  private varsFor(t: string): Map<string, { value: string; is_secret: boolean }> {
    const vars = new Map<string, { value: string; is_secret: boolean }>();
    for (const ref of referencedVariables(t)) {
      const r = this.resolve(ref, this.ctx.path, []);
      if (!r) continue;
      vars.set(ref, { value: r.value, is_secret: r.is_secret });
      for (const s of r.secrets) this.secrets.add(s);
    }
    return vars;
  }
  private note(r: Interpolated) {
    for (const m of r.missing) if (!this.refusedRefs.has(m)) this.missing.add(m);
  }

  /** interpolate one text; secrets used are remembered for redaction */
  text(t: string): string {
    if (this.skip || !t || !t.includes(SECRET_REF_START)) return t;
    const r: Interpolated = interpolate(t, this.varsFor(t));
    this.note(r);
    return r.text;
  }
  list(xs: string[]) {
    return xs.map((x) => this.text(x));
  }
  /**
   * One argument of a command line (`docker build`, `docker compose up`). The value is that argument or a
   * part of it, never a flag of its own: one that would start the argument with a dash is refused.
   */
  arg(word: string): string {
    if (this.skip || !word || !word.includes(SECRET_REF_START)) return word;
    const out = this.text(word);
    if (out.startsWith('-') && !word.startsWith('-')) {
      throw new HttpError(
        400,
        `The value of ${secretRef(referencedVariables(word)[0] ?? '')} starts with a dash where it begins an argument, so it would be read as an option: write the option yourself and the reference as its value (--label note=${secretRef(referencedVariables(word)[0] ?? 'NAME')})`,
      );
    }
    return out;
  }
  args(xs: string[]) {
    return xs.map((x) => this.arg(x));
  }
  /**
   * A command a shell runs on a server. No value is written into it: each reference becomes a variable
   * (shared `commandSecrets`), and the values go beside it as the environment of that one process. A value with any
   * character in it is data there. What nothing here resolves is handed to the agent by name (`own_env`: its own
   * secrets), with the reference as written as the value until then.
   */
  forCommand(
    t: string,
    shellMode = false,
  ): { command: string; shell_mode: boolean; env?: Record<string, string>; own_env?: Record<string, string> } {
    const asIs = { command: t, shell_mode: shellMode };
    if (this.skip || !t || !t.includes(SECRET_REF_START)) return asIs;
    // what the shell is given: the lines joined as the agent would join them, so both read one text
    const script = joinCommand(t, shellMode);
    const vars = this.varsFor(script);
    let r: ReturnType<typeof commandSecrets>;
    try {
      r = commandSecrets(script);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    if (!r.names.size) return asIs;
    const env: Record<string, string> = {};
    const own_env: Record<string, string> = {};
    for (const [ref, name] of r.names) {
      const v = vars.get(ref);
      if (v) {
        if (v.value.includes('\u0000'))
          throw new HttpError(400, `The value of ${secretRef(ref)} contains a NUL character, which no environment variable can hold`);
        env[name] = v.value;
        continue;
      }
      env[name] = secretRef(ref);
      if (!ref.includes('/')) own_env[name] = ref;
      if (!this.refusedRefs.has(ref)) this.missing.add(ref);
    }
    return { command: r.command, shell_mode: true, env, ...(Object.keys(own_env).length ? { own_env } : {}) };
  }
  /**
   * Text read line by line that compose does not read (a swarm app's environment, a build's arguments and
   * labels): filled like `text()`, but a value with a line break, which would be lines of its own there, is refused.
   */
  forLines(t: string, where: string): string {
    if (this.skip || !t || !t.includes(SECRET_REF_START)) return t;
    const broken = refWithLineBreak(t, this.varsFor(t));
    if (broken) throw new HttpError(400, lineBreakRefusal(broken, where));
    return this.text(t);
  }
  /**
   * A script's source (a workflow's script step), every value written so that it is text where it stands
   * and never code (shared `scriptEscape`): whoever may set a value writes no line of a script that runs on Core's host.
   */
  forScript(t: string): string {
    if (this.skip || !t || !t.includes(SECRET_REF_START)) return t;
    const vars = this.varsFor(t);
    const r: Interpolated = interpolate(t, new Map([...vars].map(([k, v]) => [k, { ...v, value: scriptEscape(v.value) }])));
    this.note(r);
    return r.text;
  }
  /**
   * Text compose reads (`'compose'`: a compose file; `'env'`: an env file), a secret's `$` written as `$$`
   * so compose neither cuts the value nor names its tail in a warning. Command lines, build args and `docker run -e`
   * take `text()`: the plain value.
   */
  forCompose(t: string, kind: 'compose' | 'env'): string {
    if (this.skip || !t || !t.includes(SECRET_REF_START)) return t;
    // every secret the text names is recorded for redaction first (varsFor), whether or not it can be
    // written: a call that goes on without it (a stop, a log read) uses the file the last deploy wrote, which holds them
    const vars = this.varsFor(t);
    let r: ReturnType<typeof interpolateForCompose>;
    try {
      r = interpolateForCompose(t, vars, kind);
    } catch (e) {
      // a secret that cannot be written there whole: refused, the message names the variable only
      throw new HttpError(400, (e as Error).message);
    }
    this.note(r);
    return r.text;
  }
  /** every secret value that may appear in output, including ones not referenced (they may leak via env), in every
   *  form compose and YAML print it back in ($ doubled, quoted) */
  redactList(extra: string[] = []): string[] {
    return [...new Set([...this.secrets, ...extra].filter((s) => s && s.length >= 3).flatMap(secretForms))];
  }

  /** Why nothing may be deployed with what this resolved, if so: an environment that is gone, a secret not the runner's to use. */
  blocked(): string | undefined {
    if (this.ctx.env_missing)
      return `The secret environment "${this.ctx.env_missing}" does not exist, so nothing was deployed. Choose another one in the settings (Secrets), or make it again.`;
    if (!this.refused.size) return undefined;
    const names = [...this.refused].join(', ');
    const ks = this.runner ? limitedKey(this.runner) : undefined;
    const who = ks ? `The API key ${ks.name}, which saved this last,` : this.runner ? this.runner.username : 'Whoever saved this last';
    return `${who} may not use ${names}, so nothing was deployed. Someone who may use ${this.refused.size > 1 ? 'them' : 'it'} saves this again, or an admin gives Use on ${this.refused.size > 1 ? 'them' : 'it'} (Secrets › Access).`;
  }
  /** "3 from Production, 1 for this server, 2 base values": where the values came from, names and counts only. */
  sourcesNote(): string {
    const by = new Map<string, string[]>();
    const add = (k: string, ref: string) => by.set(k, [...(by.get(k) ?? []), ref]);
    for (const [ref, u] of this.used) {
      if (u.source === 'core') add("Core's own secrets", ref);
      else if (u.source === 'run') add('the CI job, for this deploy only', ref);
      else if (u.source === 'override') add('this server or swarm', ref);
      else if (u.source === 'env') add(this.envOf(u.env_id)?.name ?? u.env_id, ref);
      else add('the base values', ref);
    }
    return [...by].map(([k, refs]) => `${refs.length} from ${k} (${refs.join(', ')})`).join('; ');
  }
  /** What a deploy that went well records: each stored secret it filled in, with the digest it went out with. */
  uses(): { ref: string; secret_id: string; env_id: string; digest: string }[] {
    return [...this.used]
      .filter(([, u]) => u.secret_id)
      .map(([ref, u]) => ({ ref, secret_id: u.secret_id, env_id: u.env_id, digest: u.digest }));
  }
}

/** The Interpolator for a resource's own work: its environment and folder, where it runs, filled in for its runner. */
export function interpolatorFor(
  r: Resource,
  o: { scope?: VariableScope[]; overlay?: InterpolatorOptions['overlay']; unchecked?: boolean } = {},
): Interpolator {
  const cfg = r.config as SecretsOf & { skip_secret_interp?: boolean };
  return new Interpolator(!!cfg.skip_secret_interp, o.scope ?? scopeOf(cfg), {
    of: cfg,
    runner: o.unchecked ? undefined : runnerFor(r),
    overlay: o.overlay ?? runValues(r),
  });
}

/**
 * The secrets (and Core's own secrets) a text names, for fields where a secret must not go (a check's
 * address is sent wherever its writer points it). Plain values are not listed, unless one refers to a secret.
 */
export function secretNamesIn(text: string, scope: VariableScope | VariableScope[] = [], of?: SecretsOf): string[] {
  const names = referencedVariables(text ?? '');
  if (!names.length) return [];
  const ctx = secretContext(of, Array.isArray(scope) ? scope : [scope]);
  const isSecret = (ref: string, from: string, depth: number): boolean => {
    if (!ref.includes('/') && core.config.secrets[ref] !== undefined) return true;
    const hit = lookup(ref, { ...ctx, path: from });
    if (!hit) return false;
    if (hit.secret.is_secret) return true;
    if (depth >= REFERENCE_DEPTH) return false;
    return referencedVariables(hit.version.value).some((n) => isSecret(n, hit.secret.path, depth + 1));
  };
  return names.filter((n) => isSecret(n, ctx.path, 0));
}

/**
 * Where a resource's own secrets go: its environment and its folder. `may`: whether this person may write a new
 * name there (asked of a name no pattern would single out).
 */
export function secretPlace(config: unknown, user?: User): { env: SecretEnv | undefined; path: string; may: boolean } {
  const ctx = secretContext(config as SecretsOf);
  const env = ctx.env_missing ? undefined : listEnvs().find((e) => e.id === ctx.env_id);
  return { env, path: ctx.path, may: !!env && !!user && canSecret(user, env, secretKey(ctx.path, 'NEW_NAME'), 'Manage') };
}

/** Every text of a config, at any depth. */
function textsOf(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') {
    if (hasSecretRef(v)) out.push(v);
  } else if (Array.isArray(v)) for (const x of v) textsOf(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) textsOf(x, out);
  return out;
}

/**
 * Use, asked at save: whoever saves a resource may use every secret its config names in its environment (and every
 * secret those refer to). They become who it runs as, so the same is asked again of them at every run.
 */
export function checkSecretUse(config: unknown, user: User) {
  const cfg = (config ?? {}) as SecretsOf & { skip_secret_interp?: boolean };
  if (cfg.skip_secret_interp) return;
  const texts = textsOf(config);
  if (!texts.length) return;
  const ip = new Interpolator(false, scopeOf(cfg), { of: cfg, runner: user });
  for (const t of texts) ip.text(t);
  if (ip.context.env_missing && ip.missing.size)
    throw new HttpError(400, { code: 'err.secrets.noEnvironment', params: { env: ip.context.env_missing } });
  const ks = limitedKey(user);
  if (ip.refused.size && ks) throw keyRefusal(ks, `it may not use ${[...ip.refused].join(', ')}, which this names`);
  if (ip.refused.size)
    throw new HttpError(403, { code: 'err.secrets.mayNotUse', params: { names: [...ip.refused].join(', '), n: ip.refused.size } });
}
const quietChange = (prev: object, next: object) =>
  Object.entries(next).every(([k, x]) => quietField(k) || JSON.stringify(x) === JSON.stringify((prev as Record<string, unknown>)[k]));
/** Every type's save asks it (modules/index.ts registers this once). */
export function registerSecretUseCheck() {
  for (const type of RESOURCE_TYPES)
    onSave(type as ResourceType, (next, prev, user) => {
      // a limited key's change of what runs nothing leaves who the resource runs as (resources.ts updateConfig)
      if (prev && limitedKey(user) && quietChange(prev.config as object, next.config as object)) return;
      checkSecretUse(next.config, user);
    });
}

/**
 * The names a resource was deployed with whose value is another now: looked for again by the reference as written,
 * in the resource's environment and folder as they are now, and compared by digest (nothing is opened).
 */
export function changedSecrets(r: Resource): string[] {
  const uses = usesOf({ type: r.type, id: r.id });
  if (!uses.length) return [];
  const cfg = r.config as SecretsOf;
  const ctx = secretContext(cfg);
  if (ctx.env_missing) return uses.map((u) => u.ref);
  return uses.filter((u) => lookup(u.ref, ctx)?.version.digest !== u.deployed_digest).map((u) => u.ref);
}

// ------------------------------------------------------------------ provider accounts
/**
 * Where a Core-held account token (a stored git or registry account, or one from Core's config) would go.
 * Core itself and its own host may have them; another server's agent only when an admin (or the platform) last
 * saved that server. Otherwise a non-admin who adds a server of their own reads every token they can name off it.
 * An agent's own accounts are its own: the spec goes without the token and the agent fills it in, as before.
 */
export interface TokenTo {
  /** the server whose agent gets the spec; `ADMIN_PEER` for Core's own requests and for peers only admins make and point (a Url or Aws builder) */
  server: string | undefined;
  /** told the account (user@domain) whose token was kept back, to say so in the run */
  withheld?: (account: string) => void;
  /**
   * What the spec is for (an app, build, repo or sync, and the repo it links). The GitHub App reads a
   * repository only when an admin (or Vigil) saved each of them last; with none named, it is not used.
   */
  resources?: Resource[];
}
export const ADMIN_PEER = '\u0000admin-peer';

export function mayHoldCoreTokens(server: string | undefined): boolean {
  if (server === ADMIN_PEER) return true;
  const s = server ? findResource('Server', server) : undefined;
  if (!s) return false;
  // Core's own host: the tokens are in this process already
  if (connection(s.id)?.kind === 'local') return true;
  return runnerFor(s)?.id === 'System';
}

/** The peers of build machines, which only admins make and point (build-machines.ts leaseFor marks them). */
const adminPeers = new WeakSet<object>();
export const markAdminPeer = (peer: object) => void adminPeers.add(peer);
/**
 * The same rule asked of a connection when a call leaves on it: a build machine's admin peer, or the agent of a
 * server that may hold Core's tokens now. A peer Core does not know as either holds none.
 */
export function peerMayHoldCoreTokens(peer: object): boolean {
  if (adminPeers.has(peer)) return true;
  const server = serverOfPeer(peer);
  return !!server && mayHoldCoreTokens(server);
}

/**
 * The mark gitSource puts on a GitSource the GitHub App covers. A Symbol: no JSON (a request's body, a
 * sync file, a stored config) can carry one, so only Core's own code places it, and it never leaves Core as it is.
 */
export const APP_MARK = Symbol('vigil.github_app');
export interface AppCover {
  installation: number;
  /** owner/name */
  repo: string;
  /** the app's host, and whether it is reached over https */
  host: string;
  https: boolean;
}
export type MarkedGitSource = GitSource & { [APP_MARK]?: AppCover };

/** A held entry for the GitHub App kept back because of who saved the resource, not where it runs. */
const APP_HELD = '\u0000app\u0000';

/** What a run says about tokens kept back from a server (empty when none were). */
export function withheldNote(held: string[], server: string | undefined): string {
  if (!held.length) return '';
  const name = server ? (findResource('Server', server)?.name ?? server) : 'this server';
  const forServer = [...new Set(held.filter((h) => !h.startsWith(APP_HELD)))];
  const forSaver = [...new Set(held.filter((h) => h.startsWith(APP_HELD)))].map((h) => h.slice(APP_HELD.length).split('\u0000'));
  const out: string[] = [];
  if (forServer.length) {
    out.push(
      `Not sent to ${name}: the token${forServer.length === 1 ? '' : 's'} of ${forServer.join(', ')}. Core sends its accounts' tokens only to servers an admin set up (${name} was last saved by someone who is not an admin). ${name}'s agent uses the account from its own config if it has it; otherwise this goes without a login.`,
    );
  }
  for (const [owner, resource, by] of forSaver) {
    out.push(
      resource
        ? `Not sent to ${name}: the token of the GitHub App on ${owner}. The app reads a repository only for what an admin saved last, and ${resource} was last saved by ${by}, who is not an admin. Once an admin saves ${resource}, it is read with the app; until then this goes without a login.`
        : `Not sent to ${name}: the token of the GitHub App on ${owner}. The app reads a repository only for an app, build, repo or blueprint an admin saved last; this goes without a login.`,
    );
  }
  return out.join(' ');
}

const gate = (token: string | undefined, account: string, to: TokenTo) => {
  if (!token) return undefined;
  if (mayHoldCoreTokens(to.server)) return token;
  to.withheld?.(account);
  return undefined;
};

/** What a stored account's token is sealed for (the vault's purpose, bound to each blob). */
export const GIT_TOKEN_PURPOSE = 'git-account.token';
export const REGISTRY_TOKEN_PURPOSE = 'registry-account.token';
/** A stored account's token, opened only when it will be sent (a withheld one is never opened). */
function storedToken(sealed: string, purpose: string, account: string, to: TokenTo): string | undefined {
  if (!sealed) return undefined;
  if (!mayHoldCoreTokens(to.server)) return gate(sealed, account, to);
  try {
    return openStored(sealed, purpose);
  } catch {
    throw new HttpError(500, { code: 'err.secrets.coreCannotOpenTheStoredToken', params: { account } });
  }
}

/** Rotation (modules/vault-rotate.ts): every stored account token sealed again with the current key. */
export function resealStoredTokens(re: (stored: string, purpose: string) => string) {
  for (const [table, purpose] of [
    ['git_accounts', GIT_TOKEN_PURPOSE],
    ['registry_accounts', REGISTRY_TOKEN_PURPOSE],
  ] as const) {
    for (const r of core.db.all<{ id: string; token: string }>(`SELECT id, token FROM ${table} WHERE token != ''`)) {
      if (!isSealedStored(r.token)) continue;
      const next = re(r.token, purpose);
      if (next !== r.token) core.db.run(`UPDATE ${table} SET token = ? WHERE id = ?`, next, r.id);
    }
  }
}

/** The order: an account in the store, then one in Core's config (VIGIL_GIT_PROVIDERS). */
export function gitToken(domain: string, username: string, to: TokenTo): string | undefined {
  if (!username) return undefined;
  const d = domain || 'github.com';
  const row = core.db.get<{ token: string }>('SELECT token FROM git_accounts WHERE domain = ? AND username = ?', d, username);
  if (row) return storedToken(row.token, GIT_TOKEN_PURPOSE, `${username}@${d}`, to);
  return gate(
    core.config.git_providers.find((p) => p.domain === d)?.accounts.find((a) => a.username === username)?.token || undefined,
    `${username}@${d}`,
    to,
  );
}

/**
 * A commit message someone typed, made safe for `git commit -m`: control characters (escapes, NUL, CR) dropped,
 * trailing spaces and runs of blank lines trimmed, at most 4000 characters. Empty after that: the fallback.
 */
export function commitMessage(message: unknown, fallback: string): string {
  if (typeof message !== 'string') return fallback;
  const clean = message
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000)
    .trim();
  return clean || fallback;
}

/**
 * The scheme a stored account (or one in Core's config) sets for its host: a token goes only over it,
 * never over plain http because a resource says `git_https: false`. Undefined when no such account is known here.
 */
export function accountHttps(domain: string, username: string): boolean | undefined {
  if (!username) return undefined;
  const d = domain || 'github.com';
  const row = core.db.get<{ https: number }>('SELECT https FROM git_accounts WHERE domain = ? AND username = ?', d, username);
  if (row) return row.https !== 0;
  const conf = core.config.git_providers.find((p) => p.domain === d);
  if (conf?.accounts.some((a) => a.username === username)) return conf.https !== false;
  return undefined;
}

export function gitSource(
  o: { git_provider: string; git_https: boolean; git_account: string; repo: string; branch: string; commit?: string },
  to: TokenTo,
): GitSource {
  const src: MarkedGitSource = {
    provider: o.git_provider || 'github.com',
    https: o.git_https,
    repo: o.repo,
    branch: o.branch || 'main',
    commit: o.commit || undefined,
    username: o.git_account || undefined,
    // none here: the agent fills it from its own config when it has the account
    token: gitToken(o.git_provider || 'github.com', o.git_account, to),
  };
  // a stored account's token goes over the scheme its account sets, whatever the resource says
  if (src.token) {
    const https = accountHttps(src.provider, o.git_account);
    if (https !== undefined) src.https = https;
  }
  // no account named: the GitHub App's installation for the repository's owner, when one covers it. Its token is
  // made just before the spec leaves Core (RpcPeer.prepare), only for this mark and only for a peer that
  // may hold Core's tokens then.
  const cover = !o.git_account && o.repo ? appCover?.(src.provider, o.repo) : undefined;
  if (cover) {
    const owner = cover.repo.split('/')[0];
    // and only for what an admin saved last (each resource the spec is for)
    const unsaved = (to.resources ?? []).map((r) => ({ r, s: savedLastByAdmin(r) })).find((x) => !x.s.ok);
    if (!mayHoldCoreTokens(to.server)) to.withheld?.(`the GitHub App on ${owner}`);
    else if (!to.resources?.length) to.withheld?.(`${APP_HELD}${owner}\u0000\u0000`);
    else if (unsaved) to.withheld?.(`${APP_HELD}${owner}\u0000${unsaved.r.name}\u0000${unsaved.s.by ?? 'someone'}`);
    else {
      // cloned from the app's host by owner/name, so the agent builds the URL and nothing in the address
      // as written decides where the token goes
      src.provider = cover.host;
      src.repo = cover.repo;
      src.https = cover.https;
      src[APP_MARK] = cover;
    }
  }
  // a login goes with it (an account's token, the app's mark, or an account the agent fills in): a full address must
  // be on the provider's host, read as the agent and git read it, with nothing that could read as a second host
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src.repo) || src.repo.startsWith('git@')) {
    const at = (() => {
      if (/[\\\s]/.test(src.repo)) return '';
      try {
        return new URL(src.repo.replace(/^git@([^:/]+):/, 'ssh://$1/')).host;
      } catch {
        return '';
      }
    })();
    const login = o.git_account || src.token || src[APP_MARK];
    if (login && at.toLowerCase() !== src.provider.toLowerCase())
      throw new HttpError(400, {
        code: 'err.secrets.theVIsForProviderThe',
        params: { account: o.git_account || 'none', provider: src.provider, at: at || 'none' },
      });
    // with no login, the address is the one host (the agent refuses a source that names two), as it
    // always was the host cloned from
    if (!login && at) src.provider = at;
  }
  return src;
}

/** Which GitHub App installation covers a repository (set by modules/github-app.ts). */
let appCover: ((provider: string, repo: string) => AppCover | undefined) | null = null;
export const setGithubAppCover = (f: typeof appCover) => void (appCover = f);

/**
 * A registry login for an account: its token from the store, then Core's config (VIGIL_IMAGE_REGISTRIES). With
 * neither, the account is sent without a token and the agent fills it from its own config, or pulls anonymously
 * when it has none either (never a login with a username and no password).
 */
export function registryAuth(domain: string, username: string, to: TokenTo): RegistryAuth | undefined {
  if (!username) return undefined;
  const d = domain || 'docker.io';
  const row = core.db.get<{ token: string }>('SELECT token FROM registry_accounts WHERE domain = ? AND username = ?', d, username);
  if (row) return { domain: d, username, token: storedToken(row.token, REGISTRY_TOKEN_PURPOSE, `${username}@${d}`, to) ?? '' };
  const fromConfig = core.config.image_registries.find((p) => p.domain === d)?.accounts.find((a) => a.username === username)?.token;
  return { domain: d, username, token: gate(fromConfig, `${username}@${d}`, to) ?? '' };
}

/** Find a registry account for an image reference by its registry (shared's `imageRegistry`: `Ghcr.io/…` is ghcr.io). */
export function registryForImage(image: string, account: string | undefined, to: TokenTo): RegistryAuth | undefined {
  return account ? registryAuth(imageRegistry(image), account, to) : undefined;
}

/** Providers and their account names (never tokens), merged by domain: the store, Core's config, and more. */
export interface ProviderList {
  domain: string;
  https?: boolean;
  accounts: { username: string }[];
}
export function mergeProviders(
  into: ProviderList[],
  more: { domain: string; https?: boolean; accounts: { username: string }[] }[],
  git: boolean,
) {
  for (const p of more) {
    let e = into.find((x) => x.domain === p.domain);
    if (!e) {
      e = git ? { domain: p.domain, https: p.https !== false, accounts: [] } : { domain: p.domain, accounts: [] };
      into.push(e);
    }
    for (const a of p.accounts)
      if (a.username && !e.accounts.some((x) => x.username === a.username)) e.accounts.push({ username: a.username });
  }
  return into;
}

/**
 * a deploy that refers to a name nobody defined stops at its Variables stage (it never ships the text
 * reference to the app as a value). The line says which, and what to do.
 */
export function undefinedVariables(names: Iterable<string>): string {
  const list = [...names];
  const many = list.length > 1;
  return `${list.join(', ')} ${many ? 'are' : 'is'} not defined, so nothing was deployed. Define ${many ? 'them' : 'it'} under Secrets (in this environment, or as a base value), or take ${list.map((n) => secretRef(n)).join(', ')} out of the config.`;
}

/**
 * every secret value Core holds, in any environment and for any server (and Core's own), with what each held
 * within the last day: for redacting what a whole server shows, such as a container's inspect, where Core cannot
 * tell which resource's config put a value there.
 */
export function everySecretValue(): string[] {
  const out = new Set<string>(everyStoredSecretValue());
  for (const v of Object.values(core.config.secrets)) if (v) out.add(v);
  return [...out];
}

/** The names of `missing` the server's agent does not hold as its own secrets (it fills those in itself). */
export async function undefinedHere(missing: Iterable<string>, server_id: string): Promise<string[]> {
  const { agentSecretNames } = await import('./modules/servers.ts');
  const local = new Set(await agentSecretNames(server_id).catch(() => [] as string[]));
  return [...missing].filter((n) => !local.has(n));
}

/**
 * A search over log lines: the secrets are hidden first, then the terms are matched on what the reader
 * may see, so a term never says whether a line holds a secret's value (matched before hiding, a search for a guess
 * answers yes or no). Every log search a person, a key or an MCP client can make goes through here. No terms: every
 * line.
 */
export function searchRedacted<T extends { text: string }>(
  lines: T[],
  secrets: string[],
  terms: unknown,
  combinator: 'And' | 'Or' | undefined,
  invert: boolean | undefined,
): T[] {
  const shown = redactDeep(lines, secrets);
  const ts = (Array.isArray(terms) ? terms : []).map((t) => String(t).toLowerCase()).filter(Boolean);
  if (!ts.length) return shown;
  return shown.filter((l) => {
    const text = String(l.text ?? '').toLowerCase();
    const hit = combinator === 'And' ? ts.every((t) => text.includes(t)) : ts.some((t) => text.includes(t));
    return invert ? !hit : hit;
  });
}

/** Redact every string leaf of a value (an inspect, a list of log lines) of the secrets given. */
export function redactDeep<T>(v: T, secrets: string[]): T {
  if (!secrets.length) return v;
  if (typeof v === 'string') return redact(v, secrets) as T;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, secrets)) as T;
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = redactDeep(x, secrets);
    return out as T;
  }
  return v;
}
