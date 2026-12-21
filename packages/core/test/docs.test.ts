// The user documentation at /docs: clean addresses find their page, and no address leaves the docs folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docsFile } from '../src/docs.ts';
import { checkExamples } from '../../../docs/site/scripts/examples.mts';

test('docs: clean addresses find their .html, and nothing outside the docs folder is served', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'vigil-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'dist');
  mkdirSync(join(dir, 'deploying'), { recursive: true });
  mkdirSync(join(dir, 'reference', 'api'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), 'home');
  writeFileSync(join(dir, 'deploying', 'apps.html'), 'apps');
  writeFileSync(join(dir, 'reference', 'api', 'index.html'), 'api');
  writeFileSync(join(root, 'secret.txt'), 'not for the web');

  assert.equal(docsFile(dir, '/docs/'), join(dir, 'index.html'));
  assert.equal(docsFile(dir, '/docs/deploying/apps'), join(dir, 'deploying', 'apps.html'));
  assert.equal(docsFile(dir, '/docs/reference/api/'), join(dir, 'reference', 'api', 'index.html'));
  assert.equal(docsFile(dir, '/docs/nothing-here'), undefined);
  for (const p of [
    '/docs/../secret.txt',
    '/docs/%2e%2e/secret.txt',
    '/docs/deploying/../../secret.txt',
    '/docs/%2e%2e%2fsecret.txt',
    '/docs/a%00b',
    '/docs/%E0%A4%A',
  ]) {
    assert.equal(docsFile(dir, p), undefined, p);
  }
});

const examples = (source: string) => checkExamples(new Map([['guide.md', source]]));
const block = (language: string, text: string) => `\`\`\`${language}\n${text}\n\`\`\`\n`;

test('docs: named blueprint examples can depend on each other and independent examples can reuse names', () => {
  const api = block('yaml', 'kind: App\nname: api');
  const shop = block('yml', 'kind: App\nname: shop\nafter: [api]');
  assert.deepEqual(examples('`shop.yml`\n\n' + shop + '\n`api.yaml`\n\n' + api + api), {
    yaml: 3,
    json: 0,
    blueprints: 3,
    problems: [],
  });
  assert.match(examples(shop + api).problems[0], /shop comes after api/);
});

test('docs: malformed snippets and retired settings point to the source Markdown', () => {
  const bad = block('yaml', 'kind: App\nname: shop\nconfig:\n  file_paths: [compose.yaml]');
  assert.match(examples('`apps/shop.yaml`\n\n' + bad).problems[0], /guide\.md:7:3 +file_paths/);
  assert.match(examples(block('yaml', 'items: [1, 2')).problems[0], /^guide\.md:\d+:\d+/);
  assert.match(examples(block('json', '"key": true')).problems[0], /^guide\.md:2/);
  assert.equal(examples(block('sh', 'kind: example')).blueprints, 0);
});

test('docs: check the rendered JSON of alert bodies and reject skipped catalogue entries', () => {
  const json = '{"text":"{{message}}","done":{{resolved}}}';
  assert.deepEqual(examples(block('json [alert-template]', json)).problems, []);
  assert.match(examples(block('json [alert-template]', json.replace('resolved', 'resovled'))).problems[0], /resovled/);
  assert.match(examples(block('json', '{"vigil_templates":1,"templates":[{"name":"App"}]}')).problems[0], /guide\.md:2/);
});
