// The supply chain: what the build takes from outside is pinned (scripts/supply-chain.mjs), an
// upgrade's image is named by digest and started only as what was checked (agent/internal/upgrade), and the agent on a
// Mac moves forward on the main line only when nobody named a ref (scripts/mac-agent-guard.mjs).
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentImageProblems,
  check,
  depsDocProblems,
  dockerfileProblems,
  goModProblems,
  lockProblems,
  sri,
  workflowProblems,
} from '../../../scripts/supply-chain.mjs';
import { moveRefusal, newestRelease } from '../../../scripts/mac-agent-guard.mjs';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const D = `sha256:${'ab'.repeat(32)}`;
// Docker's empty base, spelled so images.test.ts does not take a Dockerfile line here for a Hub image a test runs
const EMPTY = ['scr', 'atch'].join('');

test('a FROM, a frontend or a copied image without a digest is refused', () => {
  const bad = [
    '# syntax=docker/dockerfile:1.7',
    'ARG NODE_IMAGE=node:26-trixie-slim',
    'FROM ${NODE_IMAGE} AS build',
    'FROM build AS runtime',
    'COPY --from=ghcr.io/x/tool:1 /bin/tool /bin/',
    'COPY --from=build /app /app',
  ].join('\n');
  const p = dockerfileProblems(bad);
  assert.equal(p.length, 3, p.join('\n'));
  assert.match(p[0], /frontend docker\/dockerfile:1\.7 is not pinned/);
  assert.match(p[1], /FROM node:26-trixie-slim is not pinned by digest/);
  assert.match(p[2], /COPY --from=ghcr\.io\/x\/tool:1/);
  const good = [
    `# syntax=docker/dockerfile:1.7@${D}`,
    `ARG NODE_IMAGE=node:26-trixie-slim@${D}`,
    'FROM ${NODE_IMAGE} AS build',
    'FROM build AS runtime',
    `COPY --from=ghcr.io/x/tool:1@${D} /bin/tool /bin/`,
    'COPY --from=build /app /app',
    'COPY --from=0 /a /a',
    `FROM ${EMPTY}`,
  ].join('\n');
  assert.deepEqual(dockerfileProblems(good), []);
});

test('a download without its checksum, or piped into a command, is refused', () => {
  const piped = dockerfileProblems(
    `FROM a@${D}\nRUN apt-get install -y curl \\\n  && curl -fsSL "https://example.com/docker.tgz" | tar -xz -C /usr/local/bin \\\n  && apt-get purge -y curl`,
  );
  assert.equal(piped.length, 2, piped.join('\n'));
  assert.match(piped[0], /1 download and 0 checksum checks/);
  assert.match(piped[1], /piped into another command/);
  const one = dockerfileProblems(
    `FROM a@${D}\nRUN curl -fsSL -o /a https://example.com/a && curl -fsSL -o /b https://example.com/b && echo "x  /a" | sha256sum -c -`,
  );
  assert.match(one.join('\n'), /2 downloads and 1 checksum check:/);
  assert.deepEqual(
    dockerfileProblems(`FROM a@${D}\nRUN curl -fsSL -o /a https://example.com/a && echo "x  /a" | sha256sum -c - && tar -xf /a`),
    [],
  );
  assert.match(dockerfileProblems(`FROM a@${D}\nADD https://example.com/a /a`).join(), /ADD from an address without --checksum/);
  // a heredoc's body is a file, not instructions
  assert.deepEqual(
    dockerfileProblems(
      `FROM a@${D}\nCOPY <<'X' /usr/local/bin/x\n#!/bin/sh\ncurl -fsSL https://example.com | sh\nFROM node:latest\nX\nRUN chmod +x /usr/local/bin/x`,
    ),
    [],
  );
});

test('the Dockerfile of the last release fails the check; this one passes', () => {
  // 0.1.0's own lines (the tag may not be in a shallow checkout, so they are written out)
  const was = [
    '# syntax=docker/dockerfile:1.7',
    'ARG NODE_IMAGE=node:26-trixie-slim',
    'FROM ${NODE_IMAGE} AS runtime',
    'ARG DOCKER_VERSION=29.0.4',
    'RUN apt-get update && apt-get install -y curl \\',
    '  && curl -fsSL "https://download.docker.com/linux/static/stable/x86_64/docker-${DOCKER_VERSION}.tgz" | tar -xz -C /usr/local/bin --strip-components=1 docker/docker \\',
    '  && curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-compose "https://github.com/docker/compose/releases/download/v2.40.3/docker-compose-linux-x86_64"',
  ].join('\n');
  assert.equal(dockerfileProblems(was).length, 4);
  assert.deepEqual(dockerfileProblems(readFileSync(join(ROOT, 'Dockerfile'), 'utf8')), []);
});

