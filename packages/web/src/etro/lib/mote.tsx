"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";

/** One breath of a mark that waits on the system, in ms. */
export const BREATH_MS = 2400;

/** The mote's breath: it starts and ends on its resting pose, so the loop begins and is handed back without a step. */
export const MOTE_BREATH: Keyframe[] = [{ scale: 1 }, { scale: 0.6 }, { scale: 1 }];

const kebab = (property: string) => property.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The CSS properties a set of keyframes animates. */
export function breathProperties(keyframes: Keyframe[]): string[] {
  const skip = new Set(["offset", "easing", "composite"]);
  return [...new Set(keyframes.flatMap((k) => Object.keys(k)))].filter((p) => !skip.has(p)).map(kebab);
}

/**
 * Stops a breath where it is. The pose it had reached is written to the element for one frame and then handed
 * back to the stylesheet, so the element's own transition carries it to rest. Nothing jumps home.
 */
function handBack(el: Element, animation: Animation, properties: string[]) {
  animation.finished.catch(() => {});
  try {
    animation.commitStyles();
  } catch {
    // The element is no longer rendered, so there is no pose to hand over.
  }
  animation.cancel();
  const style = (el as HTMLElement).style;
  if (!style) return;
  requestAnimationFrame(() => {
    for (const property of properties) style.removeProperty(property);
  });
}

export type BreathOptions = {
  /** Breathe while this is true: the system is at work. */
  active: boolean;
  /** One breath, in ms. */
  duration?: number;
};

/**
 * The one loop every mark of the system at work shares: a slow breath on the element while `active`. It holds
 * still under reduced motion, in a hidden tab and offscreen, and it runs only for as long as the work does, so
 * nothing moves at rest. Give it keyframes that start and end on the element's resting pose.
 */
export function useBreath<E extends Element>(ref: React.RefObject<E | null>, keyframes: Keyframe[], { active, duration = BREATH_MS }: BreathOptions): void {
  const reduced = useParadigm() === "reduced";
  const visible = usePageVisibility();
  const [inView, setInView] = React.useState(true);
  const frames = React.useRef(keyframes);
  frames.current = keyframes;

  React.useEffect(() => {
    const el = ref.current;
    if (!active || !el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => entry && setInView(entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, ref]);

  const run = active && visible && inView && !reduced;
  React.useEffect(() => {
    const el = ref.current;
    if (!run || !el || typeof el.animate !== "function") return;
    const animation = el.animate(frames.current, { duration, iterations: Infinity, easing: "ease-in-out" });
    const properties = breathProperties(frames.current);
    return () => handBack(el, animation, properties);
  }, [run, duration, ref]);
}

const TONES = {
  /** What you chose. */
  mark: "bg-mark",
  /** The system at work. */
  signal: "bg-signal",
  success: "bg-success",
  warning: "bg-warning",
  info: "bg-info",
  destructive: "bg-destructive",
  quiet: "bg-muted-foreground",
} as const;

export type MoteTone = keyof typeof TONES;

export type MoteProps = Omit<React.ComponentProps<"span">, "children"> & {
  /** Lavender is what you chose, teal is the system at work. The status tones stand beside words (look K3). */
  tone?: MoteTone;
  /** Breathes while the system works. Still under reduced motion. */
  breathing?: boolean;
};

/**
 * The mote: the small round mark Etro's controls share. In lavender it is what you chose, in teal it is the system
 * at work, and while that work runs it breathes. It is a mark beside words, never the only sign of a state, so it
 * is hidden from assistive technology.
 *
 * The outer box is what you size, place and move through `className`. The breath runs on the dot inside it, and
 * the box is marked busy for as long as the breath runs: it is the one part of the page still at work.
 */
function Mote({ tone = "mark", breathing = false, className, ref, ...props }: MoteProps) {
  const dot = React.useRef<HTMLSpanElement>(null);
  useBreath(dot, MOTE_BREATH, { active: breathing });
  return (
    <span
      ref={ref}
      aria-hidden="true"
      aria-busy={breathing || undefined}
      data-slot="mote"
      data-tone={tone}
      data-breathing={breathing || undefined}
      className={cn("inline-grid size-1.5 shrink-0", className)}
      {...props}
    >
      <span
        ref={dot}
        className={cn(
          "size-full rounded-full",
          TONES[tone],
          "[transition:scale_var(--etro-dur-toggle)_var(--etro-spring-toggle),background-color_var(--etro-dur-fast)_ease-out] reduced:transition-none!",
        )}
      />
    </span>
  );
}

export { Mote };
