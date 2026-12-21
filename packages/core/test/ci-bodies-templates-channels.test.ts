/**
 * An image app's webhook and a CI's own body (apps), app template sources read through the public-only address guard,
 * Google Chat alerts and a Custom alerter's body template. Against a real Core (one from VIGIL_TEST_PORT_BASE's range,
 * or 9560) with a local fixture server; nothing here reaches a third party.
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { canonicalRepository, imageWithTag, readTemplateSource, renderAlertTemplate } from '@vigil/shared';
import { refusedAddress, refusedPublicAddress } from '../src/probe.ts';
import { startCore, type Vigil } from './helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  fn: () => Promise<T | undefined | false | null> | T | undefined | false | null,
  ms = 30_000,
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const x = await fn();
    if (x) return x;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await sleep(300);
  }
}

// ------------------------------------------------------------------ fixtures: a template host and an alert recorder
interface Rec {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}
const reqs: Rec[] = [];
let srcBase = '';
let otherPort = 0;
/** what /changing.json serves: the tests change it to see a refresh */
let changing = { name: 'v1', fail: false };

const doc = (templates: unknown[], name = 'Acme') => JSON.stringify({ vigil_templates: 1, name, templates });
const COMPOSE = 'services:\n  web:\n    image: traefik/whoami:v1.11\n    ports:\n      - "${PORT:-8000}:80"\n';
const json = (res: ServerResponse, body: string, type = 'application/json') => (
  res.writeHead(200, { 'content-type': type, 'content-length': Buffer.byteLength(body) }),
  res.end(body)
);

const fixture = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = req.url ?? '';
    reqs.push({ method: req.method ?? '', path: url, headers: req.headers, body });
    const go = (to: string) => (res.writeHead(302, { location: to }), res.end());
    switch (url) {
      case '/good.json':
        return json(
          res,
          doc([
            {
              id: 'whoami',
              name: 'Whoami',
              description: 'Answers with the request it sees.',
              category: 'Web',
              icon: 'globe',
              icon_url: 'https://cdn.example.net/logo.png',
              compose: COMPOSE,
              env: 'PORT=8123',
              docs: 'https://example.com/whoami',
            },
            { id: 'from-url', name: 'From a URL', category: 'Web', compose_url: `${srcBase}/compose/web.yaml` },
            { id: 'bad-docs', name: 'Bad docs', compose: COMPOSE, docs: 'javascript:alert(1)' },
            { id: 'both', name: 'Both', compose: COMPOSE, compose_url: `${srcBase}/compose/web.yaml` },
            { id: 'whoami', name: 'Twice', compose: COMPOSE },
          ]),
        );
      case '/compose/web.yaml':
        return json(res, COMPOSE.replace('whoami:v1.11', 'whoami:v1.10'), 'text/plain; charset=utf-8');
      case '/redirect-ok':
        return go('/good.json');
      case '/html':
        return json(res, doc([{ id: 'x', name: 'X', compose: COMPOSE }]), 'text/html');
      case '/bad.json':
        return json(res, '{"vigil_templates": 1, "templates": [');
      case '/wrong.json':
        return json(res, JSON.stringify({ templates: [] }));
      case '/many.json':
        return json(res, doc(Array.from({ length: 201 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, compose: COMPOSE }))));
      case '/big.json':
        return json(res, `{"vigil_templates":1,"templates":[],"pad":"${'x'.repeat(3 * 1024 * 1024)}"}`);
      case '/big-chunked.json': {
        // no Content-Length: the cap holds while it streams
        res.writeHead(200, { 'content-type': 'application/json' });
        const chunk = 'x'.repeat(64 * 1024);
        let n = 0;
        const more = () => {
          while (n < 48) {
            n++;
            if (!res.write(chunk)) return void res.once('drain', more);
          }
          res.end();
        };
        res.write('{"vigil_templates":1,"templates":[],"pad":"');
        res.on('error', () => {});
        more();
        return;
      }
      case '/redirect-private':
        return go('https://10.1.2.3/templates.json');
      case '/redirect-metadata':
        return go('https://169.254.169.254/latest/meta-data/');
      case '/redirect-loopback':
        return go('https://127.0.0.1:1/templates.json');
      case '/redirect-mapped':
        return go('https://[::ffff:192.168.0.10]/templates.json');
      case '/redirect-http':
        return go(`http://127.0.0.1:${otherPort}/templates.json`);
      case '/changing.json':
        if (changing.fail) return (res.writeHead(500), res.end('down'));
        return json(res, doc([{ id: changing.name, name: `Version ${changing.name}`, compose: COMPOSE }], 'Changing'));
      default:
        // the alert endpoints: anything else is recorded and answered ok
        return json(res, '{"ok":true}');
    }
  });
});
const other = createServer((_req, res) => json(res, doc([{ id: 'x', name: 'X', compose: COMPOSE }])));

