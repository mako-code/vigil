#!/usr/bin/env node
// Prettier over the repository: `npm run format` writes, `npm run format:check` (a CI step) only checks.
//
//   node scripts/format.mjs            write
//   node scripts/format.mjs --check    exit 1 when a file is not formatted
//
// It skips what .gitignore and .prettierignore name, and also what this checkout ignores for itself
// (git's info/exclude: a contributor's own scratch folders, which are in neither file). That last file is asked of git,
// because in a worktree `.git` is a file and the path differs; without git, or without the file, it is left out.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const ignores = ['.gitignore', '.prettierignore'].map((f) => join(root, f)).filter(existsSync);
try {
  const own = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (own && existsSync(own)) ignores.push(own);
} catch {
  // not a git checkout: the two files above are all there is
}
const check = process.argv.includes('--check');
const prettier = join(root, 'node_modules/prettier/bin/prettier.cjs');
const r = spawnSync(process.execPath, [prettier, check ? '--check' : '--write', '.', ...ignores.flatMap((f) => ['--ignore-path', f])], {
  cwd: root,
  stdio: 'inherit',
});
process.exit(r.status ?? 1);
