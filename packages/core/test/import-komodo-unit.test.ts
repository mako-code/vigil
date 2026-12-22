/**
 * The Komodo importer's pure parts: `[[VAR]]` rewriting, environments into secrets, the execution table, the plan over
 * Komodo's own JSON (fake-komodo.ts's data), and the source connection's bounds (an address guard, a size bound, a
 * timeout, a certificate pinned by its fingerprint). No Core, no network beyond loopback.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { EXECUTIONS, IMPORT_LIST_KINDS, IMPORT_WARNINGS } from '@vigil/shared';
import {
  envToSecrets,
  EXECUTION_MAP,
  mapExecution,
  planKomodo,
  refRules,
  rewriteVariables,
  workflowOfProcedure,
  channelOfAlerter,
  appOfStack,
  appOfDeployment,
  buildOf,
  type VigilView,
  workflowOfRepo,
} from '../src/import/komodo-plan.ts';
import { KomodoClient, readKomodo, resourceOf, idOf, type KomodoSnapshot } from '../src/import/komodo.ts';
import { CertificateNotTrusted, SourceError, sourceAddress, sourceJson } from '../src/import/source-http.ts';
import { komodoData } from './fake-komodo.ts';

function snapshot(admin = true): KomodoSnapshot {
  const d = komodoData({ prefix: 'u-' });
  const r = (xs: unknown[]) => xs.map((x) => resourceOf(x)!);
  return {
    version: '2.3.4',
    admin,
    servers: r([d.server]),
    stacks: r(d.stacks),
    deployments: r(d.deployments),
    builds: r(d.builds),
    builders: r(d.builders),
    repos: r(d.repos),
    procedures: r(d.procedures),
    actions: r(d.actions),
    syncs: r(d.syncs),
    alerters: r(d.alerters),
    variables: d.variables.map((v) => (admin || !v.is_secret ? v : { ...v, value: '#'.repeat(v.value.length) })),
    git_accounts: admin ? d.git.map((a) => ({ id: idOf(a), domain: a.domain, https: a.https, username: a.username, token: a.token })) : [],
    registry_accounts: admin ? d.registries.map((a) => ({ id: idOf(a), domain: a.domain, username: a.username, token: a.token })) : [],
    config_git: [{ domain: 'git.acme.lan', username: 'deploy' }],
    config_registries: [],
    tags: [{ id: idOf(d.tag), name: d.tag.name }],
    people: admin ? 2 : 0,
    truncated: [],
  };
}
const empty = (): VigilView => ({
  names: { Server: new Set(), App: new Set(), Build: new Set(), Workflow: new Set(), Blueprint: new Set(), NotificationChannel: new Set() },
  servers: [],
  apps: [],
  git: new Set(),
  registries: new Set(),
  tags: new Map(),
  machines: new Set(),
  secrets: new Set(),
  imported: new Map(),
});

/** the variables of the stand-in Komodo come over (only those become references) */
const RULES = refRules(['DB_PASSWORD', 'API_URL', 'SMTP_PASSWORD', 'my.var-1']);
test('[[VAR]] becomes ${{ secrets.VAR }} for a variable that comes over, counted; names a bare reference cannot take are written as keys; any other name stays as written', () => {
  assert.deepEqual(rewriteVariables('a [[DB_PASSWORD]] b [[API_URL]]', RULES), {
    text: 'a ${{ secrets.DB_PASSWORD }} b ${{ secrets.API_URL }}',
    n: 2,
    left: [],
  });
  assert.equal(rewriteVariables('x [[my.var-1]]', RULES).text, "x ${{ secrets['my.var-1'] }}");
  assert.equal(rewriteVariables('no [[ spaces ]] here', RULES).n, 0);
  // no variable of that name comes over (it would read whatever Vigil holds under it)
  assert.deepEqual(rewriteVariables('a [[DB_PASSWORD]] b [[VIGILS_OWN]]', RULES), {
    text: 'a ${{ secrets.DB_PASSWORD }} b [[VIGILS_OWN]]',
    n: 1,
    left: ['VIGILS_OWN'],
  });
  assert.deepEqual(
    rewriteVariables('a [[DB_PASSWORD]]'),
    { text: 'a [[DB_PASSWORD]]', n: 0, left: ['DB_PASSWORD'] },
    'with no rules, nothing becomes a reference',
  );
  // a name Core holds as its own secret is named by its key at the root
  assert.equal(rewriteVariables('[[TOKEN]]', refRules(['TOKEN'], ['TOKEN'])).text, "${{ secrets['/TOKEN'] }}");
});

