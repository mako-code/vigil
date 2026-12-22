// The user documentation at /docs: clean addresses find their page, and no address leaves the docs folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docsFile } from '../src/docs.ts';
import { checkExamples } from '../../../docs/site/scripts/examples.mts';
import { docsVersion, moveVersions, staleVersions, versionedFiles } from '../../../scripts/doc-versions.mts';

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

test('docs: a compose example with a variable in a key is refused, one in a value is not, also inside a list', () => {
  const labels = (l: string) => `services:\n  web:\n    image: nginx\n    labels:\n      ${l}`;
  const key = labels('traefik.http.routers.${NAME:-shop}.rule: Host(`shop`)');
  const value = labels('- "traefik.http.routers.${NAME:-shop}.rule=Host(`${HOST}`)"');
  const indented = (text: string) => block('yaml', text).replaceAll(/^(?=.)/gm, '  ');
  for (const source of [block('yaml', key), `- **A template app**:\n\n${indented(key)}`]) {
    const { problems } = examples(source);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /compose fills no variable in a key: write traefik\.http\.routers\.\$\{NAME:-shop\}\.rule/);
  }
  assert.deepEqual(examples(block('yaml', value) + indented(value)).problems, []);
  // a workflow file's own expressions are not compose's variables
  assert.deepEqual(examples(block('yaml', 'jobs:\n  ${{ matrix.name }}: 1')).problems, []);
});

test('docs: a command that names another version of Vigil is found and moved; sentences and examples stay', () => {
  const now = [
    'docker pull ghcr.io/mako-code/vigil-core:1.4.2',
    'curl -fLO https://github.com/mako-code/vigil/releases/download/v1.4.2/vigil-agent-1.4.2-linux-amd64.sigstore.json',
    '- uses: mako-code/vigil/actions/deploy@v1.4.2',
    'version=1.4.2',
    'VIGIL_IMAGE=ghcr.io/mako-code/vigil-core:1.4 docker compose up -d',
  ].join('\n');
  const other = [
    'docker pull localhost:5000/vigil-core:1.0.1',
    'was upgraded from 1.0.0 to 1.1.0 here (or image: ghcr.io/mako-code/vigil-core:1.1.0)',
    'A deploy from before Vigil 1.1.4 has no digests',
    'npm run release:local -- 1.0.1-local',
  ].join('\n');
  const old = now.replaceAll('1.4', '1.3');
  assert.deepEqual(staleVersions(`${now}\n${other}`, '1.4.2'), []);
  assert.deepEqual([...new Set(staleVersions(`${old}\n${other}`, '1.4.2').map((s) => s.line))], [1, 2, 3, 4, 5]);
  assert.equal(moveVersions(`${old}\n${other}`, '1.4.2'), `${now}\n${other}`);
  // a pre-release is not what the docs send people to
  assert.equal(moveVersions(old, '1.5.0-rc.1'), old);
  // what is written now is current (docs:check says which line is not)
  const root = join(import.meta.dirname, '../../..');
  const version = docsVersion(root);
  // (reference/cli.md is generated: docs:check has it)
  for (const f of versionedFiles(root))
    if (f.file !== 'docs/site/reference/cli.md') assert.deepEqual(staleVersions(f.text, version), [], f.file);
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
