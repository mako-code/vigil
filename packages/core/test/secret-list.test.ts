import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Reads } from '@vigil/shared/api-calls';
import { SECRETS_TYPE } from '@vigil/shared';
import { withRegistry } from '../../../scripts/core-registry.mts';

test('one folder listing reads related data in batches and the next listing sees a changed grant', async (t) => {
  await withRegistry(async ({ reads, writes }) => {
    const { core } = await import('../src/core.ts');
    const { createUser } = await import('../src/users.ts');
    const { baseEnv, createEnv, submitChange } = await import('../src/secret-store.ts');
    const author = createUser({ username: 'author', enabled: true });
    const member = createUser({ username: 'reader', enabled: true });
    await writes.get('SetSecretsPolicy')!.fn({ default_use: 'nobody' }, { user: author });
    const { db } = core;
    const env = baseEnv();
    const second = createEnv({ name: 'Preview', slug: 'preview' });
    const save = (names: string[]) => {
      const items = names.map((name) => ({ path: '/sample', name, is_secret: false, value: name.toLowerCase() }));
      for (const e of [env, second]) submitChange({ env: e, items, user: author, source: 'ui', apply: true });
    };
    save(['TITLE']);
    db.run(
      'INSERT INTO permissions (id,user_type,user_id,resource_type,resource_id,level) VALUES (?,?,?,?,?,?)',
      'sample',
      'User',
      member.id,
      SECRETS_TYPE,
      'base:/sample/**',
      'View',
    );
    const all = t.mock.method(db, 'all');
    const get = t.mock.method(db, 'get');
    const readsSoFar = () => all.mock.callCount() + get.mock.callCount();
    const list = async () => {
      const before = readsSoFar();
      const reply = (await reads
        .get('ListStoredSecrets')!
        .fn({ path: '/sample' }, { user: member })) as Reads['ListStoredSecrets']['result'];
      return { rows: reply.secrets, reads: readsSoFar() - before };
    };
    const one = await list();
    assert.equal(one.rows.length, 1);
    const count = () => reads.get('CountStoredSecrets')!.fn({}, { user: member });
    assert.deepEqual(await count(), { total: one.rows.length });
    async function history() {
      const before = readsSoFar();
      const params = { env: env.slug, path: '/sample', name: 'TITLE' };
      const versions = (await reads.get('ListSecretVersions')!.fn(params, { user: member })) as Reads['ListSecretVersions']['result'];
      const changes = (await reads.get('ListSecretChanges')!.fn(params, { user: member })) as Reads['ListSecretChanges']['result'];
      const environments = (await reads
        .get('ListSecretEnvironments')!
        .fn({}, { user: member })) as Reads['ListSecretEnvironments']['result'];
      return { versions, changes, environments, reads: readsSoFar() - before };
    }
    const short = await history();
    save(Array.from({ length: 60 }, (_, i) => 'LABEL_' + i));
    const many = await list();
    assert.equal(many.rows.length, 61);
    assert.deepEqual(await count(), { total: many.rows.length });
    for (const row of many.rows) {
      assert.deepEqual(Object.keys(row.values), ['base']);
      assert.deepEqual(Object.keys(row.access), ['base']);
      assert.equal(row.values.base.value, row.name.toLowerCase());
      assert.equal(row.values.base.updated_by, author.username);
    }
    for (let i = 0; i < 10; i++) {
      createEnv({ name: 'Other ' + i, slug: 'other' + i });
      submitChange({
        env,
        items: [{ path: '/sample', name: 'TITLE', value: String(i) }],
        user: author,
        source: 'ui',
        apply: true,
      });
    }
    const long = await history();
    assert.equal(long.versions.length, 11);
    assert.equal(long.changes.length, 11);
    assert.equal(long.environments.environments.length, 12);
    assert.ok(long.versions.every((v) => v.created_by === author.username));
    assert.ok(long.changes.every((c) => c.by === author.username && c.applied_by === author.username));
    db.run('DELETE FROM permissions WHERE id=?', 'sample');
    assert.deepEqual(await count(), { total: 0 });
    assert.deepEqual((await list()).rows, []);
    assert.ok(many.reads <= one.reads + 1, `one entry took ${one.reads} reads, 61 entries took ${many.reads}`);
    assert.ok(long.reads <= short.reads + 1, `short history took ${short.reads} reads, long history took ${long.reads}`);
  });
});
