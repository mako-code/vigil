"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useParadigm } from "@/etro/lib/motion";

/**
 * One clock for everything that tells the time. Every reader under a TimeProvider, or on the page's own clock when
 * there is none, reads the same clock, so a page of timestamps, rings and now lines changes on one beat and one timer
 * serves them all. Each reader re-renders only when the time at its own grain changes: a label in minutes does not
 * wake every second. The clock stops in a hidden tab and catches up when the tab returns.
 */

/** How often the clock tells its readers the time, in real ms. */
export const CLOCK_BEAT = 200;

/** Grains a reader may take the time at, in ms of clock time. */
export const GRAIN = {
  /** Drawn time: a ring's arc, a now line. */
  drawn: 250,
  /** Words in seconds. */
  words: 1000,
  /** Under reduced motion, drawn time moves in whole seconds. */
  still: 1000,
} as const;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export type Clock = {
  /** The time on this clock now, in ms since the epoch. */
  now: () => number;
  /** The time at the last beat. Every reader sees the same instant until the next beat. */
  read: () => number;
  subscribe: (listener: () => void) => () => void;
  /** How many clock ms pass per real ms. 0 stops the clock. */
  rate: () => number;
  setRate: (rate: number) => void;
  /** Moves the clock by this many ms. */
  skip: (ms: number) => void;
  /** Back to the real time, at the real pace. */
  reset: () => void;
};

const realNow = () => (typeof performance === "undefined" ? Date.now() : performance.now());
const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

/**
 * A clock that starts at `start`, the real time by default. It beats every 200ms while anything reads it and the tab
 * is visible, and never otherwise. It can be stopped, sped up and moved, which is how a test pins the time and how a
 * demo shows an hour pass.
 *
 * On the server it never reads the wall clock: the time there is unknown unless a TimeProvider passes `origin`, and
 * a prerender that read the time would bake one moment into a page served for days.
 */
export function createClock(start: number = typeof window === "undefined" ? 0 : Date.now()): Clock {
  let base = start;
  let anchor = realNow();
  let rate = 1;
  let beat = start;
  let timer: ReturnType<typeof setInterval> | null = null;
  const listeners = new Set<() => void>();
  const now = () => base + (realNow() - anchor) * rate;
  const tell = () => {
    beat = now();
    listeners.forEach((l) => l());
  };
  const rebase = () => {
    base = now();
    anchor = realNow();
  };
  const run = () => {
    // A stopped clock has nothing to tell, so it does not beat.
    if (timer || !listeners.size || !visible() || rate === 0) return;
    timer = setInterval(tell, CLOCK_BEAT);
  };
  const halt = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  // A hidden tab stops the beat; coming back tells the time at once, so every reader catches up in one render.
  const onVisibility = () => {
    if (visible()) {
      tell();
      run();
    } else halt();
  };
  const clock: Clock = {
    now,
    read() {
      // Nothing is listening, so nothing has kept the beat: a first reader gets the time now, not a stale one.
      if (!timer && Math.abs(now() - beat) >= CLOCK_BEAT) beat = now();
      return beat;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
        reading.add(clock);
        holdOne(clock);
      }
      run();
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        halt();
        reading.delete(clock);
        if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      };
    },
    rate: () => rate,
    setRate(next) {
      rebase();
      rate = Math.max(0, next);
      tell();
      if (rate === 0) halt();
      else run();
    },
    skip(ms) {
      rebase();
      base += ms;
      tell();
    },
    reset() {
      base = Date.now();
      anchor = realNow();
      rate = 1;
      tell();
      run();
    },
  };
  return clock;
}

/** Every clock that something on the page reads: the page's own, and each one a TimeProvider was given. */
const reading = new Set<Clock>();
/** While the page's clocks are held, each held clock and the pace to give it back. */
let holding: Map<Clock, number> | null = null;
const holdOne = (clock: Clock) => {
  if (!holding || holding.has(clock)) return;
  holding.set(clock, clock.rate());
  clock.setRate(0);
};

/**
 * Holds every clock on the page still, the page's own and every one a provider was given, so everything that tells
 * the time stays on the moment it shows. A clock that starts being read meanwhile holds too. For a screenshot or a
 * test that measures one moment. Returns a function that gives each clock back the pace it had.
 */
export function holdClocks(): () => void {
  if (holding) return () => {};
  holding = new Map();
  for (const clock of reading) holdOne(clock);
  return () => {
    const held = holding;
    holding = null;
    held?.forEach((rate, clock) => clock.setRate(rate));
  };
}

type TimeContextValue = { clock: Clock; origin: number | null };
const TimeContext = React.createContext<TimeContextValue | null>(null);

