/**
 * The top bar's two popovers (Etro's Popover, grown from their buttons):
 *   ActivityButton  what runs now (a working mark and a brief result on the button; the count is what came since you
 *                   last looked), then the latest runs and changes this person may see, each opening its run; opening
 *                   it is looking, so the count clears; "All activity" opens the page.
 *   AlertsButton    the open alerts, the most serious first, each opening what it is about, with Dismiss for those who
 *                   may end it (an admin, or Manage on what it is about; never one that closes itself, and Core's own
 *                   only for admins, as on the Alerts page); "All alerts" opens the page.
 */
import { useMemo, useState } from 'react';
import { alertPath, compareSeverity, RESOURCE_TYPES, UNSEEN_CAP } from '@vigil/shared';
import { Popover, PopoverContent, PopoverTrigger } from '@/etro/ui/popover';
import { Button } from '@/etro/ui/button';
import { Badge } from '@/etro/ui/badge';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { BellIcon, BellOffIcon, ChevronRightIcon, HistoryIcon } from '@/etro/ui/icons';
import { useValue } from '../lib/signal';
import { store, useListLevel, type UpdateItem } from '../lib/store';
import { ago, dateTime, opWords, stageWords, tick } from '../lib/format';
import { A, go, useQuery } from '../lib/router';
import { current } from '../lib/snapshot';
import { SnapshotNotice } from '../components/SnapshotNotice';
import { TYPE_ICON } from '../lib/icons';
import { ALERT_WORDS } from '../lib/alert-words';
import { alertSaid } from '../lib/alert-said';
import { canDismissAlert } from '../lib/approvals';
import { Dismiss, alertLevelWord, alertStatus } from '../components/AlertRow';
import { t } from '../i18n';

/** the mark a run wears: at work while it runs, its check, a dash when cancelled, the fault when it failed */
const runMark = (u: UpdateItem): MarkStatus =>
  u.status !== 'Complete' ? 'running' : u.success ? 'success' : u.cancelled ? 'canceled' : 'failed';
/** the latest shown under what runs; everything running is shown however many */
const LATEST = 10;

const runTarget = (u: UpdateItem) => (u.target.type === 'System' ? t('shell.core') : (u.target_name ?? u.target.type));
const resultWords = (u: UpdateItem) => (u.success ? t('state.RunDone') : u.cancelled ? t('state.Cancelled') : t('state.RunFailed'));

const activityCount = (n: number) => (n > UNSEEN_CAP ? `${UNSEEN_CAP}+` : n);

