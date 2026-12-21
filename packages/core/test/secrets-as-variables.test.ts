/**
 * A real Core with its own agent.
 *
 * A secret reaches a command as an environment variable of that one process, never as text in it. Every kind of
 * command Vigil runs on a server is given a value written to run lines of its own (an app's before- and after-deploy
 * commands and its command wrapper, a build's before-build command, a workflow checkout's commands, a sandbox's
 * command): the command reads the value as it was set, nothing of it runs, it is not on the process's command line,
 * and it is in no run, no audit event, not in the database and not in what Core prints.
 * There is one session key: nothing hashed under another key signs anybody in.
 * Core's /agent/ws refuses a request that names an Origin.
 *
 * On the dind: one app, `p27-<run>-app` (busybox:1.37), taken down at the end. The sandbox is the stand-in msb's.
 *
 *   node --test packages/core/test/secrets-as-variables.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DIND } from './dind.ts';
import { fakeMsb } from './fake-msb.ts';
import { gitHost } from './git-http.ts';
import { RUN, startCore } from './helpers.ts';
import { ensure as ensureImage } from './images.ts';

const P = `p27-${RUN}`;
const out = mkdtempSync(join(tmpdir(), 'vigil-p27-'));
const ran = join(out, 'RAN');
const fake = fakeMsb(join(out, 'msb'));
const git = await gitHost();
git.repo('p27/tools', { main: { 'README.md': 'tools\n' } });
const v = await startCore({ env: { VIGIL_MSB_BIN: fake.bin, VIGIL_MSB_HYPERVISOR: 'assume' } });
const docker = (...args: string[]) => {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
};
after(async () => {
  docker('compose', '-p', `${P}-app`, 'down', '--remove-orphans', '-t', '0');
  await v.stop();
  await git.close();
  rmSync(out, { recursive: true, force: true });
});

/**
 * A value that runs `touch <ran>` wherever a shell reads it as text: after a quote of either kind, as a command of
 * its own, in a substitution, on a line of its own. NEEDLE is what is looked for afterwards, in every place a value
 * could have been kept or printed.
 */
const NEEDLE = `P27NEEDLE${randomUUID().replaceAll('-', '')}`;
const VALUE = `${NEEDLE}'; touch ${ran}; ' "; touch ${ran}; " $(touch ${ran}) \`touch ${ran}\` ; touch ${ran}\ntouch ${ran}\n#two  spaces *`;
const REF = "${{ secrets['/p27/V'] }}";

// someone who looks after one folder of secrets and nothing else: no app, no build, no workflow, no server
const evePassword = `${P}-eve-password-1`;
const eveUser = await v.write<any>('CreateLocalUser', { username: `${P}-eve`, password: evePassword });
const eve = await v.as(`${P}-eve`, evePassword);
await v.write('SetSecretGrant', { subject: { type: 'User', id: eveUser.id }, pattern: '*:/p27/**', level: 'Manage' });
await eve.write('CreateSecret', { path: '/p27', name: 'V', value: VALUE, is_secret: true });

/** what a command of this kind does: write the value it was given, and its own command line, where the test reads them */
const probe = (kind: string) =>
  `printf %s ${REF} > ${out}/${kind}.got\nprintf %s "in quotes: ${REF}" > ${out}/${kind}.quoted\nps -ww -o args= -p $$ > ${out}/${kind}.argv`;
