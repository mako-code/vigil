/** Build tools need Core's real handlers without booting its services. Each process takes one snapshot. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { registry } from '../packages/core/src/api.ts';
import type { Core } from '../packages/core/src/core.ts';

export async function withRegistry<T>(snapshot: (calls: ReturnType<typeof registry>) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-registry-'));
  let store: Core['db'] | undefined;
  try {
    const { initCore } = await import('../packages/core/src/core.ts');
    store = initCore({ data_dir: dir, local_agent: false }).db;
    const { registerAll } = await import('../packages/core/src/modules/index.ts');
    const { registry } = await import('../packages/core/src/api.ts');
    registerAll();
    return await snapshot(registry());
  } finally {
    store?.sql.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function coreRegistry({ withDocument = false } = {}) {
  return withRegistry(async ({ reads, writes, executes }) => ({
    calls: { read: [...reads.keys()], write: [...writes.keys()], execute: [...executes.keys()] },
    document: withDocument ? (await import('../packages/core/src/openapi.ts')).openapi() : undefined,
  }));
}
