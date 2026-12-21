/**
 * App template sources (Settings › Template sources): an admin adds the address of a JSON document in Vigil's own
 * format (docs/site/deploying/templates.md, shared/template-source.ts). Core reads it and keeps what it read; it is read again
 * once a day, or when an admin presses Refresh. The app wizard lists its templates under the source's host.
 *
 * How it is read, every time (fetchGuarded):
 *   - https only, to a public address: the address guard (guardHost, publicOnly) on every hop, redirects included
 *     (at most 3, each checked as the first), so no loopback, private, link-local or cloud metadata address is reached;
 *     the connection goes to the address that was checked. Only host:port pairs named in VIGIL_TEMPLATE_SOURCE_ALLOW
 *     may be private or plain http (a git server on the LAN), and the metadata rules hold for them too.
 *     The list holds on every hop of every source (a listed pair is reachable from any source an admin adds);
 *   - a document that is not one is refused with a reason that never quotes it (readTemplateSource);
 *   - at most 2 MiB (a compose_url 256 KiB), refused as soon as it grows past that; 10 s per request;
 *   - the document must say it is JSON (or plain text, as raw file hosts serve it) and parse as one;
 *   - at most 200 templates, each checked (TemplateSourceDocSchema); the ones that fail are left out and counted.
 * What it holds is someone else's text: a compose file is only ever put in the wizard's editor for the person to read,
 * links are http(s) only, and an icon_url is dropped here (the browser loads nothing from a source's hosts).
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { IncomingMessage } from 'node:http';
import { readTemplateSource, TEMPLATE_COMPOSE_MAX_BYTES, type SourceTemplate, type User } from '@vigil/shared';
import { guardHost } from '../probe.ts';
import { read, write } from '../api.ts';
import { core } from '../core.ts';
import { newId } from '../db.ts';
import { isAdmin } from '../permissions.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { PassedOn } from '../passed-on.ts';

export const SOURCE_MAX_BYTES = 2 * 1024 * 1024;
export const SOURCE_TIMEOUT_MS = 10_000;
export const MAX_SOURCES = 20;
/** what one source may keep of compose text in all */
const SOURCE_MAX_STORED = 4 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REFRESH_MS = 24 * 3600_000;
const KEY = 'template_sources';

export interface StoredTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  icon?: string;
  compose: string;
  env: string;
  docs?: string;
}
export interface TemplateSource {
  id: string;
  url: string;
  host: string;
  added_by: string;
  added_at: number;
  name?: string;
  fetched_at?: number;
  ok?: boolean;
  error?: string;
  /** the templates left out, how many and the first reasons */
  skipped?: { count: number; reasons: string[] };
  templates: StoredTemplate[];
}

class SourceError extends PassedOn {}

const allowListed = (u: URL) =>
  core.config.template_source_allow.includes(
    `${u.hostname.replace(/^\[|\]$/g, '')}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`.toLowerCase(),
  );

/** The address as Core will read it, or why it will not: http(s), no user or password in it, https unless allowed. */
export function sourceUrlProblem(raw: string): string | undefined {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return 'That is not an address';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Only https addresses are read';
  if (u.username || u.password) return 'An address with a user name or password in it is not read';
  if (u.protocol === 'http:' && !allowListed(u))
    return 'Only https addresses are read (a host on your network can be allowed with VIGIL_TEMPLATE_SOURCE_ALLOW)';
  return undefined;
}

interface Answer {
  status: number;
  location?: string;
  type: string;
  body?: Buffer;
}

