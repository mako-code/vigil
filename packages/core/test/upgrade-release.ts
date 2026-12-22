/**
 * A release channel for the upgrade tests, in the local release registry (`lci-release-registry` in the dind, which
 * `npm run release:local` makes and keeps; never GHCR or Docker Hub), under the repositories `upg-vigil-agent-<run>` and `upg-vigil-core-<run>`.
 *
 * Stand-in agent images: the local release's vigil-agent image with this checkout's Go agent over it (built here for the
 * dind's platform) and VIGIL_VERSION set, so each reports its own version and carries this checkout's upgrade helper
 * (`vigil-agent upgrade-helper`); Core's the same, with this checkout's Core and shared sources too. One of them never
 * connects (its command only waits), for the rollback.
 *
 * Signatures are made the way cosign 3 makes them (a sigstore bundle, a DSSE envelope over an in-toto statement naming
 * the index digest, pushed as an OCI artifact whose subject is the image and listed under the `sha256-<hex>` tag), with
 * keys made here: the test's release key, and a stranger's.
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DIND, dind, RUN } from './dind.ts';

/** the run's own repositories: two runs at once never sign each other's tags with their own keys */
export const REPO = `upg-vigil-agent-${RUN}`;
const ROOT = join(import.meta.dirname, '../../..');
const requested = process.env.VIGIL_TEST_RELEASE_VERSION;
// Keep automatic discovery for developers who already have the original local fixtures.
export const RELEASE_VERSION = requested ?? '0.3.0-local';
if (!/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/.test(RELEASE_VERSION)) throw new Error('Invalid VIGIL_TEST_RELEASE_VERSION');
const BASE = `localhost:9389/vigil-agent:${RELEASE_VERSION}`;
const CORE_BASE = `localhost:9389/vigil-core:${RELEASE_VERSION}`;
export const CORE_REPO = `upg-vigil-core-${RUN}`;

/** how this machine reaches the registry (the dind's address), and how the dind's Docker does */
export function registryHosts(): { here: string; dind: string } {
  let ip = process.env.VIGIL_CI_DIND_ADDR ?? '';
  if (!ip) {
    try {
      const env = { ...process.env };
      delete env.DOCKER_HOST;
      ip =
        execFileSync('docker', ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', 'vigil-dev-dind'], {
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .trim()
          .split(/\s+/)[0] ?? '';
    } catch {}
    // its own address where this machine routes to it, else the name a Docker in a VM gives it (scripts/local-lib.mjs)
    ip =
      [ip, 'vigil-dev-dind.orb.local'].find((addr) => {
        try {
          return addr && !!execFileSync('curl', ['-fsS', '-m', '3', `http://${addr}:2375/_ping`], { stdio: ['ignore', 'pipe', 'ignore'] });
        } catch {
          return false;
        }
      }) ?? ip;
  }
  return { here: `${ip || '127.0.0.1'}:9389`, dind: 'localhost:9389' };
}

/** A requested release must be present. Count individual skipped tests on a checkout without a registry. */
export async function upgradeTests(component: 'core' | 'agent') {
  const base = component === 'core' ? CORE_BASE : BASE;
  let skip: string | false = false;
  try {
    if (requested) dind('pull', base);
    else dind('image', 'inspect', base);
    const r = await fetch(`http://${registryHosts().here}/v2/`, { signal: AbortSignal.timeout(10000) });
    await r.body?.cancel();
    if (!r.ok) throw new Error(`registry returned HTTP ${r.status}`);
  } catch (cause) {
    if (requested) throw new Error(`Cannot test the requested local release ${base}`, { cause });
    skip = 'No local upgrade fixture. Set VIGIL_TEST_RELEASE_VERSION after npm run release:local.';
  }
  return {
    ok: !skip,
    it: (name: string, run: () => Promise<void>) => test(name, { skip }, run),
    removeImages: () => removeImages(component === 'core' ? CORE_REPO : REPO),
  };
}

export function keyPair(): { pem: string; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), priv: privateKey };
}

const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    env: { ...process.env, DOCKER_HOST: DIND },
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 600_000,
    maxBuffer: 64 * 1024 * 1024,
  });

/**
 * The runtime packages this checkout's sources need that the local release's base image lacks (a dependency added
 * since `npm run release:local` made it, such as ldapts for directory sign-in): with their own dependencies, taken from
 * this checkout's node_modules (a build context of its own: .dockerignore keeps them out of the main one). Pure JavaScript only (a native one would be this machine's build): one with a binding is
 * refused here, with what to do.
 */
