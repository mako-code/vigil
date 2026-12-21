/**
 * The Content-Security-Policy of every page Core serves (the app, the docs; Core's own pages, the share link's and the
 * GitHub App hand-over, each carry a tighter one of their own: own-pages.ts). It allows no socket to another host
 * (`connect-src 'self' ws: wss:` would) and no image from any https host (`img-src … https:` would): either is nothing
 * by itself, and a ready way out for whatever a script injection could read, should one ever be found.
 *
 * connect-src 'self'
 *   The app talks to Core and to nothing else: its API calls, and one WebSocket to its own origin (`/ws`, which also
 *   carries terminals and log streams). In CSP 3 `'self'` matches the page's own origin for ws: and wss: as it does
 *   for http: and https: (Chromium, Firefox, Safari from 15.4), so no scheme is named. e2e/csp-sockets.mjs opens the
 *   live socket and a terminal under this policy in Chromium and WebKit, over http and behind TLS.
 *
 * img-src 'self' data: blob: and the hosts below
 *   The app draws its own images, and an image from another host in exactly two places. No page shows an image from
 *   an address a person typed, so no arbitrary https host is needed, and none is allowed:
 *     - the logo an operator set (`VIGIL_LOGO_URL`, when it is an https address): that one origin;
 *     - the avatars of the accounts a GitHub App is installed on (Settings › GitHub App), which GitHub serves from
 *       its own avatar host (a GitHub Enterprise Server from its own): the origins of the addresses GitHub gave
 *       (`addImageSources`, told by modules/github-app.ts).
 *   Sign-in providers, people, templates and registries are drawn with Vigil's own icons and initials.
 */
import { core } from './core.ts';

/** An address's origin when it is an https one, as the policy may name it (never anything a header could be bent with). */
export function httpsOrigin(address: string | undefined | null): string | undefined {
  if (!address || !/^https:\/\//i.test(address)) return undefined;
  try {
    const u = new URL(address);
    // what URL makes of an https address: scheme, host and port from a fixed alphabet, no space, comma or semicolon
    return u.protocol === 'https:' && /^https:\/\/[a-z0-9.\-[\]:]+$/i.test(u.origin) ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

const imageSources: (() => (string | undefined | null)[])[] = [];
let policy: string | undefined;
/** the configuration the kept policy was worked out for (a test starts Core again in one process, with another) */
let policyOf: unknown;
/** A module that shows images from another host says which addresses: their https origins are allowed, nothing else. */
export function addImageSources(f: () => (string | undefined | null)[]) {
  imageSources.push(f);
  policy = undefined;
}
/** What a module's images come from changed (an installation added or removed): the policy is worked out again. */
export const imageSourcesChanged = () => void (policy = undefined);

/** The hosts images may come from beside Core itself: the logo's, and what the modules named. */
export function imageOrigins(): string[] {
  const found = new Set<string>();
  const add = (a: string | undefined | null) => {
    const o = httpsOrigin(a);
    if (o) found.add(o);
  };
  add(core.config.logo_url);
  for (const f of imageSources) {
    try {
      for (const a of f()) add(a);
    } catch {
      // a module that cannot say now names nothing: its images fall back to initials
    }
  }
  return [...found].sort();
}

export function contentSecurityPolicy(): string {
  if (policy !== undefined && policyOf === core.config) return policy;
  policyOf = core.config;
  // from the origins VIGIL_FRAME_ANCESTORS lists (validated as origins at start, config.ts parseFrameAncestors)
  const ancestors = core.config.frame_ancestors.length ? core.config.frame_ancestors.join(' ') : "'none'";
  const images = ["'self'", 'data:', 'blob:', ...imageOrigins()].join(' ');
  policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src ${images}`,
    "font-src 'self' data:",
    "connect-src 'self'",
    `frame-ancestors ${ancestors}`,
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
  return policy;
}
