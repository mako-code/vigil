"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { Roll } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** empty-state's words in German, keyed by the English it writes. */
const i18n = defineMessages("empty-state", {
  de: {
    "The first item": "Der erste Eintrag",
  },
});

function EmptyState({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-state"
      className={cn("flex min-w-0 flex-1 flex-col items-center justify-center gap-6 rounded-xl p-8 text-center text-balance md:p-12", className)}
      {...props}
    />
  );
}

function EmptyStateHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-state-header" className={cn("flex max-w-sm flex-col items-center gap-2", className)} {...props} />;
}

/**
 * The slot for the view's one drawing. Put a spot illustration here, the one that says why this view is empty, such
 * as `<NoResultsIllustration />` from `illustrations-empty`. Leave it out rather than stack a second mark.
 */
function EmptyStateMedia({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-state-media" className={cn("mb-2 flex shrink-0 items-center justify-center", className)} {...props} />;
}

function EmptyStateTitle({ className, ...props }: React.ComponentProps<"h3">) {
  // text-display stays outside cn(): tailwind-merge would read it as a text color and drop it.
  return <h3 data-slot="empty-state-title" className={`text-display ${cn("text-xl text-foreground", className)}`} {...props} />;
}

function EmptyStateDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="empty-state-description"
      className={cn("text-body text-muted-foreground [&>a]:text-mark [&>a]:underline [&>a]:underline-offset-4", className)}
      {...props}
    />
  );
}

function EmptyStateActions({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-state-actions" className={cn("flex flex-wrap items-center justify-center gap-2", className)} {...props} />;
}

export type EmptyStateFutureProps = Omit<React.ComponentProps<"ul">, "children"> & {
  /** How many rows to come to sketch. Three reads as a list; more crowds the view. */
  rows?: number;
  /** The first real row. Given, the top outline becomes it in place: its edge draws closed and its words roll in. */
  first?: { title: React.ReactNode; meta?: React.ReactNode; icon?: React.ReactNode } | null;
};

/**
 * The faint future: dashed hairline outlines of the rows that will be here, fainter as they go. Creating the first one
 * turns the top outline into it in place, so you see the list begin. The outlines are hidden from assistive
 * technology until one is real.
 */
function EmptyStateFuture({ rows = 3, first, className, ...props }: EmptyStateFutureProps) {
  const t = useEtroMessages(i18n);
  return (
    <ul
      data-slot="empty-state-future"
      aria-label={first ? t("The first item") : undefined}
      aria-hidden={first ? undefined : true}
      className={cn("grid w-full max-w-md gap-2 text-left", className)}
      {...props}
    >
      {Array.from({ length: rows }, (_, i) => {
        const real = i === 0 && first ? first : null;
        return (
          <li
            key={i}
            data-slot="empty-state-future-row"
            data-real={real ? "" : undefined}
            style={real ? undefined : { opacity: 1 - i * 0.3 }}
            className={cn(
              "relative flex h-13 items-center gap-3 rounded-lg px-3",
              real ? "bg-card" : "border border-dashed border-border-strong",
            )}
          >
            {real ? <ClosingEdge /> : null}
            <span aria-hidden="true" className={cn("grid size-7 shrink-0 place-items-center rounded-full text-mark [&_svg]:size-4", real ? "bg-mark-wash" : "border border-dashed border-border-strong")}>
              {real?.icon}
            </span>
            <span className={cn("grid min-w-0 flex-1", !real && "gap-1.5")}>
              {real ? (
                <>
                  <span className="truncate text-ui font-medium">
                    <Roll k="title" nowrap>
                      {real.title}
                    </Roll>
                  </span>
                  {real.meta ? (
                    <span className="truncate text-meta text-muted-foreground">
                      <Roll k="meta" nowrap>
                        {real.meta}
                      </Roll>
                    </span>
                  ) : null}
                </>
              ) : (
                <>
                  <span className="block h-1.5 rounded-full bg-border" style={{ width: `${58 - i * 9}%` }} />
                  <span className="block h-1.5 rounded-full bg-border" style={{ width: `${34 - i * 5}%` }} />
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The real row's edge: dashes give way to a line that draws itself closed round the row. */
function ClosingEdge() {
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <rect
        x="0.5"
        y="0.5"
        rx="7.5"
        pathLength={1}
        fill="none"
        strokeDasharray="1 1"
        className="stroke-border-strong [stroke-dashoffset:0] [transition:stroke-dashoffset_calc(var(--etro-dur-draw)*1.8)_cubic-bezier(0.2,0,0,1)] starting:[stroke-dashoffset:1] reduced:transition-none"
        style={{ width: "calc(100% - 1px)", height: "calc(100% - 1px)" }}
      />
    </svg>
  );
}

export {
  EmptyState,
  EmptyStateActions,
  EmptyStateDescription,
  EmptyStateFuture,
  EmptyStateHeader,
  EmptyStateMedia,
  EmptyStateTitle,
};
