// Stubs every call that changes something (writes and executions) on a Playwright context or page, so a script that
// clicks through the app leaves the Core it reads as it was. Every call is POST /api/v1/<Name>: which ones are reads
// comes from Core's /openapi.json (a call's kind is a property of the call, not of its address), read once per origin.
const reads = new Map();
async function readsOf(origin) {
  if (!reads.has(origin)) {
    reads.set(
      origin,
      fetch(`${origin}/openapi.json`)
        .then((r) => r.json())
        .then(
          (doc) =>
            new Set(
              Object.entries(doc.paths)
                .filter(([, o]) => o.post.tags.includes('read'))
                .map(([p]) => p.slice('/api/v1/'.length)),
            ),
        ),
    );
  }
  return reads.get(origin);
}

/** `answer(route, name)` may answer a change itself (a failing one, say) and say so with true; otherwise each answers 200 with `{}`. */
export function stubChanges(target, answer) {
  return target.route(/\/api\/v1\//, async (route) => {
    const u = new URL(route.request().url());
    const name = u.pathname.slice('/api/v1/'.length);
    if ((await readsOf(u.origin)).has(name)) return route.continue();
    if (answer && (await answer(route, name)) === true) return;
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}
