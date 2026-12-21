"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Tooltip } from "@base-ui/react/tooltip";
import { useRender } from "@base-ui/react/use-render";
import { motion } from "motion/react";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { useHotkeys } from "@/etro/hooks/use-hotkeys";
import { usePlatform } from "@/etro/hooks/use-platform";
import { useSpring } from "@/etro/lib/motion";
import { useSeat } from "@/etro/lib/moves";
import { cn } from "@/etro/lib/utils";
import { sidebar as sidebarForms } from "@/etro/ui/icons-navigation";
import { MorphIcon } from "@/etro/ui/morph-icon";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** sidebar's words in German, keyed by the English it writes. */
const i18n = defineMessages("sidebar", {
  de: {
    "Ctrl+B": "Strg+B",
    "Toggle sidebar": "Seitenleiste ein-/ausblenden",
    "Toggle sidebar ({shortcut})": "Seitenleiste ein-/ausblenden ({shortcut})",
  },
});

type SidebarContextValue = {
  open: boolean;
  state: "expanded" | "collapsed";
  setOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  toggle: () => void;
  panelId: string;
  indicatorId: string;
  /** The last navigation came from the keyboard, so the active indicator jumps. */
  instant: boolean;
  setInstant: (instant: boolean) => void;
  /** The toggle shortcut as shown to people, such as ⌘B. */
  shortcut: string;
  /** The toggle shortcut for aria-keyshortcuts, such as Meta+B. */
  keyshortcuts: string;
};

const SidebarContext = React.createContext<SidebarContextValue | null>(null);

function useSidebar() {
  const ctx = React.useContext(SidebarContext);
  if (!ctx) throw new Error("useSidebar must be used inside <SidebarProvider>");
  return ctx;
}

type SidebarProviderProps = React.ComponentProps<"div"> & {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Listen for Cmd+B or Ctrl+B anywhere on the page. */
  shortcut?: boolean;
};

function SidebarProvider({
  open: openProp,
  defaultOpen = true,
  onOpenChange,
  shortcut = true,
  className,
  style,
  children,
  ...props
}: SidebarProviderProps) {
  const [open, setOpen] = useControllableState({
    value: openProp,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
    name: "SidebarProvider",
    prop: "open",
  });
  const toggle = React.useCallback(() => setOpen((o) => !o), [setOpen]);
  const [instant, setInstant] = React.useState(false);
  const platform = usePlatform();
  const t = useEtroMessages(i18n);
  const panelId = React.useId();
  const indicatorId = React.useId();

  // Ignored while typing in a field or contenteditable, where Cmd+B or Ctrl+B usually means bold.
  useHotkeys("mod+b", toggle, { enabled: shortcut });

  const ctx = React.useMemo<SidebarContextValue>(
    () => ({
      open,
      state: open ? "expanded" : "collapsed",
      setOpen,
      toggle,
      panelId,
      indicatorId,
      instant,
      setInstant,
      shortcut: platform.isApple ? "⌘B" : t("Ctrl+B"),
      keyshortcuts: `${platform.modKey}+B`,
    }),
    [open, setOpen, toggle, panelId, indicatorId, instant, platform],
  );

  return (
    <SidebarContext.Provider value={ctx}>
      <Tooltip.Provider delay={300} closeDelay={0}>
        <div
          data-slot="sidebar-wrapper"
          style={{ "--sidebar-width": "16rem", "--sidebar-width-icon": "3rem", ...style } as React.CSSProperties}
          className={cn("group/sidebar-wrapper flex min-h-svh w-full", className)}
          {...props}
        >
          {children}
        </div>
      </Tooltip.Provider>
    </SidebarContext.Provider>
  );
}

type SidebarProps = React.ComponentProps<"div"> & { side?: "left" | "right" };

/**
 * The panel keeps its full width at all times. Collapsing moves a clip-path edge on the settle spring and a
 * border line rides that edge by transform, so the large surface never animates width. The space it
 * reserves in the layout changes in one step, and SidebarInset glides to its new place by FLIP.
 */