export function ActivityButton() {
  const live = useValue(store.activeRuns);
  const ended = useValue(store.runOutcome);
  const unseen = useValue(store.unseen);
  const [open, setOpen] = useState(false);
  const [since, setSince] = useState(0);
  const [unseenAtOpen, setUnseenAtOpen] = useState(0);
  const change = (next: boolean) => {
    if (next) {
      setSince(store.lastActivityView());
      setUnseenAtOpen(store.unseen());
      void store.markUpdatesSeen();
    }
    setOpen(next);
  };
  const label =
    [
      live && t('shell.runningcountRunning', { runningCount: live }),
      ended && t('shell.activityResult', { operation: opWords(ended.operation), target: runTarget(ended), result: resultWords(ended) }),
      unseen && t('shell.vNew', { v: activityCount(unseen) }),
    ]
      .filter(Boolean)
      .join(', ') || t('shell.nothingNew');
  const description = t('shell.activityJoin', { join: label });
  const mark = live ? 'running' : ended ? runMark(ended) : null;
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger
        // what came since you last looked, as a count beside the icon (never over it: two digits covered the glyph)
        render={<Button variant="ghost" size={unseen ? 'sm' : 'icon'} className={unseen ? 'h-8 gap-1.5 px-2 [&_svg]:size-4' : undefined} />}
        aria-label={description}
        title={mark ? description : t('shell.activity')}
      >
        {mark ? <StatusMark status={mark} aria-hidden="true" /> : <HistoryIcon aria-hidden="true" />}
        {unseen ? (
          <Badge className="h-4 min-w-4 px-1 text-[0.625rem] tabular-nums" aria-hidden="true">
            {activityCount(unseen)}
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[26rem] max-w-[calc(100vw-24px)] p-0">
        <ActivityPanel since={since} unseenAtOpen={unseenAtOpen} close={() => change(false)} />
      </PopoverContent>
    </Popover>
  );
}

function ActivityPanel({ since, unseenAtOpen, close }: { since: number; unseenAtOpen: number; close: () => void }) {
  const updates = useValue(store.updates);
  const running = useValue(store.running);
  const user = useValue(store.user);
  const now = useValue(tick);
  const ended = useValue(store.runOutcome);
  const { rows, live } = useMemo(() => {
    const active = updates.filter((u) => u.status !== 'Complete');
    const latest = updates.filter((u) => u.status === 'Complete').slice(0, LATEST);
    if (ended && !latest.some((u) => u.id === ended.id)) latest.unshift(ended);
    return { rows: [...active, ...latest], live: active.length };
  }, [updates, ended]);
  const isNew = (u: UpdateItem) => u.start_ts > since && u.operator !== user?.id;
  const fresh = Math.max(unseenAtOpen, rows.filter(isNew).length);
  return (
    <>
      <div className="border-b border-border px-4 py-3 text-title">{t('shell.activity')}</div>
      {rows.length ? (
        <ul className="max-h-[60vh] overflow-y-auto py-1">
          {rows.map((u) => (
            <RunRow key={u.id} u={running[u.id] ?? u} now={now} fresh={isNew(u)} onOpen={close} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-6 text-ui text-muted-foreground">{t('shell.nothingHasRunYetDeploys')}</p>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2">
        <span className="text-meta text-muted-foreground tabular-nums">
          {[live && t('shell.runningRunning', { running: live }), fresh && t('shell.vNew', { v: activityCount(fresh) })]
            .filter(Boolean)
            .join(', ') || t('shell.nothingNewSinceYouLast')}
        </span>
        <Button variant="ghost" size="sm" nativeButton={false} render={<A href="/activity" morph={false} onClick={close} />}>
          {t('shell.allActivity')}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}

function RunRow({ u, now, fresh, onOpen }: { u: UpdateItem; now: number; fresh: boolean; onOpen: () => void }) {
  const live = u.status !== 'Complete';
  const last = u.logs[u.logs.length - 1]?.stage;
  const step = live && last ? stageWords(last) : undefined;
  const Icon = RESOURCE_TYPES.includes(u.target.type as never) ? TYPE_ICON[u.target.type as keyof typeof TYPE_ICON] : null;
  return (
    <li>
      <a
        href={`/activity/${u.id}`}
        data-key={u.id}
        data-morph-key={u.id}
        className="flex items-start gap-3 px-4 py-2 outline-none hover:bg-accent focus-visible:focus-ring-inset"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          go(`/activity/${u.id}`, { from: e.currentTarget });
          onOpen();
        }}
      >
        <StatusMark status={runMark(u)} className="mt-0.5" aria-hidden="true" />
        {!live && <span className="sr-only">{resultWords(u)}</span>}
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 items-center gap-2 text-ui">
            <span className="font-medium">{opWords(u.operation)}</span>
            <span className="inline-flex min-w-0 items-center gap-1 truncate text-muted-foreground">
              {Icon ? <Icon aria-hidden="true" className="size-3" /> : null}
              {runTarget(u)}
            </span>
          </span>
          <span className="flex gap-2 text-meta text-muted-foreground">
            <span>{u.operator_name ?? u.operator}</span>
            <span className="tabular-nums" title={dateTime(u.start_ts)}>
              {/* a run that began after the clock last ticked is "just now", never "in 3 seconds" */}
              {live ? (step ? t('shell.runningStep', { step }) : t('shell.running')) : ago(u.start_ts, Math.max(now, u.start_ts))}
            </span>
          </span>
        </span>
        {fresh ? (
          <span className="mt-1.5 size-2 rounded-full bg-mark" title={t('shell.newSinceYouLastLooked')}>
            <span className="sr-only">{t('shell.new2')}</span>
          </span>
        ) : null}
      </a>
    </li>
  );
}

export function AlertsButton() {
  const alerts = useValue(store.alerts);
  const status = useValue(store.alertsRead);
  const filtered = !!useQuery().get('tags');
  const label = filtered ? t('shell.globalAlerts') : t('shell.openAlerts');
  const count = current(status) ? t('shell.alertscountOpenAlerts', { alertsCount: alerts.length }) : null;
  const state = status.error == null ? t('parts.reading') : status.at ? t('shell.alertsStale') : t('shell.alertsUnavailable');
  const description = count ? (filtered ? `${label} · ${count}` : count) : `${label} · ${state}`;
  const badge = status.error != null ? '!' : !count || !alerts.length ? '' : alerts.length >= 100 ? '99+' : `${alerts.length}`;
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        // the count sits beside the bell inside its own button, as Activity's does: over the edge it covered the theme
        // button, and a press on it switched the theme
        render={<Button variant="ghost" size={badge ? 'sm' : 'icon'} className={badge ? 'h-8 gap-1.5 px-2 [&_svg]:size-4' : undefined} />}
        aria-label={description}
        title={count ? label : description}
      >
        {!count || alerts.length ? <BellIcon aria-hidden="true" /> : <BellOffIcon aria-hidden="true" />}
        {badge ? (
          <Badge variant="destructive" className="h-4 min-w-4 px-1 text-[0.625rem] tabular-nums" aria-hidden="true">
            {badge}
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[26rem] max-w-[calc(100vw-24px)] p-0">
        <AlertsPanel close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function AlertsPanel({ close }: { close: () => void }) {
  const alerts = useValue(store.alerts);
  const status = useValue(store.alertsRead);
  const now = useValue(tick);
  const label = useQuery().get('tags') ? t('shell.globalAlerts') : t('shell.openAlerts');
  const level = useListLevel();
  const mayClose = (a: (typeof alerts)[number]) => canDismissAlert(a.type, level(a.target.type, a.target.id));
  // the most serious first, then the newest
  const sorted = useMemo(() => [...alerts].sort((a, b) => compareSeverity(b.level, a.level) || b.ts - a.ts), [alerts]);
  return (
    <>
      <div className="border-b border-border px-4 py-3 text-title">{label}</div>
      <SnapshotNotice status={status} label={label} retry={store.refreshAlerts} />
      {sorted.length ? (
        <ul className="max-h-[60vh] overflow-y-auto py-1">
          {sorted.slice(0, 20).map((a) => {
            const href = alertPath(a);
            const mark = alertStatus(a.level);
            const said = alertSaid(a, (x) => ALERT_WORDS[x]).title;
            return (
              <li key={a.id} className="flex items-start gap-1 pr-3">
                <A
                  href={href}
                  morph={false}
                  onClick={close}
                  className="flex min-w-0 flex-1 items-start gap-3 px-4 py-2 outline-none hover:bg-accent focus-visible:focus-ring-inset"
                >
                  <StatusMark status={mark} labels={{ [mark]: alertLevelWord(a.level) }} className="mt-0.5" />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="text-ui font-medium">{said}</span>
                    <span className="text-meta text-muted-foreground tabular-nums" title={a.ts ? dateTime(a.ts) : undefined}>
                      {a.ts ? ago(a.ts, Math.max(now, a.ts)) : null}
                    </span>
                  </span>
                </A>
                {mayClose(a) ? (
                  <span className="mt-1.5 shrink-0">
                    <Dismiss id={a.id} title={said} />
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : !current(status) ? null : (
        <p className="px-4 py-6 text-ui text-muted-foreground">{t('shell.noOpenAlerts')}</p>
      )}
      <div className="flex items-center justify-end border-t border-border px-4 py-2">
        <Button variant="ghost" size="sm" nativeButton={false} render={<A href="/alerts" morph={false} onClick={close} />}>
          {t('shell.allAlerts')}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}
