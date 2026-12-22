/**
 * Any resource type as a list: the header (the type's name, a line saying what it is, its main action and "New …"),
 * then the list: a filter bar (search, the states as a segmented control with their counts, a server and a tag to
 * narrow to, templates; the order on cards, rows or cards), then Etro's DataTable in its card (a box to choose, the
 * name on its type's tile with where it comes from under it, the state, the type's own columns, tags, its More; Name,
 * State and Changed sort from their heads) with the bulk bar at its foot ("2 of 14" at rest), and the pages under it.
 * The cards view lays the same things as cards. After the list: what it comes to (figures, latest runs, open alerts).
 * A row or card opens the thing's page, growing into its header (`data-morph-key`).
 *
 * What you chose lives in the address (q, tags, server, state, templates, sort, desc, page, view), so back, forward and
 * links keep it; the sort and the arrangement are also remembered per type. Rows follow the store live: a state Core reports changes its row in place.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { resourceKey, type ResourceType } from '@vigil/shared';
import { DataTable, type DataTableColumn } from '@/etro/ui/data-table';
import { ScrollCue } from '@/components/Table';
import type { SortingState } from '@tanstack/react-table';
import { Button } from '@/etro/ui/button';
import { Card } from '@/etro/ui/card';
import { Checkbox } from '@/etro/ui/checkbox';
import { SearchInput } from '@/etro/ui/search-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Toggle } from '@/etro/ui/toggle';
import { ToggleGroup, ToggleGroupItem } from '@/etro/ui/toggle-group';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { toast } from '@/etro/ui/toast';
import type { MarkStatus } from '@/etro/ui/status-mark';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  GridIcon,
  HammerIcon,
  ListIcon,
  MoreIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  RocketIcon,
  StopIcon,
  SwapVerticalIcon,
  TagIcon,
  TerminalIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, resourceParams, write, onResource, type ExecuteName } from '../lib/api';
import { runExecution } from '../lib/run';
import { store, useList, useUser, type ListItem } from '../lib/store';
import { useValue } from '../lib/signal';
import { useMayDeployApp } from '../lib/attach';
import { A, go, setQuery, useQuery } from '../lib/router';
import { SLUG } from '../lib/paths';
import { ago, opWords, tick } from '../lib/format';
import { seeded } from '../lib/seeded';
import { TYPE_ICON, type Icon } from '../lib/icons';
import { useActivity, useLoad } from '../lib/list-data';
import { kindCount, kindWord, kindWords } from '../lib/kinds';
import { useAsk } from '../components/AskFirst';
import { ListHeader, Page, TabBody } from '../components/page';
import type { PageHeaderTab } from '@/etro/ui/page-header';
import { StateMark } from '../components/StateMark';
import { StaleNote } from '../components/StaleNote';
import { BulkBar, useSelection, type BulkAction, type RowRun } from '../components/BulkBar';
import { tableCells } from '../components/table-cells';
import { CardBody, columnsOf, TagChips, type Col, type ListData } from '../components/ListCells';
import { FILTERS, ListFigures, StateFilter, toneOf, type Tone } from '../components/ListBand';
import { ListBelow } from '../components/ListBelow';
import { ListStart } from '../components/ListStart';
import { NewResource } from '../components/NewResource';
import { MenuEntries, ResourceMenuHost, resourceMenuItems, type MenuItem, type OwnItem } from '../components/ResourceMenu';
import { TagFilter, TagPicker, tagsOf } from '../components/TagPicker';
import { FleetAround } from './fleet-around';
import { SandboxSide, SandboxStart } from './sandbox/ListParts';
import { MOVING, UP } from './sandbox/shape';
import { t } from '../i18n';

export { memWords } from '../components/ListCells';

/** The guided flow a type's New button (and every starting point of its empty list) opens. */
const NEW_FLOW: Partial<Record<ResourceType, string>> = {
  App: '/apps/new',
  Server: '/servers/new',
  Sandbox: '/sandboxes/new',
  Build: '/builds/new',
  Workflow: '/workflows/new',
  Blueprint: '/blueprints/new',
  NotificationChannel: '/alerts/channels/new',
};

/** a setting a type's list uses, whose one home is a Settings page (admins'): the header links there */
const SETTINGS_LINK: Partial<Record<ResourceType, { href: string; label: () => string; icon: Icon }>> = {
  Build: { href: '/settings/builds', label: () => t('settings.buildMachines'), icon: HammerIcon },
};

/** each type's name as a list, and the line under it saying what it is */
const WORDS: Record<ResourceType, { plural: () => string; line: () => string }> = {
  Server: { plural: () => t('fleet.servers'), line: () => t('fleet.theHostsVigilKeepsWatch') },
  Swarm: { plural: () => t('fleet.swarms'), line: () => t('fleet.dockerSwarmClustersThroughTheir') },
  App: { plural: () => t('fleet.apps'), line: () => t('fleet.composeProjectsFromTheUi') },
  Build: { plural: () => t('fleet.builds'), line: () => t('fleet.imagesBuiltFromYourRepos') },
  Workflow: { plural: () => t('workflow.workflows'), line: () => t('workflow.listLine') },
  Blueprint: { plural: () => t('fleet.syncs'), line: () => t('fleet.resourcesDeclaredInYamlKept') },
  NotificationChannel: { plural: () => t('fleet.alerters'), line: () => t('fleet.whereAlertsGoSlackDiscord') },
  Sandbox: { plural: () => t('fleet.sandboxes'), line: () => t('fleet.microvmsFromAnyImageEach') },
};

/** how a type opens when the person has not chosen: cards where a card carries pictures worth the room, rows elsewhere */
const DEFAULT_VIEW: Partial<Record<ResourceType, View>> = { Server: 'grid' };
type View = 'grid' | 'list';

type SortKey = 'name' | 'state' | 'updated';
const SORTS: { value: SortKey; label: () => string }[] = [
  { value: 'name', label: () => t('fleet.name') },
  { value: 'state', label: () => t('fleet.state') },
  { value: 'updated', label: () => t('fleet.lastChange') },
];
/** worst first: failed, warned of, working, running, stopped */
const TONE_RANK: Record<Tone, number> = { fail: 0, warn: 1, work: 2, ink: 3, quiet: 4 };
// one collator for every comparison: localeCompare with options builds one per call, which a 1 000-item sort feels
const NAMES = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a: ListItem, b: ListItem) => NAMES.compare(a.name, b.name);
const byState = (a: ListItem, b: ListItem) =>
  TONE_RANK[toneOf(a.state)] - TONE_RANK[toneOf(b.state)] || (a.state < b.state ? -1 : a.state > b.state ? 1 : 0) || byName(a, b);
