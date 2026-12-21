/**
 * The release workflow: what a pushed tag may publish under the project's key. scripts/supply-chain.mjs (a CI step)
 * holds the rules; here each is shown refusing a workflow without it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { checkRelease } from '../../../scripts/release-guard.mts';
import { workflowProblems } from '../../../scripts/supply-chain.mjs';

const ROOT = join(import.meta.dirname, '../../..');
const sha = 'a'.repeat(40);

/** A release workflow in small: a tag starts it, one job signs with the project's key, one makes the release. */
const wf = (o: { ancestor?: boolean; environment?: boolean; blob?: boolean } = {}) =>
  [
    'on:',
    '  push:',
    "    tags: ['v*']",
    'permissions:',
    '  contents: read',
    'jobs:',
    '  verify:',
    '    runs-on: ubuntu-24.04',
    '    steps:',
    `      - uses: actions/checkout@${sha}`,
    ...(o.ancestor === false ? [] : ['      - run: git merge-base --is-ancestor "$GITHUB_SHA" "origin/$DEFAULT_BRANCH"']),
    '  images:',
    '    runs-on: ubuntu-24.04',
    ...(o.environment === false ? [] : ['    environment: release']),
    '    steps:',
    '      - env:',
    '          COSIGN_PRIVATE_KEY: ${{ secrets.COSIGN_PRIVATE_KEY }}',
    '        run: cosign sign --yes --key env://COSIGN_PRIVATE_KEY "$IMAGE@$DIGEST"',
    '  release:',
    '    runs-on: ubuntu-24.04',
    ...(o.environment === false ? [] : ['    environment: release']),
    '    steps:',
    '      - env:',
    '          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    '          COSIGN_PRIVATE_KEY: ${{ secrets.COSIGN_PRIVATE_KEY }}',
    '        run: |',
    ...(o.blob === false ? [] : ['          cosign sign-blob --yes --key env://COSIGN_PRIVATE_KEY --bundle "$f.sigstore.json" "$f"']),
    '          gh release create "$TAG" "$f"',
    '',
  ].join('\n');

test('a tag publishes under the project key only from the default branch, from a job a reviewer can hold', () => {
  assert.deepEqual(workflowProblems(wf(), 'w.yml'), []);
  // any commit on any branch, tagged v9.9.9, was built, pushed as latest and signed
  assert.match(
    workflowProblems(wf({ ancestor: false }), 'w.yml').join('\n'),
    /a tag starts it and nothing checks the tagged commit is on the default branch/,
  );
  // the key was a repository secret every job of every workflow could name: no reviewer between a pushed tag and a signature
  const open = workflowProblems(wf({ environment: false }), 'w.yml').join('\n');
  assert.match(open, /job images uses the secret COSIGN_PRIVATE_KEY outside an environment/);
  assert.match(open, /job release uses the secret COSIGN_PRIVATE_KEY outside an environment/);
  // the job's own token is no stored secret: a job that names only it needs no environment
  assert.deepEqual(
    workflowProblems(
      wf({ environment: false, blob: false }).replaceAll('${{ secrets.COSIGN_PRIVATE_KEY }}', '${{ secrets.GITHUB_TOKEN }}'),
      'w.yml',
    ).filter((p) => /outside an environment/.test(p)),
    [],
  );
});

test('the files a release carries are signed, not only summed', () => {
  // a checksum beside the file it sums is replaced with it by whoever can change a release's files
  assert.match(workflowProblems(wf({ blob: false }), 'w.yml').join('\n'), /makes a release and signs none of its files/);
  assert.deepEqual(workflowProblems(wf(), 'w.yml'), []);
});

test('the workflows of this checkout pass every rule', () => {
  for (const f of ['ci.yml', 'release.yml'])
    assert.deepEqual(workflowProblems(readFileSync(join(ROOT, '.github/workflows', f), 'utf8'), f), []);
  const release = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
  assert.match(release, /run: node scripts\/release-guard\.mts/);
  // every file the release attaches has its signature attached beside it
  assert.match(release, /cosign sign-blob/);
  assert.match(release, /cosign verify-blob --key cosign\.pub/);
  assert.match(release, /gh release create[^\n]*\.mjs\.sigstore\.json[^\n]* vigil-agent-"\$VERSION"-\* /);
  assert.ok(release.includes('for platform in linux-amd64 linux-arm64 darwin-arm64; do'));
  assert.ok(release.includes('test -s "vigil-agent-$VERSION-$platform.sigstore.json"'));
});

test('native Compose verification blocks image publication and the GitHub release', () => {
  const jobs = parse(readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8')).jobs;
  const gate = jobs.install;
  const ci = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')).jobs;
  for (const job of [gate, ci.images]) {
    assert.equal(job['runs-on'], '${{ matrix.runner }}');
    assert.deepEqual(job.strategy.matrix, {
      include: [
        { arch: 'amd64', runner: 'ubuntu-24.04' },
        { arch: 'arm64', runner: 'ubuntu-24.04-arm' },
      ],
    });
    assert.equal(job.environment, undefined);
    assert.equal(job['continue-on-error'], undefined);
    assert.equal(job.if, undefined);
    const build = job.steps.find((step: { with?: { target?: string } }) => step.with?.target === 'core');
    assert.equal(build.with.platforms, 'linux/${{ matrix.arch }}');
    const check = job.steps.find((step: { run?: string }) => step.run?.startsWith('bash scripts/verify-install.sh '));
    assert.ok(check);
    assert.equal(check.env.INSTALL_ARCH, '${{ matrix.arch }}');
    assert.equal(check.if, undefined);
    assert.equal(check['continue-on-error'], undefined);
  }
  assert.equal(ci.image_gate.name, 'Images build and start');
  assert.equal(ci.image_gate.needs, 'images');
  assert.equal(ci.image_gate.if, 'always()');
  assert.equal(ci.image_gate.steps[0].env.RESULT, '${{ needs.images.result }}');
  assert.equal(ci.image_gate.steps[0].run, 'test "$RESULT" = success');
  assert.equal(gate.needs, 'verify');
  assert.ok(jobs.images.needs.includes('install'));
  assert.ok(jobs.release.needs.includes('images'));
  for (const job of [gate, jobs.images, jobs.release]) assert.equal(job.if, undefined);
});

test('the public release requires reviewers and permits only version tags', async () => {
  const environment = {
    protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User' }] }],
    deployment_branch_policy: { custom_branch_policies: true },
  };
  const tags = { total_count: 1, branch_policies: [{ type: 'tag', name: 'v*' }] };
  const read = async (path: string) => (path === 'environments/release' ? environment : tags);
  for (const visibility of [undefined, 'private', 'internal'])
    await assert.rejects(
      checkRelease(visibility, async () => assert.fail('requested private metadata')),
      /disabled/,
    );
  await assert.rejects(
    checkRelease('public', async () => ({ ...environment, protection_rules: [] })),
    /reviewers/,
  );
  await assert.rejects(
    checkRelease('public', async () => ({ ...environment, ...tags, total_count: 2 })),
    /only v/,
  );
  await assert.rejects(
    checkRelease('public', async () => ({ ...environment, ...tags, branch_policies: [{ type: 'branch', name: 'v*' }] })),
    /only v/,
  );
  await checkRelease('public', read);
});
