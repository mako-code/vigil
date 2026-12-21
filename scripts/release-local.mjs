#!/usr/bin/env node
// .github/workflows/release.yml's images, made on this machine and pushed to a local registry instead of GHCR.
//
//   npm run release:local -- 1.0.1-local             build, push, sign, verify
//   npm run release:local -- 1.0.1-local --dry-run   build all three images for both platforms, push and sign nothing
//   npm run release:local -- 1.0.1 --ref v1.0.1      another commit (default HEAD)
//   npm run release:local -- 1.0.1 --registry host   to this machine's own Docker and its registry (below)
//
// What it does, as release.yml does it: vigil-core, vigil-agent and vigil-cli from the one Dockerfile, for linux/amd64 and
// linux/arm64, with an SBOM and provenance (mode=max), tagged as the release would be (X.Y.Z, and X.Y, X from 1.0 and
// latest unless it is a pre-release); signed with cosign and the project's key (or your own) with nothing sent to a
// transparency log; then each signature checked with `cosign verify --key cosign.pub --insecure-ignore-tlog=true` against
// the repository's cosign.pub (or VIGIL_COSIGN_PUB, your key's public half). It never pushes to GHCR, never makes or pushes a git tag and never changes a version in the repository
// (the images carry the version given; package.json keeps its own).
//
// Where: the commit is checked out into a fresh temporary worktree; the images are built by the sandboxed Docker at
// tcp://127.0.0.1:23750 (it emulates the other platform) and pushed to a `registry:2` this starts in that Docker,
// `lci-release-registry` on its port 9389 (VIGIL_RELEASE_REGISTRY_PORT), with its storage in the volume
// `lci-release-registry-data`. It stays running, holding every local release; remove both with
// `docker -H tcp://127.0.0.1:23750 rm -f lci-release-registry && docker -H tcp://127.0.0.1:23750 volume rm lci-release-registry-data`.
// The dind's builder pushes to it as localhost:9389; this machine reaches it on the dind's address (VIGIL_CI_DIND_ADDR
// when that cannot be found), which is the name the images are signed and verified under.
//
// `--registry host` (or VIGIL_RELEASE_TARGET=host): a release a Vigil on this machine can upgrade from. The images are
// built by this machine's own Docker (the one `docker` reaches without DOCKER_HOST, its current context and that
// context's builder) and pushed to `vigil-registry` on it, which `scripts/registry-local.mjs start` makes when it is
// not running (127.0.0.1:5000, the volume `vigil-registry-data`). Builder, push, signature and verify all name it
// localhost:5000. `--platforms linux/arm64` builds one platform only (both are the default, as release.yml builds).
//
// The key: ~/.vigil-release/cosign/cosign.key and cosign.password (the directory 0700, the files 0600), or
// VIGIL_COSIGN_DIR, or VIGIL_COSIGN_KEY and VIGIL_COSIGN_PASSWORD_FILE. Neither is ever printed or written elsewhere;
// the password reaches cosign only in its environment. Its public half must be the repository's cosign.pub, or the
// file VIGIL_COSIGN_PUB names: a key of your own (`cosign generate-key-pair`), for a channel a Vigil started with
// VIGIL_UPDATE_KEY=<that file> reads.
//
// The report: .reports/release/<version>.md, gitignored (every step, the digests, platforms and attestations, the verify output),
// and beside it the CLI as one file, .reports/release/<version>/vigil-<version>.mjs, with its SHA-256 in the report (the
// release download release.yml attaches to the GitHub release).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DIND, ROOT, cleanEnv, dindAddr, dindUp, runBash, secs, tail, worktree } from './local-lib.mjs';

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const refAt = args.indexOf('--ref');
const ref = refAt >= 0 ? args[refAt + 1] : 'HEAD';
const opt = (name) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : undefined);
const target = opt('--registry') ?? process.env.VIGIL_RELEASE_TARGET ?? 'dind';
const platforms = opt('--platforms') ?? 'linux/amd64,linux/arm64';
const version = args.find((a, i) => !a.startsWith('--') && !['--ref', '--registry', '--platforms'].includes(args[i - 1]));
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const fail = (m) => {
  console.error(`release:local: ${m}`);
  process.exit(1);
};
if (!version) fail('give the version: npm run release:local -- 1.0.1-local');
if (!SEMVER.test(version)) fail(`"${version}" is not a version like 1.2.3 or 1.2.3-rc.1`);
if (target !== 'dind' && target !== 'host') fail(`--registry is dind (the default) or host, not "${target}"`);
const onHost = target === 'host';
const PLATFORMS = platforms
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean);
if (!PLATFORMS.length || PLATFORMS.some((p) => !['linux/amd64', 'linux/arm64'].includes(p)))
  fail(`--platforms takes linux/amd64 and linux/arm64, not "${platforms}"`);
