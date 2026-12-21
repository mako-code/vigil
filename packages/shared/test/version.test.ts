// Vigil has one version (scripts/release.mjs sets it): the root package.json's, every workspace's, the lockfile's
// entries for them, and VERSION, which Core and the agent report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { VERSION } from '../src/index.ts';

const root = new URL('../../../', import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

test('one version: VERSION, the root, every workspace, their dependencies on each other and the lockfile agree', () => {
  const version = json('package.json').version;
  assert.equal(VERSION, version);
  // every workspace the root names (packages/* and the docs site)
  const dirs = (json('package.json').workspaces as string[]).filter((d) => existsSync(new URL(`${d}/package.json`, root)));
  const names = new Set<string>();
  for (const d of dirs) {
    const p = json(`${d}/package.json`);
    names.add(p.name);
    assert.equal(p.version, version, `${d}/package.json`);
  }
  for (const d of dirs) {
    const p = json(`${d}/package.json`);
    for (const [name, want] of Object.entries({ ...p.dependencies, ...p.devDependencies })) {
      if (names.has(name)) assert.equal(want, version, `${d} depends on ${name}`);
    }
  }
  const go = /var Version = "([^"]+)"/.exec(readFileSync(new URL('agent/internal/version/version.go', root), 'utf8'))?.[1];
  assert.equal(go, version, 'agent/internal/version/version.go');
  const lock = json('package-lock.json');
  assert.equal(lock.version, version, 'package-lock.json');
  for (const [key, entry] of Object.entries(lock.packages as Record<string, { version?: string }>)) {
    // a workspace's own node_modules (the CLI's esbuild) holds other packages, at their own versions
    if (key === '' || dirs.includes(key)) assert.equal(entry.version, version, `package-lock.json "${key}"`);
  }
});
