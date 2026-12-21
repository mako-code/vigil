/**
 * The command bar (⌘K, Etro's CommandBar): every place, every resource the person can see (by name, tag and
 * description), and the actions that make sense on them, in one field. On a resource's page, that resource's actions
 * come first, under the page's name (shell/page-commands: `usePageCommands`), typed or not. Before anything is typed it
 * offers them, pinned resources, what to create (Deploy an app, Connect a server, Import from another tool) and the pages opened last;
 * the places, the resources and what runs on them come as you type. A tab that reads as a page of its own (Schedules,
 * Docker events, Appearance…) is found by its name too (lib/places TAB_PAGES). The fleet's containers are asked of Core as you type (the bar's server search: its finds
 * arrive under the local ones).
 */
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import { RESOURCE_TYPES, type FleetContainer, type ResourceType } from '@vigil/shared';
import { CommandBar, type CommandBarCommand, type CommandBarSearch } from '@/etro/ui/command-bar';
import { EtroLocaleProvider } from '@/etro/lib/etro-locale';
import { ArrowDownToLineIcon, BoxIcon, ContainerIcon, ContrastIcon, MoonStarIcon, PlayIcon, RocketIcon, ServerIcon } from '@/etro/ui/icons';
import { read } from '../lib/api';
import { levelHolds } from '../lib/access';
import { approvals } from '../lib/approvals';
import { isAppHostOffline } from '../lib/destinations';
import { current } from '../lib/snapshot';
import { useValue } from '../lib/signal';
import { mayCreate, store } from '../lib/store';
import { useMayDeployApp } from '../lib/attach';
import { placeIcon, placeOf, placesToOpen, ALL_PLACES, TAB_PAGES } from '../lib/places';
import { recent } from '../lib/recent';
import { rowsById } from '../lib/list-index';
import { pins } from '../lib/pins';
import { go, location } from '../lib/router';
import { usePageTitle } from '../lib/title';
import { hrefOf } from '../lib/paths';
import { runExecution } from '../lib/run';
import { TYPE_ICON } from '../lib/icons';
import { kindName, kindNames } from '../lib/kinds';
import { stateWord } from '../components/StateMark';
import { locale, t, word } from '../i18n';
import { currentTheme, setSky, setTheme, sky } from '../theme';
import { omniOpen } from './state';
import { deployCommand, restartCommand } from './app-commands';
import { pageCommands, type PageCommand } from './page-commands';

/** words a place is also found by (what people type for it) */
const KEYWORDS: Record<string, string[]> = {
  '/secrets': ['variables', 'password', 'token', 'env', 'environment'],
  '/activity': ['history', 'log'],
  '/alerts?tab=channels': ['slack', 'discord', 'email', 'webhook', 'notify', 'alerts'],
  '/workflows': ['automation', 'steps', 'script'],
  '/blueprints': ['yaml', 'git', 'gitops'],
};

type Command = CommandBarCommand & PageCommand;

