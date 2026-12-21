import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from '@typescript/typescript6';
import { typescriptOf, type Call } from '../../../packages/web/src/pages/api/calls.ts';
import { clientFile, standaloneClient } from '../../../scripts/standalone-client.mts';

/** Compile every copyable example in its own module. No examples are executed. */
export function checkClientExamples(calls: Pick<Call, 'kind' | 'name' | 'schema'>[]) {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-examples-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, clientFile), standaloneClient());
    const inputs = calls.map((call) => {
      const file = join(dir, `${call.kind}-${call.name}.ts`);
      writeFileSync(file, typescriptOf(call, 'https://vigil.example.com'));
      return file;
    });
    const project = ts.createProgram(inputs, {
      target: ts.ScriptTarget.ES2024,
      module: ts.ModuleKind.NodeNext,
      strict: true,
      noEmit: true,
      allowImportingTsExtensions: true,
      skipLibCheck: true,
      types: [],
    });
    const host = { getNewLine: () => '\n', getCurrentDirectory: () => dir, getCanonicalFileName: (file: string) => file };
    return ts.getPreEmitDiagnostics(project).map((d) => ts.formatDiagnostic(d, host).trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
