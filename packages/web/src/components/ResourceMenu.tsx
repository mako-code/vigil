/**
 * One More menu for every resource page: Rename, Copy, Tags and description, Export as YAML, Delete. Only what the person
 * may do is offered: Manage (from the Get<Type> record's `permission`) renames, tags and deletes; Copy needs Core to let
 * them make the type (`/auth/me` may_create) and attach where the original runs; Export needs only View (they have the
 * page). A page's own items come first, each saying what it needs (`need: 'Operate' | 'Manage'`): left out for someone
 * who holds less. A page's destructive items (`danger: true`, Destroy containers) are set apart at the end, before
 * Delete, which is last. An item unavailable just now (`disabled` with `why`) says why in
 * its row. The More button is not drawn when nothing is left (who may act hides, never disables).
 *
 *   <ResourceMoreButton type="App" resource={r.full} items={own} deleteBody={t('…')} />   in a header's actions
 *   <MoreButton size="icon" items={items} />           a More of a page without a resource record (a container, a user)
 *   resourceMenuItems(type, record, own, { omit })     the same items as data (a list row's menu): draw them with
 *                                                      <MenuEntries items={…} /> inside Etro's DropdownMenuContent
 *   <ResourceTitle type="App" resource={r.full} fallback={r.item?.name} />   the title renames in place (Manage)
 *
 * The dialogs live in <ResourceMenuHost />: one is drawn wherever it is mounted (the shell, or the first More button
 * when the shell has none), so a copy or a delete keeps its dialog while the page hands over to the copy or the list.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/etro/ui/alert-dialog';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/etro/ui/sheet';
import { Switch } from '@/etro/ui/switch';
import { Textarea } from '@/etro/ui/textarea';
import { toast } from '@/etro/ui/toast';
import {
  CheckIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  MoreVerticalIcon,
  PencilIcon,
  PinIcon,
  TagIcon,
  TrashIcon,
  UnpinIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, resourceParams, write, ApiError } from '../lib/api';
import { mayCreate, store, useList } from '../lib/store';
import { levelHolds } from '../lib/access';
import { mayAttach } from '../lib/destinations';
import { pins, setPinned } from '../lib/pins';
import { deletedHere } from '../lib/resource';
import { go } from '../lib/router';
import { listHref, SLUG } from '../lib/paths';
import { signal, useValue } from '../lib/signal';
import type { Icon } from '../lib/icons';
import { LazyCodeEditor } from './LazyCodeEditor';
import { TagPicker, refreshTags } from './TagPicker';
import { TextField } from './ConfigForm';
import { useWork } from './use-work';
import { Why } from './why';
import { t } from '../i18n';

export type ResourceMenuItem = 'rename' | 'copy' | 'meta' | 'export' | 'delete';

/** An item of a More menu: a separator, or words with an icon and what a press does. */
export interface MenuItem {
  label: string;
  icon?: Icon;
  onSelect?: () => void;
  danger?: boolean;
  separator?: boolean;
  disabled?: boolean;
  /** why it is disabled now (its title) */
  why?: string;
  /** quiet words after the label */
  hint?: string;
}

/** A page's own item: what it needs on the resource, a level and a specific (left out for someone who holds less). */
export type OwnItem = MenuItem & { need?: 'Operate' | 'Manage'; specific?: 'Terminal' | 'Logs' | 'Inspect' };

/** What the menu needs of a resource: a Get<Type> record (it carries `permission`). */
export interface MenuResource {
  id: string;
  name: string;
  description?: string;
  tags?: string[];
  template?: boolean;
  permission?: { level: string; specific?: string[] };
}

/** What a delete takes with it, in each type's own terms (Core's delete hooks). */
const DELETE_WORDS: Record<ResourceType, () => string> = {
  Server: () => t('parts.vigilStopsWatchingThisHost'),
  Swarm: () => t('parts.vigilForgetsThisSwarmIts'),
  App: () => t('parts.itsContainersAreTakenDown'),
  Build: () => t('parts.theBuildGoesItsImages'),
  Workflow: () => t('parts.itsRunsStayInThe'),
  Blueprint: () => t('parts.theResourcesItMadeStay'),
  NotificationChannel: () => t('parts.alertsStopGoingToWhere'),
  Sandbox: () => t('parts.itsMicrovmIsRemovedWith'),
};

