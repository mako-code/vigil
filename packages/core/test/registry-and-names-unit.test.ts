/**
 * Pure checks and in-process replays (no Core): the registry's address rules and its token realm (local listeners
 * only, never a real registry), the tag rules and rewrites, names and paths, and the S3 settings check.
 *
 *   node --test --test-concurrency=1 packages/core/test/registry-and-names-unit.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  pickNewerTag,
  rewriteComposeTag,
  rewriteEnvValue,
  withTag,
  splitImageRef,
  validImageReference,
  releaseNotesUrl,
  volumePath,
  parseBackupId,
  VOLUME_NAME,
  EXECUTIONS,
} from '@vigil/shared';
import { clearTagCache, listTags, nextPage, realmMayHaveLogin, registryTrust, trustOf } from '../src/registry.ts';
import { eachBounded } from '../src/modules/image-follow.ts';
import { s3Problem, s3Key } from '../src/s3.ts';
import { attachment } from '../src/modules/volumes.ts';

interface Listener {
  port: number;
  host: string;
  seen: { path: string; auth?: string }[];
  server: Server;
}
const servers: Server[] = [];
async function listener(answer: (req: IncomingMessage, res: ServerResponse, l: Listener) => void): Promise<Listener> {
  const l = { seen: [] } as unknown as Listener;
  l.server = createServer((req, res) => {
    l.seen.push({ path: req.url ?? '', auth: req.headers.authorization });
    answer(req, res, l);
  });
  await new Promise<void>((r) => l.server.listen(0, '127.0.0.1', () => r()));
  l.port = (l.server.address() as AddressInfo).port;
  l.host = `127.0.0.1:${l.port}`;
  servers.push(l.server);
  return l;
}
after(() => {
  for (const s of servers) (s.closeAllConnections(), s.close());
  registryTrust.allow = [];
  registryTrust.accountHosts = () => [];
});
const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => (
  res.writeHead(status, { 'content-type': 'application/json', ...headers }),
  res.end(JSON.stringify(body))
);

// ------------------------------------------------------------------------------------------------------------ fixes
test('a registry no admin trusts is asked on a public address only; the error says how to allow a LAN one', async () => {
  const reg = await listener((_q, res) => json(res, 200, { tags: ['1.0.0'] }));
  registryTrust.allow = [];
  registryTrust.accountHosts = () => [];
  clearTagCache();
  await assert.rejects(
    listTags(`${reg.host}/x/app:1.0.0`),
    new RegExp(
      `127\\.0\\.0\\.1 is a loopback address: Vigil asks nothing there\\. To read a registry on your network, add a registry account for ${reg.host} or list it in VIGIL_REGISTRY_ALLOW`,
    ),
  );
  for (const h of ['10.0.0.5:5000', '192.168.1.9', '172.16.0.1:5000', '100.64.0.1', 'localhost:5000']) {
    await assert.rejects(listTags(`${h}/x/app:1.0.0`), /asks nothing there/, h);
  }
  assert.equal(reg.seen.length, 0, 'nothing was asked');
  // an account's host may be private (https only: this one speaks http, so it is not reached)
  registryTrust.accountHosts = () => [reg.host];
  assert.equal(trustOf(reg.host), 'account');
  await assert.rejects(listTags(`${reg.host}/x/app:1.0.0`), /Could not reach/);
  assert.equal(reg.seen.length, 0, 'plain http is not spoken to an account host');
  // listed in VIGIL_REGISTRY_ALLOW: https tried first, then plain http
  registryTrust.allow = [reg.host];
  assert.equal(trustOf(reg.host), 'listed');
  clearTagCache();
  assert.deepEqual((await listTags(`${reg.host}/x/app:1.0.0`)).tags, ['1.0.0']);
  // metadata is never listed into reach
  registryTrust.allow = ['169.254.169.254'];
  await assert.rejects(listTags('169.254.169.254/x/app:1.0'), /link-local/);
  registryTrust.allow = [];
  registryTrust.accountHosts = () => [];
});

test('a token realm on another host is asked only on a public address, and only with service and scope', async () => {
  const internal = await listener((_q, res) => json(res, 200, { token: 'tk_sr14a_internal_9w' }));
  let realm = '';
  const reg = await listener((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/token') return json(res, 200, { token: 'tok-own' });
    if (req.headers.authorization === 'Bearer tok-own') return json(res, 200, { tags: ['1.0.0', '1.1.0'] });
    json(res, 401, {}, { 'www-authenticate': `Bearer realm="${realm}",service="reg",scope="repository:other/thing:push,pull"` });
  });
  registryTrust.allow = [reg.host];
  // the internal service: another host, loopback, listed nowhere
  realm = `http://${internal.host}/v1/internal/credentials?role=admin`;
  clearTagCache();
  await assert.rejects(listTags(`${reg.host}/x/app:1.0.0`), /127\.0\.0\.1 is a loopback address|https only/);
  assert.equal(internal.seen.length, 0, `the internal service was asked: ${JSON.stringify(internal.seen)}`);
  // its own host: asked, with the path the registry named and service/scope only (its query dropped, our scope)
  realm = `http://${reg.host}/token?role=admin&scope=repository:other/thing:push`;
  clearTagCache();
  assert.deepEqual((await listTags(`${reg.host}/x/app:1.0.0`)).tags, ['1.0.0', '1.1.0']);
  const asked = reg.seen.filter((x) => x.path.startsWith('/token')).map((x) => x.path);
  assert.ok(asked.length > 0);
  for (const p of asked) {
    const q = new URL(p, 'http://x').searchParams;
    assert.deepEqual([...q.keys()].sort(), ['scope', 'service'], p);
    assert.equal(q.get('scope'), 'repository:x/app:pull');
  }
  // a realm with a login in its address is not asked
  realm = `http://u:p@${reg.host}/token`;
  clearTagCache();
  await assert.rejects(listTags(`${reg.host}/x/app:1.0.0`), /login in it/);
  registryTrust.allow = [];
});

test('a login goes to a realm on the registry\'s own host or a known pair only (no "last two labels")', () => {
  assert.equal(realmMayHaveLogin('registry-1.docker.io', 'auth.docker.io'), true);
  assert.equal(realmMayHaveLogin('registry.gitlab.com', 'gitlab.com'), true);
  assert.equal(realmMayHaveLogin('ghcr.io', 'ghcr.io'), true);
  assert.equal(realmMayHaveLogin('reg.example.com:5000', 'reg.example.com:5000'), true);
  // a realm on a look-alike host or another tenant gets no login
  assert.equal(realmMayHaveLogin('registry.example.co.uk', 'evil.co.uk'), false);
  assert.equal(realmMayHaveLogin('mine.azurecr.io', 'other-tenant.azurecr.io'), false);
  assert.equal(realmMayHaveLogin('x.co.uk', 'evil.co.uk'), false);
  // still refused
  assert.equal(realmMayHaveLogin('registry-1.docker.io', 'evil-docker.io'), false);
  assert.equal(realmMayHaveLogin('registry-1.docker.io', 'docker.io.evil.com'), false);
  assert.equal(realmMayHaveLogin('auth.docker.io', 'registry-1.docker.io'), false, 'a pair runs one way');
  assert.equal(realmMayHaveLogin('127.0.0.1:5000', '127.0.0.2'), false);
  assert.equal(realmMayHaveLogin('reg.example.com:5000', 'reg.example.com:5001'), false, 'another port is another service');
});

test('one request has 20 s in all (an answer that drips is cut), and the poller runs checks side by side', async () => {
  const timers: ReturnType<typeof setInterval>[] = [];
  const drip = await listener((_q, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"tags":[');
    timers.push(setInterval(() => res.write(' '), 1_000));
  });
  registryTrust.allow = [drip.host];
  clearTagCache();
  const t0 = Date.now();
  await assert.rejects(listTags(`${drip.host}/x/drip:1.0.0`), /did not answer in 20 s/);
  const took = Date.now() - t0;
  for (const t of timers) clearInterval(t);
  drip.server.closeAllConnections();
  assert.ok(took >= 19_000 && took < 25_000, `took ${took} ms`);
  registryTrust.allow = [];
  // eachBounded: a check that never ends holds up no other, and is let go of after its time
  const done: string[] = [];
  const t1 = Date.now();
  await eachBounded(
    ['stuck', 'a', 'b', 'c', 'd', 'e'],
    async (x) => {
      if (x === 'stuck') return new Promise<void>(() => {});
      await new Promise((r) => setTimeout(r, 50));
      done.push(x);
    },
    { atOnce: 2, ms: 1_000 },
  );
  assert.deepEqual(done.sort(), ['a', 'b', 'c', 'd', 'e']);
  assert.ok(Date.now() - t1 < 2_000, `took ${Date.now() - t1} ms`);
});

test('Add a tag and Save as an image need Manage before their Update starts', () => {
  assert.equal(EXECUTIONS.TagImage.level, 'Manage');
  assert.equal(EXECUTIONS.CommitContainer.level, 'Manage');
});

test('what destroys a volume, or everything unused on a server, needs Manage, as making and backing up a volume do', () => {
  for (const name of ['DeleteVolume', 'PruneVolumes', 'PruneSystem', 'BackupVolume', 'RestoreVolume'] as const)
    assert.equal(EXECUTIONS[name].level, 'Manage', name);
  // running things stays Operate
  for (const name of ['StartContainer', 'StopContainer', 'RestartAllContainers', 'PruneContainers'] as const)
    assert.equal((EXECUTIONS[name] as { level?: string }).level, undefined, name);
});

// ------------------------------------------------------------------------------------------------------------ held
test('a hostile tag a registry lists can be picked, but is never written into compose or env text', () => {
  const evil = ['1.0.1-a"\n    privileged: true', '1.0.1-a" privileged: true', '1.0.1-a$(id)', '1.0.1-a #x', '9.0.0-a <!channel>'];
  const picked = pickNewerTag('1.0.0', evil, '/.*/').tag;
  assert.ok(picked && evil.includes(picked) && !picked.includes('\n'), `picked ${JSON.stringify(picked)}`);
  const compose = 'services:\n  app:\n    image: "nginx:1.0.0"\n';
  for (const t of evil) {
    assert.equal(rewriteComposeTag(compose, 'app', '1.0.0', t).text, undefined, t);
    assert.equal(rewriteEnvValue('TAG=1.0.0\n', 'TAG', '1.0.0', t).text, undefined, t);
    assert.equal(withTag('nginx:1.0.0', t), null, t);
  }
});

