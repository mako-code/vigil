"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, motion, useMotionValue, useTransform, type MotionValue, type Transition } from "motion/react";
import { beginFlight, springFor, useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";

/**
 * Glide: selections travel edge first. Each edge of an indicator rides its own spring: the edge that leads the way
 * on `glide` (305ms), the edge behind on `trail` (328ms). So the indicator stretches a little as it travels and
 * seats exactly. Because each edge is a spring value, a new target mid-flight continues from where it is drawn,
 * with its speed, so fast arrowing never queues. Arrow keys glide like the pointer. Under reduced motion it lands
 * at once.
 *
 * Draw it as a flat fill or a crisp line by kind: a tab's `line`, a segmented control's `chip`, a radio's `dot`, a
 * menu's `row` wash, or a list's neutral `hover` wash. Never a glow.
 */

export type Box = { l: number; t: number; r: number; b: number };

/**
 * The farthest a spring still carries a value from its rest, from its distance `d` and speed `v` now: its own path
 * over the next swing, where any overshoot happens (after it, the swings only shrink), read at 48 points.
 */
export function springReach(d: number, v: number, stiffness: number, damping: number, mass = 1): number {
  const omega = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const decay = zeta * omega;
  let at: (t: number) => number;
  let span: number;
  if (zeta < 1) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const b = (v + decay * d) / wd;
    at = (t) => Math.exp(-decay * t) * (d * Math.cos(wd * t) + b * Math.sin(wd * t));
    span = Math.PI / wd;
  } else {
    // Critically damped: an overdamped spring swings less, so this bounds it too.
    at = (t) => Math.exp(-omega * t) * (d + (v + omega * d) * t);
    span = 4 / omega;
  }
  let most = Math.abs(d);
  for (let i = 1; i <= 48; i++) most = Math.max(most, Math.abs(at((span * i) / 48)));
  return most;
}

/**
 * Resolves once an edge has settled as Etro defines it (packages/tokens/src/motion.ts): it stays within 0.5% of its
 * travel of where it is going, a tenth of a pixel at least, read from where it is and how fast it moves on its spring.
 * Motion calls a spring done only once it moves slower than 2px a second, tens of milliseconds later, all of it a
 * fraction of a pixel: work that waited for that showed late, though nothing it waited on could still be seen to move.
 */
function settled(edge: MotionValue<number>, to: number, spring: Transition): Promise<void> {
  const band = Math.max(0.1, 0.005 * Math.abs(to - edge.get()));
  const k = Number(spring.stiffness ?? 100);
  const m = Number(spring.mass ?? 1);
  const c = spring.damping === undefined ? 2 * Math.sqrt(k * m) : Number(spring.damping);
  const there = () => springReach(edge.get() - to, edge.getVelocity(), k, c, m) <= band;
  if (there()) return Promise.resolve();
  return new Promise((resolve) => {
    const off = edge.on("change", () => {
      if (!there()) return;
      off();
      resolve();
    });
  });
}

/**
 * An element's box inside `container` (its offset parent when none is given), read from layout, so a popup's unfold
 * scale never skews it. Positioned elements between the two add their own offsets and borders.
 */
export function boxOf(el: HTMLElement, inset: Partial<Box> = {}, container?: HTMLElement | null): Box {
  let x = el.offsetLeft;
  let y = el.offsetTop;
  let parent = el.offsetParent as HTMLElement | null;
  while (container && parent && parent !== container) {
    x += parent.offsetLeft + parent.clientLeft;
    y += parent.offsetTop + parent.clientTop;
    parent = parent.offsetParent as HTMLElement | null;
  }
  return { l: x + (inset.l ?? 0), t: y + (inset.t ?? 0), r: x + el.offsetWidth - (inset.r ?? 0), b: y + el.offsetHeight - (inset.b ?? 0) };
}

type Edges = { l: MotionValue<number>; t: MotionValue<number>; r: MotionValue<number>; b: MotionValue<number> };

export type GlideHandle = {
  edges: Edges;
  opacity: MotionValue<number>;
  /** Glide to `box`, jump there, or fade out when `box` is null. The first placement always jumps. */
  to: (box: Box | null, how?: "glide" | "jump") => void;
};

