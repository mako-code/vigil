"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Tooltip } from "@base-ui/react/tooltip";
import { useClock, useNowKnown, useNowNear } from "@/etro/hooks/use-now";
import { useProvidedLocale } from "@/etro/lib/etro-locale";
import { leftLong, leftParts, type Part } from "@/etro/lib/time-words";
import { cn } from "@/etro/lib/utils";
import { Roll } from "@/etro/ui/roll";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30.44 * DAY;
const YEAR = 365.25 * DAY;

/**
 * The value and unit to say for a time `diff` ms from now (negative is the past). Under 45 seconds is
 * "now"; then minutes, hours, days, weeks, months and years, each until the next unit reads better. With
 * `seconds`, the last minute counts in seconds instead, and only the last 5 seconds are "now".
 */
export function relativeParts(diff: number, seconds = false): { value: number; unit: Intl.RelativeTimeFormatUnit } {
  const abs = Math.abs(diff);
  const pick = (unit: Intl.RelativeTimeFormatUnit, size: number) => ({ value: Math.round(diff / size) || 0, unit });
  if (seconds && abs < MINUTE) return { value: abs < 5 * SECOND ? 0 : Math.trunc(diff / SECOND) || 0, unit: "second" };
  if (abs < 45 * SECOND) return { value: 0, unit: "second" };
  if (abs < 45 * MINUTE) return pick("minute", MINUTE);
  if (abs < 22 * HOUR) return pick("hour", HOUR);
  if (abs < 6.5 * DAY) return pick("day", DAY);
  if (abs < 4 * WEEK) return pick("week", WEEK);
  if (abs < 11 * MONTH) return pick("month", MONTH);
  return pick("year", YEAR);
}

/** How often the text can change at this distance, so near times update often and old ones rarely. */
export function refreshInterval(diff: number): number {
  const abs = Math.abs(diff);
  if (abs < HOUR) return 15 * SECOND;
  if (abs < DAY) return 5 * MINUTE;
  return HOUR;
}

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();
function relativeFormat(locale: Intl.LocalesArgument, style: Intl.RelativeTimeFormatStyle) {
  const key = `${String(locale ?? "")}|${style}`;
  let f = relativeFormats.get(key);
  if (!f) relativeFormats.set(key, (f = new Intl.RelativeTimeFormat(locale as string | undefined, { numeric: "auto", style })));
  return f;
}

export function formatRelative(
  date: Date,
  now: number,
  locale?: Intl.LocalesArgument,
  style: Intl.RelativeTimeFormatStyle = "long",
) {
  const { value, unit } = relativeParts(date.getTime() - now);
  return relativeFormat(locale, style).format(value, unit);
}

/**
 * The same words in parts, in the reader's language: the count and the words around it, so the count can roll while
 * "minutes ago" holds still. Joined, the parts are exactly what formatRelative says.
 */
export function formatRelativeParts(
  date: Date,
  now: number,
  locale?: Intl.LocalesArgument,
  style: Intl.RelativeTimeFormatStyle = "long",
  seconds = false,
): Part[] {
  const { value, unit } = relativeParts(date.getTime() - now, seconds);
  const seen = new Map<string, number>();
  return relativeFormat(locale, style)
    .formatToParts(value, unit)
    .map((p) => {
      const n = seen.get(p.type) ?? 0;
      seen.set(p.type, n + 1);
      return { id: `${p.type}${n}`, text: p.value };
    });
}

const toDate = (d: Date | string | number) => (d instanceof Date ? d : new Date(d));
const nothing = () => () => {};

/**
 * Words whose parts roll one at a time: only the part that changed moves, inside its own line. Too narrow for the
 * words, as in a longer language, they wrap between their parts, and within a part at its spaces, rather than lose
 * letters.
 */
function Parts({ parts, dir, hidden }: { parts: Part[]; dir: 1 | -1; hidden: boolean }) {
  return (
    <span aria-hidden={hidden || undefined} data-slot="relative-time-parts" className="inline-flex max-w-full flex-wrap [overflow-wrap:anywhere]">
      {parts.map((p) => (
        // Clipped to its own line, like a counter's window, so a rolling count never crosses the words above or below.
        <Roll key={p.id} k={p.text} dir={dir} className="max-w-full shrink-0 whitespace-pre-wrap [clip-path:inset(0_-4px)]">
          {p.text}
        </Roll>
      ))}
    </span>
  );
}

export type RelativeTimeProps = Omit<React.ComponentProps<"time">, "children" | "dateTime"> & {
  /** The moment to describe. */
  date: Date | string | number;
  locale?: Intl.LocalesArgument;
  /** "long" says 3 minutes ago, "short" 3 min. ago, "narrow" 3m ago. */
  format?: Intl.RelativeTimeFormatStyle;
  /** Options for the full date in the title or tooltip. */
  fullDateFormat?: Intl.DateTimeFormatOptions;
  /**
   * Shows the full date in a tooltip on hover and keyboard focus, which also makes the time focusable. By
   * default the full date is a title, which adds no tab stop to long lists.
   */
  tooltip?: boolean;
  /** `ago` says how long ago or how soon. `left` counts down to the moment: 2 h 14 min left. */
  mode?: "ago" | "left";
  /** What a countdown says once its moment has passed. Defaults to "Expired" in the reader's language. */
  ended?: string;
  /** Counts the last minute in seconds instead of saying now. The words then change every second. */
  seconds?: boolean;
};