const may = {
  write: (r: MenuResource) => r.permission?.level === 'Manage',
  /** a page's own item: unknown permission (no record yet) leaves it to Core */
  own: (r: MenuResource, i: OwnItem) =>
    (!i.need || !r.permission || levelHolds(r.permission.level, i.need)) &&
    (!i.specific || !r.permission || !!r.permission.specific?.includes(i.specific)),
  /**
   * a copy keeps where the original runs, and Core asks Attach there of whoever makes it: offered only when the person
   * may make the type and attach to its server or swarm (hidden, not disabled, as the rest)
   */
  copy: (type: ResourceType, r: MenuResource) => {
    if (!mayCreate(type)) return false;
    const info = (store.find(type, r.id)?.info ?? {}) as { server_id?: string; swarm_id?: string };
    // a swarm's app names its swarm (its server is the manager it runs on now); anything else its server
    const where = info.swarm_id || info.server_id;
    return !where || mayAttach(store.find(info.swarm_id ? 'Swarm' : 'Server', where));
  },
};

const words = (e: unknown) => (e instanceof ApiError ? e.message : String((e as Error)?.message ?? e));

// ---------------------------------------------------------------- what is open now (one at a time, app-wide)
interface Ask {
  kind: ResourceMenuItem;
  type: ResourceType;
  r: MenuResource;
  /** what the delete takes with it, when the type's own words are not right for this one */
  body?: string;
}
const asking = signal<Ask | null>(null);
const openKind = signal<ResourceMenuItem | null>(null);
// on the next frame: the menu's own click and its closing are over before a dialog arrives
const show = (a: Ask) =>
  requestAnimationFrame(() => {
    asking.set(a);
    openKind.set(a.kind);
  });
const close = () => openKind.set(null);
/** close only if that one is still the open one (a late close never shuts the next dialog) */
const closeIf = (k: ResourceMenuItem) => {
  if (openKind() === k) close();
};

/** a menu's separators only between items: none leading, trailing or two together (what they parted may be gone) */
function tidy(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const i of items) {
    if (i.separator && (!out.length || out[out.length - 1]!.separator)) continue;
    out.push(i);
  }
  while (out.length && out[out.length - 1]!.separator) out.pop();
  return out;
}

interface ResourceMenuOptions {
  /** leave these out (the page keeps its own) */
  omit?: ResourceMenuItem[];
  /** the delete's words for this resource, instead of its type's */
  deleteBody?: string;
}

/** The page's own items (those the person may do), then the shared ones, with a line between. */
export function resourceMenuItems(
  type: ResourceType,
  r: MenuResource | undefined,
  ownAll: OwnItem[] = [],
  o: ResourceMenuOptions = {},
): MenuItem[] {
  const strip = (xs: OwnItem[]) => xs.map(({ need: _n, specific: _s, ...i }) => i as MenuItem);
  // a page's destructive items (`danger`) are set apart at the end, with Delete last
  const sep: MenuItem = { label: '', separator: true };
  const ownSafe = (xs: OwnItem[]) => strip(xs.filter((i) => i.separator || !i.danger));
  const ownDanger = (xs: OwnItem[]) => strip(xs.filter((i) => !i.separator && i.danger));
  if (!r) return tidy([...ownSafe(ownAll), sep, ...ownDanger(ownAll)]);
  const allowed = ownAll.filter((i) => may.own(r, i));
  const own = tidy(ownSafe(allowed));
  const omit = new Set(o.omit ?? []);
  const a = (kind: ResourceMenuItem) => () => show({ kind, type, r, body: o.deleteBody });
  const pinned = pins().some((x) => x.type === type && x.id === r.id);
  const mine: MenuItem[] = [
    {
      label: pinned ? t('shell.unpinFromSearch') : t('shell.pinToSearch'),
      icon: pinned ? UnpinIcon : PinIcon,
      onSelect: () => {
        if (!setPinned(type, r.id, !pinned)) return void toast.error(t('shell.pinFailed'));
        toast.success(pinned ? t('shell.unpinnedName', { name: r.name }) : t('shell.pinnedName', { name: r.name }));
      },
    },
  ];
  if (!omit.has('rename') && may.write(r)) mine.push({ label: t('parts.rename'), icon: PencilIcon, onSelect: a('rename') });
  if (!omit.has('copy') && may.copy(type, r)) mine.push({ label: t('parts.copyOne', { type }), icon: CopyIcon, onSelect: a('copy') });
  if (!omit.has('meta') && may.write(r)) mine.push({ label: t('parts.tagsAndDescription'), icon: TagIcon, onSelect: a('meta') });
  if (!omit.has('export')) mine.push({ label: t('parts.exportAsYaml'), icon: CodeIcon, onSelect: a('export') });
  const del: MenuItem[] = [
    sep,
    ...ownDanger(allowed),
    ...(!omit.has('delete') && may.write(r)
      ? [{ label: t('parts.deleteOne', { type }), icon: TrashIcon, danger: true, onSelect: a('delete') }]
      : []),
  ];
  const out = [...own];
  if (own.length && mine.length) out.push(sep);
  return tidy([...out, ...mine, ...del]);
}

