/**
 * Security › Approvals: the requests that wait (the ones this person may decide first, in amber), what was decided,
 * and what this person asked for, as one table with the three views above it (`?view=decided`, `?view=mine`). A row
 * opens the request's page, growing into its header. Beside the requests: break-glass (the open windows with their time
 * left and End, Break glass in the header for an admin, the past windows for admins and auditors) and what is
 * protected. `?show=break-glass` (the alert's link) brings the windows into view.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ApprovalRequest } from '@vigil/shared';
import { DataTable, type DataTableColumn } from '@/etro/ui/data-table';
import { ScrollCue } from '@/components/Table';
import { Button } from '@/etro/ui/button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { KeyIcon, ShieldAlertIcon, ShieldCheckIcon, ShieldIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { mayReadAudit } from '../lib/access';
import { approvals } from '../lib/approvals';
import { read } from '../lib/api';
import { ago, dateTime, duration, tick } from '../lib/format';
import { hrefOf } from '../lib/paths';
import { TYPE_ICON, type Icon } from '../lib/icons';
import { useRead } from '../lib/reads';
import { A, go, setQuery, useQuery } from '../lib/router';
import { useUser } from '../lib/store';
import { useValue } from '../lib/signal';
import { originWord, RequestStatus, requestIcon, requestTitle } from '../components/ApprovalRequests';
import { BreakGlassDialog, GlassLeft, endBreakGlass, approversWord } from '../components/Approvals';
import { FaultNotice } from '../components/FaultNotice';
import { Columns, ListHeader, Page, Section } from '../components/page';
import { t } from '../i18n';
import { SnapshotNotice } from '../components/SnapshotNotice';
import { current } from '../lib/snapshot';
import { envHref, listEnvironments, secretsTouched } from '../lib/secret-api';

type View = 'waiting' | 'decided' | 'mine';
const VIEWS: View[] = ['waiting', 'decided', 'mine'];

export function ApprovalsPage() {
  const q = useQuery();
  const view: View = VIEWS.includes(q.get('view') as View) ? (q.get('view') as View) : 'waiting';
  const waiting = useValue(approvals.waiting);
  const policies = useValue(approvals.policies);
  const glass = useValue(approvals.glass);
  const queue = useValue(approvals.waitingRead);
  const policyRead = useValue(approvals.policiesRead);
  const glassRead = useValue(approvals.glassRead);
  const changes = useValue(approvals.tick);
  const touched = useValue(secretsTouched);
  const environments = useRead(async () => ({ rows: (await listEnvironments()).environments, at: Date.now() }), [], {
    refreshTick: changes + touched,
    keepOnFailure: true,
  });
  const user = useUser();
  useValue(tick);
  // the waiting ones are the app's own (lib/approvals); the others are read when asked for, and again at every change.
  // Each answer carries its view: while another view's rows are read, the last view's are not shown as this one's
  const other = useRead(
    () => read('ListApprovalRequests', view === 'mine' ? { mine: true } : {}).then((rows) => ({ view, rows })),
    view === 'waiting' ? null : [view, changes],
  );
  const fetched = other.value?.view === view ? other.value.rows : undefined;
  const rows = useMemo<ApprovalRequest[]>(() => {
    if (view === 'waiting')
      return [...waiting].sort((a, b) => Number(b.may_decide) - Number(a.may_decide) || b.requested_at - a.requested_at);
    return (fetched ?? []).filter((r) => view === 'mine' || r.status !== 'pending');
  }, [view, waiting, fetched]);
  // the past windows are for admins and auditors (Core's rule)
  const sees = mayReadAudit(user);
  const past = useRead(() => read('ListBreakGlass', { limit: 8 }), sees ? [changes] : null, { fallback: [] });
  const [starting, setStarting] = useState(false);
  const mine = waiting.filter((r) => r.may_decide).length;
  // An app is protected by its policy. For environments only the protection switch gates changes.
  const protectedTargets = [
    ...policies
      .filter((p) => p.target.type === 'App')
      .map((policy) => ({
        name: policy.target_name,
        type: 'App' as const,
        policy,
        href: hrefOf('App', policy.target.id),
      })),
    ...(environments.value?.rows ?? [])
      .filter((e) => e.protected)
      .map((env) => ({
        name: env.name,
        type: 'SecretEnvironment' as const,
        href: envHref(env.slug),
        policy: policies.find((p) => p.target.type === 'SecretEnvironment' && p.target.id === env.id),
      })),
  ];
  const protectionKnown = current(policyRead) && !!environments.value && !environments.fault;
  const pick = (v: View) => setQuery({ view: v === 'waiting' ? null : v });

  // the alert's link (?show=break-glass): the windows in view
  const glassBox = useRef<HTMLDivElement>(null);
  const showGlass = q.get('show') === 'break-glass';
  useEffect(() => {
    if (showGlass) glassBox.current?.scrollIntoView({ block: 'start' });
  }, [showGlass]);

  const emptyWords =
    view === 'waiting'
      ? t('approvals.nothingWaitsLine')
      : view === 'mine'
        ? t('approvals.youAskedForNothing')
        : t('approvals.nothingDecidedYet');

  const requests = (
    <Section
      title={t('approvals.requests')}
      actions={
        rows.length && (view !== 'waiting' || current(queue)) ? (
          <span className="text-meta text-muted-foreground tabular-nums">{t('approvals.nRequests', { n: rows.length })}</span>
        ) : undefined
      }
      flush
    >
      {view === 'waiting' ? <SnapshotNotice status={queue} label={t('approvals.requests')} retry={approvals.refresh} /> : null}
      {view !== 'waiting' && other.fault ? (
        <div className="p-4">
          <FaultNotice of={other} />
        </div>
      ) : rows.length ? (
        <RequestTable rows={rows} />
      ) : view === 'waiting' && !current(queue) ? null : (
        <p role="status" className="flex items-center gap-2 px-5 py-4 text-ui text-muted-foreground">
          <ShieldCheckIcon aria-hidden="true" className="size-4 shrink-0" />
          {view !== 'waiting' && !fetched ? t('approvals.reading') : emptyWords}
        </p>
      )}
    </Section>
  );

  const ended = (past.value ?? []).filter((g) => g.ended_at);
  const side = (
    <>
      <div ref={glassBox} id="break-glass" className="scroll-mt-16">
        <Section
          title={t('approvals.breakGlass')}
          actions={
            current(glassRead) ? (
              <span className="text-meta text-muted-foreground tabular-nums">
                {glass.active.length ? t('approvals.nOpen', { n: glass.active.length }) : t('approvals.noneOpen')}
              </span>
            ) : undefined
          }
          flush
        >
          <SnapshotNotice status={glassRead} label={t('approvals.breakGlass')} retry={approvals.refresh} />
          <div className="grid gap-1 p-2">
            {past.fault ? (
              <div className="px-2 py-1">
                <FaultNotice of={past} inline />
              </div>
            ) : null}
            {!glass.active.length && !ended.length ? (
              <p className="px-3 py-2 text-ui text-muted-foreground">{t('approvals.breakGlassLine')}</p>
            ) : null}
            <ul className="grid gap-0.5" data-glass-open="">
              {glass.active.map((g) => (
                <Line
                  key={g.id}
                  icon={ShieldAlertIcon}
                  warn
                  title={g.username}
                  // the reason is the admin's own words, in whatever language they wrote it
                  sub={<span translate="no">{g.reason}</span>}
                  beside={<GlassLeft glass={g} />}
                  end={
                    g.user_id === user?.id || user?.admin || user?.super_admin ? (
                      <Button variant="outline" size="xs" data-end-break-glass="" onClick={() => void endBreakGlass(g.id)}>
                        {t('approvals.end')}
                      </Button>
                    ) : null
                  }
                />
              ))}
            </ul>
            {ended.length ? (
              <ul className="grid gap-0.5" data-glass-past="">
                {ended.map((g) => (
                  <Line
                    key={g.id}
                    icon={ShieldIcon}
                    over={t('approvals.windowPast', {
                      when: ago(g.started_at),
                      time: duration((g.ended_at ?? g.expires_at) - g.started_at),
                      n: g.bypassed,
                    })}
                    hint={dateTime(g.started_at)}
                    title={g.username}
                    sub={<span translate="no">{g.reason}</span>}
                  />
                ))}
              </ul>
            ) : null}
          </div>
        </Section>
      </div>
      <Section
        title={t('approvals.protected')}
        actions={
          protectionKnown ? (
            <span className="text-meta text-muted-foreground tabular-nums">{t('approvals.nTargets', { n: protectedTargets.length })}</span>
          ) : undefined
        }
        flush
      >
        <SnapshotNotice status={policyRead} label={t('approvals.policies')} retry={approvals.refresh} />
        <SnapshotNotice
          status={{ at: environments.value?.at ?? 0, fault: environments.fault }}
          label={t('approvals.environments')}
          retry={environments.refetch}
        />
        {protectionKnown && !protectedTargets.length ? (
          <p className="px-4 py-3 text-ui text-muted-foreground">
            {t('approvals.nothingIsProtectedYet')}. {t('approvals.protectAnAppLine')}
          </p>
        ) : null}
        <ul className="grid gap-0.5 p-2" data-protected="">
          {protectedTargets.map(({ name, type, href, policy }) => (
            <Line
              key={href}
              icon={type === 'SecretEnvironment' ? KeyIcon : TYPE_ICON.App}
              title={name}
              over={
                policyRead.at
                  ? policy?.approver_groups.length
                    ? t('approvals.customApprovers')
                    : t('approvals.defaultApprovers')
                  : undefined
              }
              sub={policyRead.at ? t('approvals.nOfWhoApprove', { n: policy?.required ?? 1, who: approversWord(policy, type) }) : undefined}
              href={`${href}?tab=settings`}
            />
          ))}
        </ul>
      </Section>
    </>
  );

  return (
    <Page kind="list">
      <ListHeader
        title={t('approvals.approvals')}
        description={
          !current(queue)
            ? undefined
            : waiting.length
              ? t('approvals.nWaitForYouOfAll', { mine, all: waiting.length })
              : t('approvals.nothingWaits')
        }
        actions={
          current(glassRead) && glass.may_start && !glass.mine ? (
            <Button variant="outline" data-open-break-glass="" onClick={() => setStarting(true)}>
              <ShieldAlertIcon aria-hidden="true" />
              {t('approvals.breakGlass')}
            </Button>
          ) : undefined
        }
        below={
          <SegmentedControl aria-label={t('approvals.whichRequests')} size="sm" value={view} onValueChange={(v) => pick(v as View)}>
            <SegmentedControlItem value="waiting">{t('approvals.waiting')}</SegmentedControlItem>
            <SegmentedControlItem value="decided">{t('approvals.decided')}</SegmentedControlItem>
            <SegmentedControlItem value="mine">{t('approvals.askedByMe')}</SegmentedControlItem>
          </SegmentedControl>
        }
      />
      <div className="px-5 pt-5" data-page-part="1">
        <Columns main={requests} side={side} />
      </div>
      <BreakGlassDialog open={starting} onClose={() => setStarting(false)} />
    </Page>
  );
}

/** A request's "When": how long it still waits, or when it closed. */
const closes = (r: ApprovalRequest) =>
  r.status === 'pending'
    ? t('approvals.closesIn', { time: duration(Math.max(0, r.expires_at - Date.now())) })
    : r.closed_at
      ? ago(r.closed_at)
      : '';

