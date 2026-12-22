import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from '@typescript/typescript6';

export const clientFile = 'vigil-client.ts';
const root = join(import.meta.dirname, '..');
const source = (file: string) => readFileSync(join(root, file), 'utf8');
const parse = (file: string) => ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest);

function declaration(file: string, name: string) {
  const shared = parse(`packages/shared/src/${file}.ts`);
  for (const statement of shared.statements) {
    if ((ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) && statement.name.text === name) {
      return statement.getText(shared).replace(/^export /, '');
    }
  }
  throw new Error(`Missing ${name} in ${file}.ts`);
}

/** Bundle the workspace's type-only dependencies. Keep the executable client unchanged. */
export function standaloneClient() {
  const client = parse('packages/client/src/index.ts');
  const imports = client.statements.filter(ts.isImportDeclaration);
  if (!imports.length || imports.some((entry) => !entry.importClause?.isTypeOnly)) throw new Error('The client must only import types');
  const version = JSON.parse(source('packages/client/package.json')).version;
  const registry = source('packages/shared/src/api-calls.ts').replace(/^export interface (Reads|Writes|Executions) /gm, 'interface Api$1 ');
  return [
    `// Vigil TypeScript client ${version}. Import { VigilClient } from './vigil-client.ts'.`,
    '/*\n' + source('LICENSE').trimEnd() + '\n*/',
    client.text.slice(imports.at(-1)!.end).trim(),
    "type ResourceType = keyof ApiReads['ListAllResources']['result'];",
    'type Resource<T extends ResourceType = ResourceType> = ApiWrites[`Delete${T}`]["result"];',
    declaration('approvals', 'ApprovalHeld'),
    declaration('run-log', 'RunLogEvent'),
    declaration('run-log', 'RunEventStep'),
    declaration('events', 'VigilEvent'),
    registry,
  ].join('\n\n');
}

if (import.meta.main) process.stdout.write(standaloneClient());
