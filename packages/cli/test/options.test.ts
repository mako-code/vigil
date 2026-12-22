/** A slip in an option is said before anything is done; a value may hold "="; an address nobody answers at is said in a line. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const run = (...args: string[]) => {
  const env = {
    XDG_CONFIG_HOME: '/nonexistent',
    VIGIL_URL: 'http://127.0.0.1:1',
    VIGIL_API_KEY: 'k',
    VIGIL_API_SECRET: 's',
    NO_COLOR: '1',
  };
  const r = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', input: '', timeout: 15_000 });
  return { code: r.status, text: r.stdout + r.stderr };
};

test('an option nobody knows stops the command, with the one that was meant', () => {
  const r = run('app', 'deploy', 'web', '--comit', 'abc');
  assert.equal(r.code, 1);
  assert.match(r.text, /Unknown option --comit\. Did you mean --commit\?/);
  assert.doesNotMatch(r.text, /Cannot reach/, 'Core was not asked');
  assert.match(run('app', 'logs', 'web', '-x').text, /Unknown option -x/);
});

test('every option the commands read and the help names is known', () => {
  const dir = fileURLToPath(new URL('../src/', import.meta.url));
  const source = readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(dir + f, 'utf8'))
    .join('\n');
  const known = new Set(/KNOWN_FLAGS = new Set\(\s*`([^`]*)`/.exec(source)![1]!.split(/\s+/));
  const read = [...source.matchAll(/\bflags(?:\.([a-z]\w*)|\['([a-z-]+)'\])/g)].map((m) => m[1] ?? m[2]!).filter((f) => f.length > 1);
  const help = [...run('--help').text.matchAll(/(?<![\w-])--([a-z][a-z-]+)/g)].map((m) => m[1]!);
  assert.deepEqual(
    [...new Set([...read, ...help])].filter((f) => !known.has(f)),
    [],
  );
});

test('a value keeps every "=" after the first', () => {
  assert.match(run('ls', '--url=http://127.0.0.1:1/?a=b').text, /127\.0\.0\.1:1\/\?a=b/);
});

test('vigil login says it cannot reach an address before it asks for anything, in one line', () => {
  for (const args of [
    ['login', 'http://localhost:1'],
    ['login', 'http://localhost:1', '--key', 'k', '--secret', 's'],
  ]) {
    const r = run(...args);
    assert.equal(r.code, 1);
    assert.match(r.text, /Cannot reach http:\/\/localhost:1/);
    assert.doesNotMatch(r.text, /\n\s+at |Username|not accepted/);
  }
  assert.match(run('login', 'core.example').text, /https:\/\/core\.example/);
});
