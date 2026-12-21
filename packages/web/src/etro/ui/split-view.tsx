"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Separator, useDefaultLayout, type GroupImperativeHandle, type LayoutStorage } from "react-resizable-panels";
import { useMeasure } from "@/etro/hooks/use-measure";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { toMs, useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { ResizablePanel, ResizablePanelGroup } from "@/etro/ui/resizable";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** split-view's words in German, keyed by the English it writes. */
const i18n = defineMessages("split-view", {
  de: {
    "Let go to hide": "Zum Ausblenden loslassen",
    "{px} px": "{px} px",
  },
});

/** localStorage that never throws: private windows, blocked storage and server rendering read as empty. */
const SAFE_STORAGE: LayoutStorage = {
  getItem: (key) => {
    try {
      return typeof window === "undefined" ? null : window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Storage is full or blocked; the layout simply is not remembered.
    }
  },
};

const NO_STORAGE: LayoutStorage = { getItem: () => null, setItem: () => {} };

/** The seam draws itself across in this long, in ms, before it travels in on the glide spring. */
const DRAW_MS = 140;
const EXIT = "cubic-bezier(0.3, 0, 0.8, 0.15)";

/** The glide spring as Web Animations timing, read from the theme the element sees, so it follows the paradigm. */
function glideTiming(el: Element): { duration: number; easing: string } {
  const cs = getComputedStyle(el);
  const duration = toMs(cs.getPropertyValue("--etro-dur-glide")) || 305;
  const easing = cs.getPropertyValue("--etro-spring-glide").trim() || "cubic-bezier(0.2, 0, 0, 1)";
  return { duration, easing };
}

type SplitViewContextValue = {
  /** True once the group has drawn its first layout: a divider that mounts after this is a new split. */
  ready: React.RefObject<boolean>;
  direction: "horizontal" | "vertical";
  zoomed: string | null;
  setZoomed: (id: string | null) => void;
  group: React.RefObject<HTMLDivElement | null>;
  close: (id: string, commit: () => void) => void;
};

const SplitViewContext = React.createContext<SplitViewContextValue | null>(null);

/**
 * What a pane's own controls need: close a pane with its seam running back to the edge, and zoom a pane out of its
 * slot to fill the view. Use it inside a SplitView.
 */
export function useSplitView(): Pick<SplitViewContextValue, "close" | "zoomed" | "setZoomed"> {
  const ctx = React.useContext(SplitViewContext);
  if (!ctx) throw new Error("useSplitView must be used inside <SplitView>");
  return { close: ctx.close, zoomed: ctx.zoomed, setZoomed: ctx.setZoomed };
}

export type SplitViewProps = Omit<React.ComponentProps<typeof ResizablePanelGroup>, "orientation"> & {
  orientation?: "horizontal" | "vertical";
  /** Below this width, in px, the panes stack top to bottom, the way a narrow window needs them. */
  stackBelow?: number;
  /** Remembers the layout across launches under this key. Give each split view its own. */
  autoSaveId?: string;
  /** The id of the pane that fills the view, or null. */
  zoomed?: string | null;
  onZoomedChange?: (id: string | null) => void;
};

/**
 * Two or more panes with draggable dividers: a mail list beside its reading pane, an editor beside its preview.
 * Double-click a divider to return to the default split. With autoSaveId the layout survives a relaunch, and with
 * stackBelow the panes stack when the window gets narrow. A pane added later arrives behind its seam, which draws
 * across and travels in from the far edge; a pane closed with useSplitView runs its seam back to the edge. A zoomed
 * pane opens out of its own slot to fill the view.
 */
function SplitView({ orientation = "horizontal", stackBelow, autoSaveId, zoomed: zoomedProp, onZoomedChange, className, elementRef, groupRef, children, ...props }: SplitViewProps) {
  const [measureRef, size] = useMeasure<HTMLDivElement>();
  const stacked = stackBelow !== undefined && size.width > 0 && size.width < stackBelow;
  const direction = stacked ? "vertical" : orientation;
  // The saved layout is read once the view has mounted. Read while it hydrates, it would differ from the server's
  // render and React would report a mismatch. It is restored in a layout effect, so the first frame painted after
  // hydration already has it and nothing glides there. Until then nothing is saved either: the group reports its
  // first, default layout as it mounts, which would overwrite the one being restored.
  const [mounted, setMounted] = React.useState(false);
  React.useLayoutEffect(() => setMounted(true), []);
  const layoutId = `etro-split:${autoSaveId ?? ""}:${direction}`;
  const saved = useDefaultLayout({
    id: layoutId,
    storage: autoSaveId && mounted ? SAFE_STORAGE : NO_STORAGE,
  });
  const handle = React.useRef<GroupImperativeHandle | null>(null);
  const restored = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    if (!autoSaveId || !mounted || restored.current === layoutId) return;
    restored.current = layoutId;
    if (saved.defaultLayout) handle.current?.setLayout(saved.defaultLayout);
  }, [autoSaveId, mounted, layoutId, saved.defaultLayout]);
  const group = React.useRef<HTMLDivElement | null>(null);
  const ready = React.useRef(false);
  React.useEffect(() => {
    const id = requestAnimationFrame(() => (ready.current = true));
    return () => cancelAnimationFrame(id);
  }, []);
  const [ownZoom, setOwnZoom] = React.useState<string | null>(null);
  const zoomed = zoomedProp !== undefined ? zoomedProp : ownZoom;
  const setZoomed = React.useCallback(
    (id: string | null) => {
      setOwnZoom(id);
      onZoomedChange?.(id);
    },
    [onZoomedChange],
  );
  const reduced = useParadigm() === "reduced";

  const close = React.useCallback(
    (id: string, commit: () => void) => {
      const root = group.current;
      const section = root?.querySelector<HTMLElement>(`[data-pane="${CSS.escape(id)}"]`);
      const pane = section?.parentElement;
      if (!root || !pane || reduced) return commit();
      const across = direction === "horizontal";
      // The seam that leaves with the pane: the one before it, or after it when it is the first.
      const before = pane.previousElementSibling as HTMLElement | null;
      const seam = before?.matches("[data-slot=split-view-divider]") ? before : (pane.nextElementSibling as HTMLElement | null);
      const last = seam === before;
      const timing: KeyframeAnimationOptions = { duration: 200, easing: EXIT, fill: "forwards" };
      const runs: Animation[] = [];
      if (seam?.matches("[data-slot=split-view-divider]")) {
        const at = across ? seam.offsetLeft : seam.offsetTop;
        const far = across ? root.clientWidth : root.clientHeight;
        const to = last ? far - at : -at;
        runs.push(seam.animate([{ translate: "0px 0px" }, { translate: across ? `${to}px 0px` : `0px ${to}px` }], timing));
      }
      const clip = last ? (across ? "inset(0 0 0 100%)" : "inset(100% 0 0 0)") : across ? "inset(0 100% 0 0)" : "inset(0 0 100% 0)";
      runs.push(pane.animate([{ clipPath: "inset(0 0 0 0)" }, { clipPath: clip }], timing));
      Promise.all(runs.map((r) => r.finished)).then(
        () => {
          commit();
          requestAnimationFrame(() => runs.forEach((r) => r.cancel()));
        },
        () => {},
      );
    },
    [direction, reduced],
  );

  const ctx = React.useMemo(() => ({ ready, direction, zoomed, setZoomed, group, close }), [direction, zoomed, setZoomed, close]);
  return (
    <SplitViewContext.Provider value={ctx}>
      <ResizablePanelGroup
        elementRef={mergeRefs(measureRef, group, elementRef) as React.Ref<HTMLDivElement>}
        groupRef={mergeRefs(handle, groupRef) as React.Ref<GroupImperativeHandle>}
        data-slot="split-view"
        data-stacked={stacked || undefined}
        data-zoomed={zoomed ?? undefined}
        orientation={direction}
        defaultLayout={autoSaveId ? saved.defaultLayout : undefined}
        onLayoutChanged={autoSaveId ? saved.onLayoutChanged : undefined}
        className={cn("relative min-h-0", className)}
        {...props}
      >
        {children}
      </ResizablePanelGroup>
    </SplitViewContext.Provider>
  );
}

