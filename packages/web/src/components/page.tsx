/**
 * A page's anatomy (docs/DESIGN_SYSTEM.md › The page): every page is a `Page`, its header first, then its sections.
 *
 *   <Page kind="resource">                      the width and the gutters: list, resource, flow or read
 *     <ResourceHeader morphKey={id} type="App" title={name} state={state} facts={…} actions={…} tabs={…} />
 *     <TabBody tab={tab}>                       the tab's body rises in when the tab changes
 *       <Columns main={…} side={…} />           the work beside what it is; one under the other under 1080 px
 *         <Section title="…" actions={…}>…</Section>    a card with a heading
 *   </Page>
 *
 * ResourceHeader is Etro's PageHeader with Vigil's parts: the type's icon, the state's mark and word, the facts line,
 * the actions, the tabs; it is the morph target (a list's row with the same `data-morph-key` grows into it, lib/router).
 * Draw it at once from the store's list item, never inside something that waits for the full record: the row's flight
 * lands on it. Both headers wear the page's scene at their end (components/Scene.tsx: its place's, or `scene`), in a
 * box of its own size that the title wraps before, so nothing moves when the picture arrives.
 */
import { Children, createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { PageHeader, type PageHeaderTab } from '@/etro/ui/page-header';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/etro/ui/card';
import { cn } from '@/etro/lib/utils';
import type { BreadcrumbEntry } from '@/etro/ui/breadcrumb';
import { TYPE_ICON } from '../lib/icons';
import { markOf, stateWord } from './StateMark';
import { useTitle } from '../lib/title';
import { HeaderScene, usePageScene, type SceneName } from './Scene';
import type { ResourceType } from '@vigil/shared';

/** what the shell gives a page: the scroll box under the top bar, and how to hand it the title once it scrolls away */
export interface ShellApi {
  draftHost: HTMLElement;
  scroller: RefObject<HTMLDivElement | null>;
  onTitleShownChange: (shown: boolean) => void;
}
export const ShellContext = createContext<ShellApi | null>(null);
export const useShellApi = () => useContext(ShellContext);
/** where a header's tab row sticks in the page's scroll box (the box starts under the window's top bar) */
const STICK = 12;
/** a header with a scene keeps the room for it at its end, and is at least as tall as it (Scene.tsx HeaderScene) */
const SCENE_ROOM = 'grid-cols-1 min-h-16 pe-24 sm:min-h-20 sm:pe-32 xl:min-h-24 xl:pe-40';

/** the page's scene: the one it names (`null`: none), else its place's */
function useHeaderScene(scene: SceneName | null | undefined): SceneName | undefined {
  const own = usePageScene();
  return scene === null ? undefined : (scene ?? own);
}

const pageTabs = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-slot=page-header-bar] [role=tablist]');

function markTabEdges(list: HTMLElement) {
  const more = list.scrollWidth - list.clientWidth;
  list.toggleAttribute('data-more-start', more > 1 && list.scrollLeft > 1);
  list.toggleAttribute('data-more-end', more > 1 && list.scrollLeft < more - 1);
}

/** Keep the selected tab clear of the fades, including after the shell moves a mounted page. */
export function revealPageTab(root: HTMLElement) {
  const list = pageTabs(root);
  if (!list) return;
  const selected = list.querySelector('[role=tab][aria-selected=true]');
  if (selected && list.scrollWidth > list.clientWidth) {
    const l = list.getBoundingClientRect();
    const r = selected.getBoundingClientRect();
    const pad = Math.max(0, Math.min(parseFloat(getComputedStyle(list).scrollPaddingInlineStart) || 0, (l.width - r.width) / 2));
    if (r.left < l.left + pad) list.scrollLeft -= l.left + pad - r.left;
    else if (r.right > l.right - pad) list.scrollLeft += r.right - (l.right - pad);
  }
  markTabEdges(list);
}

