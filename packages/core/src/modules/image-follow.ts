/**
 * Following newer tags (a deployment's `follow_tag`, an app's `follow_tags`): Core lists the image's repository tags
 * from its registry (registry.ts, through the address guard), the rule picks the highest newer tag
 * (shared/image-tags.ts), and the update is reported where digest updates are ("1.29.3 → 1.29.4"), with the image's
 * release notes link from its OCI labels. Applying it changes only what Vigil holds: a deployment's image, a UI
 * app's compose text, or an app variable that carries the tag. A tag written in a git or on-host compose file is
 * reported (and alerted), never rewritten.
 */
import type { AppTagUpdate, FileContents, RegistryAuth, Resource } from '@vigil/shared';
import {
  composeImageAt,
  composeImageLine,
  envValue,
  pickNewerTag,
  releaseNotesUrl,
  rewriteComposeTag,
  rewriteEnvValue,
  splitImageRef,
} from '@vigil/shared';
import { expandComposeText, readComposeEnv } from '@vigil/shared/compose-env';
import { agent, isConnected } from '../agents.ts';
import { core } from '../core.ts';
import { listTags, registryTrust } from '../registry.ts';

type App = Resource<'App'>;

export interface TagFollow {
  from?: string;
  to?: string;
  error?: string;
  truncated?: boolean;
}

/**
 * The registry hosts an admin trusts, from Core's settings (VIGIL_REGISTRY_ALLOW) and the registry
 * accounts (made by admins in Settings, or named in VIGIL_IMAGE_REGISTRIES / VIGIL_IMAGE_REGISTRIES).
 */
function trustFromCore() {
  registryTrust.allow = core.config.registry_allow;
  registryTrust.accountHosts = () => [
    ...core.db.all<{ domain: string }>('SELECT DISTINCT domain FROM registry_accounts').map((r) => r.domain),
    ...core.config.image_registries.filter((p) => p.accounts.length).map((p) => p.domain),
  ];
}

/** The newer tag a rule picks for an image (none when it is the newest), or why there is none to say. */
export async function followTag(
  image: string,
  rule: string,
  o: { prereleases?: boolean; auth?: RegistryAuth; fresh?: boolean },
): Promise<TagFollow> {
  const ref = splitImageRef(image);
  if (!ref) return { error: `${image} is not an image reference` };
  if (ref.digest) return { error: `${image} is pinned by digest: there is no tag to follow` };
  const from = ref.tag || 'latest';
  // an account goes only to the registry it is for
  const auth = o.auth && (o.auth.domain || 'docker.io') === ref.domain ? o.auth : undefined;
  trustFromCore();
  try {
    const { tags, truncated } = await listTags(image, auth, { fresh: o.fresh });
    const pick = pickNewerTag(from, tags, rule, { prereleases: o.prereleases });
    // a list cut short holds no newer tag as far as it goes: that is not "none"
    const cut =
      truncated && !pick.tag && !pick.error
        ? `${ref.domain} lists more tags of ${ref.repository} than Vigil reads (${tags.length}): a newer one may be past them`
        : undefined;
    return { from, to: pick.tag, error: pick.error ?? cut, truncated: truncated || undefined };
  } catch (e) {
    return { from, error: (e as Error).message };
  }
}

/**
 * The pollers' update checks, a few at a time, each given at most `ms` before the poller goes on (the
 * check itself is bounded too: a registry request 20 s, a tag list 60 s, the server's digest check 60 s), so one
 * registry that never answers holds up no other resource's check.
 */
