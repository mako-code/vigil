#!/usr/bin/env node
// A private release channel on this machine: a `registry:2` on this machine's own Docker (not the dind), which
// `npm run release:local -- X.Y.Z --registry host` pushes to and a Vigil on this machine reads its versions from.
//
//   npm run registry:local -- start                 make it (or start it again); does nothing when it runs
//   npm run registry:local -- status                whether it runs, where it answers, what it holds
//   npm run registry:local -- stop                  stop it; the images stay in its volume
//   npm run registry:local -- delete 1.0.1-local    remove one version's tags (and its signatures) from it
//
// What: the container `vigil-registry` (VIGIL_REGISTRY_NAME), `--restart unless-stopped`, published on 127.0.0.1:5000
// only (VIGIL_REGISTRY_PORT), its storage in the volume `vigil-registry-data`, so it outlives the container and this
// machine's restarts. It speaks plain http and asks for no login, so it is never published beyond loopback; deleting is
// switched on so a version made to try something can be taken out again.
//
// Who reaches it where:
// - this machine, and its Docker when it pulls or pushes: localhost:5000 (Docker allows plain http to 127.0.0.0/8, so
//   it needs no insecure-registries entry; cosign needs --allow-http-registry);
// - a container on that Docker (a Core in a container reading the channel): host.docker.internal:<port> when it
//   resolves to an address Core asks, else the registry container's own address on Docker's bridge network, port 5000
//   whatever VIGIL_REGISTRY_PORT says. Some Docker setups resolve host.docker.internal into 0.0.0.0/8, which Core
//   never asks (packages/core/src/probe.ts guardHost: "an unspecified address").
// `status` finds the one that works from a throwaway container and says it.
//
// The Docker is the one `docker` reaches without DOCKER_HOST (the current context); this never uses the dind.
import { execFileSync } from 'node:child_process';

const NAME = process.env.VIGIL_REGISTRY_NAME ?? 'vigil-registry';
const PORT = process.env.VIGIL_REGISTRY_PORT ?? '5000';
const VOLUME = `${NAME}-data`;
const IMAGE = 'registry:2';
const HOST = `localhost:${PORT}`;
const REPOS = ['vigil-core', 'vigil-agent', 'vigil-cli'];

