"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { flushSync } from "react-dom";
import { toMs, useParadigm } from "@/etro/lib/motion";

/**
 * Whole-page and in-frame changes, each played as one session that can turn round.
 *
 * A change calls the app's own `apply` and nothing else. It never moves focus or scroll, says nothing a screen
 * reader hears, and leaves no attribute, element or style behind once it is over. A second call for the state it came
 * from plays it back from where it is and undoes the change; a third sends it forward again.
 *
 * Two ways of playing a change:
 * - `snapshot` runs it inside a View Transition. The browser holds a still picture of the old page, the change (and
 *   whatever it costs to restyle) happens under that picture, then every layer is an ordinary running Web Animation
 *   made here, so `reverse()` plays all of them back from where they are.
 * - `cover` closes a few flat elements over the page by transform alone, makes the change while they hide all of it,
 *   and opens them again. It moves on the frame after the tap and needs no picture.
 *
 * Found by test, in Chromium and in WebKit:
 * - While a View Transition is up, pointer input lands on the root, so the session finds the control under a tap
 *   itself (on `pointerup`, since WebKit sends no click to the root) and clicks it.
 * - WebKit does not redraw a running animation that is paused and then seeked, so nothing here scrubs: runs play,
 *   and turn round with `reverse()`.
 * - Playwright's WebKit stills a transition's pictures at the top of the document once the page has scrolled. Its
 *   recordings are right; check WebKit by recording.
 */

/* ------------------------------------------------------------------------------------------------ attributes */

/** On <html> while a session runs: the look's name. Gone when it ends. */
export const RUN_ATTR = "data-etro-transition";
/** On <html> while a change inside one frame runs: the rest of the page is not pictured and stays live. */
export const PART_ATTR = "data-etro-transition-part";
/** Parts that carry the same value in two views travel from one place to the other. */
export const SHARE_ATTR = "data-etro-share";
/** Parts that take a relayed change one a frame, nearest first. */
export const SCOPE_ATTR = "data-etro-scope";
/** The part of a new view that takes focus, when focus was inside the frame. */
export const FOCUS_ATTR = "data-etro-focus";