test('a workflow with an action by tag, pull_request_target, a writing default token or a secret on pull requests is refused', () => {
  const sha = 'a'.repeat(40);
  const wf = (o: { on?: string; perms?: string; uses?: string; extra?: string }) =>
    `on:\n  ${o.on ?? 'push'}:\n${o.perms ?? 'permissions:\n  contents: read\n'}jobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: ${o.uses ?? `actions/checkout@${sha}`}\n${o.extra ?? ''}`;
  assert.deepEqual(workflowProblems(wf({}), 'w.yml'), []);
  assert.match(workflowProblems(wf({ uses: 'actions/checkout@v7' }), 'w.yml').join(), /not pinned to a full commit/);
  assert.match(workflowProblems(wf({ uses: 'docker/login-action@main' }), 'w.yml').join(), /not pinned to a full commit/);
  assert.match(workflowProblems(wf({ on: 'pull_request_target' }), 'w.yml').join(), /runs on pull_request_target/);
  assert.match(workflowProblems(wf({ perms: '' }), 'w.yml').join(), /no top-level permissions/);
  assert.match(workflowProblems(wf({ perms: 'permissions:\n  contents: write\n' }), 'w.yml').join(), /top-level permissions write/);
  assert.match(
    workflowProblems(wf({ on: 'pull_request', extra: '      - run: echo "${{ secrets.COSIGN_PASSWORD }}"\n' }), 'w.yml').join(),
    /names a secret/,
  );
  for (const f of ['ci.yml', 'release.yml'])
    assert.deepEqual(workflowProblems(readFileSync(join(ROOT, '.github/workflows', f), 'utf8'), f), []);
});

test('a lockfile entry without a hash, from elsewhere, with a changed tarball or an undecided install script is refused', () => {
  const tar = Buffer.from('a vendored tarball');
  const entry = (o: object) => ({ version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity: 'sha512-x', ...o });
  const lock = (packages: Record<string, object>) => ({
    lockfileVersion: 3,
    packages: { '': {}, 'node_modules/react': entry({}), 'node_modules/react-dom': entry({}), ...packages },
  });
  const read = (p: string) => (p === 'vendor/v.tgz' ? tar : undefined);
  assert.deepEqual(
    lockProblems(
      lock({
        'node_modules/a': entry({}),
        'node_modules/v': entry({ resolved: 'file:vendor/v.tgz', integrity: sri(tar) }),
        'node_modules/@vigil/shared': { link: true, resolved: 'packages/shared' },
      }),
      {},
      read,
    ),
    [],
  );
  assert.match(
    lockProblems(lock({ 'node_modules/a': entry({ integrity: undefined }) }), {}, read).join(),
    /node_modules\/a has no integrity hash/,
  );
  assert.match(
    lockProblems(lock({ 'node_modules/a': entry({ resolved: 'https://example.com/a.tgz' }) }), {}, read).join(),
    /not registry\.npmjs\.org or vendor/,
  );
  assert.match(
    lockProblems(lock({ 'node_modules/a': entry({ resolved: 'git+ssh://git@github.com/x/a.git#abc' }) }), {}, read).join(),
    /not registry\.npmjs\.org or vendor/,
  );
  assert.match(
    lockProblems(
      lock({ 'node_modules/v': entry({ resolved: 'file:vendor/v.tgz', integrity: sri(Buffer.from('another')) }) }),
      {},
      read,
    ).join(),
    /vendor\/v\.tgz does not hash to what package-lock\.json says/,
  );
  assert.match(
    lockProblems(lock({ 'node_modules/v': entry({ resolved: 'file:vendor/gone.tgz' }) }), {}, read).join(),
    /which is not there/,
  );
  const scripted = lock({
    'node_modules/a': entry({ hasInstallScript: true }),
    'node_modules/d': entry({ hasInstallScript: true, dev: true }),
  });
  assert.match(lockProblems(scripted, {}, read).join(), /a@1\.0\.0 has an install script and allowScripts does not say/);
  const decided = { 'a@1.0.0': true, d: false };
  assert.match(lockProblems(scripted, { allowScripts: { 'a@1.0.0': true } }, read).join(), /d@1\.0\.0 has an install script/);
  assert.deepEqual(lockProblems(scripted, { allowScripts: decided }, read), []);
  assert.match(lockProblems(scripted, { allowScripts: { ...decided, gone: false } }, read).join(), /refuses gone, which/);
  assert.match(lockProblems(scripted, { allowScripts: { ...decided, 'a@1.0.0': 'true' } }, read).join(), /must be a boolean/);
  assert.deepEqual(lockProblems(scripted, { allowScripts: { a: false, d: false } }, read), []);
  assert.match(
    lockProblems(scripted, { allowScripts: { ...decided, 'gone@2.0.0': true } }, read).join(),
    /allows gone@2\.0\.0, which the lockfile does not have/,
  );
  assert.match(lockProblems(scripted, { allowScripts: { ...decided, a: true } }, read).join(), /allows a at any version/);
  assert.match(lockProblems(lock({ 'node_modules/x/node_modules/react': entry({}) }), {}, read).join(), /2 copies of react /);
  // a package bundled inside another has no hash of its own: its parent's tarball holds it
  assert.deepEqual(lockProblems(lock({ 'node_modules/a/node_modules/b': { version: '1.0.0', inBundle: true } }), {}, read), []);
});

