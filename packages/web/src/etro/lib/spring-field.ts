"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { PARADIGM_SPRINGS, useParadigm, type BaseSpring, type Paradigm } from "@/etro/lib/motion";

/**
 * Spring field: the drawing kit for Etro's kinetic charts. Many numbers, each on one of the theme's springs, stepped
 * together in one animation frame and written straight to the DOM, so a chart's points move without a render. A new
 * target mid-flight continues from what is drawn, with its speed, and each value can wait its turn, which is how a
 * change travels across a chart as a wave.
 *
 * Beside the field: when a chart builds (the first time it is seen), its measured size, round axis tops, and the
 * curves a chart draws (a monotone line that never overshoots a value, the area under it, the band between two
 * lines), with the timings a chart's drawing takes.
 */

// ---------------------------------------------------------------- timing

/**
 * How long a chart takes to draw itself, in ms. A control answers within 360ms; a line, a band or a row of bars
 * crosses a whole plot, so its build is given 720ms. It plays when the chart arrives or its data changes, never on
 * a loop. Items that use it set `motion.budgetMs` and say why.
 */
export const SKETCH_MS = 720;
/** The curve a drawn line follows: quick off the mark, long to seat. */
export const SKETCH_EASE = [0.2, 0, 0, 1] as const;
/** How long a churning glyph holds one character before the next, in ms. */
export const FLICKER_MS = 42;
/** How long a settled change stays marked, in ms. */
export const HOLD_MS = 1400;

// ---------------------------------------------------------------- the field

export type FieldTo = {
  /** The spring every value rides to this target. */
  spring?: BaseSpring;
  /** How long value `i` waits before it starts, in ms. A wave across a chart is a delay that grows with distance. */
  delay?: (i: number) => number;
  /** Land at once, with no travel. */
  jump?: boolean;
};

const springOf = (paradigm: Paradigm, name: BaseSpring) => PARADIGM_SPRINGS[paradigm][name] ?? null;

/**
 * Many numbers, each on a spring, stepped in one animation frame. Subscribers are called with every value on each
 * frame the field moves, and nothing re-renders while it does. Under the reduced paradigm, or with `still`, every
 * target lands at once.
 */
export class SpringField {
  values: Float64Array;
  /** Land every target at once. */
  still = false;
  /** The paradigm whose springs the field rides. */
  paradigm: Paradigm = "balanced";
  private velocity: Float64Array;
  private target: Float64Array;
  private wake: Float64Array;
  private k = 620;
  private c = 39.8;
  private frame = 0;
  private last = 0;
  private listeners = new Set<(values: Float64Array) => void>();

  /** How close to its target a value must come, in its own units, to count as there. */
  private precision: number;

  constructor(
    initial: ArrayLike<number>,
    precision = 0.01,
  ) {
    this.precision = precision;
    this.values = Float64Array.from(initial);
    this.target = Float64Array.from(initial);
    this.velocity = new Float64Array(initial.length);
    this.wake = new Float64Array(initial.length);
  }

  /** Where each value is headed. */
  get targets(): Float64Array {
    return this.target;
  }

  /** True while any value is still on its way. */
  get moving(): boolean {
    return this.frame !== 0;
  }