test('next pages stay on the registry', () => {
  assert.equal(nextPage('<https://evil.example/v2/x/tags/list>; rel="next"', new URL('https://reg.example/v2/x/tags/list')), undefined);
  assert.equal(nextPage('</other>; rel="next"', new URL('https://reg.example/v2/x/tags/list')), undefined);
});

test('names, references, paths, ids and links that would escape are refused', () => {
  for (const r of ['-H=tcp://x', '--help', 'nginx@sha256:' + 'a'.repeat(64), 'Nginx:1', ' -x', 'nginx:-x'])
    assert.equal(validImageReference(r), false, r);
  assert.equal(splitImageRef('docker.io.evil.com/library/nginx:1')?.domain, 'docker.io.evil.com');
  for (const p of ['../x', 'a/../../x', 'a/./b', 'a\nb', 'a\0b', 'a//b']) assert.throws(() => volumePath(p), p);
  for (const n of ['-v', 'a,src=/', 'a\n', '.restore', '..', 'a/b']) assert.equal(VOLUME_NAME.test(n), false, n);
  for (const id of [
    'local:../x/20260101T000000Z-abcd',
    'local:x/../../20260101T000000Z-abcd',
    's3:x/20260101T000000Z-abcd/..',
    'local:x/20260101T000000Z-abcd\n',
  ])
    assert.equal(parseBackupId(id), null, id);
  for (const u of ['javascript:alert(1)', 'data:text/html,x', 'https://u:p@github.com/a/b'])
    assert.equal(releaseNotesUrl({ 'org.opencontainers.image.source': u }), undefined, u);
  assert.equal(releaseNotesUrl({ 'org.opencontainers.image.source': 'https://github.com/a/b.git' }), 'https://github.com/a/b/releases');
  assert.match(
    attachment('x"\r\nSet-Cookie: a=b.tar.gz'),
    /^attachment; filename="x___Set-Cookie__a_b.tar.gz"; filename\*=UTF-8''x%22%0D%0ASet-Cookie%3A%20a%3Db.tar.gz$/,
  );
});

