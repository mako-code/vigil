"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { Glide, boxOf, useMarkedGlide } from "@/etro/ui/glide";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";

type TabsVariant = "pill" | "underline";

const TabsVariantContext = React.createContext<TabsVariant>("pill");
/** The chosen tab's value, for a strip of panels that glides to it. */
const TabsValueContext = React.createContext<unknown>(undefined);
/** True inside a TabsStrip: its panels sit side by side instead of crossing in one cell. */
const TabsStripContext = React.createContext(false);

function Tabs({ className, value, defaultValue, onValueChange, ...props }: BaseTabs.Root.Props) {
  // The chosen value, kept beside Base UI's own, so a strip of panels knows where to glide.
  const [own, setOwn] = React.useState<unknown>(defaultValue);
  const current = value !== undefined ? value : own;
  return (
    <TabsValueContext.Provider value={current}>
      <BaseTabs.Root
        data-slot="tabs"
        value={value}
        defaultValue={defaultValue}
        onValueChange={(next, details) => {
          if (value === undefined) setOwn(next);
          onValueChange?.(next, details);
        }}
        className={cn(
          // Panels share one grid cell, so the leaving and the arriving panel overlap while they cross.
          "group/tabs grid grid-cols-1 content-start gap-3",
          "data-[orientation=vertical]:grid-cols-[auto_minmax(0,1fr)] data-[orientation=vertical]:gap-5",
          className,
        )}
        {...props}
      />
    </TabsValueContext.Provider>
  );
}

type TabsListProps = BaseTabs.List.Props & {
  /** "pill" sets the chosen tab on a chip edged in lavender in a quiet track. "underline" draws a 2px lavender line under it. */
  variant?: TabsVariant;
};

/**
 * The chosen tab's indicator glides edge first: its leading edge on the glide spring and its trailing edge on the
 * trail spring, so it stretches toward the new tab and seats exactly. Arrow keys glide it as the pointer does.
 */
function TabsList({ className, variant = "pill", children, ref, ...props }: TabsListProps) {
  const [list, setList] = React.useState<HTMLDivElement | null>(null);
  const glide = useMarkedGlide(list, "[role=tab][data-active]", "data-active", (tab, root) => {
    if (variant === "pill") return boxOf(tab, {}, root);
    const vertical = root.getAttribute("data-orientation") === "vertical";
    const box = boxOf(tab, vertical ? { t: 6, b: 6 } : { l: 8, r: 8 }, root);
    // A wrapping list can have several rows. Keep the line under the chosen tab's own row.
    const edge = Math.min(box.b, root.clientHeight - 2);
    return vertical ? { ...box, l: 0, r: 2 } : { ...box, t: edge, b: edge + 2 };
  });
  return (
    <TabsVariantContext.Provider value={variant}>
      <BaseTabs.List
        data-slot="tabs-list"
        data-variant={variant}
        ref={mergeRefs(setList, ref) as React.Ref<HTMLDivElement>}
        className={cn(
          "relative isolate flex w-fit max-w-full flex-wrap items-center text-muted-foreground",
          "data-[orientation=vertical]:flex-col data-[orientation=vertical]:flex-nowrap data-[orientation=vertical]:items-stretch",
          variant === "pill" && "gap-0.5 rounded-lg bg-muted p-0.5 inset-ring inset-ring-border",
          // The 2px line runs in a 2px lane between the tabs and the list's own line, so no tab sits on that line.
          variant === "underline" && "gap-1 border-b border-border pb-0.5 data-[orientation=vertical]:border-b-0 data-[orientation=vertical]:border-l data-[orientation=vertical]:pb-0 data-[orientation=vertical]:pl-0.5",
          className,
        )}
        {...props}
      >
        <Glide glide={glide} kind={variant === "pill" ? "chip" : "line"} slot="tabs-indicator" className={variant === "pill" ? "-z-10" : "z-10"} />
        {children}
      </BaseTabs.List>
    </TabsVariantContext.Provider>
  );
}

/**
 * A tab. Pointed at, it takes the neutral wash and its words the foreground; a press snaps it down toward the
 * contact and springs back; focus draws the ring round it. The chosen tab's words take the foreground and its icon
 * the lavender.
 */
function TabsTrigger({ className, children, ref, ...props }: BaseTabs.Tab.Props) {
  const variant = React.useContext(TabsVariantContext);
  const surface = useSurface<HTMLElement>({ keys: [" ", "Enter"] });
  return (
    <BaseTabs.Tab
      data-slot="tabs-trigger"
      className={cn(
        "etro-host etro-press relative inline-flex max-w-full min-w-6 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-ui font-medium select-none [overflow-wrap:anywhere] [--etro-r:6px]",
        "outline-none hover:text-foreground data-active:text-foreground",
        "data-disabled:cursor-not-allowed data-disabled:opacity-50",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg]:transition-colors [&_svg]:duration-(--etro-dur-fade) data-active:[&_svg:not([class*='text-'])]:text-mark",
        variant === "pill" ? "min-h-7 px-3" : "min-h-8 px-2 hover:bg-accent",
        "group-data-[orientation=vertical]/tabs:justify-start",
        className,
      )}
      {...props}
      ref={mergeRefs(surface, ref) as React.Ref<HTMLButtonElement>}
    >
      <Trace rim={false} />
      {children}
    </BaseTabs.Tab>
  );
}

