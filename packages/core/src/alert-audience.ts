/**
 * Who an alert is for, beyond who may read its target. Most alerts are for whoever may read what they are about; a
 * few are for chosen people only: an ApprovalRequested alert is for the people who may decide that request now (never
 * whoever asked for it). The module that knows the people registers the rule (modules/approvals.ts); the alert list,
 * its count, a browser's notifications and the live socket all ask `alertAudienceAllows`.
 */
import type { AlertType, User } from '@vigil/shared';

type Audience = (user: User, data: Record<string, unknown>) => boolean;
const audiences = new Map<string, Audience>();

/** Only the people this says yes to see an alert of this type (in the list, the count, the socket and a browser's push). */
export const setAlertAudience = (type: AlertType, who: Audience) => void audiences.set(type, who);

/** Whether alerts of this type are for chosen people only. */
export const hasAlertAudience = (type: string) => audiences.has(type);

/** Whether this person is someone an alert of this type and data is for (an alert type with no rule: anyone who may read it). */
export function alertAudienceAllows(user: User, type: string, data: Record<string, unknown>): boolean {
  const who = audiences.get(type);
  if (!who) return true;
  try {
    return who(user, data);
  } catch {
    return false;
  }
}