const STAGE = "etro-tr-stage";
const KEEP = "etro-tr-keep";
const OVER = "etro-tr-over";
const shareName = (key: string) => `etro-tr-s-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

/* ------------------------------------------------------------------------------------------------ sessions */

type NativeTransition = { ready: Promise<void>; finished: Promise<void>; skipTransition: () => void };
type Doc = Document & { startViewTransition?: (update: () => void) => NativeTransition };

/** Whether the browser can hold a picture of the page while it changes. */
export const canSnapshot = (): boolean => typeof document !== "undefined" && typeof (document as Doc).startViewTransition === "function";

export type Outcome = "done" | "reverted" | "skipped";

export type Session = {
  readonly from: string;
  readonly to: string;
  /** Plays back to where it started, then undoes the change. */
  reverse(): void;
  /** Plays toward its end again after a reverse. */
  forward(): void;
  /** Lands at once on whichever end it is heading for. */
  finish(): void;
  /** Lets a run that was prepared and held at its start play. */
  release(): void;
  /** 1 while heading for the new state, -1 while heading back. */
  heading(): 1 | -1;
  readonly done: Promise<Outcome>;
};

export type Timing = { duration?: number; delay?: number; easing?: string };
type Frames = Keyframe[] | PropertyIndexedKeyframes;

export type Stage = {
  /** The whole run, in ms. Every layer is padded to it, so they all turn round together. */
  readonly duration: number;
  /** Animates one layer of the transition, such as `::view-transition-new(root)`. */
  on(layer: string, keyframes: Frames, timing?: Timing): Animation;
  /** Holds styles on a layer for the whole run. */
  hold(layer: string, styles: Keyframe): void;
  /** Animates an element drawn above both pictures. */
  move(el: Element, keyframes: Frames, timing?: Timing): Animation;
  /** Calls `draw` on every frame with how far the run is, from 0 to 1, eased. */
  frame(draw: (p: number) => void): void;
};

export const NEW = "::view-transition-new(root)";
export const OLD = "::view-transition-old(root)";
export const EASE_ENTER = "cubic-bezier(0.2, 0, 0, 1)";
export const EASE_MOVE = "cubic-bezier(0.65, 0, 0.35, 1)";

type Probe = { name: string; t: number };
const probes = () => (globalThis as { __etroTransitionProbe?: Probe[] }).__etroTransitionProbe;
/** Marks for `timeChange`: when a change was asked for, when its pictures were ready, when it ended. */
export function probe(name: string) {
  probes()?.push({ name, t: performance.now() });
}

/**
 * Lands every color that is still easing to its new value. A control eases its own colors over 150ms, so after a
 * change of theme it would sit in a tone between the two for the first frames of the new picture, a gray patch in the
 * middle of a reveal. Landing the transitions that run costs nothing extra; switching them all off would restyle the
 * page a second time when the rule came off.
 */
function settleColors() {
  if (typeof CSSTransition === "undefined") return;
  for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
}

let live: Session | null = null;
/** The session running now, if any. One View Transition runs at a time in a document. */
export const liveSession = (): Session | null => live;

const CONTROLS =
  "button,a[href],input,select,textarea,summary,label,[role=button],[role=switch],[role=tab],[role=radio],[role=checkbox],[role=menuitem],[role=option]";

/** The smallest enabled control whose box holds the point. */
export function controlAt(x: number, y: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let area = Infinity;
  for (const el of document.querySelectorAll<HTMLElement>(CONTROLS)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    if (el.matches(":disabled,[aria-disabled=true],[data-disabled]") || el.closest("[inert],[aria-hidden=true]")) continue;
    const a = r.width * r.height;
    if (a < area) {
      area = a;
      best = el;
    }
  }
  return best;
}

/** Passes taps that land on the root, as they do while a View Transition is up, on to the control under them. */
function forwardTaps(): () => void {
  const root = document.documentElement;
  let down: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent) => {
    down = e.target === root ? { x: e.clientX, y: e.clientY } : null;
  };
  const onUp = (e: PointerEvent) => {
    const from = down;
    down = null;
    if (!from || e.target !== root || e.button !== 0) return;
    if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) return;
    controlAt(e.clientX, e.clientY)?.click();
  };
  window.addEventListener("pointerdown", onDown, true);
  window.addEventListener("pointerup", onUp, true);
  return () => {
    window.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("pointerup", onUp, true);
  };
}

/** Builds an element with inline styles only, so nothing outlives it once it is removed. */
function node<K extends keyof HTMLElementTagNameMap>(tag: K, style: Partial<CSSStyleDeclaration> = {}): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  Object.assign(el.style, style);
  return el;
}
/** A part drawn over both pictures sits at the top left of the layer and is moved by transform. */
const placed = (style: Partial<CSSStyleDeclaration> = {}): Partial<CSSStyleDeclaration> => ({ position: "absolute", left: "0px", top: "0px", ...style });

/** The layer drawn over both pictures. It sits in the page as it is after the change, so it takes its colors. */
function overLayer(): HTMLDivElement {
  const el = node("div", { position: "fixed", inset: "0px", zIndex: "2147483646", overflow: "clip", pointerEvents: "none" });
  el.style.setProperty("view-transition-name", OVER);
  el.setAttribute("aria-hidden", "true");
  return el;
}

export type SnapshotOptions = {
  /** Names the run on <html>, so a look's CSS can address its layers. */
  kind: string;
  from: string;
  to: string;
  /** Only named parts are pictured and the rest of the page stays live. */
  part?: boolean;
  /** Makes the change. It must have changed the DOM by the time it returns. */
  update: () => void;
  /** Undoes it, for a run that was turned round. */
  revert: () => void;
  duration: number;
  easing?: string;
  /** Fills the layer drawn above both pictures. Runs after the change, so its colors are the new state's. */
  overlay?: (host: HTMLDivElement) => void;
  /** Where the overlay is put. The body when left out. */
  host?: HTMLElement | null;
  /** Adds the run's animations, once both pictures are up. */
  build: (stage: Stage) => void;
  /** Runs when the session is over, whatever the outcome. */
  after?: (outcome: Outcome) => void;
  /**
   * Prepares the run and holds it at its start: the picture is taken, the change is made under it and every layer is
   * built, but nothing moves until `release()`. Started on a press, the cost of the change is spent while the button
   * is still down, and the run starts on the frame it is let go. Turned round before then, it leaves no trace.
   */
  held?: boolean;
};

/** Runs a change under a still picture of the page, and animates between the two pictures. */
export function snapshot(o: SnapshotOptions): Session {
  const doc = document as Doc;
  const root = document.documentElement;
  live?.finish();

  let heading: 1 | -1 = 1;
  let settled = false;
  let jump = false;
  let waiting = o.held === true;
  let clock: Animation | null = null;
  let over: HTMLDivElement | null = null;
  let native: NativeTransition | null = null;
  let hold: Animation | null = null;
  let raf = 0;
  const anims: Animation[] = [];
  const draws: ((p: number) => void)[] = [];
  let resolve!: (outcome: Outcome) => void;
  const done = new Promise<Outcome>((r) => (resolve = r));

  root.setAttribute(RUN_ATTR, o.kind);
  if (o.part) root.setAttribute(PART_ATTR, "");
  const stopForwarding = forwardTaps();

  const end = (outcome: Outcome) => {
    if (settled) return;
    settled = true;
    cancelAnimationFrame(raf);
    // Still under the old picture: the page goes back to what that picture shows, then the picture is dropped.
    if (outcome === "reverted") o.revert();
    if (outcome !== "skipped") {
      try {
        native?.skipTransition();
      } catch {}
    }
    over?.remove();
    root.removeAttribute(RUN_ATTR);
    root.removeAttribute(PART_ATTR);
    for (const a of anims) a.cancel();
    hold?.cancel();
    stopForwarding();
    if (live === session) live = null;
    probe(`end:${outcome}`);
    o.after?.(outcome);
    resolve(outcome);
  };

  const turn = (to: 1 | -1) => {
    if (settled || heading === to) return;
    heading = to;
    // Nothing has moved yet: a run turned round at its very start is simply undone. Reversing an animation that
    // stands at zero would restart it from its end.
    if (to < 0 && anims.length && (waiting || Number(clock?.currentTime ?? 0) < 1)) return end("reverted");
    for (const a of anims) a.reverse();
  };

  const session: Session = {
    from: o.from,
    to: o.to,
    reverse: () => turn(-1),
    forward: () => turn(1),
    finish: () => {
      if (settled) return;
      if (anims.length) end(heading < 0 ? "reverted" : "done");
      else jump = true;
    },
    release: () => {
      if (settled || !waiting) return;
      waiting = false;
      probe("release");
      for (const a of anims) a.play();
    },
    heading: () => heading,
    done,
  };
  live = session;

  probe("ask:snapshot");
  native = doc.startViewTransition!(() => {
    o.update();
    if (!o.part) settleColors();
    if (o.overlay) {
      over = overLayer();
      (o.host ?? document.body).append(over);
      o.overlay(over);
    }
    probe("changed");
  });
  // Something else ended it: a resize, a hidden tab, another transition. The change itself has been made.
  const skipped = () => end("skipped");
  native.finished.then(skipped, skipped);
  native.ready.then(() => {
    if (settled) return;
    probe("ready");
    if (jump || heading < 0) return end(heading < 0 ? "reverted" : "done");
    // A paused animation on the transition keeps it open until the session says it is over.
    hold = root.animate({ opacity: [1, 1] }, { duration: 1e7, pseudoElement: "::view-transition" });
    hold.pause();
    const total = o.duration;
    const easing = o.easing ?? EASE_ENTER;
    const make = (target: Element, layer: string | undefined, keyframes: Frames, t: Timing = {}) => {
      const delay = t.delay ?? 0;
      const duration = Math.max(1, t.duration ?? total - delay);
      const a = target.animate(keyframes, {
        duration,
        delay,
        endDelay: Math.max(0, total - delay - duration),
        easing: t.easing ?? easing,
        fill: "both",
        pseudoElement: layer,
      });
      anims.push(a);
      return a;
    };
    // The clock every layer follows. It carries the run's easing, so its progress is what `frame` hands out.
    const ticking = (clock = make(root, "::view-transition", { visibility: ["visible", "visible"] }));
    ticking.onfinish = () => end(ticking.playbackRate < 0 ? "reverted" : "done");
    o.build({
      duration: total,
      on: (layer, keyframes, t) => make(root, layer, keyframes, t),
      hold: (layer, styles) => void make(root, layer, [styles, styles], { easing: "linear" }),
      move: (el, keyframes, t) => make(el, undefined, keyframes, t),
      frame: (draw) => void draws.push(draw),
    });
    if (waiting) for (const a of anims) a.pause();
    if (!draws.length) return;
    const tick = () => {
      if (settled) return;
      const p = ticking.effect?.getComputedTiming().progress ?? (ticking.playbackRate < 0 ? 0 : 1);
      for (const draw of draws) draw(p);
      raf = requestAnimationFrame(tick);
    };
    tick();
  }, skipped);
  return session;
}

/** A session that has already happened: the change is made and nothing plays. */
export function instant(from: string, to: string, update: () => void): Session {
  update();
  return { from, to, reverse() {}, forward() {}, finish() {}, release() {}, heading: () => 1, done: Promise.resolve("done") };
}

/** The reduced form of every snapshot change: the two pictures cross-fade in 120ms. Without snapshots, it cuts. */
export function fade(o: Pick<SnapshotOptions, "from" | "to" | "update" | "revert" | "part" | "after" | "held">): Session {
  if (!canSnapshot()) {
    const s = instant(o.from, o.to, o.update);
    o.after?.("done");
    return s;
  }
  return snapshot({ ...o, kind: "fade", duration: 120, easing: "linear", build: (s) => void s.on(o.part ? `::view-transition-new(${STAGE})` : NEW, { opacity: [0, 1] }) });
}

export type CoverPlan = {
  /** Starts the animations that close the cover over the page. They end with the page fully hidden. */
  close(): Animation[];
  /** Starts the animations that take the cover away again. */
  open(): Animation[];
};

export type CoverOptions = {
  from: string;
  to: string;
  update: () => void;
  revert: () => void;
  /** Builds the cover inside `host`, a fixed layer over the page that takes no input. */
  build: (host: HTMLDivElement) => CoverPlan;
  after?: (outcome: Outcome) => void;
};

const frames = (n: number) =>
  new Promise<void>((r) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : r());
    step(n);
  });

/**
 * Runs a change at the one moment nothing can be seen to stop: while a flat cover hides the whole page. The cover is
 * a few elements moved by `transform` alone, so it starts on the frame after the tap and keeps moving on the
 * compositor. The change is made once the cover is whole; while it is whole its edges are off screen, so however long
 * the restyle takes, a flat color is all there is to see. Then the cover leaves.
 */
export function cover(o: CoverOptions): Session {
  live?.finish();
  const host = node("div", { position: "fixed", inset: "0px", zIndex: "2147483646", overflow: "clip", pointerEvents: "none" });
  host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  const plan = o.build(host);

  let shown: "from" | "to" = "from";
  let want: "from" | "to" = "to";
  let phase: "closing" | "whole" | "opening" = "closing";
  let running: Animation[] = [];
  let rate: 1 | -1 = 1;
  let settled = false;
  let resolve!: (outcome: Outcome) => void;
  const done = new Promise<Outcome>((r) => (resolve = r));

  const end = () => {
    if (settled) return;
    settled = true;
    for (const a of running) a.cancel();
    host.remove();
    if (live === session) live = null;
    const outcome: Outcome = shown === "to" ? "done" : "reverted";
    probe(`end:${outcome}`);
    o.after?.(outcome);
    resolve(outcome);
  };

  /** Plays `anims`, and calls `then` when the last of them lands at the end it is heading for. */
  const play = (anims: Animation[], then: (atEnd: boolean) => void) => {
    running = anims;
    rate = 1;
    const last = anims.reduce((a, b) => ((b.effect?.getComputedTiming().endTime ?? 0) >= (a.effect?.getComputedTiming().endTime ?? 0) ? b : a));
    last.onfinish = () => then(rate > 0);
  };

  const whole = async () => {
    phase = "whole";
    // The page is one flat color. The change and its long frame are spent here, out of sight.
    while (shown !== want && !settled) {
      if (want === "to") o.update();
      else o.revert();
      settleColors();
      shown = want;
      probe("changed");
      await frames(2);
    }
    if (settled) return;
    probe("ready");
    phase = "opening";
    play(plan.open(), (atEnd) => (atEnd ? end() : void whole()));
  };

  const turn = () => {
    if (settled || phase === "whole") return;
    // Closing toward a change that is no longer wanted, or opening onto a state that is no longer wanted.
    const back = phase === "closing" ? want === shown : want !== shown;
    const next: 1 | -1 = back ? -1 : 1;
    if (next === rate) return;
    rate = next;
    for (const a of running) a.reverse();
  };

  const session: Session = {
    from: o.from,
    to: o.to,
    reverse: () => {
      want = "from";
      turn();
    },
    forward: () => {
      want = "to";
      turn();
    },
    finish: () => {
      if (settled) return;
      if (shown !== want) {
        if (want === "to") o.update();
        else o.revert();
        shown = want;
      }
      end();
    },
    release() {},
    heading: () => (want === "to" ? 1 : -1),
    done,
  };
  live = session;
  probe("ask:cover");
  play(plan.close(), (atEnd) => (atEnd ? void whole() : end()));
  return session;
}

/* ------------------------------------------------------------------------------------------------ looks */

export type Rgb = [number, number, number];

export type Look = {
  W: number;
  H: number;
  /** Where the change started: the tap, or the middle of the control. */
  x: number;
  y: number;
  /** The direction of the change. For a theme, "light" or "dark". */
  to: string;
  /** The page before the change: its ground, its card and its strong line, and the ground as numbers. */
  old: { ground: string; card: string; line: string; rgb: Rgb };
};

export type Snap = {
  strategy: "snapshot";
  duration: number;
  easing?: string;
  make(look: Look): { overlay?: (host: HTMLDivElement) => void; build: (stage: Stage) => void };
};

export type Cover = {
  strategy: "cover";
  /** `next` holds the colors of the page that is coming, known before it is there. */
  make(look: Look, next: NextColors): (host: HTMLDivElement) => CoverPlan;
};

export type Effect = Snap | Cover;

const n = (v: number) => v.toFixed(1);

let parser: CanvasRenderingContext2D | null = null;
/** Any CSS color as 8-bit sRGB, the way the browser draws it. */
export function rgbOf(color: string): Rgb {
  parser ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!parser) return [0, 0, 0];
  parser.clearRect(0, 0, 1, 1);
  parser.fillStyle = "#000";
  parser.fillStyle = color;
  parser.fillRect(0, 0, 1, 1);
  const d = parser.getImageData(0, 0, 1, 1).data;
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
}

/** What a look needs to know of the page as it stands, read once before the change. */
export function readOld(scope: Element = document.body): Look["old"] {
  const cs = getComputedStyle(scope);
  const ground = getComputedStyle(document.body).backgroundColor;
  return { ground, card: cs.getPropertyValue("--card").trim() || ground, line: cs.getPropertyValue("--border-strong").trim() || "currentColor", rgb: rgbOf(ground) };
}

/** Ordered-dither thresholds for a tile of four by four. */
export const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;

/**
 * Whether one cell of a seam is drawn, and in which ground. `d` is how far the cell is ahead of the edge, in bands:
 * 0 is the edge, 1 is the end of the scatter. Ahead of the edge a drawn cell is the new ground, behind it the old.
 * Each cell is one of two opaque colors or nothing: a blend is whole cells, never an alpha ramp.
 */
export function seamCell(d: number, row: number, col: number, steps = 0): "ahead" | "behind" | null {
  const a = d < 0 ? -d : d;
  if (a >= 1) return null;
  let share = (1 - a) * 0.5;
  if (steps) share = Math.ceil(share * 2 * steps) / (2 * steps);
  return ((BAYER[(row & 3) * 4 + (col & 3)] ?? 0) + 0.5) / 16 < share ? (d > 0 ? "ahead" : "behind") : null;
}

/**
 * The seam between two pages, as whole cells, drawn one pixel a cell on a small canvas that the browser scales up
 * without smoothing, so a frame costs a few thousand writes.
 */
function seam(host: HTMLElement, W: number, H: number, from: Rgb) {
  const cell = Math.max(4, Math.ceil(Math.sqrt((W * H) / 60000)));
  const w = Math.ceil(W / cell);
  const h = Math.ceil(H / cell);
  const canvas = node("canvas", placed({ width: `${w * cell}px`, height: `${h * cell}px`, imageRendering: "pixelated" }));
  canvas.width = w;
  canvas.height = h;
  host.append(canvas);
  const ctx = canvas.getContext("2d");
  const image = ctx?.createImageData(w, h);
  const cells = image ? new Uint32Array(image.data.buffer) : null;
  const pack = ([r, g, b]: Rgb) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  const ahead = pack(rgbOf(getComputedStyle(document.body).backgroundColor));
  const behind = pack(from);
  /** `dist` is how far a point is ahead of the edge, in bands. `steps` quantizes it. */
  return (dist: (x: number, y: number) => number, steps = 0) => {
    if (!ctx || !image || !cells) return;
    let i = 0;
    for (let row = 0; row < h; row++) {
      const y = (row + 0.5) * cell;
      for (let col = 0; col < w; col++, i++) {
        const on = seamCell(dist((col + 0.5) * cell, y), row, col, steps);
        cells[i] = on === "ahead" ? ahead : on === "behind" ? behind : 0;
      }
    }
    ctx.putImageData(image, 0, 0);
  };
}

/** The slanted front that Sweep and Daylight share: its top leads, and it crosses from the side the change began on. */
function front(W: number, H: number, ltr: boolean, slant: number) {
  const pad = 8;
  const f0 = ltr ? -slant - pad : W + slant + pad;
  const f1 = ltr ? W + slant + pad : -slant - pad;
  const edge = ltr ? -pad : W + pad;
  const top = (f: number) => (ltr ? f + slant : f - slant);
  const bottom = (f: number) => (ltr ? f - slant : f + slant);
  const clip = (f: number) => `polygon(${n(edge)}px 0px, ${n(top(f))}px 0px, ${n(bottom(f))}px ${H}px, ${n(edge)}px ${H}px)`;
  const turn = Math.atan2(top(0) - bottom(0), H);
  return { f0, f1, top, bottom, clip, turn, length: Math.hypot(H, 2 * slant) };
}

/** Mask steps: each image holds for an equal share of the run and the next one cuts in. */
export const maskSteps = (images: string[]): Keyframe[] => images.flatMap((maskImage, i) => [{ maskImage, offset: i / images.length }, { maskImage, offset: (i + 1) / images.length }]);
const SOLID = "linear-gradient(#000, #000)";
const SVG = "http://www.w3.org/2000/svg";
const svg = (W: number, H: number) => {
  const el = document.createElementNS(SVG, "svg");
  el.setAttribute("width", String(W));
  el.setAttribute("height", String(H));
  el.setAttribute("viewBox", `0 0 ${W} ${H}`);
  Object.assign(el.style, placed({ overflow: "visible" }));
  return el;
};

/** The largest distance from a point to a corner of the viewport. */
export const reachOf = (x: number, y: number, W: number, H: number) => Math.hypot(Math.max(x, W - x), Math.max(y, H - y));

const iris: Snap = {
  strategy: "snapshot",
  duration: 620,
  make({ W, H, x, y }) {
    const R = reachOf(x, y, W, H) + 2;
    let ring: SVGCircleElement | null = null;
    return {
      overlay(host) {
        const pic = svg(W, H);
        ring = document.createElementNS(SVG, "circle");
        ring.setAttribute("cx", n(x));
        ring.setAttribute("cy", n(y));
        ring.setAttribute("r", "0");
        Object.assign(ring.style, { fill: "none", stroke: "var(--mark)", strokeWidth: "1.5" });
        pic.append(ring);
        host.append(pic);
      },
      build(s) {
        s.on(NEW, { clipPath: [`circle(0px at ${n(x)}px ${n(y)}px)`, `circle(${n(R)}px at ${n(x)}px ${n(y)}px)`] });
        s.frame((p) => {
          if (!ring) return;
          ring.setAttribute("r", n(p * R));
          ring.style.opacity = String(Math.min(1, (1 - p) * 5));
        });
      },
    };
  },
};

const sweep: Snap = {
  strategy: "snapshot",
  duration: 560,
  easing: EASE_MOVE,
  make({ W, H, x }) {
    const f = front(W, H, x < W / 2, H * 0.12);
    let line: HTMLElement | null = null;
    return {
      overlay(host) {
        line = node("div", placed({ width: "1.5px", height: `${n(f.length)}px`, background: "var(--mark)", transformOrigin: "0 0" }));
        host.append(line);
      },
      build(s) {
        s.on(NEW, { clipPath: [f.clip(f.f0), f.clip(f.f1)] });
        if (line) s.move(line, { transform: [f.f0, f.f1].map((v) => `translate(${n(f.top(v))}px, 0px) rotate(${f.turn.toFixed(4)}rad)`) });
      },
    };
  },
};

const seamOpen: Snap = {
  strategy: "snapshot",
  duration: 520,
  make({ H, y }) {
    const lines: HTMLElement[] = [];
    return {
      overlay(host) {
        const rule = () => node("div", placed({ width: "100%", height: "1.5px", background: "var(--mark)" }));
        lines.push(rule(), rule());
        host.append(...lines);
      },
      build(s) {
        s.on(NEW, { clipPath: [`inset(${n(y)}px 0px ${n(H - y)}px 0px)`, "inset(0px 0px 0px 0px)"] });
        const [up, down] = lines;
        if (up) s.move(up, { transform: [`translateY(${n(y)}px)`, "translateY(-2px)"] });
        if (down) s.move(down, { transform: [`translateY(${n(y)}px)`, `translateY(${H + 2}px)`] });
      },
    };
  },
};

const horizon: Snap = {
  strategy: "snapshot",
  duration: 680,
  easing: EASE_MOVE,
  make({ W, H, to }) {
    // Light is always the disc. It rises for a light page and sets for a dark one.
    const R = Math.max(1.25 * W, 0.51 * Math.hypot(W, H));
    const up = Math.sqrt(R * R - (W * W) / 4) - 1;
    const down = H + R + 2;
    const disc = (cy: number) => `circle(${n(R)}px at ${n(W / 2)}px ${n(cy)}px)`;
    let limb: HTMLElement | null = null;
    return {
      overlay(host) {
        limb = node(
          "div",
          placed({ left: `${n(W / 2 - R)}px`, top: `${n(-R)}px`, width: `${n(2 * R)}px`, height: `${n(2 * R)}px`, boxSizing: "border-box", border: "1.5px solid var(--signal)", borderRadius: "50%" }),
        );
        host.append(limb);
      },
      build(s) {
        const path = to === "light" ? [down, up] : [up, down];
        if (to === "light") s.on(NEW, { clipPath: path.map(disc) });
        else {
          s.hold(OLD, { zIndex: 1 });
          s.on(OLD, { clipPath: path.map(disc) });
        }
        if (limb) s.move(limb, { transform: path.map((cy) => `translateY(${n(cy)}px)`) });
      },
    };
  },
};

const dial: Snap = {
  strategy: "snapshot",
  duration: 720,
  easing: EASE_MOVE,
  make({ W, H, x, y }) {
    const N = 24;
    const R = Math.hypot(W, H) * 1.05;
    const at = (j: number) => `${n(x + R * Math.sin((j * 2 * Math.PI) / N))}px ${n(y - R * Math.cos((j * 2 * Math.PI) / N))}px`;
    const wedge = (k: number) => `polygon(${n(x)}px ${n(y)}px, ${Array.from({ length: N + 1 }, (_, j) => at(Math.min(j, k))).join(", ")})`;
    let hand: HTMLElement | null = null;
    return {
      overlay(host) {
        hand = node("div", placed({ left: `${n(x)}px`, top: `${n(y)}px`, width: `${n(R)}px`, height: "1.5px", marginTop: "-0.75px", background: "var(--mark)", transformOrigin: "0 50%" }));
        host.append(hand);
      },
      build(s) {
        s.on(NEW, { clipPath: Array.from({ length: N + 1 }, (_, k) => wedge(k)) });
        if (hand) s.move(hand, { transform: ["rotate(-90deg)", "rotate(270deg)"] });
      },
    };
  },
};

const fold: Snap = {
  strategy: "snapshot",
  duration: 760,
  easing: EASE_MOVE,
  make({ W, H, x, y, old }) {
    // The page is creased along a line that leaves the corner nearest the tap and travels to the far one. What the
    // crease has passed is folded over as a flat sheet, the back of the page, and the new page lies where it was.
    type P = [number, number];
    const c: P = [x < W / 2 ? 0 : W, y < H / 2 ? 0 : H];
    const far: P = [W - c[0], H - c[1]];
    const L = Math.hypot(W, H);
    const d: P = [(far[0] - c[0]) / L, (far[1] - c[1]) / L];
    const sideH: P = [far[0], c[1]];
    const sideV: P = [c[0], far[1]];
    const sa = W * Math.abs(d[0]);
    const sb = H * Math.abs(d[1]);
    const A = (s: number): P => (s <= sa ? [c[0] + (s / Math.abs(d[0])) * Math.sign(d[0]), c[1]] : [far[0], c[1] + ((s - sa) / Math.abs(d[1])) * Math.sign(d[1])]);
    const B = (s: number): P => (s <= sb ? [c[0], c[1] + (s / Math.abs(d[1])) * Math.sign(d[1])] : [c[0] + ((s - sb) / Math.abs(d[0])) * Math.sign(d[0]), far[1]]);
    const rest = (s: number): P[] => {
      const a = A(s);
      const b = B(s);
      return [a, s < sa ? sideH : a, far, s < sb ? sideV : b, b];
    };
    const mirror = (p: P, s: number): P => {
      const k = 2 * (s - ((p[0] - c[0]) * d[0] + (p[1] - c[1]) * d[1]));
      return [p[0] + k * d[0], p[1] + k * d[1]];
    };
    const flap = (s: number): P[] => {
      const a = A(s);
      const b = B(s);
      return [mirror(c, s), s > sa ? mirror(sideH, s) : a, a, b, s > sb ? mirror(sideV, s) : b];
    };
    const marks = [0, Math.min(sa, sb), Math.max(sa, sb), L];
    let sheet: SVGPolygonElement | null = null;
    return {
      overlay(host) {
        const pic = svg(W, H);
        sheet = document.createElementNS(SVG, "polygon");
        sheet.setAttribute("points", "");
        Object.assign(sheet.style, { fill: old.card, stroke: old.line, strokeWidth: "1", strokeLinejoin: "round" });
        pic.append(sheet);
        host.append(pic);
      },
      build(s) {
        s.hold(OLD, { zIndex: 1 });
        s.on(OLD, marks.map((m) => ({ offset: m / L, clipPath: `polygon(${rest(m).map((p) => `${n(p[0])}px ${n(p[1])}px`).join(", ")})` })));
        s.frame((p) => sheet?.setAttribute("points", flap(p * L).map((q) => `${n(q[0])},${n(q[1])}`).join(" ")));
      },
    };
  },
};

const turn: Snap = {
  strategy: "snapshot",
  duration: 640,
  easing: EASE_MOVE,
  make({ W, x, old }) {
    // The old page is one stiff sheet hinged on the side away from the tap. Its free edge swings back into the screen.
    const hingeLeft = x >= W / 2;
    const swing = (deg: number) => `perspective(${Math.round(W * 1.6)}px) rotateY(${hingeLeft ? deg : -deg}deg)`;
    return {
      build(s) {
        s.hold(OLD, { zIndex: 1, transformOrigin: hingeLeft ? "0% 50%" : "100% 50%", outline: `1px solid ${old.line}`, outlineOffset: "-1px" });
        s.on(OLD, { transform: [swing(0), swing(88)] });
        s.on(OLD, { opacity: [1, 0] }, { delay: 0.86 * 640, easing: "linear" });
      },
    };
  },
};

const scatter: Snap = {
  strategy: "snapshot",
  duration: 700,
  make({ W, H, x, y, old }) {
    const band = 44;
    const R = reachOf(x, y, W, H) + band;
    let draw: ReturnType<typeof seam> | null = null;
    return {
      overlay(host) {
        draw = seam(host, W, H, old.rgb);
      },
      build(s) {
        s.on(NEW, { clipPath: [`circle(0px at ${n(x)}px ${n(y)}px)`, `circle(${n(R)}px at ${n(x)}px ${n(y)}px)`] });
        s.frame((p) => draw?.((px, py) => (Math.hypot(px - x, py - y) - p * R) / band));
      },
    };
  },
};

const daylight: Snap = {
  strategy: "snapshot",
  duration: 980,
  easing: EASE_MOVE,
  make({ W, H, to, old }) {
    // The shadow comes in from the right and the light comes back from the left, so a change retraces the last one.
    const ltr = to === "light";
    const band = Math.max(96, W * 0.3);
    const f = front(W + 2 * band, H, ltr, H * 0.2);
    const shift = (v: number) => v - band;
    const cos = Math.cos(f.turn);
    let draw: ReturnType<typeof seam> | null = null;
    return {
      overlay(host) {
        draw = seam(host, W, H, old.rgb);
      },
      build(s) {
        const clip = (v: number) => `polygon(${ltr ? -8 : W + 8}px 0px, ${n(shift(f.top(v)))}px 0px, ${n(shift(f.bottom(v)))}px ${H}px, ${ltr ? -8 : W + 8}px ${H}px)`;
        s.on(NEW, { clipPath: [clip(f.f0), clip(f.f1)] });
        s.frame((p) => {
          const v = f.f0 + (f.f1 - f.f0) * p;
          const top = shift(f.top(v));
          const slope = (shift(f.bottom(v)) - top) / H;
          draw?.((px, py) => ((ltr ? 1 : -1) * (px - (top + slope * py)) * cos) / band, 3);
        });
      },
    };
  },
};

/** Contrast: the new page is ruled across the old one a line at a time, in four ticks. */
const tighten: Snap = {
  strategy: "snapshot",
  duration: 340,
  easing: "linear",
  make() {
    const ruled = (px: number) => `repeating-linear-gradient(to bottom, #000 0 ${px}px, transparent ${px}px 4px)`;
    return { build: (s) => void s.on(NEW, maskSteps([ruled(1), ruled(2), ruled(3), SOLID])) };
  },
};

