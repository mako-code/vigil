/**
 * What is open, in two cards of the one alert row (components/AlertRow), worst first, five shown and the rest a press
 * away, each carrying what to do about it in place:
 * - Open alerts: every open alert (the bell's and the Alerts page's). Dismiss for those who may manage what it is about,
 *   never on an alert that closes itself (a request's, a break-glass window's); the alert's own action where it has one
 *   (Apply blueprint, Update for a newer image).
 * - Ready to apply: what waits with no alert of its own (a newer image, a blueprint's changes, new commits), its action
 *   in place.
 * Actions follow the access level on each list row.
 * ExecButton also hides itself for an execution the person may never start. A row opens what it is about.
 */
import { cn } from '@/etro/lib/utils';
import { useState } from 'react';
import { Button, buttonVariants } from '@/etro/ui/button';
import { ChevronDownIcon, CommitIcon, DownloadIcon, SyncIcon } from '@/etro/ui/icons';
import { AlertRow, AlertRows, alertIcon, alertSummary, Dismiss, useNow } from '../../components/AlertRow';
import { ExecButton } from '../../components/run';
import { Section } from '../../components/page';
import { alertSaid } from '../../lib/alert-said';
import { alertPath, type SeverityLevel } from '@vigil/shared';
import { canDismissAlert } from '../../lib/approvals';
import { A } from '../../lib/router';
import { store, useListLevel } from '../../lib/store';
import { current } from '../../lib/snapshot';
import { SnapshotNotice } from '../../components/SnapshotNotice';
import { useValue } from '../../lib/signal';
import type { Icon } from '../../lib/icons';
import type { Attention } from './model';
import { t } from '../../i18n';

const FIRST = 5;
const levelOf = (l: Attention['level']): SeverityLevel => (l === 'fail' ? 'Critical' : l === 'warn' ? 'Warning' : 'Ok');
const iconOf = (a: Attention): Icon =>
  a.alert ? alertIcon(a.alert.type, a.type) : a.waits === 'changesWaiting' ? SyncIcon : a.waits === 'repoMoved' ? CommitIcon : DownloadIcon;

/** what it is, and the line under it, in the reader's words */
function said(a: Attention): { title: string; line?: string } {
  if (a.alert) {
    const s = alertSaid(a.alert);
    return { title: s.title, line: s.body || undefined };
  }
  if (a.waits === 'newerImage')
    return {
      title: t('dashboard.nameHasANewerImage', { name: a.name }),
      line: a.services?.length ? t('dashboard.forJoin', { join: a.services.join(', ') }) : a.image,
    };
  if (a.waits === 'changesWaiting') return { title: t('dashboard.nameHasChangesWaiting', { name: a.name }) };
  return { title: t('dashboard.nameSRepoMovedOn', { name: a.name }), line: t('dashboard.deployToCatchUp') };
}

/** an item's action, run in place (the button follows its run to its end) */
function Act({ a }: { a: Attention }) {
  const act = a.act!;
  if (act.kind === 'apply')
    return <ExecButton name="ApplyBlueprint" params={{ blueprint: act.id }} label={t('dashboard.runSync')} size="xs" />;
  return (
    <ExecButton
      name="DeployApp"
      params={{ app: act.id }}
      label={act.kind === 'update' ? t('dashboard.update') : t('dashboard.deploy')}
      size="xs"
    />
  );
}

export function OpenList({ items, kind }: { items: Attention[]; kind: 'alerts' | 'apply' }) {
  const now = useNow();
  const [all, setAll] = useState(false);
  const listLevel = useListLevel();
  const status = useValue(store.alertsRead);
  const level = (item: Attention) => listLevel(item.type, item.id);
  const mayRun = (a: Attention) => !!a.act && (level(a) === 'Operate' || level(a) === 'Manage');
  const mayDismiss = (a: Attention) => !!a.alert && canDismissAlert(a.alert.type, level(a));
  const title = kind === 'alerts' ? t('dashboard.openAlerts') : t('dashboard.readyToApply');
  return (
    <Section
      title={title}
      description={
        kind === 'alerts'
          ? !current(status)
            ? undefined
            : alertSummary(items.map((a) => levelOf(a.level)))
          : t('dashboard.nReady', { n: items.length })
      }
      actions={
        kind === 'alerts' ? (
          <A href="/alerts" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
            {t('dashboard.allAlerts')}
          </A>
        ) : undefined
      }
      flush
    >
      <div data-dash={kind}>
        {kind === 'alerts' ? <SnapshotNotice status={status} label={title} retry={store.refreshAlerts} /> : null}
        <AlertRows label={title}>
          {items.slice(0, all ? undefined : FIRST).map((a) => {
            const s = said(a);
            const run = mayRun(a);
            const dismiss = mayDismiss(a);
            return (
              <AlertRow
                key={a.key}
                href={a.alert ? alertPath(a.alert) : undefined}
                level={levelOf(a.level)}
                icon={iconOf(a)}
                title={s.title}
                target={a.type && a.id ? { type: a.type, id: a.id, name: a.name } : undefined}
                // a row with its action says enough in its title: the cause waits on the resource's page
                line={run ? undefined : s.line}
                ts={a.ts}
                now={now}
                actions={
                  run || dismiss ? (
                    <>
                      {run ? <Act a={a} /> : null}
                      {dismiss && a.alert ? <Dismiss id={a.alert.id} title={s.title} /> : null}
                    </>
                  ) : undefined
                }
              />
            );
          })}
        </AlertRows>
        {items.length > FIRST ? (
          <div className="border-t border-border px-3 py-1.5">
            <Button variant="ghost" size="xs" aria-expanded={all} onClick={() => setAll(!all)}>
              <ChevronDownIcon aria-hidden="true" className={all ? 'rotate-180' : undefined} />
              {all ? t('dashboard.showFewer') : t('dashboard.showNMore', { n: items.length - FIRST })}
            </Button>
          </div>
        ) : null}
      </div>
    </Section>
  );
}
