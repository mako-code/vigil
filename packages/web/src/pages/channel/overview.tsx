/**
 * A channel at a glance: where it sends (its kind and the address, never a secret) and how its last sends went,
 * beside what it takes (levels, types, resources) and when it holds alerts (maintenance windows). Each part's Change
 * opens its tab.
 */
import type { MaintenanceWindow } from '@vigil/shared';
import { LOCALE_NAMES } from '@vigil/shared/i18n/locales';
import { cn } from '@/etro/lib/utils';
import { store } from '../../lib/store';
import { list } from '../../lib/format';
import { kindOf } from '../../lib/alerter-kinds';
import { ALERT_WORDS } from '../../lib/alert-words';
import { Columns, Facts, Section } from '../../components/page';
import { ChangeLink } from '../../components/AutomateKit';
import { windowWords } from '../../components/MaintenanceEditor';
import { LastSends, type Delivery } from './deliveries';
import { channelIcon } from './kinds';
import { levelWord } from './fields';
import { t } from '../../i18n';

/** where a channel sends, said without its secrets: the address's host and path (never its query, which can carry a
 *  token), the host alone where the address is itself the credential (a chat's incoming webhook), a chat or a room */
function destination(type: string, params: Record<string, any>): string {
  const url = (it?: string, whole?: boolean) => {
    if (!it) return '';
    try {
      const u = new URL(it);
      return whole ? `${u.host}${u.pathname === '/' ? '' : u.pathname}` : u.host;
    } catch {
      return '';
    }
  };
  switch (type) {
    case 'Custom':
    case 'Ntfy':
    case 'Gotify':
      return url(params.url, true);
    case 'Slack':
    case 'Discord':
    case 'Teams':
    case 'GoogleChat':
      return url(params.url);
    case 'Telegram':
      return params.chat_id ?? '';
    case 'Matrix':
      return [params.chat_id, url(params.url)].filter(Boolean).join(' · ');
    case 'Email':
      return params.email ?? '';
    default:
      return '';
  }
}

/** "every alert", "3 types, Critical and Warning", "Critical, 2 resources" */
export function takesWords(c: any): string {
  const types = (c?.alert_types ?? []) as string[];
  const levels = (c?.alert_levels ?? []) as string[];
  const res = (c?.resources ?? []).length;
  const parts = [
    types.length ? t('count.type', { n: types.length }) : '',
    levels.length ? list(levels.map(levelWord)) : '',
    res ? t('alerter.fromT', { t: t('count.resource', { n: res }) }) : '',
  ].filter(Boolean);
  return parts.length ? t('alerter.takesParts', { parts: parts.join(', ') }) : t('alerter.takesEveryAlert');
}

const SHOWN = 8;

export function OverviewTab({
  c,
  deliveries,
  onTab,
  inMaintenance,
}: {
  c: any;
  deliveries: Delivery[];
  onTab: (it: string) => void;
  inMaintenance: boolean;
}) {
  const type = c.endpoint?.type ?? 'Custom';
  const k = kindOf(type);
  const K = channelIcon(type);
  const where = destination(type, c.endpoint?.params ?? {});
  const types = (c.alert_types ?? []) as string[];
  const levels = (c.alert_levels ?? []) as string[];
  const names = (key: string) => ((c[key] ?? []) as { type: string; id: string }[]).map((x) => store.nameOf(x.type, x.id) ?? x.id);
  const windows = (c.maintenance_windows ?? []) as MaintenanceWindow[];
  const takes: [string, React.ReactNode][] = [
    [t('alerter.levels'), levels.length ? list(levels.map(levelWord)) : t('alerter.everyLevel')],
    [
      t('alerter.alertTypes'),
      types.length ? (
        <span className="flex flex-wrap gap-1">
          {types.slice(0, SHOWN).map((it) => (
            <span key={it} className="rounded-full border border-border px-2 text-meta">
              {ALERT_WORDS[it] ?? it}
            </span>
          ))}
          {types.length > SHOWN ? (
            <span className="text-meta text-muted-foreground">{t('alerter.nMore', { n: types.length - SHOWN })}</span>
          ) : null}
        </span>
      ) : (
        t('alerts.everyType')
      ),
    ],
    [t('alerter.resources'), names('resources').length ? list(names('resources')) : t('alerter.everyResource')],
  ];
  if (names('skip_resources').length) takes.push([t('alerter.neverThese'), list(names('skip_resources'))]);
  return (
    <Columns
      main={
        <>
          <Section title={t('alerter.endpoint')} actions={<ChangeLink tab="endpoint" onTab={onTab} />}>
            <div className="grid gap-4">
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={cn(
                    'grid size-10 shrink-0 place-items-center rounded-md',
                    c.enabled === false ? 'bg-muted text-muted-foreground' : 'bg-mark-wash text-mark',
                  )}
                >
                  <K aria-hidden="true" className="size-5" />
                </span>
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-ui font-medium">{k.title}</span>
                  {where ? (
                    <span className="truncate font-mono text-meta text-muted-foreground" translate="no">
                      {where}
                    </span>
                  ) : (
                    <span className="text-meta text-muted-foreground">{k.line}</span>
                  )}
                </span>
              </div>
              <Facts
                rows={[
                  [t('alerter.sendAlerts'), c.enabled === false ? t('alerts.off') : t('alerts.on')],
                  [
                    t('alerter.language'),
                    c.language ? ((LOCALE_NAMES as Record<string, string>)[c.language] ?? c.language) : t('alerter.languageCore'),
                  ],
                ]}
              />
            </div>
          </Section>
          <LastSends list={deliveries} onTab={onTab} />
        </>
      }
      side={
        <>
          <Section title={t('alerter.whatItTakes')} actions={<ChangeLink tab="filters" onTab={onTab} />}>
            <Facts rows={takes} />
          </Section>
          <Section
            title={t('alerter.maintenanceWindows')}
            description={
              windows.length
                ? inMaintenance
                  ? t('alerter.inAMaintenanceWindow')
                  : t('alerter.nWindows', { n: windows.length })
                : undefined
            }
            actions={<ChangeLink tab="maintenance" onTab={onTab} />}
          >
            {windows.length ? (
              <ul className="grid gap-1 text-ui">
                {windows.map((w, i) => (
                  <li key={i}>{windowWords(w)}</li>
                ))}
              </ul>
            ) : (
              <p className="text-ui text-muted-foreground">{t('alerter.noWindows')}</p>
            )}
          </Section>
        </>
      }
    />
  );
}