/** The requests: what each asks (its icon amber when it is this person's to decide), its state, its approvals, when. */
function RequestTable({ rows }: { rows: ApprovalRequest[] }) {
  const columns = useMemo<DataTableColumn<ApprovalRequest>[]>(
    () => [
      {
        id: 'request',
        header: t('approvals.request'),
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => <RequestCell r={row.original} />,
      },
      {
        id: 'state',
        header: t('approvals.state'),
        enableSorting: false,
        cell: ({ row }) => <RequestStatus request={row.original} />,
      },
      {
        id: 'approvals',
        header: t('approvals.approvalsCol'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className="tabular-nums">{t('approvals.nOfM', { n: row.original.approvals, m: row.original.required })}</span>
        ),
      },
      {
        id: 'when',
        header: t('approvals.when'),
        enableSorting: false,
        cell: ({ row }) => {
          const r = row.original;
          return (
            <span
              className="text-muted-foreground"
              title={dateTime(r.status === 'pending' ? r.expires_at : (r.closed_at ?? r.requested_at))}
            >
              {closes(r)}
            </span>
          );
        },
      },
    ],
    // the words follow the language worn
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t('approvals.request')],
  );
  /** a row opens its request from anywhere on it but its links, growing from the row */
  const openRow = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (e.button !== 0 || el.closest('a, button')) return;
    const tr = el.closest<HTMLElement>('tr[data-row-id]');
    if (!tr || window.getSelection()?.toString()) return;
    const href = `/approvals/${tr.dataset.rowId}`;
    if (e.metaKey || e.ctrlKey) return void window.open(href, '_blank', 'noopener');
    go(href, { from: tr });
  };
  return (
    <div onClick={openRow} className="[&_tbody_tr[data-row-id]]:cursor-pointer" data-requests="">
      {/* clipped to the card's bottom corners: its rows (stacked on a phone, where the table's own box no longer clips)
          never paint over the card's rounded corners and their line */}
      <ScrollCue className="overflow-hidden rounded-b-xl">
        <DataTable<ApprovalRequest>
          caption={t('approvals.requests')}
          columns={columns}
          data={rows}
          getRowId={(r) => r.id}
          getRowLabel={(r) => requestTitle(r)}
          rowHeader="request"
          // on a phone each request is a card: what it asks, its state, then its approvals and when, each under its name
          stackBelow={600}
          // every request at once, as Core gives them (at most 200): no pages
          pageSize={500}
          search={false}
          columnsMenu={false}
          // the table sits in the section's card: its own frame, toolbar and foot go
          className="gap-0 [&>[data-slot=data-table-footer]]:hidden [&>[data-slot=data-table-toolbar]]:hidden [&_[data-slot=table-container]]:rounded-none [&_[data-slot=table-container]]:border-0"
        />
      </ScrollCue>
    </div>
  );
}

