import type { SecretEnv } from '../../lib/secret-api';

type Environment = Pick<SecretEnv, 'slug' | 'name' | 'protected'>;
type Write = { status: 'pending' | 'applied' | 'unchanged' };
type Result = { env: Environment } & ({ status: 'saved' | 'pending' } | { status: 'failed'; error: string });
export interface SecretSave {
  id: string | null;
  rows: Result[];
}

/**
 * The first write reserves the name. If it fails, stop before setting values on a name we may not own.
 * A protected first write can succeed with a null id. The receipt, not the id, tells us to skip creation.
 * Keep only outcomes here. Draft values live in the open form and are read only for a write we still need.
 */
export async function saveEnvironments(p: {
  targets: Environment[];
  previous?: SecretSave;
  create: (env: string) => Promise<Write & { id: string | null }>;
  set: (env: string) => Promise<Write>;
  errorText: (e: unknown) => string;
}): Promise<SecretSave> {
  const rows: Result[] = [];
  let id = p.previous?.id ?? null;
  const jobs = p.previous?.rows ?? p.targets.map((env) => ({ env, status: 'new' as const }));
  for (const job of jobs) {
    if (job.status === 'saved' || job.status === 'pending') {
      rows.push(job);
      continue;
    }
    const { env } = job;
    if (!p.previous && !rows.length) {
      const made = await p.create(env.slug);
      id = made.id;
      rows.push({ env, status: made.status === 'pending' ? 'pending' : 'saved' });
      continue;
    }
    try {
      const result = await p.set(env.slug);
      rows.push({ env, status: result.status === 'pending' ? 'pending' : 'saved' });
    } catch (e) {
      rows.push({ env, status: 'failed', error: p.errorText(e) });
    }
  }
  return { id, rows };
}
