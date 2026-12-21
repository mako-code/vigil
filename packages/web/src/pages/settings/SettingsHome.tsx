/**
 * Settings › Overview: what wants a look now first (no secrets password, unsigned images
 * allowed, the update check failing, a newer Core, servers unreachable: only what is wrong, only what this person may
 * change), then the people waiting to be let in (admins, a switch each), and beside them the latest changes to
 * settings. Under 840 px the overview is also Settings' index: its groups and pages. What is still to set up is the
 * Dashboard's checklist, not a second list here.
 */
import { useEffect } from 'react';
import { Switch } from '@/etro/ui/switch';
import { buttonVariants } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import { ChevronRightIcon, CloudOffIcon, KeyRoundIcon, RefreshIcon, ShieldAlertIcon } from '@/etro/ui/icons';
import { read, write } from '../../lib/api';
import { ago, uptime } from '../../lib/format';
import type { Icon } from '../../lib/icons';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { refreshSecretsStatus, secretsStatus } from '../../lib/secrets';
import { useValue } from '../../lib/signal';
import { useList, useUser } from '../../lib/store';
import { Section } from '../../components/page';
import { RowTile } from '../../components/SidePanels';
import { FaultNotice } from '../../components/FaultNotice';
import { facts, refreshFacts, settingsGroups } from '../../shell/settings-pages';
import { act, LatestChanges, SettingsPage } from './kit';
import { rememberUsers, UserAvatar, type Person } from './people';
import { Row, RowList } from './rows';
import { fmt, t } from '../../i18n';

/** the writes the settings make: their latest changes */
const OPS = [
  'User',
  'Permission',
  'Role',
  'ApiKey',
  'TwoFactor',
  'Password',
  'Group',
  'Ldap',
  'Directory',
  'Secret',
  'GitAccount',
  'RegistryAccount',
  'Tag',
  'TemplateSource',
  'OnboardingKey',
  'Backup',
  'Restore',
  'Rotate',
  'RepoCache',
  'ScanPolicy',
  'Github',
  'Webhook',
  'Mcp',
];

interface Look {
  key: string;
  icon: Icon;
  title: string;
  line?: string;
  href: string;
}

export function SettingsHome() {
  const me = useUser();
  const admin = !!(me?.admin || me?.super_admin);
  useEffect(() => {
    void refreshSecretsStatus();
  }, []);
  const users = useRead(() => read('ListUsers', {}), admin ? [] : null);
  const info = useRead(() => read('GetCoreInfo'), []);
  const upgrade = useRead(() => read('GetUpgradeStatus'), []);
  const secrets = useValue(secretsStatus);
  const servers = useList('Server').filter((s) => !s.template);
  const away = servers.filter((s) => s.state !== 'Ok' && s.state !== 'Disabled').length;
  useEffect(() => {
    rememberUsers(users.value);
  }, [users.value]);
  // waiting to be let in for the first time (someone an admin deactivated is not waiting)
  const waiting = (users.value ?? []).filter((u) => !u.service_user && !u.enabled && !u.deactivated_at);

  // what wants a look now: only what is wrong, only what you may change
  const ch = upgrade.value?.channel;
  const core = upgrade.value?.core;
  const looks: Look[] = [
    admin && secrets && !secrets.password_set
      ? { key: 'secrets', icon: KeyRoundIcon, title: t('parts.noSecretsPasswordIsSet'), href: '/secrets' }
      : null,
    admin && ch?.allow_unsigned
      ? {
          key: 'unsigned',
          icon: ShieldAlertIcon,
          title: t('settings.unsignedAllowedTitle'),
          line: t('settings.unsignedAllowedLine'),
          href: '/settings/core',
        }
      : null,
    ch?.error
      ? {
          key: 'channel',
          icon: RefreshIcon,
          title: t('settings.updateCheckFails'),
          line: t('settings.updateCheckFailsLine'),
          href: '/settings/core',
        }
      : null,
    core?.newer
      ? {
          key: 'newer',
          icon: RefreshIcon,
          title: t('settings.newerOut', { newer: core.newer }),
          line: t('settings.coreRunsVersion', { version: core.version }),
          href: '/settings/core',
        }
      : null,
    away > 0
      ? {
          key: 'away',
          icon: CloudOffIcon,
          title: t('settings.awayUnreachable', { away }),
          line: t('settings.seeWhyInDiagnostics'),
          href: '/settings/diagnostics',
        }
      : null,
  ].filter((x): x is Look => !!x);

  return (
    <SettingsPage
      title={t('settings.settings')}
      description={
        info.value
          ? t('settings.coreVersionUpUptime', { version: info.value.version, uptime: uptime(info.value.uptime_s) })
          : t('settings.whoCanDoWhatWhat')
      }
      side={<LatestChanges title={t('settings.latestChanges')} match={{ has: OPS }} />}
    >
      <Section
        title={t('settings.wantsALook')}
        description={looks.length ? t('count.item', { n: looks.length }) : t('settings.nothingToLookAt')}
        flush
      >
        {upgrade.fault ? (
          <div className="p-3">
            <FaultNotice of={upgrade} />
          </div>
        ) : null}
        {looks.length ? (
          <ul aria-label={t('settings.wantsALook')} className="grid divide-y divide-border" data-to-look-at="">
            {looks.map((x) => (
              <li key={x.key} data-wants-look={x.key}>
                <A
                  href={x.href}
                  morph={false}
                  className="flex min-w-0 items-center gap-3 px-5 py-3 text-ui hover:bg-accent focus-visible:focus-ring"
                >
                  <RowTile icon={x.icon} tone="warn" />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="text-foreground">{x.title}</span>
                    {x.line ? <span className="text-meta text-muted-foreground">{x.line}</span> : null}
                  </span>
                  <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                </A>
              </li>
            ))}
          </ul>
        ) : null}
      </Section>
      {admin && users.fault ? <FaultNotice of={users} /> : null}
      {admin && waiting.length ? <Waiting people={waiting} onChanged={users.refetch} /> : null}
      <SettingsIndex />
    </SettingsPage>
  );
}

