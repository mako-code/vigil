"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, type AnimationPlaybackControls } from "motion/react";
import { cn } from "@/etro/lib/utils";
import { useParadigm, useSpring } from "@/etro/lib/motion";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { useInView } from "@/etro/hooks/use-in-view";
import { useMeasure } from "@/etro/hooks/use-measure";
import { Card } from "@/etro/ui/card";
import { Toggle } from "@/etro/ui/toggle";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/etro/ui/table";
import { defineMessages, useEtroMessages, useProvidedLocale } from "@/etro/lib/etro-locale";

/** chart's words in German, keyed by the English it writes. */
const i18n = defineMessages("chart", {
  de: {
    "Legend": "Legende",
    "View as table": "Als Tabelle anzeigen",
    "No data": "Keine Daten",
    "no data": "keine Daten",
    ", total {i}": ", gesamt {i}",
    "Total": "Gesamt",
    "Use the left and right arrow keys to move between": "Mit den Pfeiltasten links und rechts wechseln Sie zwischen",
    "points, Home and End to jump to the ends, and Escape to hide the readout.": "Punkten, mit Pos1 und Ende springen Sie an die Enden, und Escape blendet die Anzeige aus.",
  },
});

// ------------------------------------------------------------------ series identity

export type ChartColor = "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5";
export type MarkerShape = "circle" | "square" | "diamond" | "triangle" | "ring";

/**
 * The fixed order series take their colors in: the first label colours, so the first series is the lavender and
 * the second the teal. Measured with a CVD palette validator on card and background, in light, dark and both
 * high-contrast themes: neighbours stay at least ΔE 9.1 apart (OKLab ×100) under protanopia and deuteranopia and
 * 15.7 for typical vision, and every slot holds 3:1 or more on both surfaces (4.5:1 in high contrast).
 */
export const SERIES_ORDER = ["chart-1", "chart-2", "chart-3", "chart-4"] as const satisfies readonly ChartColor[];

/** Dash patterns for 2px round-capped lines: solid, dashed, dotted, dash-dot, then short dashes. */
const DASHES = ["", "7 4", "0.1 4.5", "10 4 0.1 4", "3 3"];
const MARKERS: MarkerShape[] = ["circle", "square", "diamond", "triangle", "ring"];

/** How one series looks. Color is one of three channels; the dash pattern and marker shape carry identity too. */
export type SeriesStyle = { color: string; dash: string; marker: MarkerShape };

/**
 * The style for the series at `index`. A fifth series and beyond takes the neutral ink and a short dash: fold
 * long tails into an "Other" series or small multiples rather than inventing hues.
 */
export function seriesStyle(index: number, color?: ChartColor): SeriesStyle {
  const slot = Math.min(Math.max(0, index), DASHES.length - 1);
  const token = color ?? SERIES_ORDER[index];
  return {
    color: token ? `var(--${token})` : "var(--muted-foreground)",
    dash: DASHES[slot]!,
    marker: MARKERS[slot]!,
  };
}

export type ChartSeries = {
  /** The field in each datum that holds this series' value. */
  key: string;
  label: string;
  /** Overrides the color from the fixed order. The dash and marker still follow the series position. */
  color?: ChartColor;
};

export type ChartDatum = Record<string, string | number | null | undefined>;

/** A datum's value as a finite number, or null for gaps. */
export function chartNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

// ------------------------------------------------------------------ formatting

export type ValueFormat = Intl.NumberFormatOptions | ((value: number) => string);

export function makeFormatter(format?: ValueFormat, locale: Intl.LocalesArgument = "en-US"): (value: number) => string {
  if (typeof format === "function") return format;
  const nf = new Intl.NumberFormat(locale, format);
  return (value) => nf.format(value);
}

/**
 * Axis ticks read in full below 10,000 and compact from there (0, 10K, 20K), one style per axis. Units and
 * currency from `format` are kept.
 */
export function makeTickFormatter(
  format: ValueFormat | undefined,
  locale: Intl.LocalesArgument,
  ticks: number[],
): (value: number) => string {
  if (typeof format === "function") return format;
  const percent = format?.style === "percent" ? 100 : 1;
  const largest = Math.max(0, ...ticks.map(Math.abs)) * percent;
  const compact = largest >= 10_000 || format?.notation === "compact";
  // Every tick is written exactly, in the units it is shown in: 3,600 as compact is 3.6K, never 4K. A step such as
  // 1,200 needs a decimal once its thousands are shown as K, though the step itself is a whole number.
  const decimals = Math.min(4, Math.max(0, ...ticks.map((t) => digitsOf(shownAs(t * percent, compact)))));
  const options: Intl.NumberFormatOptions = { ...format, ...(compact ? { notation: "compact" } : null), minimumFractionDigits: 0, maximumFractionDigits: decimals };
  const nf = new Intl.NumberFormat(locale, options);
  return (value) => nf.format(value);
}

/** A value as compact notation writes its figures: 3,600 as 3.6 thousands. Below 1,000 it is as it is. */
function shownAs(value: number, compact: boolean): number {
  const a = Math.abs(value);
  if (!compact || a < 1000) return value;
  return value / 10 ** (3 * Math.floor(Math.log10(a) / 3));
}

/** How many decimals write a number exactly, up to 4. */
function digitsOf(value: number): number {
  for (let d = 0; d < 4; d++) {
    const scaled = value * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6 * Math.max(1, Math.abs(scaled))) return d;
  }
  return 4;
}

/** A memoized formatter. Options objects are compared by content, so inline objects do not rebuild it. */
export function useFormatter(format?: ValueFormat, locale: Intl.LocalesArgument = "en-US") {
  const key = typeof format === "function" ? format : JSON.stringify(format ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return React.useMemo(() => makeFormatter(format, locale), [key, locale]);
}

// ------------------------------------------------------------------ scales and ticks

/** A round step near span / count: 1, 2, 2.5 or 5 times a power of ten. */
export function niceStep(span: number, count: number): number {
  const raw = Math.abs(span) / Math.max(1, count);
  if (!Number.isFinite(raw) || raw === 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const n = raw / magnitude;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return nice * magnitude;
}

const tidy = (n: number) => Number(n.toPrecision(12));

/** Round tick values that cover [min, max], about `count` intervals. The first and last ticks bound the domain. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min > max) [min, max] = [max, min];
  if (min === max) {
    if (min === 0) return [0, 1];
    const pad = Math.abs(min) * 0.1;
    min -= pad;
    max += pad;
  }
  const step = niceStep(max - min, count);
  const lo = Math.floor(tidy(min / step)) * step;
  const hi = Math.ceil(tidy(max / step)) * step;
  const ticks: number[] = [];
  for (let i = 0; i <= Math.round((hi - lo) / step); i++) ticks.push(tidy(lo + i * step));
  return ticks;
}

/**
 * Value-axis ticks that hug the data: tries three to six intervals and keeps the set whose ends waste the least
 * room, preferring the set closest to five ticks on a tie.
 */
export function axisTicks(min: number, max: number): number[] {
  let best: number[] = niceTicks(min, max, 4);
  let bestFit = 0;
  for (const count of [3, 4, 5, 6]) {
    const ticks = niceTicks(min, max, count);
    if (ticks.length > 7) continue;
    const span = ticks[ticks.length - 1]! - ticks[0]!;
    const fit = span === 0 ? 0 : (max - min || 1) / span;
    // On a tie, the set closest to five ticks reads best: enough gridlines to read against, few enough to stay quiet.
    if (fit > bestFit + 0.001 || (Math.abs(fit - bestFit) <= 0.001 && Math.abs(ticks.length - 5) < Math.abs(best.length - 5))) {
      best = ticks;
      bestFit = fit;
    }
  }
  return best;
}

/** Maps a domain onto a range, linearly. A zero-width domain maps everything to the range start. */
export function scaleLinear([d0, d1]: readonly [number, number], [r0, r1]: readonly [number, number]) {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (value: number) => r0 + (value - d0) * k;
}

/** x positions for `count` evenly spaced points between `start` and `end`. One point sits in the middle. */
export function pointPositions(count: number, start: number, end: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [(start + end) / 2];
  const step = (end - start) / (count - 1);
  return Array.from({ length: count }, (_, i) => start + i * step);
}

/** The index of the position nearest to `x`. Positions must be ascending. */
export function nearestIndex(positions: number[], x: number): number | null {
  if (!positions.length) return null;
  let lo = 0;
  let hi = positions.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (positions[mid]! < x) lo = mid;
    else hi = mid;
  }
  return Math.abs(positions[lo]! - x) <= Math.abs(positions[hi]! - x) ? lo : hi;
}

// ------------------------------------------------------------------ paths

export type Point = readonly [x: number, y: number];
export type Curve = "monotone" | "linear";

type Segment = [Point, Point, Point, Point];

const sign = (n: number) => (n < 0 ? -1 : 1);

/** Cubic segments through `points` that never overshoot between data points (monotone in x). */
function monotoneSegments(points: readonly Point[]): Segment[] {
  const n = points.length;
  if (n < 2) return [];
  if (n === 2) {
    const [a, b] = points as [Point, Point];
    return [[a, a, b, b]];
  }
  const slopes: number[] = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const [x0, y0] = points[i - 1]!;
    const [x1, y1] = points[i]!;
    const [x2, y2] = points[i + 1]!;
    const h0 = x1 - x0;
    const h1 = x2 - x1;
    const s0 = h0 ? (y1 - y0) / h0 : 0;
    const s1 = h1 ? (y2 - y1) / h1 : 0;
    const p = h0 + h1 ? (s0 * h1 + s1 * h0) / (h0 + h1) : 0;
    slopes[i] = (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
  }
  const end = (i: number, j: number, t: number) => {
    const h = points[j]![0] - points[i]![0];
    return h ? (3 * (points[j]![1] - points[i]![1])) / h / 2 - t / 2 : t;
  };
  slopes[0] = end(0, 1, slopes[1]!);
  slopes[n - 1] = end(n - 2, n - 1, slopes[n - 2]!);
  const segments: Segment[] = [];
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[i + 1]!;
    const dx = (x1 - x0) / 3;
    segments.push([points[i]!, [x0 + dx, y0 + dx * slopes[i]!], [x1 - dx, y1 - dx * slopes[i + 1]!], points[i + 1]!]);
  }
  return segments;
}