const env = { ...process.env };
delete env.DOCKER_HOST;
const docker = (...a) => execFileSync('docker', a, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryDocker = (...a) => {
  try {
    return docker(...a);
  } catch {
    return undefined;
  }
};
const fail = (m) => {
  console.error(`registry:local: ${m}`);
  process.exit(1);
};
const answers = async () => {
  try {
    return (await fetch(`http://${HOST}/v2/`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
};
const running = () => tryDocker('inspect', '-f', '{{.State.Running}}', NAME) === 'true';

const [cmd = 'status', arg] = process.argv.slice(2);

if (cmd === 'start') {
  if (!running()) {
    if (tryDocker('inspect', '-f', '{{.Id}}', NAME)) docker('start', NAME);
    else {
      docker(
        'run',
        '-d',
        '--name',
        NAME,
        '--restart',
        'unless-stopped',
        '-p',
        `127.0.0.1:${PORT}:5000`,
        '-v',
        `${VOLUME}:/var/lib/registry`,
        '-e',
        'REGISTRY_STORAGE_DELETE_ENABLED=true',
        '--label',
        'org.opencontainers.image.title=vigil-registry',
        IMAGE,
      );
    }
  }
  for (let i = 0; i < 30 && !(await answers()); i++) await new Promise((r) => setTimeout(r, 1000));
  if (!(await answers())) fail(`${NAME} runs but http://${HOST}/v2/ does not answer: docker logs ${NAME}`);
  console.log(
    `registry:local: ${NAME} answers at ${HOST}; storage in the volume ${VOLUME} (npm run registry:local -- status: the address for a Core in a container)`,
  );
} else if (cmd === 'stop') {
  if (running()) docker('stop', NAME);
  console.log(
    `registry:local: ${NAME} stopped; its images stay in the volume ${VOLUME} (remove both: docker rm ${NAME} && docker volume rm ${VOLUME})`,
  );
} else if (cmd === 'status') {
  if (!running()) {
    console.log(`registry:local: ${NAME} does not run (npm run registry:local -- start)`);
    process.exit(1);
  }
  console.log(`registry:local: ${NAME} runs; from this machine ${HOST}: ${(await answers()) ? 'answers' : 'does not answer'}`);
  // from a throwaway container on the same Docker (the registry's own image has getent and wget): what each name is,
  // whether it answers, and whether Core would ask it (never 0.0.0.0/8 or link-local: packages/core/src/probe.ts guardHost)
  let usable;
  const own = tryDocker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', NAME)?.split(' ')[0];
  for (const at of [`host.docker.internal:${PORT}`, ...(own ? [`${own}:5000`] : [])]) {
    const name = at.split(':')[0];
    const r = tryDocker(
      'run',
      '--rm',
      '--entrypoint',
      'sh',
      IMAGE,
      '-c',
      `(getent hosts ${name} || echo ${name}) | head -1 | cut -d' ' -f1; wget -q -T 4 -O /dev/null http://${at}/v2/ && echo answers`,
    );
    const [ip = '', said = ''] = (r ?? '').split('\n');
    const refused = /^0\.|^169\.254\./.test(ip);
    const ok = said === 'answers' && !refused;
    if (ok) usable ??= at;
    console.log(
      `  from a container, ${at}: ${!ip ? 'not in DNS' : `${ip}, ${said === 'answers' ? 'answers' : 'does not answer'}${refused ? ', an address Core never asks' : ''}`}`,
    );
  }
  console.log(
    usable
      ? `  a Core in a container reads the channel at ${usable} (VIGIL_UPDATE_REGISTRY=${usable}, VIGIL_UPDATE_PULL_REGISTRY=${HOST})`
      : '  no address a Core in a container could read it at',
  );
  for (const repo of REPOS) {
    const r = await fetch(`http://${HOST}/v2/${repo}/tags/list`).then(
      (x) => (x.ok ? x.json() : { tags: [] }),
      () => ({ tags: [] }),
    );
    const versions = (r.tags ?? []).filter((t) => !t.startsWith('sha256-'));
    console.log(`  ${repo}: ${versions.length ? versions.join(', ') : 'no versions'}`);
  }
} else if (cmd === 'delete') {
  if (!arg) fail('give the version: npm run registry:local -- delete 1.0.1-local');
  if (!(await answers())) fail(`nothing answers at ${HOST}`);
  const accept =
    'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json';
  const digestOf = async (repo, ref) => {
    const r = await fetch(`http://${HOST}/v2/${repo}/manifests/${ref}`, { method: 'HEAD', headers: { accept } });
    return r.ok ? r.headers.get('docker-content-digest') : undefined;
  };
  const drop = async (repo, digest) => {
    const r = await fetch(`http://${HOST}/v2/${repo}/manifests/${digest}`, { method: 'DELETE' });
    if (r.status !== 202 && r.status !== 404) fail(`${repo}: the registry answered ${r.status} to deleting ${digest}`);
  };
  const removed = [];
  for (const repo of REPOS) {
    const digest = await digestOf(repo, arg);
    if (!digest) {
      console.log(`  ${repo}: no version ${arg}`);
      continue;
    }
    const index = await (await fetch(`http://${HOST}/v2/${repo}/manifests/${digest}`, { headers: { accept } })).json();
    const children = (index.manifests ?? []).map((m) => m.digest);
    // what cosign put beside the index and each platform's image: the tags sha256-<hex>(.sig, .att, …)
    const tags = (await (await fetch(`http://${HOST}/v2/${repo}/tags/list`)).json()).tags ?? [];
    const beside = tags.filter((t) => [digest, ...children].some((d) => t.startsWith(d.replace(':', '-'))));
    for (const t of beside) {
      const d = await digestOf(repo, t);
      if (!d) continue;
      // a sha256-<hex> tag is the referrers index cosign writes when the registry has no referrers API: its
      // signatures go with it
      const refs = await (await fetch(`http://${HOST}/v2/${repo}/manifests/${d}`, { headers: { accept } })).json();
      await drop(repo, d);
      for (const m of refs.manifests ?? []) await drop(repo, m.digest);
    }
    // the index (and every tag on it: X.Y.Z, and X.Y, X and latest when they point at it), then its platforms and
    // attestations by digest: distribution 2.8's garbage-collect --delete-untagged would also sweep the children of
    // the versions kept, so it is never used
    await drop(repo, digest);
    for (const d of children) await drop(repo, d);
    removed.push(`${repo}@${digest.slice(0, 19)}… and ${beside.length} signature tags`);
  }
  if (!removed.length) process.exit(0);
  // the blobs nothing refers to any more
  docker('exec', NAME, 'registry', 'garbage-collect', '/etc/docker/registry/config.yml');
  console.log(`registry:local: removed ${arg} (${removed.join('; ')}); the blobs nothing used were collected`);
} else {
  fail(`unknown command "${cmd}": start, status, stop or delete <version>`);
}
