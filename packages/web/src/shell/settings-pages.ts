/**
 * Settings' pages: 18 pages in 5 groups, each with who may open it (admins, or everyone)
 * and a quiet fact at its end ("3", "On", "1.0.0"; an amber count where something waits). Inside Settings the sidebar
 * draws them in place of the places (shell/SettingsNav), and the command bar finds each by its name. A module of its
 * own, loaded only when one of them needs it: its words and reads stay out of the window's first download.
 */
import {
  ArchiveIcon,
  ArrowDownToLineIcon,
  BrainIcon,
  CpuIcon,
  GroupIcon,
  HammerIcon,
  HeartPulseIcon,
  KeyIcon,
  KeyRoundIcon,
  LogInIcon,
  PlugIcon,
  SettingsIcon,
  ShieldAlertIcon,
  ShieldIcon,
  TagIcon,
  TemplateIcon,
  UsersIcon,
  VerifiedIcon,
} from '@/etro/ui/icons';
import { read } from '../lib/api';
import { signal } from '../lib/signal';
import { store } from '../lib/store';
import type { Icon } from '../lib/icons';
import { fmt, t } from '../i18n';

/** what the items say at their end, read when Settings opens and kept for the session */
interface Facts {
  people?: number;
  /** people who asked for an account and wait for an admin */
  waiting?: number;
  groups?: number;
  /** sign-in providers that are on */
  signIn?: number;
  keys?: number;
  accounts?: number;
  templates?: number;
  machines?: number;
  mcp?: boolean;
  version?: string;
  backups?: number;
  scansOff?: boolean;
}
export const facts = signal<Facts>({});
let readAt = 0;
const put = (f: Partial<Facts>) => facts.set((x) => ({ ...x, ...f }));
const safe = <T>(p: Promise<T>) => p.catch(() => undefined);

/**
 * Read the facts again, at most every few seconds (a settings page after another reads nothing new); `force` reads at
 * once, after a change the facts count (a person approved, denied or turned on: Users and the people waiting).
 */
export function refreshFacts(force = false) {
  if (!force && Date.now() - readAt < 5000) return;
  readAt = Date.now();
  if (store.user()?.admin) {
    void safe(read('ListUsers', {})).then(
      (us) =>
        us &&
        put({
          people: us.filter((u) => !u.service_user).length,
          waiting: us.filter((u) => !u.service_user && !u.enabled && !u.deactivated_at).length,
        }),
    );
    void safe(read('ListUserGroups')).then((g) => g && put({ groups: g.length }));
    void safe(read('ListSignInProviders')).then((l) => l && put({ signIn: l.filter((x) => x.enabled).length }));
    void safe(read('ListOnboardingKeys')).then((k) => k && put({ keys: k.length }));
    void safe(read('ListTemplateSources')).then((s) => s && put({ templates: s.length }));
    void safe(read('ListBuildMachines')).then((m) => m && put({ machines: m.length }));
    void safe(read('ListCoreBackups')).then((b) => b && put({ backups: b.length }));
  }
  void Promise.all([safe(read('ListGitAccounts')), safe(read('ListRegistryAccounts'))]).then(
    ([g, r]) => g && r && put({ accounts: g.length + r.length }),
  );
  void safe(read('GetMcpSettings')).then((m) => m && put({ mcp: !!m.enabled }));
  void safe(read('GetCoreInfo')).then((i) => i && put({ version: i.version }));
  void safe(read('GetScanPolicy', {})).then((p) => p && put({ scansOff: p.global?.block_at === 'none' }));
}

export interface SettingsPage {
  id: string;
  href: string;
  icon: Icon;
  label: () => string;
  /** only admins open it */
  admin?: boolean;
  /** a quiet fact at its end */
  fact?: () => string | undefined;
  /** something here waits for the person: an amber count */
  warn?: () => number | undefined;
}
export interface SettingsGroup {
  id: string;
  /** none: the group is its one page (Overview) */
  label?: () => string;
  pages: SettingsPage[];
}

const count = (n: number | undefined) => (n === undefined ? undefined : fmt().int(n));
const onOff = (v: boolean | undefined) => (v === undefined ? undefined : v ? t('settings.on') : t('settings.off'));