/** A change of strength: the new page comes through an ordered dither of four cells, a quarter of them at each tick. */
const stipple: Snap = {
  strategy: "snapshot",
  duration: 320,
  easing: "linear",
  make() {
    const one = "conic-gradient(#000 0 25%, transparent 0)";
    const two = "conic-gradient(#000 0 25%, transparent 0 50%, #000 0 75%, transparent 0)";
    const three = "conic-gradient(#000 0 75%, transparent 0)";
    return {
      build: (s) => {
        // The cells are 3px, in a tile of four.
        s.hold(NEW, { maskSize: "6px 6px" });
        s.on(NEW, maskSteps([one, two, three, SOLID]));
      },
    };
  },
};

const wave = (width: number, y: number, amp: number, length: number, phase: number, reverse = false) => {
  const pts: string[] = [];
  for (let px = 0; px <= width; px += 12) pts.push(`${px}px ${n(y + amp * Math.sin((px / length) * 2 * Math.PI + phase))}px`);
  return reverse ? pts.reverse() : pts;
};

const tide: Cover = {
  strategy: "cover",
  make({ W, H }, next) {
    return (host) => {
      // One flat sheet, taller than the screen, with a waterline at its top and its foot. It rises until it covers
      // the page and keeps going out of the top. While it is whole, neither edge is on screen.
      const amp = 9;
      const slack = Math.round(H * 0.16);
      const width = W + 96;
      const height = H + 2 * amp + 2 * slack;
      const shape = (inset: number) => `polygon(${[...wave(width, amp + inset, amp, 230, 0), ...wave(width, height - amp - inset, amp, 190, 1.7, true)].join(", ")})`;
      const sheet = node("div", { position: "absolute", top: "0px", left: "-48px", width: `${width}px`, height: `${height}px`, background: next.signal, clipPath: shape(0), willChange: "transform" });
      sheet.append(node("div", { position: "absolute", inset: "0px", background: next.ground, clipPath: shape(1.5) }));
      host.append(sheet);
      const from = `translate(24px, ${H + amp}px)`;
      const covering = `translate(0px, ${-amp - slack}px)`;
      const gone = `translate(-24px, ${-height - amp}px)`;
      return {
        close: () => [sheet.animate({ transform: [from, covering] }, { duration: 320, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "both" })],
        open: () => [sheet.animate({ transform: [covering, gone] }, { duration: 420, easing: "cubic-bezier(0.2, 0.4, 0.4, 1)", fill: "both" })],
      };
    };
  },
};