test('S3 settings: https unless allowed, no path or credentials in the endpoint, prefixes cannot climb', () => {
  const base = { bucket: 'b-1', region: 'us-east-1', prefix: '', access_key_id: 'AKID1234', secret_access_key: 'secret1234', endpoint: '' };
  assert.equal(s3Problem({ ...base, endpoint: 'http://minio:9000' })?.code, 'err.s3.endpointNotHttps');
  assert.ok(s3Problem({ ...base, endpoint: 'https://u:p@s3.example' }));
  assert.ok(s3Problem({ ...base, endpoint: 'https://s3.example/other-bucket' }));
  assert.ok(s3Problem({ ...base, endpoint: 'file:///etc' }));
  for (const prefix of ['../', 'a/../b', '%2e%2e/', 'a b', 'a\nb']) assert.ok(s3Problem({ ...base, prefix }), prefix);
  assert.equal(s3Key({ ...base, prefix: '/a/' } as never, 'volumes/x'), 'a/volumes/x');
});

test('a token service that is busy or down is said as such, not as a private repository; a token that ended on a page is asked for again', async () => {
  let status = 429;
  let pages = 0;
  const reg = await listener((q, res, l) => {
    if (q.url?.startsWith('/token')) return status === 200 ? json(res, 200, { token: `t${pages}` }) : json(res, status, {});
    // each token is good for one page
    if (q.headers.authorization !== `Bearer t${pages}`)
      return json(res, 401, {}, { 'www-authenticate': `Bearer realm="http://${l.host}/token",service="x"` });
    pages++;
    return json(res, 200, { tags: [`1.0.${pages}`] }, pages < 3 ? { link: `</v2/x/app/tags/list?last=${pages}>; rel="next"` } : {});
  });
  registryTrust.allow = [reg.host];
  clearTagCache();
  await assert.rejects(listTags(`${reg.host}/x/app:1.0.0`), /slow down \(429\)/);
  status = 503;
  await assert.rejects(listTags(`${reg.host}/x/app:1.0.0`), (e: Error) => /answered 503/.test(e.message) && !/private/.test(e.message));
  status = 200;
  assert.deepEqual((await listTags(`${reg.host}/x/app:1.0.0`)).tags, ['1.0.1', '1.0.2', '1.0.3']);
});