function useTabsEdges(tab: string | undefined, count: number) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = box.current;
    if (!root || !count) return;
    const list = pageTabs(root);
    if (!list) return;
    // Scrolling only moves the fades. Redisplay the selected tab on a resize or selection change.
    const mark = () => markTabEdges(list);
    const reveal = () => revealPageTab(root);
    reveal();
    list.addEventListener('scroll', mark, { passive: true });
    const seen = new ResizeObserver(reveal);
    seen.observe(list);
    return () => {
      list.removeEventListener('scroll', mark);
      seen.disconnect();
    };
  }, [tab, count]);
  return box;
}

/** Every working page uses the whole width of the window (Vigil is used on large displays); text inside keeps its
 * own measure (a description at 80ch, a field at its own width). Only a page of reading stays one column. */
const WIDTH = {
  /** a list: it holds a table */
  list: '',
  /** a resource's page: two columns */
  resource: '',
  /** a creation flow: the steps beside "The new …" */
  flow: '',
  /** reading: one column of text */
  read: 'max-w-[48rem]',
} as const;

/** A page: its width and gutters. `kind` says which (a list, a resource, a flow, reading). */
export function Page({ kind = 'resource', className, children }: { kind?: keyof typeof WIDTH; className?: string; children: ReactNode }) {
  return (
    <div data-page-kind={kind} className={cn('mx-auto flex w-full min-w-0 flex-col pb-12', WIDTH[kind], className)}>
      {children}
    </div>
  );
}

export interface ResourceHeaderProps {
  /** the morph key a list's row carries for this resource (its id) */
  morphKey?: string;
  type?: ResourceType;
  title: ReactNode;
  /** the page's name as text, when `title` is not plain text (the tab, the crumbs and the top bar say it) */
  titleText?: string;
  /** the resource's state: its mark and word beside the title */
  state?: string;
  /** chips after the state (Protected, a tag) */
  chips?: ReactNode;
  /** the facts line under the title: what it runs on, when it changed */
  facts?: ReactNode;
  /** the actions: one filled button at most, the rest outline or ghost, then More */
  actions?: ReactNode;
  tabs?: PageHeaderTab[];
  tab?: string;
  onTabChange?: (id: string) => void;
  /** the way back (the crumbs above the title); the shell's top bar has them already, so most pages leave it out */
  trail?: BreadcrumbEntry[];
  /** the scene at the header's end: its place's unless named here (`null`: none) */
  scene?: SceneName | null;
}

/** A resource's header (Etro's PageHeader), the morph target of its list's row. */
export function ResourceHeader({
  morphKey,
  type,
  title,
  titleText,
  state,
  chips,
  facts,
  actions,
  tabs,
  tab,
  onTabChange,
  trail,
  scene,
}: ResourceHeaderProps) {
  const shell = useShellApi();
  const Icon = type ? TYPE_ICON[type] : null;
  useTitle(titleText ?? (typeof title === 'string' ? title : undefined));
  const edges = useTabsEdges(tab, tabs?.length ?? 0);
  const art = useHeaderScene(scene);
  return (
    <div data-page-part="0" ref={edges} className="relative">
      {art ? <HeaderScene name={art} /> : null}
      <PageHeader
        className={art ? SCENE_ROOM : undefined}
        data-morph-key={morphKey}
        data-morph-target={morphKey ? '' : undefined}
        scroller={shell?.scroller}
        onTitleShownChange={shell?.onTitleShownChange}
        // the window's top bar sits above the page's scroll box, not in it: the title is gone once it leaves the box
        stickTo={STICK}
        trail={trail}
        // the heading holds the name alone (the state and the chips sit beside it): a screen reader's heading list,
        // and anything that names the page, read the name
        title={
          // the icon sits on the name's first line when a long name wraps (a phone, a German word)
          <span className="inline-flex max-w-full min-w-0 items-start gap-2.5">
            {Icon ? (
              <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
                <Icon className="size-6 text-muted-foreground" />
              </span>
            ) : null}
            {/* a long name wraps (and a long German word hyphenates) rather than being cut on a phone */}
            <span className="min-w-0 wrap-anywhere hyphens-auto">{title}</span>
          </span>
        }
        status={state ? { status: markOf(state), label: stateWord(state, type) } : undefined}
        meta={
          chips || facts ? (
            // a part that draws nothing (a page's chips with none to show) takes no place in the line, and no gap;
            // one line, wrapping where it must, in two groups that each stay whole: the chips, then the facts beside
            // them when all the facts fit there, else on a line of their own (never one fact left alone under the
            // chips). A facts group wider than its own line wraps between its facts (a facts group that is a row of
            // facts lends them to it)
            <span className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 [&>:empty]:hidden">
              {chips}
              {facts ? (
                <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-1 [&>:is(.flex,.inline-flex)]:contents">
                  {facts}
                </span>
              ) : null}
            </span>
          ) : undefined
        }
        actions={actions}
        tabs={tabs}
        tab={tab}
        onTabChange={onTabChange}
      />
    </div>
  );
}

