/**
 * msb installed after Core first looked for it is used at once, and a command that prints one long line comes back whole
 * (the agent once ended on it). The stand-in msb (fake-msb.ts), no KVM.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';
import { fakeMsb } from './fake-msb.ts';

const dir = mkdtempSync(join(tmpdir(), 'vigil-msb-late-'));
const fake = fakeMsb(join(dir, 'msb'));
let v: Vigil;
before(async () => {
  renameSync(fake.bin, `${fake.bin}.away`);
  v = await startCore({ env: { VIGIL_MSB_BIN: fake.bin, VIGIL_MSB_HYPERVISOR: 'assume' } });
});
after(async () => {
  await v?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test('msb installed later is found by the next deploy, and a long line of output comes back whole', { timeout: 60_000 }, async () => {
  const sid = (await v.read<any[]>('ListServers'))[0].id;
  assert.equal((await v.read<any>('GetServerMicrosandbox', { server: sid })).capability.available, false);
  const sb = await v.write<any>('CreateSandbox', { name: 'late', config: { server_id: sid, image: 'alpine' } });
  const none = await v.run('DeploySandbox', { sandbox: sb.id });
  assert.equal(none.success, false);
  renameSync(`${fake.bin}.away`, fake.bin);
  const u = await v.run('DeploySandbox', { sandbox: sb.id });
  assert.ok(u.success, v.logsOf(u));
  const r = await v.run('RunSandboxCommand', {
    sandbox: sb.id,
    command: "echo first; head -c 20000 /dev/zero | tr '\\0' a; echo; echo last",
  });
  assert.ok(r.success, v.logsOf(r));
  assert.equal(r.logs.at(-1).stdout, `first\n${'a'.repeat(20_000)}\nlast\n`);
  assert.doesNotMatch(v.output(), /panic:|agent stopped/);
});