/** A menu's items as Etro's rows, inside a DropdownMenuContent. */
export function MenuEntries({ items }: { items: MenuItem[] }) {
  return (
    <>
      {tidy(items).map((i, n) =>
        i.separator ? (
          <DropdownMenuSeparator key={`s${n}`} />
        ) : (
          <DropdownMenuItem
            key={`${n}:${i.label}`}
            variant={i.danger ? 'destructive' : 'default'}
            disabled={i.disabled}
            title={i.disabled ? i.why : undefined}
            onClick={() => i.onSelect?.()}
          >
            {i.icon ? <i.icon aria-hidden="true" /> : null}
            <span className="min-w-0 flex-1 wrap-anywhere whitespace-normal">{i.label}</span>
            {/* unavailable just now: why, in the row itself (a menu row is reached by keyboard, so its words are) */}
            {i.disabled && i.why ? (
              <span className="ms-auto text-meta text-muted-foreground">{i.why}</span>
            ) : i.hint ? (
              <span className="ms-auto text-meta text-muted-foreground">{i.hint}</span>
            ) : null}
          </DropdownMenuItem>
        ),
      )}
    </>
  );
}

/**
 * A header's More button (⋮) for a page without a resource record of its own (a container, a user): its items, only
 * those the person may do (the page leaves the rest out), separators tidied; not drawn when none is left.
 */
export function MoreButton(p: {
  items: MenuItem[];
  label?: string;
  /** `icon` in a page header, the height of its other buttons (Etro's default, the split button's); `icon-sm` in a row */
  size?: 'icon' | 'icon-sm';
}) {
  const items = tidy(p.items);
  if (!items.length) return null;
  const label = p.label ?? t('parts.more2');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size={p.size ?? 'icon-sm'} aria-label={label} title={label} />}>
        <MoreVerticalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <MenuEntries items={items} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The page header's More button: the page's own items (`items`, each with what it `need`s), then the shared ones.
 * Drawn only when the menu holds something the person may do.
 */
export function ResourceMoreButton(p: {
  type: ResourceType;
  resource: MenuResource | undefined;
  items?: OwnItem[];
  omit?: ResourceMenuItem[];
  deleteBody?: string;
}) {
  // read here so the menu follows what Core lets the person make, and where they may attach
  useValue(store.user);
  useValue(store.lists);
  useValue(pins);
  if (!p.resource) return null;
  return (
    <>
      {/* a header's More: as tall as the header's buttons */}
      <MoreButton size="icon" items={resourceMenuItems(p.type, p.resource, p.items ?? [], { omit: p.omit, deleteBody: p.deleteBody })} />
      <ResourceMenuHost />
    </>
  );
}

// ---------------------------------------------------------------- the calls
async function rename(type: ResourceType, r: MenuResource, name: string) {
  const next = await write(`Rename${type}`, { ...resourceParams(type, r.id), name: name.trim() });
  await store.refreshType(type);
  return next;
}

