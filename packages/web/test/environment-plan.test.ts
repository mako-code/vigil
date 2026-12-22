import assert from 'node:assert/strict';
import test from 'node:test';
import { readComposeEnv } from '@vigil/shared/compose-env';
import { planEnvironment, saveEnvironment } from '../src/pages/app-new/environment-plan.ts';

test('screen visibility and the choice to store a secret are independent', async () => {
  const plan = planEnvironment(
    '9-api',
    [
      { id: 'plain', key: ' PORT ', value: '8000', secret: true },
      { id: 'new', key: 'TOKEN', value: 'dummy', store: true },
      { id: 'ref', key: 'OTHER', value: '${{ secrets.SHARED }}', store: true },
      { id: 'expr', key: 'URL', value: 'db://${{ secrets.DB }}' },
      { id: 'empty', key: '', value: '' },
    ],
    ['_9_API_TOKEN'],
  );
  const calls: string[][] = [];
  const result = await saveEnvironment(
    plan,
    async (...args) => {
      calls.push(args);
    },
    (...args) => {
      calls.push(args);
    },
  );
  assert.deepEqual(calls, [
    ['TOKEN', '_9_API_TOKEN_2', 'dummy'],
    ['new', '${{ secrets._9_API_TOKEN_2 }}'],
  ]);
  assert.equal(result, 'PORT=8000\nTOKEN=${{ secrets._9_API_TOKEN_2 }}\nOTHER=${{ secrets.SHARED }}\nURL=db://${{ secrets.DB }}');
});

test('long secret names are unique within a draft and respect the Core limit', () => {
  const pairs = ['A', 'B'].map((id) => ({ id, key: 'X'.repeat(130) + id, value: 'dummy', store: true }));
  const plan = planEnvironment('api', pairs, []);
  assert.equal(new Set(plan.map((r) => r.name)).size, 2);
  assert.ok(plan.every((r) => r.name.length === 120));
});

test('a failed store never falls back to writing a literal into the app', async () => {
  const plan = planEnvironment('api', [{ id: 'one', key: 'PASSWORD', value: 'dummy', store: true }], []);
  await assert.rejects(
    saveEnvironment(
      plan,
      async () => {
        throw new Error('refused');
      },
      () => assert.fail('No stored reference'),
    ),
    /refused/,
  );
});

test('a new app’s variables are written as its deploy reads them, and a stored secret holds the value itself', async () => {
  const key = '-----BEGIN KEY-----\nabc+/def==\n-----END KEY-----\n';
  const stored: string[] = [];
  const text = await saveEnvironment(
    planEnvironment(
      'web',
      [
        { id: 'a', key: 'KEY', value: key },
        { id: 'b', key: 'TOKEN', value: '"a # b"', store: true },
        { id: 'c', key: 'NOTE', value: 'a # b' },
      ],
      [],
    ),
    async (_key, _name, value) => void stored.push(value),
    () => {},
  );
  assert.deepEqual(stored, ['a # b']);
  const { values, unread } = readComposeEnv([text]);
  assert.deepEqual([values.get('KEY'), values.get('NOTE'), unread], [key, 'a # b', []]);
});