const platformWords = PLATFORMS.join(' and ');

const PORT = onHost ? (process.env.VIGIL_REGISTRY_PORT ?? '5000') : (process.env.VIGIL_RELEASE_REGISTRY_PORT ?? '9389');
const REGISTRY_NAME = onHost ? (process.env.VIGIL_REGISTRY_NAME ?? 'vigil-registry') : 'lci-release-registry';
const IMAGES = [
  { image: 'vigil-core', target: 'core' },
  { image: 'vigil-agent', target: 'agent' },
  { image: 'vigil-cli', target: 'cli' },
];
const SOURCE = 'https://github.com/mako-code/vigil';

// the key, from outside the repository
const keyDir = process.env.VIGIL_COSIGN_DIR ?? join(homedir(), '.vigil-release/cosign');
const keyFile = process.env.VIGIL_COSIGN_KEY ?? join(keyDir, 'cosign.key');
const passFile = process.env.VIGIL_COSIGN_PASSWORD_FILE ?? join(keyDir, 'cosign.password');
// the public half every signature is checked against: the repository's, or your own key's
const pubFile = process.env.VIGIL_COSIGN_PUB ? resolve(process.env.VIGIL_COSIGN_PUB) : 'cosign.pub';
if (!dry) {
  for (const f of [keyFile, passFile]) {
    if (!existsSync(f)) fail(`no ${f} (the signing key: see the top of scripts/release-local.mjs); nothing was built`);
    if (statSync(f).mode & 0o077) fail(`${f} can be read by others: chmod 600 it first`);
  }
}
// this machine's own Docker: the current context, never a DOCKER_HOST left in the environment
const hostDocker = (...a) => {
  const e = { ...process.env };
  delete e.DOCKER_HOST;
  return execFileSync('docker', a, { env: e, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 }).trim();
};
let hostContext = '';
if (onHost) {
  try {
    hostContext = hostDocker('context', 'show');
    hostDocker('info', '--format', '{{.ServerVersion}}');
  } catch {
    fail(`this machine's Docker does not answer (context ${hostContext || 'unknown'})`);
  }
} else if (!dindUp()) fail(`no Docker answers at ${DIND}: start the dind as CLAUDE.md › Running says`);
const DOCKER = onHost ? `this machine's Docker (context ${hostContext})` : `the Docker at \`${DIND}\``;

// the tags release.yml's metadata-action gives: X.Y.Z always; X.Y and latest unless a pre-release; X too from 1.0
const [maj, min] = version.split(/[.-]/);
const pre = version.includes('-');
const tags = [version, ...(pre ? [] : [`${maj}.${min}`, ...(maj !== '0' ? [maj] : []), 'latest'])];

const wt = worktree(ref, 'release');
const logs = mkdtempSync(join(tmpdir(), `vigil-release-logs-${version}-`));
// how this machine reaches it (the name the images are signed and verified under), and how the builder reaches it
const host = onHost ? `localhost:${PORT}` : `${process.env.VIGIL_RELEASE_REGISTRY ?? `${dindAddr()}:${PORT}`}`;
const push = `localhost:${PORT}`;
if (/ghcr\.io|docker\.io/.test(host)) fail(`${host} is a public registry: release:local pushes only to a local one`);
const passwordEnv = () => {
  // the password file's own trailing newline is not part of the password
  if (process.env.COSIGN_PASSWORD) return process.env.COSIGN_PASSWORD;
  return readFileSync(passFile, 'utf8').replace(/\r?\n$/, '');
};
// on the host, the current context's builder (a docker driver one carries the context's name)
const env = onHost ? cleanEnv({ DOCKER_CONTEXT: hostContext }) : cleanEnv({ DOCKER_HOST: DIND });
const builder = onHost ? hostContext : 'default';
const pkgVersion = JSON.parse(readFileSync(join(wt.dir, 'package.json'), 'utf8')).version;
console.log(
  `release:local: ${version} from ${wt.short} (package.json says ${pkgVersion}), ${platformWords}, registry ${host} on ${DOCKER.replaceAll('`', '')}${dry ? ', dry run' : ''}`,
);

const rows = [];
let n = 0;
const step = async (label, script, extraEnv = {}) => {
  const logFile = join(logs, `${String(++n).padStart(2, '0')}.log`);
  const r = await runBash(script, { cwd: wt.dir, env: { ...env, ...extraEnv }, logFile });
  rows.push({ label, command: script, ok: r.ok, ms: r.ms, tail: r.ok ? '' : tail(logFile), log: logFile });
  console.log(`${r.ok ? '✓' : '✗'} ${label}  ${secs(r.ms)}`);
  if (!r.ok) finish(1);
  return readFileSync(logFile, 'utf8');
};

