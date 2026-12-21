"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the health family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The pulse writes on across the heart. */
export const HeartPulseIcon = /*#__PURE__*/ createIcon({
  name: "heart-pulse",
  motion: "draw",
  parts: [
    { d: "M12 20.5L4.6 11.95A4.5 4.5 0 1 1 12 6.94A4.5 4.5 0 1 1 19.4 11.95Z", solid: false },
    { d: "M2.5 12.5H8L10 9.5L13 15.5L15 12.5H21.5", motion: { fx: "draw" } },
  ],
});

/** The halves part a step and close. */
export const BrainIcon = /*#__PURE__*/ createIcon({
  name: "brain",
  motion: "nudge",
  parts: [
    { d: "M12 4.5A3 3 0 0 0 7 5.5A3 3 0 0 0 4 9A3.5 3.5 0 0 0 4.5 15A3 3 0 0 0 8 19A3 3 0 0 0 12 19.5", motion: { fx: "there", x: -0.5 } },
    { d: "M12 4.5L12 19.5" },
    { d: "M12 4.5A3 3 0 0 1 17 5.5A3 3 0 0 1 20 9A3.5 3.5 0 0 1 19.5 15A3 3 0 0 1 16 19A3 3 0 0 1 12 19.5", motion: { fx: "there", x: 0.5 } },
  ],
});

/** Every glyph of the family, by name. */
export const healthIcons = {
  "heart-pulse": HeartPulseIcon,
  brain: BrainIcon,
} as const;
