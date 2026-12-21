"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useInterval } from "@/etro/hooks/use-interval";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";
import { useReducedMotion } from "@/etro/hooks/use-reduced-motion";
import { useReducedTransparency } from "@/etro/hooks/use-reduced-transparency";
import { cn } from "@/etro/lib/utils";
import { Button, type ButtonProps } from "@/etro/ui/button";
import { defineMessages, translator } from "@/etro/lib/etro-locale";

/** ebb's words in German, keyed by the English it writes. English lists only its plural forms. */
const i18n = defineMessages("ebb", {
  en: {
    "{count} seconds left": { one: "{count} second left", other: "{count} seconds left" },
  },
  de: {
    "{seconds} minutes left": "Noch {seconds} Minuten",
    "About a minute left": "Noch etwa eine Minute",
    "{count} seconds left": { one: "Noch {count} Sekunde", other: "Noch {count} Sekunden" },
  },
});

// ---------------------------------------------------------------- the time, in words

/** The moments the time left is said, in ms: rarely at first, and a little more often near the end. */
export const EBB_MARKS = [600_000, 300_000, 120_000, 60_000, 30_000, 10_000, 5_000] as const;

/**
 * The mark the tide stands at: the smallest mark not yet passed, or the whole duration before the first one. The
 * words only change when this does, so nothing ticks.
 */
export function ebbMark(left: number, duration: number, marks: readonly number[] = EBB_MARKS): number {
  let at = duration;
  for (const m of marks) if (m < duration && left <= m) at = Math.min(at, m);
  return at;
}

/** A stretch of time in words: whole minutes above a minute and a half, "about a minute" near one, else seconds. */
export function ebbWords(ms: number): string {
  const t = translator(i18n);
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds >= 90) return t("{seconds} minutes left", { seconds: Math.round(seconds / 60) });
  if (seconds >= 45) return t("About a minute left");
  return t("{count} seconds left", { count: seconds });
}

/** How long the tide takes to come back in when more time is given, in ms. */
export const EBB_REFILL_MS = 480;
/** How often the clock is read, in ms. The tide itself is one long transition and needs no ticking. */
const EBB_READ_MS = 200;

type EbbPhase = "ebbing" | "held" | "refilling" | "ended";

type EbbContextValue = {
  /** The mark the tide stands at, in ms. Changes only at a mark, never per second. */
  mark: number;
  /** The same in words. */
  words: string;
  ended: boolean;
  /** Gives the whole time again. */
  extend: () => void;
};

const EbbContext = React.createContext<EbbContextValue | null>(null);

/** The state of the nearest Ebb: the time left in words, and the way to get more. */
export function useEbb(): EbbContextValue {
  const ctx = React.useContext(EbbContext);
  if (!ctx) throw new Error("useEbb must be used inside <Ebb>");
  return ctx;
}

// ---------------------------------------------------------------- the component

export type EbbProps = React.ComponentProps<"div"> & {
  /** How long the thing lasts, in ms. */
  duration: number;
  /** Called once, when the time has run out. */
  onEnd?: () => void;
  /** Called each time more time is given. */
  onExtend?: () => void;
  /** Holds the tide where it is. Pointing at the surface or focusing inside it does the same. */
  paused?: boolean;
  /** Turns a mark into words. Replace it to translate. */
  formatLeft?: (ms: number) => string;
  /** What is running out, said before the time when it is announced: "Undo". */
  label?: string;
};

/**
 * Time running out on something temporary: an undo, a session about to end, a code about to lapse. The surface
 * starts lit with a pale wash, and the wash draws back toward one side like a tide going out, with a hairline at
 * the water's edge. Pointing at it or focusing inside it holds the tide, `EbbMore` brings it all the way back in,
 * and `EbbTime` says the time left in words at a few marks only. A slow tide, not a ticking clock.
 */
