/**
 * Alerts, in three tabs: what is open now, what happened, and where alerts go.
 *
 *   Open      the open alerts, the worst first, each the one alert row (components/AlertRow), with the level chips and
 *             how many; a press on a row opens its whole record under it (how to resolve it, where it was sent, what
 *             came before on the same thing). Beside them: the last two weeks, where alerts go, the most alerts.
 *   History   resolved and once-only alerts as a table, by type and by resource, a page at a time; a row opens its
 *             record under it.
 *   Channels  the notification channels: the list, its latest sends, what goes
 *             where, the latest changes.
 *
 * "Send an alert" is the header's action; on Channels, "New notification channel" is the view's one filled button.
 */
import { useMemo, useState } from 'react';
import { compareSeverity } from '@vigil/shared';
import { useValue } from '../lib/signal';
import { current } from '../lib/snapshot';
import { alertTargetName, type AlertItem } from '../lib/alerts';
import { SnapshotNotice } from '../components/SnapshotNotice';
import { store, useListLevel } from '../lib/store';
import { setQuery, useQuery, useTab } from '../lib/router';
import { canDismissAlert } from '../lib/approvals';
import { Columns, ListHeader, Page, Section, TabBody } from '../components/page';
import { AlertRow, AlertRows, alertIcon, Dismiss, useNow } from '../components/AlertRow';
import { AlertDialog, AlertFacts, said } from './alerts/record';
import { HistorySection, useHistory } from './alerts/history';
import { AlertReport, WhereAlertsGo } from './alerts/side';
import { SendAlertButton } from './alerts/send';
import { ChannelsTab, NewChannelButton } from './alerts/channels';
import { CountChip } from './watch/parts';
import { t } from '../i18n';

const TABS = ['open', 'history', 'channels'] as const;
const LEVELS = [
  { level: 'Critical', label: () => t('alerts.critical') },
  { level: 'Warning', label: () => t('alerts.warning') },
  { level: 'Ok', label: () => t('alerts.notices') },
];

export function AlertsPage() {
  const tab = useTab(TABS);
  const record = useQuery().get('alert');
  const open = useValue(store.alerts);
  const status = useValue(store.alertsRead);
  const now = useNow();
  const hist = useHistory();
  // one alert's record open at a time, across the open ones and the history
  const [opened, setOpened] = useState<string | null>(null);
  const toggle = (id: string) => setOpened((was) => (was === id ? null : id));
  const all = useMemo(() => [...open, ...hist.items], [open, hist.items]);
  return (
    <Page kind="list">
      <ListHeader
        title={t('alerts.alerts')}
        description={t('alerts.subtitle')}
        actions={
          <>
            <SendAlertButton />
            {tab === 'channels' ? <NewChannelButton /> : null}
          </>
        }
        tabs={[
          { id: 'open', label: t('alerts.tabOpen'), count: current(status) ? open.length : undefined },
          { id: 'history', label: t('alerts.history') },
          { id: 'channels', label: t('shell.channels') },
        ]}
        tab={tab}
        onTabChange={(x) => setQuery({ tab: x === 'open' ? null : x, level: null })}
      />
      {record ? <AlertDialog key={record} id={record} others={all} /> : null}
      <TabBody tab={tab}>
        {tab === 'open' ? (
          <Columns
            main={<OpenAlerts open={open} now={now} opened={opened} onOpen={toggle} others={all} />}
            side={
              <AlertReport now={now}>
                <WhereAlertsGo />
              </AlertReport>
            }
          />
        ) : tab === 'history' ? (
          <Columns main={<HistorySection h={hist} opened={opened} onOpen={toggle} others={all} />} side={<AlertReport now={now} />} />
        ) : (
          <ChannelsTab />
        )}
      </TabBody>
    </Page>
  );
}

/** the open alerts, the worst first (then what has waited longest), a level at a time (`?level=`) */
function OpenAlerts({
  open,
  now,
  opened,
  onOpen,
  others,
}: {
  open: AlertItem[];
  now: number;
  opened: string | null;
  onOpen: (id: string) => void;
  others: AlertItem[];
}) {
  const level = useListLevel();
  const status = useValue(store.alertsRead);
  const q = useQuery().get('level');
  const only = LEVELS.some((l) => l.level === q) ? q : null;
  const shown = useMemo(
    () => open.filter((a) => !only || a.level === only).sort((a, b) => compareSeverity(b.level, a.level) || a.ts - b.ts),
    [open, only],
  );
  return (
    <Section
      title={t('alerts.openAlerts')}
      description={current(status) ? <span className="tabular-nums">{t('alerts.nOpen', { n: open.length })}</span> : undefined}
      flush
    >
      <SnapshotNotice status={status} label={t('alerts.openAlerts')} retry={store.refreshAlerts} />
      {status.at ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-4 py-2.5" role="group" aria-label={t('alerts.level')}>
          {LEVELS.map((l) => (
            <CountChip
              key={l.level}
              pressed={only === l.level}
              count={open.filter((a) => a.level === l.level).length}
              onPress={() => setQuery({ level: only === l.level ? null : l.level })}
            >
              {l.label()}
            </CountChip>
          ))}
        </div>
      ) : null}
      {shown.length ? (
        <AlertRows label={t('alerts.openAlerts')}>
          {shown.map((a) => {
            const target =
              a.target.type === 'System' ? undefined : { type: a.target.type, id: a.target.id, name: alertTargetName(a) ?? a.target.id };
            return (
              <AlertRow
                key={a.id}
                level={a.level}
                icon={alertIcon(a.type, a.target.type)}
                title={said(a)}
                target={target}
                ts={a.ts}
                now={now}
                pick
                open={opened === a.id}
                onToggle={() => onOpen(a.id)}
                actions={canDismissAlert(a.type, level(a.target.type, a.target.id)) ? <Dismiss id={a.id} title={said(a)} /> : undefined}
              >
                <AlertFacts alert={a} others={others} />
              </AlertRow>
            );
          })}
        </AlertRows>
      ) : !current(status) ? null : (
        <p className="px-4 py-6 text-ui text-muted-foreground">{only ? t('alerts.noneOfLevel') : t('alerts.noneOpen')}</p>
      )}
    </Section>
  );
}
