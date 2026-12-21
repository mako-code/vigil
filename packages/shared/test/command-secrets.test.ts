/**
 * A command's secrets are environment variables of its process, never text in it (`commandSecrets`). Every case runs
 * in a real shell with values written to run a line of their own: the value comes out as it was set and nothing of it
 * runs.
 *
 *   node --test packages/shared/test/command-secrets.test.ts
 *   P27_FUZZ_MS=60000 node --test packages/shared/test/command-secrets.test.ts     # the random scripts for a minute
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as shared from '../src/index.ts';

type Vars = Record<string, string>;
/** What the shell is given for a script and its values. */
function given(script: string, vars: Vars): { command: string; env: Vars } {
  const r = shared.commandSecrets(script);
  return { command: r.command, env: Object.fromEntries([...r.names].map(([ref, name]) => [name, vars[ref] ?? ''])) };
}
const SHELLS = ['sh', 'bash', 'dash'].filter((s) => spawnSync(s, ['-c', 'true']).status === 0);
const dir = mkdtempSync(join(tmpdir(), 'p27-'));
const marker = join(dir, 'RAN');
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
function sh(shell: string, script: string, vars: Vars) {
  const g = given(script, vars);
  rmSync(marker, { force: true });
  const r = spawnSync(shell, ['-c', g.command], {
    cwd: dir,
    env: { PATH: process.env.PATH ?? '', ...g.env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10_000,
  });
  return { ...g, stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status, ran: existsSync(marker) };
}
/** values that would each run `touch <marker>` in one way a shell reads text */
const hostile = (): string[] => [
  `x; touch ${marker}`,
  `x'; touch ${marker}; '`,
  `x"; touch ${marker}; "`,
  `$(touch ${marker})`,
  `\`touch ${marker}\``,
  `x\ntouch ${marker}\n`,
  `x\nEOF\ntouch ${marker}\n`,
  `x && touch ${marker} || touch ${marker} | touch ${marker} &`,
  `a[$(touch ${marker})]`,
  `\${IFS}touch\${IFS}${marker}`,
  `x') ; touch ${marker} ; ('`,
  `x}; touch ${marker}; {`,
  `-n \\ * ? [a-z] ~ # ! % <(touch ${marker}) >(touch ${marker}) \t  two  spaces `,
];

test('a secret a command names is a variable of its process: a value with quotes, $( ), backticks, ; or line breaks comes out as it was set, and runs nothing', () => {
  // [where, the script, what it prints before the value]
  const places: [string, string, string][] = [
    ['bare', 'printf %s ${{ secrets.T }}', ''],
    ['double quotes', 'printf %s "${{ secrets.T }}"', ''],
    ['single quotes', "printf %s '${{ secrets.T }}'", ''],
    ['after text in a word', 'printf %s a=${{ secrets.T }}', 'a='],
    ['in double quotes with text', 'printf %s "a=${{ secrets.T }}"', 'a='],
    ['in single quotes with text', "printf %s 'a=${{ secrets.T }}'", 'a='],
    ['in $( )', 'printf %s "$(printf %s ${{ secrets.T }})"', ''],
    ['in $( ) in double quotes, quoted', 'printf %s "$(printf %s "${{ secrets.T }}")"', ''],
    ['in backticks', 'printf %s "`printf %s ${{ secrets.T }}`"', ''],
    ['a here-document', 'cat <<EOF\n${{ secrets.T }}\nEOF', ''],
    ['a here-document, tabs', 'cat <<-EOF\n\tv=${{ secrets.T }}\n\tEOF', 'v='],
    ['an assignment', 'X=${{ secrets.T }}; printf %s "$X"', ''],
    ['a default', 'printf %s "${NOPE:-${{ secrets.T }}}"', ''],
    ['a default, bare', 'X=${NOPE:-${{ secrets.T }}}; printf %s "$X"', ''],
    ['a key with a folder', "printf %s ${{ secrets['/p27/shop/T'] }}", ''],
    ['after a comment with a quote', "# don't\nprintf %s ${{ secrets.T }}", ''],
    ['after an escaped quote', 'printf %s \\"${{ secrets.T }}', '"'],
    ['two here-documents on a line', 'cat <<A; cat <<B\n1\nA\n${{ secrets.T }}\nB', '1\n'],
    ['a case', 'case ${{ secrets.T }} in nothing) : ;; esac; printf %s ${{ secrets.T }}', ''],
    ['a subshell', '(printf %s ${{ secrets.T }})', ''],
    ['a function', 'f() { printf %s ${{ secrets.T }}; }; f', ''],
  ];
  for (const shell of SHELLS) {
    for (const [where, script, before] of places) {
      for (const value of hostile()) {
        const r = sh(shell, script, { T: value, '/p27/shop/T': value });
        const what = `${shell}, ${where}, ${JSON.stringify(value)}:\n${r.command}\n${r.stdout}\n${r.stderr}`;
        assert.equal(r.ran, false, `the value ran as code: ${what}`);
        // a here-document ends what it prints with the line's own end, and $( ) drops the ends of what it read
        const want = /here-document/.test(where) ? value + '\n' : /\$\( \)|backticks/.test(where) ? value.replace(/\n+$/, '') : value;
        assert.equal(r.stdout, before + want, `the value did not come out as it was set: ${what}`);
        assert.ok(!r.command.includes(value), `the value is in the command's text: ${what}`);
      }
    }
  }
});

test('a command is written the same whatever its values are; the variables are named after the secrets, apart when two would share a name', () => {
  const { commandSecrets, secretEnvName, SECRET_ENV_NAME } = shared;
  assert.equal(commandSecrets('echo ${{ secrets.DB_PASSWORD }}').command, 'echo "${VIGIL_SECRET_DB_PASSWORD}"');
  assert.equal(commandSecrets('echo "p=${{ secrets.DB_PASSWORD }}"').command, 'echo "p=${VIGIL_SECRET_DB_PASSWORD}"');
  assert.equal(commandSecrets("echo 'p=${{ secrets.DB_PASSWORD }}'").command, `echo 'p='"\${VIGIL_SECRET_DB_PASSWORD}"''`);
  assert.equal(secretEnvName('/shop/payments/STRIPE-KEY.v2'), 'VIGIL_SECRET_shop_payments_STRIPE_KEY_v2');
  const two = commandSecrets("echo ${{ secrets.a_b }} ${{ secrets['a.b'] }} ${{ secrets['/a/b'] }} ${{ secrets.a_b }}");
  assert.deepEqual(
    [...two.names],
    [
      ['a_b', 'VIGIL_SECRET_a_b'],
      ['a.b', 'VIGIL_SECRET_a_b_2'],
      ['/a/b', 'VIGIL_SECRET_a_b_3'],
    ],
  );
  assert.equal(two.command, 'echo "${VIGIL_SECRET_a_b}" "${VIGIL_SECRET_a_b_2}" "${VIGIL_SECRET_a_b_3}" "${VIGIL_SECRET_a_b}"');
  for (const n of two.names.values()) assert.match(n, SECRET_ENV_NAME);
  // no reference: the text as it is, whatever is in it; compose's escaped `$${{` and a wrapper's `${{ command }}` are no reference
  for (const t of ['echo "$HOME" \'x\' `date` $(( 1 + 2 ))', "sops exec-env .env.enc '${{ command }}'", 'echo $${{ secrets.T }}']) {
    const r = commandSecrets(t);
    assert.equal(r.command, t);
    assert.equal(r.names.size, 0);
  }
});

test('where a shell evaluates what a variable holds, a reference is refused: arithmetic, and a here-document nothing is filled into', () => {
  const { commandSecrets } = shared;
  assert.throws(() => commandSecrets('echo $(( ${{ secrets.N }} + 1 ))'), /secrets\.N.*arithmetic/s);
  assert.throws(() => commandSecrets('if (( ${{ secrets.N }} > 1 )); then :; fi'), /arithmetic/);
  assert.throws(() => commandSecrets('echo $[ ${{ secrets.N }} + 1 ]'), /arithmetic/);
  assert.throws(() => commandSecrets('X=$(( 1 + $(( ${{ secrets.N }} )) ))'), /secrets\.N/);
  assert.throws(() => commandSecrets("cat <<'EOF'\n${{ secrets.T }}\nEOF"), /secrets\.T.*here-document/s);
  assert.throws(() => commandSecrets('cat <<\\EOF\n${{ secrets.T }}\nEOF'), /here-document/);
  // beside them it is taken
  assert.equal(
    commandSecrets("cat <<'EOF'\nplain\nEOF\necho ${{ secrets.T }}").command,
    `cat <<'EOF'\nplain\nEOF\necho "\${VIGIL_SECRET_T}"`,
  );
  assert.equal(commandSecrets('echo $(( 1 + 2 )) ${{ secrets.T }}').command, 'echo $(( 1 + 2 )) "${VIGIL_SECRET_T}"');
});

test('random scripts: wherever a reference lands in whatever a script is made of, its value never runs', () => {
  const pieces = [
    'echo ',
    'printf %s ',
    ': ',
    'true ',
    'cat ',
    ' ',
    ' ',
    '\n',
    ';',
    ' && ',
    ' || ',
    ' | ',
    '"',
    '"',
    "'",
    "'",
    '`',
    '$(',
    ')',
    '(',
    '${X:-',
    '${X#',
    '}',
    '{ ',
    '\\',
    '#',
    ' # ',
    '<<EOF',
    '<<-EOF',
    "<<'EOF'",
    '<<<',
    'EOF',
    '\nEOF\n',
    '\t',
    "$'",
    '$X',
    '"$X"',
    'a',
    'b=',
    'if ',
    'then ',
    'fi',
    'case ',
    ' in ',
    'esac',
    ';;',
    '*)',
    'for i in ',
    'do ',
    'done',
    '[',
    ']',
    '$((',
    '))',
    '((',
    '$[',
    '!',
    '&',
    '=',
    'X=',
    ' ${{ secrets.T }} ',
    '${{ secrets.T }}',
    '${{ secrets.T }}',
    "${{ secrets['/a/U'] }}",
  ];
  // a small generator with a seed, so a failure can be run again
  let seed = Number(process.env.P27_FUZZ_SEED) || Date.now() % 2 ** 31;
  const first = seed;
  const rnd = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % n;
  };
  const values = hostile();
  const until = Date.now() + (Number(process.env.P27_FUZZ_MS) || 4000);
  let ran = 0;
  let refused = 0;
  while (Date.now() < until) {
    let script = '';
    for (let k = 2 + rnd(14); k > 0; k--) script += pieces[rnd(pieces.length)];
    if (!script.includes('${{')) script += ' ${{ secrets.T }}';
    const value = values[rnd(values.length)]!;
    const shell = SHELLS[rnd(SHELLS.length)]!;
    let r: ReturnType<typeof sh>;
    try {
      r = sh(shell, script, { T: value, '/a/U': value });
    } catch {
      refused++;
      continue;
    }
    ran++;
    assert.equal(
      r.ran,
      false,
      `seed ${first}: the value ran as code in ${shell}\nscript: ${JSON.stringify(script)}\ngiven:  ${JSON.stringify(r.command)}\nvalue:  ${JSON.stringify(value)}`,
    );
    assert.ok(!r.command.includes(value), `seed ${first}: the value is in the command's text: ${JSON.stringify(script)}`);
  }
  assert.ok(ran > 50, `only ${ran} scripts ran (${refused} refused)`);
  console.log(`pass 27 I1: ${ran} random scripts ran in ${SHELLS.join(', ')}, ${refused} refused, seed ${first}`);
});
