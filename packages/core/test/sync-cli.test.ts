/**
 * The CLI's sync commands against files on disk: `vigil validate` offline (exit 1 on errors, GitHub annotations),
 * `vigil plan --blueprint` against a real Core (exit 0 none, 2 changes, 1 errors; a Markdown file for the pull request
 * comment; nothing applied), `vigil apply --blueprint` (ApplyBlueprint, followed), `vigil export --split` (one file per resource,
 * read back by validate) and `vigil schema`. Names start fmt-cli-.
 */
import { fileURLToPath } from 'node:url';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore } from './helpers.ts';

const CLI = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
const v = await startCore({ port: 9601 });
after(() => v.stop());
const key = await v.write('CreateApiKey', { name: 'fmt-cli' });
const home = mkdtempSync(join(tmpdir(), 'fmt-cli-home-'));
// Exercise the interactive default even on CI. The GitHub output tests request annotations explicitly.
const cliEnv = { ...process.env, GITHUB_ACTIONS: undefined, XDG_CONFIG_HOME: home, NO_COLOR: '1' };
const vigil = (cwd: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...cliEnv, VIGIL_URL: v.url, VIGIL_API_KEY: key.key, VIGIL_API_SECRET: key.secret },
    timeout: 120_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const proc = (name: string, ms: number) =>
  `kind: Workflow\nname: ${name}\nconfig:\n  steps:\n    - { name: Nap, call: Sleep, params: { duration_ms: ${ms} } }\n`;

test('vigil validate: offline, problems at file:line:col, GitHub annotations, exit 1 on errors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmt-cli-v-'));
  mkdirSync(join(dir, 'vigil', 'apps'), { recursive: true });
  writeFileSync(join(dir, 'vigil', 'apps', 'shop.yaml'), 'kind: App\nname: shop\nconfig:\n  servr: web-1\n  compose: "services: {}"\n');
  writeFileSync(join(dir, 'vigil', 'compose.yaml'), 'services:\n  web:\n    image: busybox\n');
  // no Core: a URL that answers nothing
  const r = spawnSync(process.execPath, [CLI, 'validate'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...cliEnv, VIGIL_URL: 'http://127.0.0.1:9' },
  });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /vigil\/apps\/shop\.yaml:4:3 {2}servr: no such app setting\. Did you mean server\?/);
  const gh = vigil(dir, 'validate', 'vigil', '--output', 'github');
  assert.equal(gh.out.trim(), '::error file=vigil/apps/shop.yaml,line=4,col=3::servr: no such app setting. Did you mean server?');
  writeFileSync(
    join(dir, 'vigil', 'apps', 'shop.yaml'),
    'kind: App\nname: shop\nconfig:\n  server: web-1\n  compose: "services: {}"\n---\nkind: Server\nname: web-1\n',
  );
  const ok = vigil(dir, 'validate');
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.match(ok.err, /1 file, 2 declared, no errors/);
  // other tools' files in the folder are none of it; one of ours with a mistake is
  const tools = join(dir, 'tools');
  mkdirSync(join(tools, 'chart'), { recursive: true });
  writeFileSync(join(tools, 'a.yaml'), 'kind: Workflow\nname: w\nconfig: { steps: [] }\n');
  writeFileSync(join(tools, 'chart/t.yaml'), 'apiVersion: v1\nkind: X {{- y }}\nmetadata:\n  {{- z }}\n');
  writeFileSync(join(tools, 'chart/u.yaml'), 'kind: {{ .Values.kind }}\n{{- if x }}\nname: y\n{{- end }}\n');
  writeFileSync(join(tools, 'chart/values.yaml'), '');
  assert.equal(vigil(dir, 'validate', 'tools').code, 0);
  writeFileSync(join(tools, 'b.yaml'), 'kind: Workflow\nname: x\ntags: [a\n');
  const mistake = vigil(dir, 'validate', 'tools');
  assert.equal(mistake.code, 1);
  assert.match(mistake.out, /b\.yaml:\d+:\d+ {2}This is not valid YAML/);
});