function linearSegments(points: readonly Point[]): Segment[] {
  const segments: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) segments.push([points[i]!, points[i]!, points[i + 1]!, points[i + 1]!]);
  return segments;
}

const f = (n: number) => (Math.round(n * 100) / 100).toString();
const pt = ([x, y]: Point) => `${f(x)},${f(y)}`;

function segmentsPath(segments: Segment[], reverse = false): string {
  if (!reverse) return segments.map(([, c1, c2, p]) => `C${pt(c1)} ${pt(c2)} ${pt(p)}`).join("");
  return [...segments]
    .reverse()
    .map(([p0, c1, c2]) => `C${pt(c2)} ${pt(c1)} ${pt(p0)}`)
    .join("");
}

/** Runs of consecutive non-null points. A null is a gap in the data, drawn as a break in the line. */
function runs(points: ReadonlyArray<Point | null>): Point[][] {
  const out: Point[][] = [];
  let run: Point[] = [];
  for (const p of points) {
    if (p) run.push(p);
    else if (run.length) {
      out.push(run);
      run = [];
    }
  }
  if (run.length) out.push(run);
  return out;
}

/** An SVG path through the points. Nulls break the line. */
export function linePath(points: ReadonlyArray<Point | null>, curve: Curve = "monotone"): string {
  return runs(points)
    .map((run) => {
      if (run.length === 1) return `M${pt(run[0]!)}h0`;
      const segments = curve === "monotone" ? monotoneSegments(run) : linearSegments(run);
      return `M${pt(run[0]!)}${segmentsPath(segments)}`;
    })
    .join("");
}

/** A closed area between a top and a bottom edge sampled at the same x positions. */
export function areaPath(top: readonly Point[], bottom: readonly Point[], curve: Curve = "monotone"): string {
  if (top.length < 2 || bottom.length !== top.length) return "";
  const make = curve === "monotone" ? monotoneSegments : linearSegments;
  const upper = make(top);
  const lower = make(bottom);
  return `M${pt(top[0]!)}${segmentsPath(upper)}L${pt(bottom[bottom.length - 1]!)}${segmentsPath(lower, true)}Z`;
}

/**
 * A bar with a rounded data end and a square base. `base` and `end` run along the value axis, `start` and
 * `size` across it. Vertical bars grow up the screen, horizontal ones to the right.
 */
export function barPath(
  orientation: "vertical" | "horizontal",
  start: number,
  size: number,
  base: number,
  end: number,
  radius = 4,
): string {
  const length = Math.abs(end - base);
  if (length < 0.5 || size <= 0) return "";
  const r = Math.max(0, Math.min(radius, size / 2, length));
  const dir = Math.sign(end - base) || 1;
  if (orientation === "vertical") {
    const x0 = start;
    const x1 = start + size;
    // Screen y grows down: a bar that ends above its base has dir -1.
    const sweep = dir < 0 ? 1 : 0;
    return `M${f(x0)},${f(base)}V${f(end - dir * r)}A${f(r)},${f(r)} 0 0 ${sweep} ${f(x0 + r)},${f(end)}H${f(x1 - r)}A${f(r)},${f(r)} 0 0 ${sweep} ${f(x1)},${f(end - dir * r)}V${f(base)}Z`;
  }
  const y0 = start;
  const y1 = start + size;
  const sweep = dir > 0 ? 1 : 0;
  return `M${f(base)},${f(y0)}H${f(end - dir * r)}A${f(r)},${f(r)} 0 0 ${sweep} ${f(end)},${f(y0 + r)}V${f(y1 - r)}A${f(r)},${f(r)} 0 0 ${sweep} ${f(end - dir * r)},${f(y1)}H${f(base)}Z`;
}

/** A ring segment from angle `a0` to `a1`, in radians clockwise from 12 o'clock. */
export function arcPath(cx: number, cy: number, inner: number, outer: number, a0: number, a1: number): string {
  const sweep = a1 - a0;
  if (sweep <= 0.0001) return "";
  if (sweep >= Math.PI * 2 - 0.0001) {
    // A full ring: two half arcs per edge, since one arc cannot start and end at the same point.
    const ring = (r: number, dir: 0 | 1) =>
      `M${f(cx)},${f(cy - r)}A${f(r)},${f(r)} 0 1 ${dir} ${f(cx)},${f(cy + r)}A${f(r)},${f(r)} 0 1 ${dir} ${f(cx)},${f(cy - r)}Z`;
    return ring(outer, 1) + (inner > 0 ? ring(inner, 0) : "");
  }
  const at = (r: number, a: number): Point => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const large = sweep > Math.PI ? 1 : 0;
  const o0 = at(outer, a0);
  const o1 = at(outer, a1);
  if (inner <= 0) return `M${f(cx)},${f(cy)}L${pt(o0)}A${f(outer)},${f(outer)} 0 ${large} 1 ${pt(o1)}Z`;
  const i1 = at(inner, a1);
  const i0 = at(inner, a0);
  return `M${pt(o0)}A${f(outer)},${f(outer)} 0 ${large} 1 ${pt(o1)}L${pt(i1)}A${f(inner)},${f(inner)} 0 ${large} 0 ${pt(i0)}Z`;
}

/** An open arc along radius `r`, for stroked tracks and gauges. Angles as in arcPath. */
export function strokeArcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const sweep = a1 - a0;
  if (sweep <= 0.0001) return "";
  const at = (a: number): Point => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  if (sweep >= Math.PI * 2 - 0.0001) {
    const mid = at(a0 + Math.PI);
    return `M${pt(at(a0))}A${f(r)},${f(r)} 0 1 1 ${pt(mid)}A${f(r)},${f(r)} 0 1 1 ${pt(at(a0))}`;
  }
  return `M${pt(at(a0))}A${f(r)},${f(r)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${pt(at(a1))}`;
}

// ------------------------------------------------------------------ stacking

/**
 * Stacks series on top of each other at every index. Positive values stack up from zero and negative ones down,
 * so a series that dips below zero never hides under its neighbours.
 */
