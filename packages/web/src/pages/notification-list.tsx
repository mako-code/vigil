/**
 * What the notification channels come to (Alerts › Channels, after the list): which kinds of alert go where, and the
 * kinds no channel takes. A channel's last sends are its page's (Overview, then Deliveries); what it takes is its
 * header's line.
 */
import type { ListItem } from '../lib/store';
import { BellIcon, BellOffIcon } from '@/etro/ui/icons';
import { Section } from '../components/page';
import { RowTile } from '../components/SidePanels';
import { ALERT_GROUPS, ALERT_WORDS } from '../lib/alert-words';
import { list } from '../lib/format';
import { t } from '../i18n';

const takes = (a: ListItem, type: string) =>
  a.info.enabled !== false &&
  (!((a.info.alert_types as string[] | undefined) ?? []).length || (a.info.alert_types as string[]).includes(type));

/** the whole list: each group of alert kinds and the channels that take it; the kinds nothing takes */
export function NotificationChannelCoverage({ items }: { items: ListItem[] }) {
  const on = items.filter((a) => !a.template && a.info.enabled !== false);
  const nowhere = Object.keys(ALERT_WORDS).filter((it) => it !== 'Test' && !on.some((a) => takes(a, it)));
  return (
    <Section
      title={t('alerter.whatGoesWhere')}
      description={nowhere.length ? t('alerter.tGoNowhere', { n: nowhere.length }) : t('alerter.everyKindGoesSomewhere')}
      flush
    >
      <ul className="divide-y divide-border">
        {ALERT_GROUPS.map((g) => {
          const by = on.filter((a) => g.types.some((it) => takes(a, it)));
          const left = g.types.filter((it) => nowhere.includes(it));
          return (
            <li key={g.label} className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui">
              <RowTile icon={by.length ? BellIcon : BellOffIcon} />
              <span className="grid min-w-0 gap-0.5">
                <span className="text-foreground">
                  {by.length
                    ? t('alerter.groupGoesTo', { group: g.label, names: list(by.map((a) => a.name)) })
                    : t('alerter.groupGoesNowhere', { group: g.label })}
                </span>
                <span className="text-meta text-muted-foreground">
                  {left.length
                    ? t('alerter.notSentJoin', { join: list(left.map((it) => ALERT_WORDS[it]!)) })
                    : t('alerter.everyKindOfItIs')}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
