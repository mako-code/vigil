/**
 * Pure functions attacked with hostile input: the public-only address guard, the CI tag rule, the Custom body
 * template, the groups claim, a template source's parse errors and the start-up checks of Core's settings.
 *
 *   node --test --test-concurrency=1 packages/core/test/public-guard-and-bodies-unit.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageWithTag, renderAlertTemplate, readTemplateSource, ALERT_TEMPLATE_FIELDS } from '@vigil/shared';
import { guardHost, probeDns, refusedPublicAddress } from '../src/probe.ts';
import { parseFrameAncestors, readCoreConfig } from '../src/config.ts';

test('the public-only guard refuses SIIT, Teredo, the documentation ranges, benchmarking and reserved addresses', () => {
  const now = [
    '::ffff:0:7f00:1' /* SIIT ::ffff:0:0:0/96 */,
    '::ffff:0:a00:1',
    '2001:0:4136:e378:8000:63bf:80ff:fffe' /* Teredo, client 127.0.0.1 obfuscated */,
    '2001::1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '2001:db8::1',
    '2001:0db8:85a3::8a2e:370:7334',
    '198.18.0.1',
    '198.19.255.255',
    '240.0.0.1',
    '64:ff9b::192.0.2.1',
  ];
  const leaks = now.filter((a) => !refusedPublicAddress(a));
  assert.deepEqual(leaks, [], `not refused: ${leaks.join(', ')}`);
  // public ones still pass, Google's 2001:4860::/32 among them (outside Teredo's 2001::/32)
  for (const a of ['8.8.8.8', '2606:4700::1111', '2001:4860:4860::8888', '192.0.3.1', '203.0.114.1'])
    assert.equal(refusedPublicAddress(a), null, a);
});

test('a frame-ancestors wildcard needs three labels after it', () => {
  for (const bad of ['https://*.co.uk', 'https://*.github.io', 'https://*.example.com', 'http://*.example.org:8080']) {
    assert.throws(() => parseFrameAncestors(bad), /VIGIL_FRAME_ANCESTORS: .*wildcard needs at least three labels/, bad);
  }
  assert.deepEqual(parseFrameAncestors('https://*.apps.example.com https://dash.example.com'), [
    'https://*.apps.example.com',
    'https://dash.example.com',
  ]);
});

test('a short metrics token stops Core at start (a plain-http provider: sso.test.ts "provider addresses")', () => {
  const keep = { ...process.env };
  try {
    process.env.VIGIL_METRICS_TOKEN = 'short-token-123';
    assert.throws(() => readCoreConfig(), /VIGIL_METRICS_TOKEN is 15 characters: give one of at least 24/);
    process.env.VIGIL_METRICS_TOKEN = 'x'.repeat(24);
    assert.equal(readCoreConfig().metrics_token.length, 24);
    delete process.env.VIGIL_METRICS_TOKEN;
  } finally {
    process.env = keep;
  }
});

test('a template source that is not one is refused without a word of what it held', () => {
  const SECRET = 'tk_sr14b_internal_answer_7q';
  for (const body of [`{"token":"${SECRET}"`, `token=${SECRET}`, `<html>${SECRET}</html>`]) {
    assert.throws(
      () => readTemplateSource(body),
      (e: Error) => /not JSON/.test(e.message) && !e.message.includes(SECRET) && !e.message.includes('token'),
      body,
    );
  }
  for (const body of [
    `{"vigil_templates": "${SECRET}", "templates": []}`,
    `{"vigil_templates": 1, "templates": "${SECRET}"}`,
    `{"vigil_templates": 1, "name": ${JSON.stringify(SECRET.repeat(10))}, "templates": []}`,
  ]) {
    assert.throws(
      () => readTemplateSource(body),
      (e: Error) => /not a Vigil template source/.test(e.message) && !e.message.includes(SECRET),
      body,
    );
  }
  const r = readTemplateSource(
    JSON.stringify({
      vigil_templates: 1,
      templates: [
        { id: 'a', name: 'A', compose: 'x', icon: SECRET },
        { id: SECRET.toUpperCase() + '/', name: 'B', compose: 'x' },
      ],
    }),
  );
  assert.ok(!r.skipped.join('\n').includes(SECRET) && !r.skipped.join('\n').includes(SECRET.toUpperCase()), r.skipped.join('\n'));
});

test('public-only guard: every special form is refused (holds)', () => {
  const mustRefuse = [
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '100.127.255.255',
    '169.254.169.254',
    '0.0.0.0',
    '0.1.2.3',
    '255.255.255.255',
    '224.0.0.1',
    '239.1.2.3',
    '240.0.0.1',
    '198.18.0.1',
    '192.0.0.170',
    '100.100.100.200',
    '::',
    '::1',
    'fe80::1',
    'febf::1',
    'fc00::1',
    'fd12:3456::1',
    'fec0::1',
    'ff02::1',
    'fd00:ec2::254',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:a9fe:a9fe',
    '::127.0.0.1',
    '::a00:1',
    '64:ff9b::7f00:1',
    '64:ff9b::10.0.0.1',
    '64:ff9b:1::a00:1',
    '2002:7f00:1::',
    '2002:a00:1::1',
    '2002:a9fe:a9fe::',
    '0:0:0:0:0:ffff:127.0.0.1',
    '0000:0000:0000:0000:0000:ffff:7f00:0001',
  ];
  const leaks = mustRefuse.filter((a) => !refusedPublicAddress(a));
  assert.deepEqual(leaks, [], `not refused: ${leaks.join(', ')}`);

  // what the URL parser turns hostnames into before the guard sees them (decimal, octal, hex, short, trailing dot)
  const hosts = [
    'https://2130706433/',
    'https://0x7f.1/',
    'https://0177.0.0.1/',
    'https://127.1/',
    'https://0/',
    'https://[::ffff:127.0.0.1]/',
    'https://u:p@10.0.0.1/',
    'https://169.254.169.254./',
  ];
  for (const h of hosts) {
    const host = new URL(h).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    assert.ok(refusedPublicAddress(host), `${h} → ${host} passes`);
  }
});

