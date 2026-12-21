/**
 * Vigil's places and the groups they stand in: the sidebar lists 15 places
 * under their groups (Dashboard; Apps: Apps, Builds, Sandboxes; Fleet: Servers, Containers, Swarms, Terminals;
 * Automate: Workflows, Blueprints; Security: Secrets, Approvals, Audit log; Watch: Activity, Alerts; Settings at its
 * foot) with their counts, and the crumbs say group / place / page (the group left out where it has the place's own
 * name: "Apps / shop", not "Apps / Apps / shop"). Schedules are a tab of Workflows, Docker events a tab of Activity,
 * notification channels a tab of Alerts, secret syncs a tab of Secrets; your account is the account menu's.
 *
 * The sidebar and command palette use the same permission checks (`when`). The signed-in person determines the
 * destinations. Live data changes badges only, so a response cannot move a link under the pointer.
 *
 * A group opens on the place last visited in it (kept per person in this browser: `vigil:places:<user>`), else its
 * first. A place is the longest href that prefixes the path (an app's page is in Apps, so in the Apps group; a
 * channel at /alerts/channels/… is in Alerts), or an address of `ALSO`'s.
 */
import { signal } from './signal';
import { PaletteIcon, RepeatIcon } from '@/etro/ui/icons';
import { PLACE_ICON, TYPE_ICON, type Icon } from './icons';
import { store } from './store';
import { mayReadAudit } from './access';
import { secretCount } from './secret-api';
import { approvals } from './approvals';
import { t, type Key } from '../i18n';

/** an app's states that want the person (the dashboard's model says the same) */
const BAD = new Set(['NotOk', 'Failed', 'Dead', 'Unhealthy']);

interface Place {
  id: string;
  label: string;
  href: string;
  /** how many there are (a count of nothing is not shown) */
  count?: () => number | undefined;
  /** shown only when this says so (a place for some people: the audit log is for admins and auditors) */
  when?: () => boolean;
  /** something here wants the person (a crashed sandbox, a server away, an open alert): how many, 0 when nothing */
  warn?: () => number;
}

export interface PlaceGroup {
  id: string;
  label: string;
  items: Place[];
}

/** a place's icon (lib/icons.ts) */
export const placeIcon = (id: string): Icon => PLACE_ICON[id] ?? PLACE_ICON.dashboard!;

const n = (x: number) => x || undefined;

export const GROUPS: PlaceGroup[] = [
  {
    id: 'dashboard',
    get label() {
      return t('app.dashboard');
    },
    items: [
      {
        id: 'dashboard',
        get label() {
          return t('app.dashboard');
        },
        href: '/',
      },
    ],
  },
  {
    // what Vigil deploys, and what it builds and runs for them
    id: 'deploy',
    get label() {
      return t('app.apps');
    },
    items: [
      {
        id: 'apps',
        get label() {
          return t('app.apps');
        },
        href: '/apps',
        count: () => n(store.lists().App.filter((r) => !r.template).length),
        warn: () => store.lists().App.filter((r) => !r.template && BAD.has(r.state)).length,
      },
      {
        id: 'builds',
        get label() {
          return t('app.builds');
        },
        href: '/builds',
        count: () => n(store.lists().Build.length),
      },
      {
        id: 'sandboxes',
        get label() {
          return t('app.sandboxes');
        },
        href: '/sandboxes',
        count: () => n(store.lists().Sandbox.filter((r) => !r.template).length),
        warn: () => store.lists().Sandbox.filter((r) => r.state === 'Crashed').length,
      },
    ],
  },
  {
    id: 'fleet',
    get label() {
      return t('app.fleet');
    },
    items: [
      {
        id: 'servers',
        get label() {
          return t('app.servers');
        },
        href: '/servers',
        count: () => n(store.lists().Server.length),
        warn: () => store.lists().Server.filter((s) => s.state === 'NotOk').length,
      },
      {
        id: 'containers',
        get label() {
          return t('app.containers');
        },
        href: '/containers',
      },
      {
        id: 'swarms',
        get label() {
          return t('app.swarms');
        },
        href: '/swarms',
        count: () => n(store.lists().Swarm.length),
      },
      // a shell on a server or in a container: work on the fleet
      {
        id: 'terminals',
        get label() {
          return t('app.terminals');
        },
        href: '/terminals',
      },
    ],
  },
  {
    id: 'automate',
    get label() {
      return t('app.automate');
    },
    items: [
      {
        id: 'workflows',
        get label() {
          return t('workflow.workflows');
        },
        href: '/workflows',
        count: () => n(store.lists().Workflow.length),
      },
      {
        id: 'blueprints',
        get label() {
          return t('app.blueprints');
        },
        href: '/blueprints',
        count: () => n(store.lists().Blueprint.length),
        warn: () => store.lists().Blueprint.filter((s) => s.state === 'Pending').length,
      },
    ],
  },
  {
    // what keeps things safe: the secrets this person may see in every folder, the requests that wait for a decision,
    // and the security record (admins and auditors)
    id: 'security',
    get label() {
      return t('app.security');
    },
    items: [
      {
        id: 'secrets',
        get label() {
          return t('app.secrets');
        },
        href: '/secrets',
        count: () => n(secretCount()),
      },
      // approvals: the requests that wait for this person's decision (amber); the rest of the waiting ones are on the page
      {
        id: 'approvals',
        get label() {
          return t('approvals.approvals');
        },
        href: '/approvals',
        count: () => n(approvals.mine().length),
        warn: () => approvals.mine().length,
      },
      {
        id: 'audit',
        get label() {
          return t('audit.auditLog');
        },
        href: '/audit',
        when: () => mayReadAudit(store.user()),
      },
    ],
  },
  {
    id: 'watch',
    get label() {
      return t('app.watch');
    },
    items: [
      // what happened since you last opened the log; Core's 100 reads "99+"
      {
        id: 'activity',
        get label() {
          return t('app.activity');
        },
        href: '/activity',
        count: () => n(store.unseen()),
      },
      {
        id: 'alerts',
        get label() {
          return t('app.alerts');
        },
        href: '/alerts',
        count: () => n(store.alerts().length),
        warn: () => store.alerts().length,
      },
    ],
  },
  {
    id: 'settings',
    get label() {
      return t('app.settings');
    },
    items: [
      {
        id: 'settings',
        get label() {
          return t('app.settings');
        },
        href: '/settings',
      },
    ],
  },
];

