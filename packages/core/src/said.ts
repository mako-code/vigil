/** Core's own words kept beside the English it wrote, by their code (`@vigil/shared/i18n/core`). No Core state. */
import type { Coded } from '@vigil/shared/i18n/core';

/**
 * An error's code beside the English kept for it, as `{ <field>_said: { code, params } }` (an alert's data, a run's
 * step), or nothing when the error is not in Core's own words (Docker's, git's, a socket's).
 */
export function saidOf(e: unknown, field: string): Record<string, Coded> {
  const c = (e as { code?: unknown })?.code;
  if (typeof c !== 'string' || !/^(err|alert)\./.test(c)) return {};
  const params = (e as { params?: Record<string, unknown> }).params;
  return { [`${field}_said`]: { code: c, ...(params ? { params } : {}) } };
}

/** A code of Core's catalog with its values, for the UI to say in the reader's language. */
export const coded = (code: string, params?: Record<string, unknown>): Coded => ({ code, ...(params ? { params } : {}) });
