"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion, useTransform } from "motion/react";
import { cn } from "@/etro/lib/utils";
import { AnimatedNumber } from "@/etro/ui/animated-number";
import { SeriesKey, spreadLabels, useTickSize, type EndLabel } from "@/etro/ui/chart";
import type { GlideHandle } from "@/etro/ui/glide";
import { Roll } from "@/etro/ui/roll";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";
import { defineMessages, useEtroMessages, useProvidedLocale } from "@/etro/lib/etro-locale";

/** chart-crosshair's words in German, keyed by the English it writes. */
const i18n = defineMessages("chart-crosshair", {
  de: {
    "Nothing in this range": "Nichts in diesem Bereich",
    "Loading": "Wird geladen",
  },
});

// ---------------------------------------------------------------- which point is read

/**
 * Which point a chart is reading. The pointer picks the nearest one, the arrow keys step through them, Page Up and
 * Page Down seven at a time, and focus from the keyboard starts at the latest. A touch holds its point after the
 * finger lifts, until focus moves on.
 */
export function usePointIndex(count: number, x0: number, step: number) {
  const [index, setIndex] = React.useState<number | null>(null);
  const last = Math.max(0, count - 1);
  const nearest = (clientX: number, el: HTMLElement) => {
    const x = clientX - el.getBoundingClientRect().left;
    return Math.min(last, Math.max(0, Math.round((x - x0) / (step || 1))));
  };
  const bind = {
    tabIndex: 0,
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => setIndex(nearest(e.clientX, e.currentTarget)),
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => setIndex(nearest(e.clientX, e.currentTarget)),
    onPointerLeave: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === "touch" || e.currentTarget.matches(":focus-visible")) return;
      setIndex(null);
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(":focus-visible")) setIndex((i) => i ?? last);
    },
    onBlur: () => setIndex(null),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      const move = (to: (i: number) => number) => {
        e.preventDefault();
        setIndex((i) => Math.min(last, Math.max(0, to(i ?? last))));
      };
      if (e.key === "ArrowLeft") move((i) => i - 1);
      else if (e.key === "ArrowRight") move((i) => i + 1);
      else if (e.key === "PageUp") move((i) => i - 7);
      else if (e.key === "PageDown") move((i) => i + 7);
      else if (e.key === "Home") move(() => 0);
      else if (e.key === "End") move(() => last);
      else if (e.key === "Escape") setIndex(null);
    },
  };
  return { index, setIndex, bind };
}

/** Places the parts below with no travel for one frame: where the pointer comes in, never sliding from where it was. */
function useJump(on: boolean) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    el.setAttribute("data-jump", "");
    void el.offsetWidth;
    el.removeAttribute("data-jump");
  }, [on]);
  return ref;
}

export type CrosshairDot = { y: number; color: string };

/**
 * A crosshair that glides. The hairline rides the glide spring to the point being read and its label follows on the
 * trail spring, a beat behind, so the line leads and the words seat after it. It appears where the pointer comes
 * in, and the label keeps to the side with more room. Decorative: the chart that uses it says the point.
 */