/**
 * A `<time>` element that says how long ago, or how soon, a moment is, in the reader's language, and keeps saying it
 * as time passes. It reads the page's one clock as often as its words can change, and only the count rolls when they
 * do. With `mode="left"` it counts down. The clock stops in hidden tabs and catches up when the tab returns.
 */
function RelativeTime({
  className,
  date,
  locale: localeProp,
  format = "long",
  fullDateFormat = { dateStyle: "full", timeStyle: "short" },
  tooltip = false,
  mode = "ago",
  ended,
  seconds = false,
  ...props
}: RelativeTimeProps) {
  // Its own locale first, then the provider's; with neither, the runtime's, as before the locale layer.
  const provided = useProvidedLocale();
  const locale: Intl.LocalesArgument = localeProp ?? provided;
  const words = typeof locale === "string" ? locale : provided;
  const at = toDate(date);
  const valid = !Number.isNaN(at.getTime());
  const known = useNowKnown();
  const clock = useClock();
  // The clock wakes this time only as often as its words can change. Once hydrated, the words are worked out from
  // the instant itself, never from a moment up to a grain behind it, so a time on a word's boundary does not say the
  // earlier word first and roll a few seconds later.
  const grained = useNowNear(valid ? at.getTime() : 0, valid);
  const hydrated = React.useSyncExternalStore(nothing, () => true, () => false);
  const now = hydrated ? clock.now() : grained;

  // Until the time is known, the time shows as a plain date, so what the server sent is still meaningful.
  const left = mode === "left";
  const parts: Part[] = !valid || !known ? [] : left ? leftParts(at.getTime() - now, ended, words) : formatRelativeParts(at, now, locale, format, seconds);
  // A countdown's words are short forms, so a screen reader gets the long one. Relative words are read as shown.
  const spoken = valid && known && left ? leftLong(at.getTime() - now, ended, words) : null;
  const full = valid ? new Intl.DateTimeFormat(locale as string | undefined, fullDateFormat).format(at) : "";
  // Before the time is known the date is the element's own text, which suppressHydrationWarning covers: the server
  // writes it in its own time zone and the browser in the reader's.
  const text =
    valid && !known ? (
      new Intl.DateTimeFormat(locale as string | undefined, { dateStyle: "medium" }).format(at)
    ) : (
      <>
        <Parts parts={parts} dir={left ? -1 : 1} hidden={spoken !== null} />
        {spoken !== null ? <span className="sr-only">{spoken}</span> : null}
      </>
    );
  const shared = {
    "data-slot": "relative-time",
    "data-mode": mode,
    dateTime: valid ? at.toISOString() : undefined,
    // The server formats dates in its own time zone and locale, the browser in the reader's.
    suppressHydrationWarning: true,
    className: cn("tabular-nums", className),
  };

  if (!tooltip) {
    return (
      <time {...shared} title={full} {...props}>
        {text}
      </time>
    );
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        delay={300}
        closeOnClick={false}
        render={
          <time
            {...shared}
            tabIndex={0}
            className={cn(shared.className, "group/time relative inline-block cursor-default rounded-sm outline-none focus-visible:focus-ring")}
            {...props}
          />
        }
      >
        {text}
        {/*
          The hint that there is more: a dotted rule under the time. Pointing or focusing closes it into a solid line in
          the ink at once, before the tooltip's delay ends, and leaving breaks it back into dots.
        */}
        <svg aria-hidden="true" data-slot="relative-time-rule" className="pointer-events-none absolute inset-x-0 -bottom-px h-px w-full overflow-visible">
          <line
            x1="0"
            y1="0.5"
            x2="100%"
            y2="0.5"
            strokeWidth="1"
            className={cn(
              "stroke-input [stroke-dasharray:2_2] transition-[stroke,stroke-dasharray] duration-(--etro-dur-fast) ease-out reduced:transition-none",
              "group-hover/time:stroke-foreground group-hover/time:[stroke-dasharray:2_0]",
              "group-focus-visible/time:stroke-foreground group-focus-visible/time:[stroke-dasharray:2_0]",
              "group-data-popup-open/time:stroke-foreground group-data-popup-open/time:[stroke-dasharray:2_0]",
            )}
          />
        </svg>
        {/* Base UI tooltips are not read by screen readers, so the full date is also in the time's text. */}
        <span className="sr-only">, {full}</span>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <Tooltip.Popup
            data-slot="relative-time-tooltip"
            // A tooltip, like Etro's own: ink with pearl words, floating on a shadow, growing from the time.
            className="rounded-md bg-foreground px-2 py-1 text-meta font-medium text-background shadow-float move-reveal-blur"
          >
            {full}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export { RelativeTime };