test('an environment becomes secrets: plain values in the folder, [[VAR]] lines rewritten in place, no value left in clear', () => {
  const out = envToSecrets(
    '# c\nAPI_TOKEN=tok_live_x\nexport TZ="Europe/Berlin"\nURL=postgres://u:[[DB_PASSWORD]]@db/x\nEMPTY=\n1BAD=v\n',
    '/apps/shop',
    { rules: RULES },
  );
  assert.deepEqual(out.values, [
    { path: '/apps/shop', name: 'API_TOKEN', value: 'tok_live_x' },
    { path: '/apps/shop', name: 'TZ', value: 'Europe/Berlin' },
  ]);
  assert.equal(
    out.environment,
    'API_TOKEN=${{ secrets.API_TOKEN }}\nTZ=${{ secrets.TZ }}\nURL=postgres://u:${{ secrets.DB_PASSWORD }}@db/x\nEMPTY=',
  );
  assert.equal(out.rewritten, 1);
  assert.deepEqual(out.warnings, [{ code: 'nameUnread', params: { name: '1BAD' } }]);
  assert.doesNotMatch(out.environment, /tok_live_x|Europe\/Berlin/);
  // with no folder of its own, a reference names the key
  assert.equal(
    envToSecrets('NPM_TOKEN=x', '/builds/api', { explicit: true }).environment,
    "NPM_TOKEN=${{ secrets['/builds/api/NPM_TOKEN'] }}",
  );
  // a line whose [[NAME]] names no variable that comes over is a value like any other (a secret, as written)
  const other = envToSecrets('URL=postgres://u:[[NOT_KOMODOS]]@db/x', '/apps/shop', { rules: RULES });
  assert.deepEqual(
    [other.environment, other.values, other.left],
    ['URL=${{ secrets.URL }}', [{ path: '/apps/shop', name: 'URL', value: 'postgres://u:[[NOT_KOMODOS]]@db/x' }], ['NOT_KOMODOS']],
  );
  // and a key named as a secret of Core's own is named by its key in the folder
  assert.equal(
    envToSecrets('TOKEN=x', '/apps/shop', { rules: refRules([], ['TOKEN']) }).environment,
    "TOKEN=${{ secrets['/apps/shop/TOKEN'] }}",
  );
});

test("a stack's environment is what compose read from Komodo's file; a repository keeps its folder inside the agent's", () => {
  const read = (text: string, file: 'compose' | 'container') => {
    const r = envToSecrets(text, '/apps/x', { file });
    return [r.environment, r.values.map((x) => x.value), r.warnings.map((w) => w.code)];
  };
  assert.deepEqual(read('U=shop\nURL=pg://${U}@db\nX=${NOBODY}\n', 'compose'), [
    'U=${{ secrets.U }}\nURL=${{ secrets.URL }}',
    ['shop', 'pg://shop@db'],
    ['envUnresolved'],
  ]);
  assert.deepEqual(read('URL=pg://${U}@db\nJ={"a": 1}\n', 'container'), [
    "URL=${{ secrets.URL }}\nJ='${{ secrets.J }}'",
    ['pg://${U}@db', '{"a": 1}'],
    [],
  ]);
  const repo = (path: string) => {
    const r = workflowOfRepo(
      { id: '1', name: 'site', description: '', tags: [], info: {}, config: { path, repo: 'a/b' } } as never,
      undefined,
    );
    return [r.config.steps[0]!.path, r.warnings];
  };
  assert.deepEqual(repo('sites/shop'), ['sites/shop', []]);
  for (const path of ['/srv/shop', '~/shop', 'a/../../b'])
    assert.deepEqual(repo(path), ['', [{ code: 'settingLeft', params: { setting: 'path' } }]]);
});

