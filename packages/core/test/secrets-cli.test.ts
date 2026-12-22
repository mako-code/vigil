/**
 * `vigil secrets …` against a real Core: a value never comes in as an argument, `run` puts values in the child's
 * environment only and masks them in what the child prints, `export -o` writes a file its owner alone can read.
 */
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import { createDecipheriv, createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactor } from '../../cli/src/secrets.ts';
import { startCore, type Vigil } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const VALUE = 'cli-S3cr3t-value-Qx77/with+chars=';
const OTHER = 'cli-second-secret-Lm20';
let v: Vigil;
let key: { key: string; secret: string };
const tmp = mkdtempSync(join(tmpdir(), 'vigil-sec-cli-'));

function cli(args: string[], o: { stdin?: string; env?: Record<string, string> } = {}) {
  return new Promise<{ code: number; out: string; err: string }>((res) => {
    const p = spawn(process.execPath, [join(ROOT, 'packages/cli/src/main.ts'), ...args], {
      cwd: tmp,
      env: {
        ...process.env,
        VIGIL_URL: v.url,
        VIGIL_API_KEY: key.key,
        VIGIL_API_SECRET: key.secret,
        XDG_CONFIG_HOME: tmp,
        NO_COLOR: '1',
        ...o.env,
      },
      stdio: [o.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    p.stdout!.on('data', (d) => (out += d));
    p.stderr!.on('data', (d) => (err += d));
    if (o.stdin !== undefined) p.stdin!.end(o.stdin);
    p.on('exit', (code) => res({ code: code ?? 1, out, err }));
  });
}

before(async () => {
  v = await startCore({ port: 9750 });
  key = await v.write('CreateApiKey', { name: 'sec cli' });
  await v.write('CreateSecretEnvironment', { name: 'Staging' });
});
after(async () => {
  await v?.stop();
  rmSync(tmp, { recursive: true, force: true });
});

test('set reads the value from stdin and never takes it as an argument; get prints the value and nothing else', async () => {
  // as an argument: refused, and nothing is set
  const refused = await cli(['secrets', 'set', 'CLI_TOKEN', VALUE, '--env', 'staging']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.err, /never given on the command line/);
  assert.ok(!refused.err.includes(VALUE) && !refused.out.includes(VALUE));
  assert.deepEqual((await v.read('ListStoredSecrets')).secrets, []);
  // from stdin (one line end at the end is the pipe's)
  const set = await cli(['secrets', 'set', 'CLI_TOKEN', '--env', 'staging', '--path', '/app'], { stdin: `${VALUE}\n` });
  assert.equal(set.code, 0, set.err);
  assert.match(set.out, /Set CLI_TOKEN in staging/);
  assert.ok(!set.out.includes(VALUE) && !set.err.includes(VALUE));
  assert.equal((await v.write('RevealSecret', { path: '/app', name: 'CLI_TOKEN', env: 'staging' })).value, VALUE);
  assert.equal((await v.read<any[]>('ListSecretChanges', { env: 'staging' }))[0].source, 'cli');
  // a value of several lines keeps them
  await cli(['secrets', 'set', 'CLI_PEM', '--env', 'staging', '--path', '/app'], { stdin: 'line one\nline two\n' });
  assert.equal((await v.write('RevealSecret', { path: '/app', name: 'CLI_PEM', env: 'staging' })).value, 'line one\nline two');
  const plain = await cli(['secrets', 'set', 'CLI_REGION', '--env', 'staging', '--path', '/app', '--plain'], { stdin: 'eu-central' });
  assert.equal(plain.code, 0, plain.err);
  // get: the value, whole, with nothing around it
  const got = await cli(['secrets', 'get', 'CLI_TOKEN', '--env', 'staging', '--path', '/app']);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.out, VALUE);
  assert.equal(got.err, '');
  const none = await cli(['secrets', 'get', 'NO_SUCH', '--env', 'staging']);
  assert.notEqual(none.code, 0);
  assert.equal(none.out, '');
  // list and history show names, never the value
  const list = await cli(['secrets', 'list', '--path', '/app']);
  assert.match(list.out, /\/app\/CLI_TOKEN\s+secret\s+staging/);
  assert.match(list.out, /\/app\/CLI_REGION\s+plain/);
  assert.ok(!list.out.includes(VALUE));
  await cli(['secrets', 'set', 'CLI_TOKEN', '--env', 'staging', '--path', '/app'], { stdin: OTHER });
  const hist = await cli(['secrets', 'history', 'CLI_TOKEN', '--path', '/app']);
  assert.match(hist.out, /staging\s+2\s.*current/);
  assert.match(hist.out, /staging\s+1\s/);
  assert.ok(!hist.out.includes(VALUE) && !hist.out.includes(OTHER));
  const back = await cli(['secrets', 'rollback', 'CLI_TOKEN', '--to', '1', '--env', 'staging', '--path', '/app']);
  assert.equal(back.code, 0, back.err);
  assert.equal((await cli(['secrets', 'get', 'CLI_TOKEN', '--env', 'staging', '--path', '/app'])).out, VALUE);
});

test("run: the values are in the child's environment and nowhere else, and what the child prints has them masked", async () => {
  const proof = join(tmp, 'child-saw');
  // the child proves what it got without printing it (a hash to a file), prints it whole, in two halves across two
  // writes, and on stderr, and says what arguments it was started with
  const child = `
    const fs = require('node:fs'), crypto = require('node:crypto');
    const t = process.env.CLI_TOKEN || '';
    fs.writeFileSync(${JSON.stringify(proof)}, crypto.createHash('sha256').update(t).digest('hex') + ' ' + (process.env.CLI_REGION || ''));
    console.log('whole:' + t + ':end');
    console.error('on stderr ' + t);
    console.log('argv ' + JSON.stringify(process.argv.slice(1)));
    console.log('region ' + process.env.CLI_REGION);
    process.stdout.write('split:' + t.slice(0, 9));
    setTimeout(() => { process.stdout.write(t.slice(9) + ':end\\n'); process.exit(7); }, 150);
  `;
  const r = await cli([
    'secrets',
    'run',
    '--env',
    'staging',
    '--path',
    '/app',
    '--',
    process.execPath,
    '-e',
    child,
    'an-argument',
    '--env',
    'not-a-flag-of-vigil',
  ]);
  // it ran, with the value, and its exit status is the command's
  assert.equal(r.code, 7, r.err);
  const [hash, region] = readFileSync(proof, 'utf8').split(' ');
  assert.equal(hash, createHash('sha256').update(VALUE).digest('hex'), 'the child did not get the value in its environment');
  assert.equal(region, 'eu-central');
  // everything it printed came through, with the secret masked everywhere, whole and across two writes
  assert.ok(!r.out.includes(VALUE) && !r.err.includes(VALUE), `the value came through: ${r.out}${r.err}`);
  assert.ok(!r.out.includes(VALUE.slice(0, 9)) && !r.out.includes(VALUE.slice(9)), `half of the value came through: ${r.out}`);
  assert.match(r.out, /whole:\*{8}:end/);
  assert.match(r.out, /split:\*{8}:end/);
  assert.match(r.err, /on stderr \*{8}/);
  // a plain value is not a secret: shown
  assert.match(r.out, /region eu-central/);
  // what follows -- is the command's, never read as vigil's flags, and no value is among its arguments
  assert.match(r.out, /argv \["an-argument","--env","not-a-flag-of-vigil"\]/);
  // the names of the folders above are there too, the nearest first
  await v.write('SetSecrets', {
    env: 'base',
    changes: [
      { path: '/', name: 'CLI_ROOT', value: 'root-secret-Zz91' },
      { path: '/', name: 'CLI_TOKEN', value: 'the-root-token-is-not-it' },
    ],
  });
  const env = await cli([
    'secrets',
    'run',
    '--env',
    'staging',
    '--path',
    '/app',
    '--',
    process.execPath,
    '-e',
    'console.log(process.env.CLI_ROOT.length, process.env.CLI_TOKEN.length, process.env.CLI_ROOT)',
  ]);
  assert.equal(env.out.trim(), `16 ${VALUE.length} ********`);
  // a command that is not there says so and gives 127
  const missing = await cli(['secrets', 'run', '--env', 'staging', '--', '/no/such/command-here']);
  assert.equal(missing.code, 127);
  assert.equal((await cli(['secrets', 'run', '--env', 'staging'])).code, 1);
  // the read is recorded, with the names
  const ups = await v.read<any[]>('ListActivity', { operation: 'ExportSecrets' });
  assert.ok(ups.length >= 2);
});

test('the redactor masks a value however the stream is cut, and lets everything else through at once', () => {
  let out = '';
  const r = redactor(['abcdefghij', 'xyz'], (s) => (out += s));
  for (const ch of 'before abcdefghij after') r.push(ch);
  r.end();
  assert.equal(out, 'before ******** after');
  out = '';
  const r2 = redactor(['abcdefghij'], (s) => (out += s));
  r2.push('hello ');
  assert.equal(out, 'hello ', 'text that cannot be the start of a value waited');
  r2.push('abcde');
  assert.equal(out, 'hello ', 'the start of a value was written before the rest came');
  r2.push('X and abcdefghij');
  r2.end();
  assert.equal(out, 'hello abcdeX and ********');
  // the forms a value travels in (URL-encoded, base64) are masked too
  out = '';
  const r3 = redactor(['p@ss word/1'], (s) => (out += s));
  r3.push(`url=${encodeURIComponent('p@ss word/1')} b64=${Buffer.from('p@ss word/1').toString('base64')}`);
  r3.end();
  assert.ok(!out.includes('p%40ss') && !out.includes(Buffer.from('p@ss word/1').toString('base64')), out);
});

test('export -o writes a file only its owner can read, also over one that was readable by all; import shows names first', async () => {
  const file = join(tmp, 'out.env');
  const r = await cli(['secrets', 'export', '--env', 'staging', '--path', '/app', '-o', file]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '', 'the values were printed as well as written');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /^CLI_REGION=eu-central$/m);
  assert.ok(text.includes(VALUE));
  assert.match(text, /^CLI_PEM="line one\\nline two"$/m);
  // a file that was there, readable by everyone: its mode is made private, not kept
  writeFileSync(file, 'old');
  chmodSync(file, 0o644);
  assert.equal((await cli(['secrets', 'export', '--env', 'staging', '--path', '/app', '--format', 'json', '-o', file])).code, 0);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).CLI_TOKEN, VALUE);
  // to stdout without -o
  const out = await cli(['secrets', 'export', '--env', 'staging', '--path', '/app', '--format', 'yaml', '--no-inherit']);
  assert.match(out.out, /CLI_REGION: eu-central/);
  assert.ok(!/CLI_ROOT/.test(out.out));
  // import: what it would do, by name; never a value; asked about unless --yes
  const src = join(tmp, 'in.env');
  writeFileSync(src, `CLI_TOKEN=${VALUE}\nCLI_NEW="imported-secret-Hh31"\nCLI_REGION=eu-west\n`);
  const asked = await cli(['secrets', 'import', src, '--env', 'staging', '--path', '/app']);
  assert.notEqual(asked.code, 0);
  assert.match(asked.out, /CLI_TOKEN\s+same/);
  assert.match(asked.out, /CLI_NEW\s+new/);
  assert.match(asked.out, /CLI_REGION\s+changed/);
  assert.ok(!asked.out.includes('imported-secret-Hh31') && !asked.err.includes('imported-secret-Hh31'));
  assert.equal(
    (await v.read('ListStoredSecrets', { path: '/app' })).secrets.find((s: any) => s.name === 'CLI_NEW'),
    undefined,
  );
  const done = await cli(['secrets', 'import', src, '--env', 'staging', '--path', '/app', '--yes']);
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /Set 2 values in staging/);
  assert.equal((await cli(['secrets', 'get', 'CLI_NEW', '--env', 'staging', '--path', '/app'])).out, 'imported-secret-Hh31');
  // share: the link, once
  const share = await cli(['secrets', 'share', 'CLI_NEW', '--env', 'staging', '--path', '/app', '--hours', '1']);
  assert.match(share.out.trim(), new RegExp(`^${v.url}/share/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$`));
  assert.match(share.err, /One view/);
  const url = new URL(share.out.trim());
  const open = () => fetch(url, { headers: { accept: 'application/json' } });
  const reply = (await (await open()).json()) as { ciphertext: string };
  const raw = Buffer.from(reply.ciphertext, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(url.hash.slice(1), 'base64url'), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(-16));
  assert.equal(Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString(), 'imported-secret-Hh31');
  assert.equal((await open()).status, 404);
});

