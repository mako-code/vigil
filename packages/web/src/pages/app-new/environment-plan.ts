/** The creation forms use the same plan for Review and Create. Display masking is never a storage decision. */
import { hasSecretRef, replaceSecretRefs, secretRef } from '@vigil/shared';
import type { KVPair } from '../../components/KeyValueEditor';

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
) {
  const lines: string[] = [];
  for (const { pair, key, name } of plan) {
    if (name) {
      await create(key, name, pair.value);
      const reference = secretRef(name);
      saved(pair.id, reference);
      lines.push(`${key}=${reference}`);
    } else lines.push(`${key}=${pair.value}`);
  }
  return lines.join('\n');
}