const results = [];
const finish = (code) => {
  wt.remove();
  const md = [
    `# Local release ${version}${dry ? ' (dry run)' : ''}`,
    '',
    `- Commit: \`${wt.sha}\` (package.json there: ${pkgVersion})`,
    `- Registry: \`${host}\` (\`${REGISTRY_NAME}\` in ${DOCKER}); nothing pushed to GHCR, no git tag made`,
    `- Platforms: ${PLATFORMS.map((p) => `\`${p}\``).join(', ')}`,
    `- Result: **${code ? 'failed' : dry ? 'built, nothing pushed' : 'pushed, signed and verified'}**`,
    `- Full output of every step: \`${logs}\``,
    '',
    '| Step | Result | Time |',
    '|---|---|---|',
    ...rows.map((r) => `| ${r.label} | ${r.ok ? 'pass' : 'fail'} | ${secs(r.ms)} |`),
    '',
    ...results,
    ...rows
      .filter((r) => !r.ok)
      .flatMap((r) => [`## ${r.label}: failed`, '', '```sh', r.command, '```', '', '```', r.tail || '(no output)', '```', '']),
  ].join('\n');
  mkdirSync(join(ROOT, '.reports/release'), { recursive: true });
  const report = join(ROOT, '.reports/release', `${version}.md`);
  writeFileSync(report, md);
  console.log(`release:local: ${code ? 'failed' : 'done'}; report ${report.replace(ROOT + '/', '')}`);
  process.exit(code);
};

if (!dry) {
  // release.yml checks the key is there before anything is pushed; here also that it is the repository's
  await step(
    `The signing key opens and is the one ${pubFile} holds`,
    `cosign public-key --key "$KEY" | cmp -s - "$PUB" || { echo "the key at $KEY is not $PUB's (or its password is wrong)"; exit 1; }`,
    { KEY: keyFile, PUB: pubFile, COSIGN_PASSWORD: passwordEnv() },
  );
  if (onHost) await step(`The local registry runs (${REGISTRY_NAME}, ${host})`, `node "${ROOT}/scripts/registry-local.mjs" start`);
  else
    await step(
      `The local registry runs (${REGISTRY_NAME}, port ${PORT})`,
      `if [ "$(docker inspect -f '{{.State.Running}}' ${REGISTRY_NAME} 2>/dev/null)" != true ]; then
  docker rm -f ${REGISTRY_NAME} >/dev/null 2>&1 || true
  docker run -d --name ${REGISTRY_NAME} --restart unless-stopped -p ${PORT}:5000 -v lci-release-registry-data:/var/lib/registry registry:2
fi
for _ in $(seq 1 30); do curl -fsS "http://${host}/v2/" >/dev/null && break; sleep 1; done
curl -fsS "http://${host}/v2/" >/dev/null && echo "registry answers at ${host}"`,
    );
}

// the CLI as one file, built from the commit with the release's version (the release download)
const cliDir = join(ROOT, '.reports/release', version);
const cliFile = join(cliDir, `vigil-${version}.mjs`);
mkdirSync(cliDir, { recursive: true });
await step(
  'The CLI as one file (Node 20 or later)',
  `npm ci --no-audit --no-fund --ignore-scripts -w packages/shared -w packages/cli >/dev/null && VIGIL_VERSION=${version} node packages/cli/build.mjs && cp packages/cli/dist/vigil.mjs "${cliFile}" && test "$(node "${cliFile}" --version)" = ${version}`,
);
const cliSha = createHash('sha256').update(readFileSync(cliFile)).digest('hex');
writeFileSync(`${cliFile}.sha256`, `${cliSha}  vigil-${version}.mjs\n`);
results.push(
  '## The CLI as one file',
  '',
  `- \`${cliFile.replace(`${ROOT}/`, '')}\` (${readFileSync(cliFile).length} bytes)`,
  `- SHA-256: \`${cliSha}\``,
  '',
);

// the agent as one file per platform (the release downloads beside the CLI), built from the commit with the local Go
const agentFiles = [];
for (const t of ['linux/amd64', 'linux/arm64', 'darwin/arm64'])
  agentFiles.push(join(cliDir, `vigil-agent-${version}-${t.replace('/', '-')}`));
await step(
  'The agent as one file per platform (Linux amd64 and arm64, a Mac with Apple Silicon)',
  `(cd agent && go mod verify >/dev/null) && VIGIL_VERSION=${version} node scripts/agent-go.mjs linux/amd64 linux/arm64 darwin/arm64 >/dev/null && for t in linux-amd64 linux-arm64 darwin-arm64; do cp "agent/bin/vigil-agent-$t" "${cliDir}/vigil-agent-${version}-$t"; done`,
);
const agentSums = agentFiles.map((f) => `${createHash('sha256').update(readFileSync(f)).digest('hex')}  ${f.split('/').pop()}`);
writeFileSync(join(cliDir, `vigil-agent-${version}.sha256`), `${agentSums.join('\n')}\n`);
results.push(
  '## The agent as one file',
  '',
  ...agentFiles.map((f, i) => `- \`${f.replace(`${ROOT}/`, '')}\` (${statSync(f).size} bytes), SHA-256 \`${agentSums[i].split(' ')[0]}\``),
  '',
);