/** One request to the address the guard checked (the Host header and the TLS name stay the URL's). */
function requestOnce(u: URL, target: { address: string; family: 4 | 6 }, max: number, deadline: number): Promise<Answer> {
  const secure = u.protocol === 'https:';
  const bareHost = u.hostname.replace(/^\[|\]$/g, '');
  return new Promise<Answer>((resolve, reject) => {
    let done = false;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f();
    };
    const opts: https.RequestOptions = {
      method: 'GET',
      protocol: u.protocol,
      hostname: bareHost,
      port: u.port || (secure ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      headers: {
        'user-agent': `${core.config.title.replace(/[^\x20-\x7e]/g, '') || 'Vigil'} templates`,
        accept: 'application/json, text/plain;q=0.8, */*;q=0.1',
        'accept-encoding': 'identity',
        connection: 'close',
      },
      agent: false,
      lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
        o?.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)) as never,
      ...(secure ? { servername: net.isIP(bareHost) ? undefined : bareHost } : {}),
    };
    const req = (secure ? https : http).request(opts, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      const type = String(res.headers['content-type'] ?? '');
      if (status >= 300 && status < 400) {
        res.resume();
        return finish(() =>
          resolve({ status, location: typeof res.headers.location === 'string' ? res.headers.location : undefined, type }),
        );
      }
      if (status !== 200) {
        res.resume();
        return finish(() => resolve({ status, type }));
      }
      if (Number(res.headers['content-length'] ?? 0) > max) {
        req.destroy();
        return finish(() => reject(new SourceError(`It is larger than ${Math.round(max / 1024)} KiB`)));
      }
      const parts: Buffer[] = [];
      let n = 0;
      res.on('data', (chunk: Buffer) => {
        n += chunk.length;
        if (n > max) {
          req.destroy();
          return finish(() => reject(new SourceError(`It is larger than ${Math.round(max / 1024)} KiB`)));
        }
        parts.push(chunk);
      });
      res.on('end', () => finish(() => resolve({ status, type, body: Buffer.concat(parts, n) })));
      res.on('error', (e) => finish(() => reject(e)));
    });
    const timer = setTimeout(
      () => {
        req.destroy();
        finish(() => reject(new SourceError(`No answer in ${SOURCE_TIMEOUT_MS / 1000} s`)));
      },
      Math.max(1, deadline - Date.now()),
    );
    req.on('error', (e) => finish(() => reject(e)));
    req.end();
  });
}

/**
 * Read an address under the rules in the header: https to a public address (or an allowed host:port), every redirect
 * checked again, at most `max` bytes, a content type `accept` takes, and SOURCE_TIMEOUT_MS for the whole read.
 */
export async function fetchGuarded(raw: string, o: { max: number; accept: RegExp; what: string }): Promise<string> {
  const deadline = Date.now() + SOURCE_TIMEOUT_MS;
  let u = new URL(raw);
  for (let hop = 0; ; hop++) {
    const bad = sourceUrlProblem(u.href);
    if (bad) throw new SourceError(hop ? `It redirects to ${u.host}: ${bad.toLowerCase()}` : bad);
    let target: { address: string; family: 4 | 6 };
    try {
      target = await guardHost(u.hostname, { publicOnly: !allowListed(u) });
    } catch (e) {
      const code = (e as { code?: string }).code;
      throw new SourceError(
        code
          ? `${u.host} is not in DNS`
          : `${hop ? `It redirects to ${u.host}, ` : `${u.host} is `}${(e as Error).message}: Vigil reads nothing there`,
      );
    }
    let a: Answer;
    try {
      a = await requestOnce(u, target, o.max, deadline);
    } catch (e) {
      if (e instanceof SourceError) throw e;
      const err = e as NodeJS.ErrnoException;
      throw new SourceError(`Could not read ${u.host}: ${err.code ?? err.message}`);
    }
    if (a.status >= 300 && a.status < 400) {
      if (!a.location) throw new SourceError(`${u.host} answered ${a.status} with nowhere to go`);
      if (hop >= MAX_REDIRECTS) throw new SourceError(`More than ${MAX_REDIRECTS} redirects`);
      try {
        u = new URL(a.location, u);
      } catch {
        throw new SourceError('It redirects to something that is not an address');
      }
      continue;
    }
    if (a.status !== 200) throw new SourceError(`${u.host} answered ${a.status}`);
    if (!o.accept.test(a.type)) throw new SourceError(`${u.host} sent ${a.type.split(';')[0] || 'no content type'}, not ${o.what}`);
    return a.body!.toString('utf8');
  }
}

const JSON_TYPES = /^\s*(application\/json|application\/[\w.+-]+\+json|text\/plain)\s*(;|$)/i;
const COMPOSE_TYPES = /^\s*(text\/plain|text\/(x-)?yaml|application\/(x-)?yaml|application\/octet-stream)\s*(;|$)/i;