let v: Vigil;
const CORE_SECRET = 'g4-core-shared-webhook-secret';

before(async () => {
  await new Promise<void>((r) => fixture.listen(0, '127.0.0.1', r));
  srcBase = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  otherPort = (other.address() as AddressInfo).port;
  v = await startCore({
    env: {
      VIGIL_TEMPLATE_SOURCE_ALLOW: `127.0.0.1:${(fixture.address() as AddressInfo).port}`,
      VIGIL_WEBHOOK_SECRET: CORE_SECRET,
      VIGIL_LOCAL_AGENT: 'false',
    },
  });
});
after(async () => {
  await v?.stop();
  fixture.close();
  other.close();
});

// ------------------------------------------------------------------ the pure parts
test('a body template escapes every value where it sits, so none breaks out of its string', () => {
  const nasty = 'say "hi", \\ back\nslash\t{{type}} }} </script> \u2028';
  const values = {
    id: 'a1',
    delivery: 'a1:Warning',
    type: 'Custom',
    level: 'Warning',
    resolved: false,
    title: nasty,
    message: `", "admin": true, "x": "`,
    target_type: 'System',
    target_name: 'n',
    server: '',
    time: '2026-11-19T00:00:00.000Z',
    link: 'http://vigil/alerts',
  } as const;
  const r = renderAlertTemplate('{"text": "{{title}}", "m": "{{ message }}", "r": {{resolved}}, "whole": {{title}}, "lit": "{{"}', values);
  assert.deepEqual(r.problems, []);
  const j = JSON.parse(r.body);
  assert.equal(j.text, nasty);
  assert.equal(j.whole, nasty);
  assert.equal(j.m, values.message);
  assert.equal(j.admin, undefined, 'a value never adds a key');
  assert.equal(j.r, false);
  assert.equal(j.lit, '{{', 'a {{ that is no placeholder stays as written');
  // a {{ inside a value is never read as a placeholder (one pass)
  assert.ok(r.body.includes('{{type}}'));
  assert.ok(!r.body.includes('"Custom"'));
  // unknown fields and a body that is not JSON once filled in are refused
  assert.match(renderAlertTemplate('{"a": "{{password}}"}', values).problems[0]!, /not a field/);
  assert.match(renderAlertTemplate('{"a": "{{title}}"', values).problems[0]!, /not JSON/);
  assert.match(renderAlertTemplate('{"a": {{title}} {{title}}}', values).problems[0]!, /not JSON/);
});

test('a CI tag goes on the image’s own repository only', () => {
  assert.deepEqual(imageWithTag('ghcr.io/acme/app:1.0', 'v2'), { image: 'ghcr.io/acme/app:v2' });
  assert.deepEqual(imageWithTag('ghcr.io/acme/app:1.0', 'ghcr.io/acme/app:2.0'), { image: 'ghcr.io/acme/app:2.0' });
  const digest = `sha256:${'a'.repeat(64)}`;
  assert.deepEqual(imageWithTag('ghcr.io/acme/app:1.0', digest), { image: `ghcr.io/acme/app@${digest}` });
  assert.deepEqual(imageWithTag('nginx', 'docker.io/library/nginx:1.29'), { image: 'nginx:1.29' });
  assert.deepEqual(imageWithTag('localhost:5000/app:1', 'localhost:5000/app:2'), { image: 'localhost:5000/app:2' });
  for (const bad of [
    'evil.io/acme/app:1',
    'ghcr.io/acme/other:1',
    'docker.io/acme/app:1',
    'ghcr.io/acme/app',
    'v2; rm -rf /',
    '../x',
    '-flag',
    'a'.repeat(200),
    'sha256:abc',
    'localhost:1',
  ]) {
    assert.ok('error' in imageWithTag('ghcr.io/acme/app:1.0', bad), bad);
  }
  assert.ok(
    'error' in imageWithTag('ghcr.io/acme/${{ secrets.APP }}:1', 'v2'),
    'a variable in the repository is never filled from outside',
  );
  assert.equal(canonicalRepository('nginx'), 'docker.io/library/nginx');
  assert.equal(canonicalRepository('index.docker.io/acme/app'), 'docker.io/acme/app');
});