export async function eachBounded<T>(items: T[], f: (x: T) => Promise<void>, o: { atOnce?: number; ms?: number } = {}): Promise<void> {
  const atOnce = o.atOnce ?? 4;
  const ms = o.ms ?? 150_000;
  let next = 0;
  const one = async (x: T) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // each check records its own outcome on its app
    await Promise.race([f(x).catch(() => {}), new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
  };
  await Promise.all(
    Array.from({ length: Math.min(atOnce, items.length) }, async () => {
      while (next < items.length) await one(items[next++]!);
    }),
  );
}

/** The release notes link of an image on a server (its OCI source label), read from the image there. Never fetched. */
export async function releaseNotesOf(server: string, image: string): Promise<string | undefined> {
  if (!server || !isConnected(server)) return undefined;
  try {
    const i = await agent(server).call('docker.image.inspect', { name: image }, { timeout: 15_000 });
    return releaseNotesUrl(i?.Config?.Labels);
  } catch {
    return undefined;
  }
}

/** Where an app's compose files write a service's image: the last one that does wins, as compose merges them. */
function imageLine(files: FileContents[], service: string) {
  let at: ReturnType<typeof composeImageAt> = { kind: 'none', why: `${service}'s image is not written in its compose files` };
  let file = '';
  for (const f of files) {
    const x = composeImageAt(f.contents, service);
    if (x.kind !== 'none' || x.found) {
      at = x;
      file = f.path;
    }
  }
  return { at, file };
}

/**
 * The whole image a deploy of an app would start for a service, from its files and environment: its variables filled in
 * with their values or their defaults (`fill` does Vigil's own references). Undefined when it cannot be told from here:
 * another env file, the command wrapper or the server may decide a variable, or the files name no image for it.
 */
export function namedImage(files: FileContents[], c: App['config'], service: string, fill: (t: string) => string): string | undefined {
  // the last file that writes one wins, as compose merges them
  const line = files.map((f) => composeImageLine(f.contents, service)).findLast((x) => x !== undefined);
  let image = line && fill(line);
  if (image?.includes('$')) {
    if (c.env_files.length || c.command_wrapper.trim() || c.swarm_id) return undefined;
    // (a .env may be there already where the folder is not Vigil's alone)
    if (!c.environment.trim() && (c.source === 'git' || c.source === 'host')) return undefined;
    const env = readComposeEnv([c.environment]);
    if (env.unread.length) return undefined;
    const known = new Map([...env.values].map(([k, v]) => [k, fill(v)]));
    image = expandComposeText(image, known);
  }
  return image && splitImageRef(image) ? image : undefined;
}

/**
 * Where an app service's new tag can be written: its compose text when Vigil holds it, or the app's own variable
 * that carries the tag. `ui`: the compose text is the app's (file_contents); otherwise `files` are its compose
 * files as last read (git or on the host), never rewritten.
 *
 * `from` in the answer: the app names another tag of that image than the one it runs (`from`), one the rule moves on
 * from too, after a roll back by hand or an edit not deployed yet. The change is then from that one.
 */
export function planAppTag(o: {
  ui: boolean;
  files: FileContents[];
  environment: string;
  service: string;
  /** the image it runs, at `from` */
  image: string;
  from: string;
  to: string;
  rule: string;
  prereleases?: boolean;
}): Pick<AppTagUpdate, 'apply' | 'variable' | 'why'> & { from?: string } {
  const { at, file } = imageLine(o.files, o.service);
  const runs = splitImageRef(o.image);
  /** the tag the app names, when it is another of the same image that the rule moves on to `to` */
  const named = (image: string): string | undefined => {
    const x = splitImageRef(image);
    if (!x?.tag || x.digest || x.tag === o.from || x.domain !== runs?.domain || x.repository !== runs.repository) return undefined;
    return pickNewerTag(x.tag, [o.to], o.rule, { prereleases: o.prereleases }).tag === o.to ? x.tag : undefined;
  };
  if (at.kind === 'variable') {
    const other = named(`${at.repo}:${envValue(o.environment, at.name) ?? ''}`);
    if (other) return { apply: 'env', variable: at.name, from: other };
    const r = rewriteEnvValue(o.environment, at.name, o.from, o.to);
    return r.text !== undefined ? { apply: 'env', variable: at.name } : { why: `${r.why}: Vigil changes the tag only where it holds it` };
  }
  if (at.kind === 'literal') {
    if (!o.ui) return { why: `The tag is written in ${file}, which Vigil does not rewrite: change it there` };
    const f = o.files.find((x) => x.path === file)!;
    const other = named(at.text);
    const r = rewriteComposeTag(f.contents, o.service, other ?? o.from, o.to);
    if (other && r.text !== undefined) return { apply: 'compose', from: other };
    return r.text !== undefined ? { apply: 'compose' } : { why: r.why };
  }
  return { why: at.why };
}
