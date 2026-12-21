"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";

export type Size = { width: number; height: number };

export type UseMeasureOptions = {
  /** Which box to report. The border box is what the element visibly occupies. */
  box?: "border-box" | "content-box";
};

/**
 * The element's size from a ResizeObserver, in CSS px. Pass the returned callback as `ref`; it follows the
 * element even when it mounts later or is swapped. Reports 0 by 0 until the first measurement.
 */
export function useMeasure<T extends Element = HTMLElement>({ box = "border-box" }: UseMeasureOptions = {}): [
  ref: (node: T | null) => () => void,
  size: Size,
] {
  const [size, setSize] = React.useState<Size>({ width: 0, height: 0 });

  const ref = React.useCallback(
    (node: T | null) => {
      if (!node || typeof ResizeObserver === "undefined") return () => {};
      const vertical = getComputedStyle(node).writingMode.startsWith("vertical");
      const observer = new ResizeObserver(([entry]) => {
        if (!entry) return;
        const logical = box === "border-box" ? entry.borderBoxSize?.[0] : entry.contentBoxSize?.[0];
        // ResizeObserver reports logical sizes. Turn them back into width and height.
        const next = logical
          ? vertical
            ? { width: logical.blockSize, height: logical.inlineSize }
            : { width: logical.inlineSize, height: logical.blockSize }
          : { width: entry.contentRect.width, height: entry.contentRect.height };
        setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
      });
      observer.observe(node, { box });
      return () => observer.disconnect();
    },
    [box],
  );

  return [ref, size];
}
