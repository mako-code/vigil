/**
 * The fleet pages' own pieces (servers, containers, swarms, volumes, sandboxes, terminals, approvals, Diagnostics), on
 * Etro's table and tokens:
 *
 *   <Table><TableBody><TableRow className="relative" data-morph-key={id}>
 *     <TableCell><NameCell href lead name sub /></TableCell> … <TableCell><RowActs>…</RowActs></TableCell>
 *   </TableRow></TableBody></Table>
 *                              a console table in a card: the name's link covers the row (give the row `relative`: the
 *                              row opens its page and, with `morph` and the row's `data-morph-key`, grows into its
 *                              header), the row's own actions at its end, shown under the pointer and while one has
 *                              focus (always on a touch screen)
 *   <TableNote>…</TableNote>   a quiet line in a table's card (an empty list, how many more)
 *   <Row …/>                   a list item that may open a page and still carries its own actions on the right; `meta`
 *                              cells line up across a list's rows
 *   <ActIcon …/>               an execution as an icon button, carried through working → done or failed by its run;
 *                              not drawn for someone its EXECUTIONS level excludes
 *   <ListNote>…</ListNote>     a quiet line as a row of its own
 *   <AwayNotice server />      a server Vigil cannot reach, said calmly in one row, with a way to its connection
 *   <FactList rows />          facts beside their labels; a row whose value is empty is left out
 *   <MonoCell>…</MonoCell>     a mono value clipped with an ellipsis, all of it on hover
 */