function Ebb({ duration, onEnd, onExtend, paused = false, formatLeft = ebbWords, label, className, children, onPointerEnter, onPointerLeave, onFocusCapture, onBlurCapture, ref: outerRef, ...props }: EbbProps) {
  const tide = React.useRef<HTMLSpanElement>(null);
  const visible = usePageVisibility();
  const reduced = useReducedMotion();
  const opaque = useReducedTransparency();
  const announce = useAnnounce();
  const [pointed, setPointed] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const [phase, setPhase] = React.useState<EbbPhase>("ebbing");
  const [mark, setMark] = React.useState(duration);
  /** Time left, in ms, as of `readAt`. */
  const left = React.useRef(duration);
  const readAt = React.useRef<number | null>(null);
  const said = React.useRef(duration);
  const over = React.useRef(false);
  const latest = React.useRef({ onEnd, onExtend, formatLeft, label, duration });
  latest.current = { onEnd, onExtend, formatLeft, label, duration };

  const holding = paused || pointed || focused || !visible;
  const running = phase === "ebbing" && !holding;

  /** Brings `left` up to now. While the tide is held or refilling, no time passes. */
  const read = React.useCallback(() => {
    const now = Date.now();
    if (readAt.current !== null) left.current = Math.max(0, left.current - (now - readAt.current));
    readAt.current = now;
    return left.current;
  }, []);

  // Running starts the clock; holding stops it at exactly what is left.
  React.useLayoutEffect(() => {
    if (running) {
      readAt.current = Date.now();
      return () => {
        read();
        readAt.current = null;
      };
    }
  }, [running, read]);

  useInterval(
    () => {
      const ms = read();
      const next = ebbMark(ms, latest.current.duration);
      if (next !== said.current) {
        said.current = next;
        setMark(next);
        if (ms > 0) announce(`${latest.current.label ? `${latest.current.label}: ` : ""}${latest.current.formatLeft(next)}`);
      }
      // Several reads can fall due together after a long sleep. The end is told once.
      if (ms <= 0 && !over.current) {
        over.current = true;
        setPhase("ended");
        latest.current.onEnd?.();
      }
    },
    running ? EBB_READ_MS : null,
  );

  // The tide is one transition for as long as it runs: from where it stands to all the way out, in the time left.
  React.useLayoutEffect(() => {
    const el = tide.current;
    if (!el || reduced) return;
    const share = Math.min(1, Math.max(0, left.current / latest.current.duration));
    const out = (s: number) => `${-(1 - s) * 100}%`;
    if (phase === "refilling") {
      el.style.transition = `translate ${EBB_REFILL_MS}ms cubic-bezier(0.2, 0, 0, 1)`;
      el.style.translate = "0%";
      return;
    }
    if (phase === "ended") {
      el.style.transition = "none";
      el.style.translate = out(0);
      return;
    }
    if (!running) {
      // Held: stop exactly where the eye sees it, which is where the browser has it, not where the clock was last read.
      const seen = getComputedStyle(el).translate;
      el.style.transition = "none";
      el.style.translate = seen && seen !== "none" ? seen.split(" ")[0]! : out(share);
      return;
    }
    el.style.transition = "none";
    el.style.translate = out(share);
    el.getBoundingClientRect();
    el.style.transition = `translate ${Math.round(left.current)}ms linear`;
    el.style.translate = out(0);
  }, [phase, running, reduced]);

  // Under reduced motion the tide stands at each mark and steps to the next, without gliding between them.
  React.useLayoutEffect(() => {
    const el = tide.current;
    if (!el || !reduced) return;
    el.style.transition = "none";
    el.style.translate = `${-(1 - (phase === "ended" ? 0 : mark / latest.current.duration)) * 100}%`;
  }, [reduced, mark, phase]);

  // More time: the tide comes all the way back in, and only then starts to go out again.
  const extend = React.useCallback(() => {
    left.current = latest.current.duration;
    readAt.current = null;
    said.current = latest.current.duration;
    over.current = false;
    setMark(latest.current.duration);
    setPhase("refilling");
    latest.current.onExtend?.();
    announce(`${latest.current.label ? `${latest.current.label}: ` : ""}${latest.current.formatLeft(latest.current.duration)}`);
  }, [announce]);
  React.useEffect(() => {
    if (phase !== "refilling") return;
    const timer = setTimeout(() => setPhase("ebbing"), reduced ? 0 : EBB_REFILL_MS);
    return () => clearTimeout(timer);
  }, [phase, reduced]);

  const ctx = React.useMemo<EbbContextValue>(() => ({ mark, words: formatLeft(mark), ended: phase === "ended", extend }), [mark, formatLeft, phase, extend]);

  return (
    <EbbContext.Provider value={ctx}>
      <div
        ref={outerRef}
        data-slot="ebb"
        data-phase={holding && phase === "ebbing" ? "held" : phase}
        className={cn("relative isolate overflow-hidden", className)}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") setPointed(true);
          onPointerEnter?.(event);
        }}
        onPointerLeave={(event) => {
          setPointed(false);
          onPointerLeave?.(event);
        }}
        onFocusCapture={(event) => {
          // Focus a person moved here holds the tide. Focus the page placed here after a click does not: with a
          // pointer, pointing is what holds it, and a bar that took focus would otherwise never run out.
          let seen = true;
          try {
            seen = event.target.matches(":focus-visible");
          } catch {
            // No :focus-visible in this browser: every focus counts.
          }
          if (seen) setFocused(true);
          onFocusCapture?.(event);
        }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
          onBlurCapture?.(event);
        }}
        {...props}
      >
        {/* The light: a flat wash of the touch, with a line at the water's edge and two fainter ones on the ground it has left.
            It is a timer, time passing rather than an answer to a press, so the gate leaves its drain out of settle timing. */}
        <span ref={tide} aria-hidden="true" data-slot="ebb-tide" data-timer="" className="pointer-events-none absolute inset-0 -z-10">
          <span className={cn("absolute inset-0 bg-mark/9 dark:bg-mark/14", opaque && "bg-transparent dark:bg-transparent")} />
          <span className="absolute inset-y-0 right-0 w-px bg-mark/45 hc:bg-foreground forced-colors:bg-[CanvasText]" />
          {opaque ? null : (
            <>
              <span className="absolute inset-y-0 -right-1.5 w-px bg-mark/20" />
              <span className="absolute inset-y-0 -right-4 w-px bg-mark/10" />
            </>
          )}
        </span>
        {children}
      </div>
    </EbbContext.Provider>
  );
}

/** The time left, in words. It changes at a few marks only, and each change is announced once. */
function EbbTime({ className, ...props }: Omit<React.ComponentProps<"span">, "children">) {
  const { words, ended } = useEbb();
  return (
    <span data-slot="ebb-time" className={cn("text-ui text-muted-foreground tabular-nums", className)} {...props}>
      {ended ? null : words}
    </span>
  );
}

/** The way to get more time: it gives the whole duration again, as often as it is pressed. */
function EbbMore({ children = "More time", onClick, variant = "ghost", size = "sm", ...props }: ButtonProps) {
  const { extend } = useEbb();
  return (
    <Button
      data-slot="ebb-more"
      variant={variant}
      size={size}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) extend();
      }}
      {...props}
    >
      {children}
    </Button>
  );
}

export { Ebb, EbbMore, EbbTime };
