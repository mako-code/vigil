/**
 * Core's own pages (src/own): the share link's page, the part that is not drawing (share/open.ts), and what the pages
 * are made of. In a browser: e2e/secret-share-check.mjs. As Core serves them: packages/core/test/own-pages.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { encryptShare } from '@vigil/shared/share-link';
import { openShare, readLink, spent, type Opened } from '../src/own/share/open.ts';

const ID = 'AbCdEfGhIjKlMnOpQrStUv';
const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

test('a share link is read from its address only when its id and its key are whole', () => {
  const key = 'k'.repeat(43);
  assert.deepEqual(readLink({ pathname: `/share/${ID}`, hash: `#${key}` }), { path: `/share/${ID}`, key });
  for (const [pathname, hash] of [
    [`/share/${ID}`, ''],
    [`/share/${ID}`, '#'],
    [`/share/${ID}`, `#${key.slice(1)}`],
    [`/share/${ID}`, `#${key}k`],
    [`/share/${ID}`, `#${key.slice(1)}=`],
    [`/share/${ID}`, `#${key.slice(1)}/`],
    [`/share/${ID.slice(1)}`, `#${key}`],
    [`/share/${ID}x`, `#${key}`],
    ['/share/', `#${key}`],
  ] as const)
    assert.equal(readLink({ pathname, hash }), undefined, `${pathname}${hash}`);
});

test('the one view asks Core for JSON at the page’s own address, sends the key nowhere, and decrypts what comes back', async () => {
  for (const value of ['pg-7Qm2', '  Grüße 🔐\nsecond line\n\ttabbed  ', '<img src=x onerror=alert(1)>']) {
    const { ciphertext, fragment } = await encryptShare(value);
    const asked: { url: string; init: RequestInit }[] = [];
    const opened = await openShare(
      { path: `/share/${ID}`, key: fragment },
      {
        subtle: crypto.subtle,
        fetch: (async (url: string, init: RequestInit) => {
          asked.push({ url, init });
          return answer(200, { ciphertext });
        }) as typeof fetch,
      },
    );
    assert.deepEqual(opened, { is: 'shown', value });
    // asked once, for JSON, never from a cache, with nothing of the key in it
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.url, `/share/${ID}`);
    assert.equal((asked[0]!.init.headers as Record<string, string>).accept, 'application/json');
    assert.equal(asked[0]!.init.cache, 'no-store');
    assert.equal(asked[0]!.init.referrerPolicy, 'no-referrer');
    assert.equal(asked[0]!.init.body, undefined);
    assert.ok(!JSON.stringify(asked).includes(fragment));
  }
});

test('what Core answers decides what the page says, and only an answer that spends the link takes its key away', async () => {
  const { ciphertext, fragment } = await encryptShare('value');
  const other = (await encryptShare('value')).fragment;
  const open = (reply: () => Response | Promise<Response>, key = fragment) =>
    openShare({ path: `/share/${ID}`, key }, { subtle: crypto.subtle, fetch: (async () => reply()) as typeof fetch });
  const cases: [string, () => Response | Promise<Response>, Opened['is'], boolean][] = [
    ['opened already, expired, taken back by hand, never there', () => answer(404), 'used', true],
    ['taken back: its secret changed', () => answer(410, { ended: 'taken_back' }), 'back', true],
    ['an id Core refuses', () => answer(400), 'used', true],
    ['sign in first', () => answer(401), 'signin', false],
    ['too many requests', () => answer(429), 'slow', false],
    ['Core failed', () => answer(503), 'failed', false],
    ['a proxy failed', () => answer(502), 'failed', false],
    ['no answer', () => Promise.reject(new TypeError('fetch failed')), 'failed', false],
    ['not JSON', () => new Response('<html>', { status: 200 }), 'bad', true],
    ['no ciphertext', () => answer(200, {}), 'bad', true],
    ['a ciphertext cut short', () => answer(200, { ciphertext: ciphertext.slice(0, 20) }), 'bad', true],
    [
      'a ciphertext changed',
      () => answer(200, { ciphertext: ciphertext.slice(0, -2) + (ciphertext.endsWith('AA') ? 'BB' : 'AA') }),
      'bad',
      true,
    ],
  ];
  for (const [name, reply, is, isSpent] of cases) {
    const opened = await open(reply);
    assert.equal(opened.is, is, name);
    assert.equal(spent(opened), isSpent, name);
  }
  // another link's key opens nothing
  assert.equal((await open(() => answer(200, { ciphertext }), other)).is, 'bad');
  assert.equal(spent({ is: 'shown', value: '' }), true);
});

test('Core’s own pages are made of their own modules and Etro’s: nothing of the signed-in app, and no way for a value or a key to leave', () => {
  const src = resolve(import.meta.dirname, '../src');
  const isFile = (f: string) => statSync(f, { throwIfNoEntry: false })?.isFile();
  const file = (base: string) => [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find(isFile);
  /** every module of the web app's source an entry draws in, all the way down (Etro's left out of the answer) */
  const modulesOf = (entry: string) => {
    const seen = new Set<string>();
    const walk = (path: string) => {
      if (seen.has(path)) return;
      seen.add(path);
      const code = readFileSync(path, 'utf8');
      for (const m of code.matchAll(
        /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g,
      )) {
        const name = m[1] ?? m[2] ?? m[3]!;
        const base = name.startsWith('@/') ? join(src, name.slice(2)) : name.startsWith('.') ? resolve(dirname(path), name) : undefined;
        if (!base || /\.css$/.test(name)) continue;
        const found = file(base);
        assert.ok(found, `${path} imports ${name}, which is not there`);
        walk(found);
      }
    };
    walk(join(src, entry));
    return [...seen]
      .map((f) => f.slice(src.length + 1))
      .filter((f) => !f.startsWith('etro/'))
      .sort();
  };
  // the frame and the words every own page shares, the wordmark, and each page's own modules and catalogs
  const share = modulesOf('own/share/main.tsx');
  assert.deepEqual(share, [
    'i18n/de/share.ts',
    'i18n/en/share.ts',
    'own/OwnPage.tsx',
    'own/share/SharePage.tsx',
    'own/share/main.tsx',
    'own/share/open.ts',
    'own/share/words.ts',
    'own/words.ts',
    'shell/VigilMark.tsx',
  ]);
  const handOver = modulesOf('own/github-app/main.tsx');
  assert.deepEqual(handOver, [
    'i18n/de/handoff.ts',
    'i18n/en/handoff.ts',
    'own/OwnPage.tsx',
    'own/github-app/main.tsx',
    'own/words.ts',
    'shell/VigilMark.tsx',
  ]);
  for (const f of [...new Set([...share, ...handOver])].filter((f) => f.startsWith('own/'))) {
    const code = readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    // nothing is written to this browser's storage, said to the console, sent anywhere but by `fetch` in open.ts, or
    // drawn as markup
    for (const never of [
      /\.setItem\(/,
      /sessionStorage/,
      /indexedDB/,
      /document\.cookie/,
      /console\./,
      /innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|document\.write/,
      /sendBeacon|XMLHttpRequest|WebSocket|EventSource|postMessage/,
      /pushState/,
      /serviceWorker/,
    ])
      assert.ok(!never.test(code), `${f} has ${never}`);
    if (f !== 'own/share/open.ts') assert.ok(!/\bfetch\(/.test(code), `${f} asks the network`);
  }
  // the one request there is: one `fetch`, of the link's own path; one change to history, which takes the key out
  const open = readFileSync(join(src, 'own/share/open.ts'), 'utf8');
  assert.equal(open.match(/\.fetch\(/g)?.length, 1);
  assert.match(open, /history\.replaceState\(null, '', location\.pathname\)/);
  assert.equal(open.match(/replaceState/g)?.length, 1);
  // the hand-over sends one thing: its form, to the address Core wrote in
  const handOverCode = readFileSync(join(src, 'own/github-app/main.tsx'), 'utf8');
  assert.equal(handOverCode.match(/\.submit\(\)/g)?.length, 1);
});
