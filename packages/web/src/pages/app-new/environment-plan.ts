/** The creation forms use the same plan for Review and Create. Display masking is never a storage decision. */
import { hasSecretRef, replaceSecretRefs, secretRef } from '@vigil/shared';
import type { KVPair } from '../../components/KeyValueEditor';
import { readEnv, unquoted, withRows, writeEnv, type EnvReader } from '../../lib/env-text.ts';

export function planEnvironment(app: string, pairs: KVPair[], existing: string[]) {
  const reserved = new Set(existing);
  const base =
    app
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'APP';
  const prefix = /^\d/.test(base) ? '_' + base : base;
  return pairs.flatMap((pair) => {
    const key = pair.key.trim();
    if (!key) return [];
    const ref = hasSecretRef(pair.value);
    const mixed = ref && !!replaceSecretRefs(pair.value.trim(), () => '');
    let name = '';
    if (pair.store && (!ref || mixed)) {
      const proposed = `${prefix}_${key}`;
      name = proposed.slice(0, 120);
      for (let i = 2; reserved.has(name); i++) {
        const suffix = '_' + i;
        name = proposed.slice(0, 120 - suffix.length) + suffix;
      }
      reserved.add(name);
    }
    return [{ pair, key, name, ref, mixed }];
  });
}

export type EnvironmentPlan = ReturnType<typeof planEnvironment>;

/** Replace each newly stored value in the draft immediately. A later refusal can be retried without recreating it. */
export async function saveEnvironment(
  plan: EnvironmentPlan,
  create: (key: string, name: string, value: string) => Promise<void>,
  saved: (id: string, reference: string) => void,
  reader: EnvReader = 'compose',
) {
  const rows: { id: string; key: string; value: string }[] = [];
  for (const { pair, key, name } of plan) {
    let value = pair.value;
    if (name) {
      // a secret holds the value itself, not the quotes round it in a file
      await create(key, name, reader === 'compose' ? unquoted(value) : value);
      value = secretRef(name);
      saved(pair.id, value);
    }
    rows.push({ id: pair.id, key, value });
  }
  // written as the deploy reads it: a value of several lines, say, in quotes
  return writeEnv(withRows(readEnv('', reader, String), rows));
}