/**
 * The arriving panel slides 18px in from the side of the chosen tab on the glide spring while the leaving panel
 * goes the other way, so the motion tells which way through the tabs you went. Under reduced motion they cross-fade.
 */
function TabsContent({ className, ...props }: BaseTabs.Panel.Props) {
  const strip = React.useContext(TabsStripContext);
  if (strip)
    return (
      <BaseTabs.Panel
        data-slot="tabs-content"
        className={cn(
          "min-w-0 rounded-md text-ui outline-none focus-visible:focus-ring",
          // The panel that leaves stays drawn for as long as the strip glides past it: Base UI keeps a closing panel
          // until its own transition ends, and this one changes nothing anyone can see.
          "transition-[opacity] duration-(--etro-dur-glide) data-ending-style:opacity-[0.999] reduced:transition-none",
          className,
        )}
        {...props}
      />
    );
  return (
    <BaseTabs.Panel
      data-slot="tabs-content"
      className={cn(
        "col-start-1 row-start-2 min-w-0 rounded-md text-ui outline-none focus-visible:focus-ring",
        "group-data-[orientation=vertical]/tabs:col-start-2 group-data-[orientation=vertical]/tabs:row-start-1",
        "[transition:opacity_160ms_ease-out,translate_var(--etro-dur-glide)_var(--etro-spring-glide)]",
        "data-ending-style:pointer-events-none data-ending-style:[transition:opacity_var(--etro-dur-exit)_ease-in,translate_var(--etro-dur-glide)_var(--etro-spring-glide)]",
        "data-starting-style:opacity-0 data-ending-style:opacity-0",
        "data-starting-style:data-[activation-direction=right]:translate-x-[calc(18px*var(--etro-reach))] data-starting-style:data-[activation-direction=left]:-translate-x-[calc(18px*var(--etro-reach))]",
        "data-ending-style:data-[activation-direction=right]:-translate-x-[calc(18px*var(--etro-reach))] data-ending-style:data-[activation-direction=left]:translate-x-[calc(18px*var(--etro-reach))]",
        "data-starting-style:data-[activation-direction=down]:translate-y-[calc(12px*var(--etro-reach))] data-starting-style:data-[activation-direction=up]:-translate-y-[calc(12px*var(--etro-reach))]",
        "data-ending-style:data-[activation-direction=down]:-translate-y-[calc(12px*var(--etro-reach))] data-ending-style:data-[activation-direction=up]:translate-y-[calc(12px*var(--etro-reach))]",
        className,
      )}
      {...props}
    />
  );
}

export type TabsStripProps = React.ComponentProps<"div"> & {
  /** The TabsContent panels, in the order of their tabs. */
  children: React.ReactNode;
};

/**
 * The panels as one strip, opt-in. It glides to the chosen tab's panel on the glide spring, and on to the next if
 * you change your mind on the way, from where it is. The leaving panel is drawn until the strip has passed it, then
 * hidden. Under reduced motion the strip lands at once.
 */
function TabsStrip({ className, children, ...props }: TabsStripProps) {
  const current = React.useContext(TabsValueContext);
  const panels = React.Children.toArray(children).filter(React.isValidElement) as React.ReactElement<BaseTabs.Panel.Props>[];
  const at = Math.max(0, panels.findIndex((p) => p.props.value === current));
  return (
    <div
      data-slot="tabs-strip"
      className={cn("col-start-1 row-start-2 min-w-0 overflow-x-clip group-data-[orientation=vertical]/tabs:col-start-2 group-data-[orientation=vertical]/tabs:row-start-1", className)}
      {...props}
    >
      <div
        data-slot="tabs-strip-track"
        className="grid items-start [transition:translate_var(--etro-dur-glide)_var(--etro-spring-glide)] reduced:transition-none"
        style={{ gridTemplateColumns: `repeat(${Math.max(1, panels.length)}, 100%)`, translate: `${-at * 100}% 0` }}
      >
        <TabsStripContext.Provider value={true}>
          {panels.map((panel, i) => (
            // Each panel keeps its own column, shown or not, so the strip's places never shift.
            <div key={panel.key ?? i} data-slot="tabs-strip-cell" className="row-start-1 min-w-0 px-1" style={{ gridColumnStart: i + 1 }}>
              {panel}
            </div>
          ))}
        </TabsStripContext.Provider>
      </div>
    </div>
  );
}

export { Tabs, TabsContent, TabsList, TabsStrip, TabsTrigger };