test('every Komodo execution the table maps is a Vigil execution, and every warning code is one the UI words', () => {
  for (const [k, m] of Object.entries(EXECUTION_MAP)) if (m) assert.ok(m.call in EXECUTIONS, `${k} → ${m.call} is a Vigil execution`);
  const s = snapshot();
  assert.deepEqual(mapExecution(s, { type: 'PauseStack', params: { stack: 'x' } }, undefined), {
    skip: { code: 'callNotMapped', params: { call: 'PauseStack' } },
  });
  assert.deepEqual(mapExecution(s, { type: 'Nonsense' }, undefined), { skip: { code: 'callNotMapped', params: { call: 'Nonsense' } } });
  assert.deepEqual(mapExecution(s, { type: 'DeleteImage', params: { server: 'edge-1', name: 'redis:7.4' } }, undefined), {
    call: 'DeleteImage',
    params: { image: 'redis:7.4', server: 'edge-1' },
  });
  assert.deepEqual(mapExecution(s, { type: 'BatchDeployStackIfChanged', params: { pattern: 'shop*' } }, undefined), {
    call: 'DeployApp',
    params: { only_if_changed: true, pattern: 'shop*' },
    pattern: true,
  });
  // with a resolver: a target that did not come over leaves the step out
  const r = { server: () => undefined, name: () => undefined, id: () => undefined };
  assert.deepEqual(mapExecution(s, { type: 'RunBuild', params: { build: 'api' } }, r), {
    skip: { code: 'callTargetMissing', params: { name: 'api' } },
  });
  assert.ok(IMPORT_WARNINGS.includes('callNotMapped'));
});

