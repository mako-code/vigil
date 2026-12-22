/**
 * Sandboxes against a real Core (port 9261) whose embedded agent drives a stand-in msb (packages/core/test/fake-msb.ts):
 * no KVM needed. The lifecycle (DeploySandbox, StopSandbox, StartSandbox, RestartSandbox, DestroySandbox), a command
 * streamed into its run (RunSandboxCommand), env interpolation with secrets that never come back, logs, metrics,
 * inspect, the server's capability and its unmanaged sandboxes, the SandboxStopped alert (and its silence when Vigil
 * stopped it), terminals through msb exec -t, permissions inherited from the server, YAML export, and deleting.
 *
 *   node --test packages/core/test/sandboxes.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';
import { fakeMsb } from './fake-msb.ts';

const fake = fakeMsb(join(mkdtempSync(join(tmpdir(), 'vigil-msb-core-')), 'msb'));
let v: Vigil;
const SECRET = 'sb-secret-value-9f3a';

before(async () => {
  v = await startCore({ port: 9261, env: { VIGIL_MSB_BIN: fake.bin, VIGIL_MSB_HYPERVISOR: 'assume' }, approveSignUps: true });
  await v.write('CreateSecret', { name: 'SB_SECRET', value: SECRET, is_secret: true });
});
after(async () => {
  await v?.stop();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => Promise<boolean>, ms = 20_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await f().catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
};
const listed = async (name: string) => (await v.read<any[]>('ListSandboxes')).find((x) => x.name === name);
const sandboxAlerts = async (id: string) =>
  ((await v.read<any>('ListAlerts', { limit: 200 })) as any[]).filter((a) => a.type === 'SandboxStopped' && a.target.id === id);
/** a sandbox made with msb by hand, outside Vigil */
const byHand = (name: string) => execFileSync(fake.bin, ['create', '--name', name, 'alpine'], { stdio: 'ignore' });

test("a server's microsandbox: version, hypervisor, doctor; where a sandbox can go", async () => {
  const m = await v.read<any>('GetServerMicrosandbox', { server: 'local', fresh: true });
  assert.equal(m.connected, true);
  assert.equal(m.capability.installed, true);
  assert.equal(m.capability.available, true);
  assert.equal(m.capability.version, '0.7.16');
  assert.ok(m.capability.doctor.rows.some((r: any) => r.label === 'KVM device'));
  const servers = await v.read<any[]>('ListMicrosandboxServers');
  assert.equal(servers.find((s) => s.name === 'local')?.available, true);
});

test('settings are checked when saved: ports, mounts, names, network destinations', async () => {
  await assert.rejects(
    v.write('CreateSandbox', { name: 'vigil-test-bad', config: { server_id: 'local', ports: '80' } }),
    /not a port msb takes/,
  );
  await assert.rejects(
    v.write('CreateSandbox', { name: 'vigil-test-bad', config: { server_id: 'local', mounts: 'rel/path:/x' } }),
    /not a mount/,
  );
  await assert.rejects(
    v.write('CreateSandbox', { name: 'vigil-test-bad', config: { server_id: 'local', sandbox_name: 'has space' } }),
    /not a sandbox name/,
  );
  await assert.rejects(
    v.write('CreateSandbox', {
      name: 'vigil-test-bad',
      config: { server_id: 'local', network: { enabled: false, allow: ['a.com,allow@any'] } },
    }),
    /Not a network destination/,
  );
  await assert.rejects(v.write('CreateSandbox', { name: 'vigil-test-bad', config: { server_id: 'nowhere' } }), /no server named nowhere/);
});

