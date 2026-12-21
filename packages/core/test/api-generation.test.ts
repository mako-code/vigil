import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inferredResults } from '../../../scripts/api-results.mts';

function source(t: TestContext, body: string) {
  const root = mkdtempSync(join(tmpdir(), 'vigil API #'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const core = join(root, 'packages/core');
  const src = join(core, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(core, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'es2024', strict: true, types: [] } }));
  writeFileSync(
    join(src, 'api.ts'),
    `
    export declare function read(name:string,handler:()=>unknown):void;
    export declare function write(name:string,handler:()=>unknown):void;
  `,
  );
  writeFileSync(join(src, 'handlers.ts'), "import {read,write} from './api';\n" + body);
  return root;
}

test('return type extraction follows the registry, unwraps promises and models JSON absence', (t) => {
  const root = source(
    t,
    `
    declare const count:number|undefined;
    read('ReadMaybe',async()=>count);
    write('WriteVoid',()=>{});
    read('ReadState',()=>({nested:{count}, omitted:undefined, value: true as const}));
    write('Projected',()=>JSON.parse('{}'));
    function anotherLibrary(read:(name:string,handler:()=>unknown)=>void) {
      read('Other',()=>JSON.parse('{}'));
    }
  `,
  );
  const result = inferredResults(root, { Projected: 'string' });
  assert.match(result, /ReadMaybe: "(number \| null|null \| number)"/);
  assert.match(result, /WriteVoid: "null"/);
  assert.match(result, /ReadState: "\{ nested: \{ count\?: number; \}; value: true; \}"/);
  assert.doesNotMatch(result, /Projected|Other|omitted|undefined/);
  assert.equal(result.includes(root), false);
});

test('registration without a known response needs an explicit result', (t) => {
  const root = source(t, `write('Untyped',()=>JSON.parse('{}'));`);
  assert.throws(() => inferredResults(root, {}), /Untyped needs a declared JSON result/);
});

test('list facts follow resource registrations, including named functions and optional fields', (t) => {
  const root = source(
    t,
    `
    import {defineResourceType} from './resources';
    declare const version: string | undefined;
    function facts(){return {version, enabled: true as const}}
    defineResourceType('Job',{listInfo:facts});
    defineResourceType('Job',{});
    defineResourceType('Service',{listInfo:()=>({name:'one'})});
    function external(defineResourceType:(name:string,config:object)=>void){
      defineResourceType('Ignore',{listInfo:()=>({unrelated:true})});
    }
  `,
  );
  writeFileSync(
    join(root, 'packages/core/src/resources.ts'),
    'export declare function defineResourceType(name:string,config:{listInfo?:()=>object}):void;',
  );
  const result = inferredResults(root, {});
  assert.ok(result.includes('Job: "{ version?: string; enabled: true; }"'));
  assert.ok(result.includes('Service: "{ name: string; }"'));
  assert.doesNotMatch(result, /Ignore|unrelated/);
});
