"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { boxOf, Glide, useSeat } from "@/etro/ui/glide";
import { RollNumber } from "@/etro/ui/roll";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** bottom-tabs's words in German, keyed by the English it writes. */
const i18n = defineMessages("bottom-tabs", {
  de: {
    "Primary": "Hauptnavigation",
    ", {badge} new": ", {badge} neu",
  },
});

export type BottomTab = {
  id: string;
  label: string;
  /** The tab's icon. A function is given whether the tab is current, so an Etro icon can play its open form. */
  icon: React.ReactNode | ((current: boolean) => React.ReactNode);
  /** A count of new things, read as "3 new". */
  badge?: number;
};

export type BottomTabsProps = Omit<React.ComponentProps<"nav">, "onChange"> & {
  tabs: BottomTab[];
  value: string;
  onValueChange: (id: string) => void;
  /** Tapping the current tab again, which usually scrolls its page to the top. */
  onReselect?: (id: string) => void;
  label?: string;
};

/**
 * A bottom tab bar for phones. A lavender line along the bar's top edge glides edge first to the chosen tab, and the
 * chosen icon takes its open form. Each tab strikes toward the touch, and a badge's count rolls. The bar keeps clear
 * of the phone's home indicator.
 */
function BottomTabs({ tabs, value, onValueChange, onReselect, label: labelProp, className, ...props }: BottomTabsProps) {
  const tr = useEtroMessages(i18n);
  const label = labelProp === undefined ? tr("Primary") : labelProp;
  const row = React.useRef<HTMLDivElement>(null);
  const glide = useSeat(row, value, (root) => {
    const el = root.querySelector<HTMLElement>(`[data-tab="${CSS.escape(value)}"]`);
    if (!el) return null;
    const box = boxOf(el, {}, root);
    const inset = Math.max(0, (box.r - box.l - 28) / 2);
    return { l: box.l + inset, r: box.r - inset, t: 0, b: 2 };
  });
  return (
    <nav aria-label={label} data-slot="bottom-tabs" className={cn("shrink-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]", className)} {...props}>
      <div ref={row} className="relative isolate flex h-14 items-stretch px-1">
        <Glide glide={glide} kind="line" slot="bottom-tabs-line" className="z-10" />
        {tabs.map((t) => (
          <Tab key={t.id} tab={t} current={t.id === value} onPress={() => (t.id === value ? onReselect?.(t.id) : onValueChange(t.id))} />
        ))}
      </div>
    </nav>
  );
}

function Tab({ tab, current, onPress }: { tab: BottomTab; current: boolean; onPress: () => void }) {
  const t = useEtroMessages(i18n);
  const surface = useSurface<HTMLButtonElement>({ keys: [" ", "Enter"] });
  return (
    <button
      ref={surface}
      type="button"
      data-tab={tab.id}
      data-slot="bottom-tabs-tab"
      aria-current={current ? "page" : undefined}
      onClick={onPress}
      className="group/tab etro-host etro-press relative flex h-10 min-w-0 flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 self-center rounded-md text-meta font-medium text-muted-foreground outline-none [--etro-r:6px] hover:text-foreground aria-[current=page]:text-foreground [&_svg]:size-5"
    >
      <Trace rim={false} />
      <span className="relative grid size-5 place-items-center group-aria-[current=page]/tab:text-mark">
        {typeof tab.icon === "function" ? tab.icon(current) : tab.icon}
        {tab.badge ? (
          <span aria-hidden="true" className="absolute -top-1 -right-2 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-meta leading-none font-medium text-background">
            <RollNumber value={tab.badge} />
          </span>
        ) : null}
      </span>
      <span className="max-w-full truncate px-1">{tab.label}</span>
      {tab.badge ? <span className="sr-only">{t(", {badge} new", { badge: tab.badge })}</span> : null}
    </button>
  );
}

export { BottomTabs };
