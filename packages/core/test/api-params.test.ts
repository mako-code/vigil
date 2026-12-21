/**
 * The API's contract at run time (params.ts, faults.ts): every call has a schema read from code, a bad param is a 400
 * that names it with a code both languages say, and an error Core did not expect is a 500 with an id, never its own
 * words. The registry is read as openapi-results.test.ts reads it (a scratch store, nothing listens); the calls are
 * made against a real Core.
 *
 *   node --test packages/core/test/api-params.test.ts
 */
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { withRegistry } from '../../../scripts/core-registry.mts';
import { callShapes } from '../src/openapi.ts';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from '@typescript/typescript6';
import { RpcError } from '@vigil/shared';
import { CORE_DE } from '@vigil/shared/i18n/core/de';
import { CORE_EN } from '@vigil/shared/i18n/core/en';
import { asRefusal } from '../src/faults.ts';
import { paramsFault } from '../src/params.ts';
import { RegistryError } from '../src/registry.ts';
import { startCore, type Vigil } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const shapes = await withRegistry(() => Object.fromEntries(callShapes()));

let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(async () => {
  await v?.stop();
});

const call = async (name: string, body: string) => {
  const r = await v.fetch(`/api/v1/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  return { status: r.status, body: (await r.json()) as { error: string; code?: string; params?: Record<string, unknown> } };
};

test("every call has a schema read from code: its handler's type, the generic calls or EXECUTIONS (no call goes unchecked)", () => {
  assert.ok(Object.keys(shapes).length > 500);
  const untyped = Object.entries(shapes)
    .filter(([, s]) => !s.typed)
    .map(([n]) => n);
  assert.deepEqual(untyped, [], "give each a TypeScript type on its handler's params, or `type` in its registration (api.ts ApiDoc)");
});

test("a bad param is a 400 that names it (the audit's repros), and a number written as text is taken", async () => {
  const obj = await call('GetRun', '{"id":{"a":1}}');
  assert.equal(obj.status, 400);
  assert.equal(obj.body.code, 'err.api.paramType');
  assert.deepEqual(obj.body.params, { field: 'id', expected: 'string' });
  assert.equal(obj.body.error, 'id must be text');

  const word = await call('ListActivity', '{"limit":"abc"}');
  assert.equal(word.status, 400);
  assert.deepEqual([word.body.code, word.body.params], ['err.api.paramType', { field: 'limit', expected: 'number' }]);
  assert.equal((await call('ListActivity', '{"limit":"5"}')).status, 200);

  const missing = await call('GetRun', '{}');
  assert.deepEqual([missing.status, missing.body.code, missing.body.params], [400, 'err.api.paramMissing', { field: 'id' }]);

  const outside = await call('GetListActivity', '{"type":"Nope"}');
  assert.equal(outside.status, 400);
  assert.equal(outside.body.code, 'err.api.paramValue');
  assert.match(String(outside.body.params?.allowed), /^Server, Swarm, App/);

  const deep = await call('ListActivity', '{"target":{"type":"App"}}');
  assert.deepEqual([deep.status, deep.body.code, deep.body.params], [400, 'err.api.paramMissing', { field: 'target.id' }]);

  assert.deepEqual(
    [(await call('GetRun', '[1]')).body.code, (await call('GetRun', '{nope')).body.code],
    ['err.api.bodyNotObject', 'err.api.bodyNotJson'],
  );
  // and nothing of it went to the log as an error
  assert.doesNotMatch(v.output(), /level=ERROR msg="A call failed/);
});

test('the refusals say the field in both languages, with no English word passed in', () => {
  for (const code of ['err.api.paramType', 'err.api.paramWrongType', 'err.api.paramMissing', 'err.api.paramValue', 'err.internal']) {
    assert.ok(CORE_EN[code as keyof typeof CORE_EN], code);
    assert.ok(CORE_DE[code as keyof typeof CORE_DE], code);
  }
  for (const t of ['string', 'number', 'integer', 'boolean', 'array', 'object']) {
    for (const m of [CORE_EN['err.api.paramType'], CORE_DE['err.api.paramType']])
      assert.match(String(m), new RegExp(`\\b${t} \\{`), `${t} has a branch`);
  }
});

test('an error Core did not expect is a 500 with an id: its message stays in the log, with the stack, on one line', () => {
  const lines: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((s: string) => (lines.push(String(s)), true)) as typeof process.stderr.write;
  let r;
  try {
    r = asRefusal(new TypeError("Cannot read properties of undefined (reading 'name')"), '/api/v1/Example');
  } finally {
    process.stderr.write = write;
  }
  assert.equal(r.status, 500);
  assert.equal(r.code, 'err.internal');
  const id = String(r.params?.id);
  assert.match(id, /^[0-9a-f]{8}$/);
  assert.ok(!r.message.includes('Cannot read'), r.message);
  assert.ok(r.message.includes(id));
  assert.equal(lines.length, 1, 'one line');
  assert.match(lines[0]!, new RegExp(`level=ERROR .*error_id=${id} .*where=/api/v1/Example .*stack="TypeError: Cannot read`));
  assert.equal(lines[0]!.trimEnd().split('\n').length, 1);

  // what a server's agent reported is its words under Core's, not a fault in Core
  assert.deepEqual(
    [asRefusal(new RpcError('No such container: x', 'not_found'), '').status, asRefusal(new RpcError('conflict: in use'), '').status],
    [404, 502],
  );
  assert.equal(asRefusal(new RpcError('conflict: in use'), '').params?.detail, 'conflict: in use');
  assert.equal(asRefusal(new RpcError('Not connected', 'disconnected'), '').code, 'err.agent.notConnected');
  // and someone else's answer written for people (a registry's) is passed on, never hidden behind an id
  const registry = asRefusal(new RegistryError('ghcr.io answered 401: a sign-in is needed'), '');
  assert.deepEqual(
    [registry.status, registry.code, registry.params?.detail],
    [502, 'err.passedOn', 'ghcr.io answered 401: a sign-in is needed'],
  );
});

// -------------------------------------------------------------- every call site written with literal params
const CALLERS = new Set(['read', 'write', 'execute', 'run', 'call', 'dispatch']);
const walk = (d: string, out: string[] = []): string[] => {
  for (const e of readdirSync(d)) {
    const p = join(d, e);
    if (statSync(p).isDirectory()) {
      if (e !== 'node_modules' && e !== 'dist' && e !== '.artifacts') walk(p, out);
    } else if (/\.(m?[jt]sx?)$/.test(e)) out.push(p);
  }
  return out;
};
/** a literal's value, or undefined when it is not one throughout */
function literal(n: ts.Node): { v: unknown } | undefined {
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return { v: n.text };
  if (ts.isNumericLiteral(n)) return { v: Number(n.text) };
  if (n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword) return { v: n.kind === ts.SyntaxKind.TrueKeyword };
  if (n.kind === ts.SyntaxKind.NullKeyword) return { v: null };
  if (ts.isArrayLiteralExpression(n)) {
    const a = n.elements.map(literal);
    return a.every(Boolean) ? { v: a.map((x) => x!.v) } : undefined;
  }
  if (ts.isObjectLiteralExpression(n)) {
    const o = object(n);
    return o.open || o.v === undefined || Object.keys(o.v).length < o.given.size ? undefined : { v: o.v };
  }
  if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n)) return literal(n.expression);
  return undefined;
}
/** an object literal's keys (`given`), their values where they are literals (`v`); `open` when a spread or a computed key may add more */
function object(n: ts.ObjectLiteralExpression) {
  const v: Record<string, unknown> = {};
  const given = new Set<string>();
  let open = false;
  for (const p of n.properties) {
    const name = !ts.isSpreadAssignment(p) && p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;
    if (!name) {
      open = true;
      continue;
    }
    given.add(name);
    const x = ts.isPropertyAssignment(p) ? literal(p.initializer) : undefined;
    if (x) v[name] = x.v;
  }
  return { v, given, open };
}