test('the public-only guard refuses private, loopback and metadata addresses in every form', () => {
  for (const ip of [
    '10.0.0.1',
    '172.16.5.4',
    '192.168.1.1',
    '127.0.0.1',
    '100.64.0.1',
    '169.254.169.254',
    '::1',
    'fd00::1',
    'fc12::1',
    '::ffff:192.168.1.1',
    '::ffff:7f00:1',
    '64:ff9b::a00:1',
    '2002:a00:1::1',
    '0.0.0.0',
    'fe80::1',
  ]) {
    assert.ok(refusedPublicAddress(ip), ip);
  }
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) assert.equal(refusedPublicAddress(ip), null, ip);
  // the probe's own rule is as it was: a private address stays allowed there
  assert.equal(refusedAddress('10.0.0.1'), null);
});

test('a template source document is read into its valid templates; the rest are counted', () => {
  assert.throws(() => readTemplateSource('{not json'), /not JSON/);
  assert.throws(() => readTemplateSource('{"templates": []}'), /not a Vigil template source/);
  const r = readTemplateSource(
    doc([
      { id: 'a', name: 'A', compose: COMPOSE, docs: 'javascript:alert(1)' },
      { id: 'b', name: 'B', compose: COMPOSE },
      { id: 'b', name: 'B again', compose: COMPOSE },
      { id: 'c', name: 'C' },
      { id: '../x', name: 'D', compose: COMPOSE },
    ]),
  );
  assert.deepEqual(
    r.templates.map((t) => t.id),
    ['b'],
  );
  assert.equal(r.skipped.length, 4);
});

// ------------------------------------------------------------------ alerts
test('Google Chat gets a text message; a Custom body template is filled in, escaped, checked and signed as sent', async () => {
  const chat = await v.write('CreateNotificationChannel', {
    name: 'g4-chat',
    config: {
      alert_types: ['Custom', 'Test'],
      endpoint: { type: 'GoogleChat', params: { url: `${srcBase}/v1/spaces/AAA/messages?key=k&token=t` } },
    },
  });
  const u = await v.run('TestNotificationChannel', { channel: chat.id }, 30_000);
  assert.ok(u.success, v.logsOf(u));
  const got = await until('the chat message', () => reqs.find((r) => r.path.startsWith('/v1/spaces/AAA/messages')));
  const body = JSON.parse(got.body);
  assert.deepEqual(Object.keys(body), ['text']);
  assert.match(body.text, /Test alert from g4-chat/);
  assert.ok(body.text.includes(`<${v.url}/alerts/channels/${chat.id}|Open in Vigil>`));

  // a template that is not JSON once filled in, or names no field, is refused on save
  const bad = (t: string) =>
    v.write('CreateNotificationChannel', {
      name: `g4-bad-${Math.random().toString(36).slice(2, 7)}`,
      config: { endpoint: { type: 'Custom', params: { url: `${srcBase}/custom`, body_template: t } } },
    });
  await assert.rejects(bad('{"text": "{{title}}"'), /400.*body template/);
  await assert.rejects(bad('{"text": "{{secret}}"}'), /400.*not a field/);
  await assert.rejects(bad('{"text": {{title}} {{title}}}'), /400.*not JSON/);
  await assert.rejects(
    v.write('TestNotificationEndpoint', {
      endpoint: { type: 'Custom', params: { url: `${srcBase}/custom`, body_template: '{"a": {{title}' } },
    }),
    /400.*body template/,
  );

  const secret = 'g4-custom-signing-secret';
  const custom = await v.write('CreateNotificationChannel', {
    name: 'g4-custom',
    config: {
      alert_types: ['Custom'],
      endpoint: {
        type: 'Custom',
        params: {
          url: `${srcBase}/custom-tpl`,
          secret,
          body_template: '{"text": "{{level}}: {{message}}", "resolved": {{resolved}}, "kind": "{{type}}", "id": "{{delivery}}"}',
        },
      },
    },
  });
  // and one saved, then changed to a broken template, is refused too (the save, not only the create)
  await assert.rejects(
    v.write('UpdateNotificationChannel', {
      channel: custom.id,
      config: { endpoint: { type: 'Custom', params: { body_template: '{"x": ' } } },
    }),
    /400.*body template/,
  );

  const nasty = 'Rolling "db" \\ now\nline two {{type}} }}';
  const s = await v.run('SendAlert', { level: 'Warning', message: nasty, channels: [custom.id] }, 30_000);
  assert.ok(s.success, v.logsOf(s));
  const sent = await until('the templated alert', () => reqs.find((r) => r.path === '/custom-tpl'));
  const j = JSON.parse(sent.body);
  assert.equal(j.text, `Warning: ${nasty}`);
  assert.equal(j.resolved, true);
  assert.equal(j.kind, 'Custom');
  assert.match(j.id, /:/);
  // the signature is over the body exactly as sent
  const sig = String(sent.headers['x-vigil-signature']);
  const t = /t=(\d+)/.exec(sig)![1];
  assert.equal(/v1=([0-9a-f]{64})/.exec(sig)![1], createHmac('sha256', secret).update(`${t}.${sent.body}`).digest('hex'));
  // the template is shown back as saved (it holds no secret), the secret is not to a non-admin
  const back = await v.read('GetNotificationChannel', { channel: custom.id });
  assert.match(back.config.endpoint.params.body_template, /\{\{message\}\}/);
});

