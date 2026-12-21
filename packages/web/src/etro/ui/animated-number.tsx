"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import {
  AnimatePresence,
  LayoutGroup,
  animate,
  frame,
  motion,
  useMotionValue,
  useVelocity,
  type MotionValue,
  type Transition,
  type Variants,
} from "motion/react";
import { useMotionTokens, useParadigm, useSpring, type SpringName } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { warmTwin } from "@/etro/lib/warm-portal";
import { useProvidedLocale } from "@/etro/lib/etro-locale";

// ---------------------------------------------------------------- formatting

export type NumberToken =
  | {
      type: "digit";
      /** Stable across values: integer places count from the decimal point (i0 is the ones place), fractions from it (f1). */
      key: string;
      digit: number;
      /** The value truncated at this place, signed. Its change tells continuous mode how far this wheel travels. */
      count: number;
    }
  | { type: "symbol"; key: string; text: string };

/** The ten digit glyphs of the formatter's numbering system, so Arabic-Indic or Devanagari digits roll too. */
export function digitGlyphs(formatter: Intl.NumberFormat): string[] {
  const { numberingSystem } = formatter.resolvedOptions();
  const f = new Intl.NumberFormat("en-US", { numberingSystem, useGrouping: false });
  return Array.from({ length: 10 }, (_, i) => f.format(i));
}

/**
 * Splits a formatted number into digit wheels and symbols with keys that stay put between values,
 * so 999 → 1,000 adds one wheel and one separator and every other wheel keeps its identity.
 */
export function tokenize(value: number, formatter: Intl.NumberFormat, glyphs = digitGlyphs(formatter)): NumberToken[] {
  const parts = formatter.formatToParts(value);
  const toDigit = (ch: string) => {
    const i = glyphs.indexOf(ch);
    return i >= 0 ? i : Number(ch);
  };
  const intDigits = parts.filter((p) => p.type === "integer").flatMap((p) => [...p.value].map(toDigit));
  const fracDigits = parts.filter((p) => p.type === "fraction").flatMap((p) => [...p.value].map(toDigit));
  const sign = parts.some((p) => p.type === "minusSign") ? -1 : 1;
  const counter = (digits: number[]) => sign * Number(digits.join("") || "0");

  const tokens: NumberToken[] = [];
  const seen = new Map<string, number>();
  let remaining = intDigits.length;
  let frac = 0;
  let inNumber = false;
  for (const part of parts) {
    if (part.type === "integer") {
      for (const ch of part.value) {
        remaining--;
        tokens.push({ type: "digit", key: `i${remaining}`, digit: toDigit(ch), count: counter(intDigits.slice(0, intDigits.length - remaining)) });
      }
      inNumber = true;
    } else if (part.type === "fraction") {
      for (const ch of part.value) {
        frac++;
        tokens.push({ type: "digit", key: `f${frac}`, digit: toDigit(ch), count: counter([...intDigits, ...fracDigits.slice(0, frac)]) });
      }
      inNumber = true;
    } else if (part.type === "group") {
      // Keyed by the place it precedes, so the thousands separator is the same element at 1,000 and 10,000.
      tokens.push({ type: "symbol", key: `g${remaining}`, text: part.value });
    } else if (part.type === "decimal") {
      tokens.push({ type: "symbol", key: "decimal", text: part.value });
      inNumber = true;
    } else {
      const id = `${part.type}-${inNumber ? "post" : "pre"}`;
      const n = seen.get(id) ?? 0;
      seen.set(id, n + 1);
      tokens.push({ type: "symbol", key: `${id}-${n}`, text: part.value });
    }
  }
  return tokens;
}

const mod = (n: number, m: number) => ((n % m) + m) % m;

/**
 * Where a wheel resting at `pos` goes to show `digit`.
 * `dir` 1 rolls up, -1 rolls down, 0 rolls each digit the way its own value moved.
 * `turns` adds full revolutions, which is how continuous mode passes through the numbers in between.
 */
export function spinTarget(pos: number, digit: number, dir: number, turns = 0): number {
  const cur = mod(Math.round(pos), 10);
  if (dir > 0) return pos + mod(digit - cur, 10) + 10 * turns;
  if (dir < 0) return pos - mod(cur - digit, 10) - 10 * turns;
  return pos + (digit - cur);
}

export type Trend = number | ((previous: number, next: number) => number);

export function resolveTrend(trend: Trend | undefined, previous: number, next: number): number {
  const t = typeof trend === "function" ? trend(previous, next) : (trend ?? Math.sign(next - previous));
  return Number.isFinite(t) ? Math.sign(t) : 0;
}

// ---------------------------------------------------------------- figure boxes

/** One slot of a formatted number as it is set: a digit that rolls, or a symbol that stays. */
export type FigureSlot = { key: string; text: string; digit: boolean };

/** How the face sets a number at rest, in px: each slot's own width, its kerning before the next slot, and each digit's width. */
export type FigureMetrics = { widths: number[]; kerns: number[]; digits: number[] };

/** What one face has set so far, in layout px: each text's own width, and the kerning between two texts set as a pair. */
type FaceMetrics = { widths: Map<string, number>; kerns: Map<string, number> };

/**
 * Every face a number has been set in, per document, by the computed font properties that change how a face sets
 * figures. Figures in one face share what was measured, so a page of figures measures each face once, not each figure
 * on each change. A web font that finishes loading changes the metrics, so the cache is dropped then.
 */
