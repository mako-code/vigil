"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the accessibility family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The square lifts while it is held on. */
export const SquareIcon = /*#__PURE__*/ createIcon({
  name: "square",
  motion: "lift",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z", motion: { fx: "hold", y: -1 } },
  ],
});

/** The diamond turns a step and settles. */
export const DiamondIcon = /*#__PURE__*/ createIcon({
  name: "diamond",
  motion: "nudge",
  parts: [
    { d: "M12 2.5L21.5 12L12 21.5L2.5 12Z", motion: { fx: "there", rotate: 15, origin: [12, 12] } },
  ],
});

/** The hexagon turns a step and settles. */
export const HexagonIcon = /*#__PURE__*/ createIcon({
  name: "hexagon",
  motion: "nudge",
  parts: [
    { d: "M2 12L7 3.34H17L22 12L17 20.66H7Z", motion: { fx: "there", rotate: 15, origin: [12, 12] } },
  ],
});

/** The top lifts while it is held on. */
export const CylinderIcon = /*#__PURE__*/ createIcon({
  name: "cylinder",
  motion: "lift",
  parts: [
    { d: "M4 6A8 3 0 1 1 20 6A8 3 0 1 1 4 6Z", motion: { fx: "hold", y: -1 } },
    { d: "M4 6L4 18" },
    { d: "M20 6L20 18" },
    { d: "M4 18A8 3 0 0 0 20 18" },
  ],
});

/** Every glyph of the family, by name. */
export const accessibilityIcons = {
  square: SquareIcon,
  diamond: DiamondIcon,
  hexagon: HexagonIcon,
  cylinder: CylinderIcon,
} as const;