/** People waiting to be let in for the first time (admins): a switch each lets them sign in at once. */
function Waiting({ people, onChanged }: { people: Person[]; onChanged: () => void }) {
  const enable = async (u: Person) => {
    const r = await act(
      () => write('UpdateUserCreateRights', { user: u.id, enabled: true }),
      t('settings.usernameCanSignIn', { username: u.username }),
    );
    if (r !== undefined) {
      onChanged();
      refreshFacts(true);
    }
  };
  return (
    <Section
      title={t('settings.waitingToBeEnabled')}
      description={t('count.person', { n: people.length })}
      flush
      actions={
        <A href="/settings/users?show=waiting" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('settings.allUsers')}
        </A>
      }
    >
      <RowList label={t('settings.waitingToBeEnabled')}>
        {people.map((u) => (
          <Row
            key={u.id}
            lead={<UserAvatar user={u} />}
            title={
              <A href={`/settings/users/${u.id}`} data-morph-key={u.id} className="font-medium hover:underline focus-visible:focus-ring">
                {u.username}
              </A>
            }
            line={u.email || t('settings.signedUpAgo', { ago: ago(u.created_at) })}
            end={
              <Switch
                aria-label={t('settings.usernameMaySignIn', { username: u.username })}
                checked={false}
                onCheckedChange={(v) => v && void enable(u)}
              />
            }
          />
        ))}
      </RowList>
    </Section>
  );
}

/** Under 840 px the overview is also Settings' index: every group and its pages, with their facts. */
function SettingsIndex() {
  useValue(facts);
  useEffect(() => {
    refreshFacts();
  }, []);
  const groups = settingsGroups().filter((g) => g.id !== 'overview');
  return (
    <nav aria-label={t('settings.settingsPages')} className="grid gap-5 min-[840px]:hidden" data-settings-index="">
      {groups.map((g) => (
        <Section key={g.id} title={g.label?.()} flush>
          <ul className="grid divide-y divide-border">
            {g.pages.map((p) => {
              const I = p.icon;
              const fact = p.warn?.() ? fmt().int(p.warn()!) : p.fact?.();
              return (
                <li key={p.id}>
                  <A
                    href={p.href}
                    morph={false}
                    className="flex min-w-0 items-center gap-3 px-5 py-3 text-ui hover:bg-accent focus-visible:focus-ring"
                  >
                    <I aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-foreground">{p.label()}</span>
                    {fact ? (
                      <span className={p.warn?.() ? 'text-meta text-warning-text' : 'text-meta text-muted-foreground'}>{fact}</span>
                    ) : null}
                    <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  </A>
                </li>
              );
            })}
          </ul>
        </Section>
      ))}
    </nav>
  );
}