test('deploy, run a command, logs, metrics, inspect: secrets interpolated going in and hidden coming back', async () => {
  const sb = await v.write<any>('CreateSandbox', {
    name: 'vigil-test-one',
    config: {
      server_id: 'local',
      image: 'alpine',
      environment: 'GREETING=hello\nTOKEN=${{ secrets.SB_SECRET }}',
      ports: '18080:80',
      memory_mib: 256,
      workdir: '/work',
    },
  });
  // stored and returned as written
  assert.equal(sb.config.environment, 'GREETING=hello\nTOKEN=${{ secrets.SB_SECRET }}');
  // (Unknown until Core has read the server's list for the first time, on its first poll)
  await until('not deployed', async () => (await listed('vigil-test-one')).state === 'NotDeployed');
  const u = await v.run('DeploySandbox', { sandbox: sb.id });
  assert.ok(u.success, v.logsOf(u));
  assert.ok(!JSON.stringify(u).includes(SECRET), 'the secret never shows in the update');
  await until('running', async () => (await listed('vigil-test-one'))?.state === 'Running');
  const item = await listed('vigil-test-one');
  assert.equal(item.info.sandbox_name, 'vigil-test-one');
  assert.deepEqual(item.info.ports, ['127.0.0.1:18080->80/tcp']);
  // msb got the value, in its runtime config (not on its command line), and the sandbox says which resource made it
  assert.ok(fake.state().confs.some((c) => JSON.parse(c).env.TOKEN === SECRET));
  assert.ok(!fake.calls().some((c) => c.join(' ').includes(SECRET)));
  assert.equal(fake.state().sandboxes['vigil-test-one']!.labels['vigil.sandbox'], sb.id);

  const r = await v.run('RunSandboxCommand', {
    sandbox: sb.id,
    command: 'echo "token=$TOKEN"; echo greeting-$GREETING; echo oops >&2; exit 2',
  });
  assert.equal(r.success, false, 'exit 2 is a failed run');
  const text = v.logsOf(r);
  assert.match(text, /Run \(exit 2\)/);
  assert.match(text, /greeting-hello/);
  assert.match(text, /token=«secret»/);
  assert.match(text, /oops/);
  assert.ok(!JSON.stringify(r).includes(SECRET));
  // a ${{ secrets.NAME }} in the command itself is the executor's text, run as written (the sandbox's own
  // environment holds what its saver gave it)
  const named = await v.run('RunSandboxCommand', {
    sandbox: sb.id,
    command: 'test \'${{ secrets.SB_SECRET }}\' = "$TOKEN" && echo same || echo as-written',
  });
  assert.ok(named.success, v.logsOf(named));
  assert.match(v.logsOf(named), /as-written/);
  assert.ok(!JSON.stringify(named).includes(SECRET));
  const ok = await v.run('RunSandboxCommand', { sandbox: sb.id, command: 'pwd' });
  assert.ok(ok.success, v.logsOf(ok));
  assert.match(v.logsOf(ok), /guest\/vigil-test-one\/work/, 'the sandbox’s workdir');

  const log = await v.read<any[]>('GetSandboxLog', { sandbox: sb.id, tail: 100 });
  assert.ok(log.some((l) => l.text === 'greeting-hello'));
  assert.ok(log.some((l) => l.text === 'token=«secret»'));
  assert.ok(!JSON.stringify(log).includes(SECRET));
  const found = await v.read<any[]>('SearchSandboxLog', { sandbox: sb.id, terms: ['greeting'] });
  assert.deepEqual(
    found.map((l) => l.text),
    ['greeting-hello'],
  );
  const m = await v.read<any>('GetSandboxStats', { sandbox: sb.id });
  assert.equal(m.memory_limit_bytes, 256 * 1048576);
  const insp = await v.read<any>('InspectSandbox', { sandbox: sb.id });
  assert.ok(!JSON.stringify(insp).includes(SECRET));
  assert.ok(insp.config.env.some((e: any) => e.key === 'TOKEN' && e.value === '«secret»'));
  const st = await v.read<any>('GetSandboxStatus', { sandbox: sb.id });
  assert.equal(st.state, 'Running');
  assert.deepEqual(st.ports, [{ bind: '127.0.0.1', host: 18080, guest: 80, protocol: 'tcp', public: false }]);
  assert.equal(st.capability.version, '0.7.16');
});

