/**
 * A tag's changes are runs in Activity, as every write's are: Settings › Tags lists them under "Latest changes to
 * tags" (ListActivity with `operations_containing: ['Tag']`). They are not security events (audit-map NOT_SECURITY).
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(async () => {
  await v?.stop();
});

test('creating, recolouring, renaming and deleting a tag each leave a run that Settings › Tags lists', async () => {
  const tag = await v.write<{ id: string; name: string }>('CreateTag', { name: 'ta-edge', color: 'Teal' });
  await v.write('UpdateTagColor', { tag: tag.id, color: 'Rose' });
  await v.write('RenameTag', { tag: tag.id, name: 'ta-edge-2' });
  await v.write('DeleteTag', { tag: tag.id });
  const runs = await v.read<{ operation: string; status: string; success: boolean; logs?: { stdout: string }[] }[]>('ListActivity', {
    operations_containing: ['Tag'],
    complete: true,
    limit: 10,
  });
  assert.deepEqual(
    runs.map((r) => r.operation),
    ['DeleteTag', 'RenameTag', 'UpdateTagColor', 'CreateTag'],
    'the tag page lists no change to tags',
  );
  assert.ok(runs.every((r) => r.status === 'Complete' && r.success));
  const audit = await v.read<{ events: { action: string }[] }>('ListAuditEvents', { limit: 50 });
  assert.ok(Array.isArray(audit.events));
  assert.ok(!audit.events.some((e) => /tag/i.test(e.action)), 'a tag change is not a security event');
});
