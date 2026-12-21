/**
 * What Settings' pages share: a page is its header, then sections as cards.
 *
 *   <SettingsPage title={t('…')} description={t('…')} actions={…}>     the header, then the sections under it
 *     <ItemTable …/>               a list as a table in a card: an item without a page of its own opens under its row
 *     <LatestChanges match={{ has: ['Tag'] }} title={t('…')} />            what changed here lately
 *   </SettingsPage>
 *   <AdminOnly title={t('…')}>…</AdminOnly>                              a page only admins use
 *   act(() => write('…', {…}), t('…'))                                  a write whose failure is said in a toast
 *
 * An item without a page of its own (an account, a tag, a key, a backup) opens under its row, one at a time, kept in
 * the address as `?item=`; a press on the open row closes it; the arrow keys move along the rows.
 */
import { focusWhenScrollable } from '../../lib/scroll-focus';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { RESOURCE_TYPES, type ResourceType } from '@vigil/shared';
import { Badge } from '@/etro/ui/badge';
import { buttonVariants } from '@/etro/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { toast } from '@/etro/ui/toast';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { AlertCircleIcon, AlertIcon, LockIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, ApiError, ApprovalWaits } from '../../lib/api';
import { asksToSignInAgain } from '../../lib/sign-in-again';
import { A, setQuery, useQuery } from '../../lib/router';
import { useRead, type Read } from '../../lib/reads';
import { useMediaQuery } from '../../lib/media';
import { useValue } from '../../lib/signal';
import { store, useUser, type UpdateItem } from '../../lib/store';
import { duration } from '../../lib/format';
import { hrefOf } from '../../lib/paths';
import { TYPE_ICON } from '../../lib/icons';
import { Columns, ListHeader, Page, Section } from '../../components/page';
import { facts } from '../../shell/settings-pages';
import { RunRow } from '../../components/AutomateKit';
import { FaultNotice } from '../../components/FaultNotice';
import { Empty } from '../../components/app-parts';
import { Notice } from '../../components/Notice';
import type { Icon } from '../../lib/icons';
import { t } from '../../i18n';

// ---------------------------------------------------------------- the page

/**
 * A settings page: its header (the title names the page; `chips` beside it, `description` under it, `actions` at its
 * end), then `notices` across the page (what is wrong or wants the person first), then its sections one under the
 * other, or `side` beside them (one under the other under 1080 px).
 */
export function SettingsPage({
  title,
  chips,
  description,
  actions,
  notices,
  side,
  children,
}: {
  title: string;
  chips?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  notices?: ReactNode;
  side?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Page kind="resource">
      <ListHeader
        title={
          chips ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              {title}
              <span className="inline-flex flex-wrap items-center gap-1.5 font-sans text-ui font-normal tracking-normal font-stretch-normal">
                {chips}
              </span>
            </span>
          ) : (
            title
          )
        }
        titleText={title}
        description={description}
        actions={actions}
      />
      <div data-page-part="1" className="grid min-w-0 gap-5 px-5 pt-5">
        {notices ? <div className="grid min-w-0 gap-3">{notices}</div> : null}
        <Columns main={children} side={side} />
      </div>
    </Page>
  );
}

/** A page only admins use: anyone else is told so, with the way back to Settings. */
export function AdminOnly({ title, children }: { title: string; children: ReactNode }) {
  const user = useUser();
  if (user?.admin || user?.super_admin) return <>{children}</>;
  return (
    <SettingsPage title={title}>
      <Section>
        <Empty
          icon={LockIcon}
          title={t('settings.onlyAdminsCanSeeThis')}
          line={t('settings.askAnAdminWhenSomething')}
          action={
            <A href="/settings" morph={false} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              {t('settings.backToSettings')}
            </A>
          }
        />
      </Section>
    </SettingsPage>
  );
}

/** Whether the signed-in person is an admin. */
export const useAdmin = () => {
  const u = useUser();
  return !!(u?.admin || u?.super_admin);
};

/** A chip beside a title or a name: a count, a state in words ("Off", "Read failed", "Privileged"). */
export function Chip({ tone, children }: { tone?: 'warn' | 'fail' | 'quiet' | 'info'; children: ReactNode }) {
  const variant = tone === 'warn' ? 'warning' : tone === 'fail' ? 'destructive' : tone === 'info' ? 'info' : 'outline';
  return (
    <Badge variant={variant} className={cn(tone === 'quiet' && 'text-muted-foreground')}>
      {children}
    </Badge>
  );
}

