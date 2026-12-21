/**
 * Approvals, as the whole app reads them: the requests that wait (the sidebar's amber count is the ones this person may
 * decide), which apps and secret environments have a policy (an app's "Protected" chip, "Request deploy"), and the open
 * break-glass windows (the band over every page). Core sends a nudge when any of it changes (`approval`), and
 * everything is read again.
 */
import { signal } from './signal';
import { initialSnapshot, snapshot } from './snapshot';
import type { ApprovalCover, ApprovalPolicy, ApprovalRequest, PermissionLevel } from '@vigil/shared';
import { toast } from '@/etro/ui/toast';
import { read, setApprovalWaitsHandler, type ReadResult } from './api';
import { earlyRead } from './early';
import { onLive, onReconnect } from './live';
import { go } from './router';
import { t } from '../i18n';

/** Alerts that close with what they are about, never by hand: a request's (with the request) and a break-glass window's (with the window) */
const SELF_CLOSING = new Set(['ApprovalRequested', 'BreakGlass']);
export const canDismissAlert = (type: string, level: PermissionLevel) => level === 'Manage' && !SELF_CLOSING.has(type);

type BreakGlassState = ReadResult<'GetBreakGlass'>;

export const approvals = (() => {
  const waiting = signal<ApprovalRequest[]>([]);
  const policies = signal<ApprovalPolicy[]>([]);
  const initialGlass: BreakGlassState = {
    mine: null,
    active: [],
    may_start: false,
    asks: { password: false, code: false, key: false, recent: false },
    max_minutes: 60,
  };
  const glass = signal(initialGlass);
  const waitingRead = snapshot();
  const policiesRead = snapshot();
  const glassRead = snapshot();
  /** counts up at every change: a page that shows more than this (a request's detail, the decided ones) reads again on it */
  const tick = signal(0);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  const readAll = async () => {
    const current = ++generation;
    // Let each source finish independently. A failed or slow policy read must not hold up the queue.
    async function apply<T>(request: Promise<T>, set: (value: T) => void, status: ReturnType<typeof snapshot>) {
      try {
        const answer = await request;
        if (current !== generation) return;
        set(answer);
        status.set({ at: Date.now(), error: null });
      } catch (error) {
        if (current === generation) status.set({ at: status().at, error });
      }
    }
    await Promise.all([
      apply(
        earlyRead('ListApprovalRequests', { status: 'pending' }, () => read('ListApprovalRequests', { status: 'pending' })),
        waiting.set,
        waitingRead,
      ),
      apply(
        earlyRead('ListApprovalPolicies', {}, () => read('ListApprovalPolicies')),
        policies.set,
        policiesRead,
      ),
      apply(
        earlyRead('GetBreakGlass', {}, () => read('GetBreakGlass')),
        glass.set,
        glassRead,
      ),
    ]);
    if (current !== generation) return;
    tick.set((n) => n + 1);
  };
  const start = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    waiting.set([]);
    policies.set([]);
    glass.set(initialGlass);
    for (const status of [waitingRead, policiesRead, glassRead]) status.set(initialSnapshot);
    void readAll();
  };
  /** read again, once for a burst of nudges */
  const refresh = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void readAll();
    }, 120);
  };
  onLive((e) => {
    if (e.type === 'approval') refresh();
  });
  onReconnect(refresh);
  // a call that Core answered with a request: said once, here, wherever it was made from
  setApprovalWaitsHandler((id) => {
    refresh();
    toast.warning(t('approvals.waitsForApproval'), {
      description: t('approvals.someoneElseDecides'),
      action: { label: t('approvals.openRequest'), onClick: () => go(`/approvals/${id}`) },
    });
  });
  const policyOf = (type: string, id: string | undefined) =>
    id ? policies().find((p) => p.target.type === type && p.target.id === id) : undefined;
  return {
    waiting,
    waitingRead,
    policiesRead,
    glassRead,
    /** the waiting requests this person may decide now */
    mine: () => waiting().filter((r) => r.may_decide),
    /** the waiting requests on one target */
    on: (type: string, id: string | undefined) => waiting().filter((r) => r.target.type === type && r.target.id === id),
    policies,
    glass,
    tick,
    start,
    refresh,
    policyOf,
    /** an app's policy covers this, and no break-glass window of this person's is open: the call asks instead of running */
    asksFirst: (id: string | undefined, cover: ApprovalCover) => !!policyOf('App', id)?.covers.includes(cover) && !glass().mine,
  };
})();
