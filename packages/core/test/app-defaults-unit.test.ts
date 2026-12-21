/**
 * An app's schema defaults, with no Core: an app given nothing rolls back on failure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppConfigSchema } from '@vigil/shared';

test("an app given nothing rolls back on failure; what is said stays said; an image app is on Docker's default bridge unless it says otherwise", () => {
  assert.equal(AppConfigSchema.parse({}).rollback_on_failure, true);
  assert.equal(AppConfigSchema.parse({ rollback_on_failure: false }).rollback_on_failure, false);
  assert.equal(AppConfigSchema.parse({ source: 'image' }).service.networks, 'bridge');
  assert.equal(AppConfigSchema.parse({ source: 'image', service: { networks: '' } }).service.networks, '', 'empty: its own network');
});
