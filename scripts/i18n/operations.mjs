import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coreRegistry } from '../core-registry.mts';

/** Activity shows registered writes, including dynamically named handlers, and changes Core records for itself. */
export async function operations() {
  const { calls } = await coreRegistry();
  const writes = new Set(calls.write);
  const src = join(import.meta.dirname, '../../packages/core/src');
  for (const file of globSync('**/*.ts', { cwd: src })) {
    const text = readFileSync(join(src, file), 'utf8');
    for (const match of text.matchAll(/\b(?:recordWrite|new UpdateLog)\(\s*'([A-Z][A-Za-z0-9]+)'/g)) writes.add(match[1]);
  }
  return { writes, registered: Object.values(calls).flat() };
}
