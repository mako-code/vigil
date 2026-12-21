"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Progress as BaseProgress } from "@base-ui/react/progress";
import { motion } from "motion/react";
import { cn } from "@/etro/lib/utils";
import { useParadigm, useSpring } from "@/etro/lib/motion";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";

/** The filled fraction, 0 to 1, or null while indeterminate. Out-of-range values clamp. */
export function progressFraction(value: number | null | undefined, min = 0, max = 100): number | null {
  if (value == null || !Number.isFinite(value) || max <= min) return null;
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

/**
 * Plays a Web Animation while `active`, and pauses it while the element is offscreen or the tab is hidden.
 * The animation runs on the compositor, so it costs no JavaScript per frame.
 */
function useLoop(ref: React.RefObject<HTMLElement | null>, active: boolean, make: (el: HTMLElement) => Animation) {
  const visible = usePageVisibility();
  const [inView, setInView] = React.useState(true);
  const animation = React.useRef<Animation | null>(null);
  const factory = React.useRef(make);
  React.useEffect(() => {
    factory.current = make;
  });

  React.useEffect(() => {
    const el = ref.current;
    if (!el || !active || typeof el.animate !== "function") return;
    const a = factory.current(el);
    animation.current = a;
    return () => {
      a.cancel();
      animation.current = null;
    };
  }, [ref, active]);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || !active || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true));
    io.observe(el);
    return () => io.disconnect();
  }, [ref, active]);

  React.useEffect(() => {
    const a = animation.current;
    if (!a) return;
    if (visible && inView) a.play();
    else a.pause();
  }, [visible, inView, active]);
}

export type ProgressProps = Omit<BaseProgress.Root.Props, "value"> & {
  /** The current value, or null while the amount of work is unknown. */
  value: number | null;
  /** Classes for the track. */
  trackClassName?: string;
};

/** Where a band sits on its track, as fractions of the track: its left edge and its length. */
export function bandOnTrack(band: DOMRect, track: DOMRect, rtl: boolean) {
  const width = Math.max(track.width, 1);
  const start = rtl ? track.right - band.right : band.left - track.left;
  return { x: start / width, scale: band.width / width };
}

/**
 * A progress line whose fill glides to each new value on the track spring. While the amount of work is
 * unknown, a short run of the line travels along the track; under reduced motion that run holds still. When a
 * first real value arrives, that run anchors its left end to the start and becomes the fill, so waiting turns
 * into measuring. The track is a 2px line, and the fill is the same line in the touch.
 */
function Progress({ className, trackClassName, children, value, min = 0, max = 100, ...props }: ProgressProps) {
  const paradigm = useParadigm();
  const reduced = paradigm === "reduced";
  const transition = useSpring("track");
  const fraction = progressFraction(value, min, max);
  const indeterminate = fraction === null;

  const band = React.useRef<HTMLDivElement>(null);
  useLoop(band, indeterminate && !reduced, (el) =>
    el.animate([{ transform: "translateX(-100%)" }, { transform: "translateX(250%)" }], {
      duration: 2400,
      iterations: Infinity,
      easing: "cubic-bezier(0.45, 0, 0.55, 1)",
    }),
  );

  // Where the travelling run was when the first value arrived, read before the run gives way to the fill.
  const was = React.useRef(fraction);
  const handover = React.useRef<{ x: number; scale: number } | null>(null);
  if (was.current === null && fraction !== null && band.current?.parentElement && !reduced) {
    const track = band.current.parentElement;
    handover.current = bandOnTrack(band.current.getBoundingClientRect(), track.getBoundingClientRect(), getComputedStyle(track).direction === "rtl");
  }
  was.current = fraction;
  const from = handover.current;

  return (
    <BaseProgress.Root
      data-slot="progress"
      value={value}
      min={min}
      max={max}
      aria-busy={indeterminate || undefined}
      className={cn("group/progress grid w-full gap-2 text-ui", className)}
      {...props}
    >
      {children}
      <BaseProgress.Track
        data-slot="progress-track"
        className={cn(
          "relative h-0.5 w-full overflow-hidden rounded-full bg-input/50 rtl:-scale-x-100",
          trackClassName,
        )}
      >
        {indeterminate ? (
          reduced ? (
            <div
              data-slot="progress-indicator"
              className="absolute inset-y-0 left-1/3 w-1/3 rounded-full bg-mark"
            />
          ) : (
            <div
              ref={band}
              data-slot="progress-indicator"
              className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-mark"
            />
          )
        ) : (
          <motion.div
            data-slot="progress-indicator"
            initial={from ? { x: `${from.x * 100}%`, scaleX: from.scale } : false}
            animate={{ x: "0%", scaleX: fraction }}
            transition={transition}
            onAnimationComplete={() => {
              handover.current = null;
            }}
            className="absolute inset-0 origin-left rounded-full bg-mark"
          />
        )}
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

function ProgressLabel({ className, ...props }: BaseProgress.Label.Props) {
  return (
    <BaseProgress.Label
      data-slot="progress-label"
      className={cn("text-ui font-medium text-foreground", className)}
      {...props}
    />
  );
}

function ProgressValue({ className, ...props }: BaseProgress.Value.Props) {
  return (
    <BaseProgress.Value
      data-slot="progress-value"
      className={cn("text-ui text-muted-foreground tabular-nums", className)}
      {...props}
    />
  );
}

/** A row above the track for the label and the value. */
function ProgressHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="progress-header"
      className={cn("flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1", className)}
      {...props}
    />
  );
}

export { Progress, ProgressHeader, ProgressLabel, ProgressValue };
