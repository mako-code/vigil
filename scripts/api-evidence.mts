import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Registry = Record<string, Iterable<string>>;
type Observation = { kind: string; status: 'unseen' | 'requested' | 'answered'; tests: Record<string, number[]> };

const answered = (code: number) => code >= 200 && code < 300 && code !== 202;

export function exampleTest(call: Observation, prefer?: (file: string) => boolean) {
  const examples = Object.keys(call.tests).filter((file) => call.status === 'requested' || call.tests[file].some(answered));
  return (prefer && examples.find(prefer)) ?? examples[0];
}

/** One observation per registered call, test file and response status, even when a test polls or restarts Core. */
export function apiEvidence(registry: Registry, dir: string) {
  const calls = new Map<string, Observation>();
  for (const [kind, names] of Object.entries(registry)) {
    for (const name of names) {
      if (calls.has(name)) throw new Error(`Two API kinds share ${name}`);
      calls.set(name, { kind, status: 'unseen', tests: {} });
    }
  }
  for (const file of readdirSync(dir).sort()) {
    if (!/^\d+\.tsv$/.test(file)) continue;
    for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
      if (!line) continue;
      const match = /^(\w+)\t(\d{3})\t(packages\/[\w.-]+\/test\/[\w.-]+\.test\.ts)$/.exec(line);
      if (!match) throw new Error(`Invalid API observation in ${file}`);
      const [, name, status, test] = match;
      const call = calls.get(name);
      if (!call) continue;
      const codes = (call.tests[test] ??= []);
      const code = Number(status);
      if (!codes.includes(code)) codes.push(code);
      if (call.status === 'unseen') call.status = 'requested';
      if (answered(code)) call.status = 'answered';
    }
  }
  for (const call of calls.values()) {
    call.tests = Object.fromEntries(Object.entries(call.tests).sort(([a], [b]) => a.localeCompare(b)));
    for (const codes of Object.values(call.tests)) codes.sort((a, b) => a - b);
  }
  return Object.fromEntries([...calls].sort(([a], [b]) => a.localeCompare(b)));
}

interface Schema {
  [key: string]: unknown;
  $ref?: string;
  properties?: Record<string, Schema>;
  items?: Schema | boolean;
  additionalProperties?: Schema | boolean;
  prefixItems?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
  oneOf?: Schema[];
}
type JsonResponse = { content: { 'application/json': { schema: Schema } } };
interface ResponseDocument {
  components: { schemas: Record<string, Schema>; responses: Record<string, JsonResponse> };
  paths: Record<
    string,
    {
      post: {
        operationId: string;
        responses: { '200': JsonResponse } & Record<string, JsonResponse | { $ref: string }>;
      };
    }
  >;
}

/** A client may accept new fields. The reference should still describe every field Core writes.
 * Check at the point of use, after allOf has combined the fields of a base and its extensions.
 * A map or an engine-specific record declares its own additionalProperties. */
function observedFields(schemas: Record<string, Schema>) {
  const branches = ['anyOf', 'allOf', 'oneOf'] as const;
  function hasFields(s: Schema, seen: Set<Schema>): boolean {
    if (seen.has(s)) return false;
    seen.add(s);
    if (s.properties) return true;
    const ref = s.$ref && schemas[s.$ref.replace('#/components/schemas/', '')];
    if (ref && hasFields(ref, seen)) return true;
    return branches.some((kind) => s[kind]?.some((part) => hasFields(part, seen)));
  }
  function visit(s: Schema, complete = true): Schema {
    const copy = { ...s };
    if (complete && s.additionalProperties === undefined && hasFields(s, new Set())) copy.unevaluatedProperties = false;
    if (s.properties) copy.properties = map(s.properties);
    if (s.prefixItems) copy.prefixItems = s.prefixItems.map((item) => visit(item));
    if (typeof s.items === 'object') copy.items = visit(s.items);
    if (typeof s.additionalProperties === 'object') copy.additionalProperties = visit(s.additionalProperties);
    for (const kind of branches) if (s[kind]) copy[kind] = s[kind].map((part) => visit(part, false));
    return copy;
  }
  function map(entries: Record<string, Schema>, complete = true): Record<string, Schema> {
    return Object.fromEntries(Object.entries(entries).map(([name, schema]) => [name, visit(schema, complete)]));
  }
  return map;
}

