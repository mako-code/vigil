"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import type { Transition, Variants } from "motion/react";
import { EASE_EXIT, MOVE_DURATIONS, PARADIGM_TOKENS, springFor, useParadigm, type Paradigm } from "@/etro/lib/motion";

/**
 * Etro's shared moves. Each comes two ways:
 * - Motion props to spread on a motion element (`useReveal`, `usePresent`, `useArrive`) or a transition (`useSeat`);
 * - a theme utility for Base UI parts that animate with `data-starting-style` and `data-ending-style`
 *   (`MOVE_CLASS`), so one class is the whole move.
 * Exits are quicker than entrances and accelerate back to where the element came from.
 */

export type RectLike = { left: number; top: number; width: number; height: number };
export type Edge = "top" | "bottom" | "left" | "right";

/** Spread on a motion element. Variants are named hidden, visible and exit. */
export type MoveProps = {
  variants: Variants;
  initial: "hidden";
  animate: "visible";
  exit: "exit";
  style: { transformOrigin: string };
};

/** The theme utilities for the same moves. Add `arrive-from-<edge>` to change where `move-arrive` comes from. */
export const MOVE_CLASS = {
  reveal: "move-reveal",
  revealSmall: "move-reveal-blur",
  present: "move-present",
  arrive: "move-arrive",
  seat: "move-seat",
} as const;

const exitTransition = (ms: number): Transition => ({ duration: ms / 1000, ease: [...EASE_EXIT] });
const props = (hidden: Variants[string], visible: Variants[string], exit: Variants[string], origin: string): MoveProps => ({
  variants: { hidden, visible, exit },
  initial: "hidden",
  animate: "visible",
  exit: "exit",
  style: { transformOrigin: origin },
});

/**
 * Reveal / conceal: a popup grows from its anchor, from about 0.96 to 1 with opacity, and returns to the same
 * origin faster. It reads Base UI's `--transform-origin`. No popup blurs in: the blur radius is 0 in every paradigm.
 */
export function reveal(paradigm: Paradigm, { small = false }: { small?: boolean } = {}): MoveProps {
  const t = PARADIGM_TOKENS[paradigm];
  const blur = small && t.blurIn > 0;
  const from = { opacity: 0, scale: t.scale.enter, ...(blur ? { filter: `blur(${t.blurIn}px)` } : {}) };
  const spring = springFor(paradigm, "reveal");
  const transition: Transition = blur ? { ...spring, filter: { duration: t.durations.fast / 1000, ease: "easeOut" } } : spring;
  return props(
    from,
    { opacity: 1, scale: 1, ...(blur ? { filter: "blur(0px)" } : {}), transition },
    { ...from, transition: exitTransition(MOVE_DURATIONS[paradigm].reveal.exit) },
    "var(--transform-origin, 50% 50%)",
  );
}

/**
 * Where a dialog starts so that it grows out of `from`: its center on the origin rect's center, at the rect's
 * scale (never below `minScale`, so it never grows from a speck). `to` is the dialog's own layout rect.
 */
export function presentOffset(from: RectLike, to: RectLike, { minScale = 0.5, maxScale = 0.96 } = {}) {
  const fit = Math.min(from.width / Math.max(to.width, 1), from.height / Math.max(to.height, 1));
  return {
    x: from.left + from.width / 2 - (to.left + to.width / 2),
    y: from.top + from.height / 2 - (to.top + to.height / 2),
    scale: Math.min(maxScale, Math.max(minScale, fit)),
  };
}

/**
 * Present / dismiss: a dialog or sheet grows out of the rect it came from when `from` and its own layout rect
 * `to` are given, else rises from slightly below. Dismiss returns to the same place. Under reduced motion it fades.
 */
export function present(paradigm: Paradigm, { from, to }: { from?: RectLike | null; to?: RectLike | null } = {}): MoveProps {
  const t = PARADIGM_TOKENS[paradigm];
  const still = paradigm === "reduced";
  const offset = from && to && !still ? presentOffset(from, to, { maxScale: t.scale.enter }) : { x: 0, y: t.travel.md, scale: t.scale.enter };
  const hidden = { opacity: 0, ...offset };
  return props(
    hidden,
    { opacity: 1, x: 0, y: 0, scale: 1, transition: springFor(paradigm, "present") },
    { ...hidden, transition: exitTransition(MOVE_DURATIONS[paradigm].present.exit) },
    "50% 50%",
  );
}