/** Four spring-driven edges and an opacity: the state of one indicator. */
export function useGlide(): GlideHandle {
  // Read as each glide starts, so `to` keeps one identity when the paradigm changes. A new `to` made every watcher
  // start over and jump its indicator into place, so a motion style control's own chip never glided.
  const paradigm = useParadigm();
  const paradigmNow = React.useRef(paradigm);
  React.useLayoutEffect(() => {
    paradigmNow.current = paradigm;
  }, [paradigm]);
  const l = useMotionValue(0);
  const t = useMotionValue(0);
  const r = useMotionValue(0);
  const b = useMotionValue(0);
  const opacity = useMotionValue(0);
  const placed = React.useRef(false);
  // The glide in flight, which the page's heavy work waits on (see beginFlight). A new target lands it at once.
  const flight = React.useRef<(() => void) | null>(null);
  const edges = React.useMemo(() => ({ l, t, r, b }), [l, t, r, b]);
  React.useEffect(() => () => flight.current?.(), []);

  const to = React.useCallback(
    (box: Box | null, how: "glide" | "jump" = "glide") => {
      const paradigm = paradigmNow.current;
      const still = paradigm === "reduced";
      const prior = flight.current;
      flight.current = null;
      if (!box) {
        prior?.();
        placed.current = false;
        animate(opacity, 0, { duration: still ? 0.12 : 0.16 });
        return;
      }
      if (!placed.current || how === "jump" || still) {
        prior?.();
        edges.l.jump(box.l);
        edges.t.jump(box.t);
        edges.r.jump(box.r);
        edges.b.jump(box.b);
        placed.current = true;
        animate(opacity, 1, { duration: still ? 0.12 : 0.14 });
        return;
      }
      const glide = springFor(paradigm, "glide");
      const trail = springFor(paradigm, "trail");
      const right = box.l > edges.l.get();
      const down = box.t > edges.t.get();
      const plan = [
        [edges.l, box.l, right ? trail : glide],
        [edges.r, box.r, right ? glide : trail],
        [edges.t, box.t, down ? trail : glide],
        [edges.b, box.b, down ? glide : trail],
      ] as const;
      // Read before the springs start, while each edge is still where it starts its travel.
      const landed = plan.map(([edge, at, spring]) => settled(edge, at, spring));
      const springs = plan.map(([edge, at, spring]) => animate(edge, at, spring));
      animate(opacity, 1, { duration: 0.12 });
      // The new flight starts before the one it takes over lands, so waiting work never slips in between. It lands
      // once every edge has settled, or its springs have ended, whichever is first.
      flight.current = beginFlight(Promise.race([Promise.all(landed), Promise.all(springs)]));
      prior?.();
    },
    [edges, opacity],
  );

  return React.useMemo(() => ({ edges, opacity, to }), [edges, opacity, to]);
}

export type GlideKind = "line" | "chip" | "dot" | "row" | "hover";

/** Each kind's corner, in px: a 2px line, 6px chips and rows (a 10px popup less its 4px padding), a round dot. */
const RADIUS: Record<GlideKind, number> = { line: 2, chip: 6, dot: 999, row: 6, hover: 8 };

/**
 * Draws a glide: a flat fill or a crisp line, by kind. Decorative, so hidden. It is a layer the size of its container,
 * clipped to the indicator's box, so the glide animates clip-path alone: no layout, no stretched corners, smooth on a
 * phone. A chip draws its lavender edge as a second clip, a pixel inside the first.
 */
function Glide({ glide, kind, className, style, slot = "glide" }: { glide: GlideHandle; kind: GlideKind; className?: string; style?: React.CSSProperties; slot?: string }) {
  const w = useMotionValue(0);
  const h = useMotionValue(0);
  const size = React.useCallback(
    (el: HTMLSpanElement | null) => {
      if (!el) return;
      const parent = el.parentElement;
      const read = () => {
        // In a box that scrolls, the layer spans its content: an item scrolled into view keeps its mark.
        el.style.width = el.style.height = "";
        if (parent && el.offsetParent === parent && !el.offsetLeft && !el.offsetTop && getComputedStyle(parent).direction !== "rtl") {
          if (parent.scrollWidth > el.offsetWidth) el.style.width = `${parent.scrollWidth}px`;
          if (parent.scrollHeight > el.offsetHeight) el.style.height = `${parent.scrollHeight}px`;
        }
        w.set(el.offsetWidth);
        h.set(el.offsetHeight);
      };
      read();
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(read);
      const mo = new MutationObserver(() => watch());
      const watch = () => {
        ro.disconnect();
        // The layer only where its box sizes it: one it sizes itself here would loop.
        for (const n of [el, ...(parent ? [parent, ...parent.children] : [])]) if (n !== el || el.offsetParent !== parent) ro.observe(n, { box: "border-box" });
        read();
      };
      watch();
      if (parent) mo.observe(parent, { childList: true });
      return () => {
        ro.disconnect();
        mo.disconnect();
      };
    },
    [w, h],
  );
  const r = RADIUS[kind];
  const { l, t, r: right, b } = glide.edges;
  const clip = (inset: number, radius: number) => () =>
    `inset(${(t.get() + inset).toFixed(2)}px ${(w.get() - right.get() + inset).toFixed(2)}px ${(h.get() - b.get() + inset).toFixed(2)}px ${(l.get() + inset).toFixed(2)}px round ${radius}px)`;
  const outer = useTransform(clip(0, r));
  const inner = useTransform(clip(1, Math.max(0, r - 1)));
  return (
    <motion.span
      ref={size}
      aria-hidden="true"
      data-slot={slot}
      data-kind={kind}
      className={cn("etro-glide", className)}
      style={{ ...style, clipPath: outer, opacity: glide.opacity }}
    >
      {kind === "chip" ? <motion.span data-glide-fill="" className="etro-glide-fill" style={{ clipPath: inner }} /> : null}
    </motion.span>
  );
}