const faces = new WeakMap<Document, Map<string, FaceMetrics>>();

function facesOf(doc: Document) {
  let map = faces.get(doc);
  if (!map) {
    map = new Map();
    faces.set(doc, map);
    const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
    fonts?.addEventListener?.("loadingdone", () => map!.clear());
  }
  return map;
}

/** The computed font properties that change how a face sets a number. Reading them lays out nothing. */
function faceKey(host: HTMLElement): string {
  const cs = host.ownerDocument.defaultView!.getComputedStyle(host);
  return [
    cs.fontFamily,
    cs.fontSize,
    cs.fontWeight,
    cs.fontStyle,
    cs.fontStretch,
    cs.fontVariantNumeric,
    cs.fontVariantLigatures,
    cs.fontVariantCaps,
    cs.fontFeatureSettings,
    cs.fontVariationSettings,
    cs.fontKerning,
    cs.fontOpticalSizing,
    cs.letterSpacing,
    cs.wordSpacing,
    cs.textRendering,
    cs.direction,
    host.closest("[lang]")?.getAttribute("lang") ?? "",
  ].join("|");
}

const pairKey = (a: string, b: string) => `${a}\u0000${b}`;

/**
 * Measures how the face sets a number. A slot's width is its text set alone. Its kerning is what the face adds or takes
 * away before the next slot when the two are set as one run. The ten digits' widths size a rolling box. What the face
 * has set before comes from its cache, so most changes read no layout at all. On a miss, one probe inside `host` reads
 * every digit, every pair of digits, and every pair of each symbol shown with a digit, so the face is complete after one
 * synchronous read and size, spacing and font features are the number's own.
 */
export function measureFigures(host: HTMLElement, slots: FigureSlot[], glyphs: string[]): FigureMetrics | null {
  if (!host.isConnected) return null;
  const doc = host.ownerDocument;
  const key = faceKey(host);
  const cache = facesOf(doc);
  const known = cache.get(key) ?? { widths: new Map<string, number>(), kerns: new Map<string, number>() };

  const texts = new Set<string>();
  const pairs = new Map<string, [string, string]>();
  const wantText = (t: string) => {
    if (!known.widths.has(t)) texts.add(t);
  };
  const wantPair = (a: string, b: string) => {
    const k = pairKey(a, b);
    if (!known.kerns.has(k) && !pairs.has(k)) pairs.set(k, [a, b]);
  };
  glyphs.forEach(wantText);
  slots.forEach((s) => wantText(s.text));
  slots.forEach((s, i) => {
    const next = slots[i + 1];
    if (next) wantPair(s.text, next.text);
  });
  if (texts.size > 0 || pairs.size > 0) {
    // The rest of the face's figures come in the same read, so the next value in this face reads nothing.
    for (const a of glyphs) for (const b of glyphs) wantPair(a, b);
    for (const s of slots) {
      if (s.digit) continue;
      for (const g of glyphs) {
        wantPair(s.text, g);
        wantPair(g, s.text);
      }
    }
    if (!measureMissing(host, known, [...texts], [...pairs.values()])) return null;
    cache.set(key, known);
  }

  const widths = slots.map((s) => known.widths.get(s.text) ?? 0);
  const kerns = slots.map((s, i) => {
    const next = slots[i + 1];
    return next ? (known.kerns.get(pairKey(s.text, next.text)) ?? 0) : 0;
  });
  return { widths, kerns, digits: glyphs.map((g) => known.widths.get(g) ?? 0) };
}

/** One probe, one read: sets each text alone and each pair as a run, inside `host`, and adds what it read to `known`. */
function measureMissing(host: HTMLElement, known: FaceMetrics, texts: string[], pairs: [string, string][]): boolean {
  const doc = host.ownerDocument;
  const span = (text: string, css: string) => {
    const el = doc.createElement("span");
    el.style.cssText = css;
    el.textContent = text;
    return el;
  };
  // The probe is a 0×0 box that clips what it holds, so it never adds to the page's scrollable overflow. WebKit keeps
  // the overflow of a removed positioned box until the next full layout: an unclipped probe, several hundred px wide
  // for a large number, left every page with a number scrolling sideways on an iPhone. The spans inside still lay out
  // on one line at their own widths, so the reads below are the same.
  const probe = span("", "position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;white-space:pre;pointer-events:none");
  probe.setAttribute("aria-hidden", "true");
  const cells = texts.map((t) => span(t, "display:inline-block"));
  // Each pair is its own inline block, so the face shapes the two together and nothing else beside them.
  const runs = pairs.map(([a, b]) => span(a + b, "display:inline-block"));
  // A 100px ruler reads any transform above the number, such as a dialog scaling in, so results are layout px.
  const ruler = span("", "display:inline-block;width:100px");
  probe.append(...cells, ...runs, ruler);
  host.append(probe);
  try {
    const scale = ruler.getBoundingClientRect().width / 100;
    if (!(scale > 0)) return false;
    const read = texts.map((t, i) => [t, cells[i]!.getBoundingClientRect().width / scale] as const);
    const range = doc.createRange();
    const kerned = pairs.map(([a, b], i) => {
      const text = runs[i]!.firstChild;
      if (!text || !a || !b) return [pairKey(a, b), 0] as const;
      range.setStart(text, 0);
      range.setEnd(text, a.length);
      const start = range.getBoundingClientRect().left;
      range.setStart(text, a.length);
      range.setEnd(text, a.length + b.length);
      const next = range.getBoundingClientRect().left;
      return [pairKey(a, b), (next - start) / scale] as const;
    });
    for (const [t, w] of read) known.widths.set(t, w);
    // Bidirectional text can reorder a pair. Then the pair keeps no kerning.
    for (const [k, advance] of kerned) {
      const [a] = k.split("\u0000");
      const w = known.widths.get(a!);
      known.kerns.set(k, w === undefined || advance < -0.01 ? 0 : advance - w);
    }
    return true;
  } finally {
    probe.remove();
  }
}

