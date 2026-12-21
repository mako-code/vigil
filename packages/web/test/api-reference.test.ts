import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreRegistry } from '../../../scripts/core-registry.mts';
import { callsOf, findCalls, type Doc } from '../src/pages/api/calls.ts';
import { fieldsOf, replies, typeOf, valuesOf, type Schema } from '../src/pages/api/schema.ts';

test('the reference resolves response statuses, fields and allowed values from the actual registry', async () => {
  const { document } = await coreRegistry({ withDocument: true });
  const doc: Doc = JSON.parse(JSON.stringify(document));
  const calls = callsOf(doc);
  const components = doc.components!;
  const response = (name: string, status = '200') => {
    const call = calls.find((c) => c.name === name)!;
    return replies(call.responses, components).find((r) => r.status === status)!.schema;
  };
  const names = (s: Schema) => fieldsOf(s, components).map((field) => field.key);
  const field = (s: Schema, name: string) => fieldsOf(s, components).find((row) => row.key === name)!;

  assert.ok(findCalls(calls, 'GETapP app', 'read').some((c) => c.name === 'GetApp'));
  assert.ok(!findCalls(calls, 'GetApp', 'write').some((c) => c.name === 'GetApp'));
  const app = response('GetApp');
  assert.ok(names(app).includes('state'));
  assert.ok(names(field(app, 'config').schema).includes('source'));
  assert.ok(names(response('ListApps')).includes('permission_level'));
  assert.ok(names(response('GetTag')).includes('name'));
  assert.ok(typeOf(response('GetTag')).includes('null'));
  assert.deepEqual(names(response('GetAppTemplate')).sort(), ['source = "library"', 'source = "remote"', 'source = "yours"']);
  assert.ok(valuesOf(response('ListAlertTypes'), components).includes('ServerCpu'));
  const pending = field(response('DeployApp', '202'), 'approval_request');
  assert.equal(typeOf(field(pending.schema, 'status').schema), '"pending"');
  assert.ok(names(response('DeployApp', '400')).includes('error'));
  assert.equal(field(response('CreateLocalUser'), 'capabilities').required, true);

  const visited = new Set<Schema>();
  function visit(s: Schema) {
    if (visited.has(s)) return;
    visited.add(s);
    if (s.$ref) assert.ok(components.schemas?.[s.$ref.split('/').at(-1)!], s.$ref);
    const keys = names(s);
    assert.equal(new Set(keys).size, keys.length, `duplicate rows in ${typeOf(s)}`);
    for (const row of fieldsOf(s, components)) visit(row.schema);
  }
  for (const call of calls) {
    visit(call.schema);
    const statuses = replies(call.responses, components);
    assert.deepEqual(
      statuses.map((r) => r.status),
      Object.keys(call.responses!),
      call.name,
    );
    for (const result of statuses) visit(result.schema);
  }
});

test('a nested reference expands only one level and cycles do not block the rest of the table', () => {
  const ref = { $ref: '#/components/schemas/Tree' };
  const components = { schemas: { Tree: { properties: { name: { type: 'string' }, parent: ref } } } };
  const root = fieldsOf(ref, components);
  assert.deepEqual(
    root.map((f) => f.key),
    ['name', 'parent'],
  );
  assert.deepEqual(fieldsOf(root[1].schema, components), root);
  assert.deepEqual(fieldsOf(ref, { schemas: { Tree: ref } }), []);
  assert.deepEqual(valuesOf(ref, { schemas: { Tree: ref } }), []);
});
