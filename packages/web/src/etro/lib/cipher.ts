"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useParadigm } from "@/etro/lib/motion";

/**
 * The cipher: text that changes one character cell at a time. A cell that changes scrambles through glyphs for a
 * moment and lands on its new character, and the cells start one after another, so the change travels along the
 * line as a front. Cells that do not change hold still, which is the point: switching environments re-keys only the
 * values that differ. A cell held in work scrambles until its target changes.
 *
 * Every glyph is chosen by a hash of the cell and the tick, never by Math.random, so the server and the browser draw
 * the same line and a test can read it. Under reduced motion the text changes at once.
 */

/** The glyphs keys are made of. */
export const KEY_GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz0123456789/+=";
/** Hexadecimal, for hashes, digests and ids. */
export const HEX_GLYPHS = "0123456789abcdef";
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGIT = "0123456789";
const SYMBOL = "+/=-_.";

/** One masked character. */
export const MASK = "•";
/** A cell held in work: it scrambles for as long as the work runs, and lands only when its target changes. */
export const WORK = "\u0001";
/** How long a scrambling cell holds one glyph before the next, in ms. Faster reads as noise; slower, as a slot machine. */
export const CIPHER_TICK = 42;

/**
 * What a scrambling cell draws from: `key` takes the glyphs keys are made of, `hex` hexadecimal, and `kind` another
 * character of the cell's own kind, letters for letters and digits for digits, so a value keeps its shape.
 */
export type CipherPool = "key" | "hex" | "kind";