const louver: Cover = {
  strategy: "cover",
  make({ H, y }, next) {
    return (host) => {
      // Flat slats close over the page from the row that was tapped outward, and open the same way round.
      const count = Math.max(8, Math.round(H / 56));
      const size = H / count;
      const first = Math.min(count - 1, Math.max(0, Math.floor(y / size)));
      const slats = Array.from({ length: count }, (_, i) => {
        const slat = node("div", {
          position: "absolute",
          left: "0px",
          right: "0px",
          top: `${n(i * size)}px`,
          height: `${n(size + 1)}px`,
          background: next.ground,
          borderTop: `1px solid ${next.line}`,
          transform: "scaleY(0)",
          willChange: "transform",
        });
        host.append(slat);
        return slat;
      });
      const run = (keyframes: Keyframe[]) => slats.map((slat, i) => slat.animate(keyframes, { duration: 200, delay: Math.abs(i - first) * 14, easing: EASE_ENTER, fill: "both" }));
      return {
        close: () => run([{ transform: "scaleY(0)", transformOrigin: "50% 0%" }, { transform: "scaleY(1)", transformOrigin: "50% 0%" }]),
        open: () => run([{ transform: "scaleY(1)", transformOrigin: "50% 100%" }, { transform: "scaleY(0)", transformOrigin: "50% 100%" }]),
      };
    };
  },
};

