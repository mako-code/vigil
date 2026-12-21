import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiEvidence, exampleTest, requireReleaseCoverage } from '../../../scripts/api-evidence.mts';

test('API evidence keeps status and test name, discards payloads, and separates approvals from results', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil coverage '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.VIGIL_TEST_API_TRACES = dir;
  process.env.VIGIL_TEST_API_SOURCE = 'packages/core/test/example.test.ts';
  await import('./api-traffic.ts');
  const server = createServer((req, res) => {
    res.writeHead(Number(req.headers.status));
    res.end('body fixture');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const call = async (path: string, status: number, method = 'POST') => {
    const res = await fetch(`http://127.0.0.1:${address.port}${path}?note=query-fixture`, {
      method,
      headers: { status: String(status), 'x-test': 'header fixture' },
      body: method === 'POST' ? 'input fixture' : undefined,
    });
    await res.text();
  };
  await call('/unrelated', 200);
  await call('/api/v1/Skipped', 200, 'GET');
  await call('/api/v1/Read', 400);
  await call('/api/v1/Read', 200);
  await call('/api/v1/Read', 200);
  await call('/api/v1/Write', 202);
  const [file] = readdirSync(dir);
  assert.equal(
    readFileSync(join(dir, file), 'utf8'),
    'Read\t400\tpackages/core/test/example.test.ts\nRead\t200\tpackages/core/test/example.test.ts\nWrite\t202\tpackages/core/test/example.test.ts\n',
  );
  writeFileSync(
    join(dir, '0.tsv'),
    'Read\t200\tpackages/client/test/example.test.ts\nUnregistered\t404\tpackages/client/test/example.test.ts\n',
  );
  const registry = { read: ['Read', 'Skipped'], write: ['Write'] };
  const calls = apiEvidence(registry, dir);
  assert.equal(exampleTest(calls.Read), 'packages/client/test/example.test.ts');
  const preferCore = (file: string) => file.startsWith('packages/core/');
  assert.equal(exampleTest(calls.Read, preferCore), 'packages/core/test/example.test.ts');
  const pending = { ...calls.Read, tests: { ...calls.Read.tests, 'packages/core/test/example.test.ts': [202, 400] } };
  assert.equal(exampleTest(pending, preferCore), 'packages/client/test/example.test.ts');
  assert.equal(exampleTest(calls.Write), 'packages/core/test/example.test.ts');
  assert.equal(exampleTest(calls.Skipped), undefined);
  const evidence = { checked: ['Read'], remaining: ['Skipped', 'Write'], additional: {} };
  assert.throws(() => requireReleaseCoverage(calls, evidence), /Skipped, Write/);
  assert.throws(() => requireReleaseCoverage({ Read: calls.Read }, { ...evidence, checked: [] }), /Read/);
  requireReleaseCoverage({ Read: calls.Read }, evidence);
  assert.throws(() => apiEvidence({ read: ['Read'], write: ['Read'] }, dir), /Two API kinds/);
  assert.deepEqual(calls, {
    Read: {
      kind: 'read',
      status: 'answered',
      tests: { 'packages/core/test/example.test.ts': [200, 400], 'packages/client/test/example.test.ts': [200] },
    },
    Skipped: { kind: 'read', status: 'unseen', tests: {} },
    Write: { kind: 'write', status: 'requested', tests: { 'packages/core/test/example.test.ts': [202] } },
  });
});

test('a response mismatch reports the contract location without instance keys or output', async (t) => {
  const { responseContracts, responseEvidence } = await import('../../../scripts/api-evidence.mts');
  const { responseCheck } = await import('./api-contract.ts');
  const dir = mkdtempSync(join(tmpdir(), 'vigil contracts '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] };
  const doc = responseContracts({
    components: {
      schemas: { Row: row },
      responses: {
        Held: { content: { 'application/json': { schema: { type: 'string' } } } },
        Refusal: { content: { 'application/json': { schema: row } } },
      },
    },
    paths: {
      '/a': {
        post: {
          operationId: 'One',
          responses: {
            '200': {
              content: { 'application/json': { schema: { type: 'object', additionalProperties: { $ref: '#/components/schemas/Row' } } } },
            },
          },
        },
      },
      '/b': {
        post: {
          operationId: 'Two',
          responses: {
            '200': { content: { 'application/json': { schema: { type: 'string' } } } },
            202: { $ref: '#/components/responses/Held' },
            default: { $ref: '#/components/responses/Refusal' },
          },
        },
      },
    },
  });
  assert.deepEqual(Object.keys(doc.results), ['One', 'Two']);
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(doc));
  const check = responseCheck(dir);
  check('Other', 'not documented');
  check('Two', 'pending', 202);
  check('Two', { count: 0 }, 409);
  assert.throws(() => responseEvidence(dir, doc.results), /No JSON/);
  check('One', { 'fixture-key': { count: 3 } });
  assert.deepEqual(responseEvidence(dir, doc.results), {
    checked: ['One'],
    remaining: ['Two'],
    additional: { 202: ['Two'], 409: ['Two'] },
  });
  check('One', 'unexpected', 202);
  assert.throws(() => responseEvidence(dir, doc.results), /One HTTP 202 undocumented response/);
  check('Two', { count: 'fixture-value' }, 409);
  assert.throws(() => responseEvidence(dir, doc.results), /Two HTTP 409 .*count/);
  check('One', { 'fixture-key': { count: 'fixture-value' } });
  check('One', { 'fixture-key': {} });
  assert.throws(() => responseEvidence(dir, doc.results), /One .*count/);
  const notes = readFileSync(join(dir, process.pid + '.checks'), 'utf8');
  assert.match(notes, /required\/count/);
  assert.doesNotMatch(notes, /fixture-key|fixture-value/);
});