test('every call the web app, the CLI, the client, the MCP tools and the e2e scripts write with literal params passes the check', () => {
  const files = ['packages/web/src', 'packages/cli/src', 'packages/client/src', 'packages/core/src/mcp', 'e2e'].flatMap((d) =>
    walk(join(ROOT, d)),
  );
  const refused: string[] = [];
  for (const f of files) {
    const sf = ts.createSourceFile(
      f,
      readFileSync(f, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const callee = ts.isPropertyAccessExpression(n.expression)
          ? n.expression.name.text
          : ts.isIdentifier(n.expression)
            ? n.expression.text
            : '';
        // the call's name first (read('GetApp', …)), or after its kind (call(h, 'read', 'GetApp', …)): not a helper's own options
        const i = CALLERS.has(callee)
          ? n.arguments.findIndex(
              (a, j) =>
                ts.isStringLiteral(a) &&
                shapes[a.text] &&
                (j === 0 ||
                  (ts.isStringLiteral(n.arguments[j - 1]!) &&
                    ['read', 'write', 'execute'].includes((n.arguments[j - 1] as ts.StringLiteral).text))),
            )
          : -1;
        const next = i >= 0 ? n.arguments[i + 1] : undefined;
        if (i >= 0 && (!next || ts.isObjectLiteralExpression(next))) {
          const name = (n.arguments[i] as ts.StringLiteral).text;
          const schema = shapes[name]!.params ?? {};
          const o = next ? object(next as ts.ObjectLiteralExpression) : { v: {}, given: new Set<string>(), open: false };
          // a key given by a variable is there; its value is the caller's to know
          const required = ((schema.required as string[] | undefined) ?? []).filter((k) => !o.open && !o.given.has(k));
          const why = paramsFault({ ...schema, required }, o.v);
          if (why) refused.push(`${relative(ROOT, f)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${name} ${why}`);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  assert.deepEqual(refused, []);
});