function hash(index: number, tick: number): number {
  let h = (Math.imul(index + 1, 374761393) ^ Math.imul(tick + 7, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return h >>> 0;
}

const poolOf = (char: string, pool: CipherPool): string | null => {
  if (pool === "key") return KEY_GLYPHS;
  if (pool === "hex") return HEX_GLYPHS;
  if (char >= "a" && char <= "z") return LOWER;
  if (char >= "A" && char <= "Z") return UPPER;
  if (char >= "0" && char <= "9") return DIGIT;
  if (/\s/.test(char) || char === MASK || char === WORK) return null;
  return SYMBOL;
};

/** The glyph cell `index` shows at `tick` while it scrambles toward `char`. Spaces and the mask hold in a `kind` pool. */
export function scramble(char: string, index: number, tick: number, pool: CipherPool = "kind"): string {
  const set = poolOf(char, pool);
  if (!set) return pool === "kind" ? char : KEY_GLYPHS[hash(index, tick) % KEY_GLYPHS.length]!;
  return set[hash(index, tick) % set.length]!;
}

/** A run of stand-in characters for text not known yet, shaped like `like`: a loader that changes each tick. */
export function noise(length: number, tick: number, like = "x", pool: CipherPool = "kind"): string {
  let out = "";
  for (let i = 0; i < length; i++) out += scramble(like[i % like.length] ?? "x", i, tick, pool);
  return out;
}

/** A value as it shows while masked: its hint characters in view, the rest as dots, at most `dots` of them. */
export function masked(value: string, hint: { start: number; end: number } = { start: 0, end: 0 }, dots = 20): string {
  const hidden = Math.max(0, value.length - hint.start - hint.end);
  if (hidden === 0) return MASK.repeat(Math.min(value.length, dots));
  return value.slice(0, hint.start) + MASK.repeat(Math.max(4, Math.min(hidden, dots))) + value.slice(value.length - hint.end);
}

// ---------------------------------------------------------------- a change, planned

export type CipherOptions = {
  /** Reduced motion: the text changes at once. Defaults to the paradigm. */
  still?: boolean;
  /** Milliseconds between one cell starting and the next. */
  stagger?: number;
  /** Milliseconds a cell scrambles before it lands. */
  spin?: number;
  /** Which end the front starts from. A value resolves from the start; a mask closes from the end. */
  from?: "start" | "end";
  /** What a scrambling cell draws from. */
  pool?: CipherPool;
  /** Called when the last cell lands. */
  onSettle?: () => void;
  /** Change it to scramble every cell and land on the same text again, as when a value is recomputed in view. */
  replay?: number;
};

export type Cipher = {
  /** The characters drawn now, one per cell. */
  cells: string[];
  /** Which cells are scrambling. */
  spinning: boolean[];
  /** The leading cell of the front while it travels, or null at rest. */
  head: number | null;
  /** True while any cell scrambles. */
  busy: boolean;
};

export type CipherPlan = {
  now: readonly string[];
  to: readonly string[];
  /** When each changing cell starts, in ms from the start of the change. */
  begin: ReadonlyMap<number, number>;
  /** Cells held in work, which scramble until the target changes. */
  held: ReadonlySet<number>;
  /** How long the change takes when nothing is held. */
  total: number;
  from: "start" | "end";
  spin: number;
  pool: CipherPool;
};

/** Plans a change from what is drawn to a new target: which cells move, and when each starts. */
export function planCipher(now: readonly string[], target: string, { stagger = 16, spin = 240, from = "start", pool = "key", replay = false }: Pick<CipherOptions, "stagger" | "spin" | "from" | "pool"> & { replay?: boolean } = {}): CipherPlan {
  const to = Array.from(target);
  const n = Math.max(now.length, to.length);
  const held = new Set<number>();
  const changed: number[] = [];
  for (let i = 0; i < n; i++) {
    if (to[i] === WORK) held.add(i);
    else if (replay || (now[i] ?? "") !== (to[i] ?? "")) changed.push(i);
  }
  if (from === "end") changed.reverse();
  const begin = new Map<number, number>();
  changed.forEach((i, k) => begin.set(i, k * stagger));
  return { now, to, begin, held, total: changed.length ? (changed.length - 1) * stagger + spin : 0, from, spin, pool };
}

/** What a planned change draws `elapsed` ms in. */
export function cipherFrame(plan: CipherPlan, elapsed: number): Cipher & { done: boolean } {
  const { now, to, begin, held, total, from, spin, pool } = plan;
  const n = Math.max(now.length, to.length);
  const tick = Math.floor(elapsed / CIPHER_TICK);
  const done = elapsed >= total && held.size === 0;
  const cells: string[] = [];
  const spinning: boolean[] = [];
  let head: number | null = null;
  for (let i = 0; i < n; i++) {
    const b = held.has(i) ? 0 : begin.get(i);
    if (b === undefined || (!held.has(i) && elapsed >= b + spin)) {
      cells[i] = to[i] ?? "";
      spinning[i] = false;
    } else if (elapsed < b) {
      cells[i] = now[i] ?? "";
      spinning[i] = false;
    } else {
      cells[i] = scramble(to[i] === WORK ? "x" : (to[i] ?? now[i] ?? "x"), i, tick, pool);
      spinning[i] = true;
      if (head === null || (from === "start" ? i > head : i < head)) head = i;
    }
  }
  // Cells past the end of a shorter value land on nothing and leave the line.
  while (cells.length && cells[cells.length - 1] === "") {
    cells.pop();
    spinning.pop();
  }
  return { cells, spinning, head: done ? null : head, busy: !done, done };
}

/**
 * Draws `target`, moving to each new target through the cipher. A new target mid-flight starts from what is drawn, so
 * the change can be reversed at any moment. It re-renders once per tick while cells scramble, and not at all at rest.
 */
export function useCipher(target: string, { still: stillOption, stagger = 16, spin = 240, from = "start", pool = "key", onSettle, replay = 0 }: CipherOptions = {}): Cipher {
  const reduced = useParadigm() === "reduced";
  const still = stillOption ?? reduced;
  const [state, setState] = React.useState<Cipher>(() => ({ cells: Array.from(target, (c) => (c === WORK ? MASK : c)), spinning: [], head: null, busy: false }));
  const drawn = React.useRef<string[]>(Array.from(target));
  const settle = React.useRef(onSettle);
  const replayed = React.useRef(replay);
  React.useEffect(() => {
    settle.current = onSettle;
  });

  React.useLayoutEffect(() => {
    // Under reduced motion a held cell shows as masked: the state stays, the performance goes.
    const again = replayed.current !== replay;
    replayed.current = replay;
    const plan = planCipher(drawn.current, still ? target.replaceAll(WORK, MASK) : target, { stagger, spin, from, pool, replay: again });
    if (!plan.begin.size && !plan.held.size) return;
    if (still) {
      drawn.current = Array.from(plan.to);
      setState({ cells: [...plan.to], spinning: [], head: null, busy: false });
      settle.current?.();
      return;
    }
    const start = performance.now();
    let raf = 0;
    let last = -1;
    const frame = (t: number) => {
      const elapsed = t - start;
      const tick = Math.floor(elapsed / CIPHER_TICK);
      const next = cipherFrame(plan, elapsed);
      if (tick !== last || next.done) {
        last = tick;
        drawn.current = next.cells;
        setState({ cells: next.cells, spinning: next.spinning, head: next.head, busy: next.busy });
      }
      if (next.done) settle.current?.();
      else raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [target, still, stagger, spin, from, pool, replay]);

  return state;
}