function Sidebar({ side = "left", className, children, onKeyDownCapture, onPointerDownCapture, ...props }: SidebarProps) {
  const { state, panelId, setInstant } = useSidebar();
  return (
    <div
      data-slot="sidebar"
      data-state={state}
      data-side={side}
      className={cn("group/sidebar relative shrink-0 text-sidebar-foreground", side === "right" && "order-last")}
    >
      <div
        aria-hidden="true"
        className="h-full w-(--sidebar-width) group-data-[state=collapsed]/sidebar:w-(--sidebar-width-icon)"
      />
      <div
        id={panelId}
        data-slot="sidebar-panel"
        onKeyDownCapture={(event) => {
          if (event.key === "Enter" || event.key === " ") setInstant(true);
          onKeyDownCapture?.(event);
        }}
        onPointerDownCapture={(event) => {
          setInstant(false);
          onPointerDownCapture?.(event);
        }}
        className={cn(
          "absolute inset-y-0 z-10 w-(--sidebar-width)",
          side === "left" ? "left-0" : "right-0",
          "transition-[clip-path] duration-(--etro-dur-settle) ease-settle [clip-path:inset(0)]",
          side === "left"
            ? "group-data-[state=collapsed]/sidebar:[clip-path:inset(0_calc(var(--sidebar-width)-var(--sidebar-width-icon))_0_0)]"
            : "group-data-[state=collapsed]/sidebar:[clip-path:inset(0_0_0_calc(var(--sidebar-width)-var(--sidebar-width-icon)))]",
        )}
        {...props}
      >
        <div
          className={cn(
            "sticky top-0 flex h-full max-h-svh w-full flex-col overflow-x-hidden overflow-y-auto bg-sidebar",
            className,
          )}
        >
          {children}
        </div>
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-0 w-px bg-sidebar-border transition-transform duration-(--etro-dur-settle) ease-settle",
            side === "left"
              ? "left-0 translate-x-[calc(var(--sidebar-width)-1px)] group-data-[state=collapsed]/sidebar:translate-x-[calc(var(--sidebar-width-icon)-1px)]"
              : "right-0 -translate-x-[calc(var(--sidebar-width)-1px)] group-data-[state=collapsed]/sidebar:-translate-x-[calc(var(--sidebar-width-icon)-1px)]",
          )}
        />
      </div>
    </div>
  );
}

/** The icon's chevron folds flat and opens the other way as the panel tucks in or comes back. */
function SidebarTrigger({ className, onClick, ...props }: React.ComponentProps<"button">) {
  const t = useEtroMessages(i18n);
  const { open, toggle, panelId, shortcut, keyshortcuts } = useSidebar();
  return (
    <button
      type="button"
      data-slot="sidebar-trigger"
      aria-label={t("Toggle sidebar")}
      aria-expanded={open}
      aria-controls={panelId}
      aria-keyshortcuts={keyshortcuts}
      title={t("Toggle sidebar ({shortcut})", { shortcut })}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) toggle();
      }}
      className={cn(
        "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground outline-none pressable hover:bg-accent focus-visible:focus-ring",
        className,
      )}
      {...props}
    >
      <MorphIcon forms={sidebarForms} state={open ? "open" : "closed"} className="size-4" aria-hidden="true" />
    </button>
  );
}

export type SidebarInsetProps = React.ComponentProps<typeof motion.main> & {
  /**
   * The element the page area renders as. It is `main` by default, the page's main landmark. Pass `div` (or
   * `section`) when the sidebar sits inside a page that already has its own `main`, such as an app shell embedded in
   * a docs page, so the page keeps exactly one main landmark.
   */
  as?: "main" | "div" | "section";
};

const INSET_TAGS = { main: motion.main, div: motion.div, section: motion.section } as const;

function SidebarInset({ as = "main", className, ...props }: SidebarInsetProps) {
  const { state } = useSidebar();
  // The page reflows into the space the panel gives up or takes, on the same settle spring as the edge.
  const settle = useSpring("settle");
  const Tag = INSET_TAGS[as] as typeof motion.main;
  return (
    <Tag
      data-slot="sidebar-inset"
      layout="position"
      layoutDependency={state}
      transition={settle}
      className={cn("relative flex min-w-0 flex-1 flex-col bg-background", className)}
      {...props}
    />
  );
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-header" className={cn("flex flex-col gap-2 p-2", className)} {...props} />;
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-footer" className={cn("mt-auto flex flex-col gap-2 p-2", className)} {...props} />;
}

function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-content" className={cn("flex min-h-0 flex-1 flex-col gap-2", className)} {...props} />;
}

function SidebarSeparator({ className, ...props }: React.ComponentProps<"hr">) {
  return <hr data-slot="sidebar-separator" className={cn("mx-2 border-sidebar-border", className)} {...props} />;
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-group" className={cn("relative flex w-full min-w-0 flex-col p-2", className)} {...props} />;
}