/** a request's name cell: its icon, what it asks as the link to its page, who asked, how and when under it; it marks
 * its row as the request (`data-morph-key`), so the row grows into the page's header */
function RequestCell({ r }: { r: ApprovalRequest }) {
  const Mark = requestIcon(r);
  const href = `/approvals/${r.id}`;
  return (
    <span
      ref={(el) => {
        el?.closest('tr')?.setAttribute('data-morph-key', `approval-${r.id}`);
      }}
      className="flex min-w-0 items-center gap-3 py-0.5"
    >
      <span
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-md',
          r.may_decide && r.status === 'pending' ? 'bg-warning/14 text-warning-text' : 'bg-muted text-muted-foreground',
        )}
      >
        <Mark aria-hidden="true" className="size-4" />
      </span>
      <span className="grid min-w-0">
        <A
          href={href}
          className="font-medium wrap-anywhere whitespace-normal text-foreground outline-none hover:underline focus-visible:focus-ring"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go(href, { from: e.currentTarget.closest('tr') });
          }}
        >
          {requestTitle(r)}
        </A>
        <span className="wrap-anywhere text-meta whitespace-normal text-muted-foreground">
          {t('approvals.askedByWhen', {
            who: r.requested_by_name || t('approvals.someoneGone'),
            how: originWord(r.origin),
            when: ago(r.requested_at),
          })}
        </span>
      </span>
    </span>
  );
}