/** A whole-page cross-fade under which parts marked `data-etro-share` travel to their new place and size. */
const density: Snap = {
  strategy: "snapshot",
  duration: 340,
  make() {
    return {
      build(s) {
        s.on(OLD, { opacity: [1, 0] }, { duration: s.duration * 0.5, easing: "linear" });
        s.on(NEW, { opacity: [0, 1] }, { delay: s.duration * 0.2, easing: "linear" });
      },
    };
  },
};

/**
 * Every look, as geometry only. Given the viewport, where the change started and the colors of the page it leaves,
 * each says how the two pictures and a few crisp lines move. Nothing is blurred, lit or shaded with a gradient: an
 * edge is a 1.5px line, a blend is whole cells in ordered-dither order, a mask is hard stops switched in steps.
 */
export const EFFECTS = { iris, sweep, seam: seamOpen, horizon, dial, fold, turn, scatter, daylight, tide, louver, tighten, stipple, density } as const;
export type EffectId = keyof typeof EFFECTS;

/** The eleven looks of a theme switch. A picture holds the screen before it moves on a slow phone; a cover does not. */
export const THEME_LOOKS = ["iris", "sweep", "seam", "horizon", "dial", "fold", "turn", "scatter", "daylight", "tide", "louver"] as const satisfies readonly EffectId[];
export type ThemeLook = (typeof THEME_LOOKS)[number];
/** The looks that cover the page and answer the tap on the next frame. */
export const isCover = (look: EffectId) => EFFECTS[look].strategy === "cover";

/* ------------------------------------------------------------------------------------------------ pointer */

export type Origin = { x: number; y: number };
/** A press or a click as the engine reads it: React and DOM events both fit. */
export type Press = { detail?: number; clientX?: number; clientY?: number; pointerType?: string; currentTarget?: EventTarget | null };

let lastPointer: { type: string; t: number; x: number; y: number } | null = null;
let watching = false;
/** Remembers what kind of pointer pressed last and where, for clicks that do not say. */
function watchPointer() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("pointerdown", (e) => void (lastPointer = { type: e.pointerType, t: performance.now(), x: e.clientX, y: e.clientY }), { capture: true, passive: true });
}
/** Where and how the page was pressed last, if it was within `within` ms: for a change that arrives as a prop. */
export function recentPress(within = 1500): (Origin & { pointerType: string }) | null {
  watchPointer();
  return lastPointer && performance.now() - lastPointer.t < within ? { x: lastPointer.x, y: lastPointer.y, pointerType: lastPointer.type } : null;
}
// Listening from the start, so the press before the first click is already known.
watchPointer();

/** "touch" for a finger or a pen without hover, "mouse" for a pointer that hovers, "key" for anything else. */
/** A bare point, not an event: a mouse event carries `x` and `y` too, as aliases of its client position. */
export const isPoint = (p: unknown): p is Origin => !!p && typeof p === "object" && !("clientX" in p) && typeof (p as Origin).x === "number" && typeof (p as Origin).y === "number";

export function pointerOf(press?: Press | Origin | null): "touch" | "mouse" | "key" {
  watchPointer();
  const clicked = !!press && !isPoint(press) && ((press as Press).detail ?? 0) > 0;
  // WebKit names the click that follows a tap "mouse"; the press before it says what it was.
  if (clicked && lastPointer && performance.now() - lastPointer.t < 1500) return lastPointer.type === "mouse" ? "mouse" : "touch";
  if (press && !isPoint(press) && press.pointerType) return press.pointerType === "mouse" ? "mouse" : "touch";
  if (clicked || isPoint(press)) return typeof window !== "undefined" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ? "mouse" : "touch";
  return "key";
}

