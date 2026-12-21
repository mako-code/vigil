/**
 * Sleight: real work turned into the value a performance plays, from 0 to 1. It holds every rule of the contract:
 *
 * - it starts at once, at 0, on the frame of the action;
 * - while the work runs it eases toward a ceiling below 1 and slows as it nears it, without ever stopping;
 * - real progress, such as upload bytes, is a floor it never falls behind, and it may lead that floor only a little;
 * - it reaches 1 only once the work has completed, in a closing flourish of 180 to 280ms;
 * - a failure halts it where it is, or unwinds it to 0;
 * - under reduced motion it moves in a few even steps of the real progress (or of the estimate, when the work reports
 *   none) and jumps to its end.
 *
 * The core is plain TypeScript with the clock passed in, so every rule is tested with fake timers. React drives it
 * through `useSleight` and `useSleightSet` in `hooks/use-sleight`. `traces` keeps every named run's real events beside
 * what was shown, and `check` holds the contract against them, for the inspector.
 */

export type SleightStatus = "idle" | "working" | "done" | "failed";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

/** How a performance behaves. Only `pace` is required. */
export type Character = {
  /** How long this work usually takes, in ms. The value is two thirds of the way to its ceiling after this long. */
  pace: number;
  /** The highest value the performance reaches before the work completes. The rest plays as the flourish. */
  ceiling?: number;
  /** Once real progress is reported, how far past it the value may run. */
  lead?: number;
  /** The closing flourish from 0, in ms. From higher up it is shorter, never under 180ms. */
  finish?: number;
  /** On failure, stop where it is or come undone back to 0. */
  failure?: "halt" | "unwind";
  /** Under reduced motion, how many even steps the value moves in. */
  steps?: number;
};

export type Resolved = Required<Character>;

export const DEFAULTS = { ceiling: 0.9, lead: 0.2, finish: 280, failure: "halt", steps: 4 } as const;

/** How long a failure takes to come undone. */
export const UNWIND_MS = 320;

