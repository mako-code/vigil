import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [target, ...args] = process.argv.slice(2);
if (target !== 'web' && target !== 'docs') throw new Error('Usage: build-ui.mjs web|docs [build options]');
const web = target === 'web';
const tool = web ? 'vite' : 'vitepress';
const root = resolve(import.meta.dirname, '..');

// Vite treats a # or ? in an absolute module ID as a URL delimiter. Keep the whole
// build under one temporary alias, including workspace packages and the config.
const temp = /[#?%]/.test(root) ? mkdtempSync(join(tmpdir(), 'vigil-build-')) : undefined;
try {
  const base = temp ? join(temp, 'src') : root;
  if (temp) symlinkSync(root, base, 'junction');
  const cli = join(base, 'node_modules', tool, 'bin', `${tool}.js`);
  const flags = temp ? ['--preserve-symlinks', '--preserve-symlinks-main'] : [];
  const config = temp && web ? ['--configLoader', 'native'] : [];
  const dir = join(base, web ? 'packages/web' : 'docs/site');
  const run = (...more) => {
    const result = spawnSync(process.execPath, [...flags, cli, 'build', dir, ...config, ...more, ...args], { cwd: dir, stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 1;
  };
  process.exitCode = run();
  // the share page, a build of its own into dist/own-pages (packages/web/vite.own.config.ts says why): after the
  // app's, which empties dist
  if (web && !process.exitCode) process.exitCode = run('--config', join(dir, 'vite.own.config.ts'));
} finally {
  if (temp) rmSync(temp, { recursive: true, force: true });
}