const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/**
 * A rolling box opens over the first 45% of its wheel's travel, by the square root of the progress: a spring leaves
 * rest slowly, so this opens at a steadier pace than the progress itself, and is open before mid-roll...
 */
const OPEN = 0.45;
/**
 * ...and closes around the arriving digit over the last step, or the last 35% of a roll shorter than three steps. It
 * closes by the logarithm of the distance left, down to 0.03 of a step: a spring's tail shrinks that distance at a
 * steady ratio per frame, so the box tightens at an even pace and has landed by the time the digit has.
 */
const CLOSE = 0.35;
const CLOSED = 0.03;
/** A box whose wheel has landed, or has no wheel: at the new figure's own width. */
const LANDED = { open: 0, blend: 1 } as const;

/**
 * A wheel lands within 0.005 of a step, a fraction of a pixel. Motion's default for a travel of five steps or more is
 * half a step, which ends a long roll with a visible snap.
 */
export const WHEEL_REST = { restDelta: 0.005, restSpeed: 0.01 } as const;

/**
 * Where a rolling digit's box is, read from its wheel's position between `from` and `to`. `open` is 0 at the face's own
 * width and 1 at the width every rolling digit shares. `blend` runs from the old figures to the new ones, 0 to 1. The
 * box opens as the wheel leaves, holds while other digits pass through it, and closes as the new digit arrives. It
 * follows the wheel's own spring, so it lands as the wheel does. A roll shorter than one step opens partway, since no
 * third digit passes through it. `held` is the lowest `closing` so far: a spring that overshoots never reopens the box.
 */
export function figureBox(position: number, from: number, to: number, held = 1): { open: number; blend: number; closing: number } {
  const travel = Math.abs(to - from);
  if (travel < 1e-3) return { open: 0, blend: 1, closing: 0 };
  const progress = (position - from) / (to - from);
  const opening = smooth(Math.sqrt(Math.max(0, progress) / OPEN));
  const left = Math.abs(to - position);
  const reach = Math.max(Math.min(1, CLOSE * travel), CLOSED * 2);
  const closing = Math.min(held, left <= CLOSED ? 0 : smooth(Math.log(left / CLOSED) / Math.log(reach / CLOSED)));
  return { open: Math.min(opening, closing) * Math.min(1, travel), blend: smooth(progress), closing };
}

type Wheel = { position: MotionValue<number>; from: number; to: number; fresh: boolean; held: number; off: () => void };
type Box = {
  el: HTMLElement | null;
  /** Width and kerning when the current change began, and where they land, in px. */
  w0: number;
  w1: number;
  m0: number;
  m1: number;
  /** What is on screen. A null width is auto: the glyph's own. */
  w: number | null;
  m: number;
  wheel: Wheel | null;
  /** The box's wheel rolled in the current change. Once it lands, the box holds the new figures. */
  rolled: boolean;
};

/**
 * Fits each digit's box to the figures of a rolling number. At rest every box is as wide as its own glyph and carries
 * the face's kerning with the next slot, so the number reads exactly as the face sets it. While a digit's wheel rolls,
 * its box opens to the widest digit any wheel passes through, the same width for every rolling digit, so digits passing
 * through never change the spacing. Widths and kerning follow each wheel's position (see figureBox), so the whole change
 * takes as long as the roll and nothing moves after the last digit stops. Under reduced motion there is no roll, so
 * boxes stay at rest.
 *
 * Wire it with useFigureFit: `root` on the element that holds the slots, `box(key)` on each slot, and `roll` from each
 * wheel as it starts. Boxes are written directly, between React renders, on Motion's render step.
 */
export class FigureFit {
  private boxes = new Map<string, Box>();
  private refs = new Map<string, (el: HTMLElement | null) => void>();
  private slots: FigureSlot[] = [];
  private glyphs: string[] = [];
  /** Each digit's width, and the width every rolling box shares in the current change. */
  private digits: number[] = [];
  private shared = 0;
  private host: HTMLElement | null = null;
  private readonly measure: typeof measureFigures;

  /** `measure` reads the figures; tests pass their own. */
  constructor(measure: typeof measureFigures = measureFigures) {
    this.measure = measure;
  }

  /** Ref for the element that holds the slots. Measuring happens inside it. */
  readonly root = (el: HTMLElement | null) => {
    this.host = el;
  };

  private entry(key: string): Box {
    let box = this.boxes.get(key);
    if (!box) {
      box = { el: null, w0: NaN, w1: NaN, m0: 0, m1: 0, w: null, m: 0, wheel: null, rolled: false };
      this.boxes.set(key, box);
    }
    return box;
  }

