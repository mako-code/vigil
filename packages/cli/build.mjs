#!/usr/bin/env node
// The installable CLI: packages/cli bundled into one file that runs on Node 20 or later, its dependencies inlined.
//
//   node packages/cli/build.mjs                 → packages/cli/dist/vigil.mjs (the image, a release download)
//   node packages/cli/build.mjs --action        → also actions/deploy/vigil.mjs, the copy the deploy Action runs
//   node packages/cli/build.mjs --check         → fails when actions/deploy/vigil.mjs is not what this source builds
//   VIGIL_VERSION=1.0.0 node packages/cli/build.mjs   the version `vigil --version` says (default: @vigil/shared's)
//
// The command table at the top of src/main.ts is its --help (a bundle keeps no comments, so it is passed in), and
// the TypeScript is stripped by esbuild (erasable syntax only, as Node runs it). The same input and esbuild version
// give the same bytes, so the Action's copy can be checked against the source.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const HERE = import.meta.dirname;
const ROOT = join(HERE, '../..');
const args = process.argv.slice(2);
const src = readFileSync(join(HERE, 'src/main.ts'), 'utf8');
const help = src
  .split('*/')[0]
  .replace(/^#!.*\n\/\*\*\n?/, '')
  .replace(/^ \* ?/gm, '');
const shared = readFileSync(join(ROOT, 'packages/shared/src/index.ts'), 'utf8');
const version = process.env.VIGIL_VERSION || /export const VERSION = '([^']+)'/.exec(shared)?.[1] || '0.0.0-dev';

/** @public cicd.test.ts and ci-cli.test.ts build the CLI with it (imported by a path made at run time) */
export async function bundle(o = {}) {
  const r = await build({
    entryPoints: [join(HERE, 'src/main.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    write: false,
    minify: true,
    legalComments: 'none',
    charset: 'utf8',
    // a dependency that reaches for `require` (ws, the MCP SDK's) gets Node's own
    banner: { js: "import { createRequire as __vigilRequire } from 'node:module'; const require = __vigilRequire(import.meta.url);" },
    define: { __CLI_HELP__: JSON.stringify(help), __CLI_VERSION__: JSON.stringify(o.version ?? version) },
    // ws's optional speedups are optional: without them it uses its own JavaScript
    external: ['bufferutil', 'utf-8-validate'],
    // erasable TypeScript only, as Node runs it: no tsconfig to read
    tsconfigRaw: { compilerOptions: {} },
    logLevel: 'warning',
  });
  return r.outputFiles[0].contents;
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

if (import.meta.main) {
  const ACTION = join(ROOT, 'actions/deploy/vigil.mjs');
  if (args.includes('--check')) {
    // the Action's copy carries @vigil/shared's version, whatever VIGIL_VERSION says
    const want = await bundle({ version: /export const VERSION = '([^']+)'/.exec(shared)?.[1] });
    let have;
    try {
      have = readFileSync(ACTION);
    } catch {
      have = Buffer.alloc(0);
    }
    if (sha(have) !== sha(want)) {
      console.error('actions/deploy/vigil.mjs is not what packages/cli builds now: run node packages/cli/build.mjs --action and commit it');
      process.exit(1);
    }
    console.log(`actions/deploy/vigil.mjs is current (${want.length} bytes, sha256 ${sha(want).slice(0, 16)}…)`);
    process.exit(0);
  }
  const out = join(HERE, 'dist/vigil.mjs');
  const bytes = await bundle();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes, { mode: 0o755 });
  console.log(`${out.replace(`${ROOT}/`, '')}: ${bytes.length} bytes, vigil ${version}, sha256 ${sha(bytes)}`);
  if (args.includes('--action')) {
    const a = await bundle({ version: /export const VERSION = '([^']+)'/.exec(shared)?.[1] });
    writeFileSync(ACTION, a, { mode: 0o755 });
    console.log(`actions/deploy/vigil.mjs: ${a.length} bytes`);
  }
}