/**
 * Something wrong or wanting the person, said compactly: one sentence in the warn or fail tint, the details (Core's or
 * a registry's own words) folded under Details, its one action at its end.
 */
export function DetailNotice({
  title,
  detail,
  tone = 'warn',
  icon,
  action,
}: {
  title: ReactNode;
  detail?: ReactNode;
  tone?: 'warn' | 'fail' | 'info';
  icon?: Icon;
  action?: ReactNode;
}) {
  return (
    <Notice icon={icon ?? (tone === 'fail' ? AlertCircleIcon : AlertIcon)} tone={tone} action={action}>
      <span className="grid gap-1">
        <span className="font-medium">{title}</span>
        {detail ? (
          <Collapsible>
            <CollapsibleTrigger className="-ms-1 inline-flex cursor-pointer items-center gap-1 rounded-sm px-1 text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
              {t('settings.details')}
              <CollapsibleIcon size={14} />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="pt-1.5 text-ui break-words text-muted-foreground">{detail}</div>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </span>
    </Notice>
  );
}

// ---------------------------------------------------------------- a write

/**
 * A write whose failure is said in a toast in Core's words (`settings.thatDidNotGoThrough`); `done`, when given, is
 * said when it went through. Resolves to undefined when it did not. A change that waits for approval is no failure
 * (lib/api says it).
 */
export async function act<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (done) toast.success(done, { timeout: 1600 });
    return r;
  } catch (e) {
    // a change that wants a fresh sign-in first is asked for in its dialog, where the page has one (lib/sign-in-again.ts)
    if (!(e instanceof ApprovalWaits) && !asksToSignInAgain(e))
      toast.error(t('settings.thatDidNotGoThrough'), { description: e instanceof ApiError ? e.message : String(e) });
    return undefined;
  }
}

// ---------------------------------------------------------------- an item open under its row

export interface Choice {
  /** the open item's key, or null */
  open: string | null;
  choose: (key: string | null) => void;
  toggle: (key: string) => void;
}

/** The item open under its row, kept in the address (`?item=`). */
export function useChoice(param = 'item'): Choice {
  const open = useQuery().get(param);
  return {
    open,
    choose: (key) => setQuery({ [param]: key }),
    toggle: (key) => setQuery({ [param]: key === open ? null : key }),
  };
}

export interface Column {
  label: string;
  /** shown from this width up (a secondary column on a phone goes) */
  wide?: boolean;
  /** right-aligned figures */
  num?: boolean;
}

/** A row's first cell: its tile, its name (the button that opens it), chips beside it, a quiet line under it. */
export function NameCell({
  lead,
  name,
  beside,
  sub,
  mono,
  open,
  onOpen,
}: {
  lead?: ReactNode;
  name: ReactNode;
  beside?: ReactNode;
  sub?: ReactNode;
  mono?: boolean;
  /** the row opens under itself: the name is its button */
  open?: boolean;
  onOpen?: () => void;
}) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      {lead}
      <span className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {onOpen ? (
            <button
              type="button"
              data-pick=""
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              className="min-w-0 truncate rounded-sm text-left font-medium text-foreground outline-none focus-visible:focus-ring"
            >
              {name}
            </button>
          ) : (
            <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
          )}
          {beside}
        </span>
        {sub ? <span className={cn('truncate text-meta text-muted-foreground', mono && 'font-mono')}>{sub}</span> : null}
      </span>
    </span>
  );
}

/** A tile for a row: its icon on a quiet ground, tinted when it wants a look or failed. */
export function Tile({
  icon: I,
  tone,
  size = 'md',
}: {
  icon: React.ComponentType<{ className?: string }>;
  tone?: 'fail' | 'warn' | 'mark';
  size?: 'sm' | 'md';
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center rounded-md',
        size === 'sm' ? 'size-7' : 'size-8',
        tone === 'fail'
          ? 'bg-destructive/12 text-destructive-text'
          : tone === 'warn'
            ? 'bg-warning/15 text-warning-text'
            : tone === 'mark'
              ? 'bg-mark-wash text-mark'
              : 'bg-muted text-muted-foreground',
      )}
    >
      <I className={size === 'sm' ? 'size-3.5' : 'size-4'} />
    </span>
  );
}

/** What an open item shows under its row: its facts beside their labels, then its actions together at the end. */
export interface Opened {
  /** what the region is called ("The tag prod") */
  label: string;
  facts: [ReactNode, ReactNode][];
  actions?: ReactNode;
}