const digests = {};
for (const { image, target: stage } of IMAGES) {
  const meta = join(logs, `${image}.json`);
  const created = new Date().toISOString();
  const tagFlags = tags.map((t) => `-t ${push}/${image}:${t}`).join(' ');
  const labels = [
    `org.opencontainers.image.title=${image}`,
    `org.opencontainers.image.version=${version}`,
    `org.opencontainers.image.revision=${wt.sha}`,
    `org.opencontainers.image.source=${SOURCE}`,
    `org.opencontainers.image.created=${created}`,
  ];
  await step(
    `Build ${image} for ${platformWords}${dry ? '' : ', with an SBOM and provenance, and push it'}`,
    `docker buildx build --builder ${builder} --platform ${PLATFORMS.join(',')} --target ${stage} --no-cache-filter host-root,cli-root \\
  ${tagFlags} ${labels.map((l) => `--label ${l}`).join(' ')} \\
  --build-arg VERSION=${version} --build-arg REVISION=${wt.sha} --build-arg SOURCE=${SOURCE} \\
  ${dry ? '--output type=cacheonly' : `--sbom=true --provenance=mode=max --push --metadata-file ${meta}`} .`,
  );
  if (dry) continue;
  digests[image] = JSON.parse(readFileSync(meta, 'utf8'))['containerimage.digest'];
}
if (dry) finish(0);

// what was pushed: the index's platforms and attestations, read from the registry
const accept =
  'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json';
const manifest = async (image, ref_) => (await fetch(`http://${host}/v2/${image}/manifests/${ref_}`, { headers: { accept } })).json();
for (const { image } of IMAGES) {
  const index = await manifest(image, digests[image]);
  const platforms = [];
  const attest = new Set();
  for (const m of index.manifests ?? []) {
    if (m.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest') {
      const a = await manifest(image, m.digest);
      for (const l of a.layers ?? [])
        if (l.annotations?.['in-toto.io/predicate-type']) attest.add(l.annotations['in-toto.io/predicate-type']);
    } else platforms.push({ platform: `${m.platform?.os}/${m.platform?.architecture}`, digest: m.digest });
  }
  const tagList = (await (await fetch(`http://${host}/v2/${image}/tags/list`)).json()).tags ?? [];
  results.push(
    `## ${image}`,
    '',
    `- Index: \`${host}/${image}@${digests[image]}\``,
    `- Tags: ${tags.map((t) => `\`${t}\``).join(', ')} (the registry has ${tagList
      .filter((t) => !t.startsWith('sha256-'))
      .map((t) => `\`${t}\``)
      .join(', ')})`,
    ...platforms.map((p) => `- ${p.platform}: \`${p.digest}\``),
    `- Attestations: ${[...attest].map((a) => `\`${a}\``).join(', ') || 'none'}`,
    '',
  );
  const ok =
    PLATFORMS.every((want) => platforms.some((p) => p.platform === want)) &&
    [...attest].some((a) => a.includes('spdx')) &&
    [...attest].some((a) => a.includes('slsa.dev/provenance'));
  console.log(`${ok ? '✓' : '✗'} ${image}: ${platforms.map((p) => p.platform).join(', ')}; ${attest.size} attestation types`);
  if (!ok) finish(1);
  digests[`${image}:platforms`] = platforms;
}

for (const { image } of IMAGES) {
  const at = `${host}/${image}@${digests[image]}`;
  await step(
    `Sign ${image} with the selected key (recursive, no transparency log)`,
    `cosign sign --yes --recursive --key "$KEY" --use-signing-config=false --tlog-upload=false --allow-http-registry "${at}"`,
    { KEY: keyFile, COSIGN_PASSWORD: passwordEnv() },
  );
  const refs = [at, ...digests[`${image}:platforms`].map((p) => `${host}/${image}@${p.digest}`)];
  for (const r of refs) {
    const out = await step(
      `Verify ${r.replace(`${host}/`, '').replace(/@sha256:(.{12}).*/, '@sha256:$1…')}`,
      `cosign verify --key "$PUB" --insecure-ignore-tlog=true --allow-http-registry "${r}"`,
      { PUB: pubFile },
    );
    results.push(`### cosign verify ${r}`, '', '```', out.trim(), '```', '');
  }
}
finish(0);
