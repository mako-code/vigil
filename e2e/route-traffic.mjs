/** Keep a response with its initiating view, even after a tab change or full navigation. */
export function trackTraffic(page, base, theme) {
  const origin = new URL(base).origin;
  const requests = new WeakMap();
  const navigationCancellations = [];
  let documentId = 0;
  let active;
  const begin = (name) => {
    active = { name, calls: [], refused: [], errors: [], inflight: new Set(), last: Date.now() };
    return active;
  };
  const navigate = (...args) => {
    // WebKit can cancel the old document's requests before emitting the navigation request.
    documentId++;
    return page.goto(...args);
  };
  const callOf = (req) => {
    const url = new URL(req.url());
    if (url.origin !== origin) return;
    if (url.pathname.startsWith('/api/')) return `${req.method()} ${url.pathname.replace(/^\/api\/v\d+\//, '')}`;
    if (url.pathname.startsWith('/auth/')) return `${req.method()} ${url.pathname}`;
  };
  page.on('request', (req) => {
    const call = callOf(req);
    if (!active || !call) return;
    requests.set(req, { view: active, call, documentId });
    active.calls.push(call);
    active.inflight.add(req);
    active.last = Date.now();
  });
  page.on('response', (res) => {
    const entry = requests.get(res.request());
    if (entry && res.status() >= 400) entry.view.refused.push(`${entry.call} ${res.status()}`);
  });
  const done = (req) => {
    const entry = requests.get(req);
    if (!entry) return;
    requests.delete(req);
    entry.view.inflight.delete(req);
    entry.view.last = Date.now();
    return entry;
  };
  page.on('requestfinished', done);
  page.on('requestfailed', (req) => {
    const entry = done(req);
    if (!entry) return;
    const { call, view } = entry;
    const reason = req.failure()?.errorText ?? 'failed';
    if (entry.documentId !== documentId && /^(?:net::)?(?:ERR_ABORTED|cancelled|NS_BINDING_ABORTED)$/i.test(reason)) {
      navigationCancellations.push({ view: view.name, theme, call, reason });
    } else {
      view.refused.push(`${call} ${reason}`);
    }
  });
  page.on('websocket', (ws) => {
    const opened = documentId;
    active?.calls.push(`WS open ${new URL(ws.url()).pathname}`);
    ws.on('framesent', ({ payload }) => {
      if (opened !== documentId) return;
      try {
        const message = JSON.parse(payload.toString());
        if (message.t === 'stream') active?.calls.push(`WS stream ${message.kind}`);
      } catch {
        // Binary and keepalive frames carry no stream name.
      }
    });
  });
  page.on('console', (m) => m.type() === 'error' && active?.errors.push(m.text().slice(0, 400)));
  page.on('pageerror', (e) => active?.errors.push(`uncaught: ${String(e.message ?? e).slice(0, 400)}`));
  return { begin, navigate, navigationCancellations };
}