export const ALL_PLACES = GROUPS.flatMap((g) => g.items);
const mayOpen = (p: Place) => !p.when || p.when();
/** The places this person may open, grouped in the sidebar and flat in the command palette. */
export const shownGroups = (): PlaceGroup[] => GROUPS.map((g) => ({ ...g, items: g.items.filter(mayOpen) }));
export const placesToOpen = () => ALL_PLACES.filter(mayOpen);

/** Addresses that belong to a place without sharing its href: a volume is on its server's page (Servers). */
const ALSO: [href: string, place: string][] = [['/volumes', 'servers']];

interface TabPage {
  /** the message that names it (its English is a keyword in every language) */
  key: Key;
  /** the tab's address */
  href: string;
  /** the place it is a tab of ('' for none: your account, which the account menu opens) */
  place: string;
  icon: Icon;
  keywords?: string[];
  /** shown only when this says so (secret syncs are for admins) */
  when?: () => boolean;
}
const admin = () => !!store.user()?.admin;
/**
 * Tabs the command palette offers as pages of their own: each found by its name, in the language worn and in English,
 * and leading to its tab (Schedules on Workflows, Docker events on Activity, notification channels on Alerts, secret
 * syncs on Secrets, Appearance on your account).
 */
export const TAB_PAGES: TabPage[] = [
  { key: 'app.schedules', href: '/workflows?tab=schedules', place: 'workflows', icon: PLACE_ICON.schedules!, keywords: ['cron', 'timer'] },
  { key: 'app.events', href: '/activity?tab=events', place: 'activity', icon: PLACE_ICON.events!, keywords: ['docker events', 'docker'] },
  {
    key: 'settings.notifications',
    href: '/alerts?tab=channels',
    place: 'alerts',
    icon: TYPE_ICON.NotificationChannel,
    keywords: ['slack', 'discord', 'email', 'webhook', 'notify'],
  },
  { key: 'secsync.title', href: '/secrets?tab=syncs', place: 'secrets', icon: RepeatIcon, keywords: ['github', 'sync'], when: admin },
  {
    key: 'settings.appearance',
    href: '/profile?tab=appearance',
    place: '',
    icon: PaletteIcon,
    keywords: ['theme', 'colour', 'color', 'sky'],
  },
];

/** Which place a path belongs to: the longest href that prefixes it ('' for none: your account, the API reference). */
export function placeOf(path: string): string {
  if (path === '/') return 'dashboard';
  let best: [string, string] | undefined;
  for (const home of [...ALL_PLACES.map((p): [string, string] => [p.href, p.id]), ...ALSO])
    if (home[0] !== '/' && (path === home[0] || path.startsWith(home[0] + '/')) && (!best || home[0].length > best[0].length)) best = home;
  return best?.[1] ?? '';
}

export const groupOf = (place: string) => GROUPS.find((g) => g.items.some((p) => p.id === place));

/* --------------------------------------------------------- the place last visited in each group, per person */

const KEY = () => `vigil:places:${store.user()?.id ?? ''}`;

const read = (): Record<string, string> => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY()) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
};

const last = signal<Record<string, string>>({});

/** (Shell, on every page change) the person is at this place: their group opens on it next time */
export function visit(place: string) {
  const g = groupOf(place);
  if (!g || g.items.length < 2) return;
  const kept = { ...read(), ...last() };
  if (kept[g.id] === place) return;
  kept[g.id] = place;
  last.set(kept);
  try {
    localStorage.setItem(KEY(), JSON.stringify(kept));
  } catch {}
}