test('undocumented fields fail only on complete records, including nested and composed results', async (t) => {
  const { responseContracts, responseEvidence } = await import('../../../scripts/api-evidence.mts');
  const { responseCheck } = await import('./api-contract.ts');
  const dir = mkdtempSync(join(tmpdir(), 'vigil records '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
  const id = { $ref: '#/components/schemas/Base' };
  const record = {
    allOf: [
      id,
      {
        type: 'object',
        properties: {
          children: { type: 'array', items: id },
          labels: { type: 'object', additionalProperties: { type: 'string' } },
          engine: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: {} },
          link: { anyOf: [id, { type: 'null' }] },
        },
      },
    ],
  };
  const doc = {
    components: { schemas: { Base: base, Record: record }, responses: {} },
    paths: {
      '/get': {
        post: {
          operationId: 'Get',
          responses: {
            '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Record' } } } },
          },
        },
      },
    },
  };
  const original = structuredClone(doc);
  const contract = responseContracts(doc);
  assert.deepEqual(doc, original);
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(contract));
  const check = responseCheck(dir);
  const row = { id: 'a', children: [{ id: 'b' }], labels: { a: 'b' }, engine: { name: 'engine', newField: true }, link: null };
  check('Get', row);
  check('Get', { ...row, link: { id: 'c' } });
  assert.deepEqual(responseEvidence(dir, contract.results).checked, ['Get']);
  const extra = { 'fixture-key': 'fixture-value' };
  for (const patch of [extra, { children: [{ id: 'b', ...extra }] }, { link: { id: 'c', ...extra } }]) {
    writeFileSync(join(dir, process.pid + '.checks'), '');
    check('Get', { ...row, ...patch });
    assert.throws(() => responseEvidence(dir, contract.results), /Get HTTP 200 .*unevaluatedProperties/);
    const notes = readFileSync(join(dir, process.pid + '.checks'), 'utf8');
    assert.doesNotMatch(notes, /fixture-key|fixture-value/);
  }
});
