"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion } from "motion/react";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { CLOCK_BEAT, useClock, useNow } from "@/etro/hooks/use-now";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";
import { springFor, useParadigm } from "@/etro/lib/motion";
import { WAIT, WAIT_THRESHOLDS, type WaitPhase } from "@/etro/lib/motion-tokens";
import { stopwatch } from "@/etro/lib/time-words";
import { cn } from "@/etro/lib/utils";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** long-wait's words in German, keyed by the English it writes. */
const i18n = defineMessages("long-wait", {
  de: {
    "Working": "Wird ausgeführt",
    "Still working": "Läuft noch",
    "Taking longer than usual": "Dauert länger als üblich",
    "Cancel": "Abbrechen",
    "{long}. You can cancel.": "{long}. Sie können abbrechen.",
    "Stages": "Phasen",
    ", done": ", erledigt",
    ", under way": ", läuft",
    "Notes on the wait": "Hinweise zur Wartezeit",
    "Next": "Weiter",
  },
});

export type { WaitPhase };
export type WaitThresholds = { still: number; long: number };

/**
 * When a wait speaks up, in ms. These are Etro's wait tokens: a wait is counted in whole breaths, so it says it is
 * still working after two breaths, and that it is taking long after three more, each of those slower than the first.
 */
export { WAIT_THRESHOLDS };

/** One breath while the work is fresh, in ms, and how fast the breath runs in each phase. Both are wait tokens. */
export const BREATH_MS: number = WAIT.breathMs;
export const BREATH_RATE: Record<WaitPhase, number> = WAIT.rate;

export function waitPhase(elapsed: number, t: WaitThresholds = WAIT_THRESHOLDS): WaitPhase {
  if (elapsed >= t.long) return "long";
  if (elapsed >= t.still) return "still";
  return "working";
}

export type LongWaitLabels = { working: string; still: string; long: string; cancel: string };
const LABELS: LongWaitLabels = {
  working: msg("Working"),
  still: msg("Still working"),
  long: msg("Taking longer than usual"),
  cancel: msg("Cancel"),
};

/** The breath's two rings, inner and outer, as scales of the outer one: gathered close on the out-breath, apart on the in-breath. */
export const WAIT_RINGS = [
  { gathered: 0.36, open: 0.54, faint: 0.85, clear: 1 },
  { gathered: 0.5, open: 1, faint: 0.5, clear: 0.42 },
] as const;
/** The share of a breath spent breathing in. */
const INHALE = 0.42;

/**
 * How long a wait has run, on the page's one clock. It starts when `active` turns true, or at `startedAt`, and holds
 * where it reached once the wait ends, so what the wait said stays on screen. Zero before it ever ran.
 */
export function useWaitElapsed(active: boolean, startedAt?: number): number {
  const clock = useClock();
  const now = useNow(CLOCK_BEAT, active);
  const [span, setSpan] = React.useState<{ start: number; end: number | null } | null>(null);
  React.useEffect(() => {
    if (!active) {
      setSpan((s) => (s && s.end === null ? { ...s, end: clock.now() } : s));
      return;
    }
    setSpan({ start: startedAt ?? clock.now(), end: null });
  }, [active, startedAt, clock]);
  if (!span) return 0;
  return Math.max(0, (span.end ?? now) - span.start);
}

/**
 * The breath of a wait: two hairline rings that gather round a mote and open again, at a rate set by the phase. It
 * never speeds up. Each phase breathes slower than the last, and the rate eases in from wherever the breath is.
 * Still under reduced motion.
 */
