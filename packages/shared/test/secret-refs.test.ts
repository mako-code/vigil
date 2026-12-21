// Secret references: `${{ secrets.NAME }}` and `${{ secrets['/path/NAME'] }}` (text.ts), what Vigil writes for a name
// (`secretRef`), the old `[[NAME]]` being plain text, and a reference in an env file's single-quoted value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasSecretRef,
  interpolate,
  interpolateForCompose,
  referencedVariables,
  replaceLeak,
  secretRef,
  WRAPPER_COMMAND,
} from '../src/index.ts';

const vars = new Map([
  ['DB', { value: 'db-pass-1', is_secret: true }],
  ['/shop/payments/STRIPE_KEY', { value: 'sk-live-2', is_secret: true }],
  ['my-name', { value: 'plain', is_secret: false }],
]);

test('both forms are filled in; spaces and either quote are fine; an unknown name stays and is reported', () => {
  const r = interpolate(
    'a=${{ secrets.DB }} b=${{secrets[\'/shop/payments/STRIPE_KEY\']}} c=${{ secrets["my-name"] }} d=${{ secrets.NOPE }}',
    vars,
  );
  assert.equal(r.text, 'a=db-pass-1 b=sk-live-2 c=plain d=${{ secrets.NOPE }}');
  assert.deepEqual(r.used.sort(), ['/shop/payments/STRIPE_KEY', 'DB', 'my-name']);
  assert.deepEqual(r.missing, ['NOPE']);
  assert.deepEqual(r.secrets.sort(), ['db-pass-1', 'sk-live-2']);
});

test('the old brackets, compose variables and other expressions are text', () => {
  for (const t of [
    '[[DB]]',
    '${DB}',
    '$DB',
    '${{ github.sha }}',
    '${{ secrets }}',
    '${{ secrets.my-name }}',
    "${{ secrets['DB' }}",
    '$${{ secrets.DB }}',
  ]) {
    assert.equal(interpolate(t, vars).text, t, t);
    assert.equal(hasSecretRef(t), false, t);
  }
  assert.equal(hasSecretRef('x ${{ secrets.DB }}'), true);
  assert.deepEqual(referencedVariables("${{ secrets.DB }}${{ secrets['/shop/payments/STRIPE_KEY'] }}${{ secrets.DB }}"), [
    'DB',
    '/shop/payments/STRIPE_KEY',
  ]);
});

test('Vigil writes the dot form for a plain name and the bracket form for a key or a name with . or -', () => {
  assert.equal(secretRef('DB'), '${{ secrets.DB }}');
  assert.equal(secretRef('/shop/payments/STRIPE_KEY'), "${{ secrets['/shop/payments/STRIPE_KEY'] }}");
  assert.equal(secretRef('my-name'), "${{ secrets['my-name'] }}");
  for (const n of ['DB', '/shop/payments/STRIPE_KEY', 'my-name']) assert.equal(interpolate(secretRef(n), vars).used[0], n);
  // Make it a secret puts the reference where the value was
  assert.equal(replaceLeak('TOKEN=abc123', { start: 6, end: 12 }, 'TOKEN'), 'TOKEN=${{ secrets.TOKEN }}');
  assert.equal(WRAPPER_COMMAND, '${{ command }}');
  assert.equal(hasSecretRef(WRAPPER_COMMAND), false, 'the wrapper placeholder is never a secret');
});

test("env files: a key's quotes are not the line's quotes, and a secret is still refused where compose would bend it", () => {
  const r = interpolateForCompose("K='${{ secrets['/shop/payments/STRIPE_KEY'] }}'\nJ=${{ secrets.DB }}", vars, 'env');
  assert.equal(r.text, "K='sk-live-2'\nJ=db-pass-1");
  const quote = new Map([['Q', { value: "it's", is_secret: true }]]);
  assert.throws(
    () => interpolateForCompose("K='${{ secrets.Q }}'", quote, 'env'),
    (e: Error) => e.message.includes('${{ secrets.Q }}') && !e.message.includes("it's"),
  );
});
