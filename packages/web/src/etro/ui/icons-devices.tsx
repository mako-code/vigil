"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the devices family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: camera, camera-off. */
export const camera = /*#__PURE__*/ defineForms("camera", {
  camera: ["M7.443 7H19C19.796 7 20.559 7.316 21.121 7.879C21.684 8.441 22 9.204 22 10V17C22 17.796 21.684 18.559 21.121 19.121C20.877 19.365 20.595 19.563 20.289 19.709", "M20.289 19.709C19.89 19.899 19.45 20 19 20H5C4.204 20 3.441 19.684 2.879 19.121C2.316 18.559 2 17.796 2 17V10C2 9.204 2.316 8.441 2.879 7.879C3.441 7.316 4.204 7 5 7H7.443", "M7 7V5.5C7 5.102 7.158 4.721 7.439 4.439C7.721 4.158 8.102 4 8.5 4H11.5C11.898 4 12.279 4.158 12.561 4.439C12.842 4.721 13 5.102 13 5.5V7", "M12.204 9.505C14.318 9.611 16 11.359 16 13.5C16 14.159 15.84 14.781 15.558 15.33", "M15.558 15.33C14.894 16.618 13.55 17.5 12 17.5C9.791 17.5 8 15.709 8 13.5C8 11.291 9.791 9.5 12 9.5C12.068 9.5 12.136 9.502 12.204 9.505", "M18 10.5L18.01 10.5", mote(3, 3)],
  "camera-off": ["M9.885 7H19C19.796 7 20.559 7.316 21.121 7.879C21.684 8.441 22 9.204 22 10V17C22 17.584 21.83 18.15 21.517 18.632", "M17.115 20H5C4.204 20 3.441 19.684 2.879 19.121C2.316 18.559 2 17.796 2 17V10C2 9.204 2.316 8.441 2.879 7.879C3.253 7.504 3.716 7.239 4.219 7.104", "M7.383 4.498L7.439 4.439C7.721 4.158 8.102 4 8.5 4H11.5C11.898 4 12.279 4.158 12.561 4.439C12.842 4.721 13 5.102 13 5.5V7", "M12.405 9.52C14.29 9.71 15.79 11.209 15.98 13.095", "M14.05 16.935C13.451 17.294 12.749 17.5 12 17.5C9.791 17.5 8 15.709 8 13.5C8 12.751 8.206 12.049 8.565 11.45", "M18 10.5L18.01 10.5", "M3 3L21 21"],
});

/** One icon in 4 states: full (battery-full), low (battery-low), medium (battery-medium), empty (battery). */
export const battery = /*#__PURE__*/ defineForms("battery", {
  full: ["M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z", "M21.5 10L21.5 14", { d: "M6 9.5L15 9.5A1 1 0 0 1 16 10.5L16 13.5A1 1 0 0 1 15 14.5L6 14.5A1 1 0 0 1 5 13.5L5 10.5A1 1 0 0 1 6 9.5Z", fill: true }],
  low: ["M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z", "M21.5 10L21.5 14", { d: "M6 9.5L7 9.5A1 1 0 0 1 8 10.5L8 13.5A1 1 0 0 1 7 14.5L6 14.5A1 1 0 0 1 5 13.5L5 10.5A1 1 0 0 1 6 9.5Z", fill: true }],
  medium: ["M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z", "M21.5 10L21.5 14", { d: "M6 9.5L10.5 9.5A1 1 0 0 1 11.5 10.5L11.5 13.5A1 1 0 0 1 10.5 14.5L6 14.5A1 1 0 0 1 5 13.5L5 10.5A1 1 0 0 1 6 9.5Z", fill: true }],
  empty: ["M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z", "M21.5 10L21.5 14", mote(5, 12)],
});

// ---------------------------------------------------------------- glyphs

