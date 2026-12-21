/**
 * A save with a limited API key is checked at save time: what runs on a server needs the key itself to reach that
 * server with Attach (quiet fields, links and alerts, stay savable); a person's save takes the app over from a key;
 * a deploy held up by a key says it is the key, and never blames the person.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { startCore, RUN, type Vigil } from './helpers.ts';
import { DIND } from './dind.ts';

const P = `lv4-${RUN}`;
let v: Vigil;
type Key = { key: string; secret: string };
const ids: Record<string, string> = {};

const keyCall =
  (k: Key) =>
  async <T = any>(kind: string, name: string, params: object = {}): Promise<T> => {
    const r = await fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
      body: JSON.stringify(params),
    });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${data?.error ?? text}`), { status: r.status });
    return data as T;
  };
const sleeper = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
const deployed = async (app: string) =>
  (await v.waitUpdate((await v.execute<{ id: string }>('DeployApp', { app })).id)) as { success: boolean; logs: { stderr?: string }[] };
const said = (u: any) => v.logsOf(u);

before(async () => {
  v = await startCore({});
  for (const n of ['one', 'tagged', 'all'])
    ids[n] = (
      await v.write('CreateApp', { name: `${P}-${n}`, config: { server_id: 'local', project_name: `${P}-${n}`, compose: sleeper } })
    ).id;
  ids.tag = (await v.write<{ id: string }>('CreateTag', { name: `${P}-t` })).id;
});
after(async () => {
  for (const n of ['one', 'tagged', 'all']) {
    try {
      execFileSync('docker', ['-H', DIND, 'compose', '-p', `${P}-${n}`, 'down', '--remove-orphans'], { stdio: 'ignore', input: '' });
    } catch {}
  }
  await v?.stop();
});

describe('a limited key saving an app', () => {
  it('a Manage key on one app: what runs is refused up front, naming the key and the server; links and alerts save', async () => {
    const one = keyCall(
      await v.write<Key>('CreateApiKey', { name: `${P} one`, access: 'Manage', resources: [{ type: 'App', id: ids.one }] }),
    );
    // the report's exact step: change pull with the key
    await assert.rejects(
      one('write', 'UpdateApp', { app: ids.one, config: { pull: false } }),
      (e: any) =>
        e.status === 403 && e.message.includes(`${P} one`) && /local/.test(e.message) && /can't change what runs there/.test(e.message),
    );
    await assert.rejects(one('write', 'UpdateApp', { app: ids.one, config: { compose: sleeper + '# x\n' } }), (e: any) => e.status === 403);
    await assert.rejects(one('write', 'RenameApp', { app: ids.one, name: `${P}-one2` }), (e: any) => e.status === 403);
    // quiet fields run nothing: they save, and the app keeps its runner
    await one('write', 'UpdateApp', { app: ids.one, config: { links: ['http://example.test'], alerts_on: false } });
    const s = await v.read<any>('GetApp', { app: ids.one });
    assert.deepEqual(s.config.links, ['http://example.test']);
    assert.ok(!s.info.saved_key, 'a quiet change leaves the runner as it was');
    // and the app still deploys, as the key and as admin
    const u = await deployed(ids.one);
    assert.equal(u.success, true, said(u));
  });

  it("an app a key can no longer run says it is the key, and a person's save takes it over", async () => {
    // the key reaches the app and the server by a tag, so its save is accepted and it becomes the runner
    await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.tagged }, tags: [ids.tag] });
    await v.write('UpdateResourceDetails', { target: { type: 'Server', id: 'local' }, tags: [ids.tag] });
    const k = keyCall(await v.write<Key>('CreateApiKey', { name: `${P} tagged`, access: 'Manage', tags: [ids.tag] }));
    await k('write', 'UpdateApp', { app: ids.tagged, config: { pull: false } });
    assert.ok((await v.read<any>('GetApp', { app: ids.tagged })).info.saved_key, 'the key runs it');
    // the server leaves the key's reach: the state the report found
    await v.write('UpdateResourceDetails', { target: { type: 'Server', id: 'local' }, tags: [] });
    const failed = await deployed(ids.tagged);
    assert.equal(failed.success, false);
    assert.match(said(failed), new RegExp(`API key ${P} tagged`));
    assert.doesNotMatch(said(failed), /admin, who last saved/, 'never says admin lacks what admin has');
    // admin saves it: admin takes it over, the key mark goes, it deploys
    await v.write('UpdateApp', { app: ids.tagged, config: { pull: true } });
    assert.ok(!(await v.read<any>('GetApp', { app: ids.tagged })).info.saved_key, "the person's save clears the key");
    const u = await deployed(ids.tagged);
    assert.equal(u.success, true, said(u));
  });

  it('a Manage key on all resources saves and deploys as before', async () => {
    const all = keyCall(await v.write<Key>('CreateApiKey', { name: `${P} all`, access: 'Manage' }));
    await all('write', 'UpdateApp', { app: ids.all, config: { pull: false } });
    const u = await v.waitUpdate((await all<{ id: string }>('execute', 'DeployApp', { app: ids.all })).id);
    assert.equal(u.success, true, JSON.stringify(u.logs));
  });
});
