// Upgrades of Vigil itself: version order, the newest of a channel's tags, a major version crossed, the running
// version, and the cosign signature check (a bundle and simple signing; signed, another key, another image).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  compareSemver,
  composeOf,
  crossesMajor,
  isNewer,
  majorLine,
  newestVersion,
  parseVersion,
  runningVersion,
  VERSION,
} from '../src/index.ts';
import {
  checkSignature,
  keyHint,
  MAX_SIGNATURES,
  pae,
  verifyBundle,
  verifySimpleSigning,
  type SignatureSource,
} from '../src/node/cosign.ts';

test('versions: parsed, ordered as semantic versioning orders them', () => {
  assert.deepEqual(parseVersion('1.2.3-rc.1')?.pre, ['rc', '1']);
  assert.equal(parseVersion('1.2'), undefined);
  assert.equal(parseVersion('latest'), undefined);
  assert.equal(parseVersion('01.2.3'), undefined);
  const sorted = [
    '1.0.0',
    '1.0.0-rc.1',
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '0.9.9',
    '1.10.0',
    '1.2.0',
    '1.0.0-alpha.beta',
  ].sort(compareSemver);
  assert.deepEqual(sorted, [
    '0.9.9',
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '1.2.0',
    '1.10.0',
  ]);
  assert.equal(compareSemver('1.2.3+build.1', '1.2.3'), 0);
  assert.ok(isNewer('0.2.0', '0.1.9'));
  assert.ok(!isNewer('0.1.0', '0.1.0'));
  assert.ok(!isNewer('0.2.0', undefined));
});

test('the newest version of a channel: full versions only, pre-releases when chosen', () => {
  const tags = ['latest', '0.2', '0', '0.1.0', '0.2.1', '0.2.0', '0.3.0-rc.1', 'sha256-abc', 'sha256-abc.sig', 'v9.9.9', '0.10.0-beta'];
  assert.equal(newestVersion(tags), '0.2.1');
  assert.equal(newestVersion(tags, { prereleases: true }), '0.10.0-beta');
  assert.equal(newestVersion(['latest', 'main']), undefined);
});

test('a major version crossed: the first number, or the second before 1.0', () => {
  assert.ok(crossesMajor('1.4.2', '2.0.0'));
  assert.ok(!crossesMajor('1.4.2', '1.9.0'));
  assert.ok(crossesMajor('0.1.0', '0.2.0'));
  assert.ok(!crossesMajor('0.2.0', '0.2.7'));
  assert.ok(crossesMajor('0.9.0', '1.0.0'));
  assert.ok(crossesMajor('nonsense', '1.0.0'), 'an unknown version is treated as a crossing');
  assert.equal(majorLine('0.2.5'), '0.2');
  assert.equal(majorLine('3.1.0'), '3');
});

test('the running version: the image says it (VIGIL_VERSION), else the source', () => {
  assert.equal(runningVersion({}), VERSION);
  assert.equal(runningVersion({ VIGIL_VERSION: '0.4.1' }), '0.4.1');
  assert.equal(runningVersion({ VIGIL_VERSION: '0.0.0-dev' }), VERSION, 'a build without a version keeps the source one');
  assert.equal(runningVersion({ VIGIL_VERSION: 'garbage' }), VERSION);
});

// ---------------------------------------------------------------- signatures
const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), priv: privateKey };
};
const release = pair();
const stranger = pair();
const digest = `sha256:${createHash('sha256').update('an image index').digest('hex')}`;
const other = `sha256:${createHash('sha256').update('another image').digest('hex')}`;

function bundleFor(d: string, priv = release.priv) {
  const statement = Buffer.from(
    JSON.stringify({
      _type: 'https://in-toto.io/Statement/v1',
      subject: [{ digest: { sha256: d.slice(7) } }],
      predicateType: 'https://sigstore.dev/cosign/sign/v1',
      predicate: {},
    }),
  );
  const type = 'application/vnd.in-toto+json';
  return JSON.stringify({
    dsseEnvelope: {
      payload: statement.toString('base64'),
      payloadType: type,
      signatures: [{ sig: sign('sha256', pae(type, statement), priv).toString('base64') }],
    },
  });
}

test('a sigstore bundle: verifies with its key and for its image only', () => {
  assert.deepEqual(verifyBundle(bundleFor(digest), digest, release.pem), { ok: true, how: 'a sigstore bundle signed with the key' });
  assert.match((verifyBundle(bundleFor(digest, stranger.priv), digest, release.pem) as { why: string }).why, /does not verify/);
  assert.match((verifyBundle(bundleFor(other), digest, release.pem) as { why: string }).why, /another image/);
  assert.match((verifyBundle('nope', digest, release.pem) as { why: string }).why, /not JSON/);
  // the payload changed after signing
  const b = JSON.parse(bundleFor(digest));
  b.dsseEnvelope.payload = Buffer.from(JSON.stringify({ subject: [{ digest: { sha256: other.slice(7) } }] })).toString('base64');
  assert.equal(verifyBundle(JSON.stringify(b), other, release.pem).ok, false);
});

test('simple signing: verifies with its key and for its image only', () => {
  const payload = Buffer.from(
    JSON.stringify({
      critical: {
        identity: { 'docker-reference': 'x' },
        image: { 'docker-manifest-digest': digest },
        type: 'cosign container image signature',
      },
      optional: null,
    }),
  );
  const sig = sign('sha256', payload, release.priv).toString('base64');
  assert.equal(verifySimpleSigning(payload, sig, digest, release.pem).ok, true);
  assert.equal(verifySimpleSigning(payload, sig, other, release.pem).ok, false);
  assert.equal(verifySimpleSigning(payload, sign('sha256', payload, stranger.priv).toString('base64'), digest, release.pem).ok, false);
});

