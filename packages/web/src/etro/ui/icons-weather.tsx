"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the weather family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The sun rises a step behind the cloud and settles. */
export const CloudSunIcon = /*#__PURE__*/ createIcon({
  name: "cloud-sun",
  motion: "nudge",
  parts: [
    { d: "M13.02 7.15A3.5 3.5 0 1 1 18.4 11.55", motion: { fx: "there", y: -1 } },
    { d: "M16 3.5L16 2", motion: { fx: "there", y: -1 } },
    { d: "M12.11 5.11L11.05 4.05", motion: { fx: "there", y: -1 } },
    { d: "M19.89 5.11L20.95 4.05", motion: { fx: "there", y: -1 } },
    { d: "M6.5 21A4 4 0 0 1 6.21 13.01A5.5 5.5 0 0 1 16.9 13.51A3.75 3.75 0 0 1 16.75 21Z" },
  ],
});

/** The rain falls a step from the cloud and returns. */
export const CloudRainIcon = /*#__PURE__*/ createIcon({
  name: "cloud-rain",
  motion: "nudge",
  parts: [
    { d: "M7 15A4 4 0 0 1 6.71 7.01A5.5 5.5 0 0 1 17.4 7.51A3.75 3.75 0 0 1 17.25 15Z" },
    { d: "M8 18L8 21", motion: { fx: "there", y: 1 } },
    { d: "M12 18L12 21", motion: { fx: "there", y: 1 } },
    { d: "M16 18L16 21", motion: { fx: "there", y: 1 } },
  ],
});

/** The flakes drift a step down and return. */
export const CloudSnowIcon = /*#__PURE__*/ createIcon({
  name: "cloud-snow",
  motion: "nudge",
  parts: [
    { d: "M7 15A4 4 0 0 1 6.71 7.01A5.5 5.5 0 0 1 17.4 7.51A3.75 3.75 0 0 1 17.25 15Z" },
    { d: "M8 18L8.01 18", motion: { fx: "there", y: 0.75 } },
    { d: "M12 18L12.01 18", motion: { fx: "there", y: 0.75 } },
    { d: "M16 18L16.01 18", motion: { fx: "there", y: 0.75 } },
    { d: "M10 21L10.01 21", motion: { fx: "there", y: 0.75 } },
    { d: "M14 21L14.01 21", motion: { fx: "there", y: 0.75 } },
  ],
});

/** The bolt strikes down from the cloud. */
export const CloudLightningIcon = /*#__PURE__*/ createIcon({
  name: "cloud-lightning",
  motion: "draw",
  parts: [
    { d: "M7 15A4 4 0 0 1 6.71 7.01A5.5 5.5 0 0 1 17.4 7.51A3.75 3.75 0 0 1 17.25 15Z" },
    { d: "M13.5 15L10.5 18.5H14L11.5 21.5", motion: { fx: "draw" } },
  ],
});

/** The mist drifts a step aside and back. */
export const CloudFogIcon = /*#__PURE__*/ createIcon({
  name: "cloud-fog",
  motion: "nudge",
  parts: [
    { d: "M7 15A4 4 0 0 1 6.71 7.01A5.5 5.5 0 0 1 17.4 7.51A3.75 3.75 0 0 1 17.25 15Z" },
    { d: "M5 18L19 18", motion: { fx: "there", x: 1, order: 0 } },
    { d: "M8 21L16 21", motion: { fx: "there", x: -1, order: 1 } },
  ],
});

/** The gusts push a step on and settle. */
export const WindIcon = /*#__PURE__*/ createIcon({
  name: "wind",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M2 9H15A3 3 0 1 0 12 6" },
    { d: "M2 13H19A3 3 0 1 1 16 16" },
    { d: "M4 17L10 17" },
  ],
});

/** The flake turns a sixth. */
export const SnowflakeIcon = /*#__PURE__*/ createIcon({
  name: "snowflake",
  motion: "turn",
  turn: 60,
  parts: [
    { d: "M12 22L12 2" },
    { d: "M20.66 17L3.34 7" },
    { d: "M3.34 17L20.66 7" },
    { d: "M10.25 3.5L12 5.5L13.75 3.5" },
    { d: "M18.49 6.23L17.63 8.75L20.24 9.27" },
    { d: "M20.24 14.73L17.63 15.25L18.49 17.77" },
    { d: "M13.75 20.5L12 18.5L10.25 20.5" },
    { d: "M5.51 17.77L6.37 15.25L3.76 14.73" },
    { d: "M3.76 9.27L6.37 8.75L5.51 6.23" },
  ],
});