const byUpdated = (a: ListItem, b: ListItem) => (b.updated_at ?? 0) - (a.updated_at ?? 0) || byName(a, b);
/** each key in its natural order (A to Z, worst first, newest first); `desc` turns it round */
const COMPARE: Record<SortKey, (a: ListItem, b: ListItem) => number> = { name: byName, state: byState, updated: byUpdated };

const PAGE_SIZE = 24;

/** what the rows can do to several at once, per type (each row its own execution); every type also takes tags */
interface TypeAction {
  /** its words are the execution's own (`op.*`: Deploy, Restart; Deployen, Neu starten) */
  exec: ExecuteName;
  working: () => string;
  icon: ReactNode;
  destructive?: boolean;
  /** asks first, for several at once (Stop and Destroy): the question and its button */
  ask?: (n: number, as: 'title' | 'button') => string;
  /** what the question says, for several at once and for one, when the type has words of its own (a sandbox's) */
  askBody?: () => string;
  askOne?: (r: ListItem) => { title: string; body: string };
}
const BULK: Partial<Record<ResourceType, TypeAction[]>> = {
  App: [
    { exec: 'DeployApp', working: () => t('work.deploying'), icon: <RocketIcon aria-hidden="true" /> },
    { exec: 'RestartApp', working: () => t('work.restarting'), icon: <RefreshIcon aria-hidden="true" /> },
    { exec: 'StopApp', working: () => t('work.stopping'), icon: <StopIcon aria-hidden="true" /> },
    {
      exec: 'DestroyApp',
      working: () => t('work.destroying'),
      icon: <TrashIcon aria-hidden="true" />,
      destructive: true,
      ask: (n, as) => t('parts.bulkDestroyApps', { n, as }),
    },
  ],
  Build: [{ exec: 'RunBuild', working: () => t('work.building'), icon: <HammerIcon aria-hidden="true" /> }],
  // a sandbox: Start, Stop and Restart its microVM, Destroy it (Stop and Destroy ask first, in a sandbox's words)
  Sandbox: [
    { exec: 'StartSandbox', working: () => t('work.starting'), icon: <PlayIcon aria-hidden="true" /> },
    {
      exec: 'StopSandbox',
      working: () => t('work.stopping'),
      icon: <StopIcon aria-hidden="true" />,
      ask: (n, as) => t('sandbox.bulkStop', { n, as }),
      askBody: () => t('sandbox.bulkStopBody'),
      askOne: (r) => ({ title: t('sandbox.stopNameQ', { name: r.name }), body: t('sandbox.stopBody') }),
    },
    { exec: 'RestartSandbox', working: () => t('work.restarting'), icon: <RefreshIcon aria-hidden="true" /> },
    {
      exec: 'DestroySandbox',
      working: () => t('work.destroying'),
      icon: <TrashIcon aria-hidden="true" />,
      destructive: true,
      ask: (n, as) => t('sandbox.bulkDestroy', { n, as }),
      askBody: () => t('sandbox.bulkDestroyBody'),
      askOne: (r) => ({
        title: t('sandbox.destroyNameSMicrovm', { name: r.name }),
        body: t('sandbox.msbStopsNameAndRemoves', { name: r.info.sandbox_name || r.name }),
      }),
    },
  ],
  Workflow: [{ exec: 'RunWorkflow', working: () => t('work.running'), icon: <PlayIcon aria-hidden="true" /> }],
};
/** the same actions on one row's More (the menu draws its own icons) */
const ROW_ICON: Partial<Record<ExecuteName, MenuItem['icon']>> = {
  DeployApp: RocketIcon,
  RestartApp: RefreshIcon,
  StopApp: StopIcon,
  DestroyApp: TrashIcon,
  RunBuild: HammerIcon,
  RunWorkflow: PlayIcon,
  StartSandbox: PlayIcon,
  StopSandbox: StopIcon,
  RestartSandbox: RefreshIcon,
  DestroySandbox: TrashIcon,
};

/** where a sandbox's row is: up (Stop in Start's place), mid-run, on a server yet, running; and why an action waits */
function sandboxNow(r: ListItem) {
  const deployed = r.state !== 'NotDeployed' && r.state !== 'Unknown';
  const moving = MOVING.includes(r.state);
  return {
    up: UP.includes(r.state) || r.state === 'Stopping',
    running: r.state === 'Running',
    deployed,
    moving,
    why: deployed ? t('sandbox.aRunIsUnderWay') : t('sandbox.notDeployedYetWhy'),
  };
}

/** what this person last chose for a type (the address wins when it says) */
function remembered(type: ResourceType): { sort?: SortKey; desc?: boolean; view?: View } {
  try {
    return JSON.parse(localStorage.getItem(`vigil:list:${type}`) ?? '{}');
  } catch {
    return {};
  }
}
function remember(type: ResourceType, v: { sort?: SortKey; desc?: boolean; view?: View }) {
  try {
    localStorage.setItem(`vigil:list:${type}`, JSON.stringify({ ...remembered(type), ...v }));
  } catch {
    /* a private window keeps nothing */
  }
}

/** what a type's header offers beside "New …": the one thing done to the whole list (checking every app's images) */
const MAIN: Partial<Record<ResourceType, { label: () => string; working: () => string; run: () => Promise<number> }>> = {
  App: {
    label: () => t('parts.checkForUpdates'),
    working: () => t('parts.checkingForUpdates'),
    run: async () => Object.values(await write('CheckAppForUpdate', { pattern: '*' })).filter((x) => Array.isArray(x) && x.length).length,
  },
};

const srvOf = (r: ListItem) =>
  r.info.server_name ?? (r.info.server_id ? store.lists().Server.find((s) => s.id === r.info.server_id)?.name : undefined);

/** a row's second line: where it comes from (an app's image or repository, "Compose file" or "Host folder", a build's
 * image, a server's address), in mono when a machine reads it; a blueprint that cannot read its files says so */
