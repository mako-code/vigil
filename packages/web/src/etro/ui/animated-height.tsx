"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, motion, useMotionValue, type AnimationPlaybackControls } from "motion/react";
import { useParadigm, useSpring, type SpringName } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";

export type AnimatedHeightProps = React.HTMLAttributes<HTMLDivElement> & {
  /** Height transition. Defaults to `settle`. */
  spring?: SpringName;
  /** Called after the height animation finishes. */
  onHeightSettled?: () => void;
  /** Measure a page swap before a floating panel repositions. */
  measureKey?: React.Key;
};

export type HeightChange = "ignore" | "jump" | "animate";

/** Snap to a new width. Animate height changes at the same width. */
export function classifyChange(prev: { w: number; h: number } | null, next: { w: number; h: number }, still: boolean): HeightChange {
  if (!prev) return "ignore";
  if (still || Math.abs(prev.w - next.w) > 0.5) return "jump";
  if (Math.abs(prev.h - next.h) < 0.5) return "ignore";
  return "animate";
}

/** Follows content height on a spring and returns to auto after settling. */
function AnimatedHeight({ spring = "settle", onHeightSettled, measureKey, className, style, children, ...props }: AnimatedHeightProps) {
  const outer = React.useRef<HTMLDivElement>(null);
  const inner = React.useRef<HTMLDivElement>(null);
  const measure = React.useRef<(() => void) | null>(null);
  const height = useMotionValue<number | "auto">("auto");
  const transition = useSpring(spring);
  const still = useParadigm() === "reduced";
  const live = React.useRef({ transition, still, onHeightSettled });
  React.useLayoutEffect(() => {
    live.current = { transition, still, onHeightSettled };
  });

  React.useLayoutEffect(() => {
    const el = inner.current;
    const box = outer.current;
    if (!el || !box) return;
    let last: { w: number; h: number } | null = null;
    let controls: AnimationPlaybackControls | null = null;
    const settle = () => {
      controls = null;
      height.jump("auto");
      box.style.height = "";
      box.style.clipPath = "";
    };
    const update = (next: { w: number; h: number }) => {
      const prev = last;
      last = next;
      const change = classifyChange(prev, next, live.current.still);
      if (change === "ignore") return;
      controls?.stop();
      if (change === "jump") return settle();
      const current = height.get();
      const from = typeof current === "number" ? current : prev!.h;
      // Hold the previous height before paint so the content cannot flash at full size.
      box.style.height = `${from}px`;
      box.style.clipPath = "inset(0 -100vmax)";
      height.jump(from);
      controls = animate(height, next.h, {
        ...live.current.transition,
        // Release the clip once the last half pixel is imperceptible.
        restDelta: 0.5,
        restSpeed: 20,
        onComplete: () => {
          settle();
          live.current.onHeightSettled?.();
        },
      });
    };
    // Avoid reporting two heights to the positioner during one frame.
    measure.current = () => {
      const style = getComputedStyle(el);
      const w = parseFloat(style.width);
      const h = parseFloat(style.height);
      if (Number.isFinite(w) && Number.isFinite(h)) update({ w, h });
    };
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const size = entry.borderBoxSize?.[0];
      update({ w: size?.inlineSize ?? el.offsetWidth, h: size?.blockSize ?? el.offsetHeight });
    });
    ro.observe(el);
    return () => {
      measure.current = null;
      ro.disconnect();
      controls?.stop();
    };
  }, [height]);

  React.useLayoutEffect(() => {
    if (measureKey !== undefined) measure.current?.();
  }, [measureKey]);

  return (
    <motion.div ref={outer} data-slot="animated-height" style={{ height, ...style }} className={cn(className)} {...(props as React.ComponentProps<typeof motion.div>)}>
      {/* flow-root keeps children's margins inside, so the measured height is the real height. */}
      <div ref={inner} className="flow-root">
        {children}
      </div>
    </motion.div>
  );
}

export { AnimatedHeight };