/** Etro owns pointer and keyboard selection. Follow its single selected option to describe Enter in the footer. */
function useSelection(open: boolean) {
  const [selected, setSelected] = useState('');
  useEffect(() => {
    if (!open) return setSelected('');
    let observer: MutationObserver | undefined;
    const frame = requestAnimationFrame(() => {
      const bar = document.querySelector('[data-slot=command-bar]');
      if (!bar) return;
      const readSelection = () => setSelected(bar.querySelector<HTMLElement>('[data-selected=true][data-value]')?.dataset.value ?? '');
      observer = new MutationObserver(readSelection);
      observer.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-selected'] });
      readSelection();
    });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [open]);
  return selected;
}

function hint(text: string) {
  return (
    <span className="block max-w-[min(34vw,12rem)] truncate" title={text}>
      {text}
    </span>
  );
}

/** A query filters the same fleet snapshot until the bar closes. A failed read can be retried on the next query. */
function containerSearch() {
  let snapshot: Promise<FleetContainer[]> | undefined;
  const runs = new Map<string, () => void>();
  const search: CommandBarSearch = async (q, { signal }) => {
    if (!omniOpen() || signal.aborted) return [];
    snapshot ??= read('ListAllContainers', {}).catch(() => {
      snapshot = undefined;
      return [];
    });
    const rows = await snapshot;
    if (signal.aborted) return [];
    const needle = q.toLowerCase();
    const found: CommandBarCommand[] = [];
    runs.clear();
    for (const c of rows) {
      if (![c.name, c.image, c.service, c.owner?.name].some((w) => w?.toLowerCase().includes(needle))) continue;
      const id = `ctr:${c.server_id}:${c.name}`;
      runs.set(id, () => go(`/containers/${c.server_id}/${encodeURIComponent(c.name)}`));
      found.push({
        id,
        label: c.name,
        group: t('shell.groupContainers'),
        icon: <ContainerIcon aria-hidden="true" />,
        hint: hint(`${c.server_name} · ${c.state}`),
      });
      if (found.length === 20) break;
    }
    return found;
  };
  return { runs, search };
}

export function Omnibar({ origin }: { origin: RefObject<HTMLElement | null> }) {
  const open = useValue(omniOpen);
  const page = useValue(pageCommands);
  const user = useValue(store.user);
  const policy = useValue(approvals.policiesRead);
  const glass = useValue(approvals.glassRead);
  const lists = useValue(store.lists);
  const tags = useValue(store.tags);
  const pinned = useValue(pins);
  // the commands' words are the language worn: made again when it changes
  const lang = useValue(locale);
  const mayDeploy = useMayDeployApp();
  const title = usePageTitle();
  // Settings' pages, by name (their table is a module of its own, fetched the first time the bar opens)
  const [settings, setSettings] = useState<typeof import('./settings-pages') | null>(null);
  useEffect(() => {
    if (open && !settings) void import('./settings-pages').then(setSettings, () => {});
  }, [open, settings]);
  // whether anything is typed in the bar's field: before, it offers what to create and the pages opened last
  const [scope, setScope] = useState<'empty' | 'actions' | 'all'>('empty');
  useEffect(() => {
    if (!open) return setScope('empty');
    const onInput = (e: Event) => {
      const el = e.target as HTMLInputElement | null;
      if (el?.matches?.('[data-slot=command-bar-input]')) {
        const q = el.value.trim();
        setScope(!q ? 'empty' : q.startsWith('>') ? 'actions' : 'all');
      }
    };
    // heard as it bubbles, after the bar's own field has taken the letter: heard on the way down, the draw it starts
    // came first and put the field's old value back, and the first letter typed into an empty field was lost
    document.addEventListener('input', onInput);
    return () => document.removeEventListener('input', onInput);
  }, [open]);
  const groups = {
    create: t('shell.groupCreate'),
    pinned: t('shell.groupPinned'),
    recent: t('shell.groupRecent'),
    go: t('shell.goTo'),
    run: t('shell.groupRun'),
    view: t('shell.groupView'),
    services: t('shell.appServices'),
    containers: t('shell.groupContainers'),
    // the page's own actions, under its name; "This page" where the name is another group's (a list's page is
    // "Servers", the servers' group too: the bar keeps groups apart by their words)
    page: '',
  };
  const others = [...Object.values(groups), ...RESOURCE_TYPES.map((x) => kindNames(x))];
  groups.page = title && !others.includes(title) ? title : t('shell.thisPage');

  const commands = useMemo<Command[]>(() => {
    if (!open) return [];
    const out: Command[] = [];
    // the page's own actions first (read as the bar opens: what the person may do on it now)
    const ready = current(policy) && current(glass);
    const mine = (page?.read() ?? []).filter((c) => c.requiresApproval === undefined || ready);
    for (const c of mine) out.push({ ...c, id: `page:${c.id}`, group: scope === 'actions' ? groups.run : groups.page });
    const icon = (I: (p: { 'aria-hidden'?: boolean | 'true' }) => ReactNode) => <I aria-hidden="true" />;
    // a Create command only for what the person may make
    if (mayDeploy)
      out.push({
        id: 'new:app',
        label: t('shell.deployAnAppOmni'),
        group: groups.create,
        icon: icon(RocketIcon),
        keywords: ['new', 'create', 'git', 'compose'],
        run: () => go('/apps/new'),
      });
    if (mayCreate('Server'))
      out.push({
        id: 'new:server',
        label: t('shell.connectAServer'),
        group: groups.create,
        icon: icon(ServerIcon),
        keywords: ['new', 'add', 'agent'],
        run: () => go('/servers/new'),
      });
    if (store.user()?.admin)
      out.push({
        id: 'new:import',
        label: t('shell.importFromAnotherTool'),
        group: groups.create,
        icon: icon(ArrowDownToLineIcon),
        keywords: ['import', 'migrate', 'portainer', 'komodo', 'dockge', 'arcane'],
        run: () => go('/settings/import'),
      });
    // the guided flows: each asks what makes the thing work before it is made
    const flows: [ResourceType, string, string, string[]][] = [
      ['Build', t('shell.newBuild'), '/builds/new', ['image', 'dockerfile', 'git']],
      ['Workflow', t('workflow.newWorkflow'), '/workflows/new', ['steps', 'script', 'schedule', 'run', 'typescript', 'template']],
      ['Blueprint', t('shell.newSync'), '/blueprints/new', ['yaml', 'git', 'resources']],
      [
        'NotificationChannel',
        t('shell.newNotificationChannel'),
        '/alerts/channels/new',
        ['slack', 'discord', 'webhook', 'email', 'notify'],
      ],
    ];
    for (const [type, label, href, keywords] of flows)
      if (mayCreate(type)) {
        const I = TYPE_ICON[type];
        out.push({
          id: `new:${type}`,
          label,
          group: groups.create,
          icon: <I aria-hidden="true" />,
          keywords: ['new', 'create', 'add', ...keywords],
          run: () => go(href),
        });
      }
    if (scope === 'empty') {
      const paths = new Set([location().pathname]);
      for (const { type, id } of pinned) {
        const row = rowsById(lists[type]).get(id);
        if (!row) continue;
        const path = hrefOf(type, id);
        paths.add(path);
        out.push({
          id: `pin:${type}:${id}`,
          label: row.name,
          group: groups.pinned,
          icon: icon(TYPE_ICON[type]),
          hint: hint(kindName(type)),
          run: () => go(path),
        });
      }
      // the pages opened last (not the one open now): offered before anything is typed
      for (const r of recent()
        .filter((x) => !paths.has(x.path))
        .slice(0, 5)) {
        const id = placeOf(r.path);
        const place = ALL_PLACES.find((x) => x.id === id);
        const I = placeIcon(id);
        out.push({
          id: `recent:${r.path}`,
          label: r.title,
          group: groups.recent,
          icon: <I aria-hidden="true" />,
          hint: place && place.label !== r.title ? place.label : undefined,
          run: () => go(r.path),
        });
      }
      return out;
    }
    // every place the person may open (lib/places), then the settings people look for by name
    const places: [string, string, string][] = [
      ...placesToOpen().map((x): [string, string, string] => [x.label, x.href, x.id]),
      [t('shell.notificationChannels'), '/alerts?tab=channels', 'alerts'],
    ];
    for (const [label, href, id] of places) {
      const I = placeIcon(id);
      out.push({
        id: `go:${href}`,
        label,
        group: groups.go,
        icon: <I aria-hidden="true" />,
        keywords: KEYWORDS[href],
        run: () => go(href),
      });
    }
    // Keep familiar search labels, but take eligibility from the same pages as the Settings sidebar.
    const settingsLabels: Record<string, string> = {
      providers: t('shell.gitAndRegistryAccounts'),
      users: t('shell.usersAndGroups'),
      tags: t('shell.tags'),
      onboarding: t('shell.onboardingKeys'),
    };
    for (const g of settings?.settingsGroups() ?? [])
      for (const p of g.pages)
        if (!out.some((c) => c.id === `go:${p.href}`))
          out.push({
            id: `go:${p.href}`,
            label: settingsLabels[p.id] ?? p.label(),
            group: groups.go,
            icon: icon(p.icon),
            hint: t('shell.settings'),
            run: () => go(p.href),
          });
    // a tab that reads as a page of its own, by its name (in the language worn, and in English)
    for (const m of TAB_PAGES) {
      const place = ALL_PLACES.find((x) => x.id === m.place);
      if ((place && !placesToOpen().includes(place)) || (m.when && !m.when())) continue;
      out.push({
        id: `tab:${m.href}`,
        label: t(m.key),
        group: groups.go,
        icon: icon(m.icon),
        hint: place?.label ?? t('shell.yourAccount'),
        keywords: [word('en', m.key) ?? '', ...(m.keywords ?? [])].filter(Boolean),
        run: () => go(m.href),
      });
    }
    const dark = currentTheme() === 'dark';
    out.push({
      id: 'theme',
      label: dark ? t('shell.switchToLight') : t('shell.switchToDark'),
      group: groups.view,
      icon: icon(ContrastIcon),
      runs: true,
      run: () => setTheme(dark ? 'light' : 'dark'),
    });
    // the night sky on or off (kept in this browser; Your account › Appearance has the switch too)
    out.push({
      id: 'sky',
      label: sky() ? t('shell.hideTheNightSky') : t('shell.showTheNightSky'),
      group: groups.view,
      icon: icon(MoonStarIcon),
      runs: true,
      keywords: ['stars', 'sky', 'background'],
      run: () => setSky(!sky()),
    });
    const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]));
    const servers = rowsById(lists.Server);
    for (const it of RESOURCE_TYPES) {
      const I = TYPE_ICON[it];
      for (const r of lists[it]) {
        out.push({
          id: `res:${r.id}`,
          label: r.name,
          group: kindNames(it),
          icon: <I aria-hidden="true" />,
          hint: stateWord(r.state, it),
          keywords: [r.description, ...(r.tags ?? []).map((id) => tagNames.get(id) ?? '')].filter(Boolean),
          run: () => go(hrefOf(it, r.id)),
        });
        const operate = user?.admin || user?.super_admin || levelHolds(r.permission_level, 'Operate');
        if (r.type === 'App') {
          const offline = !r.info.swarm_id && isAppHostOffline(servers.get(r.info.server_id));
          if (operate && ready) {
            // A protected request can wait for approval while the host is offline.
            const guarded = approvals.asksFirst(r.id, 'deploy');
            if (!offline || guarded) out.push({ ...deployCommand(r, guarded), id: `deploy:${r.id}`, group: groups.run });
          }
          if (operate && !offline && ['Running', 'Unhealthy', 'Restarting'].includes(r.state))
            out.push({ ...restartCommand(r), id: `restart:${r.id}`, group: groups.run });
          // an app's services by name, each to its own page
          for (const svc of r.info.services ?? [])
            out.push({
              id: `svc:${r.id}:${svc}`,
              label: svc,
              group: groups.services,
              icon: icon(BoxIcon),
              hint: hint(r.name),
              keywords: [r.name, 'service'],
              run: () => go(`/apps/${r.id}/services/${encodeURIComponent(svc)}`),
            });
        }
        if (operate && it === 'Build')
          out.push({
            id: `build:${r.id}`,
            label: t('shell.buildName', { name: r.name }),
            group: groups.run,
            icon: <I aria-hidden="true" />,
            runs: true,
            run: () => void runExecution('RunBuild', { build: r.id }, r.name),
          });
        if (operate && r.type === 'Workflow' && r.info.steps > 0)
          out.push({
            id: `run:${r.id}`,
            label: t('shell.runName', { name: r.name }),
            group: groups.run,
            icon: icon(PlayIcon),
            runs: true,
            run: () => void runExecution('RunWorkflow', { workflow: r.id }, r.name),
          });
      }
    }
    // the page's actions stand for the same ones in Run ("Deploy shop" once, first)
    const said = new Set(mine.map((c) => c.label));
    return out.filter((c) => c.group !== groups.run || c.id.startsWith('page:') || !said.has(c.label));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, page, scope, lists, tags, pinned, lang, title, settings, mayDeploy, user, policy, glass]);
  // The dialog stays mounted through its exit. Emptying its rows first shrinks the list, briefly
  // displays the no-matches message and makes the selection resize its own scroll container.
  const containers = useMemo(() => (open ? containerSearch() : undefined), [open]);
  const [leaving, setLeaving] = useState<{ commands: Command[]; search?: CommandBarSearch } | null>(null);
  const change = (next: boolean) => {
    if (!next && omniOpen()) setLeaving({ commands, search: containers?.search });
    omniOpen.set(next);
  };
  useEffect(() => {
    if (!leaving) return;
    if (open) return setLeaving(null);
    const frame = requestAnimationFrame(() => {
      const popup = document.querySelector('[data-slot=command-bar]');
      const animations = popup?.getAnimations() ?? [];
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        setLeaving((current) => (current === leaving ? null : current));
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, leaving]);
  const byId = useMemo(() => new Map(commands.map((c) => [c.id, c])), [commands]);
  const selected = byId.get(useSelection(open));
  const enter = selected?.requiresApproval ? t('shell.enterToRequest') : selected?.runs ? t('shell.enterToRun') : undefined;
  const messages = useMemo(() => (enter ? { 'command-bar': { 'to open': enter } } : undefined), [enter]);
  return (
    <EtroLocaleProvider messages={messages}>
      <CommandBar
        className="max-sm:max-h-[min(42rem,calc(100dvh-24px))]"
        open={open}
        onOpenChange={change}
        origin={origin}
        commands={open ? commands : (leaving?.commands ?? commands)}
        groups={[
          groups.page,
          groups.pinned,
          groups.create,
          groups.recent,
          groups.go,
          ...RESOURCE_TYPES.map((x) => kindNames(x)),
          groups.run,
          groups.services,
          groups.view,
        ]}
        actionsGroup={groups.run}
        serverLabel={groups.containers}
        placeholder={t('shell.searchAppsServersContainers')}
        label={t('shell.searchAndCommands')}
        search={open ? containers?.search : leaving?.search}
        onChoose={(c) => {
          change(false);
          (byId.get(c.id)?.run ?? containers?.runs.get(c.id))?.();
        }}
      />
    </EtroLocaleProvider>
  );
}