function subOf(type: ResourceType, r: ListItem): { text: string; mono?: boolean } {
  const i = r.info;
  if (type === 'App')
    return i.source === 'image' && i.image
      ? { text: String(i.image), mono: true }
      : i.source === 'git'
        ? { text: `${i.repo ?? ''}${i.branch ? `@${i.branch}` : ''}`, mono: true }
        : i.source === 'host'
          ? { text: t('fleet.sourceHost') }
          : { text: t('fleet.sourceCompose') };
  if (type === 'Server') return i.address ? { text: i.address, mono: true } : { text: seeded(r.description) ?? '' };
  if ((type === 'Build' || type === 'Sandbox') && i.image) return { text: i.image, mono: true };
  if (type === 'Blueprint' && i.plan_error) return { text: t('parts.canTReadItsFiles') };
  return { text: seeded(r.description) ?? '' };
}

/** A card's foot: when it last changed; a server that is away, when it was last seen. */
function footOf(type: ResourceType, r: ListItem): string {
  if (type === 'Server' && r.state === 'NotOk')
    return r.info.last_seen ? t('fleet.lastSeenAgo', { ago: ago(r.info.last_seen) }) : t('fleet.notSeenYet');
  return t('fleet.changedAgo', { ago: ago(r.updated_at) });
}

/** the type's tile: its icon, on a quiet ground */
function TypeTile({ type, size = 'sm' }: { type: ResourceType; size?: 'sm' | 'md' }) {
  const Glyph = TYPE_ICON[type];
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground',
        size === 'sm' ? 'size-8 [&_svg]:size-4' : 'size-10 [&_svg]:size-5',
      )}
    >
      <Glyph />
    </span>
  );
}

/** a pill select of the filter bar ("All servers", one server) */
function PillSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <Select<string> items={options} value={value} onValueChange={(v) => v !== null && onChange(v)}>
      <SelectTrigger size="sm" aria-label={label} className="w-auto min-w-32">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
/** the select's value for "any" (a select's value is never empty) */
const ANY = '*';

/** A row's More: the type's actions on it, then rename, copy, tags, export and delete; only what the person may do
 * (its record says, read as the menu opens). */
