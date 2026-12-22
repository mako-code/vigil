/** A draft over a saved record (lib/draft-state): what was sent becomes the base, for every editor and form. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { send, takeIn, type DraftState } from '../src/lib/draft-state.ts';

type R = { a: string; b?: string };
const from = (saved: R): DraftState<R> => takeIn({ key: undefined, base: undefined, draft: {} as R, conflict: [] }, saved, 'k');
const typed = (st: DraftState<R>, patch: Partial<R>): DraftState<R> => ({ ...st, draft: { ...st.draft, ...patch } });

test('words typed while a save is under way stay a draft over what was saved', () => {
  let st = send(typed(from({ a: 'one', b: 'x' }), { a: 'two' }));
  st = typed(st, { a: 'two and more' });
  st = takeIn(st, { a: 'two', b: 'x' }, 'k2');
  assert.deepEqual([st.draft.a, st.base!.a, st.conflict], ['two and more', 'two', []]);
  // the next save is no different
  st = takeIn(typed(send(st), { a: 'three' }), { a: 'two and more', b: 'x' }, 'k3');
  assert.deepEqual([st.draft.a, st.conflict], ['three', []]);
});

test('what someone else saved is still asked about, also after a save of our own', () => {
  let st = typed(from({ a: 'one' }), { a: 'mine' });
  assert.deepEqual(takeIn(st, { a: 'theirs' }, 'k').conflict, ['a']);
  st = typed(takeIn(send(st), { a: 'mine' }, 'k'), { a: 'mine again' });
  const theirs = takeIn(st, { a: 'theirs' }, 'k');
  assert.deepEqual([theirs.conflict, theirs.draft.a], [['a'], 'mine again']);
  // and ends when both say the same
  assert.deepEqual(takeIn(theirs, { a: 'mine again' }, 'k').conflict, []);
});

test('a field nobody here touched follows what is saved', () => {
  const st = takeIn(typed(from({ a: 'one', b: 'x' }), { a: 'mine' }), { a: 'one', b: 'y' }, 'k');
  assert.deepEqual([st.draft, st.conflict], [{ a: 'mine', b: 'y' }, []]);
});
