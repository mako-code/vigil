/** A field that holds a server the person can't view says so and keeps its value (lib/pick-options.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withHidden } from '../src/lib/pick-options.ts';

const HIDDEN = 'A server you can’t view';
const seen = [
  { value: 'a', label: 'alpha' },
  { value: 'b', label: 'beta' },
];

test('a server that is not in the list keeps its id as the value, under words and never the raw id', () => {
  const options = withHidden(seen, ['6f1c', '6f1c'], HIDDEN);
  assert.deepEqual(options, [{ value: '6f1c', label: HIDDEN }, ...seen]);
});

test('it stays a choice once another is picked, so the change can be taken back', () => {
  assert.deepEqual(
    withHidden(seen, ['6f1c', 'a'], HIDDEN).map((o) => o.value),
    ['6f1c', 'a', 'b'],
  );
});

test('one that can be viewed, or none at all, adds nothing', () => {
  assert.deepEqual(withHidden(seen, ['a', 'a'], HIDDEN), seen);
  assert.deepEqual(withHidden(seen, ['', undefined], HIDDEN), seen);
});