test('stop, start and restart are quiet; a crash nobody asked for is a SandboxStopped alert', async () => {
  const sb = await v.read<any>('GetSandbox', { sandbox: 'vigil-test-one' });
  const s = await v.run('StopSandbox', { sandbox: sb.id });
  assert.ok(s.success, v.logsOf(s));
  assert.equal((await listed('vigil-test-one')).state, 'Stopped', 'the state is right when the update ends');
  const st = await v.run('StartSandbox', { sandbox: sb.id });
  assert.ok(st.success, v.logsOf(st));
  assert.equal((await listed('vigil-test-one')).state, 'Running');
  const re = await v.run('RestartSandbox', { sandbox: sb.id });
  assert.ok(re.success, v.logsOf(re));
  // a crash right after Vigil's own restart is still in its quiet window
  fake.crash('vigil-test-one', 'Crashed');
  await until('crashed', async () => (await listed('vigil-test-one'))?.state === 'Crashed');
  await sleep(2500);
  assert.equal((await sandboxAlerts(sb.id)).length, 0, 'a stop Vigil asked for is no alert');
  // start it again, let the quiet window pass, then it crashes on its own
  assert.ok((await v.run('StartSandbox', { sandbox: sb.id })).success);
  await sleep(16_000);
  fake.crash('vigil-test-one', 'Crashed');
  await until('the alert', async () => (await sandboxAlerts(sb.id)).length === 1);
  const [a] = await sandboxAlerts(sb.id);
  assert.equal(a.level, 'Critical');
  assert.equal(a.data.to, 'Crashed');
  assert.equal(a.data.server_name, 'local');
  assert.equal(a.resolved, true, 'an event: recorded resolved');
  // with an idle timeout, a plain stop is what it was told to do
  assert.ok((await v.run('StartSandbox', { sandbox: sb.id })).success);
  await v.write('UpdateSandbox', { sandbox: sb.id, config: { idle_timeout_minutes: 5 } });
  await sleep(16_000);
  fake.crash('vigil-test-one', 'Stopped');
  await until('stopped', async () => (await listed('vigil-test-one'))?.state === 'Stopped');
  await sleep(2500);
  assert.equal((await sandboxAlerts(sb.id)).length, 1, 'no second alert for a stop its idle timeout explains');
});

test("unmanaged sandboxes: a server lists them; one of the same name is only replaced with the server's grant", async () => {
  byHand('vigil-test-handmade');
  await until('the hand-made one listed', async () =>
    (await v.read<any>('ListServerSandboxes', { server: 'local' })).sandboxes.some((x: any) => x.name === 'vigil-test-handmade'),
  );
  const l = await v.read<any>('ListServerSandboxes', { server: 'local' });
  assert.equal(l.available, true);
  const hand = l.sandboxes.find((x: any) => x.name === 'vigil-test-handmade');
  assert.equal(hand.managed, false);
  assert.equal(hand.state, 'Running');
  const mine = l.sandboxes.find((x: any) => x.name === 'vigil-test-one');
  assert.equal(mine.managed, true);
  assert.equal(mine.sandbox, 'vigil-test-one');

  // a user who may make sandboxes but holds nothing on the server beyond Attach
  const bob = await v.as('sb-bob', 'sb-bob-password-1');
  const users = await v.read<any[]>('ListUsers');
  const bobId = users.find((u) => u.username === 'sb-bob').id;
  const local = (await v.read<any[]>('ListServers'))[0];
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: bobId },
    resource_target: { type: 'Server', id: local.id },
    permission: { level: 'View', specific: ['Attach'] },
  });
  const his = await bob.write<any>('CreateSandbox', {
    name: 'bob-box',
    config: { server_id: local.id, sandbox_name: 'vigil-test-handmade' },
  });
  await assert.rejects(
    bob
      .execute('DeploySandbox', { sandbox: his.id })
      .then((u: any) => v.waitUpdate(u.id))
      .then((u: any) => {
        if (!u.success) throw new Error(v.logsOf(u));
      }),
    /did not create it|403/,
  );
  assert.equal(fake.state().sandboxes['vigil-test-handmade']!.image, 'alpine', 'the hand-made sandbox is untouched');
  // his own, under a free name, he deploys; its terminal and commands need Terminal (on it, or from the server)
  await bob.write('UpdateSandbox', { sandbox: his.id, config: { sandbox_name: 'vigil-test-bob' } });
  const d = await bob.execute<any>('DeploySandbox', { sandbox: his.id });
  assert.ok((await v.waitUpdate(d.id)).success);
  // the creator holds every specific on what he made
  const ran = await bob.execute<any>('RunSandboxCommand', { sandbox: his.id, command: 'echo bobs' });
  assert.ok((await v.waitUpdate(ran.id)).success);
  // someone with Operate only (no Terminal, no Logs) runs it but cannot get inside or read its logs
  const eve = await v.as('sb-eve', 'sb-eve-password-1');
  const eveId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'sb-eve').id;
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: eveId },
    resource_target: { type: 'Sandbox', id: his.id },
    permission: { level: 'Operate' },
  });
  const stop = await eve.execute<any>('StopSandbox', { sandbox: his.id });
  assert.ok((await v.waitUpdate(stop.id)).success);
  await assert.rejects(
    eve
      .execute('RunSandboxCommand', { sandbox: his.id, command: 'id' })
      .then((u: any) => v.waitUpdate(u.id))
      .then((u: any) => {
        if (!u.success) throw new Error(v.logsOf(u));
      }),
    /Terminal/,
  );
  await assert.rejects(eve.read('GetSandboxLog', { sandbox: his.id }), /403/);
  // Terminal and Logs on the server are inherited by the sandboxes on it
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: eveId },
    resource_target: { type: 'Server', id: local.id },
    permission: { level: 'View', specific: ['Terminal', 'Logs'] },
  });
  assert.ok(Array.isArray(await eve.read('GetSandboxLog', { sandbox: his.id })));
  await assert.rejects(eve.read('ListServerSandboxes', { server: 'nope' }), /404/);
});