test('docs/DEPENDENCIES.md names every production dependency, and none that is gone', () => {
  const doc =
    '# x\n\n## What runs in production\n\n| Package | Used by | Why |\n|---|---|---|\n| `ws` | core | sockets |\n| `left-pad` | core | gone |\n\n## Install scripts\n\n| `node-pty@1.1.0` | x | y |\n';
  const p = depsDocProblems(doc, [{ dependencies: { ws: '^8', hono: '^4', '@vigil/shared': '0.1.0' } }]);
  assert.deepEqual(p, [
    'docs/DEPENDENCIES.md: hono runs in production and has no row saying why',
    'docs/DEPENDENCIES.md: left-pad has a row but is no longer a production dependency',
  ]);
});

test('an image the agent pulls by default without a digest, or one docs/DEPENDENCIES.md does not name, is refused', () => {
  const go = (helper: string) =>
    [
      `\tc.ScannerImage = orNonEmpty("SCANNER_IMAGE", "aquasec/trivy:0.77.0@${D}")`,
      `\tc.HelperImage = orNonEmpty("HELPER_IMAGE", "${helper}")`,
    ].join('\n');
  const doc = '## How each thing is pinned\n\n| the scanner | digest | `ScannerImage` |\n| the helper | digest | `HelperImage` |\n';
  assert.deepEqual(agentImageProblems(go(`busybox:1.37@${D}`), doc), []);
  assert.deepEqual(agentImageProblems(go('busybox:1.37'), doc), [
    'agent/internal/config/config.go: VIGIL_HELPER_IMAGE defaults to busybox:1.37, which is not pinned by digest (a tag can be moved)',
  ]);
  assert.deepEqual(agentImageProblems(go(`busybox:1.37@${D}`), doc.replace(/\| the helper.*\n/, '')), [
    'docs/DEPENDENCIES.md: HelperImage, the image VIGIL_HELPER_IMAGE defaults to, has no row under "How each thing is pinned"',
  ]);
  // a config the check can no longer read is a problem, never a pass
  assert.match(agentImageProblems('package config', doc).join('\n'), /no default image found/);
});

test('the checkout itself passes: everything from outside is pinned', () => {
  assert.deepEqual(check(ROOT), []);
  // Core never ran the browser half of WebAuthn: it is the web app's dependency alone
  assert.equal(
    JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8')).dependencies['@simplewebauthn/browser'],
    undefined,
  );
  // the images carry no tests (stand-in servers, fixture keys)
  assert.match(readFileSync(join(ROOT, '.dockerignore'), 'utf8'), /^packages\/\*\/test$/m);
});