export type SplitViewPaneProps = React.ComponentProps<typeof ResizablePanel> & {
  /** Names the pane for assistive tech, such as "Messages" or "Preview". */
  label?: string;
};

function SplitViewPane({ label, className, children, minSize = "160px", id, ...props }: SplitViewPaneProps) {
  const ctx = React.useContext(SplitViewContext);
  const section = React.useRef<HTMLElement>(null);
  const zoomed = !!id && ctx?.zoomed === id;
  const other = !!ctx?.zoomed && !zoomed;
  const reduced = useParadigm() === "reduced";
  const slot = React.useRef<string | null>(null);

  // Zooming opens the pane out of its own slot; restoring closes it back into it.
  React.useLayoutEffect(() => {
    const el = section.current;
    const root = ctx?.group.current;
    if (!el || !root || reduced) return;
    if (zoomed) {
      const p = el.parentElement!.getBoundingClientRect();
      const g = root.getBoundingClientRect();
      slot.current = `inset(${p.top - g.top}px ${g.right - p.right}px ${g.bottom - p.bottom}px ${p.left - g.left}px round 10px)`;
      el.animate([{ clipPath: slot.current }, { clipPath: "inset(0 0 0 0 round 0px)" }], glideTiming(el));
    }
  }, [zoomed, ctx?.group, reduced]);

  return (
    <ResizablePanel data-slot="split-view-pane" id={id} minSize={minSize} className={cn("min-h-0 min-w-0", className)} {...props}>
      <section
        ref={section}
        aria-label={label}
        data-pane={id}
        data-zoomed={zoomed || undefined}
        inert={other || undefined}
        onKeyDown={(e) => {
          if (zoomed && e.key === "Escape") {
            e.stopPropagation();
            ctx?.setZoomed(null);
          }
        }}
        className={cn("size-full min-h-0 min-w-0 overflow-auto", zoomed && "absolute inset-0 z-20 bg-background")}
      >
        {children}
      </section>
    </ResizablePanel>
  );
}

