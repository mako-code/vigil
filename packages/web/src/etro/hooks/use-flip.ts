"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { flushSync } from "react-dom";
import { toMs, useParadigm } from "@/etro/lib/motion";

/**
 * FLIP and fold: layout changes at once, and what it moved glides from where it was drawn by transform alone.
 *
 * - `useFlip` (imperative): `flip(() => setRows(next))` notes where each marked element is drawn, runs the change,
 *   and once React has committed it plays each element from its old place to its new one.
 * - `useFlipOn` (declarative): after any change of `deps`, every marked element glides from its last place.
 * - `useFold`: a block opens by clip-path while what follows it slides by transform, and closes the same way back.
 *
 * Elements are marked with `data-flip`. Give the attribute a stable value (a row id) when an element may be remounted
 * somewhere else, such as a row that crosses to another list; without one, the element itself is the key.
 *
 * A glide still in flight is read where it is drawn and dropped, so a new change continues from there and never adds
 * to it. Only what is near the screen is measured. The glide rides the CSS `translate` property, so it composes with
 * any `transform` the element already has, such as a virtual row's place. Height never animates. Under reduced motion
 * everything lands at once.
 */

export type FlipSpring = "glide" | "trail" | "morph" | "settle" | "unfold" | "roll";

export type FlipOptions = {
  /** Which elements move. Defaults to `[data-flip]`. */
  selector?: string;
  /** The spring the moves ride. Defaults to `glide`. */
  spring?: FlipSpring;
  /** Each element starts this many ms after the one before it. Defaults to 0. */
  stagger?: number;
  /** The longest stagger delay, in ms. Defaults to 120. */
  maxDelay?: number;
  /** An element that was not there before fades in, in 150ms. Defaults to false. */
  appear?: boolean;
};

/** Where an element sits, relative to its root's top left corner, in px. */
export type Place = { x: number; y: number };
/** Places by key: the `data-flip` value, or the element when it has none. */
export type FlipSnapshot = Map<string | Element, Place>;

const flights = new WeakMap<Element, Animation>();
const DEFAULT_SELECTOR = "[data-flip]";

function keyOf(el: Element): string | Element {
  const id = el.getAttribute("data-flip");
  return id ? id : el;
}

/** The translate a glide of ours is drawing on `el` right now, read from the computed style. */
export function translateOf(el: Element): Place {
  if (!flights.has(el)) return { x: 0, y: 0 };
  const t = getComputedStyle(el).translate;
  if (!t || t === "none") return { x: 0, y: 0 };
  const [x = "0", y = "0"] = t.split(/\s+/);
  return { x: parseFloat(x) || 0, y: parseFloat(y) || 0 };
}

function marked(root: ParentNode, selector: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of root.querySelectorAll(selector)) if (el instanceof HTMLElement) out.push(el);
  return out;
}

function near(r: DOMRect, vh: number): boolean {
  return !(r.bottom < -vh * 0.5 || r.top > vh * 1.5);
}

/**
 * Where each marked element inside `root` is drawn now, glides in flight included. Take it just before a change and
 * hand it to `flip` once the change has committed.
 */
export function snapshot(root: HTMLElement, selector = DEFAULT_SELECTOR): FlipSnapshot {
  const out: FlipSnapshot = new Map();
  if (typeof window === "undefined") return out;
  const vh = window.innerHeight;
  const origin = root.getBoundingClientRect();
  for (const el of marked(root, selector)) {
    const r = el.getBoundingClientRect();
    if (!near(r, vh)) continue;
    out.set(keyOf(el), { x: r.left - origin.left, y: r.top - origin.top });
  }
  return out;
}

/**
 * Each marked element's resting place inside `root`, without any glide in flight: what `useFlipOn` keeps between
 * changes.
 */
export function measure(root: HTMLElement, selector = DEFAULT_SELECTOR): FlipSnapshot {
  const out: FlipSnapshot = new Map();
  if (typeof window === "undefined") return out;
  const vh = window.innerHeight;
  const els = marked(root, selector);
  const moving = els.map(translateOf);
  const origin = root.getBoundingClientRect();
  els.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    if (!near(r, vh)) return;
    out.set(keyOf(el), { x: r.left - origin.left - moving[i]!.x, y: r.top - origin.top - moving[i]!.y });
  });
  return out;
}

/** A spring as Web Animations timing, read from the theme tokens `el` sees. Null when motion is off. */
export function springTiming(el: Element, name: FlipSpring | "exit"): { duration: number; easing: string } | null {
  if (typeof getComputedStyle === "undefined") return null;
  const cs = getComputedStyle(el);
  const duration = toMs(cs.getPropertyValue(`--etro-dur-${name}`));
  if (!duration) return null;
  const easing = name === "exit" ? EXIT_EASE : cs.getPropertyValue(`--etro-spring-${name}`).trim() || "ease-out";
  return { duration, easing };
}

