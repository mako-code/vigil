/**
 * Leak scanning on save (shared/src/leaks.ts over an app's compose text and environment, and a deployment's
 * environment). What leaves this file for an API answer is masked (`leakFindings`); the values are used in two places
 * only: to take them out of a run's before-and-after text (`withoutLeaks`), and to make one a secret
 * (modules/leaks.ts). Nothing here logs.
 */
import type { LeakFinding, LeakMatch, Resource } from '@vigil/shared';
import { maskLeak, redact, scanLeaks } from '@vigil/shared';

type Scanned = { type: string; config: unknown };

/** The fields of a resource that are scanned, with how each is read. */
export function leakFields(r: Scanned): { field: string; text: string; kind: 'compose' | 'env' }[] {
  const c = (r.config ?? {}) as { compose?: unknown; environment?: unknown; source?: string };
  const out: { field: string; text: string; kind: 'compose' | 'env' }[] = [];
  // an app's compose text is its own only when it is written in Vigil (not on the host, not in a repository)
  if (r.type === 'App' && typeof c.compose === 'string' && c.compose && (c.source ?? 'vigil') === 'vigil')
    out.push({ field: 'compose', text: c.compose, kind: 'compose' });
  if (r.type === 'App' && typeof c.environment === 'string' && c.environment)
    out.push({ field: 'environment', text: c.environment, kind: 'env' });
  return out;
}

/** Every credential written out in an app's text, WITH its value: never returned, never logged. */
export function leakMatches(r: Scanned): LeakMatch[] {
  try {
    return leakFields(r).flatMap((f) => scanLeaks(f.text, f.field, { kind: f.kind }));
  } catch {
    // a scan never blocks a save
    return [];
  }
}

/** The findings as an API answer carries them: the field, the line and a masked excerpt. */
export const leakFindings = (r: Scanned): LeakFinding[] => leakMatches(r).map(maskLeak);

/**
 * A run's before-and-after text of a resource without the credentials the scan found in it: a run is read by
 * everyone with View on the resource and outlives the text, so a value someone then makes a secret is not kept there.
 */
export function withoutLeaks(text: string, ...rs: (Resource | undefined)[]): string {
  if (!text) return text;
  const values = new Set<string>();
  for (const r of rs) {
    if (!r) continue;
    try {
      // every text the declaration writes out, whether or not it is what deploys (a compose text left on an app
      // whose files are now in a repo is still written into its declaration)
      const c = (r.config ?? {}) as { compose?: unknown; environment?: unknown };
      if (typeof c.compose === 'string') for (const m of scanLeaks(c.compose, 'compose', { kind: 'compose' })) values.add(m.value);
      if (typeof c.environment === 'string') for (const m of scanLeaks(c.environment, 'environment', { kind: 'env' })) values.add(m.value);
    } catch {
      // a config that does not read has nothing to scan
    }
  }
  return values.size ? redact(text, [...values]) : text;
}