/** The title renames in place for those who may (Manage); plain words for everyone else. */
export function ResourceTitle(p: { type: ResourceType; resource: MenuResource | undefined; fallback?: string }) {
  const list = useList(p.type);
  const r = p.resource;
  // the typed name stays on the title until Core's record changes (to it, or to anything newer) or the rename fails,
  // so it never flicks back to the old name and never hides a later one
  const [pending, setPending] = useState<{ name: string; before: string } | null>(null);
  if (pending && r && r.name !== pending.before) setPending(null);
  const [editing, setEditing] = useState<string | null>(null);
  const name = pending?.name ?? r?.name ?? p.fallback ?? ' ';
  if (!r || !may.write(r)) return <>{name}</>;
  const taken = (v: string) => list.some((x) => x.id !== r.id && x.name === v.trim());
  const why =
    editing === null
      ? undefined
      : !editing.trim()
        ? t('parts.aNameIsNeeded')
        : taken(editing)
          ? t('parts.aOneNamedNameExists', { type: p.type, name: editing.trim() })
          : undefined;
  const commit = () => {
    if (editing === null) return;
    const next = editing.trim();
    if (why) return;
    setEditing(null);
    if (next === r.name) return;
    setPending({ name: next, before: r.name });
    rename(p.type, r, next).then(
      (n) => {
        // Core may tidy the name: say what it kept (the record brings it to the title)
        if (n.name !== next) toast(t('parts.renamedToName', { name: n.name }), { description: t('parts.coreKeepsNamesToLetters') });
      },
      (e) => {
        setPending(null);
        toast.error(t('parts.couldNotRenameName', { name: r.name }), { description: words(e) });
      },
    );
  };
  if (editing !== null)
    return (
      <span className="inline-grid max-w-full min-w-0 grid-cols-1">
        <input
          autoFocus
          aria-label={t('parts.renameOne', { type: p.type })}
          aria-invalid={!!why || undefined}
          title={why}
          value={editing}
          size={Math.max(4, editing.length + 1)}
          spellCheck={false}
          onChange={(e) => setEditing(e.currentTarget.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => (why ? setEditing(null) : commit())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setEditing(null);
            }
          }}
          className={cn(
            'min-w-0 rounded-md border bg-card px-1.5 font-[inherit] text-[length:inherit] leading-[inherit] tracking-[inherit] text-foreground outline-none',
            why ? 'border-destructive' : 'border-mark',
          )}
        />
        {why ? (
          <span role="alert" className="text-meta font-normal tracking-normal text-destructive-text">
            {why}
          </span>
        ) : null}
      </span>
    );
  return (
    <button
      type="button"
      title={t('parts.renameOne', { type: p.type })}
      onClick={() => setEditing(name)}
      className="group/title relative inline-flex max-w-full min-w-0 cursor-text items-center rounded-md text-left outline-none hover:bg-accent focus-visible:focus-ring"
    >
      <span className="min-w-0 wrap-anywhere hyphens-none">{name}</span>
      {/* out of the flow, as Etro's inline edit draws its pencil: hidden, it takes no room from the state beside the name */}
      <PencilIcon
        aria-hidden="true"
        className="pointer-events-none absolute start-full top-1/2 ms-1 size-3.5 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity duration-(--etro-dur-fade) group-hover/title:opacity-100 group-focus-visible/title:opacity-100"
      />
    </button>
  );
}

// ---------------------------------------------------------------- the host

/** the hosts mounted now: the first one draws the dialogs (the shell's, else the first More button's) */
const hosts = signal<object[]>([]);

/** The menu's dialogs. Mount it once in the shell; a More button mounts one too, which draws only while no other does. */
export function ResourceMenuHost() {
  const me = useMemo(() => ({}), []);
  useEffect(() => {
    hosts.set((xs) => [...xs, me]);
    return () => hosts.set((xs) => xs.filter((x) => x !== me));
  }, [me]);
  const first = useSyncExternalStore(hosts.subscribe, () => hosts()[0]);
  if (first !== me) return null;
  return <Dialogs />;
}

function Dialogs() {
  const a = useValue(asking);
  const kind = useValue(openKind);
  return (
    <>
      <NameDialog a={a} open={kind === 'rename'} mode="rename" />
      <NameDialog a={a} open={kind === 'copy'} mode="copy" />
      <MetaDialog a={a} open={kind === 'meta'} />
      <ExportSheet a={a} open={kind === 'export'} />
      <DeleteDialog a={a} open={kind === 'delete'} />
    </>
  );
}

