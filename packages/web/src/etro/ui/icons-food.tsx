"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the food family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The steam rises a step from the cup and fades back. */
export const CoffeeIcon = /*#__PURE__*/ createIcon({
  name: "coffee",
  motion: "nudge",
  parts: [
    { d: "M4 9H17V15A5 5 0 0 1 12 20H9A5 5 0 0 1 4 15Z" },
    { d: "M17 10.5H18.5A2.5 2.5 0 0 1 18.5 15.5H17" },
    { d: "M8 3L8 6", motion: { fx: "there", y: -1, opacity: 0.4 } },
    { d: "M12.5 3L12.5 6", motion: { fx: "there", y: -1, opacity: 0.4 } },
  ],
});

/** Every glyph of the family, by name. */
export const foodIcons = {
  coffee: CoffeeIcon,
} as const;
