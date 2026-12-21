"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { useParadigm } from "@/etro/lib/motion";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";

/** The one drift of light across a placeholder, in ms. It passes once and then the placeholder holds still. */
export const SHIMMER_MS = 2200;

/**
 * Runs the shimmer once on the compositor when the placeholder appears: a single pass that says the content is on
 * its way, then stillness, so a slow load never becomes motion that needs a pause control. Placeholders that mount
 * together drift together. It waits while offscreen or in a hidden tab, and never runs under reduced motion.
 */
function useShimmer(ref: React.RefObject<HTMLElement | null>, active: boolean) {
  const visible = usePageVisibility();
  const [inView, setInView] = React.useState(true);
  const animation = React.useRef<Animation | null>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || !active || typeof el.animate !== "function") return;
    const a = el.animate([{ transform: "translateX(-100%)" }, { transform: "translateX(100%)" }], {
      duration: SHIMMER_MS,
      easing: "cubic-bezier(0.45, 0, 0.55, 1)",
    });
    // Leaving mid-pass cancels the shimmer, which rejects its finished promise with an AbortError. That is how a
    // pass is meant to end early, not a failure, so it is handled here.
    a.finished.catch(() => {});
    animation.current = a;
    return () => {
      a.cancel();
      animation.current = null;
    };
  }, [ref, active]);

  React.useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el || !active || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true));
    io.observe(el);
    return () => io.disconnect();
  }, [ref, active]);

  React.useEffect(() => {
    const a = animation.current;
    if (!a || a.playState === "finished") return;
    if (visible && inView) a.play();
    else a.pause();
  }, [visible, inView, active]);
}

function Shimmer() {
  const reduced = useParadigm() === "reduced";
  const band = React.useRef<HTMLSpanElement>(null);
  useShimmer(band, !reduced);
  if (reduced) return null;
  return (
    <span
      ref={band}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 -translate-x-full",
        "bg-linear-to-r from-transparent via-[color-mix(in_oklab,var(--background)_70%,transparent)] to-transparent",
        "dark:via-[color-mix(in_oklab,var(--foreground)_6%,transparent)]",
      )}
    />
  );
}

const surface = "relative isolate overflow-hidden rounded-md bg-[color-mix(in_oklab,var(--foreground)_7%,transparent)]";

/**
 * When loading ends, a placeholder thins toward the baseline of what it stood for and fades, while the real content
 * sharpens in the same place, so loading ends without anything changing position. The drift has already stopped.
 */
const leave = (loading: boolean) =>
  cn(
    "origin-bottom transition-[scale,opacity] duration-(--etro-dur-reveal) ease-reveal reduced:transition-opacity reduced:duration-100",
    !loading && "pointer-events-none scale-y-[0.12] opacity-0 reduced:scale-y-100",
  );
const arrive = (loading: boolean) =>
  cn("transition-opacity duration-(--etro-dur-reveal) ease-out reduced:duration-100", loading && "opacity-0");

export type SkeletonProps = React.ComponentProps<"div"> & {
  /**
   * Wrap stand-in content to make the skeleton take exactly the space the real content will. While true,
   * the children keep their box but are hidden and inert behind the placeholder; when false they show as they are.
   */
  loading?: boolean;
};

/**
 * A placeholder that holds the space of content still loading, with one slow drift of light across it.
 * Give it a size with classes, or wrap stand-in content so its box matches the final layout exactly.
 */
function Skeleton({ className, loading = true, children, ...props }: SkeletonProps) {
  if (children === undefined) {
    return (
      <div data-slot="skeleton" aria-hidden="true" className={cn(surface, className)} {...props}>
        <Shimmer />
      </div>
    );
  }
  return (
    <div data-slot="skeleton" data-loading={loading || undefined} className={cn("relative rounded-md", className)} {...props}>
      <div aria-hidden={loading || undefined} inert={loading || undefined} className={arrive(loading)}>
        {children}
      </div>
      <div aria-hidden="true" data-slot="skeleton-placeholder" className={cn(surface, "absolute inset-0 rounded-[inherit]", leave(loading))}>
        {loading ? <Shimmer /> : null}
      </div>
    </div>
  );
}

type SkeletonTextProps = React.ComponentProps<"div"> & {
  /** Number of lines. */
  lines?: number;
  /** Width of the last line, as a CSS length. */
  lastLineWidth?: string;
  /**
   * With children: the real text, laid out under the lines while loading. When it turns false, each line thins
   * toward its own baseline as the words sharpen in its place.
   */
  loading?: boolean;
};

/**
 * Lines of placeholder text. Each line is one line-height tall in the surrounding font, so swapping in the
 * real text with the same classes keeps every line where it was. Wrap the real text to hand each line over to it.
 */
function SkeletonText({ className, lines = 3, lastLineWidth = "62%", loading = true, children, ...props }: SkeletonTextProps) {
  const bars = Array.from({ length: lines }, (_, i) => (
    <div key={i} className="flex h-[1lh] items-center">
      <div
        data-slot="skeleton-line"
        className={cn(surface, "h-[0.72em] w-full rounded-sm", children !== undefined && leave(loading))}
        style={i === lines - 1 && lines > 1 ? { width: lastLineWidth } : undefined}
      >
        {loading ? <Shimmer /> : null}
      </div>
    </div>
  ));
  if (children === undefined) {
    return (
      <div data-slot="skeleton-text" aria-hidden="true" className={cn("grid", className)} {...props}>
        {bars}
      </div>
    );
  }
  return (
    <div data-slot="skeleton-text" data-loading={loading || undefined} className={cn("relative", className)} {...props}>
      <div aria-hidden={loading || undefined} inert={loading || undefined} className={arrive(loading)}>
        {children}
      </div>
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 grid">
        {bars}
      </div>
    </div>
  );
}

export { Skeleton, SkeletonText };
