/**
 * A secret's value reaches the container exactly, wherever a compose file or an env file names it, or it is refused by
 * name: every value here in every place, read back by the real `docker compose config` (no daemon, no network).
 *
 *   node --test packages/shared/test/secrets-in-compose.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { interpolateForCompose } from '../src/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'vigil-secrets-in-compose-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const VALUES = [
  ...[
    'pass #word',
    '0123',
    '1.10',
    'yes',
    'true',
    'True',
    '1e3',
    'null',
    'NULL',
    '0x1F',
    '~',
    'a: b',
    '@x',
    'x:',
    '12:30:45',
    '00123456789',
  ],
  ...[
    '1_000',
    '123456789012345678901234',
    '*abc',
    '!foo',
    '%x',
    '{a}',
    '[1]',
    '1234567',
    '-',
    '- a',
    '2024-01-01',
    '#start',
    '.inf',
    '.nan',
  ],
  ...[
    "it's",
    "'quoted'",
    '"double"',
    `it's "both"`,
    "''",
    'a""b',
    'back\\slash',
    'ends\\',
    'ends\\\\',
    "it's\\",
    '\\n',
    '\\x41',
    '\\0134',
    '\\"',
    '\\$',
  ],
  ...[
    ' leads',
    'trails ',
    ' both ',
    '\ttab\t',
    'a\tb',
    'a\t#b',
    'a\t: b',
    'a,b',
    'a]b',
    'a}b',
    '}{',
    '&anchor',
    '|',
    '>',
    '|-',
    '? a',
    ': a',
    ':',
    '<<',
    '=',
  ],
  ...[
    '$',
    '$$',
    'a$b',
    'a$$b',
    '${HOME}',
    '$HOME',
    '${X:-y}',
    'end$',
    '$(id)',
    '`id`',
    '%{x}',
    '---',
    '...',
    '--- a',
    '0',
    '-1',
    '-0',
    '0.5',
    '1.5',
    '3.0',
  ],
  ...[
    '0.00001',
    '1234567890.5',
    '123456.7891',
    'false',
    'off',
    'plain',
    'p@ss,w0rd!',
    'http://u:p@h:1/x?a=b#c',
    'é',
    'ünï #c',
    '漢字: x',
    '🙂',
    '\u00a0x\u00a0',
  ],
  ...[
    'a\u0085b',
    'a\u2028b',
    '\u0085',
    'bell\u0007',
    '\u007f',
    '\ufeffx',
    '0b11',
    '0o17',
    '+1',
    '.5',
    '5.',
    'export A=b',
    'A=b',
    'KEY',
    '!!int 3',
  ],
];
// and made ones, the same at every run
let seed = 20261222;
const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const PIECES = [
  'a',
  'B',
  '7',
  '0',
  ' ',
  '  ',
  '#',
  ':',
  '$',
  '{',
  '}',
  "'",
  '"',
  '\\',
  ',',
  '[',
  ']',
  '-',
  '=',
  '\t',
  '!',
  '&',
  '*',
  '%',
  '@',
  '`',
  '|',
  '>',
  '?',
  '.',
  'é',
  '\u0085',
];
for (let i = 0; i < 60; i++) VALUES.push(Array.from({ length: 1 + rnd(8) }, () => PIECES[rnd(PIECES.length)]).join(''));

const R = '${{ secrets.S }}';
const K = "${{ secrets['/a/b/S'] }}";
const vars = (value: string, is_secret = true) =>
  new Map([
    ['S', { value, is_secret }],
    ['/a/b/S', { value, is_secret }],
    ['P', { value: 'plain', is_secret: false }],
  ]);

/** a place in a compose file: its YAML under the service, where compose has it, what is wanted there; `may` refuse */
type Place = { yaml: string; at: (svc: any) => unknown; want: (v: string) => string; may?: boolean };
const env = (n: string) => (svc: any) => svc.environment[n];
const label = (n: string) => (svc: any) => svc.labels[n];
const same = (v: string) => v;
const PLACES: Record<string, Place[]> = {
  environment: [
    { yaml: `A1: ${R}`, at: env('A1'), want: same },
    { yaml: `A2:   ${K}   # why`, at: env('A2'), want: same },
    { yaml: `A3: '${R}'`, at: env('A3'), want: same },
    { yaml: `D1: 'it''s \\ "${R}'`, at: env('D1'), want: (v) => `it's \\ "${v}` },
    { yaml: `A4: "${K}"`, at: env('A4'), want: same },
    { yaml: `A5: postgres://u:${R}@db/x`, at: env('A5'), want: (v) => `postgres://u:${v}@db/x` },
    { yaml: `A6: ${R}${K}`, at: env('A6'), want: (v) => v + v },
    { yaml: `A7: 'it''s ${R} here'`, at: env('A7'), want: (v) => `it's ${v} here` },
    { yaml: `A8: "a\\t${R}\\"z"`, at: env('A8'), want: (v) => `a\t${v}"z` },
    { yaml: `A9: x ${R}`, at: env('A9'), want: (v) => `x ${v}` },
    { yaml: `B1: ${R} \${{ secrets.P }} y`, at: env('B1'), want: (v) => `${v} plain y` },
    { yaml: `B2: 0${R}`, at: env('B2'), want: (v) => `0${v}` },
    { yaml: `B3: |\n  first\n  k: ${R}\n  # ${R}`, at: env('B3'), want: (v) => `first\nk: ${v}\n# ${v}\n`, may: true },
    { yaml: `B4: |-\n  ${R}`, at: env('B4'), want: same, may: true },
    { yaml: `B5: >-\n  one\n  two ${R} three`, at: env('B5'), want: (v) => `one two ${v} three`, may: true },
    { yaml: `B6: "one\n  ${R}\n  two"`, at: env('B6'), want: (v) => `one ${v} two` },
    { yaml: `B7: 'one\n  ${R}\n  two'`, at: env('B7'), want: (v) => `one ${v} two` },
    { yaml: `B8: one\n  two ${R}\n  three`, at: env('B8'), want: (v) => `one two ${v} three`, may: true },
    { yaml: `B9: !!str ${R}`, at: env('B9'), want: same },
    { yaml: `C1: &c1 ${R}\nC2: *c1`, at: env('C2'), want: same },
    { yaml: `"C3": ${R}`, at: env('C3'), want: same },
    { yaml: `C4: "\${NOPE:-${R}}"`, at: env('C4'), want: same, may: true },
    { yaml: `C8: "\${NOPE:-a\${NOPE:-${R}}b}"`, at: env('C8'), want: (v) => `a${v}b`, may: true },
    { yaml: `C9: "x\${NOPE:-${R}}\${NOPE:-z}"`, at: env('C9'), want: (v) => `x${v}z`, may: true },
    { yaml: `C5: \${NOPE:-x}${R}`, at: env('C5'), want: (v) => `x${v}` },
    { yaml: `C6: $\${{ secrets.S }}`, at: env('C6'), want: () => '${{ secrets.S }}' },
    { yaml: `# note: ${R}\nC7: after`, at: env('C7'), want: () => 'after', may: true },
  ],
  labels: [
    { yaml: `- a1=${R}`, at: label('a1'), want: same },
    { yaml: `- "a2=${R}"`, at: label('a2'), want: same },
    { yaml: `- 'a3=${K}'`, at: label('a3'), want: same },
    { yaml: `-   a4=x ${R} y # why`, at: label('a4'), want: (v) => `x ${v} y` },
  ],
  command: [
    { yaml: `- ${R}`, at: (s) => s.command[0], want: same },
    { yaml: `- |-\n  echo ${R}`, at: (s) => s.command[1], want: (v) => `echo ${v}`, may: true },
    { yaml: `- "${R}"`, at: (s) => s.command[2], want: same },
  ],
};
const FLOW: Place[] = [
  { yaml: `[a, ${R}, "${R}", '${R}', b${R}]`, at: (s) => s.command.join('\u0001'), want: (v) => ['a', v, v, v, `b${v}`].join('\u0001') },
  { yaml: `[\n  sh, -c,\n  ${R},\n  last]`, at: (s) => s.command.join('\u0001'), want: (v) => ['sh', '-c', v, 'last'].join('\u0001') },
];

