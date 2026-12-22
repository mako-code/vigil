/** A new app's variables follow the compose file chosen last; what somebody typed stays (pages/app-new/variables). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { followVariables } from '../src/pages/app-new/variables.ts';

let n = 0;
const id = () => `r${n++}`;
const v = (name: string, value = '') => ({ name, value, secret: false });
const pairs = (env: { key: string; value: string }[]) => env.map((p) => `${p.key}=${p.value}`);

test('another file, or another default in the same one, fills its own values in', () => {
  const whoami = followVariables([], new Set(), [v('PORT', '8000')], id);
  const postgres = followVariables(whoami.env, whoami.defaults, [v('PORT', '5432'), v('POSTGRES_DB', 'app')], id);
  assert.deepEqual(pairs(postgres.env), ['PORT=5432', 'POSTGRES_DB=app']);
  assert.equal(postgres.env[0]!.id, whoami.env[0]!.id);
  const back = followVariables(postgres.env, postgres.defaults, [v('PORT', '8000')], id);
  assert.deepEqual(pairs(back.env), ['PORT=8000']);
});

test('a value or a row somebody typed stays, whatever the file says', () => {
  const first = followVariables([], new Set(), [v('PORT', '8000'), v('TZ', 'UTC')], id);
  const typed = [{ ...first.env[0]!, value: '9000' }, first.env[1]!, { id: 'own', key: 'MINE', value: '1' }];
  const next = followVariables(typed, first.defaults, [v('PORT', '5432')], id);
  assert.deepEqual(pairs(next.env), ['PORT=9000', 'MINE=1']);
});