export function Crosshair({
  x,
  top,
  bottom,
  width,
  dots = [],
  className,
  children,
}: {
  /** Where the hairline stands, in px across the plot, or null when nothing is read. */
  x: number | null;
  /** Insets of the hairline from the plot's top and bottom. */
  top: number;
  bottom: number;
  /** The plot's width, so the label can choose its side. */
  width: number;
  /** A ring on each line where the hairline crosses it. */
  dots?: readonly CrosshairDot[];
  className?: string;
  children?: React.ReactNode;
}) {
  const on = x !== null;
  const ref = useJump(on);
  const held = React.useRef(0);
  if (x !== null) held.current = x;
  const at = held.current;
  const left = at > width * 0.62;
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-slot="chart-crosshair"
      data-on={on ? "" : undefined}
      className={cn(
        "group/cross pointer-events-none absolute inset-0 z-[2] [container-type:size] opacity-0 transition-opacity duration-(--etro-dur-exit) ease-in data-on:opacity-100 data-on:duration-75 data-on:ease-linear",
        className,
      )}
      style={{ "--cross-x": `${at.toFixed(1)}px` } as React.CSSProperties}
    >
      <i
        data-slot="chart-crosshair-line"
        className="absolute left-0 w-px bg-border-strong [translate:var(--cross-x)_0] transition-[translate] duration-(--etro-dur-glide) ease-glide group-data-[jump]/cross:transition-none"
        style={{ top, bottom }}
      />
      {dots.map((dot, i) => (
        <i
          key={i}
          data-slot="chart-crosshair-dot"
          className="absolute top-0 -left-1 -mt-1 size-2 rounded-full border-solid border-(--dot) bg-[var(--chart-surface,var(--card))] [translate:var(--cross-x)_var(--dot-y)] transition-[translate] duration-(--etro-dur-glide) ease-glide group-data-[jump]/cross:transition-none"
          // A ring as fine as the lines it sits on.
          style={{ "--dot-y": `${dot.y.toFixed(1)}px`, "--dot": dot.color, borderWidth: 1.5 } as React.CSSProperties}
        />
      ))}
      {children ? (
        <div
          data-slot="chart-readout"
          data-open={on ? "" : undefined}
          className={cn(
            "absolute left-0 z-10 grid w-max max-w-full min-w-[min(100%,7.5rem)] grid-cols-1 gap-0.5 rounded-md border border-transparent bg-popover px-2 py-1.5 text-meta text-popover-foreground [overflow-wrap:anywhere] shadow-float hc:border-border dark:border-border",
            "transition-[translate] duration-(--etro-dur-trail) ease-trail group-data-[jump]/cross:transition-none",
            left ? "[translate:max(0px,var(--cross-x)-100%-10px)_0]" : "[translate:min(100cqw-100%,var(--cross-x)+10px)_0]",
          )}
          style={{ top }}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** One line of a crosshair's label: a mark in the series' color, its name, and the value in tabular figures. */
export function CrosshairRow({ color, name, value }: { color?: string; name: React.ReactNode; value: React.ReactNode }) {
  return (
    <span data-slot="chart-readout-row" className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      {color ? <i aria-hidden="true" className="h-0.5 w-2 shrink-0 rounded-full" style={{ background: color }} /> : null}
      <span className="text-muted-foreground">{name}</span>
      <b className="ml-auto pl-3 font-semibold text-foreground tabular-nums">{value}</b>
    </span>
  );
}

/** The heading of a crosshair's label, such as the date being read. */
export function CrosshairTitle({ children }: { children: React.ReactNode }) {
  return (
    <span data-slot="chart-readout-title" className="text-muted-foreground">
      {children}
    </span>
  );
}

/**
 * A label that glides to a point, for a chart with no vertical to read down, such as a ring. It trails the mark it
 * names on the trail spring, and appears in place.
 */
export function PointTip({ x, y, width, children }: { x: number | null; y: number; width: number; children?: React.ReactNode }) {
  const on = x !== null;
  const ref = useJump(on);
  const held = React.useRef({ x: 0, y: 0 });
  if (x !== null) held.current = { x, y };
  const left = held.current.x > width * 0.62;
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-slot="chart-point-tip"
      data-on={on ? "" : undefined}
      className="group/cross pointer-events-none absolute inset-0 z-[2] [container-type:size] opacity-0 transition-opacity duration-(--etro-dur-exit) ease-in data-on:opacity-100 data-on:duration-75 data-on:ease-linear"
      style={{ "--cross-x": `${held.current.x.toFixed(1)}px`, "--cross-y": `${held.current.y.toFixed(1)}px` } as React.CSSProperties}
    >
      <div
        data-slot="chart-readout"
        className={cn(
          "absolute top-0 left-0 z-10 grid w-max max-w-full min-w-[min(100%,7.5rem)] grid-cols-1 gap-0.5 rounded-md border border-transparent bg-popover px-2 py-1.5 text-meta text-popover-foreground [overflow-wrap:anywhere] shadow-float hc:border-border dark:border-border",
          "transition-[translate] duration-(--etro-dur-trail) ease-trail group-data-[jump]/cross:transition-none",
          "[translate:clamp(0px,var(--tip-x),100cqw-100%)_clamp(0px,var(--cross-y)-50%,100cqh-100%)]",
          left ? "[--tip-x:calc(var(--cross-x)-100%-12px)]" : "[--tip-x:calc(var(--cross-x)+12px)]",
        )}
      >
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- axes

export type Pad = { t: number; r: number; b: number; l: number };
export type YTick = { at: number; label: string };
export type XTick = { at: number; label: string; align?: "start" | "middle" | "end" };

/**
 * A plot's rules and labels, as HTML over the drawing: hairlines stay one device pixel, and the words are real text
 * that the contrast audit can measure. A label rolls when its value changes, so a rescale reads as the same axis.
 */
export function ChartAxes({ width, pad, y, x }: { width: number; pad: Pad; y: readonly YTick[]; x: readonly XTick[] }) {
  const size = useTickSize(x.map((t) => t.label));
  if (!width) return null;
  // Reserve the last tick first. End labels use their full width on one side of the mark.
  const start = (t: XTick) => t.at - (t.align === "start" ? 0 : t.align === "end" ? size.width : size.width / 2);
  const last = x.at(-1);
  let edge = -Infinity;
  const ticks = x.filter((t) => {
    const left = start(t);
    const end = left + size.width + 6;
    if (t !== last && (left < edge || end > start(last!))) return false;
    edge = end;
    return true;
  });
  return (
    <div aria-hidden="true" data-slot="chart-axes" className="pointer-events-none absolute inset-0">
      {size.measure}
      {y.map((tick, i) => (
        <React.Fragment key={i}>
          <i
            data-slot="chart-rule"
            className={cn("absolute h-px", i === 0 ? "bg-border-strong" : "bg-border")}
            style={{ top: Math.round(tick.at), left: pad.l, right: pad.r }}
          />
          <span
            className="absolute left-0 flex -translate-y-1/2 justify-end text-meta whitespace-nowrap text-muted-foreground tabular-nums"
            style={{ top: Math.round(tick.at), width: pad.l - 8 }}
          >
            <Roll k={tick.label} nowrap>
              {tick.label}
            </Roll>
          </span>
        </React.Fragment>
      ))}
      {ticks.map((tick, i) => (
        <span
          key={i}
          // Its own width, not the room left of it: a label near the right edge would otherwise shrink to that room
          // and be shifted by the shrunken width, so an end-aligned one would run past the plot.
          className={cn(
            "absolute bottom-0 w-max text-meta whitespace-nowrap text-muted-foreground tabular-nums",
            tick.align === "start" ? "" : tick.align === "end" ? "-translate-x-full" : "-translate-x-1/2",
          )}
          style={{ left: Math.round(tick.at) }}
        >
          <Roll k={tick.label} nowrap>
            {tick.label}
          </Roll>
        </span>
      ))}
    </div>
  );
}

/**
 * Value labels down the left of a cartesian plot, at fixed heights. When the scale changes, each label rolls to its
 * new value in place while the marks glide to it, so a rescale reads as the same axis with new numbers.
 */
export function ChartYTicks({ ticks, height, className }: { ticks: readonly YTick[]; height: number; className?: string }) {
  const widest = ticks.reduce((a, t) => (t.label.length > a.length ? t.label : a), "");
  return (
    <div aria-hidden="true" data-slot="chart-y-axis" className={cn("relative pr-2 text-right text-meta text-muted-foreground tabular-nums", className)} style={{ height }}>
      <span className="invisible block h-0 whitespace-nowrap">{widest}</span>
      {ticks.map((t, i) => (
        <span key={i} className="absolute right-2 -translate-y-1/2 whitespace-nowrap" style={{ top: Math.round(t.at) }}>
          <Roll k={t.label} nowrap>
            {t.label}
          </Roll>
        </span>
      ))}
    </div>
  );
}

/**
 * Five round ticks from `lo` to `hi`, evenly spaced, so the rules never move: only their numbers change. Zero is a
 * tick whenever it is inside the range or `includeZero` asks for it.
 */
export function fixedTicks(lo: number, hi: number, includeZero = true, count = 4): number[] {
  let a = includeZero ? Math.min(0, lo) : lo;
  let b = includeZero ? Math.max(0, hi) : hi;
  if (!Number.isFinite(a) || !Number.isFinite(b)) [a, b] = [0, 1];
  if (b - a < 1e-9) b = a + (Math.abs(a) || 1);
  const nice = (v: number) => {
    const power = 10 ** Math.floor(Math.log10(v));
    const lead = v / power;
    return ([1, 1.2, 1.6, 2, 2.4, 3.2, 4, 5, 6, 8, 10].find((s) => lead <= s + 1e-9) ?? 10) * power;
  };
  let step = nice((b - a) / count);
  let start = Math.floor(a / step + 1e-9) * step;
  for (let guard = 0; start + count * step < b - 1e-9 && guard < 24; guard++) {
    step = nice(step * 1.0001);
    start = Math.floor(a / step + 1e-9) * step;
  }
  return Array.from({ length: count + 1 }, (_, i) => Math.round((start + i * step) * 1e9) / 1e9);
}

/**
 * Direct labels beside a plot's right edge, one per series, where each series ends. Labels that would collide are
 * spread apart and tied back to their series by a short leader. When the data changes each label glides to its new
 * height on the morph spring, by transform, alongside the line it names.
 */
export function ChartSideLabels({ items, height, className }: { items: readonly EndLabel[]; height: number; className?: string }) {
  const spread = spreadLabels([...items], 20, 8, height - 8);
  const content = (item: EndLabel) => (
    <>
      <SeriesKey style={item.style} kind="marker" className="w-3" />
      <span className="font-medium text-foreground">{item.label}</span>
      {item.value ? <span className="text-muted-foreground tabular-nums">{item.value}</span> : null}
    </>
  );
  return (
    <div aria-hidden="true" data-slot="chart-end-labels" className={cn("relative text-meta leading-none", className)} style={{ height }}>
      <svg className="absolute inset-y-0 left-0 h-full w-3 overflow-visible" fill="none">
        {spread.map((item) =>
          Math.abs(item.labelY - item.y) > 2 ? (
            <path key={item.key} d={`M0,${item.y.toFixed(1)}C6,${item.y.toFixed(1)} 6,${item.labelY.toFixed(1)} 12,${item.labelY.toFixed(1)}`} className="stroke-input" strokeWidth={1} />
          ) : null,
        )}
      </svg>
      {/* An invisible copy of every label sizes the column. */}
      <div className="invisible grid h-0 pl-4">
        {items.map((item) => (
          <span key={item.key} className="col-start-1 row-start-1 flex items-center gap-1.5 whitespace-nowrap">
            {content(item)}
          </span>
        ))}
      </div>
      {spread.map((item) => (
        <span
          key={item.key}
          className="absolute top-0 left-4 flex items-center gap-1.5 whitespace-nowrap transition-[translate] duration-(--etro-dur-morph) ease-morph"
          style={{ translate: `0 calc(${Math.round(item.labelY)}px - 50%)` }}
        >
          {content(item)}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- figures

export type FigureFormat = Intl.NumberFormatOptions | ((value: number) => string);

/**
 * A figure that rolls. With Intl options its digits roll, each place a beat after the one to its right; with a
 * function the whole figure rolls as one word.
 */
export function ChartFigure({ value, format, locale: localeProp, className }: { value: number; format?: FigureFormat; locale?: Intl.LocalesArgument; className?: string }) {
  // The locale given, else the provider's; "en-US" without either, as before the locale layer.
  const providedLocale = useProvidedLocale();
  const locale = localeProp ?? providedLocale ?? "en-US";
  if (typeof format === "function") {
    const text = format(value);
    return (
      <span data-slot="chart-figure" className={cn("tabular-nums", className)}>
        <Roll k={text} nowrap>
          {text}
        </Roll>
      </span>
    );
  }
  return <AnimatedNumber data-slot="chart-figure" value={value} format={format} locales={locale} className={className} />;
}

/** A figure format as a plain function, for labels and readouts that do not roll. */
export function figureText(format: FigureFormat | undefined, locale: Intl.LocalesArgument = "en-US"): (value: number) => string {
  if (typeof format === "function") return format;
  const nf = new Intl.NumberFormat(locale, format);
  return (v) => nf.format(v);
}

// ---------------------------------------------------------------- the words around a plot

/**
 * A chart's numbers as a table, for a screen reader. Sighted readers get the picture. A table keeps its content's
 * width whatever box it is given, so it sits inside a visually hidden block that clips it: a long table never widens
 * a phone's page. The table keeps its own display, which a screen reader needs to read it as a table.
 */
export function ChartSrTable({ caption, head, rows }: { caption: string; head: readonly string[]; rows: readonly (readonly (string | number)[])[] }) {
  return (
    <div className="sr-only">
      <table data-slot="chart-sr-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) =>
                j === 0 ? (
                  <th key={j} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={j}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type PlotState = "ready" | "loading" | "empty";

/** What a plot shows when it has nothing to draw: a baseline and words. While loading, a teal stretch laps the baseline. */
export function PlotNote({ state, empty: emptyProp, inset = { l: 56, r: 12, b: 26 } }: { state: PlotState; empty?: string; inset?: { l: number; r: number; b: number } }) {
  const t = useEtroMessages(i18n);
  const empty = emptyProp === undefined ? t("Nothing in this range") : emptyProp;
  if (state === "ready") return null;
  return (
    <div data-slot="plot-note" data-state={state} aria-busy={state === "loading" || undefined} className="pointer-events-none absolute inset-0 grid place-items-center">
      <span aria-hidden="true" className="absolute h-px overflow-hidden bg-border-strong" style={{ left: inset.l, right: inset.r, bottom: inset.b }}>
        {state === "loading" ? <i data-slot="plot-note-lap" className="absolute inset-y-0 left-0 w-[28%] bg-signal" /> : null}
      </span>
      <p role="status" className="text-ui text-muted-foreground">
        {state === "loading" ? t("Loading") : empty}
      </p>
    </div>
  );
}

export type WorkState = "idle" | "working" | "done" | "failed";

/**
 * The true state of the work a chart waits on, in words: Loading, or that it could not load. The performance on the
 * plot is for the eye; this is what a screen reader hears, and all that reduced motion shows.
 */
export function WorkNote({ status, loading = "Loading", failed = "Could not load. Showing what was here.", className }: { status: WorkState; loading?: string; failed?: string; className?: string }) {
  return (
    <span
      data-slot="work-note"
      data-status={status}
      role="status"
      className={cn(
        "inline-flex items-center gap-1.5 bg-[var(--chart-surface,var(--card))] pr-1.5 text-meta whitespace-nowrap text-muted-foreground data-[status=failed]:text-destructive-text",
        className,
      )}
    >
      {status === "working" || status === "failed" ? (
        <>
          <i aria-hidden="true" className={cn("size-1.5 rounded-full", status === "failed" ? "bg-destructive" : "bg-signal")} />
          {status === "working" ? loading : failed}
        </>
      ) : null}
    </span>
  );
}

/** Plain words a screen reader hears when they change: the point under a crosshair, a day in a calendar. */
export function PlotSaid({ children }: { children: React.ReactNode }) {
  return (
    <span data-slot="plot-said" className="sr-only" aria-live="polite" aria-atomic="true">
      {children}
    </span>
  );
}

/** A glide drawn as an empty frame: a crisp lavender outline that travels edge first, over whatever it chooses. */
export function GlideFrame({ glide, className }: { glide: GlideHandle; className?: string }) {
  const { l, t, r, b } = glide.edges;
  const width = useTransform([l, r], ([a, z]) => (z as number) - (a as number));
  const height = useTransform([t, b], ([a, z]) => (z as number) - (a as number));
  return (
    <motion.i
      aria-hidden="true"
      data-slot="glide-frame"
      className={cn("pointer-events-none absolute top-0 left-0 z-[1] rounded-md outline-mark outline-solid", className)}
      style={{ x: l, y: t, width, height, opacity: glide.opacity, outlineWidth: 1.5, outlineOffset: 1.5 }}
    />
  );
}

/** A legend key that is also the switch for its series. Off, its line sample retracts to a stub and its words quiet. */
export function LegendToggle({ label, color, on, onToggle, children }: { label: React.ReactNode; color: string; on: boolean; onToggle: () => void; children?: React.ReactNode }) {
  const surface = useSurface<HTMLButtonElement>({ keys: [" ", "Enter"] });
  return (
    <button
      ref={surface}
      type="button"
      data-slot="legend-toggle"
      aria-pressed={on}
      onClick={onToggle}
      className="etro-host etro-press inline-flex h-7 cursor-pointer touch-manipulation items-center gap-2 rounded-md px-2 text-ui font-medium text-foreground outline-none [--etro-r:6px] [-webkit-tap-highlight-color:transparent] hover:bg-accent aria-[pressed=false]:text-muted-foreground"
    >
      <Trace rim={false} />
      {children ?? (
        <i
          aria-hidden="true"
          className="h-0.5 w-3.5 origin-left rounded-full transition-[scale] duration-(--etro-dur-morph) ease-morph"
          style={{ background: color, scale: on ? "1 1" : "0.3 1" }}
        />
      )}
      {label}
    </button>
  );
}