/** It lifts while it is held on. */
export const SmartphoneIcon = /*#__PURE__*/ createIcon({
  name: "smartphone",
  motion: "lift",
  parts: [
    { d: "M9 2L15 2A3 3 0 0 1 18 5L18 19A3 3 0 0 1 15 22L9 22A3 3 0 0 1 6 19L6 5A3 3 0 0 1 9 2Z" },
    { d: "M12 18.5L12.01 18.5" },
  ],
});

/** It lifts while it is held on. */
export const TabletIcon = /*#__PURE__*/ createIcon({
  name: "tablet",
  motion: "lift",
  parts: [
    { d: "M7 2L17 2A3 3 0 0 1 20 5L20 19A3 3 0 0 1 17 22L7 22A3 3 0 0 1 4 19L4 5A3 3 0 0 1 7 2Z" },
    { d: "M10.5 18.5L13.5 18.5" },
  ],
});

/** The lid lifts a step and settles. */
export const LaptopIcon = /*#__PURE__*/ createIcon({
  name: "laptop",
  motion: "nudge",
  parts: [
    { d: "M6 4L18 4A2 2 0 0 1 20 6L20 13A2 2 0 0 1 18 15L6 15A2 2 0 0 1 4 13L4 6A2 2 0 0 1 6 4Z", motion: { fx: "there", y: -1 } },
    { d: "M2 19L22 19" },
  ],
});

/** The screen lifts on its stand while it is held on. */
export const MonitorIcon = /*#__PURE__*/ createIcon({
  name: "monitor",
  motion: "lift",
  parts: [
    { d: "M5 3L19 3A3 3 0 0 1 22 6L22 14A3 3 0 0 1 19 17L5 17A3 3 0 0 1 2 14L2 6A3 3 0 0 1 5 3Z", motion: { fx: "hold", y: -1 } },
    { d: "M12 17L12 21" },
    { d: "M8 21L16 21" },
  ],
});

/** The antenna tips and settles. */
export const TvIcon = /*#__PURE__*/ createIcon({
  name: "tv",
  motion: "nudge",
  parts: [
    { d: "M5 6L19 6A3 3 0 0 1 22 9L22 17A3 3 0 0 1 19 20L5 20A3 3 0 0 1 2 17L2 9A3 3 0 0 1 5 6Z" },
    { d: "M8 2.5L12 6L16 2.5", motion: { fx: "there", rotate: 10, origin: [12, 6] } },
  ],
});

/** The phone steps up beside the screen and settles. */
export const ResponsiveIcon = /*#__PURE__*/ createIcon({
  name: "responsive",
  motion: "nudge",
  parts: [
    { d: "M4 4L13 4A2 2 0 0 1 15 6L15 13A2 2 0 0 1 13 15L4 15A2 2 0 0 1 2 13L2 6A2 2 0 0 1 4 4Z" },
    { d: "M8.5 15L8.5 19" },
    { d: "M5.5 19L11.5 19" },
    { d: "M18.5 9L20.5 9A1.5 1.5 0 0 1 22 10.5L22 18.5A1.5 1.5 0 0 1 20.5 20L18.5 20A1.5 1.5 0 0 1 17 18.5L17 10.5A1.5 1.5 0 0 1 18.5 9Z", motion: { fx: "there", y: -1 } },
  ],
});

/** The space bar presses and springs back. */
export const KeyboardIcon = /*#__PURE__*/ createIcon({
  name: "keyboard",
  motion: "nudge",
  parts: [
    { d: "M5 6L19 6A3 3 0 0 1 22 9L22 15A3 3 0 0 1 19 18L5 18A3 3 0 0 1 2 15L2 9A3 3 0 0 1 5 6Z" },
    { d: "M6 10L6.01 10" },
    { d: "M9 10L9.01 10" },
    { d: "M12 10L12.01 10" },
    { d: "M15 10L15.01 10" },
    { d: "M18 10L18.01 10" },
    { d: "M8 14L16 14", motion: { fx: "there", y: 0.75 } },
  ],
});