import type { MouseEvent, ReactNode, Ref } from 'react';
import { Button } from '@/etro/ui/button';
import { CloudOffIcon, SettingsIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { ExecParams, ExecuteName } from '../lib/api';
import type { UpdateItem } from '../lib/store';
import type { Icon } from '../lib/icons';
import { useLacksExecute } from '../lib/access';
import { A, setQuery } from '../lib/router';
import { ago, reachWords } from '../lib/format';
import { useRunOn } from '../components/run';
import { Why } from '../components/why';
import type { FigureTone } from '../components/Figures';
import { t } from '../i18n';

/** An execution as an icon button (a row's own actions): its label is its tooltip and its accessible name. */
export function ActIcon<N extends ExecuteName>(p: {
  name: N;
  params: ExecParams<N>;
  label: string;
  icon: Icon;
  disabled?: boolean;
  /** why it is unavailable now (a reason other than permission: those are not drawn) */
  why?: string;
  confirm?: () => Promise<boolean> | boolean;
  onStarted?: (u: UpdateItem) => void;
  variant?: 'ghost' | 'outline';
  size?: 'xs' | 'sm';
  className?: string;
}) {
  const lacks = useLacksExecute();
  const { run, phase } = useRunOn();
  if (lacks(p.name, p.params)) return null;
  const I = p.icon;
  return (
    <Why why={p.disabled ? p.why : undefined}>
      <Button
        variant={p.variant ?? 'ghost'}
        size={p.size === 'xs' ? 'icon-sm' : 'icon'}
        className={cn('relative z-[1]', p.className)}
        aria-label={p.label}
        title={p.disabled ? undefined : p.label}
        disabled={p.disabled}
        focusableWhenDisabled
        working={phase.working}
        seal={phase.seal}
        onClick={async () => {
          if (p.disabled) return;
          if (p.confirm && !(await p.confirm())) return;
          void run(p.name, p.params, p.onStarted);
        }}
      >
        <I aria-hidden="true" />
      </Button>
    </Why>
  );
}

/**
 * A list item with its own actions: the lead (a tile), the headline (a link that covers the row when `href` is given:
 * the whole row opens the page, and with `morphKey` grows into its header), a supporting line, `meta` cells that line
 * up from row to row (each `[content, width]`, a CSS width), trailing words and actions. With no page to go to,
 * `onOpen` makes the headline a button (it opens a dialog).
 */
export function Row(p: {
  lead?: ReactNode;
  headline: ReactNode;
  supporting?: ReactNode;
  overline?: ReactNode;
  meta?: [ReactNode, string?][];
  trailing?: ReactNode;
  actions?: ReactNode;
  href?: string;
  morphKey?: string;
  dense?: boolean;
  selected?: boolean;
  onClick?: (e: MouseEvent) => void;
  label?: string;
  className?: string;
  title?: string;
  ref?: Ref<HTMLDivElement>;
  onOpen?: (e: MouseEvent) => void;
  openLabel?: string;
  expanded?: boolean;
}) {
  const cover =
    "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:focus-ring after:rounded-md";
  return (
    <div
      ref={p.ref}
      role="listitem"
      aria-label={p.label}
      aria-selected={p.selected}
      title={p.title}
      data-morph-key={p.morphKey}
      onClick={p.onClick}
      className={cn(
        'relative flex min-w-0 items-center gap-3 rounded-md px-3 transition-colors duration-(--etro-dur-fast) ease-out',
        p.dense ? 'py-1.5' : 'py-2.5',
        (p.href || p.onOpen || p.onClick) && 'hover:bg-accent',
        p.selected && 'bg-selected',
        p.className,
      )}
    >
      {p.lead ? <span className="shrink-0">{p.lead}</span> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        {p.overline ? <span className="text-meta text-muted-foreground">{p.overline}</span> : null}
        {p.href ? (
          <A href={p.href} morph={!!p.morphKey} className={cn('min-w-0 truncate text-ui font-medium text-foreground', cover)}>
            {p.headline}
          </A>
        ) : p.onOpen ? (
          <button
            type="button"
            aria-label={p.openLabel}
            aria-expanded={p.expanded}
            onClick={(e) => p.onOpen!(e)}
            className={cn('min-w-0 truncate text-left text-ui font-medium text-foreground', cover)}
          >
            {p.headline}
          </button>
        ) : (
          <span className="min-w-0 truncate text-ui font-medium text-foreground">{p.headline}</span>
        )}
        {p.supporting ? <span className="min-w-0 truncate text-meta text-muted-foreground">{p.supporting}</span> : null}
      </span>
      {(p.meta ?? []).map(([c, w], i) => (
        <span
          key={i}
          className="hidden shrink-0 truncate text-ui text-muted-foreground tabular-nums sm:block"
          style={w ? { width: w } : undefined}
        >
          {c}
        </span>
      ))}
      {p.trailing ? <span className="shrink-0 text-meta text-muted-foreground">{p.trailing}</span> : null}
      {p.actions ? <span className="relative z-[1] flex shrink-0 items-center gap-1">{p.actions}</span> : null}
    </div>
  );
}

const present = (v: unknown) => v !== undefined && v !== null && v !== false && v !== '';

/** Facts beside their labels; a row whose value is empty (undefined, null, false, '') is left out. */
export function FactList(p: { rows: [ReactNode, ReactNode][]; className?: string; label?: string }) {
  return (
    <dl aria-label={p.label} className={cn('grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui', p.className)}>
      {p.rows
        .filter(([, v]) => present(v))
        .map(([k, v], i) => (
          <div key={i} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words text-foreground">{v}</dd>
          </div>
        ))}
    </dl>
  );
}

/**
 * A quiet line as a row of its own: what an empty list says, a note under a list. It starts at the card's text edge,
 * and its icon stays on the first line when the words wrap.
 */
export function ListNote(p: { children: ReactNode; tone?: 'warn' | 'fail'; icon?: Icon }) {
  const I = p.icon;
  return (
    <p
      className={cn(
        'flex items-start gap-2 px-5 py-3 text-ui',
        p.tone === 'warn' ? 'text-warning-text' : p.tone === 'fail' ? 'text-destructive-text' : 'text-muted-foreground',
      )}
    >
      {I ? (
        <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
          <I aria-hidden="true" className="size-4" />
        </span>
      ) : null}
      <span className="min-w-0">{p.children}</span>
    </p>
  );
}

/** when a server last answered, in a few words ("Last answered 3 hours ago", "It has never answered") */
export const sinceWords = (info: { last_seen?: number }) =>
  info.last_seen ? t('fleet.lastAnsweredAgo', { ago: ago(info.last_seen) }) : t('fleet.itHasNeverAnswered');

/** what to do about a server that does not answer, by how it connects */
const awayTodo = (info: { local?: boolean; connection?: string }) =>
  info.local
    ? t('fleet.restartCoreItsAgentRuns')
    : info.connection === 'outbound'
      ? t('fleet.startItsAgentItDials')
      : t('fleet.startItsAgentOrCorrect');

/**
 * The full diagnosis and recovery instructions must wrap. On a narrow screen, Connection follows them on its own row.
 */
export function AwayNotice(p: { server: { id: string; name: string; state?: string; info: any }; className?: string }) {
  const i = p.server.info ?? {};
  const why =
    reachWords(i.error) ||
    (i.address
      ? t('fleet.nothingAnswersAtReplace', { replace: String(i.address).replace(/^wss?:\/\//, '') })
      : t('fleet.itsAgentDoesNotAnswer'));
  const settings = `/servers/${p.server.id}?tab=settings`;
  return (
    <div
      role="list"
      aria-label={t('fleet.nameDoesNotAnswer', { name: p.server.name })}
      className={cn('rounded-xl border border-border bg-card', p.className)}
    >
      <div
        role="listitem"
        className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 p-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center"
      >
        <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
          <CloudOffIcon aria-hidden="true" className="size-4.5" />
        </span>
        <div className="grid min-w-0 gap-0.5 wrap-anywhere">
          <p className="text-ui font-medium">{why}</p>
          <p className="text-meta text-muted-foreground">
            {sinceWords(i)}. {awayTodo(i)}.
          </p>
        </div>
        <div className="col-start-2 sm:col-start-3">
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={
              <A
                href={settings}
                morph={false}
                onClick={(e) => {
                  e.preventDefault();
                  setQuery({ tab: 'settings' });
                }}
              />
            }
          >
            <SettingsIcon aria-hidden="true" />
            {t('fleet.connection')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** "254 MB" → ["254", "MB"]: a figure's number rolls, its unit stays beside it */
export const splitUnit = (s: string): [string, string] => {
  const m = /^([\d.,]+)\s*(.*)$/.exec(s.trim());
  return m ? [m[1]!, m[2]!] : [s, ''];
};

/** a server's level for cpu, mem or disk as a figure's tone: past critical red, past warning amber */
export const levelTone = (
  levels: Record<string, string> | undefined,
  k: 'cpu' | 'mem' | 'disk',
  fallback: FigureTone = 'plain',
): FigureTone => (levels?.[k] === 'Critical' ? 'fail' : levels?.[k] === 'Warning' ? 'warn' : fallback);

/**
 * A table row's name: its tile, the name (a link whose press area covers the row when `href` is given: give the row
 * `relative`; with `morph` the row's tile and name grow into the page's header, the row wearing the morph key) and a
 * quiet line under it (`mono` for an image, a path, a host). With no page to go to, `onOpen` makes the name a button
 * that covers the row (it opens a dialog).
 */
export function NameCell(p: {
  href?: string;
  morph?: boolean;
  lead?: ReactNode;
  name: ReactNode;
  sub?: ReactNode;
  mono?: boolean;
  title?: string;
  onClick?: (e: MouseEvent) => void;
  onOpen?: (e: MouseEvent) => void;
  openLabel?: string;
}) {
  const cover = "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:focus-ring";
  return (
    <span className="flex min-w-0 items-center gap-3" title={p.title}>
      {p.lead ? <span className="shrink-0">{p.lead}</span> : null}
      <span className="flex min-w-0 flex-col">
        {p.href ? (
          <A href={p.href} morph={!!p.morph} onClick={p.onClick} className={cn('min-w-0 truncate font-medium text-foreground', cover)}>
            {p.name}
          </A>
        ) : p.onOpen ? (
          <button
            type="button"
            aria-label={p.openLabel}
            onClick={(e) => p.onOpen!(e)}
            className={cn('min-w-0 truncate text-left font-medium text-foreground', cover)}
          >
            {p.name}
          </button>
        ) : (
          <span className="min-w-0 truncate font-medium text-foreground">{p.name}</span>
        )}
        {p.sub ? <span className={cn('min-w-0 truncate text-meta text-muted-foreground', p.mono && 'font-mono')}>{p.sub}</span> : null}
      </span>
    </span>
  );
}

/** A table row's own actions, at its end: shown under the pointer and while one has focus (always on a touch screen). */
export function RowActs(p: { children?: ReactNode; always?: boolean }) {
  return (
    <span
      className={cn(
        'relative z-[1] flex items-center justify-end gap-1',
        !p.always &&
          '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-within:opacity-100 [@media(hover:hover)]:[tr:hover_&]:opacity-100',
        'transition-opacity duration-(--etro-dur-fast) ease-out',
      )}
    >
      {p.children}
    </span>
  );
}

/** A quiet line inside a table's card: what an empty table says, how many more there are. */
export function TableNote(p: { children: ReactNode; icon?: Icon }) {
  const I = p.icon;
  return (
    <p className="flex items-center gap-2 px-4 py-3 text-ui text-muted-foreground">
      {I ? <I aria-hidden="true" className="size-4 shrink-0" /> : null}
      <span className="min-w-0">{p.children}</span>
    </p>
  );
}

/** A mono cell (an image ref, a port, a path): clipped with an ellipsis, all of it on hover. */
export function MonoCell(p: { children: ReactNode; title?: string }) {
  return (
    <span className="block min-w-0 truncate font-mono" title={p.title ?? (typeof p.children === 'string' ? p.children : undefined)}>
      {p.children}
    </span>
  );
}
