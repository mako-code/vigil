/**
 * A fresh load's first reads (public/boot.js asks, src/lib/early.ts hands the answers over): boot.js asks who is signed
 * in, then, for a full session only, exactly the reads the store makes first, with the same params; an answer is taken
 * once; one asked with other params, refused, or never come is asked again by the caller.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const web = new URL('../', import.meta.url);

/** boot.js run as a browser would, `/auth/me` answering `user`, with the requests it makes written down */
async function bootAsks(user: unknown, pathname = '/') {
  const asked: { url: string; init?: { method?: string; body?: string } }[] = [];
  const reply = (value: unknown): unknown => ({ ok: true, json: () => Promise.resolve(value), clone: () => reply(value) });
  const window: Record<string, unknown> = {
    fetch: (url: string, init?: { method?: string; body?: string }) => {
      asked.push({ url, init });
      if (url === '/auth/me' && user instanceof Error) return Promise.reject(user);
      return Promise.resolve(reply(url === '/auth/me' ? { user } : null));
    },
    localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false }),
  };
  const preloads: string[] = [];
  const document = {
    addEventListener() {},
    currentScript: {
      dataset: { shell: '/assets/shell.js', login: '/assets/login.js', home: '/assets/home.js', list: '/assets/list.js /assets/shared.js' },
    },
    createElement: () => ({}),
    head: { appendChild: (node: { href: string }) => preloads.push(node.href) },
    documentElement: { classList: { toggle() {} }, setAttribute() {} },
  };
  runInNewContext(readFileSync(new URL('public/boot.js', web), 'utf8'), {
    window,
    location: { pathname },
    document,
    localStorage: window.localStorage,
    fetch: window.fetch,
  });
  const early = window.__vigilEarly as { auth: Record<string, unknown>; reads: Record<string, { body: string; answer: Promise<unknown> }> };
  // the reads go out once who-am-I has answered
  await Promise.allSettled(Object.values(early.reads).map((r) => r.answer));
  return { asked, early, preloads };
}

test('boot.js asks who is signed in, the sign-in facts, and for a full session the store’s first reads with their params', async () => {
  const { asked, early } = await bootAsks({ id: 'u1' });
  assert.deepEqual(Object.keys(early.auth).sort(), ['info', 'me']);
  assert.ok(asked.some((a) => a.url === '/auth/me'));
  assert.ok(asked.some((a) => a.url === '/auth/info'));
  const initial = {
    ListAllResources: {},
    ListActivity: { limit: 60 },
    ListTags: {},
    ListAlerts: { query: { resolved: false }, limit: 500 },
    GetCoreInfo: {},
    CountStoredSecrets: {},
    ListApprovalRequests: { status: 'pending' },
    ListApprovalPolicies: {},
    GetBreakGlass: {},
  };
  const taken = Object.entries(initial).map(([name, params]) => [name, JSON.stringify(params)]);
  assert.deepEqual(Object.fromEntries(taken), Object.fromEntries(Object.entries(early.reads).map(([k, v]) => [k, v.body])));
  for (const [name, body] of taken) {
    const a = asked.find((x) => x.url === `/api/v1/${name}`);
    assert.equal(a?.init?.method, 'POST', name);
    assert.equal(a?.init?.body, body, name);
  }
});

test('nobody signed in, or a session that may only set up two-step sign-in: boot.js asks for no read Core would refuse', async () => {
  for (const user of [null, { id: 'u1', restricted: true }]) {
    const { asked } = await bootAsks(user);
    assert.deepEqual(asked.map((a) => a.url).sort(), ['/auth/info', '/auth/me'], JSON.stringify(user));
  }
});

const answer = (ok: boolean, value: unknown) => Promise.resolve({ ok, json: () => Promise.resolve(value) } as Response);
(globalThis as Record<string, unknown>).__vigilEarly = {
  auth: { me: answer(true, { user: { id: 'u1' } }) },
  reads: {
    ListAllResources: { body: '{}', answer: answer(true, { App: [{ id: 'a1' }] }) },
    ListActivity: { body: '{"limit":60}', answer: answer(true, ['early']) },
    ListTags: { body: '{}', answer: answer(false, { error: 'sign in first' }) },
    GetCoreInfo: { body: '{}', answer: Promise.reject(new TypeError('offline')) },
  },
};
const { earlyAuth, earlyRead } = await import('../src/lib/early.ts');

test('an early answer is taken once; the next read asks anew', async () => {
  let asks = 0;
  const ask = () => (asks++, Promise.resolve({ App: [] }));
  assert.deepEqual(await earlyRead('ListAllResources', {}, ask), { App: [{ id: 'a1' }] });
  assert.equal(asks, 0);
  assert.deepEqual(await earlyRead('ListAllResources', {}, ask), { App: [] });
  assert.equal(asks, 1);
  assert.ok(earlyAuth('me'));
  assert.equal(earlyAuth('me'), undefined);
  assert.equal(earlyAuth('info'), undefined);
});

test('asked with other params, refused or never come: the caller asks itself', async () => {
  assert.deepEqual(await earlyRead('ListActivity', { limit: 10 }, () => Promise.resolve(['mine'])), ['mine']);
  assert.deepEqual(await earlyRead('ListTags', {}, () => Promise.resolve(['asked again'])), ['asked again']);
  assert.deepEqual(await earlyRead('GetCoreInfo', {}, () => Promise.resolve({ version: 'x' })), { version: 'x' });
  assert.deepEqual(await earlyRead('ListAlerts', { query: { resolved: false }, limit: 500 }, () => Promise.resolve(['mine'])), ['mine']);
});

test('boot.js preloads only the page the session will show', async () => {
  const full = { id: 'u1' };
  const offline = await bootAsks(new Error('offline'));
  assert.deepEqual(offline.preloads, []);
  assert.deepEqual(offline.asked.map((a) => a.url).sort(), ['/auth/info', '/auth/me']);
  assert.deepEqual((await bootAsks(full)).preloads, ['/assets/shell.js', '/assets/home.js']);
  for (const path of ['/apps', '/servers/']) {
    assert.deepEqual((await bootAsks(full, path)).preloads, ['/assets/shell.js', '/assets/list.js', '/assets/shared.js']);
    assert.deepEqual((await bootAsks(null, path)).preloads, ['/assets/login.js']);
    assert.deepEqual((await bootAsks({ ...full, restricted: true }, path)).preloads, []);
  }
  assert.deepEqual((await bootAsks(null, '/apps/example')).preloads, ['/assets/login.js']);
  assert.deepEqual((await bootAsks(full, '/apps/example')).preloads, ['/assets/shell.js']);
});