const GROUPS: SettingsGroup[] = [
  {
    id: 'overview',
    pages: [{ id: 'overview', href: '/settings', icon: SettingsIcon, label: () => t('settings.overview') }],
  },
  {
    id: 'people',
    label: () => t('settings.navPeople'),
    pages: [
      {
        id: 'users',
        href: '/settings/users',
        icon: UsersIcon,
        label: () => t('settings.users'),
        admin: true,
        fact: () => count(facts().people),
        warn: () => facts().waiting,
      },
      {
        id: 'groups',
        href: '/settings/groups',
        icon: GroupIcon,
        label: () => t('settings.groupsAndRoles'),
        admin: true,
        fact: () => count(facts().groups),
      },
    ],
  },
  {
    // who and what is trusted: the ways in, the policy, the images let through, the CI runs believed
    id: 'sign-in',
    label: () => t('settings.navSignIn'),
    pages: [
      {
        id: 'sign-in',
        href: '/settings/sign-in',
        icon: LogInIcon,
        label: () => t('settings.siTitle'),
        admin: true,
        fact: () => (facts().signIn ? t('settings.siNOn', { n: facts().signIn! }) : undefined),
      },
      { id: 'security', href: '/settings/security', icon: ShieldIcon, label: () => t('security.securityPolicy'), admin: true },
      {
        id: 'scans',
        href: '/settings/scans',
        icon: ShieldAlertIcon,
        label: () => t('settings.vulnerabilityPolicy'),
        fact: () => (facts().scansOff ? t('settings.off') : undefined),
      },
      { id: 'ci-trust', href: '/settings/ci-trust', icon: VerifiedIcon, label: () => t('citrust.title'), admin: true },
    ],
  },
  {
    id: 'integrations',
    label: () => t('settings.navIntegrations'),
    pages: [
      { id: 'github', href: '/settings/github', icon: PlugIcon, label: () => t('settings.githubApp'), admin: true },
      {
        id: 'providers',
        href: '/settings/providers',
        icon: KeyRoundIcon,
        label: () => t('settings.gitAndRegistryAccounts'),
        fact: () => count(facts().accounts),
      },
      { id: 'ai', href: '/settings/ai', icon: BrainIcon, label: () => t('settings.aiClients'), fact: () => onOff(facts().mcp) },
      {
        id: 'templates',
        href: '/settings/templates',
        icon: TemplateIcon,
        label: () => t('settings.templateSources'),
        admin: true,
        fact: () => count(facts().templates),
      },
    ],
  },
  {
    id: 'system',
    label: () => t('settings.navSystem'),
    pages: [
      { id: 'core', href: '/settings/core', icon: CpuIcon, label: () => t('settings.core'), fact: () => facts().version },
      {
        id: 'backups',
        href: '/settings/backups',
        icon: ArchiveIcon,
        label: () => t('settings.backups'),
        admin: true,
        fact: () => count(facts().backups),
      },
      { id: 'import', href: '/settings/import', icon: ArrowDownToLineIcon, label: () => t('importer.title'), admin: true },
      {
        id: 'builds',
        href: '/settings/builds',
        icon: HammerIcon,
        label: () => t('settings.buildMachines'),
        admin: true,
        fact: () => count(facts().machines),
      },
      { id: 'tags', href: '/settings/tags', icon: TagIcon, label: () => t('settings.tags'), fact: () => count(store.tags().length) },
      {
        id: 'onboarding',
        href: '/settings/onboarding',
        icon: KeyIcon,
        label: () => t('settings.onboardingKeys'),
        admin: true,
        fact: () => count(facts().keys),
      },
      { id: 'diagnostics', href: '/settings/diagnostics', icon: HeartPulseIcon, label: () => t('settings.diagnostics') },
    ],
  },
];

/** The groups and pages this person may open. */
export function settingsGroups(): SettingsGroup[] {
  const admin = !!store.user()?.admin;
  return GROUPS.map((g) => ({ ...g, pages: g.pages.filter((p) => !p.admin || admin) })).filter((g) => g.pages.length);
}

/** Whether `path` is the page's (Overview only at /settings; another for its address and the ones under it). */
export const isCurrentPage = (p: SettingsPage, path: string) =>
  p.href === '/settings' ? path === '/settings' : path === p.href || path.startsWith(p.href + '/');
