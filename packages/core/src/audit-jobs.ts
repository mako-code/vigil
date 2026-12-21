/**
 * What the audit log does by itself while Core runs: says a restore in the chain, signs the head every hour, prunes by
 * retention, sweeps old export files and ended sessions, and feeds the sinks. The security policy's hourly work runs
 * with it (idle API keys, old lockout rows, old invitations).
 */
import { auditCheckpoint, auditNoteRestore, pruneAudit } from './audit.ts';
import { startAuditForwarding } from './audit-forward.ts';
import { sweepAuditExports } from './modules/audit.ts';
import { endRestoredSessions, sweepSessions } from './users.ts';
import { disableIdleKeys } from './modules/policy.ts';
import { sweepFailures } from './lockout.ts';
import { sweepInvitations } from './lifecycle.ts';
import { log } from './log.ts';

const HOUR = 3_600_000;
let timer: ReturnType<typeof setInterval> | null = null;

function auditHourly() {
  // and the policy's own: API keys nobody used for its idle limit are turned off; old lockout rows and invitations go
  for (const job of [pruneAudit, auditCheckpoint, sweepAuditExports, sweepSessions, disableIdleKeys, sweepFailures, sweepInvitations]) {
    try {
      job();
    } catch (e) {
      log.error('An audit job failed', e);
    }
  }
}

export function startAudit() {
  try {
    auditNoteRestore();
  } catch (e) {
    log.error('The restore was not noted in the audit log', e);
  }
  // a restored database's sessions are the backup's: none of them signs anyone in (users.ts)
  try {
    const n = endRestoredSessions();
    if (n) log.info(`The restored database held ${n} open session${n === 1 ? '' : 's'}: ended. Everyone signs in again.`);
  } catch (e) {
    log.error('The sessions of the restored database were not ended', e);
  }
  auditHourly();
  if (!timer) timer = setInterval(auditHourly, HOUR);
  timer.unref();
  startAuditForwarding();
}