/** Exits accelerate (motion rule 6). */
export const EXIT_EASE = "cubic-bezier(0.3, 0, 0.8, 0.15)";

/**
 * Plays layout's jump as a glide. Each marked element inside `root` that `before` knows starts where it was drawn and
 * rides the spring to where it now is. Returns how many elements moved.
 */
export function flip(root: HTMLElement, before: FlipSnapshot, options: FlipOptions = {}): number {
  const { selector = DEFAULT_SELECTOR, spring = "glide", stagger = 0, maxDelay = 120, appear = false } = options;
  if (typeof window === "undefined" || typeof Element.prototype.animate !== "function") return 0;
  const timing = springTiming(root, spring);
  const els = marked(root, selector);
  // The glides in flight are already in `before`, so drop them first, then read every new place in one pass.
  for (const el of els) {
    flights.get(el)?.cancel();
    flights.delete(el);
  }
  if (!timing) return 0;
  const vh = window.innerHeight;
  const origin = root.getBoundingClientRect();
  const rects = els.map((el) => el.getBoundingClientRect());
  let moved = 0;
  els.forEach((el, i) => {
    const r = rects[i]!;
    if (!near(r, vh)) return;
    const was = before.get(keyOf(el));
    if (!was) {
      if (appear) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
      return;
    }
    const dx = was.x - (r.left - origin.left);
    const dy = was.y - (r.top - origin.top);
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    const a = el.animate([{ translate: `${dx.toFixed(1)}px ${dy.toFixed(1)}px` }, { translate: "0px 0px" }], {
      duration: timing.duration,
      easing: timing.easing,
      delay: Math.min(maxDelay, moved * stagger),
      fill: "backwards",
    });
    flights.set(el, a);
    a.addEventListener("finish", () => flights.get(el) === a && flights.delete(el));
    moved += 1;
  });
  return moved;
}

/**
 * Returns `flip(change)`: it notes where everything marked inside `root` is drawn, runs `change` (set state there), and
 * plays the move once React commits. Call it from the event that changes the layout.
 */
export function useFlip(root: React.RefObject<HTMLElement | null>, options: FlipOptions = {}): (change: () => void) => void {
  const reduced = useParadigm() === "reduced";
  const pending = React.useRef<FlipSnapshot | null>(null);
  const latest = React.useRef(options);
  latest.current = options;
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useLayoutEffect(() => {
    const el = root.current;
    const before = pending.current;
    if (!el || !before) return;
    pending.current = null;
    flip(el, before, latest.current);
  });
  return React.useCallback(
    (change: () => void) => {
      const el = root.current;
      if (!el || reduced) {
        change();
        return;
      }
      pending.current = snapshot(el, latest.current.selector);
      change();
      // The change may only re-render a child. This render makes sure the move plays after that same commit.
      bump();
    },
    [root, reduced],
  );
}

/**
 * After each change of `deps`, everything marked inside `root` glides from its last resting place to its new one, a
 * glide in flight from where it is drawn. A resize re-reads the places, so a reflow never animates.
 */
export function useFlipOn(root: React.RefObject<HTMLElement | null>, deps: React.DependencyList, options: FlipOptions = {}): void {
  const reduced = useParadigm() === "reduced";
  const last = React.useRef<FlipSnapshot | null>(null);
  const latest = React.useRef(options);
  latest.current = options;
  React.useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const before = last.current;
    if (before && !reduced) {
      // Where each element is drawn now: its last resting place plus the glide it is still on.
      const drawn: FlipSnapshot = new Map();
      for (const node of marked(el, latest.current.selector ?? DEFAULT_SELECTOR)) {
        const was = before.get(keyOf(node));
        if (!was) continue;
        const t = translateOf(node);
        drawn.set(keyOf(node), { x: was.x + t.x, y: was.y + t.y });
      }
      flip(el, drawn, latest.current);
    }
    last.current = measure(el, latest.current.selector);
    // deps are the caller's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  React.useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      last.current = measure(el, latest.current.selector);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [root]);
}

// ---------------------------------------------------------------- fold

/** What follows `el` in the flow, up to the first scroll box or `scope`: the parts that slide when it opens. */
export function followersOf(el: HTMLElement, scope?: HTMLElement | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let node: HTMLElement | null = el; node && node !== scope && node !== document.body; node = node.parentElement) {
    for (let sib = node.nextElementSibling; sib; sib = sib.nextElementSibling) {
      if (!(sib instanceof HTMLElement)) continue;
      const pos = getComputedStyle(sib).position;
      if (pos !== "absolute" && pos !== "fixed") out.push(sib);
    }
    const parent = node.parentElement;
    if (!parent || parent === scope) break;
    const oy = getComputedStyle(parent).overflowY;
    if (oy === "auto" || oy === "scroll") break;
  }
  return out;
}