function DeleteDialog({ a, open }: { a: Ask | null; open: boolean }) {
  const remove = () => {
    const x = a;
    close();
    if (!x) return;
    deletedHere.add(x.r.id);
    write(`Delete${x.type}`, resourceParams(x.type, x.r.id)).then(
      async () => {
        go(listHref(x.type), { force: true });
        toast(t('parts.deletedName', { name: x.r.name }));
        await store.refreshType(x.type);
      },
      (e) => {
        deletedHere.delete(x.r.id);
        toast.error(t('parts.couldNotDeleteName', { name: x.r.name }), { description: words(e) });
      },
    );
  };
  // neither button has the focus as it opens: the dialog does
  const popup = useRef<HTMLDivElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && closeIf('delete')}>
      <AlertDialogContent ref={popup} tabIndex={-1} initialFocus={() => popup.current ?? true}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('parts.deleteName', { name: a?.r.name ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>{a ? (a.body ?? DELETE_WORDS[a.type]()) : ''}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => closeIf('delete')}>{t('forms.keepName', { name: a?.r.name ?? '' })}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={remove}>
            {t('parts.deleteOne2', { type: a?.type ?? '' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Rename and Copy: a name, checked against the type's names as it is typed; Enter goes. */
function NameDialog({ a, open, mode }: { a: Ask | null; open: boolean; mode: 'rename' | 'copy' }) {
  const list = useValue(store.lists);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const work = useWork();
  // a fresh draft each time it opens (a copy's name is the first free "<name>-copy")
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current && a) {
      if (mode === 'rename') setName(a.r.name);
      else {
        const base = `${a.r.name}-copy`;
        let n = base;
        for (let i = 2; store.lists()[a.type].some((x) => x.name === n); i++) n = `${base}-${i}`;
        setName(n);
      }
      setErr('');
    }
    wasOpen.current = open;
  }, [open, a, mode]);
  const taken = !!a && list[a.type].some((x) => (mode === 'copy' || x.id !== a.r.id) && x.name === name.trim());
  const submit = async () => {
    const x = a;
    if (!x || !name.trim() || taken || work.working) return;
    if (mode === 'rename' && name.trim() === x.r.name) return closeIf('rename');
    const r = await work.run(async () =>
      mode === 'rename'
        ? rename(x.type, x.r, name)
        : write(`Copy${x.type}`, { ...resourceParams(x.type, x.r.id), name: name.trim() }).then(async (c) => {
            await store.refreshType(x.type);
            return c;
          }),
    );
    if (!r.ok) return setErr(words(r.error));
    if (mode === 'rename') setTimeout(() => closeIf('rename'), 350);
    else {
      closeIf('copy');
      go(`/${SLUG[x.type]}/${r.value.id}`);
    }
  };
  const message = taken ? t('parts.aOneNamedNameExists', { type: a?.type ?? '', name: name.trim() }) : err;
  const working = work.working ? (mode === 'rename' ? t('work.renaming') : t('work.copying')) : undefined;
  const done = work.status === 'done' ? (mode === 'rename' ? t('parts.renamed') : t('parts.copied')) : undefined;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && closeIf(mode)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {mode === 'rename' ? t('parts.renameName', { name: a?.r.name ?? '' }) : t('parts.copyName', { name: a?.r.name ?? '' })}
          </DialogTitle>
          {mode === 'copy' ? <DialogDescription>{t('parts.theCopyStartsWithThe')}</DialogDescription> : null}
        </DialogHeader>
        <label className="grid gap-1.5">
          <span className="text-ui font-medium">{mode === 'rename' ? t('parts.name') : t('parts.nameOfTheCopy')}</span>
          <TextField
            value={name}
            onInput={(v) => {
              setName(v);
              setErr('');
            }}
            onEnter={() => void submit()}
            mono
            autoFocus
            invalid={!!message}
          />
          {message ? (
            <span role="alert" className="text-meta text-destructive-text">
              {message}
            </span>
          ) : null}
        </label>
        <DialogFooter>
          <Button variant="ghost" onClick={() => closeIf(mode)}>
            {t('parts.cancel')}
          </Button>
          <Why why={!name.trim() ? t('parts.aNameIsNeeded') : taken ? message : undefined}>
            <Button working={work.working} seal={work.seal} onClick={() => void submit()}>
              {working ?? done ?? (mode === 'rename' ? t('parts.rename2') : t('parts.copyOne2', { type: a?.type ?? '' }))}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MetaDialog({ a, open }: { a: Ask | null; open: boolean }) {
  const [desc, setDesc] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [template, setTemplate] = useState(false);
  const work = useWork();
  // as they were when the dialog opened: what is saved is what changed here, never the rest as it was then
  const was = useRef({ desc: '', tags: [] as string[], template: false });
  // what Core has now: the page's record (read again on every change), else the list item
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current && a) {
      void refreshTags().catch(() => {});
      const live = store.lists()[a.type].find((x) => x.id === a.r.id);
      was.current = {
        desc: a.r.description ?? live?.description ?? '',
        tags: [...(a.r.tags ?? live?.tags ?? [])],
        template: !!(a.r.template ?? live?.template),
      };
      setDesc(was.current.desc);
      setTags(was.current.tags);
      setTemplate(was.current.template);
    }
    wasOpen.current = open;
  }, [open, a]);
  const save = async () => {
    const x = a;
    if (!x || work.working) return;
    const r = await work.run(async () => {
      const from = was.current;
      const changes = {
        ...(desc !== from.desc ? { description: desc } : {}),
        ...(tags.join('\n') !== from.tags.join('\n') ? { tags, was_tags: from.tags } : {}),
        ...(template !== from.template ? { template } : {}),
      };
      if (!Object.keys(changes).length) return;
      await write('UpdateResourceDetails', { target: { type: x.type, id: x.r.id }, ...changes });
      await store.refreshType(x.type);
    });
    if (!r.ok) toast.error(t('parts.couldNotSaveName', { name: x.r.name }), { description: words(r.error) });
    else setTimeout(() => closeIf('meta'), 350);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && closeIf('meta')}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('parts.tagsAndDescription2')}</DialogTitle>
          <DialogDescription>{a?.r.name}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5">
          <label className="grid gap-1.5">
            <span className="text-ui font-medium">{t('parts.description')}</span>
            <Textarea
              value={desc}
              onValueChange={(v) => setDesc(String(v))}
              placeholder={t('parts.whatThisOneIsFor', { type: a?.type ?? '' })}
              minRows={2}
              maxRows={6}
              maxLength={600}
            />
          </label>
          <TagPicker label={t('parts.tags')} value={tags} onChange={setTags} />
          <label className="flex items-start justify-between gap-4">
            <span className="grid gap-0.5">
              <span className="text-ui font-medium">{t('parts.template')}</span>
              <span className="text-ui text-muted-foreground">{t('parts.keptOutOfListsAnd', { type: a?.type ?? '' })}</span>
            </span>
            <Switch checked={template} onCheckedChange={setTemplate} />
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => closeIf('meta')}>
            {t('parts.cancel')}
          </Button>
          <Button working={work.working} seal={work.seal} onClick={() => void save()}>
            {work.working ? t('work.saving') : work.status === 'done' ? t('parts.saved') : t('parts.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExportSheet({ a, open }: { a: Ask | null; open: boolean }) {
  const [yaml, setYaml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!open || !a) return;
    const x = a;
    let gone = false;
    setYaml(null);
    setCopied(false);
    read('ExportResources', { targets: [{ type: x.type, id: x.r.id }] }).then(
      (it) => {
        if (!gone) setYaml(it.yaml);
      },
      (e) => {
        if (gone) return;
        closeIf('export');
        toast.error(t('parts.couldNotExportName', { name: x.r.name }), { description: words(e) });
      },
    );
    return () => {
      gone = true;
    };
  }, [open, a]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(yaml ?? '');
      setCopied(true);
    } catch {
      toast.error(t('parts.theClipboardRefusedIt'), { description: t('parts.selectTheTextAndCopy') });
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([yaml ?? ''], { type: 'application/yaml' }));
    const el = document.createElement('a');
    el.href = url;
    el.download = `${a?.r.name ?? 'resource'}.yaml`;
    el.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const title = t('parts.nameAsYaml', { name: a?.r.name ?? '' });
  return (
    <Sheet open={open} onOpenChange={(o) => !o && closeIf('export')}>
      <SheetContent side="right" className="[--sheet-w:min(35rem,calc(100vw-3rem))]">
        <SheetHeader>
          <SheetTitle className="font-sans text-heading">{title}</SheetTitle>
          <SheetDescription>{t('parts.theDeclarationASyncFile')}</SheetDescription>
        </SheetHeader>
        <SheetBody className="min-h-0">
          {yaml !== null ? (
            <LazyCodeEditor value={yaml} lang="yaml" readOnly label={title} minHeight={240} />
          ) : (
            <div aria-busy="true" className="h-60 animate-pulse rounded-md bg-muted reduced:animate-none" />
          )}
        </SheetBody>
        <SheetFooter className="items-center">
          <span className="me-auto text-ui text-muted-foreground tabular-nums">
            {yaml !== null ? t('count.line', { n: yaml.split('\n').length }) : t('parts.reading')}
          </span>
          <Why why={yaml === null ? t('parts.reading') : undefined}>
            <Button variant="outline" onClick={download}>
              <DownloadIcon aria-hidden="true" />
              {t('parts.download')}
            </Button>
          </Why>
          <Why why={yaml === null ? t('parts.reading') : undefined}>
            <Button seal={copied ? 'done' : null} onClick={() => void copy()} aria-live="polite">
              {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
              {copied ? t('parts.copied') : t('parts.copy')}
            </Button>
          </Why>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
