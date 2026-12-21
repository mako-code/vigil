"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motionValue, useMotionValue, useMotionValueEvent, type MotionValue } from "motion/react";
import { useParadigm } from "@/etro/lib/motion";
import { SleightCore, resolveCharacter, traces, type Character, type RunResult, type SleightStatus, type Work } from "@/etro/lib/sleight";

// ---------------------------------------------------------------- config

/** Wraps the work of every run, to rehearse how a wait can go: faster, slower or failing. */
export type Rehearse = <T>(work: Work<T>) => Work<T>;

type Config = { still: boolean; rehearse?: Rehearse };
const SleightConfig = React.createContext<Config>({ still: false });

/**
 * Settings for every Sleight below it. `still` holds them all to their still form, on top of the reduced paradigm
 * (the system's reduced motion or the app's motion switch), which always applies. `rehearse` wraps the work of every
 * run below it, so a page or a test can play each outcome of a wait on purpose. A provider inside another keeps the
 * outer one's rehearsal unless it sets its own.
 */
export function SleightProvider({ still = false, rehearse, children }: { still?: boolean; rehearse?: Rehearse; children: React.ReactNode }) {
  const outer = React.useContext(SleightConfig).rehearse;
  const wrap = rehearse ?? outer;
  const value = React.useMemo(() => ({ still, rehearse: wrap }), [still, wrap]);
  return React.createElement(SleightConfig.Provider, { value }, children);
}

/** True when Sleights should draw their still form: the paradigm is reduced, or the provider asks for it. */
export function useSleightStill(override?: boolean): boolean {
  const reduced = useParadigm() === "reduced";
  const config = React.useContext(SleightConfig);
  return override ?? (reduced || config.still);
}

export type SleightOptions = {
  /** A name for the inspector. Unnamed Sleights are not traced. */
  name?: string;
  /** Force the still form on or off for this one. */
  still?: boolean;
};

export type RunOptions = {
  /** When the work itself began, if before this run: work started on intent, joined at the click. */
  startedAt?: number;
};

export type Sleight = {
  /** What the performance plays, from 0 to 1. Bind it to styles or read it in a canvas; it never re-renders. */
  value: MotionValue<number>;
  /** The real state of the work. Words and screen readers say this, never the value. */
  status: SleightStatus;
  /** Runs work and plays the performance until it ends. Never rejects: the result says how it went. */
  run: <T>(work: Work<T>, options?: RunOptions) => Promise<RunResult<T>>;
  /** Drops any work in flight and returns to rest. */
  reset: () => void;
  /** Reduced motion: the value moves in steps, and the performance should draw its still form. */
  still: boolean;
  /** The engine itself, for readouts such as how long the work ran. */
  core: SleightCore;
};

// ---------------------------------------------------------------- one run at a time

/** Drives one SleightCore on animation frames, writes its value, and traces it when named. */
class Driver {
  readonly value: MotionValue<number>;
  private frame = 0;
  private current: { id: number; abort: AbortController } | null = null;
  /** The provider's rehearsal, applied to each run's work. */
  rehearse: Rehearse | undefined;

  readonly core: SleightCore;
  public name: string | undefined;
  private onStatus: (s: SleightStatus) => void;

  constructor(
    core: SleightCore,
    value: MotionValue<number>,
    name: string | undefined,
    onStatus: (s: SleightStatus) => void,
  ) {
    this.core = core;
    this.name = name;
    this.onStatus = onStatus;
    this.value = value;
  }

  private tick = () => {
    const now = performance.now();
    const v = this.core.value(now);
    this.value.set(v);
    const settled = this.core.settled(now);
    if (this.name) traces.sample(this.name, now, v, settled);
    this.frame = settled ? 0 : requestAnimationFrame(this.tick);
  };