  /**
   * A stable ref for the box of the slot keyed `key`. A detached box keeps what it measured, because React detaches
   * and reattaches refs without unmounting (StrictMode does on mount). plan() forgets boxes that are gone.
   */
  box(key: string) {
    let ref = this.refs.get(key);
    if (!ref) {
      ref = (el) => {
        this.entry(key).el = el;
      };
      this.refs.set(key, ref);
    }
    return ref;
  }

  private readonly schedule = () => {
    frame.render(this.update);
  };

  /** A wheel starts to roll from `from` to `to`. Returns the function to call when it lands or stops. */
  roll(key: string, position: MotionValue<number>, from: number, to: number): () => void {
    const box = this.entry(key);
    box.wheel?.off();
    const wheel: Wheel = { position, from, to, fresh: true, held: 1, off: position.on("change", this.schedule) };
    box.wheel = wheel;
    box.rolled = true;
    return () => {
      if (box.wheel !== wheel) return;
      wheel.off();
      box.wheel = null;
      this.schedule();
    };
  }

  /**
   * Measures the figures now shown and starts the change from what is on screen. Call it after the wheels have
   * started, before paint. Wheels already rolling toward an unchanged digit continue from where they are. `still`
   * lands every wheel at once, for reduced motion.
   */
  plan(slots: FigureSlot[], glyphs: string[], still: boolean) {
    this.slots = slots;
    this.glyphs = glyphs;
    const shown = new Set(slots.map((s) => s.key));
    for (const [key, box] of this.boxes) {
      if (shown.has(key) || box.el) continue;
      box.wheel?.off();
      this.boxes.delete(key);
      this.refs.delete(key);
    }
    const metrics = this.host ? this.measure(this.host, slots, glyphs) : null;
    if (metrics) this.digits = metrics.digits;
    slots.forEach((slot, i) => {
      const box = this.entry(slot.key);
      const natural = metrics?.widths[i] ?? box.w1;
      box.w0 = box.w ?? (Number.isFinite(box.w1) ? box.w1 : natural);
      box.w1 = natural;
      box.m0 = box.m;
      box.m1 = metrics?.kerns[i] ?? box.m1;
      if (box.wheel && !box.wheel.fresh) Object.assign(box.wheel, { from: box.wheel.position.get(), held: 1 });
      if (box.wheel) box.wheel.fresh = false;
      if (still && box.wheel) {
        box.wheel.off();
        box.wheel = null;
      }
      box.rolled = !!box.wheel;
    });
    // The widest digit any wheel passes through, its start and end included, so every passing digit fits its box.
    this.shared = 0;
    for (const slot of slots) {
      const wheel = this.boxes.get(slot.key)?.wheel;
      if (!wheel) continue;
      const lo = Math.floor(Math.min(wheel.from, wheel.to));
      const hi = Math.min(Math.ceil(Math.max(wheel.from, wheel.to)), lo + 9);
      for (let p = lo; p <= hi; p++) this.shared = Math.max(this.shared, this.digits[mod(p, 10)] ?? 0);
    }
    this.update();
  }

  /**
   * Writes every box for where its wheel is now. A box lands once its wheel is within CLOSED of its digit, where
   * figureBox has closed it round the new figure. The spring's tail after that moves the strip by a fraction of a
   * pixel, and Motion calls a wheel at rest only well after it looks still: waiting for that would keep every box
   * easing by fractions of a pixel, then snap it to its own width, long after the roll has visibly ended.
   */
  readonly update = () => {
    const boxes = this.slots.map((s) => this.boxes.get(s.key));
    const states = boxes.map((box) => {
      if (!box?.rolled) return null;
      const wheel = box.wheel;
      if (!wheel || wheel.held === 0) return LANDED;
      const state = figureBox(wheel.position.get(), wheel.from, wheel.to, wheel.held);
      wheel.held = state.closing;
      return state.closing === 0 ? LANDED : state;
    });
    const moving = states.some((s) => s !== null && s !== LANDED);
    // Kerning between slots that never roll, such as a new leading digit and its separator, follows the slowest wheel.
    const pace = Math.min(1, ...states.map((s, i) => (s && boxes[i]?.wheel ? s.blend : 1)));
    boxes.forEach((box, i) => {
      if (!box?.el) return;
      const slot = this.slots[i]!;
      const state = states[i];
      let w: number | null = null;
      if (moving && slot.digit && Number.isFinite(box.w1)) {
        if (state) w = mix(mix(box.w0, box.w1, state.blend), this.shared, state.open);
        else if (Math.abs(box.w0 - box.w1) > 0.01) w = mix(box.w0, box.w1, pace);
      }
      // A pair's kerning fades out while either side's box is open and comes back as the new pair's.
      const pair = [state, states[i + 1]].filter((s) => s != null);
      const open = Math.max(0, ...pair.map((s) => s.open));
      const blend = pair.length ? Math.min(...pair.map((s) => s.blend)) : pace;
      const m = moving ? mix(box.m0, box.m1, blend) * (1 - open) : box.m1;
      if (box.w !== w) {
        box.el.style.width = w === null ? "" : `${w}px`;
        box.w = w;
      }
      if (box.m !== m) {
        box.el.style.marginRight = m ? `${m}px` : "";
        box.m = m;
      }
      if (slot.digit) {
        const figure = !state || state === LANDED ? "rest" : state.open > 0.999 ? "fixed" : "easing";
        if (box.el.dataset.figure !== figure) box.el.dataset.figure = figure;
      }
    });
    if (!moving) for (const box of boxes) if (box) box.rolled = false;
  };