/** Where a change starts: the pointer for a click or a tap, the middle of the control for a key. */
export function originOf(e?: Press | Origin | Element | null): Origin {
  if (typeof Element !== "undefined" && e instanceof Element) {
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  const p = e as Press | Origin | null | undefined;
  if (isPoint(p)) return p;
  if (p && (p.detail ?? 0) > 0 && p.clientX !== undefined && p.clientY !== undefined) return { x: p.clientX, y: p.clientY };
  const el = p?.currentTarget;
  if (typeof Element !== "undefined" && el instanceof Element) {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

/**
 * A look for a change, or "auto": a picture that opens from the tap (Iris) for a pointer that hovers and a key, a
 * cover that answers on the next frame (Tide) for touch, where a picture would hold the screen first.
 */
export type LookChoice = EffectId | "auto";
export function resolveLook(look: LookChoice, press?: Press | Origin | null): EffectId {
  if (look !== "auto") return look;
  return pointerOf(press) === "touch" ? "tide" : "iris";
}

/* ------------------------------------------------------------------------------------------------ change */

export type NextColors = { ground: string; line: string; signal: string };

export type PlayOptions = {
  /** How it looks. */
  look: EffectId;
  /** Names of the two states, so a later call can tell whether it turns this one round. */
  from: string;
  to: string;
  /** Makes the change. It must have changed the DOM by the time it returns. */
  update: () => void;
  /** Undoes it. */
  revert: () => void;
  /** Where it starts. */
  at: Origin;
  /** The coming state's colors, for a cover. Left out, the page's ink stands in for the coming ground. */
  colors?: NextColors;
  /** Where the lines drawn over the page are put, so they take that element's colors. */
  host?: HTMLElement | null;
  /** Parts marked `data-etro-share` inside it travel to their new place and size. */
  share?: HTMLElement | null;
  /** Prepared and held at its start until `release()`. Only a snapshot can be held. */
  held?: boolean;
  /** A control lifted out of the pictures, so its own change shows from the first frame, as the page changes under it. */
  keep?: HTMLElement | null;
  /** The reduced form: a 120ms cross-fade. */
  reduced?: boolean;
  /** A picture look's length in ms, in place of its own. A cover keeps its own. */
  duration?: number;
  after?: (outcome: Outcome) => void;
};

/** Names shared parts for one run and takes the names off again. */
function shareParts(scope: HTMLElement | null | undefined) {
  const named = new Set<HTMLElement>();
  const olds = new Map<string, DOMRect>();
  const news = new Set<string>();
  const name = (into: Map<string, DOMRect> | Set<string>) => {
    if (!scope) return;
    const seen = new Set<string>();
    for (const part of scope.querySelectorAll<HTMLElement>(`[${SHARE_ATTR}]`)) {
      const key = part.getAttribute(SHARE_ATTR) ?? "";
      // A name may be used once on a page at a time; a second part with it stays in its frame's picture.
      if (!key || seen.has(key)) continue;
      seen.add(key);
      part.style.setProperty("view-transition-name", shareName(key));
      named.add(part);
      if (into instanceof Map) into.set(key, part.getBoundingClientRect());
      else into.add(key);
    }
  };
  return {
    before: () => name(olds),
    after: () => {
      // React may reuse an element for something else in the new view. A name left on it would be a duplicate, and
      // the browser would skip the whole transition.
      for (const part of named) if (!part.hasAttribute(SHARE_ATTR)) part.style.removeProperty("view-transition-name");
      name(news);
    },
    build(s: Stage) {
      for (const [key, r] of olds) {
        const nm = shareName(key);
        if (!news.has(key)) {
          s.on(`::view-transition-old(${nm})`, { opacity: [1, 0] }, { duration: s.duration * 0.4, easing: "linear" });
          continue;
        }
        // From the old box to wherever the part is now. The end is the group's own geometry, left to the browser.
        s.on(`::view-transition-group(${nm})`, [{ transform: `translate(${n(r.left)}px, ${n(r.top)}px)`, width: `${n(r.width)}px`, height: `${n(r.height)}px` }, {}]);
        s.on(`::view-transition-old(${nm})`, { opacity: [1, 0] }, { duration: s.duration * 0.6, easing: "linear" });
        s.on(`::view-transition-new(${nm})`, { opacity: [0, 1] }, { duration: s.duration * 0.6, easing: "linear" });
      }
      for (const key of news) if (!olds.has(key)) s.on(`::view-transition-new(${shareName(key)})`, { opacity: [0, 1] }, { delay: s.duration * 0.4, easing: "linear" });
    },
    clear: () => {
      for (const part of named) part.style.removeProperty("view-transition-name");
      named.clear();
    },
  };
}

/**
 * Plays one change through a look and returns its session. This is what `useChange` calls; use it directly where a
 * hook cannot go. Without View Transitions a snapshot look changes at once, and under `reduced` every look is the
 * same 120ms cross-fade.
 */
export function playChange(o: PlayOptions): Session {
  const fx = EFFECTS[o.look];
  // An engine with no Web Animations can play nothing: the change is made at once.
  if (typeof document.documentElement.animate !== "function") {
    const s = instant(o.from, o.to, o.update);
    o.after?.("done");
    return s;
  }
  if (o.reduced) return fade({ from: o.from, to: o.to, update: o.update, revert: o.revert, after: o.after });
  const lookAt = (): Look => ({ W: window.innerWidth, H: window.innerHeight, x: o.at.x, y: o.at.y, to: o.to, old: readOld(o.host ?? document.body) });
  if (fx.strategy === "cover") {
    const css = getComputedStyle(o.host ?? document.body);
    const fallback: NextColors = { ground: css.color, line: css.getPropertyValue("--border-strong").trim() || css.color, signal: css.getPropertyValue("--signal").trim() || css.color };
    return cover({ from: o.from, to: o.to, update: o.update, revert: o.revert, after: o.after, build: fx.make(lookAt(), o.colors ?? fallback) });
  }
  if (!canSnapshot()) {
    const s = instant(o.from, o.to, o.update);
    o.after?.("done");
    return s;
  }
  const made = fx.make(lookAt());
  const shared = o.share ? shareParts(o.share) : null;
  shared?.before();
  const keep = o.keep;
  keep?.style.setProperty("view-transition-name", KEEP);
  return snapshot({
    kind: o.look,
    from: o.from,
    to: o.to,
    update: () => {
      o.update();
      shared?.after();
    },
    revert: o.revert,
    after: (outcome) => {
      shared?.clear();
      keep?.style.removeProperty("view-transition-name");
      o.after?.(outcome);
    },
    held: o.held,
    duration: o.duration ?? fx.duration,
    easing: fx.easing,
    overlay: made.overlay,
    host: o.host,
    build: (s) => {
      // The kept control shows only as it is now, above both pictures.
      if (keep) s.hold(`::view-transition-old(${KEEP})`, { opacity: 0 });
      made.build(s);
      shared?.build(s);
    },
  });
}

export type ChangeOptions<T extends string> = {
  /** The state the page is in. */
  value: T;
  /** Puts the page in a state. It must have changed the DOM by the time it returns; the hook flushes React for it. */
  apply: (next: T) => void;
  /** The colors of a state before the page is in it, for the looks that cover the page in the coming ground. */
  colors?: (next: T) => NextColors;
  /** Where the lines drawn over the page are put, so they take that element's colors. */
  host?: React.RefObject<HTMLElement | null>;
  /** Parts marked `data-etro-share` inside it travel to their new place and size. */
  share?: React.RefObject<HTMLElement | null>;
  /** A control lifted out of the pictures, so its own change shows from the first frame. */
  keep?: React.RefObject<HTMLElement | null>;
};

export type Change<T extends string> = {
  /** What was asked for. It moves on the frame of the tap, so a control can show it at once. */
  target: T;
  /** True while a change is playing. */
  busy: boolean;
  /**
   * Changes to `next` through a look. A call for the state a running change came from turns that change round from
   * where it is; a call for the state it is going to sends it forward again. Anything else lands it and starts anew.
   */
  go: (next: T, look: LookChoice, from?: Press | Origin | Element | null) => Session | null;
  /**
   * Gets a change ready while a mouse button is still down: the picture is taken and the page is changed under it,
   * and nothing moves. `go` for the same state then starts at once. Let go anywhere else and it is undone unseen.
   * It does nothing for a touch, where a press may turn out to be a scroll, nor for a cover or under reduced motion.
   */
  prepare: (next: T, look: LookChoice, press: React.PointerEvent | PointerEvent) => void;
};

/**
 * A whole-page change, such as the theme, the contrast mode or the color pair, played as a transition.
 *
 * It leaves the page exactly as a plain switch would: the only thing it calls is `apply`. It never moves focus or
 * scroll and adds nothing a screen reader hears. Under reduced motion every look is the same 120ms cross-fade.
 */
export function useChange<T extends string>(options: ChangeOptions<T>): Change<T> {
  const reduced = useParadigm() === "reduced";
  const [target, setTarget] = React.useState(options.value);
  const [busy, setBusy] = React.useState(false);
  const session = React.useRef<Session | null>(null);
  const latest = React.useRef(options);
  React.useLayoutEffect(() => {
    latest.current = options;
  });
  // Something else changed the state: the target follows.
  React.useEffect(() => {
    if (!session.current) setTarget(options.value);
  }, [options.value]);

  const holding = React.useRef(false);
  const start = React.useCallback(
    (next: T, choice: LookChoice, press: Press | Origin | Element | null | undefined, held: boolean): Session | null => {
      const running = session.current;
      if (running && holding.current && next === running.to) {
        // The press that prepared this has become a click: it plays from the frame of the click.
        holding.current = false;
        running.release();
        setTarget(next);
        return running;
      }
      if (running) {
        if (next === running.from) {
          running.reverse();
          setTarget(next);
          return running;
        }
        if (next === running.to) {
          running.forward();
          setTarget(next);
          return running;
        }
        running.finish();
      }
      const { value: from, apply, colors, host, share, keep } = latest.current;
      if (next === from) return null;
      const look = resolveLook(choice, press instanceof Element ? null : press);
      let over = false;
      const after = (outcome: Outcome) => {
        over = true;
        holding.current = false;
        session.current = null;
        setBusy(false);
        setTarget(outcome === "reverted" ? from : next);
      };
      const s = playChange({
        look,
        from,
        to: next,
        update: () => flushSync(() => apply(next)),
        revert: () => flushSync(() => apply(from)),
        at: originOf(press),
        colors: colors?.(next),
        host: host?.current,
        share: share?.current,
        keep: keep?.current,
        held,
        reduced,
        after,
      });
      // A change that could not play is already over, and `after` has run.
      if (!over) {
        session.current = s;
        holding.current = held;
        setBusy(true);
        if (!held) setTarget(next);
      }
      return s;
    },
    [reduced],
  );
  // A press that was prepared is let go by the pointer coming up. The click that follows it is the same gesture.
  const swallow = React.useRef(0);
  const go = React.useCallback(
    (next: T, look: LookChoice, press?: Press | Origin | Element | null) => {
      const click = !!press && !(press instanceof Element) && !isPoint(press) && (press.detail ?? 0) > 0;
      if (click && performance.now() - swallow.current < 400) return session.current;
      return start(next, look, press, false);
    },
    [start],
  );
  const prepare = React.useCallback(
    (next: T, choice: LookChoice, press: React.PointerEvent | PointerEvent) => {
      const look = resolveLook(choice, press);
      if (reduced || session.current || press.pointerType !== "mouse" || press.button !== 0 || EFFECTS[look].strategy !== "snapshot" || !canSnapshot()) return;
      if (next === latest.current.value) return;
      const control = press.currentTarget instanceof Element ? press.currentTarget : null;
      // A press carries no click count, so its place is read from the pointer itself.
      const s = start(next, look, { x: press.clientX, y: press.clientY }, true);
      if (!s) return;
      const stop = () => {
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", cancel, true);
      };
      // While the picture is up, the pointer's events land on the root, so the release is judged by where it fell.
      const up = (e: PointerEvent) => {
        stop();
        if (session.current !== s || !holding.current) return;
        const r = control?.getBoundingClientRect();
        if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          swallow.current = performance.now();
          start(next, look, null, false);
        } else s.reverse();
      };
      const cancel = () => {
        stop();
        if (session.current === s && holding.current) s.reverse();
      };
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", cancel, true);
      void s.done.then(stop);
    },
    [reduced, start],
  );

  React.useEffect(() => () => session.current?.finish(), []);
  return { target, busy, go, prepare };
}

export type Relay = { cancel(): void; done: Promise<void> };

/**
 * A change handed from one part of the page to the next in order of distance. Each part marked `data-etro-scope`
 * takes the new state on its own frame, nearest first, with a 1.5px line ruled across its top as it turns, so no frame
 * restyles the whole page. When the last part has turned and the page is at rest, `commit` puts the state where a
 * plain switch would, and the marks come off. With no marked part in sight, it commits at once.
 */
export function relay(o: { root: HTMLElement; at: Origin; attribute: string; value: string; gap?: number; commit: () => void; reduced?: boolean }): Relay {
  const gap = o.gap ?? 26;
  const vh = window.innerHeight;
  const parts = [...o.root.querySelectorAll<HTMLElement>(`[${SCOPE_ATTR}]`)]
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.bottom > 0 && r.top < vh && r.width > 0)
    .map(({ el, r }) => ({ el, r, d: Math.hypot(Math.max(r.left - o.at.x, 0, o.at.x - r.right), Math.max(r.top - o.at.y, 0, o.at.y - r.bottom)) }))
    .sort((a, b) => a.d - b.d);
  let frame = 0;
  let next = 0;
  let cancelled = false;
  let resolve!: () => void;
  const done = new Promise<void>((r) => (resolve = r));
  const marked: HTMLElement[] = [];
  const lines: HTMLElement[] = [];
  const ticks: ReturnType<typeof setTimeout>[] = [];
  const clear = () => {
    for (const el of marked) el.removeAttribute(o.attribute);
    for (const line of lines) line.remove();
  };
  if (!parts.length || o.reduced) {
    o.commit();
    resolve();
    return { cancel() {}, done };
  }
  const layer = node("div", { position: "fixed", inset: "0px", zIndex: "2147483646", overflow: "clip", pointerEvents: "none" });
  layer.setAttribute("aria-hidden", "true");
  o.root.append(layer);
  const start = performance.now();
  const step = (now: number) => {
    if (cancelled) return;
    // One part a frame at most, so a slow frame never catches up by turning several at once.
    if (next < parts.length && now - start >= next * gap) {
      const { el, r } = parts[next++]!;
      el.setAttribute(o.attribute, o.value);
      marked.push(el);
      // The line takes the part's new choice color, ruled across its top as it turns.
      const line = node("div", placed({ left: `${n(r.left)}px`, top: `${n(r.top - 1)}px`, width: `${n(r.width)}px`, height: "1.5px", background: getComputedStyle(el).getPropertyValue("--mark").trim() || "currentColor", transformOrigin: "0 50%" }));
      layer.append(line);
      lines.push(line);
      line.animate({ transform: ["scaleX(0)", "scaleX(1)", "scaleX(1)"], opacity: [1, 1, 0], offset: [0, 0.6, 1] }, { duration: 440, easing: EASE_ENTER, fill: "both" });
    }
    if (next < parts.length) frame = requestAnimationFrame(step);
    // The state goes where a plain switch would put it once the last line has been ruled and the page is at rest,
    // so the one frame that restyles everything has nothing moving in it.
    else
      ticks.push(
        setTimeout(() => {
          if (cancelled) return;
          o.commit();
          clear();
          layer.remove();
          resolve();
        }, 480),
      );
  };
  frame = requestAnimationFrame(step);
  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(frame);
      for (const t of ticks) clearTimeout(t);
      clear();
      layer.remove();
      resolve();
    },
    done,
  };
}

