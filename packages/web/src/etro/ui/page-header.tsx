"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { BreadcrumbTrail, type BreadcrumbEntry } from "@/etro/ui/breadcrumb";
import { StatusMark, type MarkStatus } from "@/etro/ui/status-mark";
import { Tabs, TabsList, TabsTrigger } from "@/etro/ui/tabs";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** page-header's words in German, keyed by the English it writes. */
const i18n = defineMessages("page-header", {
  de: {
    "Page sections": "Seitenabschnitte",
  },
});

export type PageHeaderTab = { id: string; label: string; count?: number };

export type PageHeaderProps = Omit<React.ComponentProps<"header">, "title"> & {
  /** The way back: the pages above this one. */
  trail?: BreadcrumbEntry[];
  title: React.ReactNode;
  /** A run state beside the title: a mark plus words. */
  status?: { status: MarkStatus; label?: string };
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  tabs?: PageHeaderTab[];
  tab?: string;
  onTabChange?: (id: string) => void;
  /** The scroll box the header sits in. It is told when the title leaves and comes back. */
  scroller?: React.RefObject<HTMLElement | null>;
  /** Called when the title scrolls under the top bar and back: pass it to TopBar's titleShown, negated. */
  onTitleShownChange?: (shown: boolean) => void;
  /** How far below the scroll box's top the tab row sticks, in px: the top bar's height. */
  stickTo?: number;
  /** Your router's link, such as `<Link href="" />`, so the trail's links move within the app instead of loading the page. */
  linkRender?: React.ReactElement;
};

/**
 * A page header: the trail back, the title with its status, meta and actions, and the page's tabs beneath. When the
 * title scrolls under the top bar, the header tells the bar, which rolls the title into its middle; the tab row stays
 * pinned under the bar with the actions at its end, so they never leave. The tab line glides edge first.
 */
function PageHeader({
  trail,
  title,
  status,
  meta,
  actions,
  tabs,
  tab,
  onTabChange,
  scroller,
  onTitleShownChange,
  stickTo = 56,
  linkRender,
  className,
  ...props
}: PageHeaderProps) {
  const tr = useEtroMessages(i18n);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const report = React.useRef(onTitleShownChange);
  React.useEffect(() => {
    report.current = onTitleShownChange;
  });
  React.useEffect(() => {
    const el = heading.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => report.current?.(!!entry?.isIntersecting), {
      root: scroller?.current ?? null,
      // The bar covers the top of the scroll box, so the title counts as gone once it is under it.
      rootMargin: `-${stickTo}px 0px 0px 0px`,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scroller, stickTo]);

  const value = tab ?? tabs?.[0]?.id;
  const bar = !!(tabs?.length || actions);
  // The chosen tab is always in view: on the first paint, when the tab changes, and when the row changes width, as
  // on a phone turned sideways. The row scrolls itself, so the page around it never moves.
  const list = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const row = list.current;
    if (!row) return;
    const reveal = () => {
      const chosen = row.querySelector<HTMLElement>("[role=tab][data-active]");
      if (!chosen || row.scrollWidth <= row.clientWidth) return;
      // The tab's box in the row's scrolled content, from layout, so a press's scale never skews it.
      const start = chosen.offsetLeft;
      const end = start + chosen.offsetWidth;
      const pad = 16;
      if (start - pad < row.scrollLeft) row.scrollLeft = Math.max(0, start - pad);
      else if (end + pad > row.scrollLeft + row.clientWidth) row.scrollLeft = end + pad - row.clientWidth;
    };
    reveal();
    let width = row.clientWidth;
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (row.clientWidth === width) return;
            width = row.clientWidth;
            reveal();
          });
    ro?.observe(row);
    // The face arriving widens the labels after the first paint.
    let live = true;
    void document.fonts?.ready.then(() => live && reveal());
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [value, tabs?.length]);
  return (
    <>
      <header data-slot="page-header" className={cn("grid gap-2 px-5 pt-4", className)} {...props}>
        {trail?.length ? <BreadcrumbTrail items={trail} maxItems={4} linkRender={linkRender} className="-ml-1" /> : null}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 ref={heading} data-slot="page-header-title" className="min-w-0 text-display text-2xl text-foreground">
            {title}
          </h1>
          {status ? <StatusMark variant="chip" status={status.status} labels={status.label ? { [status.status]: status.label } : undefined} /> : null}
        </div>
        {meta ? <div data-slot="page-header-meta" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui text-muted-foreground">{meta}</div> : null}
      </header>
      {/* The tab row sticks under the bar, and the actions ride at its end. Where both don't fit, as on a phone, the
          actions step up onto a line of their own and the tabs keep the whole width on the border. The bar is never
          shorter than a line of actions, so the title and the facts sit in the same place whether a page has
          actions, tabs or both. A page with neither draws no bar and no rule: space sets the header off. */}
      {bar ? (
        <div
          data-slot="page-header-bar"
          data-pinned="true"
          style={{ top: stickTo - 12 }}
          className="sticky z-10 flex min-h-[calc(3rem+1px)] min-w-0 flex-wrap-reverse items-end gap-x-3 border-b border-border bg-background px-5 pt-2"
        >
          {tabs?.length ? (
            <Tabs value={value} onValueChange={(v) => onTabChange?.(String(v))} className="min-w-0 flex-1 basis-60">
              {/* The selection line runs in the list's own lane, just above the bar's line, as in every underline list. The
                  tabs stay one row that scrolls sideways, so a phone swipes through them rather than stacking 2 or 3 lines. */}
              <TabsList ref={list} variant="underline" aria-label={tr("Page sections")} className="max-w-full flex-nowrap overflow-x-auto border-b-0 [scrollbar-width:none]">
                {tabs.map((t) => (
                  <TabsTrigger key={t.id} value={t.id} className="shrink-0 gap-1.5">
                    {t.label}
                    {t.count !== undefined ? <span className="text-meta text-muted-foreground tabular-nums">{t.count}</span> : null}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : (
            <span className="flex-1" />
          )}
          {actions ? (
            // Too long for the line, as on a phone or in a longer language, the actions wrap onto more lines at its end
            // instead of running past the edge.
            <div data-slot="page-header-actions" className="ms-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-2 pb-2">
              {actions}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export { PageHeader };