/** Read a source: its document, then each compose_url (four at a time), into the templates Core keeps. */
export async function readSource(url: string): Promise<{ name?: string; templates: StoredTemplate[]; skipped: string[] }> {
  const text = await fetchGuarded(url, { max: SOURCE_MAX_BYTES, accept: JSON_TYPES, what: 'JSON' });
  let doc: ReturnType<typeof readTemplateSource>;
  try {
    doc = readTemplateSource(text);
  } catch (e) {
    throw new SourceError((e as Error).message);
  }
  const skipped = [...doc.skipped];
  const out: (StoredTemplate | undefined)[] = new Array(doc.templates.length);
  let next = 0;
  let stored = 0;
  // the compose_urls of one source are read in a minute at most, so adding or refreshing one never hangs
  const budget = Date.now() + 60_000;
  const one = async (t: SourceTemplate, i: number) => {
    let compose = t.compose;
    if (compose === undefined) {
      if (Date.now() > budget) return void skipped.push(`${t.id}: its compose_url was not read (the source's files took over a minute)`);
      try {
        compose = await fetchGuarded(new URL(t.compose_url!, url).href, {
          max: TEMPLATE_COMPOSE_MAX_BYTES,
          accept: COMPOSE_TYPES,
          what: 'a compose file',
        });
      } catch (e) {
        return void skipped.push(`${t.id}: its compose_url could not be read (${(e as Error).message})`);
      }
    }
    if (stored + compose.length > SOURCE_MAX_STORED) return void skipped.push(`${t.id}: the source holds more than 4 MiB of compose files`);
    stored += compose.length;
    out[i] = { id: t.id, name: t.name, description: t.description, category: t.category, icon: t.icon, compose, env: t.env, docs: t.docs };
  };
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < doc.templates.length) {
        const i = next++;
        await one(doc.templates[i]!, i);
      }
    }),
  );
  return { name: doc.name, templates: out.filter((t): t is StoredTemplate => !!t), skipped };
}

// ------------------------------------------------------------------ the kept sources
export const allSources = (): TemplateSource[] => core.db.kvGet<TemplateSource[]>(KEY) ?? [];
const saveSources = (xs: TemplateSource[]) => core.db.kvSet(KEY, xs);

/**
 * Every source's templates, for the app wizard: grouped by source, each marked with where it came from.
 * What they are only (names, descriptions, where from); their compose text and variables are read one at a
 * time, when one is chosen (sourceTemplate, GetAppTemplate).
 */
export function sourceTemplates() {
  return allSources().flatMap((s) =>
    s.templates.map((t) => ({
      id: `src:${s.id}:${t.id}`,
      name: t.name,
      description: t.description,
      category: t.category || 'From a source',
      icon: t.icon,
      docs: t.docs,
      has_env: !!t.env.trim(),
      source: 'remote' as const,
      source_id: s.id,
      source_host: s.host,
      source_name: s.name ?? s.host,
    })),
  );
}

/** One source template whole (its compose text and its variables' defaults), by the id the list gives it. */
export function sourceTemplate(id: string) {
  const m = /^src:([^:]+):(.+)$/.exec(id);
  if (!m) return undefined;
  const s = allSources().find((x) => x.id === m[1]);
  const t = s?.templates.find((x) => x.id === m[2]);
  if (!s || !t) return undefined;
  return {
    ...t,
    id,
    category: t.category || 'From a source',
    source: 'remote' as const,
    source_id: s.id,
    source_host: s.host,
    source_name: s.name ?? s.host,
    fetched_at: s.fetched_at,
  };
}

/** A source as Settings shows it: what it is and how its last read went, without the compose files. */
const shown = (s: TemplateSource) => ({
  id: s.id,
  url: s.url,
  host: s.host,
  name: s.name,
  added_by: s.added_by,
  added_at: s.added_at,
  fetched_at: s.fetched_at,
  ok: s.ok,
  error: s.error,
  skipped: s.skipped,
  templates: s.templates.length,
  names: s.templates.slice(0, 8).map((t) => t.name),
});

const refreshing = new Map<string, Promise<TemplateSource>>();
/** Read a kept source again; a failed read keeps what was read before and says why. */
async function refresh(id: string): Promise<TemplateSource> {
  const running = refreshing.get(id);
  if (running) return running;
  const p = (async () => {
    const s = allSources().find((x) => x.id === id);
    if (!s) throw new HttpError(404, { code: 'err.templateSources.noSuchTemplateSource' });
    let patch: Partial<TemplateSource>;
    try {
      const r = await readSource(s.url);
      patch = {
        name: r.name,
        templates: r.templates,
        ok: true,
        error: undefined,
        skipped: r.skipped.length ? { count: r.skipped.length, reasons: r.skipped.slice(0, 5) } : undefined,
      };
    } catch (e) {
      patch = { ok: false, error: (e as Error).message };
    }
    const xs = allSources();
    const at = xs.findIndex((x) => x.id === id);
    if (at < 0) throw new HttpError(404, { code: 'err.templateSources.theTemplateSourceWasRemovedWhile' });
    xs[at] = { ...xs[at]!, ...patch, fetched_at: Date.now() };
    saveSources(xs);
    return xs[at]!;
  })().finally(() => refreshing.delete(id));
  refreshing.set(id, p);
  return p;
}