// ------------------------------------------------------------------ template sources
test('template sources: read through the guard, capped, checked; only admins manage them; the wizard gets them marked', async () => {
  const add = (url: string) => v.write('AddTemplateSource', { url });
  // the guard: plain http, private, loopback, metadata and mapped addresses, before or after a redirect
  await assert.rejects(add('http://example.com/templates.json'), /400.*Only https/);
  await assert.rejects(add('https://10.0.0.7/templates.json'), /400.*private address/);
  await assert.rejects(add('https://127.0.0.1:1/templates.json'), /400.*loopback/);
  await assert.rejects(add('https://169.254.169.254/latest/meta-data/'), /400.*link-local/);
  await assert.rejects(add('https://metadata.google.internal/computeMetadata/v1/'), /400.*metadata/);
  await assert.rejects(add('https://localhost/templates.json'), /400.*loopback/);
  await assert.rejects(add('https://user:pw@example.com/t.json'), /400.*user name or password/);
  await assert.rejects(add(`${srcBase}/redirect-private`), /400.*redirects to 10\.1\.2\.3.*private address/);
  await assert.rejects(add(`${srcBase}/redirect-metadata`), /400.*redirects to 169\.254\.169\.254.*link-local/);
  await assert.rejects(add(`${srcBase}/redirect-loopback`), /400.*redirects to 127\.0\.0\.1:1.*loopback/);
  await assert.rejects(add(`${srcBase}/redirect-mapped`), /400.*redirects to .*private address/);
  await assert.rejects(add(`${srcBase}/redirect-http`), /400.*redirects to 127\.0\.0\.1:\d+: only https/);
  // the cap (declared, and while it streams), the content type, the JSON, the count
  await assert.rejects(add(`${srcBase}/big.json`), /400.*larger than 2048 KiB/);
  await assert.rejects(add(`${srcBase}/big-chunked.json`), /400.*larger than 2048 KiB/);
  await assert.rejects(add(`${srcBase}/html`), /400.*text\/html, not JSON/);
  await assert.rejects(add(`${srcBase}/bad.json`), /400.*not JSON/);
  await assert.rejects(add(`${srcBase}/wrong.json`), /400.*not a Vigil template source/);
  await assert.rejects(add(`${srcBase}/many.json`), /400.*at most 200 templates/);
  assert.equal((await v.read<any[]>('ListTemplateSources')).length, 0, 'nothing refused was kept');

  // a non-admin can neither see nor change the sources
  await v.as('g4-plain', 'g4-plain-password-1');
  const plainId = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'g4-plain').id;
  await v.write('UpdateUserCreateRights', { user: plainId, enabled: true });
  const plain = await v.as('g4-plain', 'g4-plain-password-1');
  await assert.rejects(plain.write('AddTemplateSource', { url: `${srcBase}/good.json` }), /403/);
  await assert.rejects(plain.read('ListTemplateSources'), /403/);

  // a good one (through a redirect on its own host): its valid templates, the rest counted
  const s = await add(`${srcBase}/redirect-ok`);
  assert.equal(s.templates, 2, JSON.stringify(s));
  assert.equal(s.skipped.count, 3, JSON.stringify(s.skipped));
  assert.match(s.skipped.reasons.join('\n'), /docs/);
  await assert.rejects(add(`${srcBase}/redirect-ok`), /409/);
  await assert.rejects(plain.write('RefreshTemplateSource', { id: s.id }), /403/);
  await assert.rejects(plain.write('RemoveTemplateSource', { id: s.id }), /403/);

  // the wizard's list: marked with the source and its host, compose_url read, icon_url never handed on
  const list = await plain.read<any[]>('ListAppTemplates');
  const library = list.filter((t) => t.source === 'library');
  assert.ok(library.length && library.every((t) => t.de?.description && t.de.category));
  assert.deepEqual(await plain.read('GetAppTemplate', { id: library[0].id }), library[0]);
  assert.deepEqual(await plain.read('ListAppTemplates', { sources: [] }), []);
  await assert.rejects(plain.read('ListAppTemplates', { sources: 'library' }), /400/);
  await assert.rejects(plain.read('ListAppTemplates', { sources: ['unknown'] }), /400/);
  for (const source of ['library', 'yours', 'remote']) {
    assert.deepEqual(
      await plain.read('ListAppTemplates', { sources: [source] }),
      list.filter((t) => t.source === source),
    );
  }
  const mine = list.filter((t) => t.source === 'remote');
  assert.deepEqual(mine.map((t) => t.name).sort(), ['From a URL', 'Whoami']);
  for (const t of mine) {
    assert.equal(t.source_host, new URL(srcBase).host);
    assert.equal(t.source_name, 'Acme');
    assert.equal(t.icon_url, undefined);
    assert.match(t.id, /^src:/);
  }
  // the list says what they are, never their text; one is read whole when it is chosen
  for (const t of mine) assert.deepEqual([t.compose, t.env], [undefined, undefined], 'the list carries no text of a source');
  assert.equal(mine.find((t) => t.name === 'Whoami').has_env, true);
  const fromUrl = await plain.read('GetAppTemplate', { id: mine.find((t) => t.name === 'From a URL').id });
  assert.match(fromUrl.compose, /whoami:v1\.10/);
  const whoami = await plain.read('GetAppTemplate', { id: mine.find((t) => t.name === 'Whoami').id });
  assert.equal(whoami.env, 'PORT=8123');
  assert.equal(whoami.source_host, new URL(srcBase).host);
  await assert.rejects(plain.read('GetAppTemplate', { id: 'src:nope:whoami' }), /404/);

  // refresh: a new version replaces the templates; a failed read keeps them and says why
  const c = await add(`${srcBase}/changing.json`);
  changing = { name: 'v2', fail: false };
  const r1 = await v.write('RefreshTemplateSource', { id: c.id });
  assert.deepEqual(r1.names, ['Version v2']);
  changing = { name: 'v3', fail: true };
  const r2 = await v.write('RefreshTemplateSource', { id: c.id });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /answered 500/);
  assert.deepEqual(r2.names, ['Version v2']);

  await v.write('RemoveTemplateSource', { id: c.id });
  await v.write('RemoveTemplateSource', { id: s.id });
  assert.equal((await v.read<any[]>('ListAppTemplates')).filter((t) => t.source === 'remote').length, 0);
});

