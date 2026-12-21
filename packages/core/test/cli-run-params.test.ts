/** `vigil run` against a real Core: a param the call does not take stops it before anything runs, with the one that was meant. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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
