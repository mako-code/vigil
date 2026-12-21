/**
 * Core's own pages: the pages outside the app, each for one job and each under a policy of its own.
 *
 *   share.html        what a share link opens, for people who are not signed in (modules/secret-shares.ts)
 *   github-app.html   the hand-over that posts a GitHub App's manifest to GitHub (modules/github-app.ts)
 *
 * They are pages of the web app's source with documents and a build of their own (packages/web/share.html,
 * github-app.html, src/own, vite.own.config.ts → <web_dir>/own-pages): Etro's items, Vigil's wordmark and words, and
 * none of the signed-in app's code. Core serves each document at the address its module names and the files beside
 * them at /own-pages/<file>. No HTML is written here by hand.
 *
 * The policy is tighter than the app's (csp.ts): nothing loads but from Core itself, no inline script, and no inline
 * style but the sheets the build named by hash (Etro's icons write their motion in one `<style>` element; the app
 * allows any inline style, and these pages' items set theirs through the style object, which the policy does not
 * stop), no frame anywhere (whatever VIGIL_FRAME_ANCESTORS lists for the app), no base, and over https a window that
 * opened the page keeps no handle on it. A page names what more it needs (the share page asks Core for its one view; the
 * hand-over posts a form to GitHub). A document is never stored and never indexed, and sends no referrer.
 *
 * A Core without the built web app (run from source before `npm run build -w web`; the suite on CI) has no such
 * pages: `answerOwnPage` returns undefined and the module says so in its own way, as `/` says the web app is not
 * built. There is one implementation of each page, not a second one written by hand for that case.
 */
import { join } from 'node:path';
import { Hono, type Context } from 'hono';
import { core } from './core.ts';
import { servePage } from './public-http.ts';

type Name = 'share.html' | 'github-app.html';

const STYLE_HASH = /^sha256-[A-Za-z0-9+/]{43}=$/;
/**
 * A page's policy: `more` adds or replaces directives (`connect-src`, `form-action`). `style-src` is Core's own files
 * and the inline sheets the build named by hash in the document (`<meta name="vigil-style-hashes">`): a hash allows
 * that exact text and no other. Only what reads as a SHA-256 hash is taken from the document: nothing else can reach
 * the header.
 */
function policyOf(document: string, more: Record<string, string>): string {
  const named = document.match(/<meta name="vigil-style-hashes" content="([^"]*)"/)?.[1] ?? '';
  const hashes = named
    .split(/\s+/)
    .filter((h) => STYLE_HASH.test(h))
    .map((h) => ` '${h}'`)
    .join('');
  const directives: Record<string, string> = {
    'default-src': "'none'",
    'script-src': "'self'",
    'style-src': `'self'${hashes}`,
    'img-src': "'self'",
    // (Etro's sheet carries one small face inline)
    'font-src': "'self' data:",
    'frame-ancestors': "'none'",
    'base-uri': "'none'",
    'form-action': "'none'",
    ...more,
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources}`)
    .join('; ');
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

let served: { dir: string; pages: Map<Name, ReturnType<typeof servePage>> } | undefined;
/** the built pages of this Core's web directory (a test starts Core again in one process, with another) */
function pages() {
  const dir = join(core.config.web_dir, 'own-pages');
  if (served?.dir !== dir) served = { dir, pages: new Map() };
  return served;
}
function pageOf(name: Name) {
  const { dir, pages: made } = pages();
  let page = made.get(name);
  if (!page) made.set(name, (page = servePage(dir, name)));
  return page;
}

/** what every answer about an own page carries: the document, and what a module says where there is none */
export function ownPageHeaders(c: Context, policy: Record<string, string> = {}, document = '') {
  c.header('Content-Security-Policy', policyOf(document, policy));
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('X-Frame-Options', 'DENY');
  // (over https only: a browser ignores it on a plain-http address that is not this machine's own, and says so as an
  // error on the page's console)
  if (core.config.public_url.startsWith('https://')) c.header('Cross-Origin-Opener-Policy', 'same-origin');
}

/**
 * One of Core's own pages, under its policy. `fill` writes values into the document where it says `{{vigil:<name>}}`
 * (in an attribute: each value is escaped for one). Undefined when the web app is not built: the caller answers in
 * its own way, under the same headers (`ownPageHeaders`).
 */
export function answerOwnPage(
  c: Context,
  name: Name,
  o: { policy?: Record<string, string>; fill?: Record<string, string> } = {},
): Response | Promise<Response> | undefined {
  const page = pageOf(name);
  const source = page.document();
  if (!source) return undefined;
  const document = source.toString('utf8');
  ownPageHeaders(c, o.policy, document);
  if (!o.fill) return page.page(c);
  const fill = o.fill;
  return c.html(document.replace(/\{\{vigil:([a-z]+)\}\}/g, (_mark, key: string) => escapeHtml(fill[key] ?? '')));
}

/** The files Core's own pages are made of, by name (public-http.ts servePage says what a name may be). */
export function ownPageRoutes() {
  const app = new Hono();
  app.get('/:file', (c) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    return pageOf('share.html').file(c, c.req.param('file'));
  });
  // nothing else lives under this path (a document is only ever served at its module's address)
  app.all('*', (c) => c.notFound());
  return app;
}