function ranAsData(kind: string, log: string) {
  assert.equal(existsSync(ran), false, `${kind}: the secret's value ran as code on the server\n${log}`);
  assert.ok(existsSync(`${out}/${kind}.got`), `${kind}: the command did not run\n${log}`);
  assert.equal(readFileSync(`${out}/${kind}.got`, 'utf8'), VALUE, `${kind}: the command did not read the value as it was set\n${log}`);
  assert.equal(readFileSync(`${out}/${kind}.quoted`, 'utf8'), `in quotes: ${VALUE}`, `${kind}: in double quotes`);
  const argv = readFileSync(`${out}/${kind}.argv`, 'utf8');
  assert.ok(argv.includes('VIGIL_SECRET_p27_V'), `${kind}: the process's command line does not name the variable: ${argv}`);
  assert.ok(!argv.includes(NEEDLE) && !argv.includes('touch'), `${kind}: the value is on the process's command line: ${argv}`);
}
/** the value in nothing Vigil keeps or answers: this run, Activity, the audit log, the database's bytes, Core's own output */
async function keptNowhere(kind: string, runs: any[]) {
  for (const u of runs) assert.ok(!JSON.stringify(u).includes(NEEDLE), `${kind}: the value is in its run:\n${v.logsOf(u)}`);
  const activity = await v.read<any[]>('ListActivity', { limit: 200 });
  for (const a of activity)
    assert.ok(!JSON.stringify(await v.read('GetRun', { id: a.id })).includes(NEEDLE), `${kind}: the value is in Activity (${a.operation})`);
  assert.ok(!JSON.stringify(await v.read('ListAuditEvents', { limit: 500 })).includes(NEEDLE), `${kind}: the value is in the audit log`);
  for (const f of ['vigil.db', 'vigil.db-wal']) {
    if (existsSync(join(v.dataDir, f))) assert.ok(!readFileSync(join(v.dataDir, f)).includes(NEEDLE), `${kind}: the value is in ${f}`);
  }
  assert.ok(!v.output().includes(NEEDLE), `${kind}: Core printed the value`);
}

test("an app's before- and after-deploy commands and its command wrapper read a secret as a variable: a value with quotes, $( ), backticks, ; and line breaks is data, never shell on the server", async () => {
  ensureImage('busybox:1.37');
  const app = await v.write<any>('CreateApp', {
    name: `${P}-app`,
    config: {
      server_id: 'local',
      pull: false,
      compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
      before_deploy: { path: '', command: probe('before') },
      after_deploy: { path: '', command: `#!/bin/sh\n${probe('after')}\n`, shell_mode: true },
      command_wrapper: `printf %s ${REF} > ${out}/wrapper.got; printf %s "in quotes: ${REF}" > ${out}/wrapper.quoted; ps -ww -o args= -p $$ > ${out}/wrapper.argv; \${{ command }}`,
    },
  });
  const u = await v.run('DeployApp', { app: app.id });
  const log = v.logsOf(u);
  assert.equal(existsSync(ran), false, `the secret's value ran as code on the server\n${log}`);
  assert.ok(u.success, log);
  for (const kind of ['before', 'after', 'wrapper']) ranAsData(kind, log);
  // what the run shows of a command is the variable's name, as the app's owner would write it
  assert.match(log, /VIGIL_SECRET_p27_V/);
  assert.match(docker('ps', '--format', '{{.Names}}'), new RegExp(`${P}-app-app-1`));
  await keptNowhere('app', [u]);
  // stored and returned as written
  assert.equal((await v.read<any>('GetApp', { app: app.id })).config.before_deploy.command, probe('before'));
});

test("a build's before-build command reads a secret as a variable", async () => {
  const b = await v.write<any>('CreateBuild', {
    name: `${P}-build`,
    config: { server_id: 'local', dockerfile: 'FROM busybox:1.37\n', before_build: { path: '', command: `${probe('build')}\nexit 3` } },
  });
  // the command ends the build before anything is built: only the command is looked at
  const u = await v.run('RunBuild', { build: b.id }, 120_000);
  const log = v.logsOf(u);
  assert.ok(
    u.logs.some((l: any) => l.stage === 'Pre build'),
    log,
  );
  ranAsData('build', log);
  await keptNowhere('build', [u]);
});

