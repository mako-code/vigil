"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Drawer as BaseDrawer } from "@base-ui/react/drawer";
import { animate } from "motion/react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { springFor, useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { Drawer, DrawerContent, DrawerTitle } from "@/etro/ui/drawer";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/etro/ui/dropdown-menu";
import { SplitView, SplitViewDivider, SplitViewPane } from "@/etro/ui/split-view";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** page-shell's words in German, keyed by the English it writes. */
const i18n = defineMessages("page-shell", {
  de: {
    "Sidebar": "Seitenleiste",
    "Top bar": "Obere Leiste",
    "Rail with flyouts": "Leiste mit Ausklappmenüs",
    "Bottom bar": "Untere Leiste",
    "Three panes": "Drei Bereiche",
    "Command only": "Nur Befehle",
    "Writing focus": "Schreibfokus",
    "{label} content": "Inhalt: {label}",
    "{label} navigation": "Navigation: {label}",
    "Resize the sidebar": "Größe der Seitenleiste ändern",
    "Resize {label}": "Größe von {label} ändern",
    "Skip to content": "Zum Inhalt springen",
  },
});

export type PageShellMode = "phone" | "tablet" | "desktop";

/**
 * How the shell arranges its regions. `sidebar` docks a full sidebar; the others are drawn from the same nav items:
 * a top bar, a rail with flyouts, a bottom bar, three panes, the command bar only, and a writing focus.
 */
export type PageShellLayout = "sidebar" | "top" | "rail" | "bottom" | "three" | "command" | "focus";

export const PAGE_SHELL_LAYOUTS: { id: PageShellLayout; label: string }[] = [
  { id: "sidebar", label: msg("Sidebar") },
  { id: "top", label: msg("Top bar") },
  { id: "rail", label: msg("Rail with flyouts") },
  { id: "bottom", label: msg("Bottom bar") },
  { id: "three", label: msg("Three panes") },
  { id: "command", label: msg("Command only") },
  { id: "focus", label: msg("Writing focus") },
];

export type PageShellNavItem = {
  id: string;
  label: string;
  icon: React.ReactNode;
  /** Rows of its flyout, in the rail and top bar layouts. */
  items?: { id: string; label: string }[];
};

export type PageShellApi = {
  mode: PageShellMode;
  layout: PageShellLayout;
  /** The main pane's scroll box. Top bars, page headers and feeds listen to it. */
  scroller: React.RefObject<HTMLDivElement | null>;
  /** Docked and showing, on a desktop. */
  sidebarShown: boolean;
  /** Hides or shows the docked sidebar on a desktop, and opens the drawer on a tablet or phone. */
  toggleSidebar: () => void;
  closeDrawer: () => void;
  /** True for the copy of the sidebar drawn inside the drawer or the peek. */
  inDrawer: boolean;
};

type Render = React.ReactNode | ((api: PageShellApi) => React.ReactNode);
const draw = (r: Render | undefined, api: PageShellApi) => (typeof r === "function" ? r(api) : r);

export type PageShellProps = {
  /** A prefix for the ids of the shell's regions. */
  id: string;
  /** Names the shell's parts: its navigation, its content and its drawer. */
  label: string;
  layout?: PageShellLayout;
  sidebar?: Render;
  topbar?: Render;
  children: Render;
  /** The list beside the main pane in the top bar, rail and three pane layouts. */
  list?: Render;
  /** A pane at the end, sized by its own seam on a desktop and in the three pane layout. */
  inspector?: { label: string; node: React.ReactNode };
  /** A dock along the foot, on a tablet or desktop. */
  dock?: React.ReactNode;
  /** Bottom tabs, on a phone. */
  tabs?: React.ReactNode;
  /** The items the top bar, rail and bottom bar layouts draw. */
  nav?: PageShellNavItem[];
  current?: string;
  onNavigate?: (id: string) => void;
  /** Remembers the docked sizes under this key. */
  autoSaveId?: string;
  /** Called for Mod+K while focus is inside the shell. */
  onCommand?: () => void;
  className?: string;
};

const PHONE = 640;
/** A docked sidebar and a 576px page fit from here. */
const DESKTOP = 840;

/** The size class of a box, from its own width, so a shell in a narrow frame takes its phone form. */
export function shellMode(width: number): PageShellMode {
  return width < PHONE ? "phone" : width < DESKTOP ? "tablet" : "desktop";
}