const missingCache = new Map<string, string[]>();
function missingModules(base: string, pkgs: string[]): string[] {
  const key = `${base} ${pkgs.join(' ')}`;
  if (missingCache.has(key)) return missingCache.get(key)!;
  const read = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as { dependencies?: Record<string, string>; gypfile?: boolean };
  const has = new Set(
    docker('run', '--rm', '--entrypoint', 'sh', base, '-c', 'cd /app/node_modules && ls -d * @*/* 2>/dev/null; true')
      .split(/\s+/)
      .filter(Boolean),
  );
  const need = new Set<string>();
  const walk = (name: string) => {
    if (need.has(name) || name.startsWith('@vigil/')) return;
    const dir = join(ROOT, 'node_modules', name);
    if (!existsSync(join(dir, 'package.json'))) return;
    need.add(name);
    for (const d of Object.keys(read(join(dir, 'package.json')).dependencies ?? {})) walk(d);
  };
  for (const p of pkgs) for (const d of Object.keys(read(join(ROOT, 'packages', p, 'package.json')).dependencies ?? {})) walk(d);
  const out = [...need].filter((n) => !has.has(n));
  const binding = out.find(
    (n) => existsSync(join(ROOT, 'node_modules', n, 'binding.gyp')) || read(join(ROOT, 'node_modules', n, 'package.json')).gypfile,
  );
  if (binding)
    throw new Error(
      `${base} lacks ${binding}, which builds native code: make the base again (npm run release:local -- ${RELEASE_VERSION})`,
    );
  missingCache.set(key, out);
  return out;
}

/** This checkout's Go agent, built for the dind's platform (once a run): agent/bin/vigil-agent-linux-<arch>. */
let built = '';
function linuxAgent(): string {
  if (built) return built;
  const arch = docker('version', '--format', '{{.Server.Arch}}').trim();
  execFileSync(process.execPath, [join(ROOT, 'scripts/agent-go.mjs'), `linux/${arch}`], { cwd: ROOT, stdio: 'ignore' });
  built = `vigil-agent-linux-${arch}`;
  return built;
}

/** Build and push a stand-in agent image `version`; `never` makes one that never connects. */
export function pushAgent(version: string, o: { never?: boolean; repo?: string; core?: boolean } = {}) {
  const tag = `localhost:9389/${o.repo ?? REPO}:${version}`;
  const file = [
    `FROM ${o.core ? CORE_BASE : BASE}`,
    `COPY --from=agentbin ${linuxAgent()} /usr/local/bin/vigil-agent`,
    ...(o.core
      ? [
          'COPY packages/shared /app/packages/shared',
          'COPY packages/core /app/packages/core',
          ...missingModules(CORE_BASE, ['shared', 'core']).map((n) => `COPY --from=modules ${n} /app/node_modules/${n}`),
        ]
      : []),
    `ENV VIGIL_VERSION=${version}`,
    // this checkout's default ports (the Dockerfile's), whatever the local release the base came from had
    `ENV VIGIL_PORT=${o.core ? 8460 : 8461}`,
    `EXPOSE ${o.core ? 8460 : 8461}`,
    `LABEL org.opencontainers.image.version=${version}`,
    ...(o.never
      ? [
          o.core
            ? 'CMD ["node", "-e", "console.log(\'waiting, never connecting\'); setInterval(() => {}, 1e9)"]'
            : 'CMD ["sh", "-c", "echo waiting, never connecting; exec sleep 1000000000"]',
        ]
      : []),
  ].join('\n');
  execFileSync(
    'docker',
    [
      'build',
      '-q',
      '-t',
      tag,
      '--build-context',
      `agentbin=${join(ROOT, 'agent/bin')}`,
      '--build-context',
      `modules=${join(ROOT, 'node_modules')}`,
      '-f',
      '-',
      ROOT,
    ],
    {
      env: { ...process.env, DOCKER_HOST: DIND },
      input: file,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 600_000,
    },
  );
  docker('push', '-q', tag);
  return tag;
}

const ACCEPT =
  'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json';
const base = (repo = REPO) => `http://${registryHosts().here}/v2/${repo}`;
const sha = (b: Buffer | string) => `sha256:${createHash('sha256').update(b).digest('hex')}`;

/** the digest of what a tag names, as the registry serves it */
export async function digestOf(tag: string, repo = REPO): Promise<{ digest: string; mediaType: string; size: number }> {
  const r = await fetch(`${base(repo)}/manifests/${tag}`, { headers: { accept: ACCEPT } });
  if (!r.ok) throw new Error(`${repo}:${tag}: ${r.status}`);
  const body = Buffer.from(await r.arrayBuffer());
  return { digest: sha(body), mediaType: r.headers.get('content-type') ?? '', size: body.length };
}

