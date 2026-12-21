// Vigil's service worker (docs: Installing Vigil as an app). The build (pwa/plugin.mjs) writes it to dist/sw.js with
// VERSION (a hash of the build's files) and SHELL (the app shell: index.html, boot.js, the manifest, the icons and
// the assets needed at startup) filled in.
//
// What it does, and only that:
//   - keeps the app shell in one cache per build ("vigil-shell-<version>"), so the app opens at once, offline too; a
//     new build's worker fills its own cache, waits, and takes over when the page asks (the "Reload" snackbar), then
//     deletes every older cache
//   - answers a page load (a navigation) inside the app with the cached index.html, and a request for a shell file
//     with the cached file
//   - never answers anything else: the API (/read, /write, /execute, /auth…), /api, /docs, /mcp, /ws, webhooks,
//     terminals, volume files, anything with data goes to the network untouched and is never stored
//   - shows a pushed alert as a notification; pressing it opens (or focuses) Vigil on the alert's page
const VERSION = '__VIGIL_VERSION__';
const SHELL = __VIGIL_SHELL__;
const CACHE = `vigil-shell-${VERSION}`;
// paths a page load may never be answered from the cache: Core's own pages and every route with data
const NETWORK_ONLY =
  /^\/(api|docs|audit-export|scim|share|own-pages|mcp|ws|auth|listener|terminal|volume-data|openapi\.json|schema|metrics|health|agent)(\/|$|\?|\.)/;

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // Content hashes already identify this build. Reuse those downloads and refresh only unversioned paths.
      await cache.addAll(SHELL.map((u) => new Request(u, { cache: u.startsWith('/assets/') ? 'default' : 'reload' })));
    })(),
  );
  // a first install takes over at once (there is nothing to update); a new build waits for the page's word
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith('vigil-shell-') && k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.t === 'skip-waiting') self.skipWaiting();
  if (e.data && e.data.t === 'version' && e.ports[0]) e.ports[0].postMessage({ version: VERSION });
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NETWORK_ONLY.test(url.pathname)) return;
  if (req.mode === 'navigate') {
    // a page of the app: the cached shell (the app reads everything else from Core, which says when it cannot)
    e.respondWith(
      (async () => {
        const hit = await caches.match('/index.html', { cacheName: CACHE });
        return hit ?? fetch(req);
      })(),
    );
    return;
  }
  if (!SHELL.includes(url.pathname) || url.search) return;
  e.respondWith(
    (async () => {
      const hit = await caches.match(url.pathname, { cacheName: CACHE });
      return hit ?? fetch(req);
    })(),
  );
});

// ---------------------------------------------------------------- notifications
// Both notification creation and a later click use an address within this installation.
function alertPath(path) {
  if (typeof path === 'string' && path.startsWith('/')) {
    try {
      const url = new URL(path, self.location.origin);
      if (url.origin === self.location.origin && !url.pathname.startsWith('//')) return url.pathname + url.search + url.hash;
    } catch {}
  }
  return '/alerts';
}

self.addEventListener('push', (e) => {
  let p = {};
  try {
    p = e.data ? e.data.json() : {};
  } catch {
    p = { title: e.data ? e.data.text() : 'Vigil' };
  }
  const url = alertPath(p.url);
  e.waitUntil(
    self.registration.showNotification(p.title || 'Vigil', {
      body: p.body || '',
      tag: p.tag || undefined,
      renotify: !!p.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      requireInteraction: p.level === 'Critical' && !p.resolved,
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(alertPath(e.notification.data?.url), self.location.origin).href;
  e.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of open) {
        if (new URL(c.url).origin !== self.location.origin) continue;
        await c.focus();
        // the page goes there itself (its router, no reload); a page that does not answer is sent there
        c.postMessage({ t: 'open', url });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
