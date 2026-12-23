/**
 * A command run in a container whatever its length (a terminal's line holds only so much), and a build started the
 * moment a cancelled one has ended.
 *
 *   node --test packages/core/test/long-commands-and-rebuilds.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { dind } from './dind.ts';
import { ensure } from './images.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `lcr-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600', VIGIL_CARE_ONLY: P } });
});
after(async () => {
  await v?.stop();
  const made = dind('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', `${P}again`).split('\n').filter(Boolean);
  for (const args of [...['sh', 'ash', 'bash'].map((x) => ['rm', '-f', `${P}${x}`]), ...made.map((x) => ['rmi', '-f', x])])
    try {
      dind(...args);
    } catch {
      // it was not made
    }
});

test('a long command in a container runs whole, in a new session and in one that is there', { timeout: 180_000 }, async () => {
  for (const [shell, image] of [
    ['sh', 'busybox:1.37'],
    ['ash', 'alpine'],
    ['bash', 'node:22-bookworm-slim'],
  ] as const) {
    ensure(image);
    const container = `${P}${shell}`;
    dind('run', '-d', '--init', '--name', container, image, 'sleep', '3600');
    for (const n of [10, 1_000, 3_000, 10_000, 3_000]) {
      // quotes, a dollar, tabs, more than one line and letters of several bytes, wherever the line is parted
      const word = `it's "é"\t$HOME \\ \n\t\t`;
      const text = word.repeat(Math.ceil(n / word.length));
      const command = `cat <<'END' | md5sum; X=${n}; echo "kept $X"; (exit 7)\n${text}\nEND`;
      const want = (await import('node:crypto')).createHash('md5').update(`${text}\n`).digest('hex');
      const r = await Promise.race([
        v.write('ExecuteContainerExec', { server: 'local', container, command }),
        sleep(20_000).then(() => 'still running after 20 s'),
      ]);
      assert.equal(typeof r, 'object', `${image}, ${n} characters: ${JSON.stringify(r)}`);
      assert.match(JSON.stringify(r), new RegExp(want), `${image}, ${n} characters: ${JSON.stringify(r).slice(0, 500)}`);
    }
  }
});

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