/**
 * An app shell that takes its form from its own width, not the window's. On a desktop the sidebar docks and is sized
 * by its seam; hidden, it slides out while the main pane follows by transform, and pointing at the left edge brings it
 * back as a floating panel. On a tablet it peeks under a mouse and opens as a drawer by touch; on a phone it is a
 * drawer you can swipe open from the edge, and bottom tabs replace the dock. The same nav items draw six other
 * layouts, and moving between them carries each item to its new place by transform.
 */
function PageShell({
  id,
  label,
  layout = "sidebar",
  sidebar,
  topbar,
  children,
  list,
  inspector,
  dock,
  tabs,
  nav = [],
  current,
  onNavigate,
  autoSaveId,
  onCommand,
  className,
}: PageShellProps) {
  const t = useEtroMessages(i18n);
  const shell = React.useRef<HTMLDivElement>(null);
  const scroller = React.useRef<HTMLDivElement>(null);
  const main = React.useRef<HTMLDivElement>(null);
  const side = React.useRef<PanelImperativeHandle | null>(null);
  const paradigm = useParadigm();
  const [mode, setMode] = React.useState<PageShellMode>("desktop");
  const [docked, setDocked] = React.useState(true);
  const [peek, setPeek] = React.useState(false);
  const [drawer, setDrawer] = React.useState(false);
  const leave = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useLayoutEffect(() => {
    const el = shell.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => setMode(shellMode(el.clientWidth));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const desktop = mode === "desktop";
  const sidebarLayout = layout === "sidebar";
  const shown = desktop && docked;
  const storageKey = autoSaveId ? "etro-page-shell:" + autoSaveId : null;
  const ready = React.useRef(false);
  const preferred = React.useRef(264);
  React.useLayoutEffect(() => {
    ready.current = false;
    if (!desktop || !sidebarLayout || !side.current || !storageKey) return;
    preferred.current = 264;
    try {
      const nav = JSON.parse(localStorage.getItem(storageKey) || "{}").nav;
      if (Number.isFinite(nav?.width) && nav.width >= 216 && nav.width <= 360) {
        preferred.current = nav.width;
        side.current.resize(nav.width + "px");
        if (nav.open === false) {
          side.current.collapse();
          setDocked(false);
        }
      }
    } catch { /* Storage may be disabled or stale. */ }
    ready.current = true;
    return () => { ready.current = false; };
  }, [desktop, sidebarLayout, storageKey]);
  function rememberNav(px: number) {
    setDocked(px > 0);
    if (!ready.current || !storageKey) return;
    if (px > 0) preferred.current = Math.round(px);
    try {
      localStorage.setItem(storageKey, JSON.stringify({ nav: { width: preferred.current, open: px > 0 } }));
    } catch { /* The current session still works without storage. */ }
  }
  const floating = sidebarLayout && !shown && mode !== "phone";

  // The main pane follows the sidebar by transform: laid out at its new place at once, it slides there.
  const lastLeft = React.useRef<number | null>(null);
  React.useLayoutEffect(() => {
    const el = main.current;
    if (!el) return;
    const left = el.getBoundingClientRect().left;
    const was = lastLeft.current;
    lastLeft.current = left;
    if (was === null || Math.abs(was - left) < 1 || paradigm === "reduced") return;
    animate(el, { x: [was - left, 0] }, springFor(paradigm, "glide"));
  }, [shown, layout, mode, paradigm]);

  const toggleSidebar = React.useCallback(() => {
    if (desktop && sidebarLayout) {
      setPeek(false);
      const panel = side.current;
      if (panel?.isCollapsed()) panel.expand();
      else panel?.collapse();
      setDocked((d) => !d);
    } else setDrawer((o) => !o);
  }, [desktop, sidebarLayout]);
  const closeDrawer = React.useCallback(() => setDrawer(false), []);
  const api = React.useMemo<PageShellApi>(() => ({ mode, layout, scroller, sidebarShown: shown, toggleSidebar, closeDrawer, inDrawer: false }), [mode, layout, shown, toggleSidebar, closeDrawer]);
  const copy = React.useMemo(() => ({ ...api, inDrawer: true }), [api]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === "\\") {
      e.preventDefault();
      toggleSidebar();
    } else if (mod && e.key.toLowerCase() === "k" && onCommand) {
      e.preventDefault();
      onCommand();
    }
  };
  const peekIn = () => {
    if (leave.current) clearTimeout(leave.current);
    setPeek(true);
  };
  const peekOut = () => {
    if (leave.current) clearTimeout(leave.current);
    leave.current = setTimeout(() => setPeek(false), 280);
  };

  const mainPane = (
    <div ref={main} data-slot="page-shell-main" className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {layout !== "focus" ? draw(topbar, api) : null}
      <div
        ref={scroller}
        id={`${id}-main`}
        tabIndex={0}
        aria-label={t("{label} content", { label })}
        data-slot="page-shell-scroll"
        className={cn("relative min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none focus-visible:focus-ring-inset", layout === "focus" && "mx-auto w-full max-w-[42rem] px-6 pt-10")}
      >
        {draw(children, api)}
      </div>
      {mode === "phone" && tabs && layout !== "focus" && layout !== "bottom" ? tabs : null}
      {mode !== "phone" && dock && layout !== "focus" ? <div data-slot="page-shell-dock" className="flex shrink-0 justify-center px-3 pb-3">{dock}</div> : null}
    </div>
  );

  return (
    // No landmark of its own: the app's header in the top bar and its main in the content stay top-level landmarks.
    <div
      ref={shell}
      data-slot="page-shell"
      data-mode={mode}
      data-layout={layout}
      data-sidebar={sidebarLayout ? (shown ? "docked" : floating ? "floating" : "drawer") : undefined}
      onKeyDown={onKeyDown}
      className={cn("relative flex h-full min-h-0 w-full min-w-0 overflow-hidden bg-background text-foreground", className)}
    >
      <SkipLink target={`${id}-main`} />
      {sidebarLayout && desktop ? (
        <SplitView className="h-full">
          <SplitViewPane
            id={`${id}-nav`}
            panelRef={side}
            label={t("{label} navigation", { label })}
            defaultSize="264px"
            minSize="216px"
            maxSize="360px"
            collapsible
            collapsedSize="0px"
            groupResizeBehavior="preserve-pixel-size"
            onResize={(size) => rememberNav(size.inPixels)}
            className="border-r border-sidebar-border"
          >
            <div inert={!shown || undefined} className="h-full">
              {draw(sidebar, api)}
            </div>
          </SplitViewPane>
          <SplitViewDivider aria-label={t("Resize the sidebar")} className={cn(!shown && "hidden")} />
          {/* Unnamed, so the pane is no region around the app's own header and main. */}
          <SplitViewPane id={`${id}-content`} minSize="320px">
            {mainPane}
          </SplitViewPane>
          {inspector ? (
            <>
              <SplitViewDivider aria-label={t("Resize {label}", { label: inspector.label })} />
              <SplitViewPane id={`${id}-inspector`} label={inspector.label} defaultSize="300px" minSize="240px" maxSize="440px" collapsible collapsedSize="0px" className="border-l border-border">
                {inspector.node}
              </SplitViewPane>
            </>
          ) : null}
        </SplitView>
      ) : sidebarLayout ? (
        mainPane
      ) : (
        <Arranged layout={layout} mode={mode} nav={nav} current={current} onNavigate={onNavigate} list={draw(list, api)} inspector={inspector} label={label}>
          {mainPane}
        </Arranged>
      )}
      {floating ? (
        <>
          {/* The peek: a strip along the left edge brings the sidebar in as a floating panel under a mouse. */}
          <span aria-hidden="true" className="absolute inset-y-0 left-0 z-30 w-2 pointer-coarse:hidden" onPointerEnter={peekIn} onPointerLeave={peekOut} />
          <aside
            aria-label={t("{label} navigation", { label })}
            data-slot="page-shell-peek"
            data-open={peek || undefined}
            inert={!peek || undefined}
            onPointerEnter={peekIn}
            onPointerLeave={peekOut}
            className="invisible absolute inset-y-2 left-2 z-40 w-66 max-w-[calc(100%-24px)] -translate-x-[calc(100%+12px)] overflow-hidden rounded-xl bg-sidebar opacity-0 shadow-modal [transition:translate_var(--etro-dur-present)_var(--etro-spring-present),opacity_var(--etro-dur-fade)_ease-out,visibility_0s_linear_var(--etro-dur-present)] data-open:visible data-open:translate-x-0 data-open:opacity-100 data-open:[transition:translate_var(--etro-dur-present)_var(--etro-spring-present),opacity_var(--etro-dur-fade)_ease-out,visibility_0s] dark:border dark:border-border"
          >
            {draw(sidebar, copy)}
          </aside>
        </>
      ) : null}
      {sidebarLayout && !desktop ? (
        <Drawer open={drawer} onOpenChange={setDrawer} swipeDirection="left">
          {mode === "phone" ? <BaseDrawer.SwipeArea data-slot="page-shell-swipe" className="absolute inset-y-0 left-0 z-20 w-4 touch-none" /> : null}
          <DrawerContent showHandle={false}>
            <DrawerTitle className="sr-only">{t("{label} navigation", { label })}</DrawerTitle>
            {draw(sidebar, copy)}
          </DrawerContent>
        </Drawer>
      ) : null}
    </div>
  );
}

/** Dropped from the edge on the first Tab, and moves focus to the content. */
function SkipLink({ target }: { target: string }) {
  const t = useEtroMessages(i18n);
  return (
    <a
      href={`#${target}`}
      data-slot="page-shell-skip"
      onClick={(e) => {
        e.preventDefault();
        document.getElementById(target)?.focus();
      }}
      className="absolute top-2 left-2 z-50 -translate-y-[calc(100%+12px)] rounded-md bg-popover px-3 py-1.5 text-ui font-medium opacity-0 shadow-float outline-none [transition:translate_var(--etro-dur-unfold)_var(--etro-spring-unfold),opacity_var(--etro-dur-fade)_ease-out] focus-visible:translate-y-0 focus-visible:opacity-100 focus-visible:focus-ring"
    >
      {t("Skip to content")}
    </a>
  );
}

// ---------------------------------------------------------------- the six arranged layouts

/**
 * The layouts drawn from nav items. Each region is placed by a grid, and a region that arrives opens by clip from its
 * edge. The items themselves are carried from their old places to their new ones by transform, so the rail files into
 * a bottom bar and back.
 */
function Arranged({
  layout,
  mode,
  nav,
  current,
  onNavigate,
  list,
  inspector,
  label,
  children,
}: {
  layout: Exclude<PageShellLayout, "sidebar">;
  mode: PageShellMode;
  nav: PageShellNavItem[];
  current?: string;
  onNavigate?: (id: string) => void;
  list: React.ReactNode;
  inspector?: { label: string; node: React.ReactNode };
  label: string;
  children: React.ReactNode;
}) {
  const root = React.useRef<HTMLDivElement>(null);
  const paradigm = useParadigm();
  const rects = React.useRef(new Map<string, DOMRect>());
  // Carry each item from where it was drawn in the last layout to where this one puts it.
  React.useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const next = new Map<string, DOMRect>();
    for (const item of el.querySelectorAll<HTMLElement>("[data-shell-item]")) {
      const r = item.getBoundingClientRect();
      next.set(item.dataset.shellItem!, r);
      const was = rects.current.get(item.dataset.shellItem!);
      if (!was || paradigm === "reduced" || (Math.abs(was.left - r.left) < 1 && Math.abs(was.top - r.top) < 1)) continue;
      animate(item, { x: [was.left - r.left, 0], y: [was.top - r.top, 0] }, springFor(paradigm, "glide"));
    }
    rects.current = next;
  }, [layout, mode, paradigm]);

  const phone = mode === "phone";
  const bar = layout === "top" ? "top" : layout === "bottom" || (phone && (layout === "rail" || layout === "three")) ? "bottom" : layout === "rail" || layout === "three" ? "rail" : null;
  const showList = !phone && (layout === "top" || layout === "rail" || layout === "three") && list;
  const showInspector = !phone && layout === "three" && inspector;
  const arrive = "[transition:clip-path_var(--etro-dur-glide)_var(--etro-spring-glide)] [clip-path:inset(0_0_0_0)]";

  return (
    <div ref={root} data-slot="page-shell-arranged" className={cn("flex h-full min-h-0 w-full min-w-0", bar === "top" || bar === "bottom" ? "flex-col" : "flex-row")}>
      {bar && bar !== "bottom" ? <NavBar kind={bar} nav={nav} current={current} onNavigate={onNavigate} label={label} /> : null}
      <div className="flex min-h-0 min-w-0 flex-1">
        {showList ? (
          <div data-slot="page-shell-list" className={cn("w-64 shrink-0 overflow-y-auto border-r border-border bg-sidebar starting:[clip-path:inset(0_100%_0_0)]", arrive)}>
            {list}
          </div>
        ) : null}
        {children}
        {showInspector ? (
          <aside aria-label={inspector.label} data-slot="page-shell-inspector" className={cn("w-72 shrink-0 overflow-y-auto border-l border-border starting:[clip-path:inset(0_0_0_100%)]", arrive)}>
            {inspector.node}
          </aside>
        ) : null}
      </div>
      {bar === "bottom" ? <NavBar kind="bottom" nav={nav} current={current} onNavigate={onNavigate} label={label} /> : null}
      {/* Command only and writing focus keep the items, out of sight, so they can be carried back when the layout returns. */}
      {!bar ? (
        <div aria-hidden="true" className="pointer-events-none absolute top-3 left-3 flex gap-1 opacity-0">
          {nav.map((n) => (
            <span key={n.id} data-shell-item={n.id} className="size-8" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function NavBar({ kind, nav, current, onNavigate, label }: { kind: "top" | "rail" | "bottom"; nav: PageShellNavItem[]; current?: string; onNavigate?: (id: string) => void; label: string }) {
  const t = useEtroMessages(i18n);
  return (
    <nav
      aria-label={t("{label} navigation", { label })}
      data-slot="page-shell-nav"
      data-kind={kind}
      className={cn(
        "flex shrink-0 gap-1 bg-sidebar",
        kind === "top" && "h-12 items-center border-b border-sidebar-border px-2",
        kind === "rail" && "w-14 flex-col items-center border-r border-sidebar-border py-2",
        kind === "bottom" && "h-14 items-center justify-around border-t border-sidebar-border px-1 pb-[env(safe-area-inset-bottom)]",
      )}
    >
      {nav.map((n) => (
        <NavItem key={n.id} item={n} kind={kind} current={n.id === current} onNavigate={onNavigate} />
      ))}
    </nav>
  );
}

function NavItem({ item, kind, current, onNavigate }: { item: PageShellNavItem; kind: "top" | "rail" | "bottom"; current: boolean; onNavigate?: (id: string) => void }) {
  const surface = useSurface<HTMLButtonElement>({ keys: [" ", "Enter"] });
  const flyout = kind !== "bottom" && item.items?.length;
  const cls = cn(
    "group etro-host etro-press relative inline-flex touch-manipulation items-center justify-center gap-2 rounded-md text-ui font-medium text-muted-foreground outline-none [--etro-r:6px] hover:bg-accent hover:text-foreground aria-[current=page]:bg-selected aria-[current=page]:text-foreground data-popup-open:bg-accent [&_svg]:size-4",
    kind === "top" && "h-8 px-3",
    kind === "rail" && "size-9",
    kind === "bottom" && "h-10 min-w-12 flex-1 flex-col gap-0.5 self-center text-meta",
  );
  const body = (
    <>
      <Trace rim={false} />
      <span aria-hidden="true" className="grid place-items-center group-aria-[current=page]:text-mark">
        {item.icon}
      </span>
      {kind === "rail" ? <span className="sr-only">{item.label}</span> : <span className="truncate">{item.label}</span>}
    </>
  );
  if (flyout)
    return (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<button ref={surface} type="button" data-shell-item={item.id} aria-current={current ? "page" : undefined} className={cls} />}>{body}</DropdownMenuTrigger>
        <DropdownMenuContent side={kind === "rail" ? "right" : "bottom"} align="start" className="min-w-44">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{item.label}</DropdownMenuLabel>
            {item.items!.map((s) => (
              <DropdownMenuItem key={s.id} onClick={() => onNavigate?.(item.id)}>
                {s.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  return (
    <button ref={surface} type="button" data-shell-item={item.id} aria-current={current ? "page" : undefined} onClick={() => onNavigate?.(item.id)} className={cls}>
      {body}
    </button>
  );
}

export { PageShell };
