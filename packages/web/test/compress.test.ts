import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { compressed } from '../compress.mjs';

test('a completed build has lossless Brotli and gzip copies of every eligible asset', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'vigil-compression-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const outDir = join(root, 'custom dist');
  const dir = join(outDir, 'assets');
  mkdirSync(dir, { recursive: true });
  const expected = new Set<string>();
  for (const [index, ext] of ['js', 'css', 'svg', 'json', 'txt', 'js', 'js', 'css'].entries()) {
    const name = `asset-${index}.${ext}`;
    writeFileSync(join(dir, name), Buffer.alloc(1024 + index, index));
    expected.add(name);
  }
  writeFileSync(join(dir, 'font.woff2'), Buffer.alloc(2048));
  writeFileSync(join(dir, 'small.js'), Buffer.alloc(1023));
  const plugin = compressed();
  plugin.configResolved({ root, build: { outDir } });
  await plugin.writeBundle.handler();
  assert.equal(readdirSync(dir).length, expected.size * 3 + 2);
  for (const name of expected) {
    const path = join(dir, name);
    const original = readFileSync(path);
    assert.deepEqual(brotliDecompressSync(readFileSync(path + '.br')), original);
    assert.deepEqual(gunzipSync(readFileSync(path + '.gz')), original);
  }
});
