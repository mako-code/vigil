/** Only public files fixed by the build. Never cache individual API results here. */
import { createHash } from 'node:crypto';
import { readFileSync, statSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Context } from 'hono';
import Negotiator from 'negotiator';
import { openapi } from './openapi.ts';

const brotli = promisify(brotliCompress);
const gzipBytes = promisify(gzip);

/** `made`: the encodings the build already wrote beside the file (the strongest settings, once): served as they are. */
function documentOf(source: Buffer<ArrayBuffer>, made: { br?: Buffer<ArrayBuffer>; gzip?: Buffer<ArrayBuffer> } = {}) {
  const hash = createHash('sha256').update(source).digest('base64url');
  // A weak validator covers every encoding of the same source.
  const tag = `W/"${hash}"`;
  const encoded = new Map<string, Promise<typeof source>>();
  if (made.br) encoded.set('br', Promise.resolve(made.br));
  if (made.gzip) encoded.set('gzip', Promise.resolve(made.gzip));
  function bytes(encoding: string) {
    if (encoding === 'identity') return source;
    let pending = encoded.get(encoding);
    if (!pending) {
      // Low compression effort keeps first access quick. Concurrent readers share the same work.
      pending = encoding === 'br' ? brotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }) : gzipBytes(source);
      encoded.set(encoding, pending);
      pending.catch(() => encoded.delete(encoding));
    }
    return pending;
  }
  return { tag, bytes, source };
}

type Document = ReturnType<typeof documentOf>;

export function serveOpenApi() {
  let spec: Document | undefined;
  return serveDocument(() => (spec ??= documentOf(Buffer.from(JSON.stringify(openapi())))), 'application/json');
}

export function serveTypeScriptClient(file: string) {
  return serveDocument(readBuildFile(file), 'text/plain', { download: 'vigil-client.ts' });
}

export function serveEntry(file: string, type: 'text/html' | 'text/javascript') {
  return serveDocument(readBuildFile(file), type);
}

/** The files a page of Core's own is made of (the share page's script, sheet and faces), by their kind. */
const PAGE_FILES: Record<string, string> = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };

/**
 * A page Core serves under a policy of its own, apart from the app (the share page): the document, never kept by a
 * browser or anything between (`no-store`, no validator), and the built files beside it in one folder, by name. A
 * name is letters, digits, dots, dashes and underscores and ends in a kind listed above, so nothing outside the folder
 * and nothing else in it (the document itself, a compressed copy asked for by its own name) is ever read. The files are
 * checked again on every visit (`no-cache`); a script or a sheet goes out as the build compressed it.
 */
export function servePage(dir: string, document: string) {
  const read = readBuildFile(join(dir, document));
  const page = serveDocument(read, 'text/html', { keep: false });
  const files = new Map<string, (c: Context) => Promise<Response>>();
  return {
    /** the document as it is on disk now: undefined when the page is not there to serve (the web app is not built) */
    document: () => read()?.source,
    page,
    file(c: Context, name: string) {
      const type =
        /^[A-Za-z0-9][A-Za-z0-9._-]*\.([a-z0-9]+)$/.test(name) && !name.includes('..') ? PAGE_FILES[name.split('.').pop()!] : undefined;
      if (!type) return c.notFound();
      let serve = files.get(name);
      if (!serve) {
        // (bounded: a name is only kept once its file is there)
        if (!statSync(join(dir, name), { throwIfNoEntry: false })?.isFile()) return c.notFound();
        serve = serveDocument(readBuildFile(join(dir, name), { compressed: true }), type);
        files.set(name, serve);
      }
      return serve(c);
    },
  };
}

const beside = (file: string) => (statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : undefined);

/**
 * A local build or a mounted release directory can change without a Core restart. `compressed`: the build wrote
 * `<file>.br` and `<file>.gz` beside it (a hashed name, so they are always that file's).
 */
function readBuildFile(file: string, o: { compressed?: boolean } = {}) {
  let previous: Stats | undefined;
  let cached: Document | undefined;
  return () => {
    const current = statSync(file, { throwIfNoEntry: false });
    if (!current?.isFile()) {
      previous = undefined;
      cached = undefined;
      return;
    }
    if (
      !previous ||
      current.ino !== previous.ino ||
      current.size !== previous.size ||
      current.mtimeMs !== previous.mtimeMs ||
      current.ctimeMs !== previous.ctimeMs
    ) {
      cached = documentOf(readFileSync(file), o.compressed ? { br: beside(`${file}.br`), gzip: beside(`${file}.gz`) } : {});
      previous = current;
    }
    return cached;
  };
}

/** `keep: false`: a document no browser may keep (`no-store`), so it carries no validator and is always sent whole. */
function serveDocument(load: () => Document | undefined, type: string, o: { download?: string; keep?: boolean } = {}) {
  // a font is compressed already (woff2), and is no text
  const text = !type.startsWith('font/');
  return async (c: Context) => {
    const encoding = new Negotiator({ headers: { 'accept-encoding': c.req.header('Accept-Encoding') } }).encoding(
      text ? ['br', 'gzip', 'identity'] : ['identity'],
    );
    c.header('Vary', 'Accept-Encoding');
    if (!encoding) return c.body(null, 406);
    const doc = load();
    if (!doc) return c.notFound();
    if (o.keep === false) c.header('Cache-Control', 'no-store');
    else {
      c.header('Cache-Control', 'no-cache');
      c.header('ETag', doc.tag);
      const validators = c.req.header('If-None-Match');
      if (validators?.split(',').some((t) => t.trim() === '*' || t.trim().replace(/^W\//, '') === doc.tag.slice(2)))
        return c.body(null, 304);
    }
    const body = await doc.bytes(encoding);
    c.header('Content-Type', text ? `${type}; charset=UTF-8` : type);
    if (o.download) c.header('Content-Disposition', `attachment; filename="${o.download}"`);
    c.header('Content-Length', String(body.length));
    if (encoding !== 'identity') c.header('Content-Encoding', encoding);
    return c.body(body);
  };
}
