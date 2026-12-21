"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the science family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The liquid rises a step and settles. */
export const FlaskIcon = /*#__PURE__*/ createIcon({
  name: "flask",
  motion: "nudge",
  parts: [
    { d: "M10 3V8.5L4.5 18A2 2 0 0 0 6.2 21H17.8A2 2 0 0 0 19.5 18L14 8.5V3" },
    { d: "M8.5 3L15.5 3" },
    { d: "M7.1 13.5L16.9 13.5", motion: { fx: "there", y: -1 } },
    { d: "M12 17.5L12.01 17.5" },
  ],
});

/** The marks write on along the edge. */
export const RulerIcon = /*#__PURE__*/ createIcon({
  name: "ruler",
  motion: "draw",
  parts: [
    { d: "M4 8L20 8A2 2 0 0 1 22 10L22 14A2 2 0 0 1 20 16L4 16A2 2 0 0 1 2 14L2 10A2 2 0 0 1 4 8Z" },
    { d: "M6 8L6 11", motion: { fx: "draw", order: 0 } },
    { d: "M10 8L10 12.5", motion: { fx: "draw", order: 1 } },
    { d: "M14 8L14 11", motion: { fx: "draw", order: 2 } },
    { d: "M18 8L18 12.5", motion: { fx: "draw", order: 3 } },
  ],
});

/** The leaning book straightens a step and settles. */
export const LibraryIcon = /*#__PURE__*/ createIcon({
  name: "library",
  motion: "nudge",
  parts: [
    { d: "M4 4L6 4A1 1 0 0 1 7 5L7 20A1 1 0 0 1 6 21L4 21A1 1 0 0 1 3 20L3 5A1 1 0 0 1 4 4Z" },
    { d: "M10 4L12 4A1 1 0 0 1 13 5L13 20A1 1 0 0 1 12 21L10 21A1 1 0 0 1 9 20L9 5A1 1 0 0 1 10 4Z" },
    { d: "M15.2 5.1L19.1 4.1L21.9 20.4L18 21.4Z", motion: { fx: "there", rotate: -8, origin: [18, 21.4] } },
  ],
});

/** The notes write on across the board. */
export const WhiteboardIcon = /*#__PURE__*/ createIcon({
  name: "whiteboard",
  motion: "draw",
  parts: [
    { d: "M4 3L20 3A2 2 0 0 1 22 5L22 14A2 2 0 0 1 20 16L4 16A2 2 0 0 1 2 14L2 5A2 2 0 0 1 4 3Z" },
    { d: "M6 7.5L14 7.5", motion: { fx: "draw", order: 0 } },
    { d: "M6 11L11 11", motion: { fx: "draw", order: 1 } },
    { d: "M9 16L7.5 21" },
    { d: "M15 16L16.5 21" },
  ],
});

/** The sigma writes on, top to bottom. */
export const SigmaIcon = /*#__PURE__*/ createIcon({
  name: "sigma",
  motion: "draw",
  parts: [
    { d: "M18 6V4.5H6L12 12L6 19.5H18V18", motion: { fx: "draw" } },
  ],
});

/** The two bars part a step and close. */
export const EqualsIcon = /*#__PURE__*/ createIcon({
  name: "equals",
  motion: "nudge",
  parts: [
    { d: "M5 9L19 9", motion: { fx: "there", y: -0.75 } },
    { d: "M5 15L19 15", motion: { fx: "there", y: 0.75 } },
  ],
});

/** Every glyph of the family, by name. */
export const scienceIcons = {
  flask: FlaskIcon,
  ruler: RulerIcon,
  library: LibraryIcon,
  whiteboard: WhiteboardIcon,
  sigma: SigmaIcon,
  equals: EqualsIcon,
} as const;