export type ThemeName = "light" | "dark";

/**
 * The theme, switched through a look. `theme` is what the page shows and `setTheme` is whatever the app already
 * calls to change it; it must set the class before it returns.
 *
 *   const theme = useThemeTransition({ theme: resolved, setTheme });
 *   <button onPointerDown={(e) => theme.prepare(next, "auto", e)} onClick={(e) => theme.go(next, "auto", e)} />
 */
export function useThemeTransition(options: { theme: ThemeName; setTheme: (next: ThemeName) => void } & Pick<ChangeOptions<ThemeName>, "colors" | "host" | "keep">): Change<ThemeName> {
  return useChange<ThemeName>({ value: options.theme, apply: options.setTheme, colors: options.colors, host: options.host, keep: options.keep });
}

/* ------------------------------------------------------------------------------------------------ views */

export type Move =
  /** A deeper page slides over the last, which steps back. Going up, the top page leaves and the last steps forward. */
  | { kind: "stack"; dir: 1 | -1 }
  /** Pages on one level sit side by side on a track. */
  | { kind: "lateral"; dir: 1 | -1 }
  /** The new page opens out of the box that was pressed, behind a frame one line wide. */
  | { kind: "unfold"; from: DOMRect | null; back?: boolean }
  /** The view closes in on one tile until the tile is the page. */
  | { kind: "dive"; from: DOMRect | null; back?: boolean }
  /** The two views cross-fade and their shared parts travel. */
  | { kind: "carry" };

const STAGE_OLD = `::view-transition-old(${STAGE})`;
const STAGE_NEW = `::view-transition-new(${STAGE})`;

function playMove(s: Stage, move: Move, g: DOMRect, host: HTMLDivElement | null) {
  switch (move.kind) {
    case "stack": {
      const back = "translateX(-22%) scale(0.94)";
      if (move.dir > 0) {
        s.on(STAGE_OLD, { transform: ["translateX(0%) scale(1)", back], opacity: [1, 0.3] });
        s.on(STAGE_NEW, { transform: ["translateX(100%)", "translateX(0%)"] });
      } else {
        s.hold(STAGE_OLD, { zIndex: 1 });
        s.on(STAGE_OLD, { transform: ["translateX(0%)", "translateX(100%)"] });
        s.on(STAGE_NEW, { transform: [back, "translateX(0%) scale(1)"], opacity: [0.3, 1] });
      }
      return;
    }
    case "lateral": {
      s.on(STAGE_OLD, { transform: ["translateX(0%)", `translateX(${-100 * move.dir}%)`] });
      s.on(STAGE_NEW, { transform: [`translateX(${100 * move.dir}%)`, "translateX(0%)"] });
      return;
    }
    case "unfold": {
      const o = move.from;
      const small = o ? `inset(${n(o.top - g.top)}px ${n(g.right - o.right)}px ${n(g.bottom - o.bottom)}px ${n(o.left - g.left)}px)` : "inset(40% 20% 40% 20%)";
      const full = "inset(0px 0px 0px 0px)";
      // Opening, the new page is the one that grows. Closing, the old page is the one that shrinks back to the box.
      const layer = move.back ? STAGE_OLD : STAGE_NEW;
      if (move.back) s.hold(STAGE_OLD, { zIndex: 1 });
      s.on(layer, { clipPath: move.back ? [full, small] : [small, full] });
      s.on(move.back ? STAGE_NEW : STAGE_OLD, { opacity: move.back ? [0.4, 1] : [1, 0.4] });
      if (!o || !host) return;
      const edge = host.appendChild(node("div", placed({ width: "100%", height: "100%", background: "var(--mark)" })));
      const ring = (l: number, t: number, r: number, b: number, w = 1.5) =>
        `polygon(${n(l)}px ${n(t)}px, ${n(r)}px ${n(t)}px, ${n(r)}px ${n(b)}px, ${n(l)}px ${n(b)}px, ${n(l)}px ${n(t)}px, ${n(l + w)}px ${n(t + w)}px, ${n(l + w)}px ${n(b - w)}px, ${n(r - w)}px ${n(b - w)}px, ${n(r - w)}px ${n(t + w)}px, ${n(l + w)}px ${n(t + w)}px)`;
      const box = ring(o.left, o.top, o.right, o.bottom);
      const whole = ring(g.left, g.top, g.right, g.bottom);
      s.move(edge, { clipPath: move.back ? [whole, box] : [box, whole] });
      s.move(edge, { opacity: move.back ? [0, 1] : [1, 0] }, move.back ? { duration: s.duration * 0.3, easing: "linear" } : { delay: s.duration * 0.7, easing: "linear" });
      return;
    }
    case "dive": {
      const o = move.from;
      if (!o) return void s.on(STAGE_NEW, { opacity: [0, 1] });
      const k = g.width / o.width;
      const dx = o.left + o.width / 2 - (g.left + g.width / 2);
      const dy = o.top + o.height / 2 - (g.top + g.height / 2);
      // The tile's own shape, cut out of the detail: its sides stay, its top and foot open.
      const cut = Math.max(0, (g.height - o.height * k) / 2);
      const near = "scale(1) translate(0px, 0px)";
      const far = `scale(${k.toFixed(4)}) translate(${n(-dx)}px, ${n(-dy)}px)`;
      const tile = `translate(${n(dx)}px, ${n(dy)}px) scale(${(1 / k).toFixed(4)})`;
      const page = "translate(0px, 0px) scale(1)";
      const [grid, detail] = move.back ? [STAGE_NEW, STAGE_OLD] : [STAGE_OLD, STAGE_NEW];
      if (move.back) s.hold(STAGE_OLD, { zIndex: 1 });
      s.on(grid, { transform: move.back ? [far, near] : [near, far], opacity: move.back ? [0, 1] : [1, 0] });
      s.on(detail, { transform: move.back ? [page, tile] : [tile, page], clipPath: (move.back ? [0, cut] : [cut, 0]).map((c) => `inset(${n(c)}px 0px ${n(c)}px 0px)`) });
      s.on(detail, { opacity: move.back ? [1, 0] : [0, 1] }, move.back ? { delay: s.duration * 0.55, easing: "linear" } : { duration: s.duration * 0.45, easing: "linear" });
      return;
    }
    case "carry":
      s.on(STAGE_OLD, { opacity: [1, 0] }, { duration: s.duration * 0.5, easing: "linear" });
      s.on(STAGE_NEW, { opacity: [0, 1] }, { delay: s.duration * 0.2, easing: "linear" });
  }
}