export type Fold = {
  /**
   * Opens `el`: `commit` (set state) runs at once, then `el` is revealed from its top by clip-path while what follows
   * slides down from where it was.
   */
  open: (el: HTMLElement | null, commit: () => void, options?: { scope?: HTMLElement | null }) => void;
  /**
   * Closes `el` to `keep` px: it folds up by clip-path while what follows slides up, accelerating, and `commit` runs
   * when the fold has played.
   */
  close: (el: HTMLElement | null, keep: number, commit: () => void, options?: { scope?: HTMLElement | null }) => void;
};

/**
 * Opens and closes a block without animating layout. Opening commits the new layout first, then reveals the block by
 * clip-path while what follows it slides by transform from where it was. Closing plays the reverse, accelerating, and
 * commits the layout as it lets go. A new open or close drops the one in flight. Under reduced motion it commits at once.
 */
export function useFold(): Fold {
  const reduced = useParadigm() === "reduced";
  const running = React.useRef<Animation[]>([]);
  const stop = React.useCallback(() => {
    for (const a of running.current) a.cancel();
    running.current = [];
  }, []);
  React.useEffect(() => stop, [stop]);

  const open = React.useCallback<Fold["open"]>(
    (el, commit, opts = {}) => {
      stop();
      if (!el || reduced || typeof el.animate !== "function") {
        commit();
        return;
      }
      const followers = followersOf(el, opts.scope);
      const before = followers.map((f) => f.getBoundingClientRect().top);
      const h0 = el.getBoundingClientRect().height;
      flushSync(commit);
      const timing = springTiming(el, "morph");
      if (!timing) return;
      const grow = el.getBoundingClientRect().height - h0;
      if (grow <= 0.5) return;
      const runs = [el.animate([{ clipPath: `inset(0px 0px ${grow.toFixed(1)}px 0px)` }, { clipPath: "inset(0px 0px 0px 0px)" }], timing)];
      followers.forEach((f, i) => {
        const dy = before[i]! - f.getBoundingClientRect().top;
        if (Math.abs(dy) > 0.5) runs.push(f.animate([{ translate: `0px ${dy.toFixed(1)}px` }, { translate: "0px 0px" }], timing));
      });
      running.current = runs;
    },
    [reduced, stop],
  );

  const close = React.useCallback<Fold["close"]>(
    (el, keep, commit, opts = {}) => {
      stop();
      if (!el || reduced || typeof el.animate !== "function") {
        commit();
        return;
      }
      const followers = followersOf(el, opts.scope);
      const shrink = el.getBoundingClientRect().height - keep;
      const exit = springTiming(el, "exit");
      if (shrink <= 0.5 || !exit) {
        commit();
        return;
      }
      const timing: KeyframeAnimationOptions = { duration: Math.max(exit.duration, 160), easing: EXIT_EASE, fill: "forwards" };
      const runs = [
        el.animate([{ clipPath: "inset(0px 0px 0px 0px)" }, { clipPath: `inset(0px 0px ${shrink.toFixed(1)}px 0px)` }], timing),
        ...followers.map((f) => f.animate([{ translate: "0px 0px" }, { translate: `0px ${(-shrink).toFixed(1)}px` }], timing)),
      ];
      running.current = runs;
      Promise.all(runs.map((a) => a.finished)).then(
        () => {
          if (running.current !== runs) return;
          flushSync(commit);
          for (const a of runs) a.cancel();
          running.current = [];
        },
        () => {},
      );
    },
    [reduced, stop],
  );

  return React.useMemo(() => ({ open, close }), [open, close]);
}

/** Reveals an element as it mounts: a clip from its top edge on the morph spring. Pass the returned ref to it. */
export function useUnfoldIn<T extends HTMLElement>(enabled = true): React.RefObject<T | null> {
  const ref = React.useRef<T>(null);
  const reduced = useParadigm() === "reduced";
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled || reduced || typeof el.animate !== "function") return;
    const timing = springTiming(el, "morph");
    if (!timing) return;
    const h = el.offsetHeight;
    const a = el.animate([{ clipPath: `inset(0px 0px ${h}px 0px)`, opacity: 0.4 }, { clipPath: "inset(0px 0px 0px 0px)", opacity: 1 }], timing);
    return () => a.cancel();
    // Plays once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}
