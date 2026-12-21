/**
 * An app's stop and down take the stop's timeout and hand it to compose as -t. Against a real Core on the shared dind;
 * everything it makes is named cln-<run>-… and removed at the end.
 *
 *   node --test packages/core/test/app-stop-timeout.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { ensure } from './images.ts';

const P = `cln-${RUN}-`;
let v: Vigil;
const made: { type: 'App'; id: string }[] = [];
const commands = (u: any) => (u.logs ?? []).map((l: any) => String(l.command ?? '')).join('\n');

before(async () => {
  ensure('busybox:1.37');
  v = await startCore({});
});
after(async () => {
  for (const m of made.reverse()) await v.run('DestroyApp', { app: m.id, timeout_s: 0 }).catch(() => {});
  await v?.stop();
});

test("an app's stop and down take timeout_s (0 included) and hand it to compose as -t", async () => {
  const s = await v.write('CreateApp', {
    name: `${P}app`,
    config: { server_id: 'local', compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n' },
  });
  made.push({ type: 'App', id: s.id });
  const up = await v.run('DeployApp', { app: s.id });
  assert.ok(up.success, v.logsOf(up));
  const stop = await v.run('StopApp', { app: s.id, timeout_s: 0 });
  assert.ok(stop.success, v.logsOf(stop));
  assert.match(commands(stop), /compose .*stop -t 0/);
  const down = await v.run('DestroyApp', { app: s.id, timeout_s: 2 });
  assert.ok(down.success, v.logsOf(down));
  assert.match(commands(down), /compose .*down -t 2/);
});
