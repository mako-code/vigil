"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import type { Transition } from "motion/react";
import {
  BASE_SPRINGS,
  DEFAULT_PARADIGM,
  EASE_EXIT,
  KINETIC,
  KINETIC_DURATIONS,
  KINETIC_SHAPE,
  KINETIC_TRAVEL,
  MOVE_DURATIONS,
  PARADIGM_SPRINGS,
  PARADIGM_TOKENS,
  PURPOSES,
  SPRING_ALIASES,
  SPRING_BUDGETS,
  SPRING_SETTLE_MS,
  SPRING_TRANSITIONS,
  type BaseSpring,
  type Kinetic,
  type LegacySpring,
  type MoveName,
  type Paradigm,
  type Purpose,
  type SpringName,
} from "@/etro/lib/motion-tokens";

export {
  BASE_SPRINGS,
  DEFAULT_PARADIGM,
  EASE_EXIT,
  KINETIC,
  KINETIC_DURATIONS,
  KINETIC_SHAPE,
  KINETIC_TRAVEL,
  MOVE_DURATIONS,
  PARADIGM_SPRINGS,
  PARADIGM_TOKENS,
  PURPOSES,
  SPRING_BUDGETS,
  SPRING_SETTLE_MS,
};
export type { BaseSpring, Kinetic, LegacySpring, MoveName, Paradigm, Purpose, SpringName };

/**
 * A CSS time in ms, such as a duration token read with getPropertyValue. A production build minifies "180ms" to
 * ".18s", so a token's unit is never known in advance: parseFloat alone reads ".18s" as 0.18. A bare number is ms.
 */
export function toMs(time: string): number {
  const t = time.trim();
  const v = parseFloat(t);
  if (!Number.isFinite(v)) return 0;
  return t.endsWith("ms") || !t.endsWith("s") ? v : v * 1000;
}

/** The paradigm a person or app asked for. The effective paradigm may be lower (see useParadigm). */
export type MotionPreferences = {
  paradigm: Exclude<Paradigm, "reduced">;
  /** In-app motion switch (WCAG 2.3.3). "reduce" forces the reduced paradigm. */
  motion: "system" | "reduce";
  setParadigm: (p: Exclude<Paradigm, "reduced">) => void;
  setMotion: (m: "system" | "reduce") => void;
};

export const MotionPreferencesContext = React.createContext<MotionPreferences | null>(null);

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduced(onChange: () => void) {
  const mql = window.matchMedia(REDUCED_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/** True while the operating system asks for reduced motion. Follows live changes. */
export function useSystemReducedMotion(): boolean {
  return React.useSyncExternalStore(
    subscribeReduced,
    () => window.matchMedia(REDUCED_QUERY).matches,
    () => false,
  );
}

/**
 * The paradigm components should animate with. The OS reduced-motion setting and the
 * in-app switch are a floor: nothing an app chooses can raise motion above them.
 */
export function useParadigm(): Paradigm {
  const prefs = React.useContext(MotionPreferencesContext);
  const systemReduced = useSystemReducedMotion();
  if (systemReduced || prefs?.motion === "reduce") return "reduced";
  return prefs?.paradigm ?? DEFAULT_PARADIGM;
}

/** The job or move a spring name stands for. Mood names resolve to the job they alias. */
export function resolveSpring(name: SpringName): BaseSpring {
  return (SPRING_ALIASES as Record<string, Purpose>)[name] ?? (name as BaseSpring);
}

/**
 * The Motion transition for a move or a job in a paradigm. Under reduced motion, unfold, present, reveal and their
 * kin become a 120ms opacity fade with every other value jumping; the rest land at once.
 */
export function springFor(paradigm: Paradigm, name: BaseSpring): Transition;
/** @deprecated Mood names are aliases. Name the spring by its move or its job. */
export function springFor(paradigm: Paradigm, name: LegacySpring): Transition;
export function springFor(paradigm: Paradigm, name: SpringName): Transition;
export function springFor(paradigm: Paradigm, name: SpringName): Transition {
  return SPRING_TRANSITIONS[paradigm][resolveSpring(name)] as Transition;
}

/**
 * The paradigm-scaled Motion transition for a move (strike, release, glide, trail, unfold, present, morph, roll) or
 * a job (press, toggle, track, follow, reveal, settle, drift).
 */
export function useSpring(name: BaseSpring): Transition;
/** @deprecated Mood names are aliases. Name the spring by its move or its job. */
export function useSpring(name: LegacySpring): Transition;
export function useSpring(name: SpringName): Transition;
export function useSpring(name: SpringName): Transition {
  const paradigm = useParadigm();
  return springFor(paradigm, name);
}

/** Paradigm tokens (travel, scale, effect intensity) for the current paradigm. */
export function useMotionTokens() {
  return PARADIGM_TOKENS[useParadigm()];
}

// ---------------------------------------------------------------- glides in flight

/**
 * The selections travelling on the page right now. A glide is a spring that runs on the main thread, so a long task
 * started beside it, such as a depth scene painting its first frame, stalls it halfway to its choice and then drops
 * it there. Work like that asks whether a glide is in flight and waits for it to land.
 */
const flights = new Set<object>();
const onLand = new Set<() => void>();

/** No glide outlives this, even one whose spring was stopped without finishing. */
const FLIGHT_CAP_MS = 1000;

/**
 * Marks a glide in flight until `landed` settles. Returns a function that lands it early: call it when a new target
 * takes over the same indicator.
 */
export function beginFlight(landed: PromiseLike<unknown>): () => void {
  const token = {};
  flights.add(token);
  const land = () => {
    if (!flights.delete(token)) return;
    clearTimeout(cap);
    if (flights.size) return;
    const waiting = [...onLand];
    onLand.clear();
    for (const fn of waiting) fn();
  };
  const cap = setTimeout(land, FLIGHT_CAP_MS);
  Promise.resolve(landed).then(land, land);
  return land;
}

/** True while any glide on the page is in flight. */
export function inFlight(): boolean {
  return flights.size > 0;
}

/** Runs `fn` once every glide in flight has landed, or now when none is. Returns a function that cancels the wait. */
export function afterFlight(fn: () => void): () => void {
  if (!flights.size) {
    fn();
    return () => {};
  }
  onLand.add(fn);
  return () => onLand.delete(fn);
}