/** A list's or a plain page's header: its title, a count, its actions, and what filters it (`below`). */
export function ListHeader({
  title,
  titleText,
  count,
  actions,
  below,
  description,
  tabs,
  tab,
  onTabChange,
  scene,
}: {
  title: ReactNode;
  /** the page's name as text, when `title` is not plain text */
  titleText?: string;
  count?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
  description?: ReactNode;
  /** a list page's tabs (Workflows | Schedules), under the header as a resource page's are */
  tabs?: PageHeaderTab[];
  tab?: string;
  onTabChange?: (id: string) => void;
  /** the scene at the header's end: its place's unless named here (`null`: none) */
  scene?: SceneName | null;
}) {
  const shell = useShellApi();
  useTitle(titleText ?? (typeof title === 'string' ? title : undefined));
  const edges = useTabsEdges(tab, tabs?.length ?? 0);
  const art = useHeaderScene(scene);
  return (
    <div data-page-part="0" ref={edges} className="relative">
      {art ? <HeaderScene name={art} /> : null}
      <PageHeader
        className={art ? SCENE_ROOM : undefined}
        scroller={shell?.scroller}
        onTitleShownChange={shell?.onTitleShownChange}
        // the window's top bar sits above the page's scroll box, not in it: the title is gone once it leaves the box
        stickTo={STICK}
        title={
          <span className="inline-flex max-w-full flex-wrap items-baseline gap-2 wrap-anywhere">
            {title}
            {count !== undefined ? <span className="text-heading font-normal text-muted-foreground tabular-nums">{count}</span> : null}
          </span>
        }
        meta={description}
        actions={actions}
        tabs={tabs}
        tab={tab}
        onTabChange={onTabChange}
      />
      {below ? <div className="flex flex-wrap items-center gap-2 px-5 pt-3">{below}</div> : null}
    </div>
  );
}

/**
 * A tab's body, keyed by the tab: the first tab a page opens on is there at once (`data-tab-body="still"`), however the
 * page was reached; a change of tab slides the new body up a few px, in sight the whole time (styles/motion.css).
 */
export function TabBody({ tab, children }: { tab: string; children: ReactNode }) {
  const [first] = useState(tab);
  const [changed, setChanged] = useState(false);
  if (tab !== first && !changed) setChanged(true);
  // only a change of tab moves the body; a page's first tab is there at once, however the page was reached
  const rises = changed || tab !== first;
  return (
    <div key={tab} data-tab-body={rises ? '' : 'still'} data-page-part="1" className="min-w-0 px-5 pt-5">
      {children}
    </div>
  );
}

/** The work beside what it is: a main column and a side column, one under the other under 1080 px. */
export function Columns({ main, side }: { main: ReactNode; side?: ReactNode }) {
  if (!side) return <div className="grid min-w-0 gap-5">{main}</div>;
  return (
    <div className="grid min-w-0 gap-5 min-[1080px]:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
      <div className="grid min-w-0 content-start gap-5">{main}</div>
      <div className="grid min-w-0 content-start gap-5">{side}</div>
    </div>
  );
}

/** whether a card has a body: a child that draws something (a list of nulls, or a closed part, is none) */
export const hasBody = (children: ReactNode) => Children.toArray(children).some((c) => c !== '');

