"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the places family. Add the item again to update it.
import { defineForms } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: open (door-open), closed (door). */
export const door = /*#__PURE__*/ defineForms("door", {
  open: ["M4 21V4A1 1 0 0 1 5 3H19A1 1 0 0 1 20 4V21", "M2 21L22 21", "M7 21V6L13 8V19.5", "M10.5 14L10.51 14"],
  closed: ["M4 21V4A1 1 0 0 1 5 3H19A1 1 0 0 1 20 4V21", "M2 21L22 21", "M7 21V7A1 1 0 0 1 8 6H16A1 1 0 0 1 17 7V21", "M14.5 13.5L14.51 13.5"],
});

// ---------------------------------------------------------------- glyphs

/** It lifts while it is held on. */
export const BuildingIcon = /*#__PURE__*/ createIcon({
  name: "building",
  motion: "lift",
  parts: [
    { d: "M5 21V5A2 2 0 0 1 7 3H17A2 2 0 0 1 19 5V21" },
    { d: "M3 21L21 21" },
    { d: "M8.5 7L8.51 7" },
    { d: "M12 7L12.01 7" },
    { d: "M15.5 7L15.51 7" },
    { d: "M8.5 10.5L8.51 10.5" },
    { d: "M12 10.5L12.01 10.5" },
    { d: "M15.5 10.5L15.51 10.5" },
    { d: "M8.5 14L8.51 14" },
    { d: "M15.5 14L15.51 14" },
    { d: "M10 21V18A2 2 0 0 1 14 18V21" },
  ],
});

/** It lifts while it is held on. */
export const OfficeIcon = /*#__PURE__*/ createIcon({
  name: "office",
  motion: "lift",
  parts: [
    { d: "M4 21V5A2 2 0 0 1 6 3H12A2 2 0 0 1 14 5V21" },
    { d: "M14 9H18A2 2 0 0 1 20 11V21" },
    { d: "M2 21L22 21" },
    { d: "M7.5 7L7.51 7" },
    { d: "M10.5 7L10.51 7" },
    { d: "M7.5 11L7.51 11" },
    { d: "M10.5 11L10.51 11" },
    { d: "M7.5 15L7.51 15" },
    { d: "M10.5 15L10.51 15" },
    { d: "M17 13L17.01 13" },
    { d: "M17 17L17.01 17" },
  ],
});

/** The handle turns down and back. */
export const DoorIcon = /*#__PURE__*/ createIcon({
  name: "door",
  motion: "nudge",
  parts: [
    { d: "M4 21V4A1 1 0 0 1 5 3H19A1 1 0 0 1 20 4V21" },
    { d: "M2 21L22 21" },
    { d: "M7 21V7A1 1 0 0 1 8 6H16A1 1 0 0 1 17 7V21" },
    { d: "M14.5 13.5L14.51 13.5", motion: { fx: "there", y: 1 } },
  ],
});

/** The leaf swings a step wider and returns. */
export const DoorOpenIcon = /*#__PURE__*/ createIcon({
  name: "door-open",
  motion: "nudge",
  parts: [
    { d: "M4 21V4A1 1 0 0 1 5 3H19A1 1 0 0 1 20 4V21" },
    { d: "M2 21L22 21" },
    { d: "M7 21V6L13 8V19.5", motion: { fx: "there", rotate: -6, origin: [7, 13.5] } },
    { d: "M10.5 14L10.51 14", motion: { fx: "there", rotate: -6, origin: [7, 13.5] } },
  ],
});

/** Every glyph of the family, by name. */
export const placesIcons = {
  building: BuildingIcon,
  office: OfficeIcon,
  door: DoorIcon,
  "door-open": DoorOpenIcon,
} as const;
