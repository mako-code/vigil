/**
 * The phone's bottom tabs: Dashboard, Apps, Servers, Alerts, and
 * More, which opens the sidebar's drawer with every place, Settings and the account. Etro's BottomTabs, which
 * PageShell draws only in its phone form (under 640 px). The tab of the place the person is on is lit (More for any
 * other place); pressing the lit tab again takes its page back to the top.
 */
import { BottomTabs, type BottomTab } from '@/etro/ui/bottom-tabs';
import { MoreIcon } from '@/etro/ui/icons';
import { placeIcon } from '../lib/places';
import { go } from '../lib/router';
import { t } from '../i18n';

const TABS: { id: string; href: string; label: () => string }[] = [
  { id: 'dashboard', href: '/', label: () => t('app.dashboard') },
  { id: 'apps', href: '/apps', label: () => t('app.apps') },
  { id: 'servers', href: '/servers', label: () => t('app.servers') },
  { id: 'alerts', href: '/alerts', label: () => t('app.alerts') },
];

export function PhoneTabs({ at, onMore, onTop }: { at: string; onMore: () => void; onTop: () => void }) {
  const tabs: BottomTab[] = [
    ...TABS.map((x) => {
      const Icon = placeIcon(x.id);
      return { id: x.id, label: x.label(), icon: <Icon aria-hidden="true" /> };
    }),
    { id: 'more', label: t('shell.more'), icon: <MoreIcon aria-hidden="true" /> },
  ];
  const value = TABS.some((x) => x.id === at) ? at : 'more';
  return (
    <BottomTabs
      tabs={tabs}
      value={value}
      label={t('shell.places')}
      onValueChange={(id) => (id === 'more' ? onMore() : go(TABS.find((x) => x.id === id)!.href))}
      onReselect={(id) => (id === 'more' ? onMore() : onTop())}
    />
  );
}
