"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the marks family. Add the item again to update it.
import { defineForms } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 3 states: dawn, sunrise, sunset. */
export const daybreak = /*#__PURE__*/ defineForms("daybreak", {
  dawn: ["M2 19H22", "M7 19A5 5 0 0 1 17 19", "M12 8.5V10.5", "M5.28 12.28L6.7 13.7", "M18.72 12.28L17.3 13.7"],
  sunrise: ["M2 19H22", "M7 19A5 5 0 0 1 17 19", "M12 11V3", "M9 6L12 3", "M15 6L12 3"],
  sunset: ["M2 19H22", "M7 19A5 5 0 0 1 17 19", "M12 3V11", "M9 8L12 11", "M15 8L12 11"],
});

// ---------------------------------------------------------------- glyphs

/** The ring swells and thins while it is on. */
export const MoteIcon = /*#__PURE__*/ createIcon({
  name: "mote",
  motion: "breathe",
  parts: [
    { d: "M12 9.75C13.243 9.75 14.25 10.757 14.25 12C14.25 13.243 13.243 14.25 12 14.25C10.757 14.25 9.75 13.243 9.75 12C9.75 10.757 10.757 9.75 12 9.75", fill: true },
    { d: "M12 5C15.866 5 19 8.134 19 12C19 15.866 15.866 19 12 19C8.134 19 5 15.866 5 12C5 8.134 8.134 5 12 5", dim: 0.55, motion: { fx: "pulse", scale: 1.22, opacity: 0.15 } },
  ],
});

/** The ring rises and comes to full strength while it is on. */
export const HaloIcon = /*#__PURE__*/ createIcon({
  name: "halo",
  motion: "lift",
  parts: [
    { d: "M12 10C15.038 10 17.5 12.462 17.5 15.5C17.5 18.538 15.038 21 12 21C8.962 21 6.5 18.538 6.5 15.5C6.5 12.462 8.962 10 12 10" },
    { d: "M5 5.5C5 4.1 8.1 3 12 3C15.9 3 19 4.1 19 5.5C19 6.9 15.9 8 12 8C8.1 8 5 6.9 5 5.5", dim: 0.6, motion: { fx: "hold", y: -1, opacity: 1 } },
  ],
});

/** The line writes on, then a low arc rises over it. */
export const HorizonIcon = /*#__PURE__*/ createIcon({
  name: "horizon",
  motion: "draw",
  parts: [
    { d: "M2 13H22", motion: { fx: "draw", order: 0 } },
    { d: "M7.5 13A4.5 4.5 0 0 1 16.5 13", motion: { fx: "arrive", y: 3, opacity: 0, order: 3 } },
    { d: "M6 17H18", dim: 0.6 },
    { d: "M9.5 21H14.5", dim: 0.35 },
  ],
});

/** Three bands drift, each a little after the last. */
export const MistIcon = /*#__PURE__*/ createIcon({
  name: "mist",
  motion: "nudge",
  parts: [
    { d: "M3 7.5C5 6 7 6 9 7.5S13 9 15 7.5S18 6.25 19 6.5", dim: 0.6, motion: { fx: "there", x: 1.5, order: 0 } },
    { d: "M5 12.5C7 11 9 11 11 12.5S15 14 17 12.5S20 11.25 21 11.5", motion: { fx: "there", x: -1.5, order: 1 } },
    { d: "M3 17.5C5 16 7 16 9 17.5S13 19 15 17.5S17 16.25 18 16.5", dim: 0.6, motion: { fx: "there", x: 1.5, order: 2 } },
  ],
});

/** The turned corner lifts further and settles. */
export const VeilIcon = /*#__PURE__*/ createIcon({
  name: "veil",
  motion: "nudge",
  parts: [
    { d: "M20 13V6A2 2 0 0 0 18 4H6A2 2 0 0 0 4 6V18A2 2 0 0 0 6 20H13" },
    { d: "M20 13L13 20" },
    { d: "M20 13H15A2 2 0 0 0 13 15V20", motion: { fx: "there", x: -1.25, y: -1.25 } },
  ],
});

/** A ring opens from a point inside the arch. */
export const PortalIcon = /*#__PURE__*/ createIcon({
  name: "portal",
  motion: "bloom",
  parts: [
    { d: "M6 21V10A6 6 0 0 1 18 10V21" },
    { d: "M3 21H21" },
    { d: "M12 10.5C13.381 10.5 14.5 11.619 14.5 13C14.5 14.381 13.381 15.5 12 15.5C10.619 15.5 9.5 14.381 9.5 13C9.5 11.619 10.619 10.5 12 10.5", motion: { fx: "arrive", scale: 0, opacity: 0, origin: [12, 13] } },
  ],
});

/** A small body goes once round a larger one. */
export const OrbitIcon = /*#__PURE__*/ createIcon({
  name: "orbit",
  motion: "turn",
  parts: [
    { d: "M12 9C13.657 9 15 10.343 15 12C15 13.657 13.657 15 12 15C10.343 15 9 13.657 9 12C9 10.343 10.343 9 12 9" },
    { d: "M20.345 8.629C21.948 12.596 20.536 17.143 16.967 19.505C13.399 21.867 8.662 21.39 5.636 18.364C2.61 15.338 2.133 10.601 4.495 7.033C6.857 3.464 11.404 2.052 15.371 3.655", dim: 0.6 },
    { d: "M18.36 4.39C19.05 4.39 19.61 4.95 19.61 5.64C19.61 6.33 19.05 6.89 18.36 6.89C17.67 6.89 17.11 6.33 17.11 5.64C17.11 4.95 17.67 4.39 18.36 4.39", motion: { fx: "arrive", rotate: -360 } },
  ],
});