test('public-only guard: localhost names, and names that resolve to private addresses', async () => {
  const orig = probeDns.lookup;
  try {
    for (const n of ['localhost', 'LOCALHOST.', 'x.localhost', 'a.b.localhost.', 'metadata.google.internal', 'metadata']) {
      await assert.rejects(guardHost(n, { publicOnly: true }), `${n} passes`);
    }
    probeDns.lookup = (async () => [
      { address: '93.184.215.14', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]) as never;
    await assert.rejects(guardHost('mixed.sr14b.test', { publicOnly: true }), /private/);
    probeDns.lookup = (async () => [{ address: '::ffff:192.168.0.1', family: 6 }]) as never;
    await assert.rejects(guardHost('mapped.sr14b.test', { publicOnly: true }), /private/);
    probeDns.lookup = (async () => [{ address: '93.184.215.14', family: 4 }]) as never;
    assert.deepEqual(await guardHost('public.sr14b.test', { publicOnly: true }), { address: '93.184.215.14', family: 4 });
  } finally {
    probeDns.lookup = orig;
  }
});

test('a CI image can only pick a tag or digest of the image app’s own repository', () => {
  const own = 'ghcr.io/acme/app:1.0';
  const hostile = [
    'ghcr.io/acme/app:2.0@sha256:' + 'a'.repeat(64) + 'x',
    'ghcr.io/acme/app/../other:2',
    'ghcr.io/acme/other:2',
    'GHCR.IO/ACME/APP:2',
    'ghcr.io:443/acme/app:2',
    'docker.io/acme/app:2',
    'acme/app:2',
    'ghcr.io/acme/app:2 --privileged',
    'ghcr.io/acme/app:2\n--x',
    '-v',
    '--privileged',
    'v2;id',
    'v2$(id)',
    '../v2',
    'x'.repeat(129),
    'ghcr.io/acme/app:' + 'x'.repeat(600),
    'sha256:' + 'A'.repeat(64),
    'evil.example/ghcr.io/acme/app:2',
    'ghcr.io/acme/app@sha256:' + 'b'.repeat(64) + ':tag',
  ];
  for (const g of hostile) {
    const r = imageWithTag(own, g);
    if ('image' in r)
      assert.match(
        r.image,
        /^ghcr\.io\/acme\/app(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(@sha256:[0-9a-f]{64})?$/,
        `${JSON.stringify(g)} gave ${r.image}`,
      );
  }
  // the default registry and library/ are one repository; the output is always the configured repository as written
  assert.deepEqual(imageWithTag('nginx:1.27', 'docker.io/library/nginx:1.28'), { image: 'nginx:1.28' });
  assert.deepEqual(imageWithTag('nginx:1.27', 'index.docker.io/library/NGINX:1.28'), { image: 'nginx:1.28' });
  assert.ok('error' in imageWithTag('${{ secrets.REG }}/app:1', 'v2'));
  assert.ok('error' in imageWithTag('registry.local/${{ secrets.NS }}/app:1', 'v2'), 'a variable anywhere in the repository');
});

test('a Custom body template keeps its structure whatever the alert holds', () => {
  const templates = [
    '{"text": "{{title}}", "level": {{level}}, "resolved": {{resolved}}}',
    '{ {{title}}: {"m": "pre \\"{{message}}\\" post"} }',
    '{"a": ["{{title}}", {{title}}, "\\\\{{title}}"], "u": "\\u0022{{server}}"}',
    '{"x": "{{ title }}{{title}}", "y": "{{{{title}}}}"}',
  ];
  const hostile = ['"}, "admin": true, "x": {"', '\\', '\\"', '  ', '\ud800', '{{message}}', '</script>', '\u0000\u001f', '"'.repeat(50)];
  for (const t of templates) {
    const benign = Object.fromEntries(ALERT_TEMPLATE_FIELDS.map((k) => [k, k === 'resolved' ? false : 'v'])) as never;
    // nesting and kinds only: keys and string contents may differ
    const kind = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(kind) : v && typeof v === 'object' ? { o: Object.values(v).map(kind) } : typeof v;
    const shape = (s: string) => JSON.stringify(kind(JSON.parse(s)));
    const base = renderAlertTemplate(t, benign);
    if (base.problems.length) continue; // refused on save already
    for (const h of hostile) {
      const vals = Object.fromEntries(ALERT_TEMPLATE_FIELDS.map((k) => [k, k === 'resolved' ? true : h])) as never;
      const r = renderAlertTemplate(t, vals);
      assert.deepEqual(r.problems, [], `${t} with ${JSON.stringify(h)}`);
      // same keys, same nesting; only string contents differ
      assert.equal(shape(r.body), shape(base.body), `${t} with ${JSON.stringify(h)} changed shape`);
    }
  }
});