/**
 * A list as a table in a card: its title, a quiet count, its actions in the card's head; the column heads; the rows
 * (`cells` draws one), each opening under itself (`opened`) when it has `choice`; `empty` when there are none; `foot`
 * a note under the rows. A failed read is said in place, with Try again.
 */
export function ItemTable<T>({
  label,
  title,
  facts,
  actions,
  columns,
  rows,
  keyOf,
  cells,
  choice,
  opened,
  empty,
  foot,
  of,
  className,
}: {
  label: string;
  title?: ReactNode;
  facts?: ReactNode;
  actions?: ReactNode;
  columns: Column[];
  rows: T[];
  keyOf: (it: T) => string;
  cells: (it: T, open: boolean) => ReactNode[];
  choice?: Choice;
  opened?: (it: T) => Opened;
  empty?: ReactNode;
  foot?: ReactNode;
  of?: Pick<Read<unknown>, 'fault' | 'refetch' | 'loading'>;
  className?: string;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const keys = rows.map(keyOf);
  // a press anywhere on a row opens it (not on a link or a control in it)
  const onPick = (e: MouseEvent) => {
    if (!choice) return;
    const el = e.target as Element;
    if (el.closest('a, button, input, textarea, label, select, [role=switch], [role=checkbox], [data-under]')) return;
    const k = el.closest('[data-key]')?.getAttribute('data-key');
    if (k && keys.includes(k)) choice.toggle(k);
  };
  // the arrow keys move the open one along the rows
  const onKey = (e: KeyboardEvent) => {
    if (!choice || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    if ((e.target as Element).closest('input, textarea, [role=listbox], [role=menu], [data-under]')) return;
    if (!keys.length) return;
    e.preventDefault();
    const i = choice.open ? keys.indexOf(choice.open) : -1;
    const next = keys[Math.min(keys.length - 1, Math.max(0, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))]!;
    choice.choose(next);
    queueMicrotask(() => {
      const row = body.current?.querySelector(`[data-key="${CSS.escape(next)}"]`);
      (row?.querySelector('[data-pick]') as HTMLElement | null)?.focus();
      row?.scrollIntoView({ block: 'nearest' });
    });
  };
  const fault = of?.fault && !rows.length;
  return (
    <Section title={title} description={facts} actions={actions} flush className={className}>
      {fault ? (
        <div className="p-3">
          <FaultNotice of={of!} />
        </div>
      ) : !rows.length ? (
        empty ? (
          <div className="px-5 py-4 text-ui text-muted-foreground">{empty}</div>
        ) : null
      ) : (
        <Table caption={label} containerClassName="rounded-none border-0 bg-transparent">
          <TableHeader>
            <TableRow>
              {columns.map((c, i) => (
                <TableHead key={i} className={cn(c.wide && 'max-sm:hidden', c.num && 'text-right')}>
                  {c.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody ref={body} onClick={onPick} onKeyDown={onKey}>
            {rows.map((it) => {
              const k = keyOf(it);
              const open = choice?.open === k;
              const o = open ? opened?.(it) : undefined;
              const cs = cells(it, open);
              return <ItemRow key={k} k={k} open={open} pickable={!!choice} columns={columns} cells={cs} opened={o} />;
            })}
          </TableBody>
        </Table>
      )}
      {foot ? <div className="border-t border-border px-5 py-3 text-ui text-muted-foreground">{foot}</div> : null}
    </Section>
  );
}

function ItemRow({
  k,
  open,
  pickable,
  columns,
  cells,
  opened,
}: {
  k: string;
  open: boolean;
  pickable: boolean;
  columns: Column[];
  cells: ReactNode[];
  opened?: Opened;
}) {
  // On a phone the first cell takes the row only when it is the row's one visible column.
  const alone = columns.every((c, i) => i === 0 || c.wide);
  return (
    <>
      <TableRow data-key={k} data-state={open ? 'selected' : undefined} className={cn(pickable && 'cursor-pointer')}>
        {cells.map((c, i) => (
          <TableCell
            key={i}
            className={cn(
              'h-12',
              columns[i]?.wide && 'max-sm:hidden',
              columns[i]?.num && 'text-right tabular-nums',
              i === 0 ? cn('max-w-0 w-[45%] min-w-48', alone && 'max-sm:w-full') : 'text-muted-foreground',
            )}
          >
            {c}
          </TableCell>
        ))}
      </TableRow>
      {opened ? (
        <TableRow data-under="" className="hover:bg-transparent">
          <TableCell colSpan={columns.length} className="bg-muted/40 px-4 py-4">
            <div role="region" aria-label={opened.label} className="grid gap-4 sm:pl-11">
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-ui sm:grid-cols-[minmax(9rem,auto)_minmax(0,1fr)]">
                {opened.facts.map(([label, value], i) => (
                  <div key={i} className="contents">
                    <dt className="text-muted-foreground max-sm:pt-1">{label}</dt>
                    <dd className="min-w-0 break-words text-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
              {opened.actions ? <div className="flex flex-wrap items-center gap-2">{opened.actions}</div> : null}
            </div>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/** Chips that link (what an item is on, what uses it): each with its icon and name. */
export function LinkChips({
  items,
  label,
}: {
  items: { href?: string; icon?: React.ComponentType<{ className?: string }>; name: string; key: string }[];
  label: string;
}) {
  return (
    <ul aria-label={label} className="flex min-w-0 flex-wrap gap-1.5">
      {items.map((x) => {
        const I = x.icon;
        const inner = (
          <>
            {I ? <I className="size-3.5 text-muted-foreground" /> : null}
            <span className="truncate">{x.name}</span>
          </>
        );
        const cls = 'inline-flex h-6 max-w-64 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-meta text-foreground';
        return (
          <li key={x.key} className="min-w-0">
            {x.href ? (
              <A href={x.href} morph={false} className={cn(cls, 'hover:border-border-strong hover:bg-accent focus-visible:focus-ring')}>
                {inner}
              </A>
            ) : (
              <span className={cls}>{inner}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------- what changed here lately

/** which changes a list shows: these operations, or any whose name holds one of these words */
export interface ChangesMatch {
  ops?: string[];
  has?: string[];
}
const matches = (m: ChangesMatch, op: string) => !!m.ops?.includes(op) || !!m.has?.some((w) => op.includes(w));

/**
 * The latest finished changes of a kind, read from Core (ListActivity filtered to them: the store keeps only the
 * fleet's latest runs), with the ones finished since joined in live. Undefined until Core answers.
 */
function useChanges(m: ChangesMatch, n = 8): { runs: UpdateItem[] | undefined; read: Read<UpdateItem[]> } {
  const limit = useMediaQuery('(min-height: 1300px)') ? Math.round(n * 1.75) : n;
  const updates = useValue(store.updates);
  const live = useMemo(
    () => updates.filter((u) => u.status === 'Complete' && matches(m, u.operation)),
    [updates, m.ops?.join(), m.has?.join()],
  );
  const seen = live.map((u) => u.id).join(',');
  const r = useRead(
    () => read('ListActivity', { operations: m.ops, operations_containing: m.has, complete: true, limit }),
    [m.ops?.join() ?? '', m.has?.join() ?? '', limit, seen],
    { fallback: [] },
  );
  const runs = useMemo(() => {
    if (!r.value) return undefined;
    const byId = new Map<string, UpdateItem>();
    for (const u of [...live, ...r.value]) if (!byId.has(u.id)) byId.set(u.id, u);
    return [...byId.values()].sort((a, b) => b.start_ts - a.start_ts).slice(0, limit);
  }, [live, r.value, limit]);
  return { runs, read: r };
}

/** The latest changes here, as run rows (a row opens the run), with the way to all of Activity. */
export function LatestChanges({ title, match, n, empty }: { title: string; match: ChangesMatch; n?: number; empty?: string }) {
  const { runs, read: r } = useChanges(match, n);
  const none = runs && !runs.length;
  return (
    <Section
      title={title}
      description={none && !r.fault ? (empty ?? t('settings.noChangesYet')) : undefined}
      actions={
        <A href="/activity" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('settings.allActivity')}
        </A>
      }
      flush
    >
      {r.fault && !runs?.length ? (
        <div className="p-3">
          <FaultNotice of={r} />
        </div>
      ) : !runs ? (
        <p role="status" className="px-5 py-3 text-ui text-muted-foreground">
          {t('settings.reading')}
        </p>
      ) : runs.length ? (
        <div className="divide-y divide-border">
          {runs.map((u) => (
            <RunRow
              key={u.id}
              u={u}
              morph
              on={u.target.type === 'System' ? undefined : (store.nameOf(u.target.type, u.target.id) ?? u.target_name ?? u.target.type)}
              line={[
                u.via === 'mcp' ? t('parts.byViaMcp', { by: u.operator_name ?? 'Vigil' }) : (u.operator_name ?? 'Vigil'), // i18n-ignore: the product's name
                u.end_ts && u.end_ts - u.start_ts >= 1000 ? duration(u.end_ts - u.start_ts) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          ))}
        </div>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------- what uses a thing

const KINDS = new Set<string>(RESOURCE_TYPES);
export interface ConfigBlock {
  type: ResourceType;
  name: string;
  body: string;
}
/** the resources' configs as written (pre-interpolation), one block per document (`kind:` and `name:` at its top) */
function configBlocks(yaml: string): ConfigBlock[] {
  const out: ConfigBlock[] = [];
  for (const body of yaml.split(/^---[ \t]*$/m)) {
    const type = /^kind:\s*(\w+)\s*$/m.exec(body)?.[1];
    const name = /^name:\s*(?:"([^"]+)"|'([^']+)'|(.+?))\s*$/m.exec(body);
    if (type && KINDS.has(type) && name) out.push({ type: type as ResourceType, name: name[1] ?? name[2] ?? name[3]!, body });
  }
  return out;
}

/**
 * The configs this person can read (ExportAllResources: Core gives each only what they may read), read once something
 * is open that asks which use a thing (`wanted`); `where(test)` answers undefined until they are in.
 */
export function useConfigs(wanted: boolean) {
  const r = useRead(() => read('ExportAllResources', { manage_resources: true }).then((x) => configBlocks(x.yaml)), wanted ? [] : null, {
    fallback: [],
  });
  return { where: (test: (b: ConfigBlock) => boolean) => r.value?.filter(test), read: r };
}

/** The resources whose config uses a thing, as link chips (an open row's "Used by"). */
export function UsesChips({ uses, empty }: { uses: ConfigBlock[] | undefined; empty: string }) {
  const lists = useValue(store.lists);
  if (!uses) return <span className="text-muted-foreground">{t('settings.readingTheConfigs')}</span>;
  if (!uses.length) return <span>{empty}</span>;
  return (
    <LinkChips
      label={t('settings.whatUsesIt')}
      items={uses.map((u) => {
        const id = lists[u.type].find((r) => r.name === u.name)?.id;
        return { key: `${u.type}:${u.name}`, href: id ? hrefOf(u.type, id) : undefined, icon: TYPE_ICON[u.type], name: u.name };
      })}
    />
  );
}

// ---------------------------------------------------------------- small pieces

/** Read again when a run of these operations finishes here (a backup made by a schedule, a key made elsewhere). */
export function useOnFinished(ops: string[], fn: () => void) {
  const updates = useValue(store.updates);
  const last = updates.find((u) => ops.includes(u.operation) && u.status === 'Complete')?.id;
  const was = useRef(last);
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    // `was` starts as the run there was when the page opened: only one that finishes after that counts
    if (last && last !== was.current) latest.current();
    was.current = last;
  }, [last]);
}

type SettingsFacts = ReturnType<typeof facts>;
/**
 * The quiet fact the sidebar shows at a settings page's end (shell/settings-pages: "3", "On") follows what the page
 * read: `value` once it is known (undefined while it reads or after its read failed).
 */
export function useSettingsFact<K extends keyof SettingsFacts>(k: K, value: SettingsFacts[K] | undefined) {
  useEffect(() => {
    if (value !== undefined) facts.set((f) => (f[k] === value ? f : { ...f, [k]: value }));
  }, [k, value]);
}

/** A block of text in mono, as written (a command, a config): kept whole, scrolled sideways when long. */
export function CodeBlock({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <pre
      ref={focusWhenScrollable}
      aria-label={label}
      className={cn(
        'focus-visible:focus-ring-inset overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-meta leading-relaxed whitespace-pre text-foreground',
        className,
      )}
    >
      {children}
    </pre>
  );
}

/** A boolean state shown as it is now, for a control that waits for its write (a switch that applies at once). */
export function useOptimistic<T>(value: T | undefined): [T | undefined, (v: T | undefined) => void] {
  const [mine, setMine] = useState<{ v: T | undefined; from: T | undefined } | null>(null);
  // a new value from Core ends what was shown before it answered
  if (mine && mine.from !== value) setMine(null);
  return [mine ? mine.v : value, (v) => setMine({ v, from: value })];
}