let pageClock: TimeContextValue | null = null;
/** The page's own clock, for readers with no TimeProvider above them. */
const page = (): TimeContextValue => (pageClock ??= { clock: createClock(), origin: null });

export type TimeProviderProps = {
  /** A clock to share, such as one a test has stopped. Without one the provider keeps its own, on real time. */
  clock?: Clock;
  /**
   * The time the server rendered at, in ms since the epoch. The server and the first client render both tell the time
   * as of this moment, so they say the same; the clock runs on real time from the next render.
   */
  origin?: number;
  children: React.ReactNode;
};

/** Shares one clock with everything below it. */
export function TimeProvider({ clock, origin, children }: TimeProviderProps) {
  const [own] = React.useState(() => clock ?? createClock());
  const shared = clock ?? own;
  const value = React.useMemo(() => ({ clock: shared, origin: origin ?? null }), [shared, origin]);
  return React.createElement(TimeContext.Provider, { value }, children);
}

const useTime = () => React.useContext(TimeContext) ?? page();

/** The clock itself, for work that stamps when it finished, or a control that stops or moves it. */
export function useClock(): Clock {
  return useTime().clock;
}

const nothing = () => () => {};
const floorTo = (t: number, grain: number) => Math.floor(t / grain) * grain;

/**
 * True once the time is known on this render. On the server and while hydrating it is known only when a TimeProvider
 * passed `origin`; until then a component draws its resting form, so what the server sent and what the client
 * hydrates match. A component mounted after hydration knows the time on its first render.
 */
export function useNowKnown(): boolean {
  const { origin } = useTime();
  return React.useSyncExternalStore(nothing, () => true, () => origin !== null);
}

/**
 * The time now, rounded down to `grain` ms. The component re-renders only when the time at its grain changes. Pass
 * `active: false` to stop reading, for a drawing off screen; it reads again, at once, when it turns true.
 */
export function useNow(grain: number = GRAIN.words, active = true): number {
  const { clock, origin } = useTime();
  const g = Math.max(1, grain);
  // The beat's time, not the instant's: a snapshot never changes between two reads in one render.
  const read = React.useCallback(() => floorTo(clock.read(), g), [clock, g]);
  const server = React.useCallback(() => floorTo(origin ?? clock.read(), g), [clock, origin, g]);
  return React.useSyncExternalStore(active ? clock.subscribe : nothing, read, server);
}

/**
 * The time for drawn things, at a grain as fine as the drawing can show and no finer, so a ring that takes a month to
 * run down does not redraw five times a second. Under reduced motion drawn time moves in whole seconds.
 */
export function useDrawnNow(grain: number = GRAIN.drawn, active = true): number {
  const still = useParadigm() === "reduced";
  return useNow(still ? Math.max(grain, GRAIN.still) : grain, active);
}

/** A grain for drawing `span` ms across `px` pixels: one step is about a third of a pixel, from 250ms to a minute. */
export function grainFor(span: number, px: number): number {
  const raw = Math.abs(span) / (Math.max(1, px) * 3);
  return Math.min(MINUTE, Math.max(GRAIN.drawn, Math.round(raw / GRAIN.drawn) * GRAIN.drawn));
}

/** How often words about a moment `distance` ms away can change: every second, every 5 seconds, or every minute. */
export function grainNear(distance: number): number {
  const d = Math.abs(distance);
  return d < 2 * MINUTE ? SECOND : d < 2 * HOUR ? 5 * SECOND : MINUTE;
}

/**
 * The time for words about one moment. Words in seconds are read every second, words in minutes every five seconds,
 * and words in hours or days every minute, so a page of timestamps wakes only the ones about to change.
 */
export function useNowNear(at: number, active = true): number {
  const clock = useClock();
  return useNow(grainNear(clock.read() - at), active);
}

/**
 * A value worked out from the time, such as which tickets are late, re-rendering only when it changes. `compute`
 * runs every `grain` ms; the component renders only when what it returns is different.
 */
export function useNowValue<T extends string | number | boolean | null>(compute: (now: number) => T, grain: number = SECOND): T {
  const { clock, origin } = useTime();
  const fn = React.useRef(compute);
  // The latest compute, read by the snapshot in this same render.
  fn.current = compute;
  const read = React.useCallback(() => fn.current(floorTo(clock.read(), grain)), [clock, grain]);
  const server = React.useCallback(() => fn.current(floorTo(origin ?? clock.read(), grain)), [clock, origin, grain]);
  return React.useSyncExternalStore(clock.subscribe, read, server);
}

/** The clock's pace, for a control that stops or speeds it. */
export function useRate(): number {
  const clock = useClock();
  return React.useSyncExternalStore(clock.subscribe, clock.rate, clock.rate);
}