/** Arrive / leave: a list item or toast slides a short way in from `edge` with opacity. Leave is quicker. */
export function arrive(paradigm: Paradigm, { edge = "bottom" }: { edge?: Edge } = {}): MoveProps {
  const d = PARADIGM_TOKENS[paradigm].travel.md;
  const offset = { top: { y: -d }, bottom: { y: d }, left: { x: -d }, right: { x: d } }[edge];
  const durations = MOVE_DURATIONS[paradigm].arrive;
  // Arrive rides the settle spring, so it moves with the list reflowing around it. Reduced motion fades instead.
  const enter: Transition = paradigm === "reduced" ? { duration: durations.enter / 1000, ease: "linear" } : springFor(paradigm, "settle");
  return props(
    { opacity: 0, x: 0, y: 0, ...offset },
    { opacity: 1, x: 0, y: 0, transition: enter },
    { opacity: 0, ...offset, transition: exitTransition(durations.exit) },
    "50% 50%",
  );
}

/**
 * Seat: the transition for an indicator that moves to the selected item as shared layout. Give the indicator a
 * `layoutId` and this transition; it rides the track spring and is instant under reduced motion.
 */
export function seat(paradigm: Paradigm): Transition {
  return springFor(paradigm, "track");
}

/** Reveal props for the current paradigm. */
export function useReveal(opts: { small?: boolean } = {}): MoveProps {
  const paradigm = useParadigm();
  const small = opts.small ?? false;
  return React.useMemo(() => reveal(paradigm, { small }), [paradigm, small]);
}

/** Present props for the current paradigm. Memoize `from` and `to`, or pass null until they are measured. */
export function usePresent(opts: { from?: RectLike | null; to?: RectLike | null } = {}): MoveProps {
  const paradigm = useParadigm();
  const { from, to } = opts;
  return React.useMemo(() => present(paradigm, { from, to }), [paradigm, from, to]);
}

/** Arrive props for the current paradigm. */
export function useArrive(opts: { edge?: Edge } = {}): MoveProps {
  const paradigm = useParadigm();
  const edge = opts.edge ?? "bottom";
  return React.useMemo(() => arrive(paradigm, { edge }), [paradigm, edge]);
}

/** The seat transition for the current paradigm. */
export function useSeat(): Transition {
  return seat(useParadigm());
}

const parsePair = (v: string, fallback: number): [number, number] => {
  if (!v || v === "none") return [fallback, fallback];
  const parts = v.split(/\s+/).map(parseFloat);
  return [parts[0] ?? fallback, parts[1] ?? (fallback === 1 ? (parts[0] ?? 1) : fallback)];
};

/**
 * An element's layout box in viewport coordinates, with its own translate, scale and transform undone. Measure a
 * popup with this while it sits in its starting style, before the first paint.
 */
export function layoutRect(el: HTMLElement): RectLike {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const [sx, sy] = parsePair(cs.scale, 1);
  const [tx, ty] = parsePair(cs.translate, 0);
  const m = cs.transform && cs.transform !== "none" ? new DOMMatrixReadOnly(cs.transform) : new DOMMatrixReadOnly();
  const [ox, oy] = cs.transformOrigin.split(/\s+/).map(parseFloat) as [number, number];
  return {
    left: r.left - ox * (1 - sx * m.a) - tx - sx * m.e,
    top: r.top - oy * (1 - sy * m.d) - ty - sy * m.f,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

/**
 * CSS variables that make `move-present` grow out of `from` and dismiss back into it. With no origin it returns {},
 * and the popup rises from below. Measuring forces a style pass, so set them with `applyPresentVars`.
 */
export function presentVars(from: RectLike | null | undefined, popup: HTMLElement): Record<string, string> {
  if (!from) return {};
  const scaleEnter = parseFloat(getComputedStyle(popup).getPropertyValue("--etro-scale-enter")) || 0.96;
  const o = presentOffset(from, layoutRect(popup), { maxScale: scaleEnter });
  return {
    "--etro-present-x": `${o.x.toFixed(2)}px`,
    "--etro-present-y": `${o.y.toFixed(2)}px`,
    "--etro-present-scale": o.scale.toFixed(4),
  };
}

/**
 * Sets `presentVars` on a popup that just mounted in its starting style (a ref callback or layout effect), with
 * transitions suspended so the popup starts on the origin instead of transitioning there from the fallback.
 */
export function applyPresentVars(popup: HTMLElement, from: RectLike | null | undefined): void {
  const vars = presentVars(from, popup);
  if (!Object.keys(vars).length) return;
  const transition = popup.style.transition;
  popup.style.transition = "none";
  for (const [k, v] of Object.entries(vars)) popup.style.setProperty(k, v);
  popup.getBoundingClientRect();
  popup.style.transition = transition;
}