/** a registry holding the given signatures for `digest` */
function source(o: { bundle?: string; simple?: { payload: Buffer; sig: string } }): SignatureSource {
  const blobs = new Map<string, Buffer>();
  const put = (b: Buffer) => {
    const d = `sha256:${createHash('sha256').update(b).digest('hex')}`;
    blobs.set(d, b);
    return d;
  };
  const manifests = new Map<string, any>();
  const refs: { digest: string; artifactType: string }[] = [];
  if (o.bundle) {
    manifests.set('sha256:art', {
      layers: [{ mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json', digest: put(Buffer.from(o.bundle)) }],
    });
    refs.push({ digest: 'sha256:art', artifactType: 'application/vnd.dev.sigstore.bundle.v0.3+json' });
  }
  if (o.simple)
    manifests.set(`${digest.replace(':', '-')}.sig`, {
      layers: [{ digest: put(o.simple.payload), annotations: { 'dev.cosignproject.cosign/signature': o.simple.sig } }],
    });
  return { referrers: async () => refs, manifest: async (r) => manifests.get(r), blob: async (d) => blobs.get(d)! };
}

test('checkSignature: signed passes, unsigned says so, another key and another image fail', async () => {
  assert.deepEqual(await checkSignature(source({ bundle: bundleFor(digest) }), digest, release.pem), {
    signed: true,
    ok: true,
    detail: 'a sigstore bundle signed with the key',
  });
  assert.deepEqual(await checkSignature(source({}), digest, release.pem), {
    signed: false,
    ok: false,
    detail: 'the registry holds no signature for it',
  });
  const wrong = await checkSignature(source({ bundle: bundleFor(digest, stranger.priv) }), digest, release.pem);
  assert.equal(wrong.signed, true);
  assert.equal(wrong.ok, false);
  assert.match(wrong.detail, /does not verify/);
  assert.equal((await checkSignature(source({ bundle: bundleFor(other) }), digest, release.pem)).ok, false);
  const payload = Buffer.from(JSON.stringify({ critical: { image: { 'docker-manifest-digest': digest } } }));
  assert.equal(
    (
      await checkSignature(
        source({ simple: { payload, sig: sign('sha256', payload, release.priv).toString('base64') } }),
        digest,
        release.pem,
      )
    ).ok,
    true,
  );
});

test("the repository's cosign.pub is a P-256 key cosign's hint names", async () => {
  const { readFileSync } = await import('node:fs');
  const pem = readFileSync(new URL('../../../cosign.pub', import.meta.url), 'utf8');
  assert.match(keyHint(pem), /^[A-Za-z0-9+/]{43}=$/);
});

// a registry that lists thousands of referrers or signature layers is read only so far
test('checkSignature reads at most MAX_SIGNATURES referrers and signature layers', async () => {
  let asked = 0;
  const many = Array.from({ length: 5000 }, (_, i) => ({
    digest: `sha256:${String(i).padStart(64, '0')}`,
    artifactType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
  }));
  const layers = Array.from({ length: 5000 }, () => ({ digest: digest, annotations: { 'dev.cosignproject.cosign/signature': 'AAAA' } }));
  const src: SignatureSource = {
    referrers: async () => many,
    manifest: async (r) => (asked++, r.endsWith('.sig') ? { layers } : { layers: [] }),
    blob: async () => (asked++, Buffer.from('{}')),
  };
  const r = await checkSignature(src, digest, release.pem);
  assert.equal(r.ok, false);
  assert.ok(asked <= 2 * MAX_SIGNATURES + 1, `asked the registry ${asked} times`);
  // another kind of referrer (an SBOM) does not use up the bundles' share
  const sboms = Array.from({ length: 100 }, (_, i) => ({
    digest: `sha256:${String(i).padStart(64, '1')}`,
    artifactType: 'application/spdx+json',
  }));
  const good = source({ bundle: bundleFor(digest) });
  const goodRefs = await good.referrers(digest);
  assert.equal((await checkSignature({ ...good, referrers: async () => [...sboms, ...goodRefs] }, digest, release.pem)).ok, true);
});

test('composeOf: the project, service and files a compose-made container carries', () => {
  assert.deepEqual(
    composeOf({
      'com.docker.compose.project': 'vigil',
      'com.docker.compose.service': 'core',
      'com.docker.compose.project.config_files': '/srv/vigil/compose.yaml,/srv/vigil/compose.override.yaml',
    }),
    { project: 'vigil', service: 'core', files: ['/srv/vigil/compose.yaml', '/srv/vigil/compose.override.yaml'] },
  );
  assert.equal(composeOf({ 'com.docker.compose.project': 'vigil' }), undefined);
  assert.equal(composeOf(null), undefined);
});

// a channel read's failure is said in Vigil's words, the registry's beside it
test('channelErrorCode: a private channel, one that does not answer, anything else', async () => {
  const { channelErrorCode } = await import('../src/upgrade.ts');
  assert.equal(
    channelErrorCode('ghcr.io gave no token for mako-code/vigil-core (403): the repository may be private, pick its registry account'),
    'private',
  );
  assert.equal(channelErrorCode('registry.example asks for a login: pick the registry account in its settings'), 'private');
  assert.equal(channelErrorCode('Could not reach ghcr.io: getaddrinfo ENOTFOUND ghcr.io'), 'unreachable');
  assert.equal(channelErrorCode("ghcr.io's token answer is not JSON"), 'other');
});