/**
 * Keeps a glide on the element `pick` finds inside `container`: it glides when `key` changes and jumps when the
 * container resizes, so a reflow never animates.
 */
export function useSeat(container: React.RefObject<HTMLElement | null>, key: string | number | null | undefined, pick: (root: HTMLElement) => Box | null): GlideHandle {
  const glide = useGlide();
  const { to } = glide;
  const placed = React.useRef(false);
  const pickRef = React.useRef(pick);
  React.useLayoutEffect(() => {
    pickRef.current = pick;
  });
  React.useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const box = pickRef.current(root);
    to(box, placed.current ? "glide" : "jump");
    placed.current = box !== null;
  }, [container, key, to]);
  React.useEffect(() => {
    const root = container.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const box = pickRef.current(root);
      if (box) to(box, "jump");
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [container, to]);
  return glide;
}

/**
 * Keeps a glide on whichever item inside `root` a primitive marks: the checked radio, the active tab. It watches
 * `attribute` (such as `data-checked`) and glides when the mark moves, jumps when the root resizes, and lands the
 * first placement in place. `box` measures the item the indicator should cover.
 */
export function useMarkedGlide(root: HTMLElement | null, selector: string, attribute: string, box: (item: HTMLElement, root: HTMLElement) => Box): GlideHandle {
  const glide = useGlide();
  const { to } = glide;
  const boxRef = React.useRef(box);
  React.useLayoutEffect(() => {
    boxRef.current = box;
  });
  React.useLayoutEffect(() => {
    if (!root) return;
    let placed = false;
    const sync = (how: "glide" | "jump") => {
      const item = root.querySelector<HTMLElement>(selector);
      to(item ? boxRef.current(item, root) : null, placed ? how : "jump");
      placed = item !== null;
    };
    sync("jump");
    // An item resizing (a tab before the chosen one) moves the indicator too.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => sync("jump"));
    const mo = new MutationObserver((records) => {
      if (records.some((r) => r.target === root && r.type === "childList")) watch();
      if (records.some((r) => r.type === "attributes")) sync("glide");
    });
    const watch = () => {
      ro?.disconnect();
      for (const n of [root, ...root.children]) ro?.observe(n, { box: "border-box" });
    };
    watch();
    mo.observe(root, { attributes: true, attributeFilter: [attribute], subtree: true, childList: true });
    return () => {
      mo.disconnect();
      ro?.disconnect();
    };
  }, [root, selector, attribute, to]);
  return glide;
}

/**
 * Follows the highlighted item inside a popup, for menus and lists whose primitive moves the highlight: it watches
 * `data-highlighted` and glides to whichever item has it. The first highlight appears in place. Pass the popup
 * element itself (from a callback ref), so the watch starts once the popup has mounted.
 */
export function useHighlightGlide(root: HTMLElement | null, active: boolean, selector = "[data-highlighted]"): GlideHandle {
  const glide = useGlide();
  const { to } = glide;
  React.useEffect(() => {
    if (!active || !root) return;
    const sync = (how: "glide" | "jump" = "glide") => {
      const item = root.querySelector<HTMLElement>(selector);
      to(item ? boxOf(item, {}, root) : null, how);
    };
    const observer = new MutationObserver(() => sync());
    observer.observe(root, { attributes: true, attributeFilter: ["data-highlighted"], subtree: true });
    // A popup sizes itself to its anchor after it mounts: the wash follows its row there at once.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => sync("jump"));
    resize?.observe(root);
    for (const row of root.children) resize?.observe(row);
    sync();
    return () => {
      observer.disconnect();
      resize?.disconnect();
      to(null);
    };
  }, [active, root, selector, to]);
  return glide;
}

/**
 * One lavender wash for a menu or a list: drop it inside the positioned popup (or the list that scrolls) and it
 * glides to whichever row the primitive highlights, from the pointer or the keys. The rows' own highlight fill turns
 * transparent while it is there, so the two never stack.
 */
function HighlightGlide({ selector = "[data-highlighted]", kind = "row" }: { selector?: string; kind?: GlideKind }) {
  const [root, setRoot] = React.useState<HTMLElement | null>(null);
  const glide = useHighlightGlide(root, root !== null, selector);
  const marker = React.useCallback((el: HTMLSpanElement | null) => {
    const parent = el?.parentElement ?? null;
    setRoot(parent);
    if (!parent) return;
    parent.style.setProperty("--menu-highlight", "transparent");
    return () => {
      parent.style.removeProperty("--menu-highlight");
      setRoot(null);
    };
  }, []);
  return (
    <>
      <span ref={marker} hidden />
      <Glide glide={glide} kind={kind} slot="highlight-glide" />
    </>
  );
}

export { Glide, HighlightGlide };
