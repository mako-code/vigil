import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));

test('validate preserves every error in piped JSON, including the final document', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil output '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = Array.from({ length: 600 }, (_, i) => `kind: Example${i}\nname: sample\n`);
  writeFileSync(join(dir, 'apps.yaml'), files.join('---\n'));
  writeFileSync(join(dir, 'compose.yaml'), 'services: {}\n');
  const child = spawnSync(process.execPath, [cli, 'validate', '.', '--output', 'json'], {
    cwd: dir,
    env: { XDG_CONFIG_HOME: dir },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.files, 1, 'count the invalid blueprint once and ignore unrelated YAML');
  const { problems } = result;
  assert.equal(problems.length, files.length);
  assert.match(problems.at(-1).text, /Example599/);
});