test("a workflow checkout's commands read a secret as a variable", async () => {
  const w = await v.write<any>('CreateWorkflow', {
    name: `${P}-checkout`,
    config: {
      steps: [
        {
          kind: 'checkout',
          name: 'Tools',
          server: 'local',
          git_provider: `127.0.0.1:${git.port}`,
          git_https: false,
          repo: 'p27/tools',
          branch: 'main',
          commands: probe('checkout'),
        },
      ],
    },
  });
  const u = await v.run('RunWorkflow', { workflow: w.id }, 60_000);
  const log = v.logsOf(u);
  assert.equal(existsSync(ran), false, `the secret's value ran as code on the server\n${log}`);
  assert.ok(u.success, log);
  ranAsData('checkout', log);
  await keptNowhere('checkout', [u]);
});

test("a sandbox's command reads a secret as a variable set at the head of its script, quoted whole: never text in the script, never on msb's command line", async () => {
  const name = 'vigil-test-p27';
  const sb = await v.write<any>('CreateSandbox', {
    name,
    config: {
      server_id: 'local',
      image: 'alpine',
      command: `printf %s ${REF} > ${out}/sandbox.got; printf %s "in quotes: ${REF}" > ${out}/sandbox.quoted`,
    },
  });
  const u = await v.run('DeploySandbox', { sandbox: sb.id });
  assert.ok(u.success, v.logsOf(u));
  // the stand-in keeps the script msb was handed (it starts no command of its own): run here as the sandbox would
  const script = fake.state().sandboxes[name]?.scripts?.['vigil-main'];
  assert.ok(script, `the command did not go in as a script: ${JSON.stringify(fake.calls().at(-1))}`);
  const file = join(out, 'sandbox-main.sh');
  writeFileSync(file, script, { mode: 0o700 });
  const r = spawnSync('sh', [file], { env: { PATH: process.env.PATH ?? '' }, encoding: 'utf8' });
  assert.equal(existsSync(ran), false, `the secret's value ran as code in the sandbox\n${script}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(`${out}/sandbox.got`, 'utf8'), VALUE);
  assert.equal(readFileSync(`${out}/sandbox.quoted`, 'utf8'), `in quotes: ${VALUE}`);
  assert.ok(!fake.calls().some((c) => c.join(' ').includes(NEEDLE)), "the value is on msb's command line");
  // a restart starts the command again through a script written into the sandbox: the same there
  rmSync(`${out}/sandbox.got`);
  const again = await v.run('RestartSandbox', { sandbox: sb.id });
  assert.ok(again.success, v.logsOf(again));
  const staged = join(fake.dir, 'guest', name, 'tmp', '.vigil-main.sh');
  assert.ok(existsSync(staged), `the command was not staged into the sandbox: ${JSON.stringify(fake.calls().slice(-3))}`);
  const r2 = spawnSync('sh', [staged], { env: { PATH: process.env.PATH ?? '' }, encoding: 'utf8' });
  assert.equal(existsSync(ran), false, 'the value ran as code when the command was started again');
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(readFileSync(`${out}/sandbox.got`, 'utf8'), VALUE);
  assert.ok(!fake.calls().some((c) => c.join(' ').includes(NEEDLE)), "the value is on msb's command line");
  await keptNowhere('sandbox', [u, again]);
  await v.run('DestroySandbox', { sandbox: sb.id }).catch(() => {});
});

test('a reference where a shell would evaluate what its variable holds is refused, by name: arithmetic, a here-document nothing is filled into', async () => {
  const b = await v.write<any>('CreateBuild', {
    name: `${P}-arith`,
    config: {
      server_id: 'local',
      dockerfile: 'FROM busybox:1.37\n',
      before_build: { path: '', command: `echo $(( ${REF} + 1 )) > ${out}/arith.got` },
    },
  });
  const u = await v.run('RunBuild', { build: b.id }, 120_000).catch((e) => ({ success: false, logs: [], error: String(e.message) }));
  assert.equal(u.success, false);
  assert.equal(existsSync(`${out}/arith.got`), false, 'the command ran');
  assert.match(JSON.stringify(u), /arithmetic/);
  assert.ok(!JSON.stringify(u).includes(NEEDLE));
  assert.equal(existsSync(ran), false);
});

test("a secret in a build's extra arguments is one argument, or a part of one: its value is never options of docker build", async () => {
  // what the value would do as words of its own: docker writes the image's id where the value says, on the server
  const written = join(out, 'INJECTED-iid');
  await eve.write('CreateSecret', { path: '/p27', name: 'NOTE', value: `x --iidfile ${written}`, is_secret: false });
  const name = `${P}-args`;
  const b = await v.write<any>('CreateBuild', {
    name,
    config: {
      server_id: 'local',
      image_name: name,
      dockerfile: 'FROM busybox:1.37\n',
      extra_args: ["--label p27.note=${{ secrets['/p27/NOTE'] }}"],
    },
  });
  try {
    const u = await v.run('RunBuild', { build: b.id }, 180_000);
    assert.equal(existsSync(written), false, `the value became options of docker build:\n${v.logsOf(u)}`);
    assert.ok(u.success, v.logsOf(u));
    // the label holds the value whole
    const images = docker('images', '--filter', 'label=p27.note', '--format', '{{.ID}}').split('\n').filter(Boolean);
    assert.ok(images.length >= 1, v.logsOf(u));
    assert.equal(docker('inspect', '-f', '{{index .Config.Labels "p27.note"}}', images[0]!).trim(), `x --iidfile ${written}`);
    // a value that would begin an argument with a dash is refused, by name: it would be an option of its own
    await eve.write('CreateSecret', { path: '/p27', name: 'FLAG', value: `--iidfile=${written}`, is_secret: false });
    await v.write('UpdateBuild', { build: b.id, config: { extra_args: ["${{ secrets['/p27/FLAG'] }}"] } });
    const f = await v.run('RunBuild', { build: b.id }, 180_000).catch((e) => ({ success: false, logs: [], error: String(e.message) }));
    assert.equal(existsSync(written), false, 'the value was an option of docker build');
    assert.equal(f.success, false);
    assert.match(JSON.stringify(f), /starts with a dash/);
  } finally {
    for (const id of docker('images', '--filter', 'label=p27.note', '--format', '{{.ID}}').split('\n').filter(Boolean))
      docker('rmi', '-f', id);
    for (const img of docker('images', '--format', '{{.Repository}}:{{.Tag}}')
      .split('\n')
      .filter((n) => n.includes(name)))
      docker('rmi', '-f', img);
  }
});

test('a value with a line break is refused in a Dockerfile written in Vigil: whoever may set a secret adds no instruction to a build', async () => {
  await eve.write('CreateSecret', {
    path: '/p27',
    name: 'BASE_NOTE',
    value: `x"\nRUN touch /p27-ran-in-the-build\nLABEL y="z`,
    is_secret: false,
  });
  const name = `${P}-dockerfile`;
  const b = await v.write<any>('CreateBuild', {
    name,
    config: { server_id: 'local', image_name: name, dockerfile: 'FROM busybox:1.37\nLABEL p27.df="${{ secrets[\'/p27/BASE_NOTE\'] }}"\n' },
  });
  try {
    const u = await v.run('RunBuild', { build: b.id }, 180_000).catch((e) => ({ success: false, logs: [], error: String(e.message) }));
    assert.equal(u.success, false, `the build ran with an instruction the value added:\n${v.logsOf(u)}`);
    assert.match(JSON.stringify(u), /BASE_NOTE.*line break.*a Dockerfile/s);
  } finally {
    for (const id of docker('images', '--filter', 'label=p27.df', '--format', '{{.ID}}').split('\n').filter(Boolean))
      docker('rmi', '-f', id);
  }
});

test('there is one session key: an API key whose hash was made under another key signs nobody in, and a session.key Core did not make is refused at start', async () => {
  const c = await startCore({ port: 9527, keep: true });
  const call = (port: number, headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${port}/api/v1/ListUsers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: '{}',
    }).then((r) => r.status);
  let again: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    const adminId = (await c.read<any[]>('ListUsers')).find((u) => u.username === 'admin').id;
    const made = await c.write<{ key: string; secret: string }>('CreateApiKey', { name: 'p27-today' });
    c.proc.kill('SIGTERM');
    if (c.proc.exitCode === null) await once(c.proc, 'exit');
    // an API key row whose hash was made under another key than this Core's session key
    const K = `p27-other-key-${randomUUID()}-${randomUUID()}`;
    const secret = `S-p27-${randomUUID()}`;
    const db = new DatabaseSync(join(c.dataDir, 'vigil.db'));
    db.prepare('INSERT INTO api_keys (key, secret_hash, user_id, name, created_at, expires) VALUES (?, ?, ?, ?, ?, 0)').run(
      'K-p27-before',
      createHmac('sha256', K).update(secret).digest('base64'),
      adminId,
      'p27-before',
      Date.now(),
    );
    db.close();
    again = await startCore({ port: 9527, keep: true, dataDir: c.dataDir });
    assert.equal(
      await call(again.port, { 'x-api-key': 'K-p27-before', 'x-api-secret': secret }),
      401,
      'an API key hashed under another key was taken',
    );
    // and it was not made today's on the way
    assert.equal(await call(again.port, { 'x-api-key': 'K-p27-before', 'x-api-secret': secret }), 401);
    const row = new DatabaseSync(join(c.dataDir, 'vigil.db'), { readOnly: true });
    assert.doesNotMatch(
      (row.prepare("SELECT secret_hash FROM api_keys WHERE key = 'K-p27-before'").get() as { secret_hash: string }).secret_hash,
      /^v2:/,
    );
    row.close();
    // a key made under today's session key works as ever
    assert.equal(await call(again.port, { 'x-api-key': made.key, 'x-api-secret': made.secret }), 200);
    again.proc.kill('SIGTERM');
    if (again.proc.exitCode === null) await once(again.proc, 'exit');
    again = undefined;

    // a session.key that is not one Core made: no start
    const keyFile = join(c.dataDir, 'keys', 'session.key');
    const today = readFileSync(keyFile, 'utf8');
    writeFileSync(keyFile, `${K}\n`, { mode: 0o600 });
    const started = await startCore({ port: 9527, keep: true, dataDir: c.dataDir }).then(
      (x) => x,
      (e: Error) => e,
    );
    if (!(started instanceof Error)) {
      again = started;
      assert.fail('Core started on a session key it did not make');
    }
    assert.match(started.message, /does not hold a session key/);
    assert.equal(readFileSync(keyFile, 'utf8'), `${K}\n`, 'the file was changed');
    writeFileSync(keyFile, today, { mode: 0o600 });
  } finally {
    again?.proc.kill('SIGTERM');
    if (again && again.proc.exitCode === null) await once(again.proc, 'exit');
    rmSync(c.dataDir, { recursive: true, force: true });
  }
});

test("Core's /agent/ws refuses a request that names an Origin before any handshake: a page opens no agent connection", async () => {
  const upgrade = (headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1',
        port: v.port,
        path: '/agent/ws',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': Buffer.from(randomUUID().slice(0, 16)).toString('base64'),
          ...headers,
        },
      });
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        resolve(res.statusCode ?? 0);
      });
      req.on('response', (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
  for (const origin of [`http://127.0.0.1:${v.port}`, 'https://evil.example', 'null', '']) {
    assert.equal(await upgrade({ Origin: origin }), 403, `a request with Origin ${JSON.stringify(origin)} was taken`);
  }
  // an agent names none, and is taken as far as the handshake
  assert.equal(await upgrade({}), 101);
});