function RowMenu({ type, r, own }: { type: ResourceType; r: ListItem; own: () => OwnItem[] }) {
  const [items, setItems] = useState<MenuItem[] | null>(null);
  const [opening, setOpening] = useState(false);
  const openMenu = async () => {
    if (opening) return;
    setOpening(true);
    const rec = await read(`Get${type}`, resourceParams(type, r.id)).catch(() => undefined);
    setOpening(false);
    const xs = resourceMenuItems(type, rec, own());
    if (xs.length) setItems(xs);
  };
  return (
    <DropdownMenu open={!!items} onOpenChange={(o) => (o ? void openMenu() : setItems(null))}>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={t('parts.rowActions', { name: r.name })} working={opening} />}
      >
        <MoreIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <MenuEntries items={items ?? []} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** the pages of a list: back, the page numbers (a window round this one), on */
function Pager({ page, pages, label, onPage }: { page: number; pages: number; label: string; onPage: (n: number) => void }) {
  const from = Math.max(1, Math.min(page - 2, pages - 4));
  const nums = Array.from({ length: Math.min(5, pages) }, (_, i) => from + i);
  return (
    <nav aria-label={label} className="flex items-center gap-1">
      <Button variant="ghost" size="icon-sm" aria-label={t('ui.previousPage')} disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <ChevronLeftIcon aria-hidden="true" />
      </Button>
      {nums.map((n) => (
        <Button
          key={n}
          variant={n === page ? 'secondary' : 'ghost'}
          size="icon-sm"
          aria-label={t('ui.pageN', { n })}
          aria-current={n === page ? 'page' : undefined}
          className="tabular-nums"
          onClick={() => onPage(n)}
        >
          {n}
        </Button>
      ))}
      <Button variant="ghost" size="icon-sm" aria-label={t('ui.nextPage')} disabled={page >= pages} onClick={() => onPage(page + 1)}>
        <ChevronRightIcon aria-hidden="true" />
      </Button>
    </nav>
  );
}

/** the name, wide enough to read; the box, the state and More: what a row keeps however narrow its card */
// Keep in sync with the toolbar container query. Its controls take over from the headers when rows stack.
const BASE_PX = 40 + 220 + 120 + 48;

/**
 * Everything a type's list knows and does: what is chosen in the address (search, states, server, tags, templates,
 * order, page, arrangement), the rows that leaves and the page of them shown, their batched reads, what is picked,
 * and every action. The list's parts (`ListToolbar`, `ListRows`, `ListCards`, `ListFoot`, `ListNothing`,
 * `ListActions`, `ListDialogs`) each take it whole, so a page lays them out as it likes.
 */
function useResourceList(type: ResourceType) {
  const w = WORDS[type];
  useValue(tick);
  const user = useUser();
  const all = useList(type);
  const loaded = useValue(store.loaded);
  useValue(store.listsFailed);
  const tagList = useValue(store.tags);
  const busy = useValue(store.busy);
  // Core says what this person may add (an app also needs a server or swarm the person may put it on)
  const mayDeploy = useMayDeployApp();
  const mayCreate = type === 'App' ? mayDeploy : ((user?.may_create as string[] | undefined)?.includes(type) ?? false);
  const qp = useQuery();
  const mem = useMemo(() => remembered(type), [type]);
  // the search is typed here and written to the address; the field never waits for it
  const [q, setQ] = useState(() => qp.get('q') ?? '');
  // an address that changes on its own (the sidebar, back, a link) brings its search along
  const asked = qp.get('q') ?? '';
  const [was, setWas] = useState(asked);
  if (asked !== was) {
    setWas(asked);
    if (asked !== q) setQ(asked);
  }
  const tagsKey = tagsOf(qp).join(',');
  const tags = useMemo(() => (tagsKey ? tagsKey.split(',') : []), [tagsKey]);
  const server = qp.get('server') || null;
  const sort: SortKey = SORTS.some((s) => s.value === qp.get('sort')) ? (qp.get('sort') as SortKey) : (mem.sort ?? 'name');
  const desc = qp.has('desc') ? qp.get('desc') === '1' : !!mem.desc;
  const view: View =
    qp.get('view') === 'list' || qp.get('view') === 'grid' ? (qp.get('view') as View) : (mem.view ?? DEFAULT_VIEW[type] ?? 'list');
  // a state chosen in the filter bar (one at a time)
  const stateKey = (() => {
    const k = qp.get('state');
    return k && (FILTERS[type] ?? []).some((f) => f.key === k) ? k : null;
  })();
  const templates = qp.get('templates') === '1';
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState(false);
  const { ask, Asking } = useAsk();
  const newBtn = useRef<HTMLButtonElement>(null);
  const top = useRef<HTMLDivElement>(null);

  const templateCount = all.filter((r) => r.template).length;
  // what a search reads of each item, lowered once per change of the list rather than once per key pressed (only
  // while there is a search: nothing is built otherwise)
  const searching = !!q.trim();
  const hay = useMemo(
    () => (searching ? new Map(all.map((r) => [r.id, `${r.name}\n${r.description}\n${JSON.stringify(r.info)}`.toLowerCase()])) : undefined),
    [searching, all],
  );
  const filtered = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const band = (FILTERS[type] ?? []).find((f) => f.key === stateKey);
    return all
      .filter((r) => (templates ? r.template : !r.template))
      .filter((r) => !band || band.match(r))
      .filter((r) => !server || ('server_id' in r.info && r.info.server_id === server))
      .filter((r) => tags.every((id) => r.tags.includes(id)))
      .filter((r) => !hay || !terms.length || terms.every((x) => (hay.get(r.id) ?? '').includes(x)));
  }, [all, q, type, stateKey, server, tags, hay, templates]);
  const sorted = useMemo(() => {
    const out = [...filtered].sort(COMPARE[sort]);
    return desc ? out.reverse() : out;
  }, [filtered, sort, desc]);
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number(qp.get('page')) || 1));
  const shown = useMemo(() => sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [sorted, page]);
  // what the rows show beyond their list items, read for the whole page at once (never one read per row)
  const shownIds = useMemo(() => shown.map((r) => r.id), [shown]);
  const data: ListData = { activity: useActivity(type, shownIds), load: useLoad(type, shownIds) };
  const cols = useMemo(() => columnsOf(type), [type]);
  const live = useMemo(() => all.filter((r) => !r.template), [all]);
  /** the servers the list's things are on (a server filter only when there are two or more) */
  const servers = useMemo(() => {
    const ids = new Map<string, string>();
    for (const r of live) if ('server_id' in r.info && r.info.server_id) ids.set(r.info.server_id, srvOf(r) ?? r.info.server_id);
    return [...ids].map(([value, label]) => ({ value, label })).sort((a, b) => NAMES.compare(a.label, b.label));
  }, [live]);
  /** the tags the list's things wear */
  const usedTags = useMemo(() => {
    const ids = new Set([...all.flatMap((r) => r.tags), ...tags]);
    return tagList.filter((it) => ids.has(it.id));
  }, [all, tagList, tags]);

  // rows to act on together (the rows view only): every row the filters leave, in their order
  const sortedIds = useMemo(() => sorted.map((r) => r.id), [sorted]);
  const sel = useSelection(sortedIds);
  const picked = useMemo(() => {
    const ids = new Set(sel.picked);
    return sorted.filter((r) => ids.has(r.id));
  }, [sorted, sel.picked]);
  // each row's mark while a bulk action works on it, and after (until the bar is done)
  const [rowRuns, setRowRuns] = useState<Record<string, RowRun>>({});
  const rowStatus = (r: ListItem): MarkStatus | undefined => {
    const run = rowRuns[r.id];
    if (run) return run === 'failed' ? 'failed' : run === 'success' ? 'success' : 'running';
    return Object.values(busy[`${type}:${r.id}`] ?? {}).some(Boolean) ? 'running' : undefined;
  };
  const onRow = (id: string, s: RowRun | null) =>
    setRowRuns((x) => {
      const next = { ...x };
      if (s) next[id] = s;
      else delete next[id];
      return next;
    });

  // Add tags…: the dialog the bulk bar waits on
  const [tagging, setTagging] = useState<{ resolve: (add: string[] | null) => void } | null>(null);
  const [addTags, setAddTags] = useState<string[]>([]);
  const bulkActions = useMemo<BulkAction<ListItem>[]>(
    () => [
      ...(BULK[type] ?? []).map((a) => ({
        label: opWords(a.exec),
        icon: a.icon,
        working: a.working(),
        destructive: a.destructive,
        ask: a.ask,
        askBody: a.askBody,
        exec: (r: ListItem) => onResource(a.exec, resourceKey(type), r.id),
      })),
      {
        label: t('fleet.addTags'),
        icon: <TagIcon aria-hidden="true" />,
        open: () =>
          new Promise<{ one: (r: ListItem) => Promise<unknown>; working: string } | null>((resolve) => {
            setAddTags([]);
            setTagging({
              resolve: (add) =>
                resolve(
                  add
                    ? {
                        // each row keeps its own tags and gains these, as its own write (a row you may not change says so)
                        one: (r) =>
                          write('UpdateResourceDetails', {
                            target: { type, id: r.id },
                            tags: [...new Set([...r.tags, ...add])],
                            was_tags: r.tags,
                          }),
                        working: t('fleet.addingTags'),
                      }
                    : null,
                ),
            });
          }),
      },
    ],
    // the words follow the language: the page draws again when it changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [type, t('fleet.addTags')],
  );
  const closeTagging = (add: string[] | null) => {
    tagging?.resolve(add);
    setTagging(null);
  };

  /**
   * a row's own items on its More: the type's actions (Stop and Destroy ask first). A sandbox's are its page's: Stop in
   * Start's place while it is up, Restart and Destroy once it is on a server, and a terminal in it while it runs (for
   * those with Terminal); one that waits says why.
   */
  const ownItems = (r: ListItem): OwnItem[] => {
    const sb = type === 'Sandbox' ? sandboxNow(r) : undefined;
    const items: OwnItem[] = (BULK[type] ?? [])
      .filter((a) => !sb || (a.exec === 'StartSandbox' ? !sb.up : a.exec === 'StopSandbox' ? sb.up : true))
      .map((a) => {
        const off = sb ? (sb.moving || (!sb.deployed && a.exec !== 'StopSandbox') ? sb.why : undefined) : undefined;
        return {
          label: opWords(a.exec),
          icon: ROW_ICON[a.exec],
          danger: a.destructive,
          need: 'Operate' as const,
          disabled: !!off,
          why: off,
          onSelect: () =>
            void (async () => {
              const stop = /^Stop/.test(a.exec);
              const where = srvOf(r) ?? '—';
              const own = a.askOne?.(r);
              if (
                (stop || a.destructive) &&
                !(await ask({
                  title: own?.title ?? (stop ? t('parts.stopNameQ', { name: r.name }) : t('parts.destroyNameQ', { name: r.name })),
                  body: own?.body ?? (stop ? t('parts.stopBody', { server: where }) : t('parts.destroyBody', { server: where })),
                  confirm: opWords(a.exec),
                  danger: a.destructive || (type === 'Sandbox' && stop),
                }))
              )
                return;
              const { name, params } = onResource(a.exec, resourceKey(type), r.id);
              void runExecution(name, params, r.name);
            })(),
        };
      });
    if (!sb) return items;
    return [
      {
        label: t('sandbox.openTerminal'),
        icon: TerminalIcon,
        specific: 'Terminal',
        disabled: !sb.running,
        why: sb.running ? undefined : t('sandbox.startTheSandboxToOpen'),
        onSelect: () => go(`/sandboxes/${r.id}?tab=terminal`),
      },
      ...items,
    ];
  };

  const arrange = (v: View) => {
    remember(type, { view: v });
    if (v === 'grid') sel.clear();
    setQuery({ view: v });
  };
  const sortBy = (k: SortKey) => {
    remember(type, { sort: k });
    setQuery({ sort: k, page: null });
  };
  const flip = () => {
    remember(type, { desc: !desc });
    setQuery({ desc: desc ? '0' : '1', page: null });
  };
  /** a column's head: sorts by it, or turns the order round when it already does */
  const headSort = (k: SortKey) =>
    sort === k ? flip() : (remember(type, { sort: k, desc: false }), setQuery({ sort: k, desc: '0', page: null }));
  const filterTags = (ids: string[]) => setQuery({ tags: ids.join(','), tag: null, page: null });
  const filterState = (key: string | null) => setQuery({ state: key, page: null });
  const filterServer = (id: string | null) => setQuery({ server: id, page: null });
  const addTag = (id: string) => !tags.includes(id) && filterTags([...tags, id]);
  const search = (v: string) => {
    setQ(v);
    setQuery({ q: v, page: null });
  };
  const showAll = () => {
    setQ('');
    setQuery({ q: null, tags: null, state: null, server: null, page: null });
  };
  const toPage = (n: number) => {
    setQuery({ page: n === 1 ? null : String(n) });
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  /** "New X": the type's guided flow; the rest ask for a name (NewResource) */
  const newFlow = (from?: Element | null) => {
    const href = NEW_FLOW[type];
    if (href) return go(href, { from: from ?? newBtn.current });
    setCreating(true);
  };
  /** something to list, or not known yet (an empty list's start waits for the first read) */
  const has = all.length > 0 || !loaded;
  const main = MAIN[type];
  const runMain = async () => {
    if (!main || checking) return;
    setChecking(true);
    try {
      toast(t('parts.updatesFoundIn', { n: await main.run() }));
    } catch (e) {
      toast.error(main.label(), { description: (e as Error).message });
    } finally {
      setChecking(false);
    }
  };

  /** how many it shows of how many */
  const footWords =
    pages > 1
      ? t('fleet.nMinOfSortedcount', {
          n: (page - 1) * PAGE_SIZE + 1,
          min: Math.min(page * PAGE_SIZE, sorted.length),
          sortedCount: sorted.length,
        })
      : kindCount(type, sorted.length);
  const filtering = !!(q || tags.length || stateKey || server);

  return {
    type,
    w,
    all,
    live,
    filtered,
    sorted,
    shown,
    pages,
    page,
    q,
    tags,
    server,
    sort,
    desc,
    view,
    stateKey,
    templates,
    templateCount,
    servers,
    usedTags,
    data,
    cols,
    sel,
    picked,
    rowStatus,
    onRow,
    bulkActions,
    ownItems,
    tagging,
    addTags,
    setAddTags,
    closeTagging,
    arrange,
    sortBy,
    flip,
    headSort,
    filterTags,
    filterState,
    filterServer,
    addTag,
    search,
    showAll,
    toPage,
    mayCreate,
    has,
    newFlow,
    newBtn,
    creating,
    setCreating,
    main,
    checking,
    runMain,
    footWords,
    filtering,
    top,
    Asking,
  };
}
type ListModel = ReturnType<typeof useResourceList>;
const cells = tableCells<ListItem, ListModel>();
const nameCell = cells.cell((r, l) => <NameCell type={l.type} r={r} sel={l.sel} />);
const menuCell = cells.cell((r, l) => <RowMenu type={l.type} r={r} own={() => l.ownItems(r)} />);

