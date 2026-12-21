/**
 * The words come with the code that says them (packages/web/i18n-areas.mjs): which keys a module names, so the build
 * gives it their English. A key named whole, a key built from its start, a key a comment says is built at run time.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error a plain module of the build's own (no types)
import { i18nAreas, keysNamed } from '../i18n-areas.mjs';

const catalog = {
  'apps.deploy': 'Deploy',
  'apps.deployed': 'Deployed',
  'stage.pull': 'Pull',
  'stage.up': 'Up',
  'state.Running': 'Running',
  'op.DeployApp': 'Deploy app',
  'parts.band.a': 'A',
  'parts.other': 'Other',
};
const named = (code: string) => [...keysNamed(code, catalog)].sort();

test('a shared message ships with its module even when Vite preserves workspace symlinks', async () => {
  const plugin = i18nAreas();
  await plugin.buildStart();
  const code = "export const message = 'alert.probe.refused';";
  const workspace = plugin.transform(code, '/repo/packages/shared/src/i18n/said.ts');
  assert.ok(workspace);
  assert.notEqual(workspace.code, code);
  const linked = '/repo/node_modules/@vigil/shared/src';
  assert.deepEqual(plugin.transform(code, linked + '/i18n/said.ts'), workspace);
  assert.equal(plugin.transform(code, linked + '/i18n/core/en.ts'), undefined);
  assert.equal(plugin.transform(code, '/repo/node_modules/other/src/said.ts'), undefined);
});

test('a key named whole brings only that key', () => {
  assert.deepEqual(named(`t('apps.deploy')`), ['apps.deploy']);
  assert.deepEqual(named(`<Msg k="apps.deployed" />`), ['apps.deployed']);
});

test('the start of a key built at run time brings every key that starts so', () => {
  assert.deepEqual(named('tk(`stage.${s}`)'), ['stage.pull', 'stage.up']);
  assert.deepEqual(named(`tk('state.' + s)`), ['state.Running']);
});

test('an i18n-dynamic comment brings its keys', () => {
  assert.deepEqual(named(`// i18n-dynamic: op. parts.band\nconst x = 1;`), ['op.DeployApp', 'parts.band.a']);
});

test('what is not a key brings nothing', () => {
  assert.deepEqual(named(`import './app.css'; const f = 'file.ts'; const v = 'v1.2'`), []);
});

test('a wildcard in prose does not eagerly include an entire message family', () => {
  assert.deepEqual(named('// Refusals use the `apps.*` codes.'), []);
});
