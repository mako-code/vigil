import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { RESOURCE_TYPES, resourceKey } from '@vigil/shared';
import { startCore, type Vigil } from './helpers.ts';

const P = 'rcl-';
let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(async () => {
  await v?.stop();
});

// each type's plural, and the smallest config that makes one without reaching an agent
const TYPES: Record<(typeof RESOURCE_TYPES)[number], { plural: string; config: Record<string, unknown> }> = {
  Server: { plural: 'Servers', config: { enabled: false, address: 'ws://127.0.0.1:9' } },
  Swarm: { plural: 'Swarms', config: { server_ids: ['local'] } },
  App: { plural: 'Apps', config: { server_id: 'local', compose: 'services: {}\n' } },
  Build: { plural: 'Builds', config: { server_id: 'local', image_tag: 'rcl', dockerfile: 'FROM busybox:1.37\n' } },
  Workflow: { plural: 'Workflows', config: {} },
  Blueprint: { plural: 'Blueprints', config: { file_contents: '' } },
  NotificationChannel: {
    plural: 'NotificationChannels',
    config: { endpoint: { type: 'Browser', params: {} } },
  },
  Sandbox: { plural: 'Sandboxes', config: { server_id: 'local', image: 'alpine' } },
};

for (const type of RESOURCE_TYPES) {
  test(`${type} supports count, busy state, copy, rename, listing with and without config and removal`, async () => {
    const { plural, config } = TYPES[type];
    const key = resourceKey(type);
    const before = await v.read<Record<string, number>>(`Count${plural}`);
    const made = await v.write<{ id: string; name: string }>(`Create${type}`, { name: `${P}${type.toLowerCase()}`, config });
    const counts = await v.read<Record<string, number>>(`Count${plural}`);
    assert.equal(counts.total, before.total + 1, `Count${plural} counts the new one`);
    assert.equal(
      Object.entries(counts)
        .filter(([k]) => k !== 'total')
        .reduce((n, [, c]) => n + c, 0),
      counts.total,
      `Count${plural}: its states add up to the total`,
    );
    // nothing runs on it: no busy word
    assert.deepEqual(await v.read(`Get${type}Busy`, { [key]: made.id }), {}, `Get${type}Busy`);
    await assert.rejects(v.read(`Get${type}Busy`, { [key]: `${P}nobody` }), /404/, `Get${type}Busy of nothing`);
    const copy = await v.write<{ id: string; name: string }>(`Copy${type}`, { [key]: made.name, name: `${P}${type.toLowerCase()}-copy` });
    assert.notEqual(copy.id, made.id);
    assert.equal((await v.read<{ name: string }>(`Get${type}`, { [key]: copy.id })).name, `${P}${type.toLowerCase()}-copy`, `Copy${type}`);
    assert.equal((await v.read<Record<string, number>>(`Count${plural}`)).total, before.total + 2);
    const name = `${made.name}-renamed`;
    const renamed = await v.write(`Rename${type}`, { [key]: copy.id, name });
    assert.equal(renamed.id, copy.id);
    assert.equal(renamed.name, name);
    // Swarm discovery starts on create. Join that read before comparing two live snapshots.
    if (type === 'Swarm') await v.read('GetSwarmStatus', { swarm: copy.id });
    const detail = await v.read(`Get${type}`, { [key]: name });
    assert.equal(detail.id, copy.id);
    const query = { names: [name] };
    const rows = await v.read(`List${plural}`, { query });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, copy.id);
    assert.equal(rows[0].state, detail.state);
    assert.equal(rows[0].permission_level, detail.permission.level);
    assert.ok(!('config' in rows[0]));
    const full = await v.read(`List${plural}WithConfig`, { query });
    assert.equal(full.length, 1);
    assert.equal(full[0].id, copy.id);
    assert.deepEqual(full[0].config, detail.config);
    assert.deepEqual(await v.read(`List${plural}`, { query: { names: [copy.name] } }), []);
    for (const id of [copy.id, made.id]) {
      const deleted = await v.write(`Delete${type}`, { [key]: id });
      assert.equal(deleted.id, id);
    }
    assert.equal((await v.read<Record<string, number>>(`Count${plural}`)).total, before.total, `Delete${type}`);
  });
}

test('a list starts at offset without a limit too, and the one with configs is sorted as asked', async () => {
  for (const n of ['b', 'c', 'a']) await v.write('CreateWorkflow', { name: `${P}page-${n}`, config: {} });
  const query = { search: `${P}page-` };
  const names = async (call: string, p: object) => (await v.read<any[]>(call, { query, ...p })).map((r) => r.name.slice(-1)).join('');
  for (const call of ['ListWorkflows', 'ListWorkflowsWithConfig']) {
    assert.equal(await names(call, { offset: 1 }), 'bc');
    assert.equal(await names(call, { sort: 'name', sort_desc: true, limit: 2 }), 'cb');
    assert.equal(await names(call, { sort: 'name', sort_desc: true, offset: 2 }), 'a');
  }
});