/**
 * The header's actions: the Settings page that holds what the list uses (admins: Build machines), the one thing done to
 * the whole list (checking every app's images), and New.
 */
function ListActions({ l }: { l: ListModel }) {
  const { main, live, mayCreate, has, type } = l;
  const user = useUser();
  const settings = user?.admin || user?.super_admin ? SETTINGS_LINK[type] : undefined;
  if (!(main && live.length) && !(mayCreate && has) && !settings) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {settings ? (
        <Button variant="outline" render={<A href={settings.href} />} nativeButton={false}>
          <settings.icon aria-hidden="true" />
          {settings.label()}
        </Button>
      ) : null}
      {main && live.length ? (
        <Button variant="outline" working={l.checking} disabled={l.checking} onClick={() => void l.runMain()}>
          <RefreshIcon aria-hidden="true" />
          {l.checking ? main.working() : main.label()}
        </Button>
      ) : null}
      {mayCreate && has ? (
        <Button ref={l.newBtn} onClick={(e) => l.newFlow(e.currentTarget)}>
          {type === 'App' ? <RocketIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
          {type === 'App' ? t('fleet.deployAnApp') : type === 'Server' ? t('fleet.connectAServer') : t('fleet.newOne', { type })}
        </Button>
      ) : null}
    </div>
  );
}

/** The list's bar: search, the states, a server, a tag, templates; the order (cards and stacked rows) and
 * the arrangement at its end. */