function Breath({ phase }: { phase: WaitPhase }) {
  const reduced = useParadigm() === "reduced";
  const svg = React.useRef<SVGSVGElement>(null);
  const loops = React.useRef<Animation[]>([]);
  const visible = usePageVisibility();
  const [inView, setInView] = React.useState(true);

  React.useEffect(() => {
    const el = svg.current;
    if (!el || reduced || typeof el.animate !== "function") return;
    const easing = "cubic-bezier(0.45, 0, 0.55, 1)";
    const all = [...el.querySelectorAll<SVGCircleElement>("[data-ring]")].map((ring, i) => {
      const r = WAIT_RINGS[i]!;
      return ring.animate(
        [
          { scale: r.gathered, opacity: r.faint, easing },
          { scale: r.open, opacity: r.clear, offset: INHALE, easing },
          { scale: r.gathered, opacity: r.faint },
        ],
        { duration: BREATH_MS, iterations: Infinity },
      );
    });
    loops.current = all;
    return () => {
      for (const a of all) {
        // Cancelling rejects the animation's `finished` promise, which is expected here and not an error.
        a.finished.catch(() => {});
        a.cancel();
      }
      loops.current = [];
    };
  }, [reduced]);

  // The rate eases in from wherever the breath is, so slowing never jumps a frame.
  React.useEffect(() => {
    for (const a of loops.current) a.updatePlaybackRate(BREATH_RATE[phase]);
  }, [phase, reduced]);

  React.useEffect(() => {
    const el = svg.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  React.useEffect(() => {
    for (const a of loops.current) {
      if (visible && inView) a.play();
      else a.pause();
    }
  }, [visible, inView, reduced]);

  return (
    <svg ref={svg} data-slot="long-wait-breath" aria-hidden="true" viewBox="-12 -12 24 24" fill="none" className="size-5 shrink-0 overflow-visible text-mark">
      {WAIT_RINGS.map((r, i) => (
        // The resting frame is the breath held in, which is also what reduced motion and the server draw.
        <circle key={i} data-ring="" r={10} stroke="currentColor" strokeWidth={1.25} vectorEffect="non-scaling-stroke" style={{ scale: r.open, opacity: r.clear }} />
      ))}
      <circle r={1.75} fill="currentColor" />
    </svg>
  );
}

export type LongWaitProps = Omit<React.ComponentProps<"div">, "children"> & {
  /** While true the wait runs and speaks up as it grows. */
  active: boolean;
  /** When the work began, if it started before this mounted. Defaults to the moment `active` turned true. */
  startedAt?: number;
  thresholds?: Partial<WaitThresholds>;
  labels?: Partial<LongWaitLabels>;
  /** Shows a Cancel button once the wait is long. */
  onCancel?: () => void;
};

/**
 * A wait whose breath slows as it grows. Rings gather round a mote and open again beside the word "Working"; after
 * two breaths the breath slows and the words become "Still working" with the seconds so far; after three more it
 * slows again and they become "Taking longer than usual", with a way out. It never hurries. When each phase begins
 * comes from Etro's wait tokens, which count a wait in whole breaths. Each new phase is announced once; the seconds
 * are not. The time is read from the page's one clock, which stops in a hidden tab and catches up on return.
 */
function LongWait({ active, startedAt, thresholds, labels, onCancel, className, ...props }: LongWaitProps) {
  const tr = useEtroMessages(i18n);
  const l = { ...LABELS, ...labels };
  const t = { ...WAIT_THRESHOLDS, ...thresholds };
  const elapsed = useWaitElapsed(active, startedAt);
  const announce = useAnnounce();
  const phase = waitPhase(elapsed, t);
  const seconds = Math.floor(elapsed / 1000);

  const spoken = React.useRef<WaitPhase | null>(null);
  React.useEffect(() => {
    if (!active) {
      spoken.current = null;
      return;
    }
    if (spoken.current === phase) return;
    spoken.current = phase;
    announce(phase === "long" && onCancel ? tr("{long}. You can cancel.", { long: l.long }) : l[phase]);
  }, [active, phase, announce, l, onCancel]);

  if (!active) return null;

  return (
    <div data-slot="long-wait" data-phase={phase} aria-busy="true" className={cn("inline-flex min-h-8 items-center gap-2 text-ui", className)} {...props}>
      <Breath phase={phase} />
      <span key={phase} className="text-foreground animate-materialize">
        {l[phase]}
        {phase === "still" ? <span className="text-muted-foreground tabular-nums"> · {seconds} s</span> : null}
      </span>
      {phase === "long" && onCancel ? (
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-7 items-center rounded-md px-2 text-ui font-medium text-foreground underline decoration-border underline-offset-4 outline-none animate-materialize hover:decoration-foreground focus-visible:focus-ring pressable"
        >
          {l.cancel}
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- the wait's own notes

/** A note the wait writes once it has run `at` ms. `text` may read the time gone, such as how many pages are done. */
export type LongWaitNote = {
  at: number;
  text: string | ((elapsed: number) => string);
  /** A way out this note offers, such as "Email me instead". */
  offer?: string;
};

/** The notes written by `elapsed`, in the order they were written. */
export function notesBy<T extends { at: number }>(notes: readonly T[], elapsed: number): T[] {
  return notes.filter((n) => n.at <= elapsed).sort((a, b) => a.at - b.at);
}

export type LongWaitNotesProps = Omit<React.ComponentProps<"div">, "children"> & {
  /** While true the wait runs and writes its notes. Once false the notes stay as they were. */
  active: boolean;
  startedAt?: number;
  notes: LongWaitNote[];
  /** The stages of the work, such as Collect, Render, Bundle and Ready. */
  stages?: string[];
  /** The stage under way, from 0. Past stages are solid, it is teal, and what is ahead is dashed. */
  stage?: number;
  /** What comes next, written ahead in the muted ink beside a dashed mark. */
  next?: React.ReactNode;
  /** Called when the person takes a note's offer. */
  onOffer?: (note: LongWaitNote) => void;
  /** Offers already taken, by their words, so they are not offered again. */
  taken?: string[];
};

/**
 * LongWaitNotes. A wait that writes its own notes. Each note arrives when the wait reaches it, stamped with the time
 * gone, and the one before it settles from now into the past. The next step waits ahead, dashed. Past the usual time a
 * note can offer a way out, such as an email when the work is done.
 */
function LongWaitNotes({ active, startedAt, notes, stages, stage = 0, next, onOffer, taken = [], className, ...props }: LongWaitNotesProps) {
  const t = useEtroMessages(i18n);
  const elapsed = useWaitElapsed(active, startedAt);
  const paradigm = useParadigm();
  const reduced = paradigm === "reduced";
  const written = notesBy(notes, elapsed);
  const textOf = (n: LongWaitNote) => (typeof n.text === "function" ? n.text(elapsed) : n.text);
  const latest = written.at(-1);
  // Each note is said once, as it is written. Its words may change after, such as a count of pages done; they are not.
  const announce = useAnnounce();
  const said = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!active || !latest || said.current === latest.at) return;
    said.current = latest.at;
    announce(textOf(latest));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, latest?.at]);
  return (
    <div data-slot="long-wait-notes" aria-busy={active || undefined} className={cn("grid gap-4", className)} {...props}>
      {stages?.length ? (
        <ol aria-label={t("Stages")} className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>
          {stages.map((label, i) => {
            const mark = i < stage ? "past" : i === stage && active ? "now" : i === stage ? "past" : "ahead";
            return (
              <li key={label} data-mark={mark} className="grid min-w-0 gap-1.5 text-muted-foreground data-[mark=now]:text-foreground data-[mark=past]:text-foreground">
                <span
                  aria-hidden="true"
                  className={cn(
                    "block h-0.5 rounded-full",
                    mark === "past" && "bg-foreground",
                    mark === "now" && "bg-signal",
                    mark === "ahead" && "h-0 border-t border-dashed border-border-strong hc:border-foreground",
                  )}
                />
                <span className="truncate text-ui">{label}</span>
                <span className="sr-only">{mark === "past" ? t(", done") : mark === "now" ? t(", under way") : ""}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
      <ol aria-label={t("Notes on the wait")} className="grid gap-3">
        {written.map((n) => {
          const now = active && n === latest;
          return (
            <motion.li
              key={n.at}
              data-mark={now ? "now" : "past"}
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ default: reduced ? { duration: 0.12 } : springFor(paradigm, "present"), opacity: { duration: reduced ? 0.12 : 0.18 } }}
              className="grid grid-cols-[auto_2.75rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1"
            >
              <span aria-hidden="true" className={cn("size-1.5 translate-y-[-1px] rounded-full transition-colors duration-(--etro-dur-fade)", now ? "bg-signal" : "bg-foreground")} />
              <span className="text-meta tabular-nums text-muted-foreground">{stopwatch(n.at)}</span>
              <span className="text-ui">{textOf(n)}</span>
              {n.offer && active && !taken.includes(n.offer) ? (
                <button
                  type="button"
                  onClick={() => onOffer?.(n)}
                  className="col-start-3 h-6 justify-self-start rounded-sm text-ui font-medium text-mark underline-offset-4 outline-none hover:underline focus-visible:focus-ring pressable"
                >
                  {n.offer}
                </button>
              ) : null}
            </motion.li>
          );
        })}
        {active && next ? (
          <li data-mark="ahead" className="grid grid-cols-[auto_2.75rem_minmax(0,1fr)] items-baseline gap-x-3">
            <span aria-hidden="true" className="size-1.5 rounded-full border border-dashed border-border-strong hc:border-foreground" />
            <span className="text-meta text-muted-foreground">{t("Next")}</span>
            <span className="text-ui text-muted-foreground">{next}</span>
          </li>
        ) : null}
      </ol>
    </div>
  );
}

export { LongWait, LongWaitNotes };
