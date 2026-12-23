/**
 * A volume backup rule's schedule is checked, when the rule is saved, in the timezone it then runs in. With a
 * VIGIL_TIMEZONE nobody can read, Core goes by the system's zone, saves the rule in it and says so in Diagnostics; no
 * schedule is refused, and none is kept that would never run. A Core on a free port with its agent on the dind; nothing
 * is backed up.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN, startCore, type Vigil } from './helpers.ts';

let v: Vigil;

before(async () => {
  v = await startCore({ env: { VIGIL_TIMEZONE: 'Nowhere/Vigil_Test', TZ: 'Asia/Tokyo', VIGIL_REACH_PROBE_URL: 'http://127.0.0.1:1' } });
});
after(async () => {
  await v?.stop();
});

test("a backup rule's schedule is read in the timezone Core goes by, also when VIGIL_TIMEZONE is none", async () => {
  const sid = (await v.read<any[]>('ListServers'))[0].id;
  const rule = { volumes: `vbz-${RUN}-*`, destination: 'local' };
  for (const [schedule, schedule_format] of [
    ['0 3 * * *', 'Cron'],
    ['every day at 03:00', 'English'],
  ] as const)
    await v.write('UpdateVolumeBackupSettings', { server: sid, rules: [{ ...rule, schedule, schedule_format }] });
  // one that never comes is still refused
  await assert.rejects(
    v.write('UpdateVolumeBackupSettings', { server: sid, rules: [{ ...rule, schedule: '0 3 31 2 *', schedule_format: 'Cron' }] }),
    /400/,
  );
  const { core } = await v.read<any>('GetDiagnostics');
  assert.deepEqual(core.ignored_settings, [{ name: 'VIGIL_TIMEZONE', value: 'Nowhere/Vigil_Test', used: 'Asia/Tokyo' }]);
});
