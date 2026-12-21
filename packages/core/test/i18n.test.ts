/**
 * Languages (docs/site Language): Core's refusals carry a code the UI says in the person's language (the English stays
 * in `error`), a person's choice of language is kept with their account, Core's default language is the admins', and
 * an alerter writes its alerts in its own language, else Core's default.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { startCore } from './helpers.ts';
import { coreText } from '@vigil/shared/i18n/core';

const v = await startCore({});
const got: { path: string; body: any }[] = [];
const sink = createServer((req: IncomingMessage, res: ServerResponse) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    try {
      got.push({ path: req.url ?? '', body: JSON.parse(b) });
    } catch {
      got.push({ path: req.url ?? '', body: b });
    }
    res.writeHead(200).end('ok');
  });
});
await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
const SINK = `http://127.0.0.1:${(sink.address() as { port: number }).port}`;
after(async () => {
  sink.close();
  await v.stop();
});

test('a refusal carries its code and values; the English stays in error, the German comes from the code', async () => {
  const res = await v.fetch('/api/v1/CreateTag', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '' }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; code?: string; params?: Record<string, unknown> };
  assert.equal(body.error, 'A tag needs a name');
  assert.ok(body.code?.startsWith('err.'), JSON.stringify(body));
  assert.equal(coreText(body.code!, body.params, 'en'), 'A tag needs a name');
  assert.equal(coreText(body.code!, body.params, 'de'), 'Ein Tag muss einen Namen haben');
  // with values: a tag that exists names itself in both
  await v.write('CreateTag', { name: 'i18n-twice' });
  const again = await v.fetch('/api/v1/CreateTag', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'i18n-twice' }),
  });
  const a = (await again.json()) as { error: string; code?: string; params?: Record<string, unknown> };
  assert.equal(a.error, 'i18n-twice exists');
  assert.deepEqual(a.params, { name: 'i18n-twice' });
  assert.equal(coreText(a.code!, a.params, 'de'), 'i18n-twice gibt es schon');
});

test("a person's language is kept with their account; null follows the browser again", async () => {
  assert.deepEqual(await v.write('SetUserLanguage', { language: 'de' }), { ok: true, language: 'de' });
  const me = (await (await v.fetch('/auth/me')).json()) as { user: { language?: string } };
  assert.equal(me.user.language, 'de');
  await v.write('SetUserLanguage', { language: null });
  const me2 = (await (await v.fetch('/auth/me')).json()) as { user: { language?: string } };
  assert.equal(me2.user.language, undefined);
  const bad = await v.fetch('/api/v1/SetUserLanguage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ language: 'fr' }),
  });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { code: string }).code, /^err\.language\./);
});

test("Core's default language is the admins'; /auth/info says it", async () => {
  assert.equal((await v.read('GetLanguageSettings')).default_language, 'en');
  await v.write('SetDefaultLanguage', { language: 'de' });
  assert.equal((await v.read('GetLanguageSettings')).default_language, 'de');
  const info = (await (await fetch(`${v.url}/auth/info`)).json()) as { default_language: string };
  assert.equal(info.default_language, 'de');
  await v.write('SetDefaultLanguage', { language: 'en' });
});

test("an alerter writes in its own language, else Core's default", async () => {
  const de = await v.write('CreateNotificationChannel', {
    name: 'i18n-de',
    config: { endpoint: { type: 'Custom', params: { url: `${SINK}/de` } }, language: 'de' },
  });
  const plain = await v.write('CreateNotificationChannel', {
    name: 'i18n-default',
    config: { endpoint: { type: 'Custom', params: { url: `${SINK}/default` } } },
  });
  const sent = async (id: string, path: string) => {
    got.length = 0;
    const u = await v.run('TestNotificationChannel', { channel: id });
    assert.ok(u.success, v.logsOf(u));
    const hit = got.find((g) => g.path === path);
    assert.ok(hit, `nothing reached ${path}`);
    return hit!.body as { title: string; message?: string; body?: string };
  };
  assert.equal((await sent(de.id, '/de')).title, 'Test-Alert von i18n-de');
  assert.equal((await sent(plain.id, '/default')).title, 'Test alert from i18n-default');
  // the default follows Core's
  await v.write('SetDefaultLanguage', { language: 'de' });
  assert.equal((await sent(plain.id, '/default')).title, 'Test-Alert von i18n-default');
  await v.write('SetDefaultLanguage', { language: 'en' });
  await v.write('DeleteNotificationChannel', { channel: de.id });
  await v.write('DeleteNotificationChannel', { channel: plain.id });
});
