import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('Core resolves the bundled web app and docs in a checkout with spaces, Unicode and #', (t) => {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), 'vigil-path-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "Chloë's checkout #1");
  cpSync(resolve(import.meta.dirname, '../src'), join(root, 'packages/core/src'), { recursive: true });
  symlinkSync(resolve(import.meta.dirname, '../../../node_modules'), join(root, 'node_modules'), 'junction');
  const config = pathToFileURL(join(root, 'packages/core/src/config.ts')).href;
  const read = `
    const { readCoreConfig } = await import(process.argv[1]);
    const { web_dir, docs_dir } = readCoreConfig();
    console.log(JSON.stringify([web_dir, docs_dir]));
  `;
  const paths = execFileSync(process.execPath, ['--input-type=module', '-e', read, config], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  assert.deepEqual(JSON.parse(paths), [join(root, 'packages/web/dist'), join(root, 'docs/site/.vitepress/dist')]);
});
