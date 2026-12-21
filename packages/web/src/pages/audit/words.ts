/**
 * The audit log's words (Security › Audit log): an event's action, kind, outcome, actor and target in the person's
 * language, a session's device, a detail's value, and who may read the log at all.
 */
// i18n-dynamic: audit.action.
// i18n-dynamic: audit.group.
// i18n-dynamic: audit.outcome.
// i18n-dynamic: audit.reason.
// i18n-dynamic: audit.method.
// i18n-dynamic: audit.actor.
// i18n-dynamic: audit.via.
// i18n-dynamic: audit.range.
// i18n-dynamic: audit.broken.
import { providerOfMethod, type AuditEvent } from '@vigil/shared';
import { providerName } from '../../lib/sign-in';
import { deviceWords } from '../../components/Sessions';
import { list, num } from '../../lib/format';
import { fmt, t, tk } from '../../i18n';

/** what the signed-in person's record says of them (/auth/me) */
interface Person {
  admin?: boolean;
  super_admin?: boolean;
}
export const isAdmin = (u: Person | null | undefined) => !!(u?.admin || u?.super_admin);

export const RANGES = ['day', 'week', 'month', 'all'] as const;
export type Range = (typeof RANGES)[number];
export const RANGE_MS: Record<Range, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000, all: 0 };
export const OUTCOMES = ['success', 'failure', 'denied'] as const;

/** an action in words; its stable name (for SIEM rules) is in its record and on hover */
export const actionWords = (action: string) => tk(`audit.action.${action}`, undefined, action);
export const groupWords = (g: string) => tk(`audit.group.${g}`);
export const outcomeWords = (o: string) => tk(`audit.outcome.${o}`);
export const rangeWords = (r: Range) => tk(`audit.range.${r}`);
export const brokenWords = (reason: string) => tk(`audit.broken.${reason}`);
export const viaWords = (via: string) => tk(`audit.via.${via}`, undefined, via);
export const actorTypeWords = (type: string) => tk(`audit.actor.${type}`, undefined, type);
export const actorWords = (e: Pick<AuditEvent, 'actor_name' | 'actor_type'>) => e.actor_name || actorTypeWords(e.actor_type);

/** a session's id is long and says nothing to a person: its first eight characters tell two apart */
export const shortId = (e: Pick<AuditEvent, 'target_type' | 'target_id'>) =>
  e.target_type === 'Session' && e.target_id.length > 12 ? `${e.target_id.slice(0, 8)}…` : e.target_id;

/** what an event was about: its target's name, a session as the device it was on, or the names it carries */
export function targetWords(e: Pick<AuditEvent, 'target_name' | 'target_id' | 'target_type' | 'user_agent' | 'details'>): string {
  if (e.target_name) return e.target_name;
  if (e.target_type === 'Session') return deviceWords(e.user_agent ?? '');
  if (e.target_id) return shortId(e);
  const names = (e.details as { names?: unknown } | undefined)?.names;
  if (Array.isArray(names) && names.length)
    return list(names.slice(0, 3).map(String)) + (names.length > 3 ? ` +${num(names.length - 3)}` : '');
  return '';
}

/** a detail's value in words: a list, a sign-in method or provider, a reason, yes or no, else as it is */
export function detailWords(k: string, v: unknown): string {
  if (Array.isArray(v)) return fmt().list(v.map(String));
  const via = k === 'method' ? providerOfMethod(String(v)) : undefined;
  if (via) return t('audit.methodProvider', { name: providerName(via.id) });
  if (k === 'reason' || k === 'method' || k === 'second_factor')
    return v ? tk(`audit.${k === 'reason' ? 'reason' : 'method'}.${String(v)}`, undefined, String(v)) : t('audit.none');
  if (typeof v === 'boolean') return v ? t('audit.yes') : t('audit.no');
  return String(v);
}