/**
 * The divider. Arrow keys resize, Enter collapses a collapsible neighbour, and double-click restores the default.
 *
 * It is a 24px target that takes no layout: it overlaps each pane by 12px over a hairline seam. Pointing at it slides
 * a short lavender hairline along the seam under the pointer, and dragging thickens it and shows the size of the pane
 * before it as a small figure. Dragging a collapsible pane closed says Let go to hide. Keyboard focus centres it.
 */
function SplitViewDivider({ className, onPointerMove, onFocus, elementRef, ...props }: React.ComponentProps<typeof Separator>) {
  const t = useEtroMessages(i18n);
  const ctx = React.useContext(SplitViewContext);
  const host = React.useRef<HTMLDivElement | null>(null);
  const figure = React.useRef<HTMLSpanElement>(null);
  const reduced = useParadigm() === "reduced";

  // A divider that arrives after the first layout is a new split: it draws itself across, then travels in from the far
  // edge while the pane after it opens behind it.
  React.useLayoutEffect(() => {
    const el = host.current;
    const root = ctx?.group.current;
    if (!el || !root || !ctx?.ready.current || reduced) return;
    const across = ctx.direction === "horizontal";
    const far = across ? root.clientWidth - el.offsetLeft : root.clientHeight - el.offsetTop;
    el.animate([{ scale: across ? "1 0" : "0 1" }, { scale: "1 1" }], { duration: DRAW_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    const travel = { ...glideTiming(el), delay: DRAW_MS - 40, fill: "backwards" as const };
    el.animate([{ translate: across ? `${far}px 0px` : `0px ${far}px` }, { translate: "0px 0px" }], travel);
    const pane = el.nextElementSibling as HTMLElement | null;
    pane?.animate([{ clipPath: across ? "inset(0 0 0 100%)" : "inset(100% 0 0 0)" }, { clipPath: "inset(0 0 0 0)" }], travel);
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While dragging, the figure says the size of the pane before the seam, or that letting go hides it.
  React.useEffect(() => {
    const el = host.current;
    if (!el || typeof MutationObserver === "undefined") return;
    const read = () => {
      const active = el.getAttribute("data-separator") === "active";
      const before = el.previousElementSibling as HTMLElement | null;
      if (!active || !before || !figure.current) return;
      const across = el.getAttribute("aria-orientation") !== "horizontal";
      const px = Math.round(across ? before.offsetWidth : before.offsetHeight);
      const hiding = px < 1;
      el.toggleAttribute("data-hiding", hiding);
      figure.current.textContent = hiding ? t("Let go to hide") : t("{px} px", { px });
    };
    const mo = new MutationObserver(read);
    mo.observe(el, { attributes: true, attributeFilter: ["aria-valuenow", "data-separator"] });
    return () => mo.disconnect();
  }, []);

  return (
    <Separator
      data-slot="split-view-divider"
      elementRef={mergeRefs(host, elementRef) as React.Ref<HTMLDivElement>}
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") {
          const el = event.currentTarget as HTMLElement;
          const r = el.getBoundingClientRect();
          const along = el.getAttribute("aria-orientation") === "horizontal" ? event.clientX - r.left : event.clientY - r.top;
          el.style.setProperty("--grip", `${Math.round(along)}px`);
        }
        onPointerMove?.(event);
      }}
      onFocus={(event) => {
        if ((event.currentTarget as HTMLElement).matches(":focus-visible")) (event.currentTarget as HTMLElement).style.removeProperty("--grip");
        onFocus?.(event);
      }}
      className={cn(
        "group/divider relative z-10 flex shrink-0 touch-none outline-none [--grip:50%]",
        "aria-[orientation=vertical]:-mx-3 aria-[orientation=vertical]:w-6 aria-[orientation=vertical]:cursor-col-resize",
        "aria-[orientation=horizontal]:-my-3 aria-[orientation=horizontal]:h-6 aria-[orientation=horizontal]:cursor-row-resize",
        className,
      )}
      {...props}
    >
      {/* The seam: one hairline on the boundary between the panes. Amber while letting go would hide a pane. */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute bg-border transition-colors duration-(--etro-dur-fade) group-data-hiding/divider:bg-warning",
          "group-aria-[orientation=vertical]/divider:inset-y-0 group-aria-[orientation=vertical]/divider:left-1/2 group-aria-[orientation=vertical]/divider:w-px",
          "group-aria-[orientation=horizontal]/divider:inset-x-0 group-aria-[orientation=horizontal]/divider:top-1/2 group-aria-[orientation=horizontal]/divider:h-px",
        )}
      />
      {/* The trace: a 72px lavender hairline that rides along the seam under the pointer, with no easing on its travel. */}
      <span
        aria-hidden="true"
        data-slot="split-view-grip"
        className={cn(
          "pointer-events-none absolute bg-mark opacity-0",
          "[transition:opacity_var(--etro-dur-fast)_ease-out,scale_var(--etro-dur-press)_var(--etro-spring-press),background-color_var(--etro-dur-fast)_ease-out] reduced:transition-none",
          "group-data-[separator=hover]/divider:opacity-100 group-data-[separator=active]/divider:opacity-100 group-focus-visible/divider:opacity-100",
          "group-data-hiding/divider:bg-warning",
          "group-aria-[orientation=vertical]/divider:top-(--grip) group-aria-[orientation=vertical]/divider:left-1/2 group-aria-[orientation=vertical]/divider:h-18 group-aria-[orientation=vertical]/divider:w-px group-aria-[orientation=vertical]/divider:-translate-y-1/2",
          "group-aria-[orientation=vertical]/divider:group-data-[separator=active]/divider:scale-x-200",
          "group-aria-[orientation=horizontal]/divider:left-(--grip) group-aria-[orientation=horizontal]/divider:top-1/2 group-aria-[orientation=horizontal]/divider:h-px group-aria-[orientation=horizontal]/divider:w-18 group-aria-[orientation=horizontal]/divider:-translate-x-1/2",
          "group-aria-[orientation=horizontal]/divider:group-data-[separator=active]/divider:scale-y-200",
        )}
      />
      {/* The size of the pane before the seam, while you drag. */}
      <span
        ref={figure}
        aria-hidden="true"
        data-slot="split-view-figure"
        className={cn(
          "pointer-events-none absolute z-10 rounded-sm bg-popover px-1.5 text-meta whitespace-nowrap text-muted-foreground tabular-nums opacity-0 shadow-float transition-opacity duration-(--etro-dur-fast) group-data-[separator=active]/divider:opacity-100 group-data-hiding/divider:text-warning-text",
          "group-aria-[orientation=vertical]/divider:top-(--grip) group-aria-[orientation=vertical]/divider:left-[calc(50%+8px)] group-aria-[orientation=vertical]/divider:-translate-y-[calc(50%+48px)]",
          "group-aria-[orientation=horizontal]/divider:top-[calc(50%+8px)] group-aria-[orientation=horizontal]/divider:left-(--grip)",
        )}
      />
      {/* The focus ring, drawn around the seam so it reads against both panes. */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute rounded-full group-focus-visible/divider:focus-ring",
          "group-aria-[orientation=vertical]/divider:inset-y-1.5 group-aria-[orientation=vertical]/divider:left-[calc(50%-2px)] group-aria-[orientation=vertical]/divider:w-1",
          "group-aria-[orientation=horizontal]/divider:inset-x-1.5 group-aria-[orientation=horizontal]/divider:top-[calc(50%-2px)] group-aria-[orientation=horizontal]/divider:h-1",
        )}
      />
    </Separator>
  );
}

export { SplitView, SplitViewDivider, SplitViewPane };