function ListToolbar({ l }: { l: ListModel }) {
  const { type, desc, shown, sel } = l;
  const pagePicked = shown.filter((r) => sel.has(r.id)).length;
  return (
    <div className="flex flex-wrap items-center gap-2" data-filter-bar="">
      <SearchInput
        size="sm"
        shortcut={null}
        // on a phone the room the bar's line has left (beside one chip, or the whole line once the chips wrap under
        // it), so the bar keeps the cards' right edge; from sm, a field of its own size
        className="min-w-0 grow basis-48 sm:max-w-64"
        aria-label={t('fleet.searchTolowercase', { type })}
        placeholder={`${t('fleet.searchTolowercase', { type })}…`}
        value={l.q}
        onValueChange={l.search}
      />
      {l.q ? (
        <span className="text-ui text-muted-foreground tabular-nums" role="status">
          {kindCount(type, l.filtered.length)}
        </span>
      ) : null}
      <StateFilter type={type} items={l.live} active={l.stateKey} onFilter={l.filterState} />
      {l.servers.length > 1 ? (
        <PillSelect
          label={t('parts.server')}
          value={l.server ?? ANY}
          options={[{ value: ANY, label: t('parts.anyServer') }, ...l.servers]}
          onChange={(v) => l.filterServer(v === ANY ? null : v)}
        />
      ) : null}
      {l.tags.length > 1 ? (
        <TagFilter items={[]} value={l.tags} onChange={l.filterTags} />
      ) : l.usedTags.length ? (
        <PillSelect
          label={t('parts.tags')}
          value={l.tags[0] ?? ANY}
          options={[{ value: ANY, label: t('parts.anyTag') }, ...l.usedTags.map((it) => ({ value: it.id, label: it.name }))]}
          onChange={(v) => l.filterTags(v === ANY ? [] : [v])}
        />
      ) : null}
      {l.templateCount ? (
        <Toggle
          variant="outline"
          size="sm"
          pressed={l.templates}
          onPressedChange={() => setQuery({ templates: l.templates ? null : '1', page: null })}
        >
          {t('fleet.templates')}
          <span className="text-muted-foreground tabular-nums">{l.templateCount}</span>
        </Toggle>
      ) : null}
      <span className="ms-auto flex items-center justify-end gap-2 @max-[428px]/list:w-full">
        {l.view === 'list' && shown.length ? (
          <span className="me-auto hidden ps-4 @max-[428px]/list:flex">
            <Checkbox
              aria-label={t('fleet.selectAllShown', { sortedCount: shown.length })}
              checked={pagePicked === shown.length}
              indeterminate={pagePicked > 0 && pagePicked < shown.length}
              onCheckedChange={(on) => {
                const next = new Set(sel.picked);
                for (const r of shown)
                  if (on) next.add(r.id);
                  else next.delete(r.id);
                sel.set([...next]);
              }}
            />
          </span>
        ) : null}
        <span
          className={cn(
            'flex min-w-0 items-center gap-2 @max-[428px]/list:[&_[role=combobox]]:min-w-0',
            l.view === 'list' && '@min-[428px]/list:hidden',
          )}
        >
          <PillSelect
            label={t('fleet.sortBy')}
            value={l.sort}
            options={SORTS.map((s) => ({ value: s.value, label: s.label() }))}
            onChange={(v) => l.sortBy(v as SortKey)}
          />
          <Toggle
            variant="outline"
            size="sm"
            pressed={desc}
            onPressedChange={l.flip}
            aria-label={desc ? t('fleet.sortedInReverseTurnBack') : t('fleet.turnTheOrderRound')}
            title={desc ? t('fleet.sortedInReverseTurnBack') : t('fleet.turnTheOrderRound')}
          >
            <SwapVerticalIcon aria-hidden="true" />
          </Toggle>
        </span>
        <ToggleGroup
          aria-label={t('fleet.arrangement')}
          value={[l.view]}
          onValueChange={(v) => v.length && l.arrange(v[v.length - 1] as View)}
          size="sm"
        >
          <ToggleGroupItem value="list" aria-label={t('fleet.rows')} title={t('fleet.rows')}>
            <ListIcon aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="grid" aria-label={t('fleet.cards')} title={t('fleet.cards')}>
            <GridIcon aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      </span>
    </div>
  );
}

/**
 * The rows: Etro's DataTable in its card, the bulk bar at its foot. After the name and the state: the type's own
 * columns (an app's last deploy after the tags), the tags (when a row on the page has some), and when it last changed
 * (for a type with no time of its own). The table always fits its card: the columns after the name and the state go as
 * it narrows, least useful first (Changed, then Tags, then the type's own from its last), and come back as it widens.
 */