/** Labels that make no sense in the rail fade out. They stay in the accessibility tree as group names. */
const fadeInRail =
  "transition-opacity duration-(--etro-dur-fast) ease-out group-data-[state=expanded]/sidebar:delay-75 group-data-[state=collapsed]/sidebar:opacity-0";

function SidebarGroupLabel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group-label"
      className={cn(
        "flex h-7 shrink-0 items-center rounded-md px-2 text-meta font-medium text-muted-foreground",
        fadeInRail,
        className,
      )}
      {...props}
    />
  );
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return <ul data-slot="sidebar-menu" className={cn("flex w-full min-w-0 flex-col gap-0.5", className)} {...props} />;
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return <li data-slot="sidebar-menu-item" className={cn("group/menu-item relative", className)} {...props} />;
}

type SidebarMenuButtonProps = useRender.ComponentProps<"button"> & {
  /** The current page. The selection tint glides here from the previous active item. */
  isActive?: boolean;
  /** Shown beside the rail when the sidebar is collapsed. Usually the item's label. */
  tooltip?: React.ReactNode;
};

/**
 * A row in the sidebar. In the rail it shrinks to its icon and the label fades behind a soft mask; the
 * label stays in the accessible name. Pass `render={<a href="..." />}` for links.
 */
function SidebarMenuButton({ className, render, ref, isActive, tooltip, children, ...props }: SidebarMenuButtonProps) {
  const { state, indicatorId, instant } = useSidebar();
  const seat = useSeat();
  const button = useRender({
    defaultTagName: "button",
    render,
    ref,
    props: {
      "data-slot": "sidebar-menu-button",
      "data-active": isActive || undefined,
      "aria-current": isActive ? "page" : undefined,
      ...(render ? {} : { type: "button" }),
      ...props,
      className: cn(
        "relative isolate flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-ui text-sidebar-foreground outline-none",
        // Hover is the neutral tint. The current page is the selection tint and a heavier label, never an edge bar.
        "transition-colors duration-(--etro-dur-fast) ease-out hover:bg-sidebar-accent focus-visible:focus-ring-inset",
        "data-active:font-medium data-active:hover:bg-transparent",
        "group-data-[state=collapsed]/sidebar:w-8 group-data-[state=collapsed]/sidebar:px-2",
        "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg:not([class*='text-'])]:text-muted-foreground data-active:[&_svg:not([class*='text-'])]:text-sidebar-foreground",
        "[&>span:not([data-slot])]:min-w-0 [&>span:not([data-slot])]:flex-1 [&>span:not([data-slot])]:truncate [&>span:not([data-slot])]:[mask-image:linear-gradient(to_right,black_calc(100%-12px),transparent)]",
        "[&>span:not([data-slot])]:transition-opacity [&>span:not([data-slot])]:duration-(--etro-dur-fast) group-data-[state=expanded]/sidebar:[&>span:not([data-slot])]:delay-75 group-data-[state=collapsed]/sidebar:[&>span:not([data-slot])]:opacity-0",
        className,
      ),
      children: (
        <>
          {isActive ? (
            <motion.span
              data-slot="sidebar-active-indicator"
              layoutId={indicatorId}
              aria-hidden="true"
              transition={instant ? { duration: 0 } : seat}
              style={{ borderRadius: 6 }}
              className="absolute inset-0 -z-10 bg-selected"
            />
          ) : null}
          {children}
        </>
      ),
    },
  });
  if (!tooltip) return button;
  return (
    <Tooltip.Root disabled={state !== "collapsed"}>
      <Tooltip.Trigger render={button} />
      <Tooltip.Portal>
        <Tooltip.Positioner side="right" sideOffset={10} className="z-50">
          <Tooltip.Popup
            data-slot="sidebar-tooltip"
            className="move-reveal-blur rounded-md bg-foreground px-2 py-1 text-meta font-medium text-background shadow-float"
          >
            {tooltip}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function SidebarMenuBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="sidebar-menu-badge"
      className={cn(
        "pointer-events-none ml-auto flex h-5 min-w-5 items-center justify-center rounded-sm px-1 text-meta font-medium text-muted-foreground tabular-nums",
        "group-data-[state=collapsed]/sidebar:hidden",
        className,
      )}
      {...props}
    />
  );
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
};
