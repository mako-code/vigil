import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('release checks the Git index and refuses unexpected arguments before editing anything', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'vigil release '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = new URL('../../../', import.meta.url);
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, 'nested'));
  for (const file of ['scripts/release.mjs', 'scripts/doc-versions.mts', '.gitignore']) copyFileSync(new URL(file, root), join(cwd, file));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/release.mjs', ...args], { cwd, encoding: 'utf8' });
  git('init', '-q');
  for (const file of ['.env.example', 'cosign.pub', 'nested/.env.local', 'nested/local.db', 'test.key']) {
    writeFileSync(join(cwd, file), 'sample-text-never-print');
  }
  git('add', '.');
  assert.match(git('ls-files'), /^\.env\.example$/m);
  assert.match(git('ls-files'), /^cosign\.pub$/m);
  const clean = run('--check-files');
  assert.equal(clean.status, 0, clean.stderr);
  git('add', '-f', 'nested/.env.local', 'nested/local.db', 'test.key');
  for (const args of [['--check-files'], ['1.0.0', '--dry-run']]) {
    const blocked = run(...args);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /nested\/\.env\.local/);
    assert.match(blocked.stderr, /nested\/local\.db/);
    assert.match(blocked.stderr, /test\.key/);
    assert.doesNotMatch(blocked.stderr + blocked.stdout, /sample-text-never-print/);
  }
  for (const args of [
    ['1.0.0', '--dryrun'],
    ['1.0.0', '2.0.0'],
    ['--check-files', '1.0.0'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /usage: npm run release/);
  }
});
