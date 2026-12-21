import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clientFile, standaloneClient } from '../../../scripts/standalone-client.mts';

test('the client download works as a standalone module with the same typed operations', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil client #'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, clientFile);
  writeFileSync(file, standaloneClient());
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const usage = readFileSync(new URL('./usage.ts', import.meta.url), 'utf8');
  writeFileSync(join(dir, 'usage.ts'), usage.replace("'@vigil/client'", `'./${clientFile}'`));
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2024',
        module: 'nodenext',
        types: [],
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        erasableSyntaxOnly: true,
        noUnusedLocals: true,
        skipLibCheck: true,
      },
    }),
  );
  const check = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json'))), '-p', dir],
    { encoding: 'utf8' },
  );
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const { VigilClient }: typeof import('../src/index.ts') = await import(pathToFileURL(file).href);
  const client = new VigilClient({
    url: 'https://core.example.test',
    fetch: async (url) => {
      assert.equal(url, 'https://core.example.test/api/v1/ListApps');
      return Response.json([]);
    },
  });
  assert.deepEqual(await client.read('ListApps'), []);
});