  /**
   * Re-measures at rest when the face's metrics change: a font loads, the size changes, text spacing is overridden.
   * It plans in the next frame, never inside the observer's callback, and only when the host's box has changed size
   * since it last looked. A plan inside the callback resized the host it observes, so a number mounting in a dialog as
   * the dialog presented looped until WebKit gave up with a page error ("ResizeObserver loop completed with
   * undelivered notifications"). The first answer is the size the layout effect's plan already measured.
   */
  observe() {
    const host = this.host;
    if (!host || typeof ResizeObserver === "undefined") return;
    let seen: string | null = null;
    let raf = 0;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      const size = rect ? `${Math.round(rect.width * 8)}:${Math.round(rect.height * 8)}` : "";
      const first = seen === null;
      if (size === seen) return;
      seen = size;
      if (first || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!this.slots.some((s) => this.boxes.get(s.key)?.wheel)) this.plan(this.slots, this.glyphs, true);
      });
    });
    ro.observe(host);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }
}

/**
 * Keeps a FigureFit in step with the slots a number shows. Plans in a layout effect, after the wheels' own layout
 * effects have started their rolls and before paint, so the first frame of a change is the last frame of the old one.
 */
export function useFigureFit(slots: FigureSlot[], glyphs: string[], still: boolean): FigureFit {
  const [fit] = React.useState(() => new FigureFit());
  const shown = slots.map((s) => `${s.key}=${s.text}`).join("|");
  React.useLayoutEffect(() => {
    fit.plan(slots, glyphs, still);
    // slots is rebuilt every render; only a change in what is shown re-plans.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit, shown, glyphs, still]);
  React.useEffect(() => fit.observe(), [fit]);
  return fit;
}

// ---------------------------------------------------------------- wheels

// The wheel's window reaches past the line box so digits fade as they roll in and out, instead of being cut. It also
// reaches past the box at the sides, so a wide digit passing through a box still opening or closing is never cut.
const windowStyle: React.CSSProperties = {
  top: "calc(var(--etro-num-pad) * -1)",
  bottom: "calc(var(--etro-num-pad) * -1)",
  left: "-0.25em",
  right: "-0.25em",
  maskImage:
    "linear-gradient(to bottom, transparent, #000 var(--etro-num-pad), #000 calc(100% - var(--etro-num-pad)), transparent)",
};

/**
 * What every slot of a number reads when it changes. The number writes it on each render and slots read it from a ref,
 * so a slot whose digit stays the same skips its render: a change of the direction alone moves no wheel.
 */
type SlotContext = {
  dir: number;
  continuous: boolean;
  spin: Transition;
  blur: number;
  glyphs: string[];
  fit: FigureFit;
  layout: Transition;
  /** The number has mounted: a place that arrives from now on rises in. */
  mounted: boolean;
};

/** How much later each place starts its roll than the place to its right, in ms: the ones place leads. */
export const PLACE_STAGGER_MS = 14;

/**
 * The strip a wheel rolls: 9, then 0 to 9, then 0 again, top to bottom. Every cell is as tall as the window, a line
 * plus both fade bands, so at rest the neighbours sit fully outside it. The cell for a position p is 1 + p, wrapped to
 * between half a step below 0 and half a step past 9. The cells either side of that wrap show the same digits, so a
 * wheel passing between 9 and 0 shows no jump, and since the wrap sits half a step from every digit, a wheel settling on
 * a digit, overshoot and all, never moves the strip from one end to the other.
 */
const STRIP_CELLS = 12;
const stripCell: React.CSSProperties = { height: `calc(100% / ${STRIP_CELLS})`, paddingTop: "var(--etro-num-pad)" };
const stripStyle = { height: `${STRIP_CELLS * 100}%` };

/** Where the strip sits for a wheel position, as a share of its own height. */
export function stripOffset(position: number): string {
  return `${((-(mod(position + 0.5, 10) + 0.5) / STRIP_CELLS) * 100).toFixed(4)}%`;
}

type DigitProps = { k: string; digit: number; count: number; order: number; still: boolean; live: React.RefObject<SlotContext> };

function DigitWheel({ k, digit, count: tokenCount, order, still, live }: DigitProps) {
  const pos = useMotionValue(digit);
  const target = React.useRef(digit);
  const count = React.useRef(tokenCount);
  // Where the strip sits as the wheel is made. Motion writes it from then on; the render never moves it again.
  const first = React.useRef(digit);
  /** The wheel is rolling, or waiting out its stagger, toward a digit it has not reached. */
  const rolling = React.useRef(false);
  const velocity = useVelocity(pos);
  const windowRef = React.useRef<HTMLSpanElement>(null);
  const stripRef = React.useRef<HTMLSpanElement>(null);
  // One transform moves the whole strip, so a rolling digit writes one style a frame, not one per glyph, and motion blur
  // while the wheel is fast, crisp the moment it settles (off when effects are off). Both are written straight onto
  // the wheel's two spans as it turns: a wheel is two plain spans, not two Motion components, so a page of figures that
  // changes at once makes its wheels cheaply.
  React.useLayoutEffect(() => {
    const strip = stripRef.current;
    const win = windowRef.current;
    if (!strip || !win) return;
    const move = (p: number) => {
      strip.style.transform = `translateY(${stripOffset(p)})`;
    };
    const blur = (v: number) => {
      const b = Math.min(Math.abs(v) * 0.035, 0.9) * live.current.blur;
      win.style.filter = b > 0.05 ? `blur(${b.toFixed(2)}px)` : "none";
    };
    move(pos.get());
    const offPos = pos.on("change", move);
    const offVelocity = velocity.on("change", blur);
    return () => {
      offPos();
      offVelocity();
    };
  }, [pos, velocity, live]);

  React.useLayoutEffect(() => {
    const ctx = live.current;
    const delta = tokenCount - count.current;
    count.current = tokenCount;
    const cur = mod(Math.round(target.current), 10);
    const moves = cur !== digit || (ctx.continuous && delta !== 0);
    // A count that changes under a digit that stays, such as the tens moving while the ones hold, runs this again, and
    // its cleanup has stopped the wheel: one still rolling rolls on to the digit it was going to, never stuck between.
    if (!moves && !rolling.current) return;
    if (moves) {
      const dir = ctx.continuous && delta !== 0 ? Math.sign(delta) : ctx.dir;
      const turns = ctx.continuous && Math.abs(delta) >= 10 ? 1 : 0;
      target.current = spinTarget(target.current, digit, dir, turns);
    }
    // Pausing during a roll also lands digits waiting for their stagger.
    if (still) {
      rolling.current = false;
      pos.jump(target.current);
      return;
    }
    const land = ctx.fit.roll(k, pos, pos.get(), target.current);
    // The places stagger as a number leaves rest. A wheel still rolling takes its new digit at once, at the speed it
    // has: delayed again on every change of a drag, it would stall and lose its speed each time, then roll every
    // step it owes after the drag ends.
    const delay = rolling.current ? 0 : (order * PLACE_STAGGER_MS) / 1000;
    rolling.current = true;
    const controls = animate(pos, target.current, {
      ...ctx.spin,
      ...WHEEL_REST,
      delay,
      onComplete: () => {
        rolling.current = false;
        land();
      },
    });
    return () => {
      controls.stop();
      land();
    };
    // The active spring continues across renders unless its target or motion setting changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digit, tokenCount, still]);

  // The strip's cells are made once per numbering system, so a render of the wheel never revisits them.
  const glyphs = live.current.glyphs;
  const cells = React.useMemo(
    () =>
      [glyphs[9], ...glyphs, glyphs[0]].map((g, i) => (
        <span key={i} style={stripCell} className="block text-center">
          {g}
        </span>
      )),
    [glyphs],
  );

  return (
    <span ref={windowRef} style={windowStyle} className="absolute overflow-hidden">
      <span ref={stripRef} style={{ ...stripStyle, transform: `translateY(${stripOffset(first.current)})` }} className="absolute inset-x-0 top-0 block">
        {cells}
      </span>
    </span>
  );
}

type SlotProps = { k: string; places: string; still: boolean; live: React.RefObject<SlotContext> };

/**
 * One digit's place. It renders only when its own digit, the number's places or the motion setting change, so a change
 * of one digit in a page of figures redraws that digit's wheel and nothing else.
 */
const DigitSlot = React.memo(function DigitSlot({ k, digit, count, order, glyph, places, still, live }: DigitProps & SlotProps & { glyph: string }) {
  const ctx = live.current;
  return (
    <motion.span
      ref={ctx.fit.box(k)}
      data-place={k}
      layout="position"
      layoutDependency={places}
      custom={{ dir: ctx.dir, still } satisfies SlotCustom}
      variants={slotVariants}
      initial={ctx.mounted ? "enter" : false}
      animate="rest"
      transition={{ layout: ctx.layout }}
      data-slot="animated-number-digit"
      className="relative inline-block"
    >
      {/* The digit itself, invisible, gives the box its width and baseline at rest: the face's own figure, so the number
          is set as the face sets it. FigureFit opens the box while the wheel rolls. */}
      <span className="invisible">{glyph}</span>
      <DigitWheel k={k} digit={digit} count={count} order={order} still={still} live={live} />
    </motion.span>
  );
});

/** A symbol's place. A new text rolls in its own cell, on the direction the number moved. */
const SymbolSlot = React.memo(function SymbolSlot({ k, text, places, still, live }: SlotProps & { text: string }) {
  const ctx = live.current;
  const custom: SlotCustom = { dir: ctx.dir, still };
  return (
    <motion.span
      ref={ctx.fit.box(k)}
      data-place={k}
      layout="position"
      layoutDependency={places}
      custom={custom}
      variants={slotVariants}
      initial={ctx.mounted ? "enter" : false}
      animate="rest"
      transition={{ layout: ctx.layout }}
      className="inline-grid whitespace-pre"
    >
      <AnimatePresence initial={false} custom={custom}>
        <motion.span key={text} custom={custom} variants={faceVariants} initial="enter" animate="rest" exit="exit" className="col-start-1 row-start-1">
          {text}
        </motion.span>
      </AnimatePresence>
    </motion.span>
  );
});

// ---------------------------------------------------------------- component

export type AnimatedNumberProps = Omit<React.ComponentProps<"span">, "children" | "prefix"> & {
  value: number;
  /** BCP 47 locale for Intl.NumberFormat. Defaults to the EtroLocaleProvider's, else "en-US", so server and client render the same string. */
  locales?: Intl.LocalesArgument;
  /** Intl.NumberFormat options: currency, percent, compact notation, fraction digits and the rest. */
  format?: Intl.NumberFormatOptions;
  /** Static text before the number, read as part of its accessible text. */
  prefix?: React.ReactNode;
  /** Static text after the number, read as part of its accessible text. */
  suffix?: React.ReactNode;
  /**
   * Which way the digits roll. 1 always up, -1 always down, 0 each digit by its own change.
   * A function receives the previous and next value. Defaults to the sign of the change.
   */
  trend?: Trend;
  /** Rolls lower places through every number in between, the way an odometer does. */
  continuous?: boolean;
  /** The spring the wheels settle on. The figure follows a value someone chose, so it rides `track` by default. */
  spring?: SpringName;
  /** Set false to show changes at once, for example while a person drags a slider. */
  animated?: boolean;
};

/** Keeps sibling numbers in step: when one widens, the others slide aside on the same frame. */
function AnimatedNumberGroup({ children }: { children: React.ReactNode }) {
  return <LayoutGroup>{children}</LayoutGroup>;
}

function AnimatedNumberBase({
  value,
  locales: localesProp,
  format,
  prefix,
  suffix,
  trend,
  continuous = false,
  spring = "track",
  animated = true,
  className,
  style,
  ...props
}: AnimatedNumberProps) {
  // Its own locales, else the provider's; "en-US" without either, so server and client still write the same string.
  const providedLocale = useProvidedLocale();
  const locales = localesProp ?? providedLocale ?? "en-US";
  const formatKey = JSON.stringify(format ?? {});
  const formatter = React.useMemo(
    () => new Intl.NumberFormat(locales, format),
    // format is compared by value so an inline object does not rebuild the formatter every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [String(locales), formatKey],
  );
  const glyphs = React.useMemo(() => digitGlyphs(formatter), [formatter]);
  const tokens = React.useMemo(() => tokenize(value, formatter, glyphs), [value, formatter, glyphs]);

  const paradigm = useParadigm();
  const tokensFx = useMotionTokens();
  const springTransition = useSpring(spring);
  const still = !animated || paradigm === "reduced";
  const previous = React.useRef(value);
  const dir = resolveTrend(trend, previous.current, value);
  React.useLayoutEffect(() => {
    previous.current = value;
  }, [value]);

  // Every slot is keyed by its place. A symbol whose text changes (K to M, a sign) rolls in its own cell.
  const slotKey = (t: NumberToken) => t.key;
  const digitKeys = tokens.filter((t) => t.type === "digit").map((t) => t.key);
  const fit = useFigureFit(
    tokens.map((t) =>
      t.type === "digit" ? { key: slotKey(t), text: glyphs[t.digit] ?? String(t.digit), digit: true } : { key: slotKey(t), text: t.text, digit: false },
    ),
    glyphs,
    still,
  );

  const layout: Transition = still ? { duration: 0 } : springTransition;
  // Positions are measured only when a place arrives or leaves, or a symbol changes. A change of digits alone keeps every
  // place where it is, and FigureFit eases the boxes between renders, so measuring every slot on every value read layout
  // for nothing.
  const places = tokens.map((t) => (t.type === "digit" ? t.key : `${t.key}=${t.text}`)).join("|");

  // Written on each render, read by the slots as their digits change, so slots whose digits stay skip their render.
  const live = React.useRef<SlotContext>(null as unknown as SlotContext);
  const mounted = live.current?.mounted ?? false;
  live.current = {
    dir,
    continuous,
    spin: springTransition,
    blur: still ? 0 : tokensFx.fxIntensity,
    glyphs,
    fit,
    layout,
    mounted,
  };
  React.useEffect(() => {
    live.current.mounted = true;
    // The first change of a number on a page compiles Motion's spring and the wheels' code on the tap's frame. A copy
    // changes once while the page is idle, out of sight, so the first real change runs on compiled code.
    warmTwin("animated-number", NumberTwin, { frames: 8, ownDocument: false });
  }, []);

  // A place that leaves steps out of the flow at once, so the places beside it glide on one transform from the first
  // frame. Its glyph fades where it stood, from a copy laid over the number, so nothing waits for it to go. The copy is
  // worked out in the render that drops the place, while the old place is still on the page, so it costs no extra
  // render and reads the layout only when a place leaves.
  const holder = React.useRef<HTMLSpanElement | null>(null);
  const holderRef = React.useCallback(
    (el: HTMLSpanElement | null) => {
      holder.current = el;
      fit.root(el);
    },
    [fit],
  );
  const committed = React.useRef(tokens);
  const ghosts = React.useRef<{ for: NumberToken[]; list: { id: string; left: number; text: string; dir: number }[] }>({ for: tokens, list: [] });
  if (ghosts.current.for !== tokens) {
    const now = new Set(tokens.map(slotKey));
    const list: { id: string; left: number; text: string; dir: number }[] = [];
    if (!still && holder.current) {
      for (const t of committed.current) {
        if (now.has(slotKey(t))) continue;
        const el = holder.current.querySelector<HTMLElement>(`:scope > [data-place="${slotKey(t)}"]`);
        if (el) list.push({ id: `${String(value)}:${slotKey(t)}`, left: el.offsetLeft, text: t.type === "digit" ? (glyphs[t.digit] ?? String(t.digit)) : t.text, dir });
      }
    }
    ghosts.current = { for: tokens, list };
  }
  React.useLayoutEffect(() => {
    committed.current = tokens;
  }, [tokens]);

  return (
    <motion.span
      layout="position"
      layoutDependency={places}
      transition={{ layout }}
      data-slot="animated-number"
      className={cn("relative inline-flex items-baseline whitespace-nowrap tabular-nums", className)}
      style={{ "--etro-num-pad": "0.3em", ...style } as React.CSSProperties}
      {...(props as React.ComponentProps<typeof motion.span>)}
    >
      {/* Assistive tech reads the final value once. It never sees a half-rolled digit. */}
      <span className="sr-only">
        {prefix}
        {formatter.format(value)}
        {suffix}
      </span>
      <span ref={holderRef} aria-hidden="true"
        className="relative inline-flex items-baseline select-none"
      >
        {prefix != null ? <span data-slot="animated-number-prefix">{prefix}</span> : null}
        {/* No popLayout and no exit in the flow: a leaving place is gone from the flow at once and fades as a copy
            laid over the number (below). A symbol that changes rolls in its own cell, as Roll does. */}
        {tokens.map((t) =>
          t.type === "digit" ? (
            <DigitSlot
              key={t.key}
              k={t.key}
              digit={t.digit}
              count={t.count}
              glyph={glyphs[t.digit] ?? String(t.digit)}
              order={digitKeys.length - 1 - digitKeys.indexOf(t.key)}
              places={places}
              still={still}
              live={live}
            />
          ) : (
            <SymbolSlot key={slotKey(t)} k={slotKey(t)} text={t.text} places={places} still={still} live={live} />
          ),
        )}
        {ghosts.current.list.map((g) => (
          <motion.span
            key={g.id}
            className="pointer-events-none absolute top-0 whitespace-pre"
            style={{ left: g.left }}
            initial={{ opacity: 1, y: "0em" }}
            animate={{ opacity: 0, y: `${-0.35 * (g.dir || 1)}em` }}
            transition={{ duration: 0.17, ease: EASE_EXIT }}
          >
            {g.text}
          </motion.span>
        ))}
        {suffix != null ? <span data-slot="animated-number-suffix">{suffix}</span> : null}
      </span>
    </motion.span>
  );
}

/** Two numbers' props are the same when each is the same value: an inline format or style object is compared by its contents. */
function sameProps(a: AnimatedNumberProps, b: AnimatedNumberProps): boolean {
  const ka = Object.keys(a) as (keyof AnimatedNumberProps)[];
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const x = a[k];
    const y = b[k];
    if (Object.is(x, y)) continue;
    if (k === "format" && JSON.stringify(x) === JSON.stringify(y)) continue;
    if (k === "style" && x && y && typeof x === "object" && typeof y === "object") {
      const sx = x as Record<string, unknown>;
      const sy = y as Record<string, unknown>;
      const keys = Object.keys(sx);
      if (keys.length === Object.keys(sy).length && keys.every((s) => Object.is(sx[s], sy[s]))) continue;
    }
    return false;
  }
  return true;
}

/**
 * A number that rolls its digits to each new value. It redraws only when one of its props changes, so a page of figures
 * that re-renders redraws only the figures whose value changed.
 */
const AnimatedNumber = React.memo(AnimatedNumberBase, sameProps);

/** The number the idle warm-up changes once per page, out of sight and inert, so the first real change runs on compiled code. */
function NumberTwin() {
  const [value, setValue] = React.useState(1280);
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => setValue(10945.5));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <AnimatedNumber value={value} format={{ maximumFractionDigits: 1 }} />;
}

type SlotCustom = { dir: number; still: boolean };

// New places rise in from the side the number is moving toward and leave toward the other.
// Entrances decelerate; exits accelerate and take about 70% of the time.
const EASE_ENTER = [0.2, 0, 0, 1] as const;
const EASE_EXIT = [0.3, 0, 0.8, 0.15] as const;

const slotVariants: Variants = {
  enter: ({ dir }: SlotCustom) => ({ opacity: 0, y: `${0.35 * (dir || 1)}em`, filter: "blur(2px)" }),
  rest: ({ still }: SlotCustom) => ({
    opacity: 1,
    y: "0em",
    filter: "blur(0px)",
    transition: still ? { duration: 0 } : { duration: 0.24, ease: EASE_ENTER },
  }),
  exit: ({ dir, still }: SlotCustom) => ({
    opacity: 0,
    y: `${-0.35 * (dir || 1)}em`,
    filter: "blur(2px)",
    transition: still ? { duration: 0 } : { duration: 0.17, ease: EASE_EXIT },
  }),
};

/** A symbol's text giving way to the next in the same cell: no blur, a short roll on the slot's own direction. */
const faceVariants: Variants = {
  enter: ({ dir, still }: SlotCustom) => (still ? { opacity: 0 } : { opacity: 0, y: `${0.35 * (dir || 1)}em` }),
  rest: ({ still }: SlotCustom) => ({ opacity: 1, y: "0em", transition: still ? { duration: 0.12 } : { duration: 0.24, ease: EASE_ENTER } }),
  exit: ({ dir, still }: SlotCustom) => (still ? { opacity: 0, transition: { duration: 0.12 } } : { opacity: 0, y: `${-0.35 * (dir || 1)}em`, transition: { duration: 0.17, ease: EASE_EXIT } }),
};

export { AnimatedNumber, AnimatedNumberGroup };