function ListRows({ l }: { l: ListModel }) {
  const { type, cols, sel, sort, desc, shown } = l;
  const tagged = shown.some((r) => r.tags.length > 0);
  const sortHeader = (k: SortKey) => SORTS.find((s) => s.value === k)!.label();
  const columns = useMemo<DataTableColumn<ListItem>[]>(() => {
    const rowCols = cols.filter((c) => c.only !== 'card');
    const own = (c: Col, id: string) => ({
      id,
      label: c.label,
      px: c.px,
      num: c.num,
      bare: c.bare,
      cell: (r: ListItem, l: ListModel) => c.cell(r, l.data),
    });
    const extra: {
      id: string;
      label: string;
      px: number;
      num?: boolean;
      bare?: boolean;
      sort?: SortKey;
      cell: (r: ListItem, l: ListModel) => ReactNode;
    }[] = [
      ...rowCols.filter((c) => !c.tail).map((c, i) => own(c, `c${i}`)),
      ...(tagged
        ? [
            {
              id: 'tags',
              label: t('parts.tags'),
              px: 160,
              cell: (r: ListItem, l: ListModel) => <TagChips ids={r.tags} onPick={l.addTag} />,
            },
          ]
        : []),
      ...rowCols.filter((c) => c.tail).map((c, i) => own(c, `c${100 + i}`)),
      ...(rowCols.some((c) => c.tail)
        ? []
        : [
            {
              id: 'changed',
              label: t('fleet.changed'),
              px: 110,
              num: true,
              sort: 'updated' as SortKey,
              cell: (r: ListItem) => <span className="text-muted-foreground">{ago(r.updated_at)}</span>,
            },
          ]),
    ];
    // the order they go in as the table narrows, and the width each needs to stay
    const goes = [
      ...extra.filter((e) => e.id === 'changed' || e.id === 'tags'),
      ...extra.filter((e) => e.id !== 'changed' && e.id !== 'tags').reverse(),
    ];
    const below = new Map(goes.map((e, k) => [e.id, BASE_PX + goes.slice(k).reduce((n, x) => n + x.px, 0)]));
    return [
      {
        id: 'name',
        header: sortHeader('name'),
        accessorFn: (r) => r.name,
        sortFn: (a, b) => byName(a.original, b.original),
        enableHiding: false,
        meta: { label: sortHeader('name') },
        cell: nameCell,
      },
      {
        id: 'state',
        header: sortHeader('state'),
        accessorFn: (r) => r.state,
        sortFn: (a, b) => byState(a.original, b.original),
        cell: ({ row }) => <StateMark state={row.original.state} type={type} />,
      },
      ...extra.map((e): DataTableColumn<ListItem> => ({
        id: e.id,
        header: e.label,
        enableSorting: !!e.sort,
        ...(e.sort ? { accessorFn: (r: ListItem) => r.updated_at, sortFn: (a, b) => byUpdated(a.original, b.original) } : {}),
        // a bare column has no name beside it when rows stack: it rides at the end of the card's first line
        meta: { align: e.num ? 'right' : undefined, hideBelow: below.get(e.id), ...(e.bare ? { label: '' } : {}) },
        cell: cells.cell(e.cell),
      })),
      {
        id: 'more',
        header: '',
        enableSorting: false,
        enableHiding: false,
        meta: { align: 'right' },
        cell: menuCell,
      },
    ];
  }, [cols, type, tagged, t('fleet.name')]);
  const sorting = useMemo<SortingState>(() => [{ id: sort === 'updated' ? 'changed' : sort, desc }], [sort, desc]);
  const onSortingChange = (next: SortingState) => {
    const id = next[0]?.id ?? (sort === 'updated' ? 'changed' : sort);
    l.headSort(id === 'changed' ? 'updated' : (id as SortKey));
  };
  /** a row opens its page from anywhere on it but its box, its links and its menu */
  const openRow = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (e.button !== 0 || el.closest('a, button, input, label, [role="checkbox"], [role="menuitem"], [data-slot="checkbox"]')) return;
    const tr = el.closest<HTMLElement>('tr[data-row-id]');
    if (!tr || window.getSelection()?.toString()) return;
    const href = `/${SLUG[type]}/${tr.dataset.rowId}`;
    if (e.metaKey || e.ctrlKey) return void window.open(href, '_blank', 'noopener');
    go(href, { from: tr });
  };
  return (
    // stacked on a phone (the table's own container under BASE_PX), a value with nothing in it (a row with no tags)
    // draws no line of its own: its name beside nothing would only add an empty line to the card
    <div onClick={openRow} className="[&_tbody_tr[data-row-id]]:cursor-pointer @max-[428px]:[&_td[data-label]:empty]:hidden!">
      <cells.Provider value={l}>
        <ScrollCue>
          <DataTable<ListItem>
            caption={l.w.plural()}
            stackBelow={BASE_PX}
            columns={columns}
            data={shown}
            getRowId={(r) => r.id}
            getRowLabel={(r) => r.name}
            selectable
            rowSelection={sel.rowSelection}
            onRowSelectionChange={sel.onRowSelectionChange}
            sorting={sorting}
            onSortingChange={onSortingChange}
            rowStatus={l.rowStatus}
            pageSize={PAGE_SIZE}
            search={false}
            columnsMenu={false}
            noun={[kindWord(type), kindWords(type)]}
            // the pages and the count are the list's own (ListFoot, and the bar at rest), across every page
            className="[&>[data-slot=data-table-footer]]:hidden [&>[data-slot=data-table-stack-sort]]:hidden!"
            foot={
              <BulkBar
                sel={sel}
                items={l.picked}
                idOf={(r) => r.id}
                nameOf={(r) => r.name}
                actions={l.bulkActions}
                noun={[kindWord(type), kindWords(type)]}
                rest={l.footWords}
                onRow={l.onRow}
              />
            }
          />
        </ScrollCue>
      </cells.Provider>
    </div>
  );
}

/** The cards: each the type's tile, its name and state, what it is, its pictures and facts, its tags and when it changed. */
function ListCards({ l }: { l: ListModel }) {
  const { type } = l;
  return (
    <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(18rem,100%),1fr))]" data-cards="">
      {l.shown.map((r) => (
        <Card key={r.id} interactive data-morph-key={r.id} className="min-w-0 gap-3 p-4" render={<A href={`/${SLUG[type]}/${r.id}`} />}>
          <div className="flex min-w-0 items-center gap-3">
            <TypeTile type={type} size="md" />
            <span className="min-w-0 flex-1 truncate text-title font-medium text-foreground">{r.name}</span>
            <StateMark state={r.state} type={type} />
          </div>
          {r.description ? <p className="line-clamp-2 text-ui text-muted-foreground">{seeded(r.description)}</p> : null}
          <CardBody r={r} d={l.data} cols={l.cols} />
          <div className="mt-auto flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-meta text-muted-foreground">
            <TagChips ids={r.tags} onPick={l.addTag} />
            <span className="ms-auto tabular-nums">{footOf(type, r)}</span>
          </div>
        </Card>
      ))}
    </div>
  );
}

/** Under the list: every row on this page chosen and more pages: the way to choose every one the filters leave; the
 * count (cards; rows say it in the table's foot); the pages. */
function ListFoot({ l }: { l: ListModel }) {
  const { pages, sel, shown } = l;
  const pageChosen = l.view === 'list' && pages > 1 && shown.every((r) => sel.has(r.id)) && !sel.all;
  if (!shown.length || (pages <= 1 && l.view !== 'grid')) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-ui text-muted-foreground">
      <span className="flex items-center gap-2 tabular-nums">
        {l.view === 'grid' ? l.footWords : null}
        {pageChosen ? (
          <Button variant="link" size="sm" onClick={() => sel.setAll(true)}>
            {t('fleet.selectAllShown', { sortedCount: l.sorted.length })}
          </Button>
        ) : null}
      </span>
      {pages > 1 ? <Pager page={l.page} pages={pages} label={t('fleet.pluralPages', { plural: l.w.plural() })} onPage={l.toPage} /> : null}
    </div>
  );
}

/** Nothing matches what is chosen: says what, and shows every one again. */
function ListNothing({ l }: { l: ListModel }) {
  return (
    <p
      className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-10 text-center text-ui text-muted-foreground"
      data-nothing=""
    >
      {t('fleet.nothingMatchesFilters', {
        q: l.q || 'none',
        tags: l.tags.length,
        state: l.stateKey ? ((FILTERS[l.type] ?? []).find((f) => f.key === l.stateKey)?.label ?? 'none') : 'none',
      })}
      <Button variant="link" size="sm" onClick={l.showAll}>
        {t('fleet.showAll')}
      </Button>
    </p>
  );
}

/** What the list's actions open: Add tags… (the bulk bar waits on it), New (a type with no guided flow), the rows'
 * shared More dialogs (drawn here while the shell has none of its own), and Stop's and Destroy's question. */