test('vigil plan: exit 0 for none, 2 for changes, 1 for errors; Markdown for the pull request; nothing applied', async () => {
  const s = await v.write('CreateBlueprint', { name: 'fmt-cli-sync', config: { file_contents: '' } });
  const dir = mkdtempSync(join(tmpdir(), 'fmt-cli-p-'));
  mkdirSync(join(dir, 'vigil', 'workflows'), { recursive: true });
  writeFileSync(join(dir, 'vigil', 'workflows', 'fmt-cli-a.yaml'), proc('fmt-cli-a', 5));
  const r = vigil(dir, 'plan', '--blueprint', 'fmt-cli-sync', '--markdown-file', join(dir, 'plan.md'));
  assert.equal(r.code, 2, r.out + r.err);
  assert.match(r.out, /^\+ Workflow fmt-cli-a {2}\(vigil\/workflows\/fmt-cli-a\.yaml:1\)$/m);
  const md = readFileSync(join(dir, 'plan.md'), 'utf8');
  assert.match(md, /^<!-- vigil-blueprint-plan -->\n### Vigil plan for the blueprint `fmt-cli-sync`: 1 change/);
  assert.equal(
    (await v.read('ListWorkflows')).find((x: any) => x.name === 'fmt-cli-a'),
    undefined,
    'plan applied something',
  );

  writeFileSync(join(dir, 'vigil', 'workflows', 'fmt-cli-a.yaml'), proc('fmt-cli-a', 5).replace('steps:', 'steps: oops'));
  const bad = vigil(dir, 'plan', 'vigil', '--blueprint', 'fmt-cli-sync', '--output', 'github');
  assert.equal(bad.code, 1, bad.out + bad.err);
  assert.match(bad.out, /^::error file=vigil\/workflows\/fmt-cli-a\.yaml,line=\d+,col=\d+::/m);

  // applied through a sync written in the app with the same text, then the plan has nothing left
  writeFileSync(join(dir, 'vigil', 'workflows', 'fmt-cli-a.yaml'), proc('fmt-cli-a', 5));
  await v.write('UpdateBlueprint', { blueprint: s.id, config: { file_contents: proc('fmt-cli-a', 5) } });
  const applied = vigil(dir, 'apply', '--blueprint', 'fmt-cli-sync');
  assert.equal(applied.code, 0, applied.out + applied.err);
  assert.ok((await v.read('ListWorkflows')).find((x: any) => x.name === 'fmt-cli-a'));
  const none = vigil(dir, 'plan', '--blueprint', 'fmt-cli-sync');
  assert.equal(none.code, 0, none.out + none.err);
  assert.match(none.out, /No changes: the blueprint fmt-cli-sync matches these files\./);
  assert.equal(vigil(dir, 'apply', '--blueprint', 'fmt-cli-sync', '--ref', 'main').code, 1, '--ref takes a commit');
});

test('vigil export --split writes a file per resource that validate reads back; vigil schema prints the schema', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmt-cli-e-'));
  const r = vigil(dir, 'export', '--split', 'out', '--masked');
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(dir, 'out', 'workflows', 'fmt-cli-a.yaml')));
  assert.match(
    readFileSync(join(dir, 'out', 'workflows', 'fmt-cli-a.yaml'), 'utf8'),
    /^# yaml-language-server: \$schema=http:\/\/127\.0\.0\.1:\d+\/schema\/vigil\.json\nkind: Workflow\nname: fmt-cli-a\n/,
  );
  const back = vigil(dir, 'validate', 'out');
  assert.equal(back.code, 0, back.out + back.err);
  const schema = JSON.parse(vigil(dir, 'schema').out);
  assert.equal(schema.title, 'Vigil blueprint file');
});

test("vigil export --split writes files that are this user's alone: an export holds values the key may read", () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmt-cli-m-'));
  const was = process.umask(0o022);
  try {
    const r = vigil(dir, 'export', '--split', 'out', '--masked');
    assert.equal(r.code, 0, r.err);
  } finally {
    process.umask(was);
  }
  const file = join(dir, 'out', 'workflows', 'fmt-cli-a.yaml');
  assert.equal(statSync(file).mode & 0o777, 0o600, 'an exported file is readable by others on this machine');
  assert.equal(statSync(join(dir, 'out', 'workflows')).mode & 0o077, 0, 'an exported folder is open to others on this machine');
});