/** Five petals open from the centre, one after another. */
export const BloomIcon = /*#__PURE__*/ createIcon({
  name: "bloom",
  motion: "bloom",
  parts: [
    { d: "M12 12C9.4 9.9 9.5 5.4 12 2.5C14.5 5.4 14.6 9.9 12 12", motion: { fx: "arrive", scale: 0, opacity: 0, order: 0 } },
    { d: "M12 12C13.194 8.878 17.504 7.583 21.035 9.064C19.05 12.338 14.801 13.824 12 12", motion: { fx: "arrive", scale: 0, opacity: 0, order: 1 } },
    { d: "M12 12C15.338 12.171 17.902 15.87 17.584 19.686C13.857 18.809 11.131 15.227 12 12", motion: { fx: "arrive", scale: 0, opacity: 0, order: 2 } },
    { d: "M12 12C12.869 15.227 10.143 18.809 6.416 19.686C6.098 15.87 8.662 12.171 12 12", motion: { fx: "arrive", scale: 0, opacity: 0, order: 3 } },
    { d: "M12 12C9.199 13.824 4.95 12.338 2.965 9.064C6.496 7.583 10.806 8.878 12 12", motion: { fx: "arrive", scale: 0, opacity: 0, order: 4 } },
  ],
});

/** Four rays open outward once. */
export const GlintIcon = /*#__PURE__*/ createIcon({
  name: "glint",
  motion: "bloom",
  parts: [
    { d: "M12 2.5V8.5", motion: { fx: "arrive", x: 0, y: 3, opacity: 0, order: 0 } },
    { d: "M15.5 12H19.5", motion: { fx: "arrive", x: -2.5, y: 0, opacity: 0, order: 1 } },
    { d: "M12 15.5V21.5", motion: { fx: "arrive", x: 0, y: -3, opacity: 0, order: 0 } },
    { d: "M4.5 12H8.5", motion: { fx: "arrive", x: 2.5, y: 0, opacity: 0, order: 1 } },
  ],
});

/** Each line writes on after the one before it. */
export const ConstellationIcon = /*#__PURE__*/ createIcon({
  name: "constellation",
  motion: "draw",
  parts: [
    { d: "M4.5 16.25C5.19 16.25 5.75 16.81 5.75 17.5C5.75 18.19 5.19 18.75 4.5 18.75C3.81 18.75 3.25 18.19 3.25 17.5C3.25 16.81 3.81 16.25 4.5 16.25" },
    { d: "M9.5 6.75C10.19 6.75 10.75 7.31 10.75 8C10.75 8.69 10.19 9.25 9.5 9.25C8.81 9.25 8.25 8.69 8.25 8C8.25 7.31 8.81 6.75 9.5 6.75" },
    { d: "M15.5 12.25C16.19 12.25 16.75 12.81 16.75 13.5C16.75 14.19 16.19 14.75 15.5 14.75C14.81 14.75 14.25 14.19 14.25 13.5C14.25 12.81 14.81 12.25 15.5 12.25" },
    { d: "M19.5 3.25C20.19 3.25 20.75 3.81 20.75 4.5C20.75 5.19 20.19 5.75 19.5 5.75C18.81 5.75 18.25 5.19 18.25 4.5C18.25 3.81 18.81 3.25 19.5 3.25" },
    { d: "M5.08 16.39L8.92 9.11", motion: { fx: "draw", order: 0 } },
    { d: "M10.42 8.84L14.58 12.66", motion: { fx: "draw", order: 1 } },
    { d: "M16.01 12.36L18.99 5.64", motion: { fx: "draw", order: 2 } },
  ],
});

/** The feather sways once on its quill. */
export const FeatherIcon = /*#__PURE__*/ createIcon({
  name: "feather",
  motion: "nudge",
  parts: [
    { d: "M20 4C14 3.5 8 6 7 12L6.5 17.5L12 17C18 16 20.5 10 20 4Z", motion: { fx: "there", rotate: 7, origin: [4, 20] } },
    { d: "M4 20L20 4", motion: { fx: "there", rotate: 7, origin: [4, 20] } },
    { d: "M10 14H14", motion: { fx: "there", rotate: 7, origin: [4, 20] } },
  ],
});

/** The sun leaves the horizon and stays up while it is on. */
export const DawnIcon = /*#__PURE__*/ createIcon({
  name: "dawn",
  motion: "lift",
  parts: [
    { d: "M2 19H22" },
    { d: "M7 19A5 5 0 0 1 17 19", motion: { fx: "hold", y: -2 } },
    { d: "M12 8.5V10.5", motion: { fx: "hold", y: -2 } },
    { d: "M5.28 12.28L6.7 13.7", motion: { fx: "hold", y: -2 } },
    { d: "M18.72 12.28L17.3 13.7", motion: { fx: "hold", y: -2 } },
  ],
});

/** Every glyph of the family, by name. */
export const markIcons = {
  mote: MoteIcon,
  halo: HaloIcon,
  horizon: HorizonIcon,
  mist: MistIcon,
  veil: VeilIcon,
  portal: PortalIcon,
  orbit: OrbitIcon,
  bloom: BloomIcon,
  glint: GlintIcon,
  constellation: ConstellationIcon,
  feather: FeatherIcon,
  dawn: DawnIcon,
} as const;