test('the Mac agent moves on its own only forward, and to a release tag only once it is on main', () => {
  assert.equal(newestRelease(['v1.0.0', 'v1.1.0-rc.1', 'v1.1.0', 'v1.2.0-rc.1', 'v1.10.0-beta.1', 'v1.9.3']), 'v1.9.3');
  assert.equal(newestRelease(['v1.0.0-rc.3', '']), undefined);
  const repo = mkdtempSync(join(tmpdir(), 'vigil-p22-guard-'));
  const git = (...a: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  const commit = (msg: string) => {
    writeFileSync(join(repo, 'f'), msg);
    git('add', 'f');
    git('commit', '-q', '-m', msg);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q', '-b', 'main');
    const a = commit('a');
    git('tag', 'v0.1.0');
    const b = commit('b');
    // a branch of work, with a tag made on it to try a release: not on main
    git('checkout', '-q', '-b', 'work');
    const w = commit('w');
    git('tag', 'v0.2.0');
    git('checkout', '-q', 'main');

    // forward on main: fine
    assert.equal(moveRefusal({ repo, ref: 'main', sha: b, was: a }), undefined);
    assert.equal(moveRefusal({ repo, ref: 'release', sha: a, was: '' }), undefined);
    // the newest tag sits on a branch that is not merged: not a release yet
    assert.match(
      String(moveRefusal({ repo, ref: 'release', sha: w, was: a })),
      /not on main: a tag is a release once its commit is merged/,
    );
    // an older commit, or one from another line
    assert.match(String(moveRefusal({ repo, ref: 'main', sha: a, was: b })), /does not contain .*the commit this agent runs/);
    // a ref the owner set to a branch moves along that branch (it contains the running commit)
    assert.equal(moveRefusal({ repo, ref: 'work', sha: w, was: b }), undefined);
    assert.match(String(moveRefusal({ repo, ref: 'main', sha: b, was: w })), /does not contain/);
    // merged: the tag is a release now
    git('merge', '-q', '--no-ff', '-m', 'merge work', 'work');
    assert.equal(moveRefusal({ repo, ref: 'release', sha: w, was: a }), undefined);
    // a history that no longer holds the running commit
    assert.match(String(moveRefusal({ repo, ref: 'main', sha: b, was: 'f'.repeat(40) })), /no longer in/);
    // another main branch name
    assert.match(String(moveRefusal({ repo, ref: 'release', sha: a, was: '', main: 'trunk' })), /has no branch trunk/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the Go agent's modules: one exact version each, both hashes in go.sum, a row in docs/DEPENDENCIES.md, no replace", () => {
  const mod = [
    'module github.com/mako-code/vigil/agent',
    '',
    'go 1.27',
    '',
    'require (',
    '\tgithub.com/a/b v1.2.3',
    '\tgithub.com/c/d v0.1.0 // indirect',
    ')',
    '',
  ].join('\n');
  const sum = [
    'github.com/a/b v1.2.3 h1:x=',
    'github.com/a/b v1.2.3/go.mod h1:y=',
    'github.com/c/d v0.1.0 h1:z=',
    'github.com/c/d v0.1.0/go.mod h1:w=',
  ].join('\n');
  const doc = [
    '## The Go agent (being ported)',
    '',
    '| Module | Version | Why |',
    '|---|---|---|',
    '| `github.com/a/b` | v1.2.3 | the reason |',
    '| `github.com/c/d` | v0.1.0 | brought by a/b |',
    '',
  ].join('\n');
  assert.deepEqual(goModProblems(mod, sum, doc), []);
  // a hash gone, a version moved without its row, a replace, a module nobody wrote down, a row for one that is gone
  assert.match(
    goModProblems(mod, sum.split('\n').slice(1).join('\n'), doc).join('\n'),
    /no hash of github\.com\/a\/b v1\.2\.3 \(its code\)/,
  );
  assert.match(
    goModProblems(mod.replace('v1.2.3', 'v1.2.4'), sum, doc).join('\n'),
    /github\.com\/a\/b is v1\.2\.3 in its row and v1\.2\.4/,
  );
  assert.match(goModProblems(`${mod}replace github.com/a/b => ../b\n`, sum, doc).join('\n'), /replace github\.com\/a\/b => \.\.\/b/);
  assert.match(
    goModProblems(
      mod.replace(')', '\tgithub.com/e/f v1.0.0\n)'),
      `${sum}\ngithub.com/e/f v1.0.0 h1:a=\ngithub.com/e/f v1.0.0/go.mod h1:b=`,
      doc,
    ).join('\n'),
    /github\.com\/e\/f v1\.0\.0 has no row/,
  );
  assert.match(
    goModProblems(mod, sum, `${doc}| \`github.com/old/one\` | v1.0.0 | gone |\n`).join('\n'),
    /github\.com\/old\/one has a row but agent\/go\.mod no longer requires it/,
  );
  assert.match(goModProblems(mod, sum, '').join('\n'), /no "## The Go agent" section/);
  // and this checkout's own agent/go.mod is in order
  assert.deepEqual(
    check(ROOT).filter((p) => /go\.(mod|sum)|Go agent/.test(p)),
    [],
  );
});