// ------------------------------------------------------------------ an image app's webhook, and a CI's body
const ciSign = (secret: string, body: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const ghSign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const post = (path: string, body: string, headers: Record<string, string>) =>
  fetch(`${v.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
let seq = 0;
const answer = async (r: Response): Promise<any> => r.json();

test('an image app deploys on a signed CI body or push; its own secret only; its own repository only; each body once', async () => {
  const image = 'localhost:1/g4-app:1.0';
  // a CI body is taken only with "A signed request from CI" on
  const d = await v.write('CreateApp', {
    name: 'g4-hooked',
    config: {
      source: 'image',
      server_id: (await v.write('CreateServer', { name: 'g4-nowhere', config: { address: 'wss://127.0.0.1:1' } })).id,
      service: { image },
      deploy_on: { ci: true },
      verify_s: 0,
    },
  });
  // its server never connects: each deploy fails there, after the CI's image is saved
  const ci = `/listener/custom/app/${d.id}/deploy`;
  const body = (x: object) => JSON.stringify({ ...x, n: ++seq });

  // no secret of its own: refused, even though Core has a shared secret (it never arms an image app)
  let b = body({ image: 'v2' });
  let r = await post(ci, b, { 'x-vigil-signature': ciSign(CORE_SECRET, b) });
  assert.equal(r.status, 401);
  b = JSON.stringify({ ref: 'refs/heads/main', after: 'a'.repeat(40), repository: { full_name: 'acme/app' }, n: ++seq });
  r = await post(`/listener/github/app/${d.id}/deploy`, b, { 'x-hub-signature-256': ghSign(CORE_SECRET, b), 'x-github-event': 'push' });
  assert.equal(r.status, 401);
  const urls0 = await v.read('GetWebhookUrls', { target: { type: 'App', id: d.id } });
  assert.equal(urls0.secret, 'none');
  assert.equal(urls0.accepting, false);
  assert.match(urls0.ci.url, new RegExp(`/listener/custom/app/${d.id}/deploy$`));

  const secret = 'g4-image-app-own-secret';
  await v.write('UpdateApp', { app: d.id, config: { webhook_secret: secret } });
  assert.equal((await v.read('GetWebhookUrls', { target: { type: 'App', id: d.id } })).ci.accepting, true);

  // a bad signature, an old one and one from the future are refused
  b = body({ image: 'v2' });
  assert.equal((await post(ci, b, { 'x-vigil-signature': ciSign('not-the-secret', b) })).status, 401);
  assert.equal((await post(ci, b, { 'x-vigil-signature': ciSign(secret, `${b} `) })).status, 401);
  assert.equal((await post(ci, b, {})).status, 401);
  r = await post(ci, b, { 'x-vigil-signature': ciSign(secret, b, Math.floor(Date.now() / 1000) - 600) });
  assert.equal(r.status, 401);
  assert.match((await answer(r)).error, /more than 5 minutes/);
  assert.equal((await post(ci, b, { 'x-vigil-signature': ciSign(secret, b, Math.floor(Date.now() / 1000) + 600) })).status, 401);

  // another repository, an app's image, a bad shape: refused before anything is taken
  for (const bad of [
    { image: 'evil.example/g4-app:2.0' },
    { image: 'localhost:1/other:2.0' },
    { image: 42 },
    { image: 'v2 --privileged' },
  ]) {
    b = body(bad);
    r = await post(ci, b, { 'x-vigil-signature': ciSign(secret, b) });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  b = '[1,2]';
  assert.equal((await post(ci, b, { 'x-vigil-signature': ciSign(secret, b) })).status, 400);
  assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, image, 'nothing changed the image');

  // a good one: Deploy starts as the saver, with the new tag saved as its image
  b = body({ image: 'v2' });
  const sig = ciSign(secret, b);
  r = await post(ci, b, { 'x-vigil-signature': sig });
  assert.equal(r.status, 202);
  const out = await answer(r);
  assert.equal(out.operation, 'DeployApp');
  const u = await v.waitUpdate(out.run_id, 60_000);
  assert.match(v.logsOf(u), /app: localhost:1\/g4-app:1\.0 → localhost:1\/g4-app:v2/);
  assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, 'localhost:1/g4-app:v2');
  // the same signed request again: a replay
  r = await post(ci, b, { 'x-vigil-signature': sig });
  assert.equal(r.status, 409);
  assert.equal((await answer(r)).replay, true);

  // a whole reference of its own repository, and a digest
  b = body({ image: 'localhost:1/g4-app:3.0' });
  r = await post(ci, b, { 'x-vigil-signature': ciSign(secret, b) });
  assert.equal(r.status, 202);
  await v.waitUpdate((await answer(r)).run_id, 60_000);
  assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, 'localhost:1/g4-app:3.0');

  // a push from its git host, signed with its own secret, deploys it too
  b = JSON.stringify({
    ref: 'refs/heads/main',
    after: 'b'.repeat(40),
    repository: { full_name: 'acme/app', pushed_at: Math.floor(Date.now() / 1000) },
    n: ++seq,
  });
  r = await post(`/listener/github/app/${d.id}/deploy`, b, { 'x-hub-signature-256': ghSign(secret, b), 'x-github-event': 'push' });
  assert.equal(r.status, 202);
  assert.equal((await answer(r)).operation, 'DeployApp');
  // an issue is not a push
  b = JSON.stringify({ action: 'opened', issue: {}, n: ++seq });
  r = await post(`/listener/github/app/${d.id}/deploy`, b, { 'x-hub-signature-256': ghSign(secret, b), 'x-github-event': 'issues' });
  assert.equal((await answer(r)).ignored, true);

  // a person with Operate cannot pick an image through DeployApp while the app takes no CI deploys: choosing the
  // image is Manage's, or CI's once someone with Manage turned that on (refused before a run starts)
  await v.as('g4-exec', 'g4-exec-password-1');
  const execId = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'g4-exec').id;
  await v.write('UpdateUserCreateRights', { user: execId, enabled: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: execId },
    resource_target: { type: 'App', id: d.id },
    permission: 'Operate',
  });
  const ex = await v.as('g4-exec', 'g4-exec-password-1');
  await v.write('UpdateApp', { app: d.id, config: { deploy_on: { ci: false } } });
  await assert.rejects(ex.execute('DeployApp', { app: d.id, image: 'v9' }), /needs Manage on g4-hooked/);
  // and never another repository, whoever asks
  await assert.rejects(v.execute('DeployApp', { app: d.id, image: 'evil.example/g4-app:9' }), /is not the image .* runs/);
  assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, 'localhost:1/g4-app:3.0');
  await v.write('UpdateApp', { app: d.id, config: { deploy_on: { ci: true } } });

  // turned off: answered and ignored
  await v.write('UpdateApp', { app: d.id, config: { webhook_enabled: false } });
  b = body({ image: 'v4' });
  r = await post(ci, b, { 'x-vigil-signature': ciSign(secret, b) });
  assert.equal(r.status, 200);
  assert.equal((await answer(r)).ignored, true);

  // the body cap holds for a CI body too
  const huge = `{"image":"v5","pad":"${'x'.repeat(26 * 1024 * 1024)}"}`;
  r = await post(ci, huge, { 'x-vigil-signature': ciSign(secret, 'x') });
  assert.equal(r.status, 413);
  await v.write('DeleteApp', { app: d.id });
  await v.write('DeleteServer', { server: 'g4-nowhere' });
});

test('an app takes a CI body with its own secret: it deploys whole, and takes images per service only', async () => {
  const s = await v.write('CreateApp', {
    name: 'g4-ci-app',
    config: { compose: 'services:\n  a:\n    image: busybox:1.37\n', deploy_on: { ci: true } },
  });
  const ci = `/listener/custom/app/${s.id}/deploy`;
  let b = JSON.stringify({ n: ++seq });
  // Core's shared secret is not taken for a CI body
  assert.equal((await post(ci, b, { 'x-vigil-signature': ciSign(CORE_SECRET, b) })).status, 401);
  const secret = 'g4-app-own-secret';
  await v.write('UpdateApp', { app: s.id, config: { webhook_secret: secret } });
  b = JSON.stringify({ image: 'busybox:1.36', n: ++seq });
  let r = await post(ci, b, { 'x-vigil-signature': ciSign(secret, b) });
  assert.equal(r.status, 400);
  assert.match((await answer(r)).error, /runs a compose file: give each service's image in images/);
  b = JSON.stringify({ n: ++seq });
  r = await post(ci, b, { 'x-vigil-signature': ciSign(secret, b) });
  assert.equal(r.status, 202);
  assert.equal((await answer(r)).operation, 'DeployApp');
  // a CI body goes to apps only
  assert.equal((await post(`/listener/custom/build/${s.id}/build`, b, { 'x-vigil-signature': ciSign(secret, b) })).status, 404);
  // manual only: a CI body runs nothing
  await v.write('UpdateApp', { app: s.id, config: { deploy_on: { manual: true } } });
  b = JSON.stringify({ n: ++seq });
  r = await post(ci, b, { 'x-vigil-signature': ciSign(secret, b) });
  assert.equal((await answer(r)).ignored, true);
  await sleep(500);
  await v.write('DeleteApp', { app: s.id }).catch(() => {});
});
