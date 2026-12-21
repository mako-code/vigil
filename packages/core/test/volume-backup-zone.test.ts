/**
 * A volume backup rule's schedule is checked, when the rule is saved, in Core's timezone (VIGIL_TIMEZONE), the zone
 * the rule then runs in, never the host's. A Core whose zone no schedule can be read in refuses the rule with that
 * reason instead of saving one that would never run. A Core on a free port with its agent on the dind; nothing is
 * backed up.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN, startCore, type Vigil } from './helpers.ts';

const ZONE = 'Nowhere/Vigil_Test';
let v: Vigil;

before(async () => {
  v = await startCore({ env: { VIGIL_TIMEZONE: ZONE } });
});
after(async () => {
  await v?.stop();
});

test("a backup rule's schedule is read in Core's timezone when it is saved, as it runs", async () => {
  const sid = (await v.read<any[]>('ListServers'))[0].id;
  for (const [schedule, schedule_format] of [
    ['0 3 * * *', 'Cron'],
    ['every day at 03:00', 'English'],
  ] as const)
    await assert.rejects(
      v.write('UpdateVolumeBackupSettings', {
        server: sid,
        rules: [{ volumes: `vbz-${RUN}-*`, schedule, schedule_format, destination: 'local' }],
      }),
      (e: Error) => /400/.test(e.message) && /cannot read the schedule/.test(e.message) && e.message.includes(ZONE),
      schedule,
    );
});
