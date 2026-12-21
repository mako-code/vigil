/**
 * What the secret manager says to the audit log (audit.ts), in one place. Each event names what happened and to what:
 * a secret's key, an environment's slug, a version number, a change's or a share's id, counts. Never a value: every
 * caller passes names only, and audit.ts drops any field that is not one of its own and checks every string against
 * the values Core knows.
 */
import type { AuditAction, AuditDetails, User } from '@vigil/shared';
import { audit as write } from './audit.ts';

export interface SecretEvent {
  type: Extract<
    AuditAction,
    | 'secret.revealed'
    | 'secret.exported'
    | 'secret.changed'
    | 'variable.changed'
    | 'secret.rolled_back'
    | 'secret.shared'
    | 'secret.share_viewed'
    | 'secret.rotated'
    | 'vault.rotated'
  >;
  /** who did it (`null`: nobody signed in, as when a share link is opened; Core itself when left out) */
  actor?: User | null;
  /** one line in plain words, with names and never a value */
  summary: string;
  /** the secret, the environment or the share it is about */
  target?: { type: string; id?: string; name?: string };
  /** the run that records the same thing, when there is one */
  run_id?: string;
  /** names, ids and counts: only the audit log's own detail fields are kept */
  data?: AuditDetails;
}

export function audit(e: SecretEvent): void {
  write({ action: e.type, actor: e.actor, target: e.target, run_id: e.run_id, details: { summary: e.summary, ...(e.data ?? {}) } });
}