/** a command written as one string: compose splits it into words itself */
const words = (s: any) => s.command;
const STRINGS: Place[] = [
  { yaml: `"${R}"`, at: words, want: ((v: string) => [v]) as never },
  { yaml: `'run "${R}" ''x ${K}'' last'`, at: words, want: ((v: string) => ['run', v, `x ${v}`, 'last']) as never },
  { yaml: `"run \\"${R}\\" 'x ${K}' last"`, at: words, want: ((v: string) => ['run', v, `x ${v}`, 'last']) as never },
  { yaml: `run "it is ${R}" last`, at: words, want: ((v: string) => ['run', `it is ${v}`, 'last']) as never },
  { yaml: `run --x=${R} last`, at: words, want: ((v: string) => ['run', `--x=${v}`, 'last']) as never },
];
/** outside quotes a value with spaces is several words, as it always was */
const BARE = [`"${R}"`, `run --x=${R} last`];
const SPACE = /[ \t]/;

const KEYS: Place[] = [{ yaml: `k${R}: ${R}`, at: (s) => Object.entries(s.labels)[0], want: ((v: string) => [`k${v}`, v]) as never }];

const indent = (t: string, n: number) => t.replace(/^(?=.)/gm, ' '.repeat(n));
const read = (yaml: string) => {
  writeFileSync(join(dir, 'compose.yaml'), yaml);
  const { NOPE: _, ...env } = process.env;
  const out = execFileSync('docker', ['compose', '-p', 'x', '-f', 'compose.yaml', 'config', '--format', 'json'], {
    cwd: dir,
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // `config` writes a `$` as `$$`, in keys too
  return JSON.parse(out.replaceAll('$$', '$')).services;
};
const refusal = (f: () => string, v: string, may: boolean | undefined, where: string): string | undefined => {
  try {
    return f();
  } catch (e) {
    const m = (e as Error).message;
    assert.ok(may, `${where} with ${JSON.stringify(v)} is refused: ${m}`);
    assert.match(m, /\$\{\{ secrets(?:\.S|\['\/a\/b\/S'\]) \}\}/, where);
    if (v.length > 5) assert.ok(!m.includes(v), `${where}: the refusal holds the value`);
    return undefined;
  }
};

test('a secret in a compose file is read back exactly, in every place, or refused by name', { timeout: 300_000 }, () => {
  let refused = 0;
  for (const v of VALUES) {
    const wanted: { where: string; svc: string; place: Place }[] = [];
    // each place filled in on its own, in a file whose rest is there too
    let yaml = 'services:\n';
    const service = (name: string, field: string, places: Place[], sep: string) => {
      const kept = places.filter((p) => {
        const body = `services:\n  ${name}:\n    ${field}:${sep}${indent(p.yaml, 6)}\n    image: x\n`;
        const ok = refusal(() => interpolateForCompose(body, vars(v), 'compose').text, v, p.may, p.yaml) !== undefined;
        if (!ok) refused++;
        return ok;
      });
      if (!kept.length) return;
      // `$` in a list's places stays at the index they name
      if (field === 'command' && kept.length !== places.length) kept.length = 1;
      yaml += `  ${name}:\n    ${field}:${sep}${kept.map((p) => indent(p.yaml, 6)).join('\n')}\n    image: x\n`;
      for (const place of kept) wanted.push({ where: place.yaml, svc: name, place });
    };
    for (const [field, places] of Object.entries(PLACES)) service(field, field, places, '\n');
    FLOW.forEach((p, i) => service(`flow${i}`, 'command', [p], '\n'));
    service('keys', 'labels', KEYS, '\n');
    STRINGS.forEach((p, i) => {
      if (BARE.includes(p.yaml) && (SPACE.test(v) || !v)) return;
      service(`string${i}`, 'command', [p], ' ');
    });
    const filled = interpolateForCompose(yaml, vars(v), 'compose');
    let services: any;
    try {
      services = read(filled.text);
    } catch (e) {
      assert.fail(`${JSON.stringify(v)}: compose does not read the file: ${(e as { stderr?: string }).stderr}\n${filled.text}`);
    }
    for (const { where, svc, place } of wanted)
      assert.deepEqual(place.at(services[svc]), place.want(v), `${JSON.stringify(v)} in ${JSON.stringify(where)}\n${filled.text}`);
    assert.deepEqual(filled.secrets, [v], 'what is hidden is the value as it was set');
  }
  // refused where nothing else is possible, not by habit
  assert.ok(refused < VALUES.length * 3, `${refused} refusals`);
});

/** a line of an env file, as `Place` */
const LINES: Place[] = [
  { yaml: `A1=${R}`, at: env('A1'), want: same },
  { yaml: `export A2: ${K}  `, at: env('A2'), want: same },
  { yaml: `A3='${R}'`, at: env('A3'), want: same, may: true },
  { yaml: `A4="${K}"`, at: env('A4'), want: same },
  { yaml: `A5=postgres://u:${R}@db`, at: env('A5'), want: (v) => `postgres://u:${v}@db`, may: true },
  { yaml: `A6="x \\"y\\" ${R} \\\\"`, at: env('A6'), want: (v) => `x "y" ${v} \\` },
  { yaml: `A7=${R} # why`, at: env('A7'), want: same, may: true },
  { yaml: `A8="${R}" # why`, at: env('A8'), want: same, may: true },
  { yaml: `A9=${R}${K}`, at: env('A9'), want: (v) => v + v, may: true },
  { yaml: `B1='x ${R}' `, at: env('B1'), want: (v) => `x ${v}`, may: true },
  { yaml: `B2="${R}${K}"`, at: env('B2'), want: (v) => v + v },
  { yaml: `B3="\${NOPE:-${R}}"`, at: env('B3'), want: same, may: true },
  { yaml: `B4=a ${R} b`, at: env('B4'), want: (v) => `a ${v} b`, may: true },
  { yaml: `B5=${R}\r`, at: env('B5'), want: same },
  { yaml: `2FA_KEY=${R}`, at: env('2FA_KEY'), want: same },
  { yaml: `KEYS[0]=${R}`, at: env('KEYS[0]'), want: same },
  { yaml: `Größe=${R}`, at: env('Größe'), want: same },
  { yaml: `2FA_URL=x-${R}`, at: env('2FA_URL'), want: (v) => `x-${v}`, may: true },
  { yaml: 'B6=after', at: env('B6'), want: () => 'after' },
];

test('a secret in an env file is read back exactly, or refused by name with a way to write it that works', { timeout: 300_000 }, () => {
  for (const v of VALUES) {
    const kept = LINES.filter((p) => {
      const ok = refusal(() => interpolateForCompose(p.yaml, vars(v), 'env').text, v, p.may, p.yaml) !== undefined;
      // what the refusal says to do is done, and is not refused again
      if (!ok && !p.yaml.includes('NOPE')) interpolateForCompose(`KEY="${R}"`, vars(v), 'env');
      return ok;
    });
    // (some editors begin a file with a byte order mark)
    const filled = interpolateForCompose(`\ufeff${kept.map((p) => p.yaml).join('\n')}`, vars(v), 'env');
    writeFileSync(join(dir, 'secrets.env'), filled.text);
    let svc: any;
    try {
      svc = read('services:\n  a:\n    image: x\n    env_file: [secrets.env]\n').a;
    } catch (e) {
      assert.fail(`${JSON.stringify(v)}: compose does not read the file: ${(e as { stderr?: string }).stderr}\n${filled.text}`);
    }
    for (const p of kept) assert.equal(p.at(svc), p.want(v), `${JSON.stringify(v)} in ${JSON.stringify(p.yaml)}\n${filled.text}`);
    assert.deepEqual(filled.secrets, [v]);
  }
});

test('a secret with spaces stays several words of a command outside quotes; one compose would cut there is refused', () => {
  const fill = (v: string) => interpolateForCompose(`services:\n  a:\n    image: x\n    command: run ${R} last\n`, vars(v), 'compose').text;
  assert.deepEqual(read(fill('--a --b=1')).a.command, ['run', '--a', '--b=1', 'last']);
  assert.throws(() => fill('a b; c'), /\$\{\{ secrets\.S \}\} contains a space and .*in double quotes/s);
  // a variable of that name is no command
  const env = interpolateForCompose(
    `services:\n  a:\n    image: x\n    environment:\n      command: ${R}\n`,
    vars('a b; "c"'),
    'compose',
  ).text;
  assert.equal(read(env).a.environment.command, 'a b; "c"');
});

test('what compose reads right already stays as it was written, and a number stays one', () => {
  const fill = (t: string, v: string, secret = true) => interpolateForCompose(t, vars(v, secret), 'compose').text;
  for (const v of ['plain', 'pa$$word1'.slice(0, 2), 'http://u:p@h/x', 'nginx:1.27', 'sha256:0a', 'two words'])
    for (const t of [`a: ${R}`, `- ${R}`, `a: "${R}"`, `a: x-${R} # c`, `a: |\n  ${R}\n`]) assert.equal(fill(t, v), t.replace(R, v));
  assert.equal(fill(`deploy:\n  replicas: ${R}\n`, '3'), 'deploy:\n  replicas: 3\n');
  assert.equal(fill(`privileged: ${R}`, 'true'), 'privileged: true');
  // a variable and a label are text: a swarm refuses a bare `true` there, and a quoted one everywhere else
  assert.equal(
    fill(`services:\n  a:\n    init: ${R}\n    environment:\n      A: ${R}\n    labels: { b: ${R} }\n`, 'true'),
    `services:\n  a:\n    init: true\n    environment:\n      A: 'true'\n    labels: { b: 'true' }\n`,
  );
  // a plain value is the text's own
  assert.equal(fill(`a: ${R}`, '[1, 2] # c', false), 'a: [1, 2] # c');
  // a name nothing here knows stays, whatever is put around it
  assert.equal(fill(`a: ${R} \${{ secrets['/x/NOPE'] }}`, 'a: b'), "a: 'a: b ${{ secrets['/x/NOPE'] }}'");
});

const filled = (t: string, v: string) => interpolateForCompose(t, vars(v), 'compose').text;
const service = (body: string) => `services:\n  a:\n    image: x\n${indent(body, 4)}\n`;

test('a secret that is several words of a command, with the quotes of a command, is them', () => {
  const words: [string, string[]][] = [
    ['sh -c "echo hi; ls"', ['sh', '-c', 'echo hi; ls']],
    ['run --x "a b"', ['run', '--x', 'a b']],
    ['run a#b #c', ['run', 'a#b', '#c']],
    ['run `b c` $(d e)', ['run', '`b c`', '$(d e)']],
    ["run 'it''s' a\\ b", ['run', 'its', 'a b']],
  ];
  for (const [v, want] of words) {
    assert.deepEqual(read(filled(service(`command: ${R}`), v)).a.command, want, v);
    assert.deepEqual(read(filled(service(`command: "x ${R}" # c`), v)).a.command, ['x', ...want], v);
  }
  for (const v of ['a b; c', 'run "a', 'C:\\dir x', 'a (b)', 'a `b', 'a b\\', 'a > b'])
    assert.throws(
      () => filled(service(`command: ${R}`), v),
      /one argument, put .* in double quotes .*several, give each a secret of its own/s,
      v,
    );
});

test('a swarm reads a word that begins with # as compose does', () => {
  writeFileSync(join(dir, 'stack.yaml'), filled(service(`command: "run ${R} last"`), 'a#b #c'));
  const out = execFileSync('docker', ['stack', 'config', '-c', 'stack.yaml'], { cwd: dir, encoding: 'utf8' });
  assert.match(out, /- run\n\s+- a#b\n\s+- '#c'\n\s+- last\n/);
});

test('a secret that is a whole list or map is one where compose takes it, and text anywhere else', () => {
  const at: [string, string, (s: any) => unknown, unknown][] = [
    ['healthcheck:\n  test: @', '["CMD", "true"]', (s) => s.healthcheck.test, ['CMD', 'true']],
    ['environment: @', '{A: b, "C": "$d # e"}', (s) => s.environment, { A: 'b', C: '$d # e' }],
    ['environment: @', "['A=it''s, ]']", (s) => s.environment, { A: "it's, ]" }],
    ['command: @', '["sleep", "3600"]', (s) => s.command, ['sleep', '3600']],
    ['entrypoint: @', '[a]', (s) => s.entrypoint, ['a']],
    ['dns: @', '["1.1.1.1"]', (s) => s.dns, ['1.1.1.1']],
    ['ports: @', '["80:80"]', (s) => s.ports[0].published, '80'],
    ['ports:\n- @', '{target: 80, published: 81}', (s) => s.ports[0].published, '81'],
    ['networks:\n  default:\n    aliases: @', '[q]', (s) => s.networks.default.aliases, ['q']],
    // text: a variable, a label, an item, what is no whole list, and a map where a command stands
    ['environment:\n  A: @', '[a]', (s) => s.environment.A, '[a]'],
    ['labels: { b: @ }', '{a: b}', (s) => s.labels.b, '{a: b}'],
    ['command: [x, @]', '[a]', (s) => s.command, ['x', '[a]']],
    ['command: @', '[a][b]', (s) => s.command, ['[a][b]']],
    ['command: @', '{a}', (s) => s.command, ['{a}']],
    ['command: x@', '[a]', (s) => s.command, ['x[a]']],
  ];
  for (const [yaml, v, get, want] of at) assert.deepEqual(get(read(filled(service(yaml.replaceAll('@', R)), v)).a), want, `${yaml} ${v}`);
  assert.deepEqual(read(filled(`x-e: &e ${R}\n${service('environment: *e')}`, '{A: b}')).a.environment, { A: 'b' });
});

test('a command a service takes through an anchor is one, wherever it is written', () => {
  const body = `command: run --pw=${R} last`;
  const files = [
    `x-c: &c\n  ${body}\n${service('<<: *c')}`,
    `x-c: &c { ${body} }\n${service('<<: [*c]')}`,
    `x-all:\n  one: &c\n    ${body}\n  two: &d\n    <<: *c\n${service('<<:\n  - *d')}`,
    `x-c: &c run --pw=${R} last\n${service('command: *c')}`,
    `x-c: &c >\n  run --pw=${R}\n  last\n${service('command: *c')}`,
    `x-c:\n- &c run --pw=${R} last\n${service('command: *c')}`,
    `\ufeff${service(body)}`,
  ];
  for (const v of ['a;b', "it's", 'back\\s', 'a"b"c', '$x&y'])
    for (const f of files) assert.deepEqual(read(filled(f, v)).a.command, ['run', `--pw=${v}`, 'last'], `${v}\n${filled(f, v)}`);
  // variables of these names, taken the same way, are none
  const env = `x-e: &e\n  command: ${R}\n${service('environment:\n  <<: *e')}`;
  assert.equal(read(filled(env, 'a;b "c"')).a.environment.command, 'a;b "c"');
  // both at once have no one spelling, unless the value needs none
  const both = `x-c: &c ${R}\n${service('command: *c\nenvironment: { A: *c }')}`;
  assert.throws(() => filled(both, 'a;b'), /\$\{\{ secrets\.S \}\} contains .* through an anchor/s);
  assert.equal(read(filled(both, 'ab')).a.environment.A, 'ab');
});

test('inside a variable of compose, and in a text of several lines, a value is refused only where compose misreads it', () => {
  const a = (t: string, v: string, kind: 'compose' | 'env') => {
    const text = interpolateForCompose(t, vars(v), kind).text;
    if (kind === 'compose') return read(text).a.environment.A;
    writeFileSync(join(dir, 'v.env'), text);
    return read('services:\n  a:\n    image: x\n    env_file: [v.env]\n').a.environment.A;
  };
  for (const v of ['$x', '${y}', '{a}', '{a}{b}', '$', '$$', 'a{b$c}d', '}', '{{a}}', '{}', '{', '${']) {
    assert.equal(a(service(`environment:\n  A: "p\${NOPE:-${R}}q"`), v, 'compose'), `p${v}q`);
    assert.equal(a(`A=p\${NOPE:-${R}}q`, v, 'env'), `p${v}q`);
  }
  for (const v of ['}{', 'a}b{c'])
    for (const kind of ['compose', 'env'] as const)
      assert.throws(
        () => a(kind === 'env' ? `A=\${NOPE:-${R}}` : service(`environment:\n  A: \${NOPE:-${R}}`), v, kind),
        /contains a brace/,
      );
  for (const v of [' x', 'x ', '#x', '\t#x', 'a #b']) assert.equal(a(`A="{\n k: ${R}\n}"\nB=1`, v, 'env'), `{\n k: ${v}\n}`);
  assert.throws(() => a(`A="{\n}"\nB=${R}`, ' x', 'env'), /an earlier line of this env file/);
  assert.equal(a(`A=x${R}`, 'a\t#b', 'env'), 'xa\t#b');
});

test('the time a file takes grows with its length, whatever is in it', () => {
  const n = 60_000;
  const nest = Array.from({ length: 1_500 }, (_, i) => `${' '.repeat(i)}k:`).join('\n');
  // aliases of aliases, more than anybody can follow
  const laughs = `x-0: &a0 { command: ${R} }\n${Array.from({ length: 30 }, (_, i) => `x-${i + 1}: &a${i + 1} { <<: [*a${i}, *a${i}] }\n`).join('')}`;
  const texts: Record<string, string> = {
    brackets: `x-a: ${'['.repeat(n)}${R}${', b'.repeat(n)}`,
    maps: `x-a: ${'{a: '.repeat(n)}${R}${', b: c'.repeat(n)}`,
    items: `x-a: [${`${R}, `.repeat(n)}]`,
    keys: Array.from({ length: n }, (_, i) => `k${i}: ${R}`).join('\n'),
    nested: `${nest} ${R}`,
    dashes: `x:\n${'- '.repeat(n)}${R}`,
    command: service(`command: "${`x${R} `.repeat(n)}"`),
    laughs: laughs + service('<<: *a30'),
    marks: Array.from({ length: 0x1ff0 }, (_, i) => String.fromCharCode(0xe000 + i)).join('') + ` ${R}`.repeat(n),
    lines: `${R}\n`.repeat(n),
  };
  for (const [name, t] of Object.entries(texts))
    for (const kind of ['compose', 'env'] as const) {
      const from = performance.now();
      try {
        interpolateForCompose(t, vars("a'b;c"), kind);
      } catch {
        // refused is as good
      }
      const ms = performance.now() - from;
      assert.ok(ms < 1_500, `${name} (${kind}, ${t.length} characters): ${Math.round(ms)} ms`);
    }
});
