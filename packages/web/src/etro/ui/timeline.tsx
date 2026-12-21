"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { CheckIcon } from "@/etro/ui/icons-status";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useParadigm } from "@/etro/lib/motion";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** timeline's words in German, keyed by the English it writes. */
const i18n = defineMessages("timeline", {
  de: {
    "Done": "Fertig",
    "In progress": "Läuft",
    "Upcoming": "Anstehend",
  },
});

/**
 * "static": shown from the start, because it was already on screen or motion is reduced.
 * "waiting": out of view, hidden until it scrolls in. "shown": it has materialized.
 */
type Reveal = "static" | "waiting" | "shown";

/**
 * Items on screen at mount never animate, so nothing flickers after server rendering. An item whose first
 * observation finds it out of view (below the fold, or clipped by a scroll container) hides while nobody can
 * see it, then materializes once it scrolls into view, and stays.
 */
function useReveal(ref: React.RefObject<HTMLElement | null>): Reveal {
  const reduced = useParadigm() === "reduced";
  const [state, setState] = React.useState<Reveal>("static");

  React.useEffect(() => {
    const el = ref.current;
    if (!el || reduced || typeof IntersectionObserver === "undefined") return;
    let first = true;
    const io = new IntersectionObserver(([entry]) => {
      const inView = entry?.isIntersecting ?? true;
      if (first) {
        first = false;
        if (inView) io.disconnect();
        else setState("waiting");
        return;
      }
      if (inView) {
        setState("shown");
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, reduced]);

  return reduced && state === "waiting" ? "static" : state;
}

/** The nearest ancestor that scrolls vertically, or null for the page. */
function scrollParent(el: Element): Element | null {
  for (let a = el.parentElement; a; a = a.parentElement) {
    const { overflowY } = getComputedStyle(a);
    if (overflowY === "auto" || overflowY === "scroll") return a;
  }
  return null;
}

/**
 * Marks the event you are reading: the first item inside a band across the middle of the view. Between items the
 * mark stays where it was, so it never blinks off. One observer serves the whole list.
 */
function useReading(ref: React.RefObject<HTMLOListElement | null>) {
  React.useEffect(() => {
    const list = ref.current;
    if (!list || typeof IntersectionObserver === "undefined") return;
    const items = [...list.querySelectorAll(":scope > [data-slot=timeline-item]")];
    const inBand = new Set<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) inBand.add(e.target);
          else inBand.delete(e.target);
        }
        const reading = items.find((i) => inBand.has(i));
        if (reading) for (const i of items) i.toggleAttribute("data-reading", i === reading);
      },
      { root: scrollParent(list), rootMargin: "-35% 0px -35% 0px" },
    );
    for (const i of items) io.observe(i);
    return () => io.disconnect();
  });
}

/**
 * An ordered list of events, oldest first unless you say otherwise. As you scroll, the marker beside the event
 * nearest the middle of the view fills in and the one you left empties.
 */
function Timeline({ className, ref: outerRef, ...props }: React.ComponentProps<"ol">) {
  const ref = React.useRef<HTMLOListElement>(null);
  useReading(ref);
  return (
    <ol
      ref={mergeRefs(ref, outerRef)}
      data-slot="timeline"
      className={cn("grid", className)}
      {...props}
    />
  );
}

export type TimelineStatus = "done" | "current" | "upcoming";

const STATUS_LABEL: Record<TimelineStatus, string> = { done: msg("Done"), current: msg("In progress"), upcoming: msg("Upcoming") };

type TimelineItemProps = React.ComponentProps<"li"> & {
  /** Where this event stands. Shown by the marker's shape and spoken before the content. */
  status?: TimelineStatus;
  /** Replaces the marker's icon. */
  icon?: React.ReactNode;
  /** Spoken status, such as "Resolved". Defaults to Done, In progress or Upcoming. */
  statusLabel?: string;
};

function TimelineItem({ className, status = "done", icon, statusLabel, children, ref: outerRef, ...props }: TimelineItemProps) {
  const t = useEtroMessages(i18n);
  const ref = React.useRef<HTMLLIElement>(null);
  const reveal = useReveal(ref);

  return (
    <li
      ref={mergeRefs(ref, outerRef)}
      data-slot="timeline-item"
      data-status={status}
      data-reveal={reveal}
      className={cn("group/item relative grid grid-cols-[1.5rem_1fr] gap-x-4 pb-7 last:pb-0", className)}
      {...props}
    >
      {/* The thread to the next event draws down once this one has arrived; past events hold it in the control edge. */}
      <span
        aria-hidden="true"
        className={cn(
          "absolute top-8 bottom-1.5 left-[calc(0.75rem-0.5px)] w-px origin-top bg-border group-last/item:hidden",
          "group-data-[status=done]/item:bg-input",
          "transition-[scale] delay-75 duration-(--etro-dur-settle) ease-settle",
          "group-data-[reveal=waiting]/item:scale-y-0",
        )}
      />
      {/*
        The marker: a hairline ring whose shape says where the event stands, a check for done, a lavender dot for in
        progress and a dashed ring for upcoming. The one you are reading fills in with the selection tint.
      */}
      <span
        data-slot="timeline-marker"
        className={cn(
          "relative isolate mt-0.5 grid size-6 place-items-center rounded-full border bg-card",
          "transition-[opacity,scale] duration-(--etro-dur-reveal) ease-reveal",
          "group-data-[reveal=waiting]/item:scale-75 group-data-[reveal=waiting]/item:opacity-0",
          "group-data-[status=done]/item:border-input group-data-[status=done]/item:text-foreground",
          "group-data-[status=current]/item:border-mark group-data-[status=current]/item:text-mark",
          "group-data-[status=upcoming]/item:border-dashed group-data-[status=upcoming]/item:border-input group-data-[status=upcoming]/item:text-muted-foreground",
          "[&_svg]:size-3.5",
        )}
      >
        <span
          aria-hidden="true"
          data-slot="timeline-marker-fill"
          className={cn(
            "absolute inset-0 -z-10 rounded-full bg-selected",
            "scale-40 opacity-0 transition-[scale,opacity] duration-(--etro-dur-press) ease-press",
            "group-data-reading/item:scale-100 group-data-reading/item:opacity-100",
          )}
        />
        {icon ??
          (status === "done" ? (
            <CheckIcon aria-hidden="true" />
          ) : status === "current" ? (
            <span aria-hidden="true" className="size-2 rounded-full bg-current" />
          ) : null)}
        <span className="sr-only">{statusLabel ?? t(STATUS_LABEL[status])}: </span>
      </span>
      <div
        data-slot="timeline-content"
        className={cn(
          "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1",
          // Arrives like a list item: a short rise with opacity on the settle spring.
          "transition-[opacity,translate] duration-(--etro-dur-settle) ease-settle",
          "group-data-[reveal=waiting]/item:translate-y-(--etro-travel-md) group-data-[reveal=waiting]/item:opacity-0",
        )}
      >
        {children}
      </div>
    </li>
  );
}

function TimelineTime({ className, ...props }: React.ComponentProps<"time">) {
  return (
    <time
      data-slot="timeline-time"
      className={cn("text-meta font-medium text-muted-foreground tabular-nums", className)}
      {...props}
    />
  );
}

function TimelineTitle({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="timeline-title"
      className={cn("text-ui font-medium text-foreground", className)}
      {...props}
    />
  );
}

function TimelineDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="timeline-description"
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

export { Timeline, TimelineDescription, TimelineItem, TimelineTime, TimelineTitle };
