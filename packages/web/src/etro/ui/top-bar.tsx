"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { CommandBarField, type CommandBarFieldProps } from "@/etro/ui/command-bar";
import { Roll } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** top-bar's words in German, keyed by the English it writes. */
const i18n = defineMessages("top-bar", {
  de: {
    "App": "App",
  },
});

type TopBarContext = { compact: boolean };
const Context = React.createContext<TopBarContext>({ compact: false });

/** True when the bar is narrower than `compactBelow`: its controls take their compact forms. */
export function useTopBarCompact(): boolean {
  return React.useContext(Context).compact;
}

/** The nearest ancestor that scrolls, which the bar watches when no scroller is given. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const oy = getComputedStyle(node).overflowY;
    if (oy === "auto" || oy === "scroll") return node;
  }
  return null;
}

export type TopBarProps = Omit<React.ComponentProps<"header">, "title"> & {
  /** The scroll box under the bar. The bar condenses once it scrolls. Defaults to the nearest one that scrolls. */
  scroller?: React.RefObject<HTMLElement | null>;
  /** Left: the sidebar toggle and the workspace. */
  start?: React.ReactNode;
  /** The middle at rest, usually the breadcrumbs. */
  trail?: React.ReactNode;
  /** The page's own title, which rolls into the middle once the page header has scrolled away. */
  title?: React.ReactNode;
  /** Shows the title in place of the trail. Page header's onTitleShownChange sets it. */
  titleShown?: boolean;
  /** Right: search, notifications and the account. */
  end?: React.ReactNode;
  /** Along the bar's foot: the route's loading line and the environment's band. */
  foot?: React.ReactNode;
  /** Names the bar's landmark. */
  label?: string;
  /** Below this width, in px, of the bar itself, its controls take their compact forms. */
  compactBelow?: number;
};

/**
 * The top bar. Put it first inside the scroll box it watches: it sticks, and the page scrolls under it. At rest it is
 * tall and quiet, with no line under it. Once the page scrolls it condenses: its ground closes up 12px from below by a
 * clip, its row lifts 6px and its foot draws a hairline from the left, all by transform and clip, so nothing under it
 * reflows. When the page header scrolls away, the trail rolls up and the page's title rolls in.
 */
function TopBar({ scroller, start, trail, title, titleShown = false, end, foot, label: labelProp, compactBelow = 560, className, ref, ...props }: TopBarProps) {
  const t = useEtroMessages(i18n);
  const label = labelProp === undefined ? t("App") : labelProp;
  const host = React.useRef<HTMLElement | null>(null);
  const [condensed, setCondensed] = React.useState(false);
  const [compact, setCompact] = React.useState(false);

  React.useEffect(() => {
    const el = scroller?.current ?? scrollParent(host.current);
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      setCondensed(el.scrollTop > 4);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [scroller]);

  // The controls answer the bar's own width, so it fits beside a sidebar and an inspector.
  React.useLayoutEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => setCompact(el.clientWidth < compactBelow);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compactBelow]);

  const setRef = (el: HTMLElement | null) => {
    host.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };
  const value = React.useMemo(() => ({ compact }), [compact]);

  return (
    <Context.Provider value={value}>
      <header
        ref={setRef}
        aria-label={label}
        data-slot="top-bar"
        data-condensed={condensed || undefined}
        data-compact={compact || undefined}
        className={cn("group/top-bar sticky top-0 z-20 h-14 shrink-0", className)}
        {...props}
      >
        <span
          aria-hidden="true"
          data-slot="top-bar-ground"
          className="absolute inset-0 bg-background [clip-path:inset(0_0_0_0)] [transition:clip-path_var(--etro-dur-morph)_var(--etro-spring-morph)] group-data-condensed/top-bar:[clip-path:inset(0_0_12px_0)]"
        />
        <div
          data-slot="top-bar-row"
          className="relative flex h-14 items-center gap-2 px-3 [transition:translate_var(--etro-dur-morph)_var(--etro-spring-morph)] group-data-condensed/top-bar:-translate-y-1.5"
        >
          {start ? (
            <div data-slot="top-bar-start" className="flex shrink-0 items-center gap-1">
              {start}
            </div>
          ) : null}
          <div data-slot="top-bar-middle" className="flex min-w-0 flex-1 items-center overflow-hidden">
            {title ? (
              <Roll k={titleShown ? "title" : "trail"} nowrap className="min-w-0">
                {titleShown ? <span className="block min-w-0 truncate text-title">{title}</span> : trail}
              </Roll>
            ) : (
              trail
            )}
          </div>
          {end ? (
            <div data-slot="top-bar-end" className="flex shrink-0 items-center gap-1">
              {end}
            </div>
          ) : null}
        </div>
        <div
          data-slot="top-bar-foot"
          className="absolute inset-x-0 top-[55px] h-px [transition:translate_var(--etro-dur-morph)_var(--etro-spring-morph)] group-data-condensed/top-bar:-translate-y-3"
        >
          <span
            aria-hidden="true"
            data-slot="top-bar-line"
            className="absolute inset-0 origin-left scale-x-0 bg-border [transition:scale_var(--etro-dur-draw)_cubic-bezier(0.2,0,0,1)] group-data-condensed/top-bar:scale-x-100"
          />
          {foot}
        </div>
      </header>
    </Context.Provider>
  );
}

/** The search field in the bar. It takes its compact form, an icon button, when the bar is narrow. */
function TopBarSearch({ compact, ...props }: CommandBarFieldProps) {
  const narrow = useTopBarCompact();
  return <CommandBarField compact={compact ?? narrow} {...props} />;
}

export { TopBar, TopBarSearch };