/** Resolve reusable HTTP responses once, without duplicating them in each test process. */
export function responseContracts(doc: ResponseDocument) {
  const results: Record<string, Schema> = {};
  const others: Record<string, Schema> = {};
  const statuses: Record<string, Record<string, string>> = {};
  for (const [name, response] of Object.entries(doc.components.responses)) others[name] = response.content['application/json'].schema;
  for (const { post } of Object.values(doc.paths)) {
    const { operationId: name, responses } = post;
    const schema = responses[200].content?.['application/json']?.schema;
    if (!schema || !Object.keys(schema).length) throw new Error('Missing result schema for ' + name);
    results[name] = schema;
    statuses[name] = {};
    for (const [code, response] of Object.entries(responses)) {
      if (code === '200') continue;
      const ref = '$ref' in response && /^#\/components\/responses\/(\w+)$/.exec(response.$ref)?.[1];
      if (!ref || !Object.hasOwn(others, ref)) throw new Error('Missing response for ' + name + ' HTTP ' + code);
      statuses[name][code] = ref;
    }
  }
  const observed = observedFields(doc.components.schemas);
  return {
    components: { schemas: observed(doc.components.schemas, false) },
    results: observed(results),
    others: observed(others),
    statuses,
  };
}

/** A response is checked only where a test client parsed the body. Raw HTTP traffic proves reachability separately. */
export function responseEvidence(dir: string, results: Record<string, unknown>) {
  const checked = new Set<string>();
  const errors = new Set<string>();
  const additional = new Map<string, Set<string>>();
  for (const file of readdirSync(dir)) {
    if (!/^\d+\.checks$/.test(file)) continue;
    for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
      if (!line) continue;
      const [name, status, result] = line.split('\t');
      if (!Object.hasOwn(results, name) || !/^[1-5]\d\d$/.test(status) || !result)
        throw new Error('Invalid contract observation in ' + file);
      if (result !== 'ok') errors.add(name + ' HTTP ' + status + ' ' + result);
      else if (status === '200') checked.add(name);
      else {
        const names = additional.get(status) ?? new Set<string>();
        names.add(name);
        additional.set(status, names);
      }
    }
  }
  if (errors.size) throw new Error('Responses outside their OpenAPI schemas\n' + [...errors].sort().join('\n'));
  if (!checked.size) throw new Error('No JSON responses checked');
  return {
    checked: [...checked].sort(),
    remaining: Object.keys(results)
      .filter((name) => !checked.has(name))
      .sort(),
    additional: Object.fromEntries([...additional].map(([status, names]) => [status, [...names].sort()])),
  };
}

export function requireReleaseCoverage(calls: Record<string, Observation>, validated: ReturnType<typeof responseEvidence>) {
  const checked = new Set(validated.checked);
  const missing = Object.entries(calls)
    .filter(([name, call]) => call.status !== 'answered' || !checked.has(name))
    .map(([name]) => name);
  if (missing.length) throw new Error('Missing successful HTTP calls or checked results for ' + missing.sort().join(', '));
}

export function observeSuite(root: string, registry: Registry, document: ResponseDocument) {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-api-'));
  try {
    const contracts = responseContracts(document);
    writeFileSync(join(dir, 'responses.json'), JSON.stringify(contracts));
    const result = spawnSync('npm', ['test'], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, VIGIL_TEST_API_TRACES: dir },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Tests failed. API evidence and docs were left unchanged.');
    const calls = apiEvidence(registry, dir);
    if (!Object.values(calls).some((call) => call.status === 'answered')) throw new Error('No API responses observed during tests');
    const validated = responseEvidence(dir, contracts.results);
    if (process.env.VIGIL_TEST_RELEASE_VERSION) requireReleaseCoverage(calls, validated);
    const path = join(root, '.reports/api');
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'coverage.json'), JSON.stringify(calls, null, 2) + '\n');
    writeFileSync(join(path, 'contracts.json'), JSON.stringify(validated, null, 2) + '\n');
    console.log(
      `Matched successful JSON responses for ${validated.checked.length} of ${Object.keys(contracts.results).length} documented calls.`,
    );
    console.log('API observations saved in .reports/api/coverage.json and .reports/api/contracts.json');
    return calls;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