  to(targets: ArrayLike<number>, { spring = "morph", delay, jump = false }: FieldTo = {}) {
    if (targets.length !== this.values.length) this.resize(targets);
    const config = springOf(this.paradigm, spring);
    const land = jump || this.still || !config;
    if (config) {
      this.k = config.stiffness / config.mass;
      this.c = (2 * config.dampingRatio * Math.sqrt(config.stiffness * config.mass)) / config.mass;
    }
    const now = typeof performance === "undefined" ? 0 : performance.now();
    for (let i = 0; i < targets.length; i++) {
      this.target[i] = targets[i]!;
      this.wake[i] = land || !delay ? 0 : now + delay(i);
    }
    if (land) {
      this.stop();
      this.values.set(this.target);
      this.velocity.fill(0);
      this.emit();
      return;
    }
    if (!this.frame && typeof requestAnimationFrame !== "undefined") {
      this.last = now;
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  subscribe(fn: (values: Float64Array) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  stop() {
    if (this.frame && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Steps the field by `dt` seconds. The frame loop calls it; a test can too. Returns whether anything still moves. */
  step(dt: number, now: number): boolean {
    const steps = Math.max(1, Math.ceil(dt / 0.004));
    const h = dt / steps;
    const { values, velocity, target, wake, k, c, precision } = this;
    let moving = false;
    for (let i = 0; i < values.length; i++) {
      let x = values[i]!;
      let v = velocity[i]!;
      const t = target[i]!;
      if (x === t && v === 0) continue;
      if (now < wake[i]!) {
        moving = true;
        continue;
      }
      for (let s = 0; s < steps; s++) {
        v += (-k * (x - t) - c * v) * h;
        x += v * h;
      }
      if (Math.abs(x - t) < precision && Math.abs(v) < precision * 100) {
        x = t;
        v = 0;
      } else moving = true;
      values[i] = x;
      velocity[i] = v;
    }
    return moving;
  }

  /** A new length keeps what overlaps; values that are new arrive already at their target. */
  private resize(targets: ArrayLike<number>) {
    const n = targets.length;
    const grow = (from: Float64Array, fill: (i: number) => number) => {
      const next = new Float64Array(n);
      for (let i = 0; i < n; i++) next[i] = i < from.length ? from[i]! : fill(i);
      return next;
    };
    this.values = grow(this.values, (i) => targets[i]!);
    this.target = grow(this.target, (i) => targets[i]!);
    this.velocity = grow(this.velocity, () => 0);
    this.wake = grow(this.wake, () => 0);
  }

  private emit() {
    for (const fn of this.listeners) fn(this.values);
  }

  private tick = (now: number) => {
    // A frame that arrives late (a background tab) advances two frames' worth at most, so nothing leaps.
    const dt = Math.min(now - this.last, 34) / 1000;
    this.last = now;
    const moving = this.step(dt, now);
    // Settled before the last paint, so a painter can tell the frame that lands from the ones in flight.
    this.frame = moving ? requestAnimationFrame(this.tick) : 0;
    this.emit();
  };
}

/** A spring field that lives as long as the component, rides the paradigm's springs and lands at once when reduced. */
export function useSpringField(initial: () => ArrayLike<number>, precision?: number): SpringField {
  const ref = React.useRef<SpringField | null>(null);
  ref.current ??= new SpringField(initial(), precision);
  const field = ref.current;
  const paradigm = useParadigm();
  field.paradigm = paradigm;
  field.still = paradigm === "reduced";
  React.useEffect(() => () => field.stop(), [field]);
  return field;
}

/** Draws a field: once now, again whenever `deps` change, and on every frame the field moves. */
export function useFieldPaint(field: SpringField, paint: (values: Float64Array) => void, deps: React.DependencyList) {
  const fn = React.useRef(paint);
  fn.current = paint;
  React.useLayoutEffect(() => {
    fn.current(field.values);
    return field.subscribe((values) => fn.current(values));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field, ...deps]);
}

// ---------------------------------------------------------------- size and arrival

/** An element's inner size, read before paint and kept current. Zero until it is measured. */
export function usePlotSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = React.useRef<T>(null);
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/**
 * When a chart builds. False until its element first comes into view, then true; false for one frame and true again
 * each time `replay` changes. Marks build; words never wait, so a page reads whole before anything has drawn.
 */
export function useBuild(ref: React.RefObject<Element | null>, replay: unknown = 0): boolean {
  const [seen, setSeen] = React.useState(false);
  const [built, setBuilt] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { threshold: 0.2 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  React.useEffect(() => {
    if (!seen) return;
    setBuilt(false);
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setBuilt(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [seen, replay]);
  return built;
}

const FINE = "(hover: hover) and (pointer: fine)";
const subscribeFine = (onChange: () => void) => {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(FINE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/** True where there is a mouse or a trackpad. Motion that follows the pointer, such as a hover wash, waits for it. */
export function useFinePointer(): boolean {
  return React.useSyncExternalStore(
    subscribeFine,
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(FINE).matches : true),
    () => true,
  );
}

// ---------------------------------------------------------------- numbers

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** The next round number at or above `v` that also cuts into four round steps: 1, 1.2, 1.6, 2, 2.4, 3.2, 4, 6 or 8 times a power of ten. */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(v));
  const lead = v / power;
  const step = [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 6, 8, 10].find((s) => lead <= s + 1e-9) ?? 10;
  return Math.round(step * power * 1e6) / 1e6;
}

/** Evenly spaced values from 0 to `max`, both included. */
export function ticksTo(max: number, count = 4): number[] {
  return Array.from({ length: count + 1 }, (_, i) => (max * i) / count);
}

/** Up to `count` evenly spread indexes into a series of `n`, the first and last always among them. */
export function spread(n: number, count: number): number[] {
  if (n <= 0) return [];
  if (n <= count) return Array.from({ length: n }, (_, i) => i);
  return Array.from({ length: count }, (_, i) => Math.round((i * (n - 1)) / (count - 1)));
}

/** A small seeded random source, so sample data is the same on the server and in the browser. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- curves

/**
 * The tangents of a monotone curve through the points (Fritsch and Carlson, as d3 draws it): it never overshoots a
 * value, so a spend line never dips below a day it passes through.
 */
export function tangents(xs: ArrayLike<number>, ys: ArrayLike<number>): number[] {
  const n = xs.length;
  const t = new Array<number>(n).fill(0);
  if (n < 2) return t;
  const slope = (i: number) => (ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]! || 1);
  if (n === 2) {
    t[0] = t[1] = slope(0);
    return t;
  }
  for (let i = 1; i < n - 1; i++) {
    const h0 = xs[i]! - xs[i - 1]!;
    const h1 = xs[i + 1]! - xs[i]!;
    const s0 = slope(i - 1);
    const s1 = slope(i);
    const p = (s0 * h1 + s1 * h0) / (h0 + h1 || 1);
    t[i] = (Math.sign(s0) + Math.sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
  }
  t[0] = (3 * slope(0) - t[1]!) / 2;
  t[n - 1] = (3 * slope(n - 2) - t[n - 2]!) / 2;
  return t;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** A smooth line through the points, as an SVG path. `move` is false to continue a path already begun. */
export function linePath(xs: ArrayLike<number>, ys: ArrayLike<number>, move = true): string {
  const n = xs.length;
  if (!n) return "";
  const t = tangents(xs, ys);
  let d = `${move ? "M" : "L"}${r1(xs[0]!)},${r1(ys[0]!)}`;
  for (let i = 0; i < n - 1; i++) {
    const dx = (xs[i + 1]! - xs[i]!) / 3;
    d += `C${r1(xs[i]! + dx)},${r1(ys[i]! + t[i]! * dx)} ${r1(xs[i + 1]! - dx)},${r1(ys[i + 1]! - t[i + 1]! * dx)} ${r1(xs[i + 1]!)},${r1(ys[i + 1]!)}`;
  }
  return d;
}

/** The same line, closed down to `base`: the shape an area fills. */
export function areaPath(xs: ArrayLike<number>, ys: ArrayLike<number>, base: number): string {
  const n = xs.length;
  if (!n) return "";
  return `${linePath(xs, ys)}L${r1(xs[n - 1]!)},${r1(base)}L${r1(xs[0]!)},${r1(base)}Z`;
}

/** The band between two lines: along the top, then back along the bottom. A stacked area's layer is one. */
export function bandPath(xs: ArrayLike<number>, top: ArrayLike<number>, bottom: ArrayLike<number>): string {
  const n = xs.length;
  if (!n) return "";
  const rx = Array.from({ length: n }, (_, i) => xs[n - 1 - i]!);
  const rb = Array.from({ length: n }, (_, i) => bottom[n - 1 - i]!);
  return `${linePath(xs, top)}${linePath(rx, rb, false)}Z`;
}

/** The height of that line at `x`, on the curve itself, so a pen riding the line never leaves it. */
export function curveAt(xs: ArrayLike<number>, ys: ArrayLike<number>, x: number): number {
  const n = xs.length;
  if (!n) return 0;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let i = 0;
  while (i < n - 2 && xs[i + 1]! < x) i++;
  const t = tangents(xs, ys);
  const h = xs[i + 1]! - xs[i]!;
  const u = (x - xs[i]!) / h;
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * ys[i]! + (u3 - 2 * u2 + u) * h * t[i]! + (-2 * u3 + 3 * u2) * ys[i + 1]! + (u3 - u2) * h * t[i + 1]!;
}

/** `values` read at `count` evenly spaced places along their own curve, so series of any length can morph. */
export function resample(values: readonly number[], count: number): number[] {
  const n = values.length;
  if (n === 0) return new Array<number>(count).fill(0);
  if (n === 1 || count === 1) return new Array<number>(count).fill(values[0]!);
  const xs = values.map((_, i) => i);
  return Array.from({ length: count }, (_, i) => curveAt(xs, values, (i / (count - 1)) * (n - 1)));
}

/** A calmer copy of a series: each point becomes the mean of its neighbours, `reach` to each side. */
export function smoothed(values: ArrayLike<number>, reach: number): number[] {
  const n = values.length;
  return Array.from({ length: n }, (_, i) => {
    let total = 0;
    let count = 0;
    for (let j = Math.max(0, i - reach); j <= Math.min(n - 1, i + reach); j++) {
      total += values[j]!;
      count++;
    }
    return count ? total / count : 0;
  });
}

/**
 * Where a shape's points sit while a wait sweeps it: behind the sweep each point has relaxed toward the calm copy,
 * ahead of it each is still where it was. `progress` runs 0 to 1 across the points.
 */
export function swept(detail: ArrayLike<number>, calm: ArrayLike<number>, progress: number, depth = 0.8): number[] {
  const n = detail.length;
  return Array.from({ length: n }, (_, i) => {
    const behind = clamp((progress * 1.12 - i / Math.max(1, n - 1)) / 0.12, 0, 1);
    return lerp(detail[i]!, calm[i]!, behind * depth);
  });
}