export function resolveCharacter(c: Character): Resolved {
  return {
    pace: Math.max(1, c.pace),
    ceiling: c.ceiling ?? DEFAULTS.ceiling,
    lead: c.lead ?? DEFAULTS.lead,
    finish: c.finish ?? DEFAULTS.finish,
    failure: c.failure ?? DEFAULTS.failure,
    steps: c.steps ?? DEFAULTS.steps,
  };
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const easeInOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

/**
 * The share of the way to the ceiling after `elapsed` ms: fast at first, slower the closer it gets, and never
 * still, so a long wait keeps moving. One pace in it is two thirds; four paces in, nine tenths.
 */
export function approach(elapsed: number, pace: number): number {
  if (elapsed <= 0) return 0;
  return 1 - 1 / (1 + (2 * elapsed) / pace);
}

/** How long the closing flourish lasts from `from`: the full finish from 0, down to 180ms from close to the end. */
export function finishFor(from: number, finish: number): number {
  return Math.max(Math.min(180, finish), finish * (0.64 + 0.36 * (1 - clamp01(from))));
}

/** A value under reduced motion: one of `steps` even steps, so a label or a bar moves in a few clear jumps. */
export function stepped(value: number, steps: number): number {
  const n = Math.max(1, Math.round(steps));
  return value >= 1 ? 1 : Math.floor(clamp01(value) * n) / n;
}

/**
 * One performance's state. Feed it the work's events (`start`, `report`, `resolve`, `reject`) and read the value
 * at any time with `value(now)`. Times must not go backwards.
 */
export class SleightCore {
  status: SleightStatus = "idle";
  character: Resolved;
  /** Reduced motion: the value moves in steps and jumps to its end. */
  still: boolean;

  private t0 = 0;
  /** The highest value drawn while the work runs, so the value never falls back while it does. */
  private shown = 0;
  /** The furthest real progress reported, or null while none has been. */
  private floor: number | null = null;
  private endAt = 0;
  private endFrom = 0;
  private endFor = 0;

  constructor(character: Character, still = false) {
    this.character = resolveCharacter(character);
    this.still = still;
  }

  start(now: number) {
    this.status = "working";
    this.t0 = now;
    this.shown = 0;
    this.floor = null;
  }

  /** Real progress from the work, from 0 to 1. It only ever raises the floor. */
  report(progress: number) {
    if (this.status !== "working" || !Number.isFinite(progress)) return;
    this.floor = Math.max(this.floor ?? 0, clamp01(progress));
  }

  resolve(now: number) {
    if (this.status !== "working") return;
    this.endFrom = this.working(now);
    this.status = "done";
    this.endAt = now;
    this.endFor = finishFor(this.endFrom, this.character.finish);
  }

  reject(now: number) {
    if (this.status !== "working") return;
    this.endFrom = this.working(now);
    this.status = "failed";
    this.endAt = now;
    this.endFor = this.character.failure === "unwind" ? UNWIND_MS : 0;
  }

  reset() {
    this.status = "idle";
    this.shown = 0;
    this.floor = null;
  }

  /** The real progress reported so far, or null. */
  get progress(): number | null {
    return this.floor;
  }

  /** The value at the moment the work ended, so a performance can play its last part over the close alone. */
  get endValue(): number {
    return this.endFrom;
  }

  /** How long the work ran, in ms, once it has ended. */
  get workMs(): number {
    return this.status === "done" || this.status === "failed" ? this.endAt - this.t0 : 0;
  }

  /** How long the close lasts after the work ended, in ms: the flourish, the unwind, or 0. */
  get closeMs(): number {
    return this.still ? 0 : this.endFor;
  }

  /** The value to draw at `now`. */
  value(now: number): number {
    const { steps, failure } = this.character;
    switch (this.status) {
      case "idle":
        return 0;
      case "working": {
        const v = this.working(now);
        if (!this.still) return v;
        // Still, a reported value is the real progress itself, in steps. Only work that reports none shows the estimate.
        return stepped(this.floor === null ? v : Math.min(this.floor, this.character.ceiling), steps);
      }
      case "done": {
        if (this.still || this.endFor <= 0) return 1;
        const k = clamp01((now - this.endAt) / this.endFor);
        return k >= 1 ? 1 : this.endFrom + (1 - this.endFrom) * easeOut(k);
      }
      case "failed": {
        if (failure === "halt") return this.still ? stepped(this.endFrom, steps) : this.endFrom;
        if (this.still) return 0;
        const k = clamp01((now - this.endAt) / this.endFor);
        return this.endFrom * (1 - easeInOut(k));
      }
    }
  }

  /** True once nothing is left to draw: idle, or the work has ended and its close has played. */
  settled(now: number): boolean {
    if (this.status === "idle") return true;
    if (this.status === "working") return false;
    return this.still || now - this.endAt >= this.endFor - 1e-6;
  }

  private working(now: number): number {
    const { pace, ceiling, lead } = this.character;
    const e = approach(now - this.t0, pace);
    const floor = this.floor === null ? 0 : Math.min(this.floor, ceiling);
    const top = this.floor === null ? ceiling : Math.min(ceiling, floor + lead);
    const v = floor + Math.max(0, top - floor) * e;
    this.shown = Math.max(this.shown, v);
    return this.shown;
  }
}

/** What a run of work gets: a way to report real progress, and a signal that fires if a newer run replaces it. */
export type WorkContext = { report: (progress: number) => void; signal: AbortSignal };
export type Work<T> = (ctx: WorkContext) => Promise<T>;
export type RunResult<T> = { ok: true; value: T } | { ok: false; error: unknown; superseded: boolean };

// ---------------------------------------------------------------- playing a value in parts

/**
 * Item `i` of `n` played in turn, from 0 to 1. The items fill the range up to the ceiling, except the last `hold` of
 * the last item, which only the close plays. So the last item never finishes before the work has succeeded: a form's
 * last field line, a list's last row rule.
 */
export function share(v: number, i: number, n: number, ceiling: number = DEFAULTS.ceiling, hold = 0.4): number {
  const units = n - hold;
  const u = v <= ceiling ? (v / ceiling) * units : units + ((v - ceiling) / (1 - ceiling)) * hold;
  return clamp01(u - i);
}

/** How far past the ceiling the value is, from 0 to 1: the part only success plays. */
export function past(v: number, ceiling: number = DEFAULTS.ceiling): number {
  return clamp01((v - ceiling) / (1 - ceiling));
}

// ---------------------------------------------------------------- traces

export type TraceEvent = { t: number; kind: "start" | "report" | "resolve" | "reject" | "abort"; p?: number };

export type Trace = {
  name: string;
  /** When the run began, on the performance.now() clock. */
  started: number;
  /** When the work itself began, if before the run (work started on intent). */
  workStarted: number | null;
  events: TraceEvent[];
  /** What the person saw: [time, value] each frame, from the start. */
  samples: [number, number][];
  status: "working" | "done" | "failed" | "aborted";
  /** The character the run played with, so the checks hold it to its own ceiling and steps. */
  ceiling: number;
  still: boolean;
  steps: number;
  /** When the work ended, and when the close had played. */
  endAt: number | null;
  closeAt: number | null;
};

const MAX_SAMPLES = 1200;

export type Checks = {
  /** Time from the action to the first frame of the performance, in ms. */
  firstFrame: number | null;
  /** The value reached 1 only after the work had succeeded. */
  noEarlySuccess: boolean;
  /** The value never fell behind reported progress while the work ran. */
  floorHeld: boolean;
  /** A failure never reached 1. */
  failureHonest: boolean;
  workMs: number | null;
  closeMs: number | null;
};

/** A report shows by the next frame or two; samples older than that must already hold it. */
const SHOW_WITHIN = 34;

/** The contract, checked against a trace. */
export function check(trace: Trace): Checks {
  const end = trace.endAt;
  const reports = trace.events.filter((e) => e.kind === "report");
  let floor = 0;
  let i = 0;
  let floorHeld = true;
  for (const [t, v] of trace.samples) {
    if (end !== null && t >= end) break;
    while (i < reports.length && reports[i]!.t <= t - SHOW_WITHIN) floor = Math.max(floor, reports[i++]!.p ?? 0);
    let need = Math.min(floor, trace.ceiling);
    if (trace.still) need = Math.floor(need * trace.steps) / trace.steps;
    if (v + 1e-6 < need) floorHeld = false;
  }
  const reachedOne = trace.samples.find(([, v]) => v >= 1);
  const first = trace.samples[0];
  return {
    firstFrame: first ? first[0] - trace.started : null,
    noEarlySuccess: !reachedOne || (trace.status === "done" && end !== null && reachedOne[0] >= end),
    floorHeld,
    failureHonest: trace.status !== "failed" || !reachedOne,
    workMs: end !== null ? end - (trace.workStarted ?? trace.started) : null,
    closeMs: end !== null && trace.closeAt !== null ? trace.closeAt - end : null,
  };
}

type Listener = () => void;

/** Every named Sleight's last run. */
export class TraceStore {
  private runs = new Map<string, Trace>();
  private listeners = new Set<Listener>();
  private version = 0;
  private queued = false;

  begin(name: string, t: number, character: { ceiling: number; still: boolean; steps: number }, workStarted: number | null = null) {
    this.runs.set(name, { name, started: t, workStarted, events: [{ t, kind: "start" }], samples: [], status: "working", endAt: null, closeAt: null, ...character });
    this.notify();
  }

  event(name: string, e: TraceEvent) {
    const run = this.runs.get(name);
    if (!run) return;
    run.events.push(e);
    if (e.kind === "resolve" || e.kind === "reject" || e.kind === "abort") {
      run.status = e.kind === "resolve" ? "done" : e.kind === "reject" ? "failed" : "aborted";
      run.endAt = e.t;
    }
    this.notify();
  }

  sample(name: string, t: number, v: number, settled: boolean) {
    const run = this.runs.get(name);
    if (!run || run.samples.length >= MAX_SAMPLES) return;
    run.samples.push([t, v]);
    if (settled && run.endAt !== null && run.closeAt === null) run.closeAt = t;
    this.notifySoon();
  }

  list(): Trace[] {
    return [...this.runs.values()].sort((a, b) => b.started - a.started);
  }

  /** Forgets every run, as a page that starts over does. */
  clear() {
    this.runs.clear();
    this.notify();
  }

  getVersion = () => this.version;

  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private notify() {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }

  /** Samples arrive every frame; listeners hear of them at most once a frame. */
  private notifySoon() {
    if (this.queued || !this.listeners.size) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.notify();
    });
  }
}

/** Every named run on the page. Always on: a run costs one small array of samples. */
export const traces = new TraceStore();