test('a terminal in a sandbox goes through msb exec -t', async () => {
  const sb = await v.read<any>('GetSandbox', { sandbox: 'vigil-test-one' });
  if ((await listed('vigil-test-one')).state !== 'Running') assert.ok((await v.run('StartSandbox', { sandbox: sb.id })).success);
  const r = await v.write<any>('ExecuteSandboxExec', { sandbox: sb.id, command: 'echo in-the-vm-$((40+2))' });
  assert.equal(r.exit_code, 0);
  assert.match(r.output, /in-the-vm-42/);
  const terms = await v.read<any[]>('ListTerminals', { target: { type: 'Sandbox', params: { sandbox: sb.id } } });
  assert.equal(terms[0].target.type, 'Sandbox');
  assert.ok(fake.calls().some((c) => c[0] === 'exec' && c.includes('-t') && c.includes('vigil-test-one')));
  await v.write('DeleteTerminal', { target: { type: 'Sandbox', params: { sandbox: sb.id } }, terminal: terms[0].name });
});

test('YAML: a sandbox exports as a Sandbox document', async () => {
  const { yaml } = await v.read<any>('ExportResources', {
    targets: [{ type: 'Sandbox', id: (await v.read<any>('GetSandbox', { sandbox: 'vigil-test-one' })).id }],
  });
  assert.match(yaml, /^kind: Sandbox\nname: vigil-test-one$/m);
  assert.match(yaml, /\$\{\{ secrets\.SB_SECRET \}\}/, 'as written: the secret by name');
  assert.ok(!yaml.includes(SECRET));
});

test('destroy takes the microVM; deleting the resource takes what it made, never a hand-made one', async () => {
  const sb = await v.read<any>('GetSandbox', { sandbox: 'vigil-test-one' });
  const d = await v.run('DestroySandbox', { sandbox: sb.id });
  assert.ok(d.success, v.logsOf(d));
  assert.equal(fake.state().sandboxes['vigil-test-one'], undefined);
  assert.equal((await listed('vigil-test-one')).state, 'NotDeployed');
  const again = await v.run('DestroySandbox', { sandbox: sb.id });
  assert.ok(again.success);
  assert.match(v.logsOf(again), /already gone/);
  await assert.rejects(
    v.run('StartSandbox', { sandbox: sb.id }).then((u) => {
      if (!u.success) throw new Error(v.logsOf(u));
    }),
    /Deploy it first/,
  );
  // deploy and delete: the resource takes its sandbox with it
  assert.ok((await v.run('DeploySandbox', { sandbox: sb.id })).success);
  await v.write('DeleteSandbox', { sandbox: sb.id });
  assert.equal(fake.state().sandboxes['vigil-test-one'], undefined);
  // a resource pointed at a hand-made sandbox's name never deployed it: deleting it leaves that one alone
  const other = await v.write<any>('CreateSandbox', {
    name: 'vigil-test-pointer',
    config: { server_id: 'local', sandbox_name: 'vigil-test-handmade' },
  });
  await v.write('DeleteSandbox', { sandbox: other.id });
  assert.ok(fake.state().sandboxes['vigil-test-handmade'], 'the hand-made sandbox is still there');
  execFileSync(fake.bin, ['rm', '--force', 'vigil-test-handmade'], { stdio: 'ignore' });
});
