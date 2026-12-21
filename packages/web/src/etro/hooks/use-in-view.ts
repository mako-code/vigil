"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";

export type UseInViewOptions = {
  /** Stop watching after the element first comes into view. */
  once?: boolean;
  /** How much of the element must be visible: any of it, all of it, or a fraction from 0 to 1. */
  amount?: "some" | "all" | number;
  /** Grows or shrinks the root's box, in CSS margin syntax, such as "-20% 0px". */
  margin?: string;
  /** Scroll container to watch within. Defaults to the viewport. */
  root?: React.RefObject<Element | null>;
  /** Value before the first observation, and on the server. */
  initial?: boolean;
};

/**
 * True while the element is in view, from an IntersectionObserver. With `once` it stays true after the first
 * sighting and stops observing. An element taller than its root never counts as fully in view with "all".
 */
export function useInView(
  ref: React.RefObject<Element | null>,
  { once = false, amount = "some", margin, root, initial = false }: UseInViewOptions = {},
): boolean {
  const [inView, setInView] = React.useState(initial);
  const threshold = amount === "all" ? 1 : amount === "some" ? 0 : Math.min(1, Math.max(0, amount));
  const done = once && inView;

  React.useEffect(() => {
    const el = ref.current;
    if (!el || done) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        // The callback also fires on the threshold-0 crossing, so check the ratio, not only isIntersecting.
        const visible = entry.isIntersecting && entry.intersectionRatio >= threshold - 0.001;
        setInView(visible);
        if (visible && once) observer.disconnect();
      },
      { root: root?.current ?? null, rootMargin: margin, threshold },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, root, margin, threshold, once, done]);

  return inView;
}