test('set and import leave a plain name plain and say so; --secret makes it a secret', async () => {
  const at = ['--env', 'staging', '--path', '/kinds'];
  const listed = async (name: string) => {
    const s = (await v.read<any>('ListStoredSecrets', { path: '/kinds' })).secrets.find((x: any) => x.name === name);
    return [s.is_secret, s.values.staging.value];
  };
  assert.equal((await cli(['secrets', 'set', 'CLI_KIND', '--plain', ...at], { stdin: 'changeme' })).code, 0);
  const same = await cli(['secrets', 'set', 'CLI_KIND', '--plain', ...at], { stdin: 'changeme-2' });
  assert.doesNotMatch(same.out, /was a plain value/);
  assert.deepEqual(await listed('CLI_KIND'), [false, 'changeme-2']);
  const kept = await cli(['secrets', 'set', 'CLI_KIND', ...at], { stdin: 'changeme-3' });
  assert.match(kept.out, /^Set CLI_KIND in staging\.\n$/);
  assert.match(
    kept.err,
    /\/kinds\/CLI_KIND is a plain value and stays one.*: vigil secrets set CLI_KIND --secret --env staging --path \/kinds/,
  );
  assert.deepEqual(await listed('CLI_KIND'), [false, 'changeme-3']);
  assert.match((await cli(['secrets', 'set', 'CLI_KIND', '--plain', '--secret', ...at], { stdin: 'x' })).err, /not both/);
  // with a word after it, --secret is the API key's, as everywhere
  const keyed = await cli(['secrets', 'set', 'CLI_KIND', '--key', key.key, '--secret', key.secret, ...at], {
    stdin: 'changeme-3',
    env: { VIGIL_API_KEY: '', VIGIL_API_SECRET: '' },
  });
  assert.match(keyed.out, /already has that value/, keyed.err);
  const set = await cli(['secrets', 'set', 'CLI_KIND', '--secret', ...at], { stdin: 'sk_live_cli_kind' });
  assert.match(set.out, /CLI_KIND was a plain value.*It is a secret now, earlier versions too/);
  assert.deepEqual(await listed('CLI_KIND'), [true, undefined]);
  await cli(['secrets', 'set', 'CLI_KIND_2', '--plain', ...at], { stdin: 'changeme' });
  const src = join(tmp, 'kinds.env');
  // a file read in again as it was changes nothing, neither the value nor what it is
  writeFileSync(src, 'CLI_KIND_2=changeme\n');
  const again = await cli(['secrets', 'import', src, ...at, '--yes']);
  assert.match(again.out, /CLI_KIND_2\s+same, stays plain[\s\S]*Nothing to change/);
  assert.match(again.err, /\/kinds\/CLI_KIND_2 is a plain value and stays one.*--secret/);
  writeFileSync(src, 'CLI_KIND_2=other\nCLI_KIND_3=new-one\n');
  const mixed = await cli(['secrets', 'import', src, ...at, '--yes']);
  assert.match(mixed.out, /CLI_KIND_2\s+changed, stays plain/);
  assert.deepEqual(
    [await listed('CLI_KIND_2'), await listed('CLI_KIND_3')],
    [
      [false, 'other'],
      [true, undefined],
    ],
  );
  writeFileSync(src, 'CLI_KIND_2=sk_live_cli_kind_2\n');
  const done = await cli(['secrets', 'import', src, ...at, '--secret', '--yes']);
  assert.match(done.out, /CLI_KIND_2\s+changed, plain until now/);
  assert.match(done.err, /CLI_KIND_2 was a plain value.*It will be a secret with this change/);
  assert.deepEqual(await listed('CLI_KIND_2'), [true, undefined]);
});

