/**
 * The sync file reader and editor (sync-format.ts), without Core: every YAML type surprise of the design (§1.3) closed
 * against the schema, problems at file:line:col in plain words, the two shorthands, anchors and x- keys, declared-twice,
 * variables with scopes, and commit-back edits that keep comments and never touch an anchor.
 *
 *   node --test packages/shared/test/sync-format.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Document } from 'yaml';
import {
  editJsonDocument,
  editYamlDocument,
  editYamlDocuments,
  EditRefused,
  declaresIt,
  maybeMisnamed,
  namesIt,
  parseYamlDocs,
  problemText,
  readSyncFiles,
  removeYamlDocument,
  yamlDocument,
  yamlFile,
  type SyncFile,
} from '../src/sync-format.ts';
import { vigilSchema } from '../src/vigil-schema.ts';

const read = (contents: string, path = 'vigil/x.yaml', o = {}) => readSyncFiles([{ path, contents }], o);
const texts = (r: ReturnType<typeof readSyncFiles>) => r.problems.map((p) => problemText(p));

test('§1.3: a string field keeps its text as written; integer fields stay numbers', () => {
  const r = read(
    'kind: Build\nname: api\ndescription: 1.10\nconfig:\n  commit: 5e12345\n  branch: 0800\n  version: 1.10\n---\nkind: App\nname: s\nconfig:\n  commit: 1234567\n  verify_s: 0060\n  compose: "x"\n',
  );
  assert.deepEqual(texts(r), []);
  const [build, app] = r.resources;
  assert.equal(build.description, '1.10');
  assert.equal(build.config.commit, '5e12345');
  assert.equal(build.config.branch, '0800');
  assert.deepEqual(build.config.version, { major: 1, minor: 10, patch: 0 });
  assert.equal(app.config.commit, '1234567');
  assert.equal(app.config.verify_s, 60);
});

test('§1.3: booleans are only true or false; on, yes and True-as-text are refused by name', () => {
  for (const word of ['on', 'yes', 'no', 'off', '"true"']) {
    const r = read(`kind: Workflow\nname: p\nconfig:\n  schedules_enabled: ${word}\n`);
    assert.deepEqual(texts(r), [`vigil/x.yaml:4:22  schedules_enabled must be true or false, not ${word.replace(/"/g, '')}`]);
    assert.equal(r.resources.length, 0, 'a document with a value that does not read was kept');
  }
  assert.deepEqual(texts(read('kind: Workflow\nname: p\nconfig:\n  schedules_enabled: true\n')), []);
});

test('§1.3: a secret reference inside braces, and a value that starts with *, are named, with the fix', () => {
  // in a block map a reference is plain text; inside braces it ends the value, so it is said with its fix
  assert.equal(
    (
      read('kind: NotificationChannel\nname: a\nconfig:\n  endpoint:\n    type: Slack\n    params:\n      url: \${{ secrets.SLACK_OPS }}\n')
        .resources[0].config.endpoint as any
    ).params.url,
    '\${{ secrets.SLACK_OPS }}',
  );
  assert.deepEqual(
    texts(
      read('kind: NotificationChannel\nname: a\nconfig:\n  endpoint:\n    type: Slack\n    params: { url: \${{ secrets.SLACK_OPS }} }\n'),
    ),
    ['vigil/x.yaml:6:20  A secret reference inside braces or brackets must be in quotes: "\${{ secrets.SLACK_OPS }}"'],
  );
  assert.deepEqual(texts(read('kind: App\nname: s\nconfig:\n  untracked_services: *\n')), [
    'vigil/x.yaml:4:23  A value that starts with * refers to an anchor in YAML. Put it in quotes: untracked_services: "*"',
  ]);
  // in a list too: never dropped quietly
  assert.deepEqual(texts(read('kind: App\nname: s\nconfig:\n  untracked_services: [*.x.org]\n')), [
    'vigil/x.yaml:4:23  A value that starts with * refers to an anchor in YAML. Put it in quotes: untracked_services: "*.x.org"',
  ]);
  // quoted, and inside a block scalar, they are text
  const ok = read(
    'kind: NotificationChannel\nname: a\nconfig:\n  endpoint:\n    type: Slack\n    params: { url: "\${{ secrets.SLACK_OPS }}" }\n---\nkind: App\nname: s\nconfig:\n  environment: |\n    DB=\${{ secrets.DB_URL }}\n',
  );
  assert.deepEqual(texts(ok), []);
  assert.equal((ok.resources[0].config.endpoint as any).params.url, '\${{ secrets.SLACK_OPS }}');
  assert.equal(ok.resources[1].config.environment, 'DB=\${{ secrets.DB_URL }}\n');
});

test('§1.3: a duplicate key and a syntax error are passed on at their line; %YAML 1.1 is read as 1.2', () => {
  assert.deepEqual(texts(read('kind: App\nname: a\nname: b\n')), ['vigil/x.yaml:3:1  name is written twice in this map: keep one']);
  assert.match(texts(read('kind: App\nname: [a\n'))[0], /^vigil\/x\.yaml:\d+:\d+ {2}This is not valid YAML: /);
  const r = read('%YAML 1.1\n---\nkind: App\nname: s\ndescription: no\nconfig:\n  pull: false\n');
  assert.deepEqual(texts(r), []);
  assert.equal(r.resources[0].description, 'no', 'the Norway problem is back');
});

test('positions: schema problems at the value, unknown keys at the key with "did you mean", unknown kinds', () => {
  const r = read('# the shop\nkind: App\nname: shop\nconfig:\n  servr: web-1\n  verify_s: 9000\n', 'vigil/apps/shop.yaml', {
    unknownKeys: 'error',
  });
  assert.deepEqual(texts(r), [
    'vigil/apps/shop.yaml:5:3  servr: no such app setting. Did you mean server?',
    'vigil/apps/shop.yaml:6:13  verify_s must be at most 900, not 9000',
  ]);
  assert.equal(r.problems[0].level, 'error');
  assert.equal(read('kind: App\nname: s\nconfig:\n  servr: x\n').problems[0].level, 'warning', 'unknown keys are warnings unless asked');
  // Vigil's own key for a reference is not the file's word
  assert.deepEqual(texts(read('kind: App\nname: s\nconfig:\n  server_id: web-1\n')), [
    'vigil/x.yaml:4:3  server_id: no such app setting. Did you mean server?',
  ]);
  assert.deepEqual(texts(read('kind: Ap\nname: s\n')), ['vigil/x.yaml:1:7  Ap is not a kind. Did you mean App?']);
  assert.match(texts(read('name: s\n'))[0], /^vigil\/x\.yaml:1:1 {2}This document has no kind\./);
  // nested: a check's key
  assert.deepEqual(texts(read('kind: App\nname: s\nconfig:\n  checks:\n    - name: home\n      urll: x\n')), [
    'vigil/x.yaml:6:7  urll: no such app checks setting. Did you mean url?',
  ]);
});

test('references: to what the files declare or (in Core) what exists; the names there are, said', () => {
  const files: SyncFile[] = [
    { path: 'vigil/servers.yaml', contents: 'kind: Server\nname: web-1\n---\nkind: Server\nname: web-2\n' },
    { path: 'vigil/apps/shop.yaml', contents: 'kind: App\nname: shop\nconfig:\n  server: web-3\n' },
  ];
  const offline = readSyncFiles(files);
  assert.deepEqual(
    offline.problems.map((p) => [p.level, problemText(p)]),
    [['warning', 'vigil/apps/shop.yaml:4:11  There is no server named web-3. Servers: web-1, web-2']],
  );
  const core = readSyncFiles(files, { known: (t) => (t === 'Server' ? ['local'] : []) });
  assert.deepEqual(
    core.problems.map((p) => [p.level, problemText(p)]),
    [['error', 'vigil/apps/shop.yaml:4:11  There is no server named web-3. Servers: local, web-1, web-2']],
  );
  assert.deepEqual(texts(readSyncFiles([files[1]], { known: () => [] })), [
    'vigil/apps/shop.yaml:4:11  There is no server named web-3, and there are no servers yet',
  ]);
});

test('declared twice is an error naming both places; a walked file with no kind is someone else’s', () => {
  const r = readSyncFiles(
    [
      { path: 'vigil/apps/shop.yaml', contents: '# shop\nkind: App\nname: shop\n' },
      { path: 'vigil/legacy.yaml', contents: 'kind: Server\nname: x\n---\nkind: App\nname: shop\n' },
      { path: 'vigil/compose.yaml', contents: 'services:\n  web:\n    image: x\n' },
    ],
    { walked: (p) => p !== 'vigil/apps/shop.yaml' },
  );
  assert.deepEqual(texts(r), ['vigil/legacy.yaml:4:1  App shop is declared twice, the other is at vigil/apps/shop.yaml:2']);
  assert.deepEqual(
    r.files.map((f) => f.path),
    ['vigil/apps/shop.yaml', 'vigil/legacy.yaml'],
  );
  // named on purpose, a file with no kind is a problem
  assert.match(texts(read('services: {}\n', 'vigil.yaml'))[0], /has no kind/);
  assert.deepEqual(texts(read('\${{ secrets.app }}\nname = "x"\n', 'old.toml')), [
    'old.toml  Blueprints read YAML files (.yaml, .yml or .json). This one is not one',
  ]);
});

test('shorthands: image as its reference, environment as a map; anchors, merge keys and x- keys', () => {
  const r = read(
    'kind: App\nname: api\nx-common: &c\n  pull: false\n  environment: { LOG_LEVEL: info }\nconfig:\n  <<: *c\n  image: ghcr.io/acme/api:1.4.2\n  environment:\n    DATABASE_URL: "\${{ secrets.API_DB }}"\n    PORT: 8080\n    EMPTY:\n',
  );
  assert.deepEqual(texts(r), []);
  const c = r.resources[0].config as any;
  assert.equal(c.source, 'image', 'an app written as its image alone is an image app');
  assert.equal(c.service.image, 'ghcr.io/acme/api:1.4.2');
  assert.equal(c.image, undefined);
  assert.equal(c.environment, 'DATABASE_URL=\${{ secrets.API_DB }}\nPORT=8080\nEMPTY=\n', 'the document’s own key wins over the merge');
  assert.equal(c.pull, false);
  // a JSON file is one document
  const j = read('{ "kind": "Server", "name": "web-1", "config": { "region": "fra" } }\n', 'vigil/web-1.json');
  assert.equal(j.resources[0].config.region, 'fra');
});

test('secrets: a document per value; no value keeps the stored one; a secret unless it says plain; folders, environments, targets', () => {
  const r = read(
    'kind: Secret\nname: DB\n---\nkind: Secret\nname: LOG_LEVEL\nis_secret: false\nvalue: 0800\n---\nkind: Secret\nname: LOG_LEVEL\ntarget: server:web-2\nis_secret: false\nvalue: debug\n---\nkind: Secret\nname: STRIPE_KEY\npath: /shop/payments\nenv: production\n---\nkind: Secret\nname: X\ntarget: cluster:x\n---\nkind: Secret\nname: Y\nenv: staging\ntarget: server:a\n---\nkind: Secret\nname: 9BAD\n',
  );
  assert.deepEqual(
    r.secrets.map((x) => [x.name, x.path, x.env, x.target, x.value, x.is_secret, x.line]),
    [
      ['DB', '/', '', undefined, undefined, true, 1],
      ['LOG_LEVEL', '/', '', undefined, '0800', false, 4],
      ['LOG_LEVEL', '/', '', 'server:web-2', 'debug', false, 9],
      ['STRIPE_KEY', '/shop/payments', 'production', undefined, undefined, true, 15],
    ],
  );
  assert.deepEqual(
    r.problems.map((p) => p.code),
    ['err.sync.badScope', 'err.sync.envAndTarget', 'err.sync.invalid'],
  );
  // the same value twice is declared twice; another environment's is another value
  const twice = read(
    'kind: Secret\nname: A\nenv: staging\n---\nkind: Secret\nname: A\nenv: production\n---\nkind: Secret\nname: A\nenv: staging\n',
  );
  assert.deepEqual(texts(twice), ['vigil/x.yaml:9:1  Secret A (staging) is declared twice, the other is at vigil/x.yaml:1']);
});

test('roles: a Role document is read as the roles API reads it; a bad one is named', () => {
  const r = read(
    'kind: Role\nname: deployers\nconfig:\n  all: { App: { level: Operate, specific: [Logs] } }\n  capabilities: [audit.read]\n  bindings: { users: [ada] }\n',
  );
  assert.deepEqual(texts(r), []);
  assert.deepEqual(r.roles[0].role.config.bindings, { users: ['ada'], groups: [] });
  const bad = read('kind: Role\nname: x\nconfig:\n  capabilities: [everything]\n');
  assert.equal(bad.roles.length, 0);
  assert.match(texts(bad)[0], /^vigil\/x\.yaml:4:\d+ {2}/);
});

test('writing: block scalars for lines, short lists in a line, a reference quoted inside brackets, 1.10 quoted', () => {
  assert.equal(
    yamlDocument({
      config: {
        environment: 'A=1\nB=\${{ secrets.X }}\n',
        url: '\${{ secrets.SLACK }}',
        v: '1.10',
        tags: ['a', 'b'],
        hooks: ['\${{ secrets.A }}'],
      },
      name: 'x',
      kind: 'App',
    }),
    'kind: App\nname: x\nconfig:\n  environment: |\n    A=1\n    B=\${{ secrets.X }}\n  url: \${{ secrets.SLACK }}\n  v: "1.10"\n  tags: [a, b]\n  hooks: ["\${{ secrets.A }}"]\n',
  );
});

test('commit-back: a changed value is spliced in place; comments, quotes, flow maps and other documents stay', () => {
  const text =
    '# yaml-language-server: $schema=x\n# the shop\nkind: App\nname: shop   # its name\ntags: [production]\nconfig:\n  server: web-1   # moved soon\n  deploy_on: { push: [main] }\n  verify_s: 60\n  health_url: "http://localhost/health"\n---\n# another\nkind: Server\nname: web-1\n';
  const out = editYamlDocument(text, 0, {
    kind: 'App',
    name: 'shop',
    tags: ['production'],
    config: { server: 'web-2', deploy_on: { push: ['main'] }, verify_s: 90, health_url: 'http://localhost/ready' },
  });
  assert.equal(
    out,
    text
      .replace('server: web-1 ', 'server: web-2 ')
      .replace('verify_s: 60', 'verify_s: 90')
      .replace('"http://localhost/health"', '"http://localhost/ready"'),
  );
  // keys added after the map's last, removed with their lines, a list item edited in place
  const out2 = editYamlDocument(text, 0, {
    kind: 'App',
    name: 'shop',
    tags: ['production', 'eu'],
    config: { server: 'web-1', deploy_on: { push: ['main'] }, pull: false },
  });
  assert.match(
    out2,
    /^# yaml-language-server: \$schema=x\n# the shop\nkind: App\nname: shop {3}# its name\ntags: \[production, eu\]\nconfig:\n {2}server: web-1 {3}# moved soon\n {2}deploy_on: \{ push: \[main\] \}\n {2}pull: false\n---\n# another\n/,
  );
  const back = readSyncFiles([{ path: 'x.yaml', contents: out2 }]);
  assert.deepEqual(back.problems, []);
  assert.equal(back.resources[0].config.pull, false);
});

test('commit-back never edits an anchor: the document gets its own key; a merged key left out gets its default', () => {
  const text = 'kind: App\nname: shop\nx-base: &base { pull: false, branch: main }\nconfig:\n  <<: *base\n  repo: acme/shop\n';
  const out = editYamlDocument(
    text,
    0,
    { kind: 'App', name: 'shop', config: { branch: 'develop', repo: 'acme/shop' } },
    { config: { pull: true, branch: 'main' } },
  );
  assert.ok(out.includes('x-base: &base { pull: false, branch: main }'), out);
  const back = readSyncFiles([{ path: 'x.yaml', contents: out }]).resources[0].config;
  assert.equal(back.branch, 'develop');
  assert.equal(back.pull, true, 'the default the file left out came back through the anchor');
});

test('commit-back: a document removed keeps the others; the last one gone leaves nothing', () => {
  const text = '# two\nkind: Server\nname: a\n---\n# b goes\nkind: Server\nname: b\n';
  assert.equal(removeYamlDocument(text, 1), '# two\nkind: Server\nname: a\n');
  assert.equal(removeYamlDocument('kind: Server\nname: a\n', 0), null);
});

test('the schema: a kind picks its shape, configs are closed, words for hover', () => {
  const s = vigilSchema() as any;
  const then = (k: string) => s.allOf.find((x: any) => x.if.properties.kind.const === k).then;
  assert.deepEqual(s.properties.kind.enum.slice(-3), ['Secret', 'UserGroup', 'Role']);
  assert.equal(then('App').properties.config.additionalProperties, false);
  assert.ok(then('App').properties.config.properties.server);
  assert.equal(then('App').properties.config.properties.image.type, 'string');
  assert.equal(then('Build').properties.config.properties.version.type, 'string');
  assert.match(then('App').properties.config.properties.verify_s.description, /Verify/);
  assert.ok(then('Secret').properties.target);
  assert.ok(then('Role').properties.config.properties.bindings);
  assert.ok(!JSON.stringify(s).includes('"$ref"'));
});

const app = (config: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ kind: 'App', name: 'shop', ...more, config });
const configOf = (text: string, i = 0) => {
  const r = read(text);
  assert.deepEqual(texts(r), [], text);
  return r.resources[i]!.config as Record<string, any>;
};

test('writing: brackets in a text stay as they are; only lists of the document lose their padding', () => {
  const compose = 'services:\n  a:\n    command: [ "sh", "-c", "x" ]\n';
  const script = 'run: [ -f x ] && y\n- [ a ]\n';
  const text = yamlDocument(app({ compose, environment: script, links: ['a', 'b'], service: { image: 'x' } }));
  assert.match(text, /links: \[a, b\]/);
  assert.match(text, /service: \{ image: x \}/);
  assert.deepEqual([configOf(text).compose, configOf(text).environment], [compose, script]);
  // a text whose own blank lines end the document keeps them, with another document after it
  assert.equal(
    configOf(yamlFile([yamlDocument(app({ environment: 'A=1\n\n' })), yamlDocument(app({}, { name: 'b' }))])).environment,
    'A=1\n\n',
  );
});

test('writing and editing take as long as the text is long: 20,000 lines, and 3,000 documents in a file', () => {
  const t = Date.now();
  const compose = (n: number) =>
    `services:\n  a:\n    environment:\n${Array.from({ length: 20_000 }, (_, i) => `      x${i}: ${n}`).join('\n')}\n`;
  const text = yamlDocument(app({ compose: compose(1) }));
  assert.equal(configOf(editYamlDocument(text, 0, app({ compose: compose(2) }))).compose, compose(2));
  const doc = (i: number, ms: number) => ({
    kind: 'Workflow',
    name: `w${i}`,
    config: { steps: [{ call: 'Sleep', params: { duration_ms: ms } }] },
  });
  const many = yamlFile(Array.from({ length: 3000 }, (_, i) => yamlDocument(doc(i, 1))));
  const edited = editYamlDocuments(
    many,
    Array.from({ length: 3000 }, (_, index) => ({ index, want: doc(index, 2) })),
  );
  assert.equal(read(edited).resources.length, 3000);
  assert.ok(Date.now() - t < 10_000, `it took ${Date.now() - t} ms`);
});

test('commit-back: lines made one line, and two things added at one place, leave a file that reads as asked', () => {
  const file = 'kind: App\nname: shop\nconfig:\n  environment: |-\n    A=1\n    B=2\n  server: web-1\n---\nkind: App\nname: b\n';
  const one = editYamlDocument(file, 0, app({ environment: 'A=1', server: 'web-1' }));
  assert.deepEqual([configOf(one).environment, configOf(one).server_id], ['A=1', 'web-1']);
  const both = editYamlDocument(file, 0, app({ environment: 'A=1\nB=2', server: 'web-1', branch: 'dev' }, { description: 'The shop' }));
  assert.equal(configOf(both).branch, 'dev');
  assert.equal(read(both).resources[0]!.description, 'The shop');
  // a value that would read as something else is quoted
  for (const v of ['- a', '@here', '--- x', '1.10', 'a: b', 'x #y', '[a]']) {
    const r = read(editYamlDocument('kind: App\nname: shop\ndescription: old\n', 0, { kind: 'App', name: 'shop', description: v }));
    assert.deepEqual([texts(r), r.resources[0]!.description], [[], v]);
  }
});

test('commit-back: random texts in random edits always read back as asked, and leave the documents beside alone', () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const bits = [
    'a',
    ' ',
    '\n',
    '\n\n',
    '#',
    ' # c',
    ': ',
    '- ',
    '[ ',
    ' ]',
    '{ ',
    ' }',
    '"',
    "'",
    '${{ secrets.A }}',
    '*',
    '&',
    '!',
    '%',
    '@',
    '|',
    '>',
    'true',
    '1.10',
    '~',
    '\\',
    '\r\n',
    'ü',
    '\ufeff',
    '---',
    'K=v',
  ];
  const word = () => Array.from({ length: Math.floor(random() * 7) }, () => bits[Math.floor(random() * bits.length)]).join('');
  const make = (name: string) => {
    const all = { compose: word(), environment: word(), links: [word(), word()], service: { command: word() } };
    const config = Object.fromEntries(Object.entries(all).filter(() => random() < 0.7));
    return { kind: 'App', name, ...(random() < 0.5 ? { description: word() } : {}), config };
  };
  const seen = (text: string) =>
    read(text).resources.map((r) => [r.name, r.description, r.config.compose, r.config.environment, r.config.links, r.config.service]);
  for (let i = 0; i < 1500; i++) {
    const docs = ['x', 'y', 'z'].map(make);
    const text = yamlFile(docs.map((d) => yamlDocument(d)));
    const next = make('y');
    const edited = editYamlDocument(text, 1, next);
    assert.deepEqual(texts(read(edited)), [], `${text}\n=====\n${edited}`);
    assert.deepEqual(seen(edited), seen(yamlFile([docs[0]!, next, docs[2]!].map((d) => yamlDocument(d)))), `${text}\n=====\n${edited}`);
  }
});

test('an app that names no source is what it declares; one that does keeps its word', () => {
  const source = (config: string) => {
    const [r] = read(`kind: App\nname: s\nconfig: ${config}\n`).resources;
    return [r!.config.source, !!r!.source_inferred];
  };
  assert.deepEqual(source('{ repo: acme/shop }'), ['git', true]);
  assert.deepEqual(source('{ service: { image: nginx } }'), ['image', true]);
  assert.deepEqual(source('{ directory: /srv/x }'), ['host', true]);
  assert.deepEqual(source('{ compose: "services: {}" }'), ['vigil', true]);
  assert.deepEqual(source('{ image: nginx }'), ['image', false]);
  assert.deepEqual(source('{ source: vigil, repo: acme/shop }'), ['vigil', false]);
});

test('a name a run fills in is not looked up; one written out still is', () => {
  const steps = (ref: string) =>
    `kind: Workflow\nname: w\nconfig:\n  steps:\n    - { call: DeployApp, params: { app: "${ref}" } }\n    - steps:\n        - { repo: a/b, server: "${ref}" }\n`;
  const known = { known: () => ['web'] };
  for (const ref of ['${{ inputs.app }}', '${{ secrets.X }}', '${{ steps.X }}', 'pre-${{ inputs.app }}'])
    assert.deepEqual(texts(read(steps(ref), undefined, known)), [], ref);
  assert.equal(read(steps('nope'), undefined, known).problems.length, 2);
  // an app's own server is needed before anything runs
  assert.equal(read('kind: App\nname: a\nconfig: { server: "${{ inputs.s }}" }\n', undefined, known).problems.length, 1);
});

test('environment as a map gives each value whole, and Commit writes it back into the map', () => {
  const file =
    'kind: App\nname: shop\nconfig:\n  environment:\n    A: "abc #def"\n    B: \'"quoted"\'\n    C: "one\\ntwo"\n    D: true\n    E: pa$w\n';
  assert.equal(configOf(file).environment, 'A="abc #def"\nB="\\"quoted\\""\nC="one\\ntwo"\nD=true\nE=pa$w\n');
  const edited = editYamlDocument(file, 0, app({ environment: 'A="abc #xyz"\nB="\\"quoted\\""\nC="one\\ntwo"\nD=true\nE=pa$w\n' }));
  assert.equal(edited, file.replace('abc #def', 'abc #xyz'));
});

test('a file of a walked folder that does not read in full is told apart: ours with a mistake, or another tool’s', () => {
  const walked = (contents: string, unknownKeys: 'error' | 'warning' = 'warning') =>
    readSyncFiles([{ path: 'a.yaml', contents }], { walked: () => true, unknownKeys });
  const ours = [
    'kind: App\nname: two\ntags: [a\n',
    '<<<<<<< HEAD\nkind: App\n=======\n',
    'kind: App\nname: a\nname: a\n',
    '- kind: App\n  name: a\n  x: [\n',
    '{"name": "a", "kind": "App",, }',
  ];
  for (const text of ours) {
    assert.equal(walked(text).unread[0]?.ours, true, text);
    // checked by itself, that is an error; in Core the other files still apply
    assert.equal(walked(text, 'error').problems[0]?.level, 'error', text);
    assert.deepEqual(walked(text).problems, [], text);
  }
  const theirs = [
    'apiVersion: v1\nkind: Secret\nmetadata:\n  {{- y }}\n',
    'apiVersion: v1\nkind: X {{- y }}\nmetadata: {}\n',
    'apiVersion: v1\nkind: Secret\nmetadata: { name: x }\n',
    '{{- if .Values.on }}\nkind: Role\n{{- end }}\n',
    'kind: {{ .Values.kind }}\n{{- if x }}\nname: y\n{{- end }}\n',
    'subjects:\n  - kind: Server\n    name: {{ x }}\n  {{- y }}\n',
    '- hosts: all\n  tasks:\n   - role: x\n  kind: Server\n bad\n',
    'services:\n  a: {}\n  a: {}\n',
    'name: shop\nservices: {}\n',
    '{ // c\n "strict": true, "a": [1 }',
    ' \n',
  ];
  for (const text of theirs) {
    const r = walked(text, 'error');
    assert.deepEqual([r.problems, r.unread.some((u) => u.ours)], [[], false], text);
  }
  assert.ok(namesIt('- name: "shop"\n', 'shop') && namesIt('image: x/shop:1', 'shop') && namesIt('s\0h\0o\0p\0', 'shop'));
  assert.ok(!namesIt('shop-db shop.yaml my.shop workshop shop_1', 'shop'));
  const doc = 'kind: App\nname: shop\n';
  assert.ok(declaresIt(doc, 'shop') && declaresIt(`${doc}x: [\n`, 'shop'));
  assert.ok(
    !declaresIt(doc, 'App') &&
      !declaresIt('The shop: a: b\n', 'shop') &&
      !declaresIt('apiVersion: v1\nkind: Secret\nmetadata: { name: shop }\n', 'shop'),
  );
  for (const n of ['a.yaml.bak', 'a.yamll', 'a.txt', 'a.yml.j2']) assert.ok(maybeMisnamed(n), n);
  for (const n of ['a.yaml', 'README', 'id_rsa', 'a.py', 'a.bak']) assert.ok(!maybeMisnamed(n), n);
});

test('commit-back: what cannot be edited in place is written whole, and what cannot be written at all is refused', () => {
  // to YAML 5 is a number: where the schema has no say (a step's own params) the text "5" is written as text
  const file =
    '# ours\nkind: Workflow\nname: w\nconfig:\n  steps:\n    - call: Sleep\n      params: { x: 5 } # five\n---\n# b\nkind: Server\nname: b\n';
  const want = { kind: 'Workflow', name: 'w', config: { steps: [{ call: 'Sleep', params: { x: '5' } }] } };
  const out = editYamlDocument(file, 0, want);
  assert.equal(out, `# ours\n${yamlDocument(want)}---\n# b\nkind: Server\nname: b\n`);
  // a value its own reader refuses
  assert.throws(() => editYamlDocument(file, 0, { ...want, template: 'yes' }), EditRefused);
});

test('commit-back: random edits of steps, maps and lists in files people wrote read back exactly as asked', () => {
  let seed = 11;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: T[]) => xs[Math.floor(random() * xs.length)]!;
  // prettier-ignore
  const words = ['a', 'release/*', '1.10', '007', '', 'true', 'null', '~', '- x', '# c', 'a # b', 'a: b', 'x:', '@h', '*st', '&an', '%d', 'a,b', '[x]', '{y}', '"q"', "it's", ' lead', 'trail ', 'l1\nl2', 'l1\nl2\n', '\n', '  i\nj', '---', '--- a', '${{ secrets.A }}', '-1', '.5', '-', '?', '| x', '<<', '1e5', 'no', '[ -f x ]\nq', 'a\n---\nb', 'x'.repeat(80)];
  const list = <T>(f: () => T) => Array.from({ length: 1 + Math.floor(random() * 3) }, f);
  type O = Record<string, unknown>;
  const step = (): O => {
    const o: O = {};
    if (random() < 0.6) o.name = pick(words);
    if (random() < 0.4) o.enabled = random() < 0.5;
    if (random() < 0.4) o.params = { app: pick(words), n: 3 };
    if (random() < 0.4) o.targets = list(() => pick(words));
    return { ...o, call: 'Sleep' };
  };
  const make: Record<string, () => unknown> = {
    s: () => pick(words),
    n: () => Math.floor(random() * 99),
    links: () => list(() => pick(words)),
    m: () => ({ x: pick(words), z: list(() => pick(words)) }),
    steps: () => list(step),
  };
  const config = () => Object.fromEntries(Object.entries(make).flatMap(([k, f]) => (random() < 0.6 ? [[k, f()]] : [])));
  const change = (c: O): O => {
    const out = structuredClone(c);
    for (const k of Object.keys(make)) {
      const r = random();
      if (r < 0.15) delete out[k];
      else if (r < 0.3) out[k] = make[k]!();
      else if (k === 'steps' && out.steps && r < 0.8)
        out.steps = (out.steps as O[]).map((s) => {
          const next = { ...s, ...(random() < 0.5 ? step() : {}) };
          for (const x of ['name', 'enabled', 'params']) if (random() < 0.3) delete next[x];
          return next;
        });
    }
    return out;
  };
  const values = (text: string) =>
    parseYamlDocs(text).docs.map((d) => {
      assert.deepEqual(d.errors, [], text);
      return d.toJS() as O;
    });
  for (let i = 0; i < 500; i++) {
    const docs = ['x', 'y', 'z'].map((name) => ({ kind: 'Workflow', name, config: config() }));
    // as another tool, or a person, lays the same out: blocks where Vigil writes a line
    const text = docs
      .map((d) => new Document(d).toString({ indentSeq: random() < 0.5, lineWidth: 0, blockQuote: 'literal' }))
      .join('---\n');
    assert.deepEqual(values(text), docs);
    const next = docs.map((d) => ({ ...d, config: change(d.config) }));
    const out = editYamlDocuments(
      text,
      next.map((want, index) => ({ index, want })).filter((e) => e.index),
    );
    const said = values(out).map((d) => ({ ...d, config: d.config ?? {} }));
    assert.deepEqual(said, [docs[0], next[1], next[2]], `${text}\n=====\n${out}`);
  }
});

test('commit-back: a .json file stays JSON, its keys in their order and its indentation kept', () => {
  const file = '{\n    "name": "shop",\n    "kind": "App",\n    "config": { "server": "web-1", "links": ["http://a"] }\n}\n';
  const want = app({ server: 'web-1', links: ['http://a', 'http://b'], compose: 'services:\n  a: {}\n' });
  const out = editJsonDocument(file, { index: 0, want });
  assert.deepEqual(JSON.parse(out), want);
  assert.match(out, /^\{\n {4}"name": "shop",\n {4}"kind": "App",\n/);
  assert.equal(editJsonDocument(out, { index: 0, want }), out);
  // as YAML edits it, it would not be
  assert.throws(() => JSON.parse(editYamlDocument(file, 0, want)));
  // a byte order mark, one line, a comma JSON does not have, a default written out
  const one = '\ufeff{"kind":"App","name":"shop","config":{"server":"web-1"}}';
  const add = { index: 0, want: app({ server: 'web-1', links: ['x'] }) };
  assert.equal(editJsonDocument(one, add), '\ufeff{"kind":"App","name":"shop","config":{"server":"web-1","links":["x"]}}');
  assert.deepEqual(JSON.parse(editJsonDocument('{\n  "kind": "App",\n  "name": "shop",\n}\n', add)), add.want);
  const bare = '{"kind":"App","name":"shop","config":{"links":[]}}';
  assert.equal(editJsonDocument(bare, { index: 0, want: { kind: 'App', name: 'shop' }, defaults: { config: { links: [] } } }), bare);
});
