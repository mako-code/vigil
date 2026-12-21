"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/etro/lib/utils";
import { useParadigm } from "@/etro/lib/motion";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";
import { BREATH_RATE, WAIT_THRESHOLDS, waitPhase, type WaitPhase } from "@/etro/ui/long-wait";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** spinner's words in German, keyed by the English it writes. */
const i18n = defineMessages("spinner", {
  de: {
    "Loading": "Wird geladen",
  },
});

// Work in progress is the current step, so the thread is the lavender mark, drawn at the line and indicator weights.
const spinnerVariants = cva("relative inline-grid shrink-0 place-items-center text-mark", {
  variants: {
    size: {
      sm: "size-4 [--spinner-thickness:1.5px]",
      default: "size-5 [--spinner-thickness:1.5px]",
      lg: "size-8 [--spinner-thickness:2px]",
      xl: "size-12 [--spinner-thickness:2px]",
    },
  },
  defaultVariants: { size: "default" },
});

/** A ring of the element's own size, `--spinner-thickness` wide. */
const ringMask: React.CSSProperties = {
  WebkitMask:
    "radial-gradient(farthest-side, transparent calc(100% - var(--spinner-thickness)), #000 calc(100% - var(--spinner-thickness) + 0.5px))",
  mask: "radial-gradient(farthest-side, transparent calc(100% - var(--spinner-thickness)), #000 calc(100% - var(--spinner-thickness) + 0.5px))",
};

/** How long the spinner has been turning, as the phase of a wait. It is re-read only when a phase begins. */
function useWaitPhase(): WaitPhase {
  const [phase, setPhase] = React.useState<WaitPhase>("working");
  React.useEffect(() => {
    const start = performance.now();
    const timers = [WAIT_THRESHOLDS.still, WAIT_THRESHOLDS.long].map((ms) =>
      setTimeout(() => setPhase(waitPhase(performance.now() - start)), ms),
    );
    return () => timers.forEach(clearTimeout);
  }, []);
  return phase;
}

/**
 * Plays the turn on the compositor. The longer the wait, the slower it turns, like a long wait's breath: patience,
 * not panic. It pauses offscreen, in hidden tabs and when asked. Under reduced motion it holds still: a loader holds
 * as a steady line, so nothing moves on its own.
 */
function useSpin(ref: React.RefObject<HTMLElement | null>, reduced: boolean, paused: boolean) {
  const visible = usePageVisibility();
  const [inView, setInView] = React.useState(true);
  const animation = React.useRef<Animation | null>(null);
  const phase = useWaitPhase();

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== "function" || reduced) return;
    const a = el.animate([{ transform: "rotate(0turn)" }, { transform: "rotate(1turn)" }], {
      duration: 1100,
      iterations: Infinity,
    });
    animation.current = a;
    return () => {
      a.cancel();
      animation.current = null;
    };
  }, [ref, reduced]);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);

  // The rate eases in from wherever the thread is, so slowing never jumps a frame.
  React.useEffect(() => {
    animation.current?.updatePlaybackRate(BREATH_RATE[phase]);
  }, [phase, reduced]);

  React.useEffect(() => {
    const a = animation.current;
    if (!a) return;
    if (visible && inView && !paused) a.play();
    else a.pause();
  }, [visible, inView, reduced, paused]);
}

export type SpinnerProps = Omit<React.ComponentProps<"span">, "children"> &
  VariantProps<typeof spinnerVariants> & {
    /** Read by screen readers. Pass null when a surrounding element already says what is loading. */
    label?: string | null;
    /** Holds the thread still where it is, for work that is waiting on someone. */
    paused?: boolean;
  };

/**
 * An airy loader: a fine thread that fades along its tail and turns around a faint ring, slowing as the wait grows
 * long. Under reduced motion it holds still, as every loader does; its label still says it is busy.
 */
function Spinner({ className, size, label: labelProp, paused = false, ...props }: SpinnerProps) {
  const t = useEtroMessages(i18n);
  const label = labelProp === undefined ? t("Loading") : labelProp;
  const reduced = useParadigm() === "reduced";
  const arc = React.useRef<HTMLSpanElement>(null);
  useSpin(arc, reduced, paused);

  return (
    <span
      data-slot="spinner"
      data-paused={paused || undefined}
      role={label ? "status" : undefined}
      aria-hidden={label ? undefined : true}
      className={cn(spinnerVariants({ size }), className)}
      {...props}
    >
      <span aria-hidden="true" className="absolute inset-0 rounded-full bg-current opacity-20" style={ringMask} />
      <span ref={arc} aria-hidden="true" className="absolute inset-0">
        <span
          className="absolute inset-0 rounded-full"
          style={{
            ...ringMask,
            background: "conic-gradient(from 0deg, transparent 0turn, currentColor 0.75turn, transparent 0.75turn)",
          }}
        />
        {/* The rounded head of the thread, where the gradient ends at nine o'clock. */}
        <span className="absolute top-1/2 left-0 size-(--spinner-thickness) -translate-y-1/2 rounded-full bg-current" />
      </span>
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}

export { Spinner, spinnerVariants };