function ListDialogs({ l }: { l: ListModel }) {
  const { Asking } = l;
  return (
    <>
      <Dialog open={!!l.tagging} onOpenChange={(o) => !o && l.closeTagging(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('fleet.addTagsToPickedcountOne', { pickedCount: l.picked.length, type: l.type })}</DialogTitle>
          </DialogHeader>
          <TagPicker value={l.addTags} onChange={l.setAddTags} label={t('fleet.tagsToAdd')} create />
          <DialogFooter>
            <Button variant="ghost" onClick={() => l.closeTagging(null)}>
              {t('fleet.cancel')}
            </Button>
            <Button disabled={!l.addTags.length} onClick={() => l.closeTagging(l.addTags)}>
              {t('fleet.addTags2')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <NewResource type={l.type} open={l.creating} onClose={() => l.setCreating(false)} />
      <ResourceMenuHost />
      <Asking />
    </>
  );
}

/**
 * A list page's tabs (Workflows | Schedules): `items` under the header, the list on the first, `other` in its place on
 * any other (the header stays), with `actions` in place of the list's own while `other` shows.
 */
interface ListTabs {
  items: PageHeaderTab[];
  tab: string;
  onTabChange: (id: string) => void;
  other?: ReactNode;
  actions?: ReactNode;
}

export function ResourceList({ type, tabs }: { type: ResourceType; tabs?: ListTabs }) {
  const l = useResourceList(type);
  const { w, has } = l;
  const elsewhere = !!tabs && tabs.tab !== tabs.items[0]?.id;
  return (
    <Page kind="list">
      <div data-list-type={type}>
        <ListHeader
          title={w.plural()}
          // an empty list's start says what the type is and how to begin: the header does not say it again
          description={has ? w.line() : undefined}
          actions={elsewhere ? tabs.actions : <ListActions l={l} />}
          tabs={tabs?.items}
          tab={tabs?.tab}
          onTabChange={tabs?.onTabChange}
        />
      </div>
      {elsewhere ? <TabBody tab={tabs.tab}>{tabs.other}</TabBody> : <ListBody l={l} />}
      <ListDialogs l={l} />
    </Page>
  );
}

/** the list itself: what failed to read, the rows or the start, then what is around them */
function ListBody({ l }: { l: ReturnType<typeof useResourceList> }) {
  const { type, w, has, all, live, data } = l;
  return (
    <>
      <div className="grid gap-5 px-5 pt-5">
        {/* a read that failed: the rows stay, the note says how old they are and offers to read again */}
        <StaleNote
          what={w.plural()}
          at={store.listsStale() ?? (type === 'App' || type === 'Server' ? data.load.stale : null)}
          onRetry={() => {
            void store.refreshAll();
            data.load.retry();
          }}
        />
        {has && type === 'Sandbox' ? (
          // sandboxes: the list (and what its runs come to) beside what the running ones use, where they can run and
          // their latest runs; below 1600 px the table keeps the width, and those sit under it two by two
          <div className="grid min-w-0 items-start gap-5 min-[1600px]:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
            <div className="grid min-w-0 gap-5">
              <ListTable l={l} />
              {all.length > 0 ? (
                <div data-page-part="2">
                  <ListFigures type={type} items={live} data={data} />
                </div>
              ) : null}
            </div>
            <div className="grid min-w-0 content-start items-start gap-5 min-[900px]:max-[1599px]:grid-cols-2" data-page-part="2">
              <SandboxSide items={live} data={data} />
            </div>
          </div>
        ) : has ? (
          <ListTable l={l} />
        ) : type === 'Sandbox' ? (
          <SandboxStart mayCreate={l.mayCreate} data={data} />
        ) : (
          <ListStart type={type} mayCreate={l.mayCreate} onNew={(from) => l.newFlow(from)} />
        )}
        {all.length > 0 && type !== 'Sandbox' ? (
          <div className="grid gap-5" data-page-part="2">
            <ListFigures type={type} items={live} data={data} />
            {type === 'Server' ? <FleetAround servers={live} /> : <ListBelow type={type} items={live} data={data} />}
          </div>
        ) : null}
      </div>
    </>
  );
}

/** the list's bar, its rows or cards (or what matches nothing), and its foot */
function ListTable({ l }: { l: ListModel }) {
  return (
    <div
      ref={l.top}
      className="@container/list grid min-w-0 scroll-mt-4 grid-cols-[minmax(0,1fr)] gap-3"
      data-view={l.view}
      data-page-part="1"
    >
      <ListToolbar l={l} />
      {l.shown.length ? (
        l.view === 'list' ? (
          <ListRows l={l} />
        ) : (
          <ListCards l={l} />
        )
      ) : l.filtered.length === 0 && l.filtering ? (
        <ListNothing l={l} />
      ) : null}
      <ListFoot l={l} />
    </div>
  );
}

/** a row's name cell: the type's tile, the name as the link to its page, where it comes from under it. It marks its
 * row as the thing (`data-morph-key`), so the row grows into the page's header. */
function NameCell({ type, r, sel }: { type: ResourceType; r: ListItem; sel: ReturnType<typeof useSelection> }) {
  const sub = subOf(type, r);
  return (
    <span
      ref={(el) => {
        el?.closest('tr')?.setAttribute('data-morph-key', r.id);
      }}
      className="flex min-w-0 items-center gap-3 py-0.5"
    >
      <TypeTile type={type} />
      <span className="grid min-w-0">
        <A
          href={`/${SLUG[type]}/${r.id}`}
          className="truncate font-medium text-foreground outline-none hover:underline focus-visible:focus-ring max-sm:whitespace-normal max-sm:wrap-anywhere"
          onClick={(e) => {
            // the row's own press opens it, from the row (its morph)
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go(`/${SLUG[type]}/${r.id}`, { from: e.currentTarget.closest('tr') });
          }}
          onKeyDown={(e) => {
            // Space picks the focused row (Enter still opens it)
            if (e.key !== ' ') return;
            e.preventDefault();
            sel.toggle(r.id, !sel.has(r.id));
          }}
        >
          {r.name}
        </A>
        <span className={cn('truncate text-meta text-muted-foreground', sub.mono && 'font-mono')}>
          {/* a newer agent before the address: a narrow row cuts the address, never this */}
          {type === 'Server' && r.info.version_newer ? (
            <span
              className="text-warning-text"
              title={t('fleet.agentVersionNewerIsOut', {
                version_newer: r.info.version_newer,
                version: r.info.version ?? t('fleet.anOlderVersion'),
              })}
            >
              {t('fleet.agentVersionNewerOut', { version_newer: r.info.version_newer })}{' '}
            </span>
          ) : null}
          {sub.text}
        </span>
      </span>
    </span>
  );
}