export function stackSeries(values: readonly number[][]): { lower: number[][]; upper: number[][] } {
  const length = Math.max(0, ...values.map((row) => row.length));
  const up = new Array<number>(length).fill(0);
  const down = new Array<number>(length).fill(0);
  const lower: number[][] = [];
  const upper: number[][] = [];
  for (const row of values) {
    const lo: number[] = [];
    const hi: number[] = [];
    for (let i = 0; i < length; i++) {
      const v = row[i] ?? 0;
      if (v >= 0) {
        lo.push(up[i]!);
        up[i]! += v;
        hi.push(up[i]!);
      } else {
        lo.push(down[i]!);
        down[i]! += v;
        hi.push(down[i]!);
      }
    }
    lower.push(lo);
    upper.push(hi);
  }
  return { lower, upper };
}

// ------------------------------------------------------------------ motion

/** Stretches or squeezes a row to `length` points by sampling it along its own length. */
export function resample(row: readonly number[], length: number): number[] {
  if (row.length === length) return [...row];
  if (!row.length) return new Array<number>(length).fill(0);
  if (row.length === 1 || length === 1) return new Array<number>(length).fill(row[row.length - 1]!);
  return Array.from({ length }, (_, i) => {
    const pos = (i * (row.length - 1)) / (length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(row.length - 1, lo + 1);
    return row[lo]! + (row[hi]! - row[lo]!) * (pos - lo);
  });
}

export function lerpMatrix(a: readonly number[][], b: readonly number[][], t: number): number[][] {
  if (t === 1) return b as number[][];
  return b.map((row, s) => row.map((v, i) => {
    const from = a[s]?.[i] ?? v;
    return from + (v - from) * t;
  }));
}

const matrixKey = (m: readonly number[][]) => m.map((row) => row.join(",")).join(";");

export type MorphOptions = {
  /** Show changes at once, such as while the chart is hidden. Reduced motion always does. */
  instant?: boolean;
  /** Where a series that was not there before starts: at its own values, or rising from zero. */
  enter?: "self" | "zero";
};

/**
 * Springs a matrix of numbers (series by index) to each new target on the settle spring and returns what to draw
 * this frame. A change that arrives mid-flight starts from what is on screen, so nothing jumps. Rows that change
 * length are resampled along their length, so a 30-day series glides into a 90-day one.
 */
export function useMorph(target: number[][], { instant = false, enter = "self" }: MorphOptions = {}): number[][] {
  // Values moving to new places is a reflow of the plot: the settle spring.
  const transition = useSpring("settle");
  const reduced = useParadigm() === "reduced";
  const key = matrixKey(target);
  const state = React.useRef<{ key: string; from: number[][]; to: number[][]; t: number; controls: AnimationPlaybackControls | null }>({
    key,
    from: target,
    to: target,
    t: 1,
    controls: null,
  });
  const progress = useMotionValue(1);
  const [, rerender] = React.useReducer((n: number) => n + 1, 0);
  useMotionValueEvent(progress, "change", (t) => {
    state.current.t = t;
    rerender();
  });

  React.useEffect(() => {
    const s = state.current;
    if (s.key === key) return;
    const shown = lerpMatrix(s.from, s.to, s.t);
    s.key = key;
    s.to = target;
    s.controls?.stop();
    s.controls = null;
    if (instant || reduced) {
      s.from = target;
      s.t = 1;
      progress.jump(1);
      rerender();
      return;
    }
    s.from = target.map((row, i) => {
      const before = shown[i];
      if (before) return resample(before, row.length);
      return enter === "zero" ? row.map(() => 0) : [...row];
    });
    s.t = 0;
    progress.jump(0);
    s.controls = animate(progress, 1, transition);
    // `target` is read through `key`, which changes whenever its content does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, instant, reduced]);

  React.useEffect(() => () => state.current.controls?.stop(), []);

  const s = state.current;
  return lerpMatrix(s.from, s.to, s.t);
}

/**
 * Plays a chart's entrance once, when it first scrolls into view: `progress` runs from 0 to 1 on the settle spring.
 * Under reduced motion everything is in place from the first frame.
 */
export function useChartReveal(ref: React.RefObject<Element | null>): { revealed: boolean; progress: number; reduced: boolean } {
  const reduced = useParadigm() === "reduced";
  const inView = useInView(ref, { once: true, amount: 0.3 });
  const transition = useSpring("settle");
  const value = useMotionValue(0);
  const [progress, setProgress] = React.useState(0);
  useMotionValueEvent(value, "change", setProgress);
  const latest = React.useRef(transition);
  React.useEffect(() => {
    latest.current = transition;
  });

  React.useEffect(() => {
    if (!inView || reduced) return;
    const controls = animate(value, 1, latest.current);
    return () => controls.stop();
  }, [inView, reduced, value]);

  return { revealed: inView || reduced, progress: reduced ? 1 : progress, reduced };
}

// ------------------------------------------------------------------ keyboard and pointer targets

export type TargetKeys = "horizontal" | "vertical" | "both";

/**
 * Roving focus over a chart's data targets, plus the pointer. One target is in the tab order at a time; arrow
 * keys move between them, Home and End jump to the ends and Escape hides the readout until the next move. The
 * active index is the hovered target, else the focused one.
 */
export function useChartTargets(
  count: number,
  { keys = "horizontal", start = "first" }: { keys?: TargetKeys; start?: "first" | "last" } = {},
) {
  const refs = React.useRef<Array<HTMLElement | SVGElement | null>>([]);
  // Time series start on their latest point: the most recent value is usually the one a reader wants first.
  const [rover, setRover] = React.useState(start === "last" ? Number.MAX_SAFE_INTEGER : 0);
  const [focused, setFocused] = React.useState<number | null>(null);
  const [hovered, setHovered] = React.useState<number | null>(null);
  const [dismissed, setDismissed] = React.useState(false);
  const last = Math.max(0, count - 1);
  const tabbable = Math.min(rover, last);
  const clamp = (i: number | null) => (i === null || count === 0 ? null : Math.min(i, last));
  const active = dismissed ? null : clamp(hovered ?? focused);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const current = focused ?? tabbable;
    if (event.key === "Escape") {
      if (active !== null) {
        setDismissed(true);
        event.preventDefault();
      }
      return;
    }
    const prev = keys === "vertical" ? ["ArrowUp"] : keys === "horizontal" ? ["ArrowLeft"] : ["ArrowLeft", "ArrowUp"];
    const next = keys === "vertical" ? ["ArrowDown"] : keys === "horizontal" ? ["ArrowRight"] : ["ArrowRight", "ArrowDown"];
    let to: number | null = null;
    if (prev.includes(event.key)) to = Math.max(0, current - 1);
    else if (next.includes(event.key)) to = Math.min(last, current + 1);
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = last;
    if (to === null) return;
    event.preventDefault();
    setDismissed(false);
    refs.current[to]?.focus();
  };

  const targetProps = (i: number) => ({
    ref: (el: HTMLElement | SVGElement | null) => {
      refs.current[i] = el;
    },
    tabIndex: i === tabbable ? 0 : -1,
    onFocus: () => {
      setFocused(i);
      setRover(i);
      setDismissed(false);
    },
    onBlur: () => setFocused((f) => (f === i ? null : f)),
    onKeyDown,
    "data-active": active === i ? "" : undefined,
  });

  const hover = React.useCallback((i: number | null) => {
    setHovered(i);
    if (i !== null) setDismissed(false);
  }, []);

  return { active, focused: clamp(focused), hovered: clamp(hovered), targetProps, hover };
}

// ------------------------------------------------------------------ marks

const SURFACE = "var(--chart-surface, var(--card))";

/**
 * A series marker: circle, square, diamond, triangle or ring, at least 8px across, with a 2px ring in the surface
 * color so it stays legible where it crosses a line.
 */
export function Marker({
  shape,
  x,
  y,
  size = 8,
  color,
  ring = true,
  className,
}: {
  shape: MarkerShape;
  x: number;
  y: number;
  size?: number;
  color: string;
  ring?: boolean;
  className?: string;
}) {
  const r = size / 2;
  const common = {
    className,
    fill: color,
    stroke: ring ? SURFACE : "none",
    strokeWidth: ring ? 4 : 0,
    paintOrder: "stroke" as const,
    strokeLinejoin: "round" as const,
  };
  switch (shape) {
    case "square":
      return <rect x={x - r * 0.9} y={y - r * 0.9} width={r * 1.8} height={r * 1.8} rx={1.5} {...common} />;
    case "diamond": {
      const d = r * 1.25;
      return <path d={`M${f(x)},${f(y - d)}L${f(x + d)},${f(y)}L${f(x)},${f(y + d)}L${f(x - d)},${f(y)}Z`} {...common} />;
    }
    case "triangle": {
      const d = r * 1.2;
      return <path d={`M${f(x)},${f(y - d)}L${f(x + d)},${f(y + d * 0.8)}L${f(x - d)},${f(y + d * 0.8)}Z`} {...common} />;
    }
    case "ring":
      return (
        <g className={className}>
          {ring ? <circle cx={x} cy={y} r={r + 2} fill={SURFACE} /> : null}
          <circle cx={x} cy={y} r={r - 1} fill={SURFACE} stroke={color} strokeWidth={2} />
        </g>
      );
    default:
      return <circle cx={x} cy={y} r={r} {...common} />;
  }
}

/** The key that identifies a series in legends and readouts: a line with its dash and marker, or a swatch. */
export function SeriesKey({
  style,
  kind = "line",
  className,
}: {
  style: SeriesStyle;
  kind?: "line" | "area" | "band" | "bar" | "marker";
  className?: string;
}) {
  // Drawn at 1 unit = 1px, so markers keep their 8px size whatever the key's width.
  const width = kind === "marker" ? 12 : kind === "bar" ? 12 : 24;
  return (
    <svg
      aria-hidden="true"
      data-slot="chart-series-key"
      width={width}
      height={12}
      viewBox={`0 0 ${width} 12`}
      className={cn("shrink-0 overflow-visible", className)}
    >
      {kind === "bar" ? (
        <rect x={1} y={1} width={10} height={10} rx={2.5} fill={style.color} />
      ) : kind === "area" || kind === "band" ? (
        <>
          <rect x={1} y={3} width={22} height={9} rx={2} fill={style.color} fillOpacity={0.24} />
          <line
            x1={1}
            x2={23}
            y1={3}
            y2={3}
            stroke={style.color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray={(kind === "area" && style.dash) || undefined}
          />
        </>
      ) : kind === "marker" ? (
        <Marker shape={style.marker} x={6} y={6} size={8} color={style.color} ring={false} />
      ) : (
        <>
          <line x1={1} x2={23} y1={6} y2={6} stroke={style.color} strokeWidth={2} strokeLinecap="round" strokeDasharray={style.dash || undefined} />
          <Marker shape={style.marker} x={12} y={6} size={7} color={style.color} />
        </>
      )}
    </svg>
  );
}

// ------------------------------------------------------------------ legend

export type ChartLegendItem = { key: string; label: React.ReactNode; style: SeriesStyle };

/** The series legend. Labels wear text ink; the key beside each one carries its color, dash and marker. */
export function ChartLegend({
  items,
  kind = "line",
  className,
  ...props
}: Omit<React.ComponentProps<"ul">, "children"> & { items: ChartLegendItem[]; kind?: "line" | "area" | "band" | "bar" | "marker" }) {
  const t = useEtroMessages(i18n);
  return (
    <ul
      data-slot="chart-legend"
      aria-label={t("Legend")}
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ui text-muted-foreground", className)}
      {...props}
    >
      {items.map((item) => (
        <li key={item.key} className="inline-flex items-center gap-2">
          <SeriesKey style={item.style} kind={kind} />
          <span className="text-foreground">{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ readout

/**
 * The floating readout for the active data point. It sits beside its anchor, never under the pointer, flips to
 * stay inside the plot, and moves without animation because it follows a high-frequency input. It is
 * aria-hidden: the focused target already speaks the same values, and the table view holds all of them.
 */
export function ChartReadout({
  anchor,
  width,
  height,
  glide = false,
  className,
  children,
}: {
  anchor: { x: number; y: number } | null;
  width: number;
  height: number;
  /** Slides between anchors on the follow spring, for pointer moves. Keyboard moves stay instant. */
  glide?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const follow = useSpring("follow");
  const [ref, size] = useMeasure<HTMLDivElement>();
  const wasOpen = React.useRef(false);
  const opening = !!anchor && !wasOpen.current;
  React.useEffect(() => {
    wasOpen.current = !!anchor;
  });
  // Placed only while open. Closed, it stays where it last was: re-placing it when its own size is first measured,
  // a frame after it mounts, would move it in one frame with nothing to see.
  const placed = React.useRef({ x: 0, y: 0 });
  if (anchor) {
    const gap = 14;
    const fitsRight = anchor.x + gap + size.width <= width;
    let left = fitsRight || anchor.x < width / 2 ? anchor.x + gap : anchor.x - gap - size.width;
    left = Math.max(0, Math.min(left, width - size.width));
    const top = Math.max(-8, Math.min(anchor.y - size.height / 2, height - size.height + 8));
    placed.current = { x: Math.round(left), y: Math.round(top) };
  }
  return (
    <motion.div
      ref={ref}
      aria-hidden="true"
      data-slot="chart-readout"
      data-open={anchor ? "" : undefined}
      className={cn(
        // It floats over the plot: a shadow and no line, the line added in dark where shadows don't read.
        "pointer-events-none absolute top-0 left-0 z-10 grid min-w-32 gap-1 rounded-lg border border-transparent bg-popover px-3 py-2 text-meta text-popover-foreground shadow-float dark:border-border",
        "opacity-0 transition-opacity duration-(--etro-dur-fast) ease-out data-open:opacity-100",
        className,
      )}
      initial={false}
      animate={placed.current}
      // It appears where it belongs, then slides from point to point while the pointer moves.
      transition={glide && !opening ? follow : { duration: 0 }}
    >
      {children}
    </motion.div>
  );
}

/**
 * The View as table toggle's own glyph. Showing the table, the trend line draws back and three table rules draw in;
 * back to the chart, the rules retract and the line draws out again.
 */
function ViewGlyph({ table }: { table: boolean }) {
  const draw = "transition-[stroke-dashoffset] duration-(--etro-dur-toggle) ease-toggle reduced:transition-none";
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" className="lucide size-4">
      <rect x={1.75} y={2.25} width={12.5} height={11.5} rx={2} />
      <path d="M3.5 11 6.5 7.5 9 9.5 12.5 5" pathLength={1} strokeDasharray="1 1" className={draw} style={{ strokeDashoffset: table ? 1 : 0 }} />
      {[5.75, 8, 10.25].map((y, i) => (
        <path
          key={y}
          d={`M4 ${y}H12`}
          pathLength={1}
          strokeDasharray="1 1"
          className={draw}
          style={{ strokeDashoffset: table ? 0 : -1, transitionDelay: table ? `${60 + i * 50}ms` : "0ms" }}
        />
      ))}
    </svg>
  );
}

export function ChartReadoutTitle({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="chart-readout-title" className={cn("text-muted-foreground", className)} {...props} />;
}

/** One series in a readout. The value leads in strong ink; the series name follows in muted ink. */
export function ChartReadoutRow({
  style,
  label,
  value,
  kind = "line",
}: {
  style?: SeriesStyle;
  label: React.ReactNode;
  value: React.ReactNode;
  kind?: "line" | "marker";
}) {
  return (
    <div data-slot="chart-readout-row" className="flex items-center gap-2">
      {style ? <SeriesKey style={style} kind={kind} className="w-4" /> : null}
      <span className="font-semibold text-foreground tabular-nums">{value}</span>
      <span className="text-muted-foreground">{label}</span>
    </div>
  );
}

// ------------------------------------------------------------------ axes and direct labels

/**
 * Tick labels for the value axis, laid out in HTML beside the plot so they wrap, scale and space like any text.
 * An invisible copy of the widest label sizes the gutter.
 */
export function ChartYAxis({
  ticks,
  y,
  format,
  height,
  className,
}: {
  ticks: number[];
  y: (value: number) => number;
  format: (value: number) => string;
  height: number;
  className?: string;
}) {
  const labels = ticks.map(format);
  const widest = labels.reduce((a, b) => (b.length > a.length ? b : a), "");
  return (
    <div
      aria-hidden="true"
      data-slot="chart-y-axis"
      className={cn("relative pr-2 text-right text-meta text-muted-foreground tabular-nums", className)}
      style={{ height }}
    >
      <span className="invisible block h-0 whitespace-nowrap">{widest}</span>
      {ticks.map((t, i) => (
        <span
          key={t}
          className="absolute right-2 -translate-y-1/2 whitespace-nowrap"
          style={{ top: Math.round(y(t)) }}
        >
          {labels[i]}
        </span>
      ))}
    </div>
  );
}

export type AxisLabel = { key: string; position: number; label: string };

/** Follow the ticks' actual type scale, language and letter spacing, including a late font load. */
export function useTickSize(labels: readonly string[], className?: string) {
  const [ref, size] = useMeasure<HTMLSpanElement>();
  // Stack samples in one grid cell. The widest word need not have the most characters.
  const measure = labels.length ? (
    <span aria-hidden="true" className="invisible absolute top-0 left-0 size-0 overflow-hidden">
      <span ref={ref} className={cn("grid w-max text-meta whitespace-nowrap tabular-nums", className)}>
        {labels.map((label, i) => <span key={i} data-sample={label} className="col-start-1 row-start-1 before:content-[attr(data-sample)]" />)}
      </span>
    </span>
  ) : null;
  return { ...size, measure };
}

/**
 * Category or time labels along the bottom, centred on their points. A label that would run past either end of
 * the plot is held inside it instead, its edge on the plot's edge. Labels thin out to every second, third...
 * counted back from the latest, so they never collide (held ones included) and the most recent label always shows.
 */
export function ChartXAxis({ items, width, className }: { items: AxisLabel[]; width: number; className?: string }) {
  const tick = useTickSize(items.map((i) => i.label));
  const room = tick.width + 12;
  const last = items.length - 1;
  const every = axisEvery(items.map((i) => i.position), tick.width, width, room);
  return (
    <div aria-hidden="true" data-slot="chart-x-axis" className={cn("relative h-7 text-meta text-muted-foreground tabular-nums", className)}>
      {/* Until the plot is measured there is nowhere to put a label: one drawn now would sit at the start for a
          frame, then jump to its place. */}
      {width > 0 ? tick.measure : null}
      {width <= 0 || !tick.width ? null : items.map((item, i) =>
        (last - i) % every === 0 ? (
          <span
            key={item.key}
            className="absolute top-2 whitespace-nowrap"
            // Centred on its point, but never past the plot's ends: the shift is clamped by the label's own width.
            style={{ left: Math.round(item.position), translate: edgeHeld(item.position, width) }}
          >
            {item.label}
          </span>
        ) : null,
      )}
    </div>
  );
}

/** The x shift that centres a label at `position`, held so it starts at 0 and ends at `width` at the latest. */
export function edgeHeld(position: number, width: number) {
  const p = Math.round(position);
  return `clamp(${-p}px, -50%, calc(${Math.round(width) - p}px - 100%)) 0`;
}

/**
 * How many labels to step between shown ones so none collide: `room` apart, measured between where each label is
 * drawn once held inside the plot (as wide as `labelWidth`, the widest), counted back from the last.
 */
export function axisEvery(positions: readonly number[], labelWidth: number, width: number, room: number) {
  const n = positions.length;
  let every = Math.max(1, Math.ceil((n * room) / Math.max(1, width)));
  if (!labelWidth || width <= 0) return every;
  const half = labelWidth / 2;
  const at = (p: number) => (width < labelWidth ? half : Math.min(Math.max(p, half), width - half));
  for (; every < n; every++) {
    let clear = true;
    for (let i = n - 1 - every; i >= 0 && clear; i -= every) clear = at(positions[i + every]!) - at(positions[i]!) >= room;
    if (clear) break;
  }
  return every;
}

/**
 * Spreads labels that want to sit at `y` so none overlap: each keeps at least `gap` px from its neighbours and
 * stays within [top, bottom]. Labels keep their order.
 */
export function spreadLabels<T extends { y: number }>(items: T[], gap: number, top: number, bottom: number): Array<T & { labelY: number }> {
  const sorted = [...items].sort((a, b) => a.y - b.y).map((item) => ({ ...item, labelY: item.y }));
  for (let i = 0; i < sorted.length; i++) {
    const min = i === 0 ? top : sorted[i - 1]!.labelY + gap;
    sorted[i]!.labelY = Math.max(sorted[i]!.labelY, min);
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const max = i === sorted.length - 1 ? bottom : sorted[i + 1]!.labelY - gap;
    sorted[i]!.labelY = Math.min(sorted[i]!.labelY, max);
  }
  return sorted;
}

export type EndLabel = { key: string; y: number; style: SeriesStyle; label: string; value?: string };

/**
 * Direct labels beside the plot's right edge, one per series, at the height where each series ends. Labels that
 * would collide are spread apart and tied back to their series with a short leader line, so a reader never has
 * to match colors to a legend.
 */
export function ChartEndLabels({
  items,
  height,
  className,
  style,
}: {
  items: EndLabel[];
  height: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  const spread = spreadLabels(items, 20, 8, height - 8);
  const content = (item: EndLabel) => (
    <>
      <SeriesKey style={item.style} kind="marker" className="w-3" />
      <span className="font-medium text-foreground">{item.label}</span>
      {item.value ? <span className="text-muted-foreground tabular-nums">{item.value}</span> : null}
    </>
  );
  return (
    <div
      aria-hidden="true"
      data-slot="chart-end-labels"
      className={cn("relative text-meta leading-none", className)}
      style={{ height, ...style }}
    >
      <svg className="absolute inset-y-0 left-0 h-full w-3 overflow-visible" fill="none">
        {spread.map((item) =>
          Math.abs(item.labelY - item.y) > 2 ? (
            <path
              key={item.key}
              d={`M0,${f(item.y)}C6,${f(item.y)} 6,${f(item.labelY)} 12,${f(item.labelY)}`}
              className="stroke-input"
              strokeWidth={1}
            />
          ) : null,
        )}
      </svg>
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
          className="absolute left-4 flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap"
          style={{ top: Math.round(item.labelY) }}
        >
          {content(item)}
        </span>
      ))}
    </div>
  );
}

/**
 * Soft hairline gridlines at each tick: horizontal lines across a column chart, vertical ones across a bar chart
 * laid on its side. `length` is the plot's extent along the lines. The zero line is a step stronger.
 */
export function ChartGrid({
  ticks,
  scale,
  length,
  orientation = "horizontal",
}: {
  ticks: number[];
  scale: (value: number) => number;
  length: number;
  orientation?: "horizontal" | "vertical";
}) {
  return (
    <g aria-hidden="true" data-slot="chart-grid" shapeRendering="crispEdges">
      {ticks.map((t) => {
        const at = Math.round(scale(t)) + 0.5;
        const line = orientation === "horizontal" ? { x1: 0, x2: length, y1: at, y2: at } : { x1: at, x2: at, y1: 0, y2: length };
        return <line key={t} {...line} className={t === 0 ? "stroke-input/70" : "stroke-border"} strokeWidth={1} />;
      })}
    </g>
  );
}

// ------------------------------------------------------------------ table view

export type ChartTableColumn = { key: string; label: React.ReactNode; numeric?: boolean };
export type ChartTableData = {
  caption?: React.ReactNode;
  columns: ChartTableColumn[];
  rows: Array<Record<string, React.ReactNode>>;
};

/** The same data as a table. The first column names each row and is read as its header. */
export function ChartTable({ caption, columns, rows, className }: ChartTableData & { className?: string }) {
  return (
    <Table data-slot="chart-table" containerClassName={cn("max-h-80 rounded-lg shadow-none", className)}>
      {caption ? <TableCaption className="sr-only">{caption}</TableCaption> : null}
      <TableHeader>
        <TableRow>
          {columns.map((c) => (
            <TableHead key={c.key} className={c.numeric ? "text-right" : undefined}>
              {c.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, r) => (
          <TableRow key={r}>
            {columns.map((c, i) =>
              i === 0 ? (
                <TableHead key={c.key} scope="row">
                  {row[c.key]}
                </TableHead>
              ) : (
                <TableCell key={c.key} className={c.numeric ? "text-right tabular-nums" : undefined}>
                  {row[c.key]}
                </TableCell>
              ),
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// ------------------------------------------------------------------ frame

export type ChartView = "chart" | "table";

const ChartFrameContext = React.createContext<{ titleId: string; hintId: string } | null>(null);

/**
 * Ids from the surrounding ChartFrame: the title that names the plot, and a spot for a visually hidden keyboard
 * hint. Outside a frame, plots fall back to their own aria-label.
 */
export function useChartFrame() {
  return React.useContext(ChartFrameContext);
}

export type ChartFrameProps = Omit<React.ComponentProps<"div">, "title" | "children"> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** The title's element. Use a heading level that fits the page outline. */
  titleAs?: "h2" | "h3" | "h4" | "div";
  /** Controls beside the title, such as a range picker or a pause button. */
  actions?: React.ReactNode;
  legend?: React.ReactNode;
  /** The data as a table. When present, a "View as table" toggle swaps the plot for it. */
  table?: ChartTableData | null;
  view?: ChartView;
  defaultView?: ChartView;
  onViewChange?: (view: ChartView) => void;
  footer?: React.ReactNode;
  children?: React.ReactNode;
};

/**
 * The shared shell for every Etro chart: title, description, legend, actions, and a "View as table" toggle that
 * swaps the plot for an accessible table of the same data. The plot stays mounted while the table shows, so its
 * entrance never replays and live charts keep their place.
 */
export function ChartFrame({
  title,
  description,
  titleAs: Title = "div",
  actions,
  legend,
  table,
  view,
  defaultView = "chart",
  onViewChange,
  footer,
  className,
  children,
  ...props
}: ChartFrameProps) {
  const t = useEtroMessages(i18n);
  const id = React.useId();
  const [current, setCurrent] = useControllableState<ChartView>({
    value: view,
    defaultValue: defaultView,
    onChange: onViewChange,
    name: "ChartFrame",
    prop: "view",
  });
  const showTable = current === "table" && !!table;
  const context = React.useMemo(() => ({ titleId: `${id}-title`, hintId: `${id}-hint` }), [id]);
  return (
    <ChartFrameContext.Provider value={context}>
    <Card
      role="figure"
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      data-slot="chart"
      data-view={showTable ? "table" : "chart"}
      className={cn("min-w-0 gap-4 py-5 [--chart-surface:var(--card)]", className)}
      {...props}
    >
      <div data-slot="chart-header" className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5">
        <div className="grid min-w-0 gap-1">
          <Title id={`${id}-title`} data-slot="chart-title" className="text-title">
            {title}
          </Title>
          {description ? (
            <p id={`${id}-description`} data-slot="chart-description" className="text-ui text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {actions || table ? (
          <div data-slot="chart-actions" className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            {actions}
            {table ? (
              <Toggle
                variant="outline"
                size="sm"
                pressed={showTable}
                onPressedChange={(pressed) => setCurrent(pressed ? "table" : "chart")}
                aria-controls={`${id}-body`}
                // It rests on the card: a line and no shadow. On, it sits on the selection tint; its glyph says which view.
                className="h-auto min-h-7 max-w-full py-0.5 whitespace-normal shadow-none before:shadow-none data-pressed:bg-selected data-pressed:before:opacity-0"
              >
                <ViewGlyph table={showTable} />
                {t("View as table")}
              </Toggle>
            ) : null}
          </div>
        ) : null}
      </div>
      {legend ? (
        <div data-slot="chart-legend-row" className="px-5" hidden={showTable}>
          {legend}
        </div>
      ) : null}
      <div id={`${id}-body`} data-slot="chart-body" className="min-w-0 px-5">
        <div data-slot="chart-plot-view" hidden={showTable} className="min-w-0">
          {children}
        </div>
        {showTable ? <ChartTable {...table} className="animate-materialize" /> : null}
      </div>
      {footer ? (
        <div data-slot="chart-footer" className="px-5 text-ui text-muted-foreground">
          {footer}
        </div>
      ) : null}
    </Card>
    </ChartFrameContext.Provider>
  );
}

/**
 * The cartesian layout every axis chart shares: value ticks on the left, the plot in the middle, direct labels on
 * the right and category labels underneath. Each region sizes itself from its text.
 */
export function ChartCartesian({
  yAxis,
  endLabels,
  xAxis,
  plotRef,
  height,
  children,
  className,
}: {
  yAxis?: React.ReactNode;
  endLabels?: React.ReactNode;
  xAxis?: React.ReactNode;
  plotRef: (node: HTMLDivElement | null) => void | (() => void);
  height: number;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div data-slot="chart-cartesian" className={cn("grid grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_auto]", className)}>
      <div className="col-start-1 row-start-1">{yAxis}</div>
      <div ref={plotRef} data-slot="chart-plot" className="relative col-start-2 row-start-1 min-w-0" style={{ height }}>
        {children}
      </div>
      <div className="col-start-3 row-start-1">{endLabels}</div>
      <div className="col-start-2 row-start-2 min-w-0">{xAxis}</div>
    </div>
  );
}

/** A visually hidden hint naming the keys that move through a chart's points. */
export function ChartKeyHint({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <span id={id} className="sr-only">
      {children}
    </span>
  );
}

/**
 * Measures a chart's plot. `plotRef` goes on the plot element; `plot` is that element for viewport checks, and
 * `width` its measured width. `boxRef` and `box` measure the whole chart, to decide what fits.
 */
export function useChartPlot() {
  const [measurePlot, { width }] = useMeasure<HTMLDivElement>();
  const [boxRef, box] = useMeasure<HTMLDivElement>();
  const plot = React.useRef<HTMLDivElement | null>(null);
  const plotRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      plot.current = node;
      return measurePlot(node);
    },
    [measurePlot],
  );
  return { plot, plotRef, width, boxRef, box };
}

/** The table view for index-based series data: one row per index, one column per series. */
export function seriesTable({
  caption,
  indexLabel,
  labels,
  series,
  values,
  format,
  total,
}: {
  caption?: React.ReactNode;
  indexLabel: string;
  labels: string[];
  series: ChartSeries[];
  values: Array<Array<number | null>>;
  format: (value: number) => string;
  /** Adds a total column, for stacked charts. */
  total?: string;
}): ChartTableData {
  return {
    caption,
    columns: [
      { key: "__index", label: indexLabel },
      ...series.map((s) => ({ key: s.key, label: s.label, numeric: true })),
      ...(total ? [{ key: "__total", label: total, numeric: true }] : []),
    ],
    rows: labels.map((label, i) => {
      const row: Record<string, React.ReactNode> = { __index: label };
      let sum = 0;
      series.forEach((s, k) => {
        const v = values[k]?.[i] ?? null;
        sum += v ?? 0;
        row[s.key] = v === null ? "No data" : format(v);
      });
      if (total) row.__total = format(sum);
      return row;
    }),
  };
}

/** A readable name for a data field: "activeUsers" becomes "Active users". */
export function fieldLabel(key: string) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ------------------------------------------------------------------ the series plot behind line and area charts

export type ChartReference = {
  value: number;
  label: string;
  /**
   * The point the reference names, by its index value, such as "Sep". Its line and label then wait for the series
   * to draw on as far as that point, so the label never names a point the line has not reached.
   */
  at?: string;
};

export type SeriesPlotProps = {
  /** Lines alone, or lines over soft area fills. */
  variant: "line" | "area";
  data: ChartDatum[];
  /** The field that names each point along the x axis, such as a date. */
  index: string;
  /** The x axis's name in the table view and the keyboard hint. Defaults to the index field, readable. */
  indexLabel?: string;
  series: ChartSeries[];
  /** Formats values in direct labels, readouts and the table: Intl options or a function. */
  format?: ValueFormat;
  locale?: Intl.LocalesArgument;
  /** Formats the index field for axis labels, readouts and the table. */
  indexFormat?: (value: ChartDatum[string], index: number) => string;
  curve?: Curve;
  /** Plot height in px. */
  height?: number;
  /** Area only: stacks series on each other, so the top edge reads as the total. */
  stacked?: boolean;
  /** Starts the value axis at zero. Areas always do. */
  includeZero?: boolean;
  /** Labelled horizontal lines, such as a target or an SLO. */
  references?: ChartReference[];
  /** Markers on every point. By default only the last point and the active one carry markers. */
  showPoints?: boolean;
  /** Direct labels where each series ends. They step aside to the legend when the chart is narrow. */
  endLabels?: boolean;
  className?: string;
};

const PAD_X = 8;
const PAD_TOP = 14;
const PAD_BOTTOM = 2;
/** Below this width direct labels would squeeze the plot, so the legend carries identity alone. */
const END_LABEL_MIN = 440;

const indexLabels = (data: ChartDatum[], index: string, indexFormat?: SeriesPlotProps["indexFormat"]) =>
  data.map((d, i) => (indexFormat ? indexFormat(d[index], i) : String(d[index] ?? "")));

/** Closed areas from each run of points down to a baseline. A gap in the data leaves a gap in the fill. */
function baselineAreas(points: ReadonlyArray<Point | null>, baseline: number, curve: Curve) {
  return runs(points)
    .filter((run) => run.length > 1)
    .map((run) => areaPath(run, run.map(([x]) => [x, baseline] as const), curve))
    .join("");
}

/**
 * The plot behind LineChart and AreaChart: gridlines, lines or areas, markers, direct labels, a crosshair readout
 * and one keyboard target per index. Series draw on once when they enter view and glide on the settle spring when
 * the data changes; the value axis glides with them.
 */
export function SeriesPlot({
  variant,
  data,
  index,
  indexLabel,
  series,
  format,
  locale: localeProp,
  indexFormat,
  curve = "monotone",
  height = 240,
  stacked = false,
  includeZero = true,
  references = [],
  showPoints = false,
  endLabels = true,
  className,
}: SeriesPlotProps) {
  // The locale given, else the provider's; "en-US" without either, as before the locale layer.
  const providedLocale = useProvidedLocale();
  const locale = localeProp ?? providedLocale ?? "en-US";
  const t = useEtroMessages(i18n);
  const frame = useChartFrame();
  const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const fmt = useFormatter(format, locale);
  const { plot, plotRef, width, boxRef, box } = useChartPlot();
  const { progress } = useChartReveal(plot);
  const labels = indexLabels(data, index, indexFormat);
  const styles = series.map((s, i) => seriesStyle(i, s.color));
  const isArea = variant === "area";
  const isStacked = isArea && stacked;
  const raw = React.useMemo(() => series.map((s) => data.map((d) => chartNumber(d[s.key]))), [data, series]);
  const zeroed = React.useMemo(() => raw.map((row) => row.map((v) => v ?? 0)), [raw]);

  const extent = isStacked
    ? (() => {
        const { lower, upper } = stackSeries(zeroed);
        return [...lower.flat(), ...upper.flat()];
      })()
    : raw.flat().filter((v): v is number => v !== null);
  const zero = includeZero || isArea ? [0] : [];
  const lo = Math.min(...zero, ...extent, ...references.map((r) => r.value));
  const hi = Math.max(...zero, ...extent, ...references.map((r) => r.value));
  const ticks = axisTicks(Number.isFinite(lo) ? lo : 0, Number.isFinite(hi) ? hi : 1);
  const tickFormat = makeTickFormatter(format, locale, ticks);
  const t0 = ticks[0]!;
  const t1 = ticks[ticks.length - 1]!;

  // The domain rides along with the values, so gridlines and marks glide together when the scale changes.
  const target = React.useMemo(() => [...zeroed, [t0, t1]], [zeroed, t0, t1]);
  const morphed = useMorph(target);
  const shown = morphed.slice(0, -1);
  const [d0, d1] = morphed[morphed.length - 1] as [number, number];

  const xs = pointPositions(data.length, PAD_X, Math.max(PAD_X, width - PAD_X));
  const y = scaleLinear([d0, d1], [height - PAD_BOTTOM, PAD_TOP]);
  const baseline = y(Math.min(Math.max(0, d0), d1));
  const stack = isStacked ? stackSeries(shown) : null;
  const tops = stack ? stack.upper : shown;
  const point = (s: number, i: number, v: number): Point | null =>
    xs[i] === undefined || (!isStacked && raw[s]?.[i] === null) ? null : [xs[i]!, y(v)];
  const topPoints = tops.map((row, s) => row.map((v, i) => point(s, i, v)));
  const lastIndex = raw.map((row) => {
    for (let i = row.length - 1; i >= 0; i--) if (row[i] !== null) return i;
    return -1;
  });

  const targets = useChartTargets(data.length, { start: "last" });
  const active = targets.active;
  const follow = useSpring("follow");
  const press = useSpring("press");
  // Pointer moves glide; keyboard moves land at once.
  const glide = targets.hovered !== null;
  const [pointerY, setPointerY] = React.useState<number | null>(null);
  // In a stacked area, the band under the pointer gathers into a deeper wash and the others thin back.
  const band =
    stack && active !== null && pointerY !== null && targets.hovered !== null
      ? series.findIndex((_, k) => pointerY >= y(stack.upper[k]![active]!) && pointerY <= y(stack.lower[k]![active]!))
      : -1;
  const crosshairShown = React.useRef(false);
  const crosshairJump = active !== null && !crosshairShown.current;
  React.useEffect(() => {
    crosshairShown.current = active !== null;
  });
  const showEndLabels = endLabels && box.width >= END_LABEL_MIN && data.length > 0;
  const fade = Math.max(0, Math.min(1, (progress - 0.55) / 0.45));
  // How far the series have drawn on, in px across the plot: the right edge of the reveal's clip.
  const drawnTo = (width + 24) * Math.max(0, progress) - 12;
  /** A reference that names a point shows once the line has drawn on as far as that point; any other shows at once. */
  const referenceShown = (r: ChartReference) => {
    if (r.at === undefined) return true;
    const i = data.findIndex((d) => String(d[index]) === r.at);
    return i < 0 || xs[i] === undefined || drawnTo >= xs[i]!;
  };
  const value = (s: number, i: number) => (raw[s]?.[i] == null ? t("No data") : fmt(raw[s]![i]!));
  const total = (i: number) => fmt(zeroed.reduce((sum, row) => sum + (row[i] ?? 0), 0));
  const order = isStacked ? series.map((_, k) => k).reverse() : series.map((_, k) => k);

  const describe = (i: number) =>
    `${labels[i]}: ${order.map((k) => `${series[k]!.label} ${raw[k]?.[i] == null ? t("no data") : value(k, i)}`).join(", ")}${isStacked ? t(", total {i}", { i: total(i) }) : ""}`;

  const columns = xs.map((x, i) => ({
    left: i === 0 ? 0 : (xs[i - 1]! + x) / 2,
    right: i === xs.length - 1 ? width : (x + xs[i + 1]!) / 2,
  }));
  const anchorY =
    active === null ? 0 : Math.min(height / 2, ...topPoints.map((row) => row[active]?.[1] ?? Infinity).filter(Number.isFinite));

  const endItems: EndLabel[] = series.flatMap((s, k) => {
    const i = lastIndex[k]!;
    if (i < 0) return [];
    const at = stack ? (stack.lower[k]![i]! + stack.upper[k]![i]!) / 2 : shown[k]![i]!;
    return [{ key: s.key, y: y(at), style: styles[k]!, label: s.label, value: fmt(raw[k]![i]!) }];
  });

  return (
    <div ref={boxRef} data-slot={`${variant}-chart`} className={cn("min-w-0", className)}>
      <ChartCartesian
        height={height}
        plotRef={plotRef}
        yAxis={<ChartYAxis ticks={ticks} y={y} format={tickFormat} height={height} />}
        xAxis={
          <ChartXAxis width={width} items={labels.map((label, i) => ({ key: `${i}`, position: xs[i] ?? 0, label }))} />
        }
        endLabels={showEndLabels ? <ChartEndLabels height={height} className="pl-2" style={{ opacity: fade }} items={endItems} /> : null}
      >
        {width > 0 ? (
          <>
            <svg
              width={width}
              height={height}
              role="group"
              aria-labelledby={frame?.titleId}
              aria-describedby={frame?.hintId}
              className="absolute inset-0 touch-pan-y overflow-visible"
              onPointerMove={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                targets.hover(nearestIndex(xs, event.clientX - rect.left));
                setPointerY(event.clientY - rect.top);
              }}
              onPointerLeave={() => {
                targets.hover(null);
                setPointerY(null);
              }}
            >
              <defs>
                <clipPath id={`${uid}-reveal`}>
                  <rect x={-12} y={-16} width={(width + 24) * Math.max(0, progress)} height={height + 32} />
                </clipPath>
                {isArea
                  ? styles.map((style, k) => (
                      <linearGradient key={k} id={`${uid}-fill-${k}`} x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0" stopColor={style.color} className={isStacked ? "[stop-opacity:0.28] dark:[stop-opacity:0.34]" : "[stop-opacity:0.24] dark:[stop-opacity:0.3]"} />
                        <stop offset="1" stopColor={style.color} className={isStacked ? "[stop-opacity:0.1] dark:[stop-opacity:0.14]" : "[stop-opacity:0.02]"} />
                      </linearGradient>
                    ))
                  : null}
              </defs>
              <ChartGrid ticks={ticks} scale={y} length={width} />
              {references.map((r) => (
                <line
                  key={r.label}
                  aria-hidden="true"
                  x1={0}
                  x2={width}
                  y1={Math.round(y(r.value)) + 0.5}
                  y2={Math.round(y(r.value)) + 0.5}
                  data-slot="chart-reference-line"
                  className="stroke-muted-foreground/70 transition-opacity duration-(--etro-dur-fast) ease-out reduced:transition-none"
                  style={{ opacity: referenceShown(r) ? 1 : 0 }}
                  strokeDasharray="2 4"
                  strokeWidth={1}
                />
              ))}
              {active !== null && xs[active] !== undefined ? (
                <motion.g
                  aria-hidden="true"
                  initial={false}
                  animate={{ x: Math.round(xs[active]!) + 0.5 }}
                  transition={glide && !crosshairJump ? follow : { duration: 0 }}
                >
                  <line x1={0} x2={0} y1={PAD_TOP - 6} y2={height} className="stroke-input" strokeWidth={1} />
                </motion.g>
              ) : null}
              <g aria-hidden="true" clipPath={`url(#${uid}-reveal)`}>
                {isArea
                  ? topPoints.map((row, k) => (
                      <path
                        key={`fill-${series[k]!.key}`}
                        d={
                          stack
                            ? areaPath(
                                row.filter((p): p is Point => p !== null),
                                stack.lower[k]!.map((v, i) => [xs[i]!, y(v)] as const).filter((_, i) => row[i] !== null),
                                curve,
                              )
                            : baselineAreas(row, baseline, curve)
                        }
                        fill={`url(#${uid}-fill-${k})`}
                        className="transition-opacity duration-(--etro-dur-base) ease-out"
                        style={{ opacity: band < 0 || band === k ? 1 : 0.45 }}
                      />
                    ))
                  : null}
                {band >= 0 && stack ? (
                  <path
                    d={areaPath(
                      topPoints[band]!.filter((p): p is Point => p !== null),
                      stack.lower[band]!.map((v, i) => [xs[i]!, y(v)] as const),
                      curve,
                    )}
                    fill={styles[band]!.color}
                    fillOpacity={0.16}
                    className="pointer-events-none"
                  />
                ) : null}
                {topPoints.map((row, k) => (
                  <path
                    key={series[k]!.key}
                    d={linePath(row, curve)}
                    fill="none"
                    stroke={styles[k]!.color}
                    strokeWidth={band === k ? 3 : 2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={(!isStacked && styles[k]!.dash) || undefined}
                  />
                ))}
                {topPoints.map((row, k) =>
                  row.map((p, i) => {
                    if (!p || i === active) return null;
                    if (!showPoints && i !== lastIndex[k]) return null;
                    return <Marker key={`${k}-${i}`} shape={styles[k]!.marker} x={p[0]} y={p[1]} color={styles[k]!.color} />;
                  }),
                )}
                {active !== null
                  ? topPoints.map((row, k) => {
                      const p = row[active];
                      if (!p) return null;
                      // Each marker swells out of its line where the readout lands.
                      return (
                        <motion.g
                          key={`active-${k}-${active}`}
                          initial={{ scale: 0.25 }}
                          animate={{ scale: 1 }}
                          transition={press}
                        >
                          <Marker shape={styles[k]!.marker} x={p[0]} y={p[1]} size={10} color={styles[k]!.color} />
                        </motion.g>
                      );
                    })
                  : null}
              </g>
              {columns.map((c, i) => (
                <rect
                  key={i}
                  {...targets.targetProps(i)}
                  role="img"
                  aria-label={describe(i)}
                  x={c.left + 1}
                  y={1}
                  width={Math.max(0, c.right - c.left - 2)}
                  height={height - 2}
                  rx={6}
                  className="fill-transparent stroke-transparent outline-none focus-visible:stroke-ring"
                  strokeWidth={2}
                />
              ))}
            </svg>
            {references.map((r) => (
              <span
                key={r.label}
                data-slot="chart-reference"
                // A label that names a point arrives with the line, at full ink: it fades in as the draw-on reaches it.
                className="pointer-events-none absolute right-1 -translate-y-full rounded-sm bg-[var(--chart-surface,var(--card))] px-1 pb-0.5 text-meta leading-none text-muted-foreground transition-opacity duration-(--etro-dur-fast) ease-out reduced:transition-none"
                style={{ top: Math.round(y(r.value)) - 1, opacity: referenceShown(r) ? 1 : 0 }}
              >
                {r.label}
              </span>
            ))}
            <ChartReadout
              anchor={active !== null && xs[active] !== undefined ? { x: xs[active]!, y: anchorY } : null}
              width={width}
              height={height}
              glide={glide}
            >
              {active !== null ? (
                <>
                  <ChartReadoutTitle>{labels[active]}</ChartReadoutTitle>
                  {order.map((k) => (
                    <ChartReadoutRow key={series[k]!.key} style={styles[k]} label={series[k]!.label} value={value(k, active)} />
                  ))}
                  {isStacked ? (
                    <div className="mt-0.5 flex items-center gap-2 border-t border-border pt-1">
                      <span className="w-4" />
                      <span className="font-semibold text-foreground tabular-nums">{total(active)}</span>
                      <span className="text-muted-foreground">{t("Total")}</span>
                    </div>
                  ) : null}
                </>
              ) : null}
            </ChartReadout>
          </>
        ) : null}
      </ChartCartesian>
      <ChartKeyHint id={frame?.hintId}>
        {t("Use the left and right arrow keys to move between")}{" "}{(indexLabel ?? fieldLabel(index)).toLowerCase()}{" "}{t("points, Home and End to jump to the ends, and Escape to hide the readout.")}
      </ChartKeyHint>
    </div>
  );
}

/** The frame, legend and table every series chart shares, around a SeriesPlot. */
export function seriesFrameParts({
  data,
  index,
  indexLabel,
  indexFormat,
  series,
  format,
  locale = "en-US",
  title,
  legend,
  legendKind,
  total,
}: Pick<SeriesPlotProps, "data" | "index" | "indexLabel" | "indexFormat" | "series" | "format" | "locale"> & {
  title: React.ReactNode;
  legend?: boolean;
  legendKind: "line" | "area" | "band" | "bar";
  total?: string;
}) {
  const styles = series.map((s, i) => seriesStyle(i, s.color));
  const showLegend = legend ?? series.length >= 2;
  return {
    legend: showLegend ? (
      <ChartLegend kind={legendKind} items={series.map((s, i) => ({ key: s.key, label: s.label, style: styles[i]! }))} />
    ) : null,
    table: seriesTable({
      caption: typeof title === "string" ? title : undefined,
      indexLabel: indexLabel ?? fieldLabel(index),
      labels: indexLabels(data, index, indexFormat),
      series,
      values: series.map((s) => data.map((d) => chartNumber(d[s.key]))),
      format: makeFormatter(format, locale),
      total,
    }),
  };
}
