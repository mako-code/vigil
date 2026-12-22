/**
 * A build started the moment a cancelled one has ended.
 *
 *   node --test packages/core/test/long-commands-and-rebuilds.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `lcr-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600', VIGIL_CARE_ONLY: P } });
});
after(() => v?.stop());

test('a build started the moment a cancelled one has ended finds its Dockerfile', { timeout: 180_000 }, async () => {
  const b = await v.write('CreateBuild', {
    name: `${P}again`,
    config: {
      server_id: 'local',
      dockerfile: `FROM busybox:1.37\nRUN echo ${RUN} ${Date.now()}; sleep 8\nCMD ["sleep", "3600"]\n`,
      image_name: `${P}again`,
    },
  });
  const first = await v.execute('RunBuild', { build: b.id });
  await sleep(3_000);
  await v.run('CancelBuild', { build: b.id });
  assert.equal((await v.waitUpdate(first.id)).success, false);
  const u = await v.run('RunBuild', { build: b.id });
  assert.ok(u.success, v.logsOf(u));
});