/** The level rises up the tube. Progress sets how far. */
export const ThermometerIcon = /*#__PURE__*/ createIcon({
  name: "thermometer",
  motion: "draw",
  parts: [
    { d: "M10 14.63V5A2 2 0 0 1 14 5V14.63A3.5 3.5 0 1 1 10 14.63Z" },
    { d: "M12 17.5V9", gauge: true, motion: { fx: "draw" } },
  ],
});

/** The arrow lifts a step above the rising sun. */
export const SunriseIcon = /*#__PURE__*/ createIcon({
  name: "sunrise",
  motion: "nudge",
  parts: [
    { d: "M2 19H22" },
    { d: "M7 19A5 5 0 0 1 17 19" },
    { d: "M12 11V3", motion: { fx: "there", y: -1 } },
    { d: "M9 6L12 3", motion: { fx: "there", y: -1 } },
    { d: "M15 6L12 3", motion: { fx: "there", y: -1 } },
  ],
});

/** The arrow sinks a step toward the setting sun. */
export const SunsetIcon = /*#__PURE__*/ createIcon({
  name: "sunset",
  motion: "nudge",
  parts: [
    { d: "M2 19H22" },
    { d: "M7 19A5 5 0 0 1 17 19" },
    { d: "M12 3V11", motion: { fx: "there", y: 1 } },
    { d: "M9 8L12 11", motion: { fx: "there", y: 1 } },
    { d: "M15 8L12 11", motion: { fx: "there", y: 1 } },
  ],
});

/** The waves roll a step along and back. */
export const WavesIcon = /*#__PURE__*/ createIcon({
  name: "waves",
  motion: "nudge",
  parts: [
    { d: "M2 6Q4.5 3.5 7 6T12 6T17 6T22 6", motion: { fx: "there", x: 1, order: 0 } },
    { d: "M2 12Q4.5 9.5 7 12T12 12T17 12T22 12", motion: { fx: "there", x: 1, order: 1 } },
    { d: "M2 18Q4.5 15.5 7 18T12 18T17 18T22 18", motion: { fx: "there", x: 1, order: 2 } },
  ],
});

/** It lifts while it is held on. */
export const MountainIcon = /*#__PURE__*/ createIcon({
  name: "mountain",
  motion: "lift",
  parts: [
    { d: "M2 20L9 7L13.5 15L16 11L22 20Z" },
  ],
});

/** The leaf sways on its stem and returns. */
export const LeafIcon = /*#__PURE__*/ createIcon({
  name: "leaf",
  motion: "nudge",
  parts: [
    { d: "M5 19C5 10 10 4.5 20 4C19.5 14 14 19 5 19Z", motion: { fx: "there", rotate: -8, origin: [5, 19] } },
    { d: "M3 21L12.5 11.5", motion: { fx: "there", rotate: -8, origin: [5, 19] } },
  ],
});

/** The shoot lifts its leaves a step and settles. */
export const SeedlingIcon = /*#__PURE__*/ createIcon({
  name: "seedling",
  motion: "nudge",
  parts: [
    { d: "M7 21L17 21" },
    { d: "M12 21L12 11" },
    { d: "M12 14C12 10.5 9.5 8 5 8C5 11.5 7.5 14 12 14Z", motion: { fx: "there", rotate: -8, origin: [12, 14] } },
    { d: "M12 11C12 7 14.5 4 19 4C19 8 16.5 11 12 11Z", motion: { fx: "there", rotate: 8, origin: [12, 11] } },
  ],
});

/** The wing lifts a step and folds. */
export const BirdIcon = /*#__PURE__*/ createIcon({
  name: "bird",
  motion: "nudge",
  parts: [
    { d: "M21 8L18.5 9.5V11A7.5 7.5 0 0 1 11 18.5H3L7.5 14.5A7 7 0 0 1 15.5 5.2A3 3 0 0 1 21 8Z" },
    { d: "M16.5 8L16.51 8" },
    { d: "M9.5 15A6 6 0 0 0 14.5 11", motion: { fx: "there", rotate: -10, origin: [9.5, 15] } },
  ],
});

/** Every glyph of the family, by name. */
export const weatherIcons = {
  "cloud-sun": CloudSunIcon,
  "cloud-rain": CloudRainIcon,
  "cloud-snow": CloudSnowIcon,
  "cloud-lightning": CloudLightningIcon,
  "cloud-fog": CloudFogIcon,
  wind: WindIcon,
  snowflake: SnowflakeIcon,
  thermometer: ThermometerIcon,
  sunrise: SunriseIcon,
  sunset: SunsetIcon,
  waves: WavesIcon,
  mountain: MountainIcon,
  leaf: LeafIcon,
  seedling: SeedlingIcon,
  bird: BirdIcon,
} as const;
