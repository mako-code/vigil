/**
 * `vigil run`, `read` and `ssh`: a param the call does not take stops it before anything runs, with the one that was meant;
 * what is typed arrives as typed (a commit of digits, a remote command's own options); against a real Core and a stand-in.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startCore, type Vigil } from './helpers.ts';

const cli = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
let v: Vigil;
let env: NodeJS.ProcessEnv;
before(async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
  const k = await v.write('CreateApiKey', { name: 'cli' });
  env = {
    PATH: process.env.PATH,
    XDG_CONFIG_HOME: '/nonexistent',
    VIGIL_URL: v.url,
    VIGIL_API_KEY: k.key,
    VIGIL_API_SECRET: k.secret,
    NO_COLOR: '1',
  };
});
after(() => v?.stop());
const run = (...args: string[]) =>
  new Promise<{ code: number; text: string }>((done) =>
    execFile(process.execPath, [cli, 'run', ...args], { env, timeout: 30_000 }, (e, out, err) =>
      done({ code: e ? Number(e.code ?? 1) : 0, text: out + err }),
    ),
  );
const runs = async () => (await v.read<unknown[]>('ListActivity', { operation: 'Sleep' })).length;

test('a param the call does not take stops it, with the one that was meant', async () => {
  const slip = await run('Sleep', 'duration_sm=1');
  assert.equal(slip.code, 1);
  assert.match(slip.text, /Sleep takes no "duration_sm"\. Did you mean duration_ms\?/);
  const other = await run('Sleep', 'bogus=1');
  assert.match(other.text, /takes no "bogus"\. It takes duration_ms/);
  assert.match((await run('Sleep', 'duration_ms=1', 'again')).text, /"again" is no parameter/);
  assert.equal(await runs(), 0, 'nothing was run');
});

test('the params it takes go through, one written as JSON too; a call Core does not know says so', async () => {
  const ok = await run('Sleep', 'duration_ms=1');
  assert.equal(ok.code, 0, ok.text);
  assert.equal(await runs(), 1);
  const app = (await v.write('CreateApp', { name: 'cli-params', config: {} })).id;
  assert.doesNotMatch((await run('DeployApp', app, 'services=["web"]', 'only_if_changed=true')).text, /takes no/);
  assert.match((await run('NoSuchCall', 'a=1')).text, /NoSuchCall/);
});

test('what is typed arrives as typed: commits and versions as text, a remote command with its own options, --json', async () => {
  const sent: any[] = [];
  const stand = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url !== '/openapi.json') sent.push(JSON.parse(body));
      res.setHeader('content-type', 'application/json');
      res.end(
        req.url === '/terminal/run'
          ? '{"exit_code":0}\n'
          : JSON.stringify({
              id: 'r',
              ok: true,
              problems: [],
              resource_changes: [],
              secret_changes: [],
              group_changes: [],
              deploys: [],
              changes: 0,
            }),
      );
    });
  });
  await new Promise<void>((r) => stand.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(stand.address() as AddressInfo).port}`;
  const vigil = (...args: string[]) =>
    new Promise<{ code: number; out: string; err: string }>((done) => {
      const p = execFile(
        process.execPath,
        [cli, ...args],
        { env: { ...env, VIGIL_URL: url }, timeout: 30_000, cwd: import.meta.dirname + '/../../shared/src/i18n' },
        (e, out, err) => done({ code: e ? Number(e.code ?? 1) : 0, out, err }),
      );
      p.stdin!.end();
    });
  const last = async (...args: string[]) => {
    sent.length = 0;
    const r = await vigil(...args);
    assert.equal(r.code, 0, r.err);
    return sent[0];
  };
  try {
    for (const commit of ['12e4567', '1234567e1', '1234567', '0123456'])
      assert.deepEqual(await last('run', 'DeployApp', 'shop', `commit=${commit}`, '--no-wait'), { app: 'shop', commit });
    assert.deepEqual(
      (
        await last(
          'workflow',
          'run',
          'w',
          'tag=110',
          'version=1.10',
          'big=20261222093000123456',
          'nap=200',
          'on=true',
          'list=["a"]',
          '--no-wait',
        )
      ).inputs,
      { tag: '110', version: '1.10', big: '20261222093000123456', nap: 200, on: true, list: ['a'] },
    );
    assert.deepEqual(await last('read', 'GetApp', 'app=web'), { app: 'web' });
    for (const [args, command] of [
      [['web', 'rm', '-f', '/tmp/x'], 'rm -f /tmp/x'],
      [['web', 'tail', '-n', '5', '--follow', 'x'], 'tail -n 5 --follow x'],
      [['web', '--', 'ls', '-la'], 'ls -la'],
      [['web', 'df -h', '--no-tty'], 'df -h'],
      [['--no-tty', 'web', 'uptime', '--no-tty'], 'uptime'],
    ] as const)
      assert.equal((await last('ssh', ...args)).command, command);
    assert.equal(JSON.parse((await vigil('plan', '--blueprint', 'fleet', '--json')).out).ok, true);
    sent.length = 0;
    const bad = await vigil('read', 'GetApp', '{app: web}');
    assert.equal(bad.code, 1);
    assert.match(bad.err, /^The parameters are not JSON .* Nothing was sent\.\n$/);
    assert.deepEqual(sent, []);
  } finally {
    stand.close();
  }
});

const cliOf = (args: string[], extra: NodeJS.ProcessEnv = {}, input = '') =>
  new Promise<{ code: number; text: string }>((done) => {
    const p = execFile(process.execPath, [cli, ...args], { env: { ...env, ...extra }, timeout: 30_000 }, (e, out, err) =>
      done({ code: e ? Number(e.code ?? 1) : 0, text: out + err }),
    );
    p.stdin!.end(input);
  });

test('vigil run refuses a write or a read before it calls anything, and names the command for it', async () => {
  const w = await run('CreateTag', 'name=by-run', 'color=Red');
  assert.equal(w.code, 1);
  assert.match(w.text, /CreateTag is a write, not an execution: vigil write CreateTag … Nothing was run\./);
  assert.ok(!(await v.read<any[]>('ListTags')).some((t) => t.name === 'by-run'));
  assert.match((await run('ListTags')).text, /ListTags is a read, not an execution: vigil read ListTags/);
  assert.match((await run('NoSuchCall')).text, /Unknown execution NoSuchCall/);
});

test('vigil workflow run refuses a word that is no input; vigil app finds a template by its name', async () => {
  await v.write('CreateWorkflow', { name: 'cli-in', config: { steps: [], inputs: [{ name: 'apps', default: '*' }] } });
  for (const args of [
    ['cli-in', 'apps', 'web-1'],
    ['--pattern', 'cli-*', 'apps'],
  ]) {
    const r = await cliOf(['workflow', 'run', ...args]);
    assert.equal(r.code, 1);
    assert.match(r.text, /"apps" is no input: write it as name=value\. Nothing was run\./);
  }
  assert.equal((await v.read<unknown[]>('ListActivity', { operation: 'RunWorkflow' })).length, 0);
  assert.equal((await cliOf(['workflow', 'run', 'cli-in', 'apps=web-1'])).code, 0);
  const { id } = await v.write('CreateApp', { name: 'cli-template', config: {} });
  await v.write('UpdateResourceDetails', { target: { type: 'App', id }, template: true });
  assert.doesNotMatch((await cliOf(['app', 'stop', 'cli-template'])).text, /No app named/);
  assert.match((await cliOf(['app', 'stop', 'cli-nothing'])).text, /No app named cli-nothing/);
});

test('with nobody to answer, what asks says what is missing and exits 1; a file that is not there is a sentence', async () => {
  const cases: [string[], RegExp, string?][] = [
    [['login', v.url], /No username given/],
    [['login', v.url], /No password given/, 'admin\n'],
    [['login', v.url], /No password given/, 'admin'],
    [['import', 'portainer', '--from', 'http://127.0.0.1:1', '--dry-run'], /No key given/],
    [['decrypt-backup', 'x.vgb', '--key-file', '/nonexistent/key'], /The key file cannot be read: ENOENT/],
    [['secrets', 'import', '/nonexistent/env', '--env', 'base'], /The file cannot be read: ENOENT/],
  ];
  for (const [args, says, input] of cases) {
    const r = await cliOf(args, {}, input);
    assert.equal(r.code, 1, `${args.join(' ')}: ${r.text}`);
    assert.match(r.text, says);
    assert.doesNotMatch(r.text, /unsettled|\n +at /);
  }
});