/** A row of a side section: its tile, its name and line (a line over it), what stands beside it, and its one action. */
function Line({
  icon: Mark,
  warn,
  title,
  sub,
  over,
  hint,
  beside,
  end,
  href,
}: {
  icon: Icon;
  warn?: boolean;
  title: string;
  sub?: ReactNode;
  over?: string;
  hint?: string;
  beside?: ReactNode;
  end?: ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <span
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-md',
          warn ? 'bg-warning/14 text-warning-text' : 'bg-muted text-muted-foreground',
        )}
      >
        <Mark aria-hidden="true" className="size-5" />
      </span>
      <span className="grid min-w-0 flex-1">
        {over ? <span className="truncate text-meta text-muted-foreground">{over}</span> : null}
        <span className="truncate text-ui font-medium text-foreground">{title}</span>
        {sub ? <span className="wrap-anywhere text-meta text-muted-foreground">{sub}</span> : null}
      </span>
      {beside ? <span className="shrink-0 text-meta text-muted-foreground">{beside}</span> : null}
    </>
  );
  const row = 'flex min-w-0 items-center gap-3 rounded-md px-2 py-2';
  return (
    <li title={hint} className="flex min-w-0 items-center gap-2">
      {href ? (
        <A href={href} morph={false} className={cn(row, 'flex-1 outline-none hover:bg-accent focus-visible:focus-ring')}>
          {body}
        </A>
      ) : (
        <span className={cn(row, 'flex-1')}>{body}</span>
      )}
      {end ? <span className="shrink-0 pe-2">{end}</span> : null}
    </li>
  );
}
