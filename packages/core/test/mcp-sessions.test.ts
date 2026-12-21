/**
 * Which MCP sessions close when Core holds as many as it keeps. One person with many API keys must never close other
 * people's sessions; their own oldest give way instead.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sessionsToClose } from '../src/mcp/server.ts';

const LIMITS = { perKey: 3, perPerson: 5, max: 10 };
type Open = { id: string; key: string; user_id: string; last: number };
let clock = 0;
const open = (user_id: string, key: string, n: number): Open[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${user_id}-${key}-${i}`, key, user_id, last: ++clock }));

test('one person with many keys closes only their own sessions, never anyone else’s', () => {
  // five other people hold one session each, opened before the attacker started
  const others = ['ana', 'ben', 'cleo', 'dev', 'eli'].flatMap((u) => open(u, `${u}-key`, 1));
  let all: Open[] = [...others];
  // mal opens session after session, from five keys in turn
  for (let i = 0; i < 40; i++) {
    const key = `mal-key-${i % 5}`;
    const closing = sessionsToClose(all, key, 'mal', LIMITS);
    assert.ok(
      closing.every((id) => id.startsWith('mal-')),
      `mal's session ${i} closed someone else's: ${closing.filter((id) => !id.startsWith('mal-')).join(', ')}`,
    );
    all = [...all.filter((s) => !closing.includes(s.id)), { id: `mal-${key}-n${i}`, key, user_id: 'mal', last: ++clock }];
    assert.ok(all.length <= LIMITS.max);
  }
  assert.deepEqual(
    others.map((s) => all.some((x) => x.id === s.id)),
    [true, true, true, true, true],
    'everyone else is still connected',
  );
  assert.equal(all.filter((s) => s.user_id === 'mal').length, LIMITS.perPerson, 'mal keeps no more than a person may');
});

test('a key past its limit gives way first, then a person past theirs, oldest first', () => {
  const a = open('ana', 'k1', 3);
  assert.deepEqual(sessionsToClose(a, 'k1', 'ana', LIMITS), [a[0].id]);
  const b = [...open('ana', 'k1', 2), ...open('ana', 'k2', 2), ...open('ana', 'k3', 1)];
  assert.deepEqual(sessionsToClose(b, 'k4', 'ana', LIMITS), [b[0].id], 'the person’s oldest, whichever key opened it');
  assert.deepEqual(sessionsToClose(open('ben', 'b1', 2), 'b1', 'ben', LIMITS), [], 'under every limit nothing closes');
});

test('when Core is full, whoever holds the most gives way, the one asking first on a tie', () => {
  // ana holds 4, ben 3, cleo 3: full at 10
  const full = [...open('ana', 'a1', 2), ...open('ana', 'a2', 2), ...open('ben', 'b1', 3), ...open('cleo', 'c1', 3)];
  // dev holds none: ana, holding the most, gives way (her oldest)
  assert.deepEqual(sessionsToClose(full, 'd1', 'dev', LIMITS), [full[0].id]);
  // ben asks for a fourth: ben and ana then tie at 4, so ben's own oldest goes
  const benFirst = full.find((s) => s.user_id === 'ben')!;
  assert.deepEqual(sessionsToClose(full, 'b2', 'ben', LIMITS), [benFirst.id]);
});