test("a list read only up to its bound is said by its kind code, never by Komodo's call name or an English word", async () => {
  // a Komodo with more resource syncs than the importer reads; everything else is empty
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { page = 0, limit = 0 } = JSON.parse(body || '{}');
      const all = req.url?.endsWith('ListFullResourceSyncs')
        ? Array.from({ length: 2001 }, (_, i) => ({ _id: { $oid: `s${i}` }, name: `sync-${i}` }))
        : [];
      const out = req.url?.endsWith('GetVersion') ? { version: '2.0.0' } : limit ? all.slice(page * limit, (page + 1) * limit) : all;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const read = await readKomodo(
      new KomodoClient(sourceAddress(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`), { key: 'k', secret: 's' }),
    );
    assert.deepEqual(read.truncated, [{ kind: 'syncs', read: 2000 }]);
    const note = planKomodo(read, empty()).notes.find((n) => n.code === 'truncated');
    assert.deepEqual(note?.params, { kind: 'syncs', n: 2000 });
    assert.ok((IMPORT_LIST_KINDS as readonly string[]).includes(String(note?.params?.kind)), 'a kind both languages word');
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test('a procedure: a stage of one call is a step, of several a parallel group; Pause has no counterpart; schedules come over off', () => {
  const s = snapshot();
  const names: Record<string, string> = { Build: 'api', Stack: 'u-shop', Deployment: 'redis-cache' };
  const r = { server: () => ({ id: 'srv1', name: 'edge-1' }), name: (kind: string) => names[kind], id: () => 'x' };
  const wf = workflowOfProcedure(s, s.procedures[0]!, r);
  assert.equal(wf.config.steps.length, 5);
  assert.deepEqual(wf.config.steps[0], {
    kind: 'call',
    name: 'Build',
    enabled: true,
    continue_on_error: false,
    call: 'RunBuild',
    params: { build: 'api' },
    targets: '',
  });
  assert.equal((wf.config.steps[1] as any).kind, 'parallel');
  assert.deepEqual(
    (wf.config.steps[1] as any).steps.map((x: any) => [x.call, x.params.app]),
    [
      ['DeployApp', 'u-shop'],
      ['DeployApp', 'redis-cache'],
    ],
  );
  // Tidy: PruneImages stays (one step), PauseStack is said
  assert.deepEqual([(wf.config.steps[2] as any).call, (wf.config.steps[2] as any).params], ['PruneImages', { server: 'edge-1' }]);
  assert.ok(wf.warnings.some((w) => w.code === 'callNotMapped' && w.params?.call === 'PauseStack'));
  // a disabled stage's step comes over disabled
  assert.equal((wf.config.steps[4] as any).enabled, false);
  assert.deepEqual(wf.config.schedules, [{ format: 'Cron', schedule: '0 0 3 * * *', timezone: 'Europe/Berlin', enabled: true }]);
  assert.equal(wf.config.schedules_enabled, false);
});

test('apps: a UI stack is written in Vigil with its compose rewritten; git and host stacks keep their files; a deployment is an image app', () => {
  const s = snapshot();
  const r = {
    server: () => ({ id: 'srv1', name: 'edge-1' }),
    name: () => undefined,
    id: (kind: string) => (kind === 'Build' ? 'vigil-build-id' : undefined),
  };
  const into = { rules: RULES };
  const shop = appOfStack(s, s.stacks[0]!, r, into);
  assert.equal(shop.config.source, 'vigil');
  assert.match(shop.config.compose, /DB_PASSWORD: "\$\{\{ secrets\.DB_PASSWORD \}\}"/);
  assert.equal(shop.config.project_name, 'u-shop');
  assert.equal(shop.config.auto_update, false, 'auto update comes over off');
  assert.ok(shop.warnings.some((w) => w.code === 'autoUpdateOff'));
  assert.deepEqual(
    shop.secrets.map((x) => x.name),
    ['API_TOKEN', 'TZ'],
  );
  assert.equal(shop.config.secret_path, '/apps/u-shop');
  const blog = appOfStack(s, s.stacks[1]!, r, into);
  assert.deepEqual(
    [blog.config.source, blog.config.repo, blog.config.directory, blog.config.git_account],
    ['git', 'acme/blog', 'deploy', 'acme-bot'],
  );
  assert.ok(blog.warnings.some((w) => w.code === 'filesStillSay' && w.params?.n === 1));
  const media = appOfStack(s, s.stacks[2]!, r, into);
  assert.deepEqual(
    [media.config.source, media.config.directory, media.config.files],
    ['host', '/srv/media', ['compose.yaml', 'compose.override.yaml']],
  );
  const redis = appOfDeployment(s, s.deployments[0]!, r, into);
  assert.deepEqual(
    [redis.config.source, redis.config.service!.image, redis.config.service!.networks, redis.container],
    ['image', 'redis:7.4', 'host', 'redis-cache'],
  );
  assert.equal(redis.config.environment, 'REDIS_PASSWORD=${{ secrets.REDIS_PASSWORD }}');
  const api = appOfDeployment(s, s.deployments[1]!, r, into);
  assert.deepEqual([api.config.service!.image, api.config.service!.build_id], ['', 'vigil-build-id']);
  const build = buildOf(s, s.builds[0]!, r, into);
  assert.equal(build.config.server_id, 'srv1', 'a server builder is its server');
  assert.equal(build.config.build_args, 'NODE_ENV=production\nAPI_URL=${{ secrets.API_URL }}');
  assert.equal(build.config.secret_args, "NPM_TOKEN=${{ secrets['/builds/api/NPM_TOKEN'] }}");
});

test('a channel: its address is a secret it names; types Vigil has map, others are said; Pushover splits into token and user', () => {
  const s = snapshot();
  const slack = channelOfAlerter(s.alerters[0]!, {
    server: () => undefined,
    name: () => undefined,
    id: (kind) => (kind === 'Stack' ? 'app-1' : undefined),
  });
  assert.equal(slack.config.endpoint.params.url, "${{ secrets['/notifications/ops-slack/URL'] }}");
  assert.deepEqual(slack.config.alert_types, ['ServerUnreachable', 'AppStateChange']);
  assert.deepEqual(slack.warnings, [{ code: 'alertTypesUnmapped', params: { types: 'RepoBuildFailed' } }, { code: 'channelOff' }]);
  assert.equal(slack.config.enabled, false, 'pass 31 M1: it comes over turned off');
  assert.deepEqual(slack.config.resources, [{ type: 'App', id: 'app-1' }]);
  assert.equal(slack.config.maintenance_windows.length, 1);
  const phone = channelOfAlerter(s.alerters[1]!, undefined);
  assert.deepEqual(
    phone.secrets.map((x) => [x.name, x.value]),
    [
      ['TOKEN', 'FAKEpushoverToken123'],
      ['USER', 'FAKEpushoverUser456'],
    ],
  );
  assert.doesNotMatch(JSON.stringify(phone.config), /FAKEpushover/);
});

test('the plan: every kind found, the choices suggested, what an admin key does not see said, nothing of a value in it', () => {
  const s = snapshot();
  const plan = planKomodo(s, empty());
  const byId = new Map(plan.rows.map((r) => [r.id.split(':')[0] + ':' + r.name, r]));
  const groups = new Set(plan.rows.map((r) => r.group));
  for (const g of ['servers', 'apps', 'builds', 'workflows', 'blueprints', 'secrets', 'git', 'registries', 'channels', 'tags', 'people'])
    assert.ok(groups.has(g as never), g);
  assert.equal(byId.get('Server:edge-1')?.choice, 'import');
  assert.equal(byId.get('ResourceSync:gitops')?.choice, 'skip', 'a sync is skipped unless asked');
  assert.ok(byId.get('ResourceSync:gitops')?.warnings.some((w) => w.code === 'syncManages'));
  assert.ok(byId.get('Stack:swarmed')?.warnings.some((w) => w.code === 'swarmNotImported'));
  assert.ok(byId.get('Build:api')?.warnings.some((w) => w.code === 'valuesToSecrets'));
  assert.ok(byId.get('Build:worker'), 'an AWS build');
  assert.equal(byId.get('Builder:AWS builder')?.target_name, 'aws-builder');
  assert.ok(byId.get('Action:cleanup')?.warnings.some((w) => w.code === 'scriptToPort'));
  assert.ok(byId.get('Procedure:nightly')?.warnings.some((w) => w.code === 'callNotMapped'));
  assert.equal(plan.rows.find((r) => r.group === 'people')?.choice, 'skip');
  // the same name twice (a build and a deployment named api) is fine: different kinds in Vigil; two apps would not be
  const apps = plan.rows.filter((r) => r.target === 'App').map((r) => r.target_name);
  assert.equal(new Set(apps).size, apps.length);
  const text = JSON.stringify(plan);
  for (const v of [
    'FAKE-s3cret-db-pass',
    'tok_live_FAKE',
    'ghp_FAKEgit',
    'FAKEslackSecret',
    'hunter2-FAKE',
    'npm_FAKEbuild',
    'komodo-webhook-secret',
  ])
    assert.ok(!text.includes(v), `no ${v} in the preview`);
});

test("a key that is not an admin's: secret variables masked and not imported, accounts not read, said", () => {
  const plan = planKomodo(snapshot(false), empty());
  assert.deepEqual(
    plan.notes.map((n) => n.code),
    ['notAdmin'],
  );
  const db = plan.rows.find((r) => r.id === 'Variable:DB_PASSWORD')!;
  assert.deepEqual([db.choice, db.choices, db.warnings[0]?.code], ['skip', ['skip'], 'valueMasked']);
  assert.equal(plan.rows.find((r) => r.id === 'Variable:API_URL')?.choice, 'import');
  assert.ok(!plan.rows.some((r) => r.group === 'git' && r.target === 'GitAccount'));
});

test('what Vigil has: a server of the same name is matched, a taken name gets another, an earlier import is done', () => {
  const v = empty();
  v.servers.push({ id: 'srv-x', name: 'edge-1', address: '' });
  v.names.App.add('u-shop');
  v.imported.set('Variable:API_URL', { type: 'Secret', id: 's1', name: '/API_URL', present: true });
  const plan = planKomodo(snapshot(), v);
  const server = plan.rows.find((r) => r.id.startsWith('Server:'))!;
  assert.deepEqual([server.choice, server.merge_options?.[0]], ['merge', { id: 'srv-x', name: 'edge-1' }]);
  const shop = plan.rows.find((r) => r.name === 'u-shop')!;
  assert.equal(shop.target_name, 'u-shop-komodo');
  assert.ok(shop.warnings.some((w) => w.code === 'nameTaken'));
  const api = plan.rows.find((r) => r.id === 'Variable:API_URL')!;
  assert.deepEqual([api.choice, api.done?.id], ['skip', 's1']);
});

// ------------------------------------------------------------------ the connection to the source
test('the source address: no login in it, no query, no metadata or link-local address reached', async () => {
  assert.throws(() => sourceAddress('https://user:pw@komodo.lan'), /username or password/);
  assert.throws(() => sourceAddress('https://komodo.lan/?x=1'), /query/);
  assert.throws(() => sourceAddress('http://komodo.lan', 'ab'.repeat(32)), /requires HTTPS/);
  assert.throws(() => sourceAddress('ftp://komodo.lan'), /http/);
  assert.equal(sourceAddress('komodo.lan:9120').url.href, 'https://komodo.lan:9120/');
  for (const host of ['169.254.169.254', '[fd00:ec2::254]', 'metadata.google.internal', '[::ffff:169.254.169.254]']) {
    await assert.rejects(
      sourceJson(sourceAddress(`http://${host}`), { method: 'POST', path: '/read/GetVersion', timeoutMs: 2000, maxBytes: 1000 }),
      (e: unknown) => e instanceof SourceError && (e.kind === 'refused' || e.kind === 'unreachable'),
      host,
    );
  }
});

test('an answer larger than the bound is an error, not a cut-off read; a source that does not answer times out', async () => {
  const srv = createServer((req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ x: 'y'.repeat(200_000) }));
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: 'http://169.254.169.254/' });
      res.end();
    } // /slow: never answers
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    await assert.rejects(
      sourceJson(sourceAddress(base), { method: 'GET', path: '/big', timeoutMs: 5000, maxBytes: 100_000 }),
      (e: unknown) => e instanceof SourceError && e.kind === 'too_large',
    );
    await assert.rejects(
      sourceJson(sourceAddress(base), { method: 'GET', path: '/slow', timeoutMs: 300, maxBytes: 100_000 }),
      (e: unknown) => e instanceof SourceError && e.kind === 'timeout',
    );
    // a redirect is never followed: its status is the error
    await assert.rejects(
      sourceJson(sourceAddress(base), { method: 'GET', path: '/redirect', timeoutMs: 2000, maxBytes: 100_000 }),
      (e: unknown) => e instanceof SourceError && e.status === 302,
    );
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test('a self-signed certificate: refused with its fingerprint, taken only with exactly that fingerprint confirmed, and no request sent before', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-imp-cert-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(dir, 'k.pem'),
      '-out',
      join(dir, 'c.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=komodo.lan',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  const cert = readFileSync(join(dir, 'c.pem'), 'utf8');
  const fp = new X509Certificate(cert).fingerprint256;
  const seen: string[] = [];
  const srv = httpsServer({ key: readFileSync(join(dir, 'k.pem')), cert }, (req, res) => {
    seen.push(String(req.headers['x-api-key'] ?? ''));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"version":"2.3.4"}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `https://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const req = {
    method: 'POST' as const,
    path: '/read/GetVersion',
    headers: { 'x-api-key': 'the-key' },
    body: {},
    timeoutMs: 5000,
    maxBytes: 10_000,
  };
  try {
    const e = await sourceJson(sourceAddress(base), req).catch((x) => x);
    assert.ok(e instanceof CertificateNotTrusted);
    assert.equal(e.fingerprint, fp);
    assert.equal(e.subject, 'komodo.lan');
    assert.deepEqual(seen, [], 'the key was not sent to a certificate that does not check');
    const other = fp.replace(/^../, fp.startsWith('00') ? '11' : '00');
    await assert.rejects(sourceJson(sourceAddress(base, other), req), /not the one you confirmed/);
    assert.deepEqual(seen, []);
    assert.deepEqual(await sourceJson(sourceAddress(base, fp.toLowerCase().replace(/:/g, ' ')), req), { version: '2.3.4' });
    assert.deepEqual(seen, ['the-key']);
    // Trust the issuer temporarily. A confirmed fingerprint still has to match.
    const previous = getCACertificates();
    try {
      setDefaultCACertificates([...previous, cert]);
      assert.deepEqual(await sourceJson(sourceAddress(base), req), { version: '2.3.4' });
      await assert.rejects(sourceJson(sourceAddress(base, other), req), /not the one you confirmed/);
      assert.deepEqual(seen, ['the-key', 'the-key']);
    } finally {
      setDefaultCACertificates(previous);
    }
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});
