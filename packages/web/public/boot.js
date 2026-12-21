// Before the first paint (a classic script in <head>, so it runs before the stylesheet is applied): the theme the person
// wears, from this browser (theme.ts keeps it under the same key), else the system's; whether its surfaces are
// translucent; and the colour pair they wear
// (Etro's `data-palette`, theme.ts `vigil:palette`; with none, Etro's provider puts Vigil's default on as it mounts).
// Etro draws its dark theme under the `dark` class on <html>. A file of its own: the Content-Security-Policy allows no
// inline script.
(function () {
  var t = null;
  var p = null;
  var g = null;
  try {
    t = localStorage.getItem('vigil:theme');
    p = localStorage.getItem('vigil:palette');
    g = localStorage.getItem('vigil:glass');
  } catch (e) {}
  // translucent surfaces (theme.ts `glass`), so the first paint is already frosted
  if (g === 'on') document.documentElement.setAttribute('data-vigil-glass', '');
  if (t !== 'dark' && t !== 'light') t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.classList.toggle('dark', t === 'dark');
  if (p && /^[a-z]{1,16}$/.test(p)) document.documentElement.setAttribute('data-palette', p);
})();

// A release can replace a file while the previous build is open. WebKit can remember a failed
// module preload even across a reload. Refresh those files only when the person asks to retry.
(function () {
  var failed = new Set();
  var root = document.documentElement;
  document.addEventListener(
    'error',
    function (event) {
      var file = event.target;
      if (!file.matches?.('script[type=module][src],link[rel=modulepreload],link[rel=stylesheet]')) return;
      var url = new URL(file.src || file.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/assets/')) return;
      failed.add(url.pathname);
      if (file.matches('script,[data-entry]')) root.setAttribute('data-entry-failed', '');
    },
    true,
  );
  window.__vigilReload = async function () {
    if (failed.size) {
      var signal = AbortSignal.timeout(3000);
      await Promise.allSettled(Array.from(failed, (path) => fetch(path, { cache: 'reload', mode: 'same-origin', signal })));
    }
    location.reload();
  };
  // Neither React nor the translations are guaranteed to be available if the entry itself is missing.
  document.addEventListener('DOMContentLoaded', function () {
    if (!root.hasAttribute('data-entry-failed')) return;
    var lang;
    try {
      lang = localStorage.getItem('vigil:lang');
    } catch {}
    var de = (lang || navigator.language || 'en').split('-')[0] === 'de';
    root.lang = de ? 'de' : 'en';
    var notice = document.getElementById('startup-error').content.cloneNode(true);
    notice.querySelector('p').textContent = de
      ? 'Vigil konnte nicht geladen werden. Prüfe deine Verbindung und lade die Seite neu.'
      : 'Vigil couldn’t load. Check your connection and reload the page.';
    var button = notice.querySelector('button');
    button.textContent = de ? 'Neu laden' : 'Reload';
    button.onclick = window.__vigilReload;
    document.getElementById('root').replaceChildren(notice);
  });
})();

// The first reads, asked for while the browser is still reading the app's code: who is signed in and the sign-in's
// facts at once, then, as soon as Core says someone is (a full session, not one that may only set up two-step sign-in),
// what the window and most pages draw (every list, the latest runs, the tags, the open alerts, Core's title and
// version), all together. The app takes each answer once, where it would otherwise ask (src/lib/early.ts), so the
// window is drawn with them instead of asking after it is up. Nobody signed in: only who-am-I and the facts are asked
// (a refused read would be an error on the console). Nothing here is kept beyond this page load.
(function () {
  if (!window.fetch) return;
  var early = { auth: {}, reads: {} };
  // an answer never taken (offline, a sign-in page) is not an error on the console
  var kept = function (asked) {
    asked.catch(function () {});
    return asked;
  };
  try {
    var me = kept(fetch('/auth/me', { credentials: 'same-origin' }));
    early.auth.me = me;
    early.auth.info = kept(fetch('/auth/info'));
    // read from a copy of the answer: the app reads the answer itself (lib/api auth.me)
    var session = me
      .then(function (r) {
        return r.ok ? r.clone().json() : null;
      })
      .catch(function () {
        return null;
      });
    var signedIn = session.then(function (j) {
      return !!(j && j.user && !j.user.restricted);
    });
    // Overlap the window download with just the view this session can display.
    var route = location.pathname;
    var scripts = document.currentScript.dataset;
    session.then(function (j) {
      if (!j || j.user?.restricted || location.pathname !== route) return;
      var files = scripts.login;
      if (j.user) {
        var page =
          route === '/' ? scripts.home : /^\/(apps|servers|swarms|builds|blueprints|sandboxes)\/?$/.test(route) ? scripts.list : '';
        files = [scripts.shell, page].filter(Boolean).join(' ');
      }
      if (!files) return;
      files.split(' ').forEach(function (file) {
        var link = document.createElement('link');
        link.rel = 'modulepreload';
        link.crossOrigin = 'anonymous';
        link.fetchPriority = 'low';
        link.href = file;
        document.head.appendChild(link);
      });
    });
    // Match the requests made by the store and approvals. early.ts consumes each matching answer once.
    var reads = [
      ['ListAllResources', {}],
      ['ListActivity', { limit: 60 }],
      ['ListTags', {}],
      ['ListAlerts', { query: { resolved: false }, limit: 500 }],
      ['GetCoreInfo', {}],
      ['CountStoredSecrets', {}],
      ['ListApprovalRequests', { status: 'pending' }],
      ['ListApprovalPolicies', {}],
      ['GetBreakGlass', {}],
    ];
    var ask = function (name, body) {
      return kept(
        signedIn.then(function (yes) {
          if (!yes) throw new Error('nobody signed in');
          return fetch('/api/v1/' + name, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: body,
          });
        }),
      );
    };
    for (var i = 0; i < reads.length; i++) {
      var body = JSON.stringify(reads[i][1]);
      early.reads[reads[i][0]] = { body: body, answer: ask(reads[i][0], body) };
    }
  } catch (e) {}
  window.__vigilEarly = early;
})();
