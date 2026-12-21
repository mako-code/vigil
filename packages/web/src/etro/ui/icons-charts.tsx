"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the charts family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The line writes on from left to right. */
export const ChartLineIcon = /*#__PURE__*/ createIcon({
  name: "chart-line",
  motion: "draw",
  parts: [
    { d: "M3 3V19A2 2 0 0 0 5 21H21" },
    { d: "M7 15L11 10.5L14 13.5L19.5 7", motion: { fx: "draw" } },
  ],
});

/** The slice eases out a step and back. */
export const ChartPieIcon = /*#__PURE__*/ createIcon({
  name: "chart-pie",
  motion: "nudge",
  parts: [
    { d: "M11 13V4.5A8.5 8.5 0 1 0 19.5 13Z" },
    { d: "M13 11V2.5A8.5 8.5 0 0 1 21.5 11Z", motion: { fx: "there", x: 0.5, y: -0.5 } },
  ],
});

/** The line writes on, falling, and the arrow lands at its end. */
export const TrendingDownIcon = /*#__PURE__*/ createIcon({
  name: "trending-down",
  motion: "draw",
  parts: [
    { d: "M3 7L9 13L13 9L21 17", motion: { fx: "draw", order: 0 } },
    { d: "M15 17H21V11", motion: { fx: "arrive", opacity: 0, order: 2, x: -2, y: -2 } },
  ],
});

/** Every glyph of the family, by name. */
export const chartsIcons = {
  "chart-line": ChartLineIcon,
  "chart-pie": ChartPieIcon,
  "trending-down": TrendingDownIcon,
} as const;