const adminOnly = (user: User) => {
  if (!isAdmin(user)) throw new HttpError(403, { code: 'err.templateSources.onlyAdminsManageTemplateSources' });
};

export function registerTemplateSources() {
  read(
    'ListTemplateSources',
    (_p, ctx) => {
      adminOnly(ctx.user);
      return allSources().map(shown);
    },
    {
      summary:
        'The app template sources an admin added (admins): each address, its host, how many templates it gave and how its last read went',
    },
  );
  write(
    'AddTemplateSource',
    async (p: { url?: string }, ctx) => {
      adminOnly(ctx.user);
      const url = String(p.url ?? '').trim();
      const why = sourceUrlProblem(url);
      if (why) throw new HttpError(400, why);
      const xs = allSources();
      if (xs.length >= MAX_SOURCES)
        throw new HttpError(400, { code: 'err.templateSources.atMostMaxSourcesTemplateSources', params: { MAX_SOURCES } });
      const href = new URL(url).href;
      if (xs.some((s) => s.url === href)) throw new HttpError(409, { code: 'err.templateSources.thatSourceIsAddedAlready' });
      // read before it is kept: an address Core will not read, or a document that is not one, is refused now
      let r: Awaited<ReturnType<typeof readSource>>;
      try {
        r = await readSource(href);
      } catch (e) {
        throw new HttpError(400, { code: 'err.templateSources.notAddedError', params: { error: (e as Error).message } });
      }
      const s: TemplateSource = {
        id: newId(),
        url: href,
        host: new URL(href).host,
        added_by: ctx.user.username,
        added_at: Date.now(),
        name: r.name,
        fetched_at: Date.now(),
        ok: true,
        templates: r.templates,
        skipped: r.skipped.length ? { count: r.skipped.length, reasons: r.skipped.slice(0, 5) } : undefined,
      };
      saveSources([...allSources(), s]);
      recordWrite(
        'AddTemplateSource',
        { type: 'System', id: '' },
        ctx.user,
        `Added the template source ${s.host} (${s.templates.length === 1 ? '1 template' : `${s.templates.length} templates`}${r.skipped.length ? `, ${r.skipped.length} left out` : ''})`,
      );
      return shown(s);
    },
    { summary: 'Add an app template source by its https address (admins): read now, then daily' },
  );
  write(
    'RefreshTemplateSource',
    async (p: { id?: string }, ctx) => {
      adminOnly(ctx.user);
      const s = await refresh(String(p.id ?? ''));
      recordWrite(
        'RefreshTemplateSource',
        { type: 'System', id: '' },
        ctx.user,
        s.ok
          ? `Read ${s.host} again: ${s.templates.length === 1 ? '1 template' : `${s.templates.length} templates`}`
          : `Could not read ${s.host}: ${s.error}`,
      );
      return shown(s);
    },
    { summary: 'Read a template source again now (admins); a failed read keeps the templates read before' },
  );
  write(
    'RemoveTemplateSource',
    (p: { id?: string }, ctx) => {
      adminOnly(ctx.user);
      const xs = allSources();
      const s = xs.find((x) => x.id === p.id);
      if (!s) throw new HttpError(404, { code: 'err.templateSources.noSuchTemplateSource' });
      saveSources(xs.filter((x) => x.id !== s.id));
      recordWrite('RemoveTemplateSource', { type: 'System', id: '' }, ctx.user, `Removed the template source ${s.host}`);
      return { ok: true };
    },
    { summary: 'Remove a template source (admins); apps made from its templates stay as they are' },
  );
}

export function startTemplateRefresh() {
  // once a day, each source is read again (an hourly look for the ones last read a day ago)
  setInterval(() => {
    // refresh records its own error on the source
    for (const s of allSources()) if (!s.fetched_at || Date.now() - s.fetched_at > REFRESH_MS) void refresh(s.id).catch(() => {});
  }, 3600_000).unref();
}