async function putBlob(data: Buffer, repo: string) {
  const d = sha(data);
  const start = await fetch(`${base(repo)}/blobs/uploads/`, { method: 'POST' });
  if (start.status !== 202) throw new Error(`upload start ${start.status}`);
  const loc = new URL(start.headers.get('location')!, `http://${registryHosts().here}`);
  loc.searchParams.set('digest', d);
  const put = await fetch(loc, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: data });
  if (put.status !== 201) throw new Error(`blob put ${put.status}`);
  return d;
}

async function putManifest(ref: string | null, body: object, mediaType: string, repo: string) {
  const data = Buffer.from(JSON.stringify(body));
  const r = await fetch(`${base(repo)}/manifests/${ref ?? sha(data)}`, {
    method: 'PUT',
    headers: { 'content-type': mediaType },
    body: data,
  });
  if (r.status !== 201) throw new Error(`manifest put ${ref}: ${r.status} ${await r.text()}`);
  return { digest: sha(data), size: data.length };
}

/** Sign the image a tag names as cosign 3 does (a sigstore bundle as an OCI artifact), with `priv`. */
export async function signTag(tag: string, priv: KeyObject, repo = REPO) {
  const subject = await digestOf(tag, repo);
  const statement = Buffer.from(
    JSON.stringify({
      _type: 'https://in-toto.io/Statement/v1',
      subject: [{ digest: { sha256: subject.digest.slice(7) }, annotations: {} }],
      predicateType: 'https://sigstore.dev/cosign/sign/v1',
      predicate: {},
    }),
  );
  const payloadType = 'application/vnd.in-toto+json';
  const pae = Buffer.concat([Buffer.from(`DSSEv1 ${payloadType.length} ${payloadType} ${statement.length} `), statement]);
  const sig = sign('sha256', pae, priv).toString('base64');
  const bundle = Buffer.from(
    JSON.stringify({
      mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
      verificationMaterial: { publicKey: { hint: 'test' } },
      dsseEnvelope: { payload: statement.toString('base64'), payloadType, signatures: [{ sig }] },
    }),
  );
  const bundleDigest = await putBlob(bundle, repo);
  const empty = Buffer.from('{}');
  const emptyDigest = await putBlob(empty, repo);
  const BUNDLE = 'application/vnd.dev.sigstore.bundle.v0.3+json';
  const art = await putManifest(
    null,
    {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      artifactType: BUNDLE,
      config: { mediaType: 'application/vnd.oci.empty.v1+json', size: 2, digest: emptyDigest },
      layers: [{ mediaType: BUNDLE, size: bundle.length, digest: bundleDigest }],
      subject: { mediaType: subject.mediaType, size: subject.size, digest: subject.digest },
    },
    'application/vnd.oci.image.manifest.v1+json',
    repo,
  );
  // the referrers tag cosign falls back to on a registry without the referrers API
  await putManifest(
    subject.digest.replace(':', '-'),
    {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: [{ mediaType: 'application/vnd.oci.image.manifest.v1+json', size: art.size, digest: art.digest, artifactType: BUNDLE }],
    },
    'application/vnd.oci.image.index.v1+json',
    repo,
  );
  return subject.digest;
}

/** Name the image a tag names by another tag too (a registry offering one release as another version). */
export async function retag(from: string, to: string, repo = REPO) {
  const r = await fetch(`${base(repo)}/manifests/${from}`, { headers: { accept: ACCEPT } });
  if (!r.ok) throw new Error(`${repo}:${from}: ${r.status}`);
  const body = Buffer.from(await r.arrayBuffer());
  const put = await fetch(`${base(repo)}/manifests/${to}`, {
    method: 'PUT',
    headers: { 'content-type': r.headers.get('content-type') ?? '' },
    body,
  });
  if (put.status !== 201) throw new Error(`retag ${to}: ${put.status}`);
  return sha(body);
}

function removeImages(repo: string) {
  const name = `localhost:9389/${repo}`;
  const images = dind('images', '--digests', '--no-trunc', '--format', '{{.Tag}} {{.Digest}}', name);
  for (const line of images.trim().split('\n')) {
    const [tag, digest] = line.split(' ');
    if (tag && tag !== '<none>') dind('rmi', `${name}:${tag}`);
    else if (digest?.startsWith('sha256:')) dind('rmi', `${name}@${digest}`);
  }
}
