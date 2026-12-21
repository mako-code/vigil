import assert from 'node:assert/strict';
import test from 'node:test';
import { saveEnvironments } from '../src/pages/secrets/save-environments.ts';

const targets = ['base', 'stage', 'prod', 'dev'].map((slug) => ({ slug, name: slug, protected: slug === 'prod' }));
const errorText = (e: unknown) => (e as Error).message;

test('a later success preserves the earlier refusal and a retry skips saved and waiting values', async () => {
  const calls: string[] = [];
  const first = await saveEnvironments({
    targets,
    errorText,
    create: async (env) => {
      calls.push(`create ${env}`);
      return { id: 'secret-id', status: 'applied' };
    },
    set: async (env) => {
      calls.push(env);
      if (env === 'stage') throw new Error('Try a different value');
      return { status: env === 'prod' ? 'pending' : 'applied' };
    },
  });
  assert.deepEqual(calls, ['create base', 'stage', 'prod', 'dev']);
  assert.deepEqual(
    first.rows.map((r) => r.status),
    ['saved', 'failed', 'pending', 'saved'],
  );
  assert.deepEqual(first.rows[1], { env: targets[1], status: 'failed', error: 'Try a different value' });

  const retry = await saveEnvironments({
    targets: [],
    previous: first,
    errorText,
    create: async () => assert.fail('must not create a second time'),
    set: async (env) => {
      calls.push(env);
      return { status: 'unchanged' };
    },
  });
  assert.equal(retry.id, 'secret-id');
  assert.deepEqual(calls, ['create base', 'stage', 'prod', 'dev', 'stage']);
  assert.deepEqual(
    retry.rows.map((r) => r.status),
    ['saved', 'saved', 'pending', 'saved'],
  );
});

test('a protected first write may have no id yet, even after several retries', async () => {
  const calls: string[] = [];
  const first = await saveEnvironments({
    targets: [targets[2]!, targets[1]!, targets[3]!],
    errorText,
    create: async () => ({ status: 'pending', id: null }),
    set: async () => {
      throw new Error('Offline');
    },
  });
  const second = await saveEnvironments({
    targets,
    previous: first,
    errorText,
    create: async () => assert.fail('the first request is still waiting'),
    set: async (env) => {
      calls.push(env);
      if (env === 'dev') throw new Error('Still offline');
      return { status: 'pending' };
    },
  });
  assert.deepEqual(second.rows[2], { env: targets[3], status: 'failed', error: 'Still offline' });
  const last = await saveEnvironments({
    targets,
    previous: second,
    errorText,
    create: async () => assert.fail('must not repeat a pending request'),
    set: async (env) => {
      calls.push(env);
      return { status: 'applied' };
    },
  });
  assert.deepEqual(calls, ['stage', 'dev', 'dev']);
  assert.deepEqual(
    last.rows.map((r) => r.status),
    ['pending', 'pending', 'saved'],
  );
  assert.equal(last.id, null);
});

test('a refused creation never writes other environments of an existing name', async () => {
  await assert.rejects(
    saveEnvironments({
      targets,
      errorText,
      create: async () => {
        throw new Error('Name taken');
      },
      set: async () => assert.fail('must not alter existing values'),
    }),
    /Name taken/,
  );
});
