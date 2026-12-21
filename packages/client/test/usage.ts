/** Compile-only examples for consumers of the TypeScript client. */
import type {
  ListQuery,
  Resource,
  ResourceTarget,
  SecretChange,
  SecretChangeResult,
  StoredSecret,
  Update,
  VigilClient,
} from '@vigil/client';

declare const vigil: VigilClient;
declare const extension: string;
const query: ListQuery = { limit: 50 };
const apps: Resource<'App'>[] = await vigil.read('ListAppsWithConfig', query);
const app = await vigil.read('GetApp', { app: apps[0].id });
app.leaks_fixable satisfies boolean;
(await vigil.write('UpdateApp', { app: app.id, config: {} })).warnings satisfies string[] | undefined;
const item: StoredSecret = (await vigil.read('ListStoredSecrets')).secrets[0];
(await vigil.read('GetSecret', { id: item.id })).next_rotation satisfies number | null;
const change: SecretChange = { name: 'COLOR', value: 'blue', is_secret: false };
(await vigil.write('SetSecrets', { changes: [change], source: 'api' })) satisfies SecretChangeResult;
(await vigil.read('PlanBlueprintFiles', { blueprint: 'web', files: [] })).resource_changes.length satisfies number;
const run: Update = await vigil.execute('RunWorkflow', { workflow: 'demo' });
run.target satisfies ResourceTarget;
await vigil.executeAndWait('BackupCoreDatabase');
(await vigil.read<{ message: string }>('FutureRead')).message satisfies string;
await vigil.read(extension, {});

// @ts-expect-error GetApp needs a selector
await vigil.read('GetApp');
// @ts-expect-error list filters are typed
await vigil.read('ListApps', { limit: '10' });
// @ts-expect-error a write needs its target
await vigil.write('UpdateApp', { config: {} });
// @ts-expect-error the workflow selector must be a string
await vigil.execute('RunWorkflow', { workflow: 3 });
// @ts-expect-error waiting for the result has the same parameter contract
await vigil.executeAndWait('RunWorkflow', { workflow: 3 });
// @ts-expect-error a registered read cannot be called as a write
await vigil.write('GetApp', { app: 'demo' });
// @ts-expect-error a call with no parameters should not accept a misspelled filter
await vigil.read('ListAllResources', { app: 'web' });
