#!/usr/bin/env node
// Sets Vigil's one version everywhere it is written, commits and tags it. It never pushes.
//
//   npm run release -- 1.0.1            bump, commit "Release 1.0.1", tag v1.0.1 (annotated)
//   npm run release -- 1.1.0-rc.1       a pre-release: the release workflow publishes it without moving X.Y or X (latest also moves until the first stable tag)
//   npm run release -- 1.0.1 --dry-run  say what would change, change nothing
//   npm run release -- --check-files    refuse tracked files covered by the repository's ignore rules
//   npm run release -- 1.0.1 --no-tag   bump and commit only (the tag is made later: git tag -a v1.0.1 -m "Vigil 1.0.1")
//
// Where the version lives: the root package.json and every workspace's (and their dependencies on each other),
// package-lock.json's entries for them, VERSION in packages/shared/src/index.ts (Core reports it) and Version in
// agent/internal/version/version.go (the Go agent's, when no build stamped one). packages/shared/test/version.test.ts
// and agent/internal/version/version_test.go fail when any of them disagree. The deploy Action's copy of the CLI
// (actions/deploy/vigil.mjs) is built again with the new version (packages/cli/build.mjs --check holds it). The commands
// people copy from the docs, README.md and compose.yaml name it too (doc-versions.mts; docs:check holds them); a
// pre-release leaves those at the last release.
//
// Then: git push origin main && git push origin v1.0.1 (the tag starts .github/workflows/release.yml).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { moveVersions, versionedFiles } from './doc-versions.mts';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const noTag = args.includes('--no-tag');
const checkFiles = args.length === 1 && args[0] === '--check-files';
const versions = args.filter((arg) => arg !== '--dry-run' && arg !== '--no-tag');
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const fail = (m) => {
  console.error(`release: ${m}`);
  process.exit(1);
};
if (!checkFiles && (versions.length !== 1 || !SEMVER.test(versions[0]))) {
  fail('usage: npm run release -- <version> [--dry-run] [--no-tag] or npm run release -- --check-files');
}

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const ignored = git('ls-files', '--cached', '--ignored', '--exclude-per-directory=.gitignore', '-z').split('\0').filter(Boolean);
if (ignored.length) fail(`these tracked files match .gitignore:\n${ignored.map((file) => JSON.stringify(file)).join('\n')}`);
if (checkFiles) {
  console.log('release: no tracked files match the repository’s ignore rules');
  process.exit(0);
}
const [next] = versions;
const readJson = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'));
const writeJson = (f, v) => !dry && writeFileSync(join(root, f), JSON.stringify(v, null, 2) + '\n');

const current = readJson('package.json').version;
if (next === current) fail(`the version is already ${current}`);
const tag = `v${next}`;
if (!noTag && git('tag', '--list', tag)) fail(`the tag ${tag} exists already`);
if (!dry && git('status', '--porcelain')) fail('the working tree has changes: commit or stash them first');

const changed = [];
// every workspace the root names (packages/* and the docs site)
const workspaces = readJson('package.json').workspaces.filter((d) => existsSync(join(root, d, 'package.json')));
const ownNames = new Set(workspaces.map((d) => readJson(`${d}/package.json`).name));
// a dependency on another workspace, written as the old version, follows it
const follow = (deps) => {
  for (const name of Object.keys(deps ?? {})) if (ownNames.has(name) && deps[name] === current) deps[name] = next;
};

// package.json files are edited as text, so their own layout (a dependencies object on one line) stays as it is
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const f of ['package.json', ...workspaces.map((d) => `${d}/package.json`)]) {
  const before = readFileSync(join(root, f), 'utf8');
  const p = JSON.parse(before);
  if (p.version !== current) fail(`${f} says ${p.version}, the root ${current}: make them agree first`);
  let text = before.replace(new RegExp(`("version"\\s*:\\s*)"${esc(current)}"`), `$1"${next}"`);
  for (const name of ownNames) text = text.replaceAll(new RegExp(`("${esc(name)}"\\s*:\\s*)"${esc(current)}"`, 'g'), `$1"${next}"`);
  const after = JSON.parse(text);
  follow(p.dependencies);
  follow(p.devDependencies);
  p.version = next;
  if (JSON.stringify(after) !== JSON.stringify(p)) fail(`${f}: the text edit did not give the expected file`);
  if (!dry) writeFileSync(join(root, f), text);
  changed.push(f);
}

const lock = readJson('package-lock.json');
lock.version = next;
for (const [key, entry] of Object.entries(lock.packages)) {
  // the workspaces themselves (a workspace's own node_modules holds other packages, at their own versions)
  if (key !== '' && (!workspaces.includes(key) || key.includes('/node_modules/'))) continue;
  if (entry.version === current) entry.version = next;
  follow(entry.dependencies);
  follow(entry.devDependencies);
}
writeJson('package-lock.json', lock);
changed.push('package-lock.json');

const indexFile = 'packages/shared/src/index.ts';
const index = readFileSync(join(root, indexFile), 'utf8');
const line = `export const VERSION = '${current}';`;
if (!index.includes(line)) fail(`${indexFile} has no "${line}"`);
if (!dry) writeFileSync(join(root, indexFile), index.replace(line, `export const VERSION = '${next}';`));
changed.push(indexFile);

const goFile = 'agent/internal/version/version.go';
const goSrc = readFileSync(join(root, goFile), 'utf8');
const goLine = `var Version = "${current}"`;
if (!goSrc.includes(goLine)) fail(`${goFile} has no '${goLine}'`);
if (!dry) writeFileSync(join(root, goFile), goSrc.replace(goLine, `var Version = "${next}"`));
changed.push(goFile);

// the deploy Action runs a copy of the CLI built in (it carries @vigil/shared's VERSION): built again with it
const actionFile = 'actions/deploy/vigil.mjs';
if (!dry) execFileSync(process.execPath, ['packages/cli/build.mjs', '--action'], { cwd: root, stdio: 'ignore' });
changed.push(actionFile);

for (const { file, text } of versionedFiles(root)) {
  const moved = moveVersions(text, next);
  if (moved === text) continue;
  if (!dry) writeFileSync(join(root, file), moved);
  changed.push(file);
}

if (dry) {
  console.log(
    `${current} → ${next} would change:\n  ${changed.join('\n  ')}\nthen commit "Release ${next}"${noTag ? '' : ` and tag ${tag}`}.`,
  );
  process.exit(0);
}
git('add', ...changed);
git('commit', '-m', `Release ${next}`);
if (noTag) {
  console.log(
    `${current} → ${next}: committed "Release ${next}" (${git('rev-parse', '--short', 'HEAD')}), no tag. To tag it: git tag -a ${tag} -m "Vigil ${next}"`,
  );
  process.exit(0);
}
git('tag', '-a', tag, '-m', `Vigil ${next}`);
console.log(`${current} → ${next}: committed "Release ${next}" and tagged ${tag} (${git('rev-parse', '--short', 'HEAD')}).`);
console.log(`Nothing is pushed. To publish: git push origin ${git('rev-parse', '--abbrev-ref', 'HEAD')} && git push origin ${tag}`);