/** The lens closes a step and opens, like a shutter. */
export const CameraIcon = /*#__PURE__*/ createIcon({
  name: "camera",
  motion: "nudge",
  parts: [
    { d: "M5 7L19 7A3 3 0 0 1 22 10L22 17A3 3 0 0 1 19 20L5 20A3 3 0 0 1 2 17L2 10A3 3 0 0 1 5 7Z" },
    { d: "M7 7V5.5A1.5 1.5 0 0 1 8.5 4H11.5A1.5 1.5 0 0 1 13 5.5V7" },
    { d: "M12 9.5C14.209 9.5 16 11.291 16 13.5C16 15.709 14.209 17.5 12 17.5C9.791 17.5 8 15.709 8 13.5C8 11.291 9.791 9.5 12 9.5", solid: false, motion: { fx: "there", scale: 0.8 } },
    { d: "M18 10.5L18.01 10.5" },
  ],
});

/** The slash writes on across the camera. */
export const CameraOffIcon = /*#__PURE__*/ createIcon({
  name: "camera-off",
  motion: "draw",
  parts: [
    { d: "M9.885 7H19C19.796 7 20.559 7.316 21.121 7.879C21.684 8.441 22 9.204 22 10V17C22 17.584 21.83 18.15 21.517 18.632" },
    { d: "M17.115 20H5C4.204 20 3.441 19.684 2.879 19.121C2.316 18.559 2 17.796 2 17V10C2 9.204 2.316 8.441 2.879 7.879C3.253 7.504 3.716 7.239 4.219 7.104" },
    { d: "M7.383 4.498L7.439 4.439C7.721 4.158 8.102 4 8.5 4H11.5C11.898 4 12.279 4.158 12.561 4.439C12.842 4.721 13 5.102 13 5.5V7" },
    { d: "M12.405 9.52C14.29 9.71 15.79 11.209 15.98 13.095" },
    { d: "M14.05 16.935C13.451 17.294 12.749 17.5 12 17.5C9.791 17.5 8 15.709 8 13.5C8 12.751 8.206 12.049 8.565 11.45" },
    { d: "M18 10.5L18.01 10.5" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The core steps in a little and back. */
export const CpuIcon = /*#__PURE__*/ createIcon({
  name: "cpu",
  motion: "nudge",
  parts: [
    { d: "M7 5L17 5A2 2 0 0 1 19 7L19 17A2 2 0 0 1 17 19L7 19A2 2 0 0 1 5 17L5 7A2 2 0 0 1 7 5Z" },
    { d: "M10 9L14 9A1 1 0 0 1 15 10L15 14A1 1 0 0 1 14 15L10 15A1 1 0 0 1 9 14L9 10A1 1 0 0 1 10 9Z", motion: { fx: "there", scale: 0.85 } },
    { d: "M9 2.5L9 5" },
    { d: "M9 19L9 21.5" },
    { d: "M2.5 9L5 9" },
    { d: "M19 9L21.5 9" },
    { d: "M12 2.5L12 5" },
    { d: "M12 19L12 21.5" },
    { d: "M2.5 12L5 12" },
    { d: "M19 12L21.5 12" },
    { d: "M15 2.5L15 5" },
    { d: "M15 19L15 21.5" },
    { d: "M2.5 15L5 15" },
    { d: "M19 15L21.5 15" },
  ],
});

/** The chips write on along the stick. */
export const MemoryChipIcon = /*#__PURE__*/ createIcon({
  name: "memory-chip",
  motion: "draw",
  parts: [
    { d: "M4 6L20 6A2 2 0 0 1 22 8L22 14A2 2 0 0 1 20 16L4 16A2 2 0 0 1 2 14L2 8A2 2 0 0 1 4 6Z" },
    { d: "M6 9L7 9A1 1 0 0 1 8 10L8 12A1 1 0 0 1 7 13L6 13A1 1 0 0 1 5 12L5 10A1 1 0 0 1 6 9Z", motion: { fx: "draw", order: 0 } },
    { d: "M11.5 9L12.5 9A1 1 0 0 1 13.5 10L13.5 12A1 1 0 0 1 12.5 13L11.5 13A1 1 0 0 1 10.5 12L10.5 10A1 1 0 0 1 11.5 9Z", motion: { fx: "draw", order: 1 } },
    { d: "M17 9L18 9A1 1 0 0 1 19 10L19 12A1 1 0 0 1 18 13L17 13A1 1 0 0 1 16 12L16 10A1 1 0 0 1 17 9Z", motion: { fx: "draw", order: 2 } },
    { d: "M5 16L5 19" },
    { d: "M8 16L8 19" },
    { d: "M11 16L11 19" },
    { d: "M16 16L16 19" },
    { d: "M19 16L19 19" },
  ],
});

/** The activity light blinks once. */
export const HardDriveIcon = /*#__PURE__*/ createIcon({
  name: "hard-drive",
  motion: "nudge",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z" },
    { d: "M2 13L22 13" },
    { d: "M6 16L6.01 16", motion: { fx: "there", opacity: 0.2 } },
    { d: "M13 16L18 16" },
  ],
});

/** It lifts while it is held on. */
export const BatteryMediumIcon = /*#__PURE__*/ createIcon({
  name: "battery-medium",
  motion: "lift",
  parts: [
    { d: "M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z" },
    { d: "M21.5 10L21.5 14" },
    { d: "M6 9.5L10.5 9.5A1 1 0 0 1 11.5 10.5L11.5 13.5A1 1 0 0 1 10.5 14.5L6 14.5A1 1 0 0 1 5 13.5L5 10.5A1 1 0 0 1 6 9.5Z", fill: true, accent: true },
  ],
});

/** The shade tips a step and settles. */
export const LampIcon = /*#__PURE__*/ createIcon({
  name: "lamp",
  motion: "nudge",
  parts: [
    { d: "M8 3H16L19 11H5Z", motion: { fx: "there", rotate: -6, origin: [12, 11] } },
    { d: "M12 11L12 21" },
    { d: "M8 21L16 21" },
  ],
});

/** It lifts while it is held on. */
export const BatteryIcon = /*#__PURE__*/ createIcon({
  name: "battery",
  motion: "lift",
  parts: [
    { d: "M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z" },
    { d: "M21.5 10L21.5 14" },
  ],
});

/** It lifts while it is held on. */
export const BatteryFullIcon = /*#__PURE__*/ createIcon({
  name: "battery-full",
  motion: "lift",
  parts: [
    { d: "M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z" },
    { d: "M21.5 10L21.5 14" },
    { d: "M6 9.5L15 9.5A1 1 0 0 1 16 10.5L16 13.5A1 1 0 0 1 15 14.5L6 14.5A1 1 0 0 1 5 13.5L5 10.5A1 1 0 0 1 6 9.5Z", fill: true, accent: true },
  ],
});

/** It lifts while it is held on. */
export const BatteryLowIcon = /*#__PURE__*/ createIcon({
  name: "battery-low",
  motion: "lift",
  parts: [
    { d: "M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z" },
    { d: "M21.5 10L21.5 14" },
    { d: "M6 9.5L7 9.5A1 1 0 0 1 8 10.5L8 13.5A1 1 0 0 1 7 14.5L6 14.5A1 1 0 0 1 5 13.5L5 10.5A1 1 0 0 1 6 9.5Z", fill: true, accent: true },
  ],
});

/** Every glyph of the family, by name. */
export const devicesIcons = {
  smartphone: SmartphoneIcon,
  tablet: TabletIcon,
  laptop: LaptopIcon,
  monitor: MonitorIcon,
  tv: TvIcon,
  responsive: ResponsiveIcon,
  keyboard: KeyboardIcon,
  camera: CameraIcon,
  "camera-off": CameraOffIcon,
  cpu: CpuIcon,
  "memory-chip": MemoryChipIcon,
  "hard-drive": HardDriveIcon,
  "battery-medium": BatteryMediumIcon,
  lamp: LampIcon,
  battery: BatteryIcon,
  "battery-full": BatteryFullIcon,
  "battery-low": BatteryLowIcon,
} as const;
