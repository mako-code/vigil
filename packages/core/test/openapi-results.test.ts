/**
 * What calls answer, in /openapi.json (openapi.ts, openapi-results.ts): every execution its run, every resource
 * type's generic calls their resource or list rows, the calls openapi-results.ts names; every named type a component,
 * every $ref leading to one. The registry is loaded as scripts/features.mjs does (a scratch store, nothing listens).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreRegistry } from '../../../scripts/core-registry.mts';
import { RESOURCE_TYPES, SIGN_IN_ICONS } from '@vigil/shared';
import { RESULTS } from '../src/openapi-results.ts';
import { INFERRED_RESULTS } from '../src/api-inferred.ts';

const { calls, document } = await coreRegistry({ withDocument: true });
assert.ok(document);
const doc = JSON.parse(JSON.stringify(document)) as {
  info: { 'x-calls': { total: number; with_params: number; with_result: number } };
  components: {
    schemas: Record<string, Record<string, unknown>>;
    responses: Record<string, { description: string; content: { 'application/json': { schema: Record<string, unknown> } } }>;
  };
  paths: Record<
    string,
    { post: { responses: Record<string, unknown> & { '200': { content?: { 'application/json': { schema: Record<string, unknown> } } } } } }
  >;
};
const registry = () => ({ reads: new Set(calls.read), writes: new Set(calls.write), executes: new Set(calls.execute) });

const resultOf = (name: string) => doc.paths[`/api/v1/${name}`]?.post.responses['200'].content?.['application/json'].schema;
const PLURAL: Record<string, string> = {
  Server: 'Servers',
  Swarm: 'Swarms',
  App: 'Apps',
  Build: 'Builds',
  Workflow: 'Workflows',
  Blueprint: 'Blueprints',
  NotificationChannel: 'NotificationChannels',
  Sandbox: 'Sandboxes',
};

test('the linked identity schema lists every icon that a sign-in provider can use', () => {
  const identity = doc.components.schemas.LinkedIdentity as { properties: Record<string, unknown> };
  assert.deepEqual(identity.properties.icon, { $ref: '#/components/schemas/SignInIcon' });
  assert.deepEqual(doc.components.schemas.SignInIcon.enum, [...SIGN_IN_ICONS]);
});

test('the editor and agent calls have typed success responses, including both schedule outcomes', () => {
  for (const [name, type] of Object.entries({
    ParseCompose: 'ComposeSummary',
    GetAppCompose: 'ComposeConfigResult',
    GetAgentInformation: 'AgentInformationResult',
    GetAgentUpgrade: 'AgentUpgradeResult',
  }))
    assert.deepEqual(resultOf(name), { $ref: '#/components/schemas/' + type });
  const schedule = resultOf('PreviewSchedule') as { anyOf: { required: string[] }[] };
  assert.deepEqual(
    schedule.anyOf.map((outcome) => outcome.required.sort()),
    [
      ['cron', 'runs', 'timezone'],
      ['error', 'runs'],
    ],
  );
  assert.deepEqual(resultOf('GetServerStatsHistory'), { type: 'array', items: { $ref: '#/components/schemas/ServerHistoryPoint' } });
});

test('every execution answers its run, a component with the fields a client follows', () => {
  const { executes } = registry();
  assert.ok(executes.size > 50);
  for (const name of executes) assert.deepEqual(resultOf(name), { $ref: '#/components/schemas/Run' }, name);
  const u = doc.components.schemas.Run as { properties: Record<string, unknown>; required: string[] };
  for (const f of ['id', 'operation', 'status', 'logs', 'success', 'target', 'start_ts']) assert.ok(u.properties[f], `Update.${f}`);
  for (const f of ['id', 'operation', 'status', 'logs']) assert.ok(u.required.includes(f), `Update.${f} is required`);
  assert.deepEqual(u.properties.logs, { type: 'array', items: { $ref: '#/components/schemas/Log' } });
  assert.deepEqual((doc.components.schemas.RunStatus as { enum: string[] }).enum, ['Queued', 'InProgress', 'Complete']);
});

test('fleet containers identify their server and omit the labels of single-server rows', () => {
  for (const [call, type, base] of [
    ['ListContainers', 'ContainerListItem', 'ContainerSummary'],
    ['ListAllContainers', 'FleetContainer', 'ContainerSummary'],
    ['ListAllContainerStats', 'FleetContainerStats', 'ContainerStats'],
  ]) {
    assert.deepEqual(resultOf(call), { type: 'array', items: { $ref: '#/components/schemas/' + type } });
    const row = doc.components.schemas[type] as { allOf: [unknown, { required: string[]; properties: Record<string, unknown> }] };
    assert.deepEqual(row.allOf[0], { $ref: '#/components/schemas/' + base });
    const common = doc.components.schemas[base] as { required: string[]; properties: Record<string, unknown> };
    assert.ok(common.required.includes('name'));
    assert.ok(!('labels' in common.properties));
    const extra = row.allOf[1];
    assert.equal(extra.required.includes('server_id'), call !== 'ListContainers');
    assert.equal('labels' in extra.properties, call === 'ListContainers');
  }
});

test('the dashboard and individual lists describe the same rows, with can_attach only on destinations', () => {
  const all = resultOf('ListAllResources') as { properties: Record<string, unknown>; required: string[] };
  for (const [type, plural] of Object.entries(PLURAL)) {
    assert.ok(all.required.includes(type));
    assert.deepEqual(all.properties[type], resultOf('List' + plural));
    const item = doc.components.schemas[type + 'ListItem'] as { properties: Record<string, unknown>; required: string[] };
    const infoName = type + 'ListInfo';
    assert.deepEqual(item.properties.info, { $ref: `#/components/schemas/${infoName}` });
    const info = doc.components.schemas[infoName] as { properties: Record<string, unknown> };
    assert.ok(Object.keys(info.properties).length, infoName + ' needs typed fields');
    const destination = type === 'Server' || type === 'Swarm';
    assert.ok(item.required.includes('permission_level'));
    assert.equal(item.required.includes('can_terminal'), type === 'Server');
    assert.equal('can_terminal' in item.properties, type === 'Server');
    assert.equal(item.required.includes('can_attach'), destination);
    assert.equal('can_attach' in item.properties, destination);
  }
});

test('the generic calls of every resource type answer their resource, its list rows or counts', () => {
  for (const type of RESOURCE_TYPES) {
    const pl = PLURAL[type];
    assert.deepEqual(resultOf(`List${pl}`), { type: 'array', items: { $ref: `#/components/schemas/${type}ListItem` } }, `List${pl}`);
    assert.deepEqual(
      resultOf(`List${pl}WithConfig`),
      { type: 'array', items: { $ref: `#/components/schemas/${type}` } },
      `List${pl}WithConfig`,
    );
    const get = resultOf(`Get${type}`) as { allOf: Record<string, unknown>[] };
    assert.deepEqual(get.allOf[0], { $ref: `#/components/schemas/${type}` }, `Get${type}`);
    assert.ok(resultOf(`Get${type}Busy`), `Get${type}Busy`);
    assert.ok(resultOf(`Count${pl}`), `Count${pl}`);
    for (const verb of ['Create', 'Copy', 'Update', 'Rename', 'Delete']) assert.ok(resultOf(`${verb}${type}`), `${verb}${type}`);
    // the resource's config is its zod schema's, its state its type's states
    const r = doc.components.schemas[type] as { properties: Record<string, unknown> };
    assert.deepEqual(r.properties.config, { $ref: `#/components/schemas/${type}Config` });
    // (a builder's is one of its kinds: a union)
    const cfg = doc.components.schemas[`${type}Config`] as { type?: string; oneOf?: unknown[]; anyOf?: unknown[] };
    assert.ok(cfg.type === 'object' || cfg.oneOf?.length || cfg.anyOf?.length, `${type}Config`);
    const item = doc.components.schemas[`${type}ListItem`] as { properties: { state: unknown } };
    assert.ok(item.properties.state, `${type}ListItem.state`);
  }
  assert.ok((doc.components.schemas.AppState as { enum: string[] }).enum.includes('Running'));
  assert.ok((doc.components.schemas.AppConfig as { properties: Record<string, unknown> }).properties.compose);
});

test('named and inferred results have a single owner and match registered calls', () => {
  const { reads, writes } = registry();
  for (const name of [...Object.keys(RESULTS), ...Object.keys(INFERRED_RESULTS)]) {
    const kind = reads.has(name) ? 'read' : writes.has(name) ? 'write' : undefined;
    assert.ok(kind, `${name} is not registered`);
    assert.notEqual(Object.hasOwn(RESULTS, name), Object.hasOwn(INFERRED_RESULTS, name), name);
    assert.ok(resultOf(name), `${name} has a result`);
  }
  assert.deepEqual(resultOf('GetRun'), { $ref: '#/components/schemas/Run' });
  assert.deepEqual(resultOf('ListUsers'), { type: 'array', items: { $ref: '#/components/schemas/UserResult' } });
  assert.deepEqual(resultOf('ListApiKeys'), { type: 'array', items: { $ref: '#/components/schemas/ApiKey' } });
  const made = resultOf('CreateApiKey') as { properties: Record<string, unknown>; required: string[] };
  assert.deepEqual(new Set(made.required), new Set(['key', 'secret', 'access', 'where', 'reveal_paths', 'allowed_cidrs']));
  // an API key as listed never carries its secret
  const key = doc.components.schemas.ApiKey as { properties: Record<string, unknown> };
  assert.ok(key.properties.key && !key.properties.secret && !key.properties.secret_hash);
  assert.deepEqual(resultOf('GetTag'), { anyOf: [{ $ref: '#/components/schemas/Tag' }, { type: 'null' }] });
});

test('repository and template lists keep fields specific to each source', () => {
  const repos = resultOf('ListGitRepos') as { items: { $ref: string } };
  const repo = doc.components.schemas[repos.items.$ref.split('/').at(-1)!] as { properties: Record<string, unknown>; required: string[] };
  for (const k of ['via', 'provider', 'installation', 'https']) {
    assert.ok(repo.properties[k], k);
    assert.ok(!repo.required.includes(k), k);
  }
  const templates = resultOf('ListAppTemplates') as { items: { anyOf: { properties: { source: { const: string } } }[] } };
  const variants = new Map(templates.items.anyOf.map(({ properties }) => [properties.source.const, properties]));
  assert.deepEqual([...variants.keys()].sort(), ['library', 'remote', 'yours']);
  assert.ok('icon' in variants.get('library')!);
  assert.ok('compose' in variants.get('yours')!);
  assert.ok('source_host' in variants.get('remote')!);
  assert.ok(!('compose' in variants.get('remote')!));
});

test('empty resources need no history and unused keys may have a null timestamp', () => {
  for (const name of ['AppInfo', 'BuildInfo', 'BlueprintInfo']) assert.deepEqual(doc.components.schemas[name].required ?? [], [], name);
  const key = doc.components.schemas.ApiKey as { properties: Record<string, unknown> };
  assert.deepEqual(key.properties.last_used_at, { anyOf: [{ type: 'number' }, { type: 'null' }] });
  const app = resultOf('GetApp') as { allOf: { required: string[] }[] };
  assert.deepEqual(app.allOf[1].required, ['state', 'permission', 'leaks', 'leaks_fixable']);
});

test('results preserve variants, projections and the optional fields of templates', () => {
  const { ChangeNote, WorkflowTemplate, VolumeBackup, SwarmHealth, CiTrustRule } = doc.components.schemas;
  const notes = ChangeNote.anyOf as { properties: { code: { const: string } } }[];
  assert.deepEqual(
    notes.map((n) => n.properties.code.const),
    ['rollback', 'revert', 'restore'],
  );
  assert.deepEqual(SwarmHealth.enum, ['Healthy', 'Unhealthy', 'Down', 'Unknown']);
  const config = (WorkflowTemplate.properties as { config: Record<string, unknown> }).config;
  assert.ok(config.properties);
  assert.equal(config.required, undefined);
  const backup = VolumeBackup.properties as Record<string, unknown>;
  assert.ok(backup.id && backup.destination);
  assert.deepEqual((backup.encryption as { required: string[] }).required, ['key_id', 'header']);
  const settings = doc.components.schemas.VolumeBackupSettings.properties as {
    s3: { anyOf: { properties: Record<string, unknown>; required: string[] }[] };
  };
  const s3 = settings.s3.anyOf[0];
  assert.ok(s3.properties.access_key_id);
  assert.equal(s3.properties.secret_access_key, undefined);
  assert.ok(s3.required.includes('secret_set') && !s3.required.includes('access_key_id'));
  const rule = CiTrustRule.required as string[];
  assert.ok(rule.includes('id') && rule.includes('match'));
});

test('every API call has a result, and every component is reachable from a call', () => {
  const refs = new Set<string>();
  const walk = (x: unknown) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) return x.forEach(walk);
    for (const [k, v] of Object.entries(x)) {
      if (k === '$ref' && typeof v === 'string') {
        if (refs.has(v)) continue;
        refs.add(v);
        const [, , section, name] = v.split('/');
        assert.ok(section === 'schemas' || section === 'responses', v);
        const component = doc.components[section][name];
        assert.ok(component && Object.keys(component).length > 1, v);
        walk(component);
      } else walk(v);
    }
  };
  walk(doc.paths);
  assert.equal(refs.size, Object.keys(doc.components.schemas).length + Object.keys(doc.components.responses).length);
  const { reads, writes, executes } = registry();
  for (const name of [...reads, ...writes, ...executes]) {
    const schema = resultOf(name);
    assert.ok(schema && Object.keys(schema).some((key) => key !== 'description'), name);
  }
  assert.equal(doc.info['x-calls'].with_result, reads.size + writes.size + executes.size);
});

test('approvals are a separate reply only on operations that can be held', () => {
  const responsesOf = (name: string) => doc.paths['/api/v1/' + name].post.responses;
  for (const name of ['DeployApp', 'UpdateApp', 'DeleteApprovalPolicy', 'UpdateSecretEnvironment']) {
    assert.deepEqual(responsesOf(name)[202], { $ref: '#/components/responses/ApprovalHeld' }, name);
  }
  for (const name of ['GetApp', 'RunWorkflow', 'CreateApp']) assert.equal(responsesOf(name)[202], undefined, name);
  const schema = doc.components.responses.ApprovalHeld.content['application/json'].schema;
  assert.deepEqual(schema.required, ['approval_request', 'message']);
  const props = schema.properties as { approval_request: { properties: { status: { const: string } }; required: string[] } };
  assert.deepEqual(props.approval_request.required, ['id', 'status']);
  assert.equal(props.approval_request.properties.status.const, 'pending');
  assert.deepEqual(responsesOf('UpdateApp').default, { $ref: '#/components/responses/Refusal' });
  assert.deepEqual(doc.components.responses.Refusal.content['application/json'].schema.required, ['error']);
});

test('inspection results name the Docker fields used by the console and leave room for engine extensions', () => {
  for (const [kind, fields] of Object.entries({
    Container: ['Id', 'Config', 'Mounts', 'HostConfig', 'NetworkSettings'],
    Image: ['Id', 'Config', 'RepoTags', 'RepoDigests'],
    Network: ['Id', 'Name', 'Driver', 'IPAM', 'Containers'],
    Volume: ['Name', 'Driver', 'Mountpoint'],
  })) {
    const name = `${kind}Inspection`;
    assert.deepEqual(resultOf(`Inspect${kind}`), { $ref: `#/components/schemas/${name}` });
    const schema = doc.components.schemas[name] as { properties: Record<string, unknown>; additionalProperties?: unknown };
    for (const field of fields) assert.ok(schema.properties[field], `${name}.${field}`);
    assert.notEqual(schema.additionalProperties, false);
  }
});

test('list activity includes field sets that only apply to notification channels and cancelled runs', () => {
  const activity = resultOf('GetListActivity') as { properties: Record<string, unknown>; required: string[] };
  for (const field of ['delivery_counts', 'deliveries', 'recent_deliveries']) {
    assert.ok(activity.properties[field], field);
    assert.ok(!activity.required.includes(field));
  }
  assert.ok((doc.components.schemas.ListRun.properties as Record<string, unknown>).cancelled);
});

test('secret listings describe each environment, version comparisons allow missing values and previews stand apart from changes', () => {
  const contents = { additionalProperties: { type: 'object', required: ['version', 'digest', 'updated_at', 'updated_by'] } };
  assert.partialDeepStrictEqual(resultOf('ListStoredSecrets'), {
    properties: { secrets: { items: { properties: { values: contents } } } },
  });
  assert.partialDeepStrictEqual(resultOf('GetSecret'), { properties: { values: contents } });
  const comparison = resultOf('DiffSecretVersions');
  assert.partialDeepStrictEqual(comparison, { properties: { values: { required: ['from', 'to'] } } });
  assert.ok(Array.isArray(comparison?.required) && !comparison.required.includes('values'));
  assert.partialDeepStrictEqual(resultOf('ImportSecrets'), {
    anyOf: [{ properties: { status: { const: 'preview' } } }, { properties: { status: { enum: ['applied', 'pending', 'unchanged'] } } }],
  });
});