  private wake() {
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  async run<T>(work: Work<T>, options: RunOptions = {}): Promise<RunResult<T>> {
    this.current?.abort.abort();
    const abort = new AbortController();
    const id = (this.current?.id ?? 0) + 1;
    this.current = { id, abort };
    const live = () => this.current?.id === id && !abort.signal.aborted;
    const trace = this.name;

    const now = performance.now();
    this.core.start(now);
    this.value.set(this.core.value(now));
    if (trace) traces.begin(trace, now, { ceiling: this.core.character.ceiling, still: this.core.still, steps: this.core.character.steps }, options.startedAt ?? null);
    this.onStatus("working");
    this.wake();
    try {
      const result = await (this.rehearse ? this.rehearse(work) : work)({
        report: (p) => {
          if (!live()) return;
          this.core.report(p);
          if (trace) traces.event(trace, { t: performance.now(), kind: "report", p });
        },
        signal: abort.signal,
      });
      if (!live()) return { ok: false, error: abort.signal.reason, superseded: true };
      const end = performance.now();
      this.core.resolve(end);
      if (trace) traces.event(trace, { t: end, kind: "resolve" });
      this.onStatus("done");
      this.wake();
      return { ok: true, value: result };
    } catch (error) {
      if (!live()) return { ok: false, error, superseded: true };
      const end = performance.now();
      this.core.reject(end);
      if (trace) traces.event(trace, { t: end, kind: "reject" });
      this.onStatus("failed");
      this.wake();
      return { ok: false, error, superseded: false };
    }
  }

  reset() {
    if (this.current && this.name && this.core.status === "working") traces.event(this.name, { t: performance.now(), kind: "abort" });
    this.current?.abort.abort();
    this.core.reset();
    this.value.set(0);
    this.onStatus("idle");
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.current?.abort.abort();
  }
}

/**
 * Turns real work into a performance. Call `run` in the action's own event: the status turns to working and the
 * value starts at 0 in the same render, so the performance is on screen by the next frame. The value then follows
 * the rules in lib/sleight on every animation frame until the work has ended and its close has played.
 */
export function useSleight(character: Character, options: SleightOptions = {}): Sleight {
  const still = useSleightStill(options.still);
  const rehearse = React.useContext(SleightConfig).rehearse;
  const value = useMotionValue(0);
  const [status, setStatus] = React.useState<SleightStatus>("idle");
  const ref = React.useRef<Driver | null>(null);
  ref.current ??= new Driver(new SleightCore(character, still), value, options.name, setStatus);
  const driver = ref.current;
  const core = driver.core;

  const { pace, ceiling, lead, finish, failure, steps } = character;
  React.useLayoutEffect(() => {
    core.character = resolveCharacter({ pace, ceiling, lead, finish, failure, steps });
    core.still = still;
    driver.name = options.name;
    driver.rehearse = rehearse;
  }, [driver, core, pace, ceiling, lead, finish, failure, steps, still, options.name, rehearse]);
  React.useEffect(() => () => driver.dispose(), [driver]);

  const run = React.useCallback(<T,>(work: Work<T>, o?: RunOptions) => driver.run(work, o), [driver]);
  const reset = React.useCallback(() => driver.reset(), [driver]);
  return { value, status, run, reset, still, core };
}

// ---------------------------------------------------------------- many at once

export type SleightSet = {
  /** Runs work under `key`, replacing any run already under it. Never rejects. */
  run: <T>(key: string, work: Work<T>, options?: RunOptions) => Promise<RunResult<T>>;
  /** The value for `key`: stable for the key's life, 0 before its first run. */
  value: (key: string) => MotionValue<number>;
  /** The real state of the work under `key`. */
  status: (key: string) => SleightStatus;
  /** Drops the work under `key` and forgets it. */
  reset: (key: string) => void;
  still: boolean;
};

/**
 * A Sleight for each of many keys, such as rows in a list or queued actions, each with its own run, value and status.
 * Named sets trace each key as `name:key`.
 */
export function useSleightSet(character: Character, options: SleightOptions = {}): SleightSet {
  const still = useSleightStill(options.still);
  const rehearse = React.useContext(SleightConfig).rehearse;
  const [statuses, setStatuses] = React.useState<Record<string, SleightStatus>>({});
  const drivers = React.useRef(new Map<string, Driver>());
  const latest = React.useRef({ character, still, name: options.name, rehearse });
  latest.current = { character, still, name: options.name, rehearse };

  const driverOf = React.useCallback((key: string) => {
    let d = drivers.current.get(key);
    if (!d) {
      const { character: c, still: s, name } = latest.current;
      d = new Driver(new SleightCore(c, s), motionValue(0), name ? `${name}:${key}` : undefined, (st) => setStatuses((m) => (m[key] === st ? m : { ...m, [key]: st })));
      drivers.current.set(key, d);
    }
    d.core.character = resolveCharacter(latest.current.character);
    d.core.still = latest.current.still;
    d.rehearse = latest.current.rehearse;
    return d;
  }, []);

  React.useEffect(() => {
    const map = drivers.current;
    return () => map.forEach((d) => d.dispose());
  }, []);

  const run = React.useCallback(<T,>(key: string, work: Work<T>, o?: RunOptions) => driverOf(key).run(work, o), [driverOf]);
  const value = React.useCallback((key: string) => driverOf(key).value, [driverOf]);
  const status = React.useCallback((key: string) => statuses[key] ?? "idle", [statuses]);
  const reset = React.useCallback((key: string) => {
    const d = drivers.current.get(key);
    if (!d) return;
    d.reset();
    d.dispose();
    drivers.current.delete(key);
    setStatuses((m) => {
      const next = { ...m };
      delete next[key];
      return next;
    });
  }, []);
  return { run, value, status, reset, still };
}

// ---------------------------------------------------------------- helpers

/** A motion value as React state, for performances drawn by React rather than bound to styles. */
export function useValue(value: MotionValue<number>): number {
  const [v, setV] = React.useState(() => value.get());
  useMotionValueEvent(value, "change", setV);
  return v;
}

/**
 * A moment after the work ends: "done" or "failed" for `ms`, then null. Pass it to a Button's `seal` so a line closes
 * round the edge in the outcome's colour and lets go.
 */
export function useSeal(status: SleightStatus, ms = 1400): "done" | "failed" | null {
  const [seal, setSeal] = React.useState<"done" | "failed" | null>(null);
  const last = React.useRef(status);
  React.useEffect(() => {
    if (status === last.current) return;
    last.current = status;
    if (status !== "done" && status !== "failed") return setSeal(null);
    setSeal(status);
    const t = setTimeout(() => setSeal(null), ms);
    return () => clearTimeout(t);
  }, [status, ms]);
  return seal;
}