/**
 * A card's head, as a Section and a form section (ConfigForm's FormSection) draw it: Etro's card header, its title and
 * line, its actions, and, over a body, a rule under it that runs edge to edge, as every rule inside a card does (a
 * table's rows, a form section's rows): one card never mixes an inset rule with full-width ones. The heading and its actions
 * share a row while the heading keeps half the header (at least 11rem); past that the actions take a row of their own
 * under it (a phone, German words, wide buttons), so a title is never squeezed to a word a line or run under them. A
 * quiet (ghost) action's own padding hangs outside the header's text edges (styles/app.css, `data-card-actions`): its
 * words start where the title starts when it wraps under it, and end at the header's edge when it sits beside it.
 */
export function CardHead({
  title,
  description,
  actions,
  ruled,
  heading,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** a body follows: the rule under the head */
  ruled?: boolean;
  /** the title is a heading (h3) for the page's outline */
  heading?: boolean;
}) {
  return (
    // the heading keeps Etro's two rows (title, line), so a header without a line is as tall as Etro draws it
    // `border-b-1`, not `border-b`: Etro's header insets a `border-b` rule to the text margin, and a card's rules run
    // edge to edge here; the space under the words is the one Etro gives a ruled head (pb-4)
    <CardHeader className={cn('flex flex-wrap gap-x-4 gap-y-3 py-3', ruled && 'border-b-1 border-border pb-4')}>
      {title || description ? (
        <div className="grid min-w-0 flex-[1_1_max(11rem,50%)] grid-rows-[auto_auto] gap-y-0.5">
          {title ? (
            heading ? (
              <h3 data-slot="card-title" className="min-w-0 text-title">
                {title}
              </h3>
            ) : (
              <CardTitle className="text-title">{title}</CardTitle>
            )
          ) : null}
          {description ? <CardDescription className="max-w-[80ch] text-pretty">{description}</CardDescription> : null}
        </div>
      ) : null}
      {/* the actions wrap under each other when even their own row is too narrow for them: never wider than the
          card, which would push the whole pane sideways. Their row is at least the title's line, so a count or a
          quiet word there sits on the title's line, not above it */}
      {actions ? (
        <CardAction
          data-card-actions=""
          className={cn(
            'flex min-h-(--text-title--line-height) max-w-full min-w-0 flex-wrap items-center gap-2',
            !(title || description) && 'ms-auto justify-end',
          )}
        >
          {actions}
        </CardAction>
      ) : null}
    </CardHeader>
  );
}

/** A section of a page: a card with its heading, a line under it, its actions, and its body. */
export function Section({
  title,
  description,
  actions,
  children,
  className,
  flush,
  id,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** the body runs to the card's edges (a table, a log) */
  flush?: boolean;
  id?: string;
}) {
  // a section with nothing in it (a closed one, one still to fill, parts that each drew nothing) is its header alone:
  // no rule under it, no empty body
  const body = hasBody(children);
  return (
    <Card id={id} className={cn('min-w-0 gap-0 py-0', className)}>
      {title || actions ? <CardHead title={title} description={description} actions={actions} ruled={body} /> : null}
      {/* a flush body (a table, a filter bar, a list) starts its words where the title does (styles/app.css,
          `data-flush`), and its first part's own top rule gives way to the head's, so two rules never lie 1px apart */}
      {body ? (
        <CardContent
          data-flush={flush ? '' : undefined}
          className={cn(flush ? 'p-0 [&>:first-child]:border-t-0 [&>:last-child]:rounded-b-[inherit]' : 'py-4')}
        >
          {children}
        </CardContent>
      ) : null}
    </Card>
  );
}

/** Facts beside their labels, in two columns of a definition list. */
export function Facts({ rows, className }: { rows: [ReactNode, ReactNode][]; className?: string }) {
  return (
    // the label column takes what its labels need, up to 45% of the width: a longer label wraps (and hyphenates in the
    // page's language), so a long German label never pushes a phone's page sideways
    <dl className={cn('grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui', className)}>
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="min-w-0 wrap-anywhere hyphens-auto text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words text-foreground">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