export type PageOptions<T> = {
  /** The frame the views change inside. */
  stage: React.RefObject<HTMLElement | null>;
  /** The view shown now. */
  value: T;
  /** Shows a view. */
  set: (next: T) => void;
  /** Tells two views apart. */
  id: (view: T) => string;
};

/**
 * A change of page or view inside one frame of the interface. The frame is pictured, the change is made, and the two
 * pictures move by the kind of step it was. Only the frame and the parts it shares are pictured: the rest of the page
 * stays live. Parts marked with the same `data-etro-share` in both views travel from one place to the other.
 *
 * A call for the view a running change came from turns that change round from where it is. Under reduced motion the
 * two pictures cross-fade in 120ms, and without snapshots the view changes at once.
 */
export function usePageTransition<T>(options: PageOptions<T>) {
  const reduced = useParadigm() === "reduced";
  const session = React.useRef<Session | null>(null);
  const latest = React.useRef(options);
  React.useLayoutEffect(() => {
    latest.current = options;
  });
  React.useEffect(() => () => session.current?.finish(), []);

  return React.useCallback(
    (next: T, move: Move): Session | null => {
      const { stage, value: here, set, id } = latest.current;
      const [a, b] = [id(here), id(next)];
      const running = session.current;
      if (running) {
        if (b === running.from) return running.reverse(), running;
        if (b === running.to) return running.forward(), running;
        running.finish();
      }
      const el = stage.current;
      const now = latest.current.value;
      if (id(now) === b) return null;
      const update = () => flushSync(() => set(next));
      const revert = () => flushSync(() => set(now));
      if (!el || !canSnapshot()) return instant(id(now), b, update);

      // Names go on only for this run: the frame, and the parts both views share. Under reduced motion nothing
      // travels, so the shared parts stay part of the frame's own picture.
      const shared = reduced ? null : shareParts(el);
      shared?.before();
      el.style.setProperty("view-transition-name", STAGE);
      const g = el.getBoundingClientRect();
      const radius = getComputedStyle(el).borderRadius;
      const after = () => {
        shared?.clear();
        el.style.removeProperty("view-transition-name");
        session.current = null;
      };
      const change = () => {
        update();
        shared?.after();
      };
      if (reduced) return (session.current = fade({ from: a, to: b, update: change, revert, part: true, after }));
      const css = getComputedStyle(document.documentElement);
      let host: HTMLDivElement | null = null;
      const s = snapshot({
        kind: `page-${move.kind}`,
        from: a,
        to: b,
        part: true,
        update: change,
        revert,
        after,
        duration: (toMs(css.getPropertyValue("--etro-dur-present")) || 340) + (move.kind === "dive" || move.kind === "unfold" ? 80 : 0),
        easing: css.getPropertyValue("--etro-spring-present").trim() || undefined,
        overlay: move.kind === "unfold" ? (h) => void (host = h) : undefined,
        host: el.parentElement,
        build(st) {
          // The frame's picture keeps the frame's own corners.
          st.hold(`::view-transition-group(${STAGE})`, { overflow: "clip", borderRadius: radius });
          playMove(st, move, g, host);
          shared?.build(st);
        },
      });
      session.current = s;
      return s;
    },
    [reduced],
  );
}

/** A visited trail with a place in it, like a browser's: back and forward walk it, and a new page cuts what was ahead. */
export type Trail<T> = { pages: T[]; at: number };

export function useTrail<T>(first: T) {
  const [trail, setTrail] = React.useState<Trail<T>>({ pages: [first], at: 0 });
  const page = trail.pages[trail.at] as T;
  const to = (next: T): Trail<T> => ({ pages: [...trail.pages.slice(0, trail.at + 1), next], at: trail.at + 1 });
  const step = (by: 1 | -1): Trail<T> | null => (trail.pages[trail.at + by] === undefined ? null : { pages: trail.pages, at: trail.at + by });
  return { trail, page, setTrail, to, step, canBack: trail.at > 0, canForward: trail.at < trail.pages.length - 1 };
}

/* ------------------------------------------------------------------------------------------------ focus and boxes */

/**
 * Keeps focus where it belongs when a view is replaced: if focus was inside the frame, or was lost with the control
 * that held it, it goes to the part of the new view marked `data-etro-focus`. It never scrolls, and a pointer never
 * gains a focus ring from it.
 */
export function useFocusOnChange(frame: React.RefObject<HTMLElement | null>, key: unknown) {
  // The view it was last run for. A first run, or the same view run again, moves nothing.
  const seen = React.useRef(key);
  React.useEffect(() => {
    if (Object.is(seen.current, key)) return;
    seen.current = key;
    const el = frame.current;
    const active = document.activeElement;
    if (!el || (active && active !== document.body && !el.contains(active))) return;
    el.querySelector<HTMLElement>(`[${FOCUS_ATTR}]`)?.focus({ preventScroll: true });
  }, [frame, key]);
}

export type Rel = { l: number; t: number; w: number; h: number };
/** A box as offsets inside a frame, so it can be found again after the page has scrolled. */
export function relBox(el: Element, frame: Element): Rel {
  const a = el.getBoundingClientRect();
  const g = frame.getBoundingClientRect();
  return { l: a.left - g.left, t: a.top - g.top, w: a.width, h: a.height };
}
export function absBox(rel: Rel | null, frame: Element | null): DOMRect | null {
  if (!rel || !frame) return null;
  const g = frame.getBoundingClientRect();
  return new DOMRect(g.left + rel.l, g.top + rel.t, rel.w, rel.h);
}

/* ------------------------------------------------------------------------------------------------ measure */

/**
 * What a change cost, as a person would see it.
 * - `wait` is how long the screen held still between the tap and the first frame that moved. A plain switch is still
 *   for the frame that restyles the page; a picture holds still while the page is restyled under it; a cover moves
 *   on the next frame.
 * - `worst` is the longest gap between two frames once it was moving, and `late` counts the gaps over 20ms.
 * - `hidden` is the time a cover spent whole while the page was restyled under it. Its frames are not counted: the
 *   screen was one flat color, with no edge in sight to be seen stopping.
 */
export type Cost = { wait: number; worst: number; late: number; frames: number; hidden: number; total: number };

const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));

/** Times one change. `run` starts it and returns its session, or null for a plain change made on the spot. */
export async function timeChange(run: () => Session | null): Promise<Cost> {
  const scope = globalThis as { __etroTransitionProbe?: Probe[] };
  const marks: Probe[] = (scope.__etroTransitionProbe = []);
  const stamps: number[] = [];
  let on = true;
  const loop = (t: number) => {
    stamps.push(t);
    if (on) requestAnimationFrame(loop);
  };
  await nextFrame();
  requestAnimationFrame(loop);
  await nextFrame();
  await nextFrame();
  const asked = performance.now();
  const session = run();
  await (session?.done ?? new Promise((r) => setTimeout(r, 420)));
  await nextFrame();
  await nextFrame();
  on = false;
  delete scope.__etroTransitionProbe;
  return costOf(asked, stamps, marks);
}

/** The arithmetic of `timeChange`, from frame stamps and the session's marks. */
export function costOf(asked: number, stamps: number[], marks: Probe[]): Cost {
  const t = (name: string) => marks.find((m) => m.name.startsWith(name))?.t;
  const end = t("end") ?? asked + 400;
  const gaps = stamps.slice(1).map((to, i) => ({ from: stamps[i]!, to, gap: to - stamps[i]! }));
  const firstAfter = (time: number) => stamps.find((s) => s >= time) ?? time;
  const covered = marks.some((m) => m.name === "ask:cover");
  const snapped = marks.some((m) => m.name === "ask:snapshot");
  let moves = firstAfter(asked + 0.5);
  let hide: [number, number] = [0, 0];
  if (snapped) moves = firstAfter(Math.max(t("ready") ?? asked, t("release") ?? 0));
  if (covered) hide = [t("changed") ?? 0, firstAfter(t("ready") ?? 0)];
  const moving = gaps.filter((g) => g.from >= moves - 0.5 && g.to <= end + 34 && !(g.to > hide[0] && g.from < hide[1]));
  return {
    wait: moves - asked,
    worst: Math.max(0, ...moving.map((g) => g.gap)),
    late: moving.filter((g) => g.gap > 20).length,
    frames: moving.length,
    hidden: hide[1] - hide[0],
    total: end - asked,
  };
}
