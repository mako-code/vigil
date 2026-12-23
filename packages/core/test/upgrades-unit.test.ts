/**
 * The upgrade rules that need no dind: the default release channel (ghcr.io) is never trusted as an
 * admin's own registry (no plain http, no private address, for the channel or for update rules); a pulled image must say
 * the version it was chosen for; what a Core run by docker compose is told before and after an upgrade.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

for (const k of ['VIGIL_UPDATE_REGISTRY', 'VIGIL_UPDATE_CORE_IMAGE', 'VIGIL_UPDATE_AGENT_IMAGE', 'VIGIL_UPDATE_PULL_REGISTRY'])
  delete process.env[k];
const { trustChannel, pulledVersionRefusal, composeAdvice, HAND_CORE_COMMANDS } = await import('../src/modules/upgrades.ts');
const { registryTrust, trustOf } = await import('../src/registry.ts');

test('the default channel host is never trusted as an allowed registry', () => {
  registryTrust.allow = [];
  trustChannel();
  assert.deepEqual(registryTrust.allow, []);
  assert.equal(trustOf('ghcr.io'), 'public', 'ghcr.io: https only, public addresses only');
  // a registry the admin names is theirs to trust, as VIGIL_REGISTRY_ALLOW's are
  process.env.VIGIL_UPDATE_REGISTRY = 'registry.lan:5000/vigil';
  try {
    trustChannel();
    assert.equal(trustOf('registry.lan:5000'), 'listed');
    assert.equal(trustOf('ghcr.io'), 'public');
  } finally {
    delete process.env.VIGIL_UPDATE_REGISTRY;
    registryTrust.allow = [];
  }
});

test('a pulled image must say the version it was chosen as', () => {
  assert.equal(pulledVersionRefusal('x@sha256:1', '1.2.3', '1.2.3'), undefined);
  assert.equal(pulledVersionRefusal('x@sha256:1', 'v1.2.3', '1.2.3'), undefined);
  assert.match(pulledVersionRefusal('x@sha256:1', '1.2.0', '1.2.3')!, /says it is version 1\.2\.0, not 1\.2\.3.*Nothing was started/);
  assert.match(pulledVersionRefusal('x@sha256:1', undefined, '1.2.3')!, /says it is no version/);
});

test('Core run by docker compose: the image line to change, before and after an upgrade', () => {
  const compose = { project: 'vigil', service: 'core', files: ['/srv/vigil/compose.yaml'] };
  assert.equal(
    composeAdvice({ kind: 'container', container: 'vigil-core', image: 'ghcr.io/mako-code/vigil-core:1.2.0' }, '1.2.0', '1.3.0'),
    undefined,
    'not run by compose',
  );
  const before = composeAdvice(
    { kind: 'container', container: 'vigil-core', image: 'ghcr.io/mako-code/vigil-core:1.2.0', compose },
    '1.2.0',
    '1.3.0',
  )!;
  assert.equal(before.before!.line, 'image: ghcr.io/mako-code/vigil-core:1.3.0');
  assert.match(
    before.before!.text,
    /^Core runs from \/srv\/vigil\/compose\.yaml, service core; after the upgrade, change its image line to ghcr\.io\/mako-code\/vigil-core@<digest>.*the new tag \(the line below\), or 1\.2\.0 comes back the next time compose makes the container again \(.*--force-recreate\)\.$/,
  );
  assert.equal(before.after, undefined);
  const digest = `sha256:${'a'.repeat(64)}`;
  const after = composeAdvice(
    { kind: 'container', container: 'vigil-core', image: `ghcr.io/mako-code/vigil-core@${digest}`, compose, upgraded_from: '1.2.0' },
    '1.3.0',
  )!;
  assert.equal(after.after!.line, `image: ghcr.io/mako-code/vigil-core@${digest}`);
  assert.equal(after.after!.tag_line, 'image: ghcr.io/mako-code/vigil-core:1.3.0');
  assert.match(
    after.after!.text,
    /upgraded from 1\.2\.0 to 1\.3\.0 here; change its image line to the one below \(or the new tag, image: ghcr\.io\/mako-code\/vigil-core:1\.3\.0\), or 1\.2\.0 comes back the next time compose makes the container again \(.*--force-recreate\)\.$/,
  );
  // compose made it again from its file (no mark of the helper): nothing after to say
  assert.equal(
    composeAdvice({ kind: 'container', container: 'vigil-core', image: `ghcr.io/mako-code/vigil-core@${digest}`, compose }, '1.3.0')!.after,
    undefined,
  );
});

test('a Core from a checkout: Settings › Core gives the commands Upgrading Vigil lists, the agent among them', () => {
  const page = readFileSync(join(import.meta.dirname, '../../../docs/site/operations/upgrading.md'), 'utf8');
  const listed = /### Core from a checkout\n[\s\S]*?```sh\n([\s\S]*?)```/.exec(page)?.[1];
  assert.deepEqual(HAND_CORE_COMMANDS, listed?.trim().split('\n'));
});