test('once a secrets password is set, the CLI asks for it (or VIGIL_SECRETS_PASSWORD) before a value leaves', async () => {
  await v.write('SetSecretsPassword', { password: 'cli-secrets-password-1' });
  const locked = await cli(['secrets', 'get', 'CLI_TOKEN', '--env', 'staging', '--path', '/app'], {
    env: { VIGIL_SECRETS_PASSWORD: 'not-the-password' },
  });
  assert.notEqual(locked.code, 0);
  assert.equal(locked.out, '');
  const ok = await cli(['secrets', 'get', 'CLI_TOKEN', '--env', 'staging', '--path', '/app'], {
    env: { VIGIL_SECRETS_PASSWORD: 'cli-secrets-password-1' },
  });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.out, VALUE);
  assert.equal((await cli(['lock-secrets'])).code, 0);
  // a key that carries reveal paths needs none, inside them
  await v.write('UnlockSecrets', { password: 'cli-secrets-password-1' });
  const ci = await v.write('CreateApiKey', { name: 'sec cli ci', access: 'View', reveal_paths: ['staging:/app/**'] });
  const run = await cli(
    [
      'secrets',
      'run',
      '--env',
      'staging',
      '--path',
      '/app',
      '--no-inherit',
      '--',
      process.execPath,
      '-e',
      'console.log(process.env.CLI_TOKEN.length)',
    ],
    { env: { VIGIL_API_KEY: ci.key, VIGIL_API_SECRET: ci.secret } },
  );
  assert.equal(run.code, 0, run.err);
  assert.equal(run.out.trim(), String(VALUE.length));
});
