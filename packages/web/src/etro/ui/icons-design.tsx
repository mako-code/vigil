"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the design family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The top layer lifts a step off the stack and settles. */
export const LayersIcon = /*#__PURE__*/ createIcon({
  name: "layers",
  motion: "nudge",
  parts: [
    { d: "M12 4L20 8L12 12L4 8Z", motion: { fx: "there", y: -1.5 } },
    { d: "M4 12L12 16L20 12" },
    { d: "M4 16L12 20L20 16" },
  ],
});

/** The paints write on around the palette. */
export const PaletteIcon = /*#__PURE__*/ createIcon({
  name: "palette",
  motion: "draw",
  parts: [
    { d: "M12 3C17 3 21 6.5 21 11C21 13.5 19 15 17 15H15.5A2 2 0 0 0 14 18.5A1.75 1.75 0 0 1 12.5 21C7 21 3 17 3 12C3 7 7 3 12 3Z" },
    { d: "M7.5 10.5L7.51 10.5", motion: { fx: "draw", order: 0 } },
    { d: "M10.5 7L10.51 7", motion: { fx: "draw", order: 1 } },
    { d: "M15 7L15.01 7", motion: { fx: "draw", order: 2 } },
    { d: "M8 15.5L8.01 15.5", motion: { fx: "draw", order: 3 } },
  ],
});

/** The bulb presses in a step and lets go. */
export const EyedropperIcon = /*#__PURE__*/ createIcon({
  name: "eyedropper",
  motion: "nudge",
  parts: [
    { d: "M13.5 7.5L16.5 4.5A2.12 2.12 0 0 1 19.5 7.5L16.5 10.5", motion: { fx: "there", x: -0.75, y: 0.75 } },
    { d: "M12 6L18 12" },
    { d: "M14 8L6 16L4.5 19.5L8 18L16 10" },
  ],
});

/** The nib dips a step and lifts. */
export const PenToolIcon = /*#__PURE__*/ createIcon({
  name: "pen-tool",
  motion: "nudge",
  nudge: [0, 0.75],
  parts: [
    { d: "M12 2.5L18 11L15.5 17H8.5L6 11Z" },
    { d: "M12 2.5L12 10.5" },
    { d: "M12 10.5C12.828 10.5 13.5 11.172 13.5 12C13.5 12.828 12.828 13.5 12 13.5C11.172 13.5 10.5 12.828 10.5 12C10.5 11.172 11.172 10.5 12 10.5", solid: false },
    { d: "M9 19L15 19A1 1 0 0 1 16 20L16 20.5A1 1 0 0 1 15 21.5L9 21.5A1 1 0 0 1 8 20.5L8 20A1 1 0 0 1 9 19Z" },
  ],
});

/** The curve writes on between its anchors. */
export const BezierIcon = /*#__PURE__*/ createIcon({
  name: "bezier",
  motion: "draw",
  parts: [
    { d: "M4 16.5L5 16.5A1 1 0 0 1 6 17.5L6 18.5A1 1 0 0 1 5 19.5L4 19.5A1 1 0 0 1 3 18.5L3 17.5A1 1 0 0 1 4 16.5Z" },
    { d: "M6 18C13 18 11 6 18 6", motion: { fx: "draw" } },
    { d: "M19 4.5L20 4.5A1 1 0 0 1 21 5.5L21 6.5A1 1 0 0 1 20 7.5L19 7.5A1 1 0 0 1 18 6.5L18 5.5A1 1 0 0 1 19 4.5Z" },
  ],
});

/** The edges write on between the anchors. */
export const VectorIcon = /*#__PURE__*/ createIcon({
  name: "vector",
  motion: "draw",
  parts: [
    { d: "M4.5 16.5L5.5 16.5A1 1 0 0 1 6.5 17.5L6.5 18.5A1 1 0 0 1 5.5 19.5L4.5 19.5A1 1 0 0 1 3.5 18.5L3.5 17.5A1 1 0 0 1 4.5 16.5Z" },
    { d: "M11.5 3.5L12.5 3.5A1 1 0 0 1 13.5 4.5L13.5 5.5A1 1 0 0 1 12.5 6.5L11.5 6.5A1 1 0 0 1 10.5 5.5L10.5 4.5A1 1 0 0 1 11.5 3.5Z" },
    { d: "M18.5 16.5L19.5 16.5A1 1 0 0 1 20.5 17.5L20.5 18.5A1 1 0 0 1 19.5 19.5L18.5 19.5A1 1 0 0 1 17.5 18.5L17.5 17.5A1 1 0 0 1 18.5 16.5Z" },
    { d: "M5.81 16.5L11.19 6.5", motion: { fx: "draw", order: 0 } },
    { d: "M12.81 6.5L18.19 16.5", motion: { fx: "draw", order: 1 } },
    { d: "M6.5 18L17.5 18", motion: { fx: "draw", order: 2 } },
  ],
});

/** The triangle turns a step and settles. */
export const ShapesIcon = /*#__PURE__*/ createIcon({
  name: "shapes",
  motion: "nudge",
  parts: [
    { d: "M7 3C9.485 3 11.5 5.015 11.5 7.5C11.5 9.985 9.485 12 7 12C4.515 12 2.5 9.985 2.5 7.5C2.5 5.015 4.515 3 7 3" },
    { d: "M17 3L21.5 11.5H12.5Z", motion: { fx: "there", rotate: 15, origin: [17, 8.5] } },
    { d: "M9 14.5L15 14.5A2 2 0 0 1 17 16.5L17 19.5A2 2 0 0 1 15 21.5L9 21.5A2 2 0 0 1 7 19.5L7 16.5A2 2 0 0 1 9 14.5Z" },
  ],
});

/** The frame's sides step out a little and back. */
export const FrameIcon = /*#__PURE__*/ createIcon({
  name: "frame",
  motion: "nudge",
  parts: [
    { d: "M7 3L7 21", motion: { fx: "there", x: -0.75 } },
    { d: "M17 3L17 21", motion: { fx: "there", x: 0.75 } },
    { d: "M3 7L21 7" },
    { d: "M3 17L21 17" },
  ],
});

/** The corners close in a step and open. */
export const CropIcon = /*#__PURE__*/ createIcon({
  name: "crop",
  motion: "nudge",
  parts: [
    { d: "M6 3V18H21", motion: { fx: "there", x: 0.75, y: -0.75 } },
    { d: "M3 6H18V21", motion: { fx: "there", x: -0.75, y: 0.75 } },
  ],
});

/** The arrow pulls the corner out a step and back. */
export const ScaleToolIcon = /*#__PURE__*/ createIcon({
  name: "scale-tool",
  motion: "nudge",
  parts: [
    { d: "M3 11V6A3 3 0 0 1 6 3H18A3 3 0 0 1 21 6V18A3 3 0 0 1 18 21H13" },
    { d: "M5 14L8 14A2 2 0 0 1 10 16L10 19A2 2 0 0 1 8 21L5 21A2 2 0 0 1 3 19L3 16A2 2 0 0 1 5 14Z" },
    { d: "M12.5 11.5L17 7", motion: { fx: "there", x: 0.75, y: -0.75 } },
    { d: "M13 7H17V11", motion: { fx: "there", x: 0.75, y: -0.75 } },
  ],
});

/** The objects slide a step to the edge they align to and back. */
export const AlignObjectsLeftIcon = /*#__PURE__*/ createIcon({
  name: "align-objects-left",
  motion: "nudge",
  parts: [
    { d: "M4 3L4 21" },
    { d: "M8 6L18 6A1 1 0 0 1 19 7L19 9A1 1 0 0 1 18 10L8 10A1 1 0 0 1 7 9L7 7A1 1 0 0 1 8 6Z", motion: { fx: "there", x: -1 } },
    { d: "M8 14L13 14A1 1 0 0 1 14 15L14 17A1 1 0 0 1 13 18L8 18A1 1 0 0 1 7 17L7 15A1 1 0 0 1 8 14Z", motion: { fx: "there", x: -1 } },
  ],
});

/** The objects close on the centre line and part again. */
export const AlignObjectsCenterIcon = /*#__PURE__*/ createIcon({
  name: "align-objects-center",
  motion: "nudge",
  parts: [
    { d: "M12 3L12 21" },
    { d: "M6 6L18 6A1 1 0 0 1 19 7L19 9A1 1 0 0 1 18 10L6 10A1 1 0 0 1 5 9L5 7A1 1 0 0 1 6 6Z", motion: { fx: "there", scale: 0.9 } },
    { d: "M9.5 14L14.5 14A1 1 0 0 1 15.5 15L15.5 17A1 1 0 0 1 14.5 18L9.5 18A1 1 0 0 1 8.5 17L8.5 15A1 1 0 0 1 9.5 14Z", motion: { fx: "there", scale: 0.9 } },
  ],
});

/** The objects slide a step to the edge they align to and back. */
export const AlignObjectsRightIcon = /*#__PURE__*/ createIcon({
  name: "align-objects-right",
  motion: "nudge",
  parts: [
    { d: "M20 3V21" },
    { d: "M16 6H6A1 1 0 0 0 5 7V9A1 1 0 0 0 6 10H16A1 1 0 0 0 17 9V7A1 1 0 0 0 16 6Z", motion: { fx: "there", x: 1 } },
    { d: "M16 14H11A1 1 0 0 0 10 15V17A1 1 0 0 0 11 18H16A1 1 0 0 0 17 17V15A1 1 0 0 0 16 14Z", motion: { fx: "there", x: 1 } },
  ],
});

/** The objects slide a step to the edge they align to and back. */
export const AlignObjectsTopIcon = /*#__PURE__*/ createIcon({
  name: "align-objects-top",
  motion: "nudge",
  parts: [
    { d: "M21 4H3" },
    { d: "M18 8V18A1 1 0 0 1 17 19H15A1 1 0 0 1 14 18V8A1 1 0 0 1 15 7H17A1 1 0 0 1 18 8Z", motion: { fx: "there", y: -1 } },
    { d: "M10 8V13A1 1 0 0 1 9 14H7A1 1 0 0 1 6 13V8A1 1 0 0 1 7 7H9A1 1 0 0 1 10 8Z", motion: { fx: "there", y: -1 } },
  ],
});

/** The objects close on the middle line and part again. */
export const AlignObjectsMiddleIcon = /*#__PURE__*/ createIcon({
  name: "align-objects-middle",
  motion: "nudge",
  parts: [
    { d: "M21 12H3" },
    { d: "M18 6V18A1 1 0 0 1 17 19H15A1 1 0 0 1 14 18V6A1 1 0 0 1 15 5H17A1 1 0 0 1 18 6Z", motion: { fx: "there", scale: 0.9 } },
    { d: "M10 9.5V14.5A1 1 0 0 1 9 15.5H7A1 1 0 0 1 6 14.5V9.5A1 1 0 0 1 7 8.5H9A1 1 0 0 1 10 9.5Z", motion: { fx: "there", scale: 0.9 } },
  ],
});

/** The objects slide a step to the edge they align to and back. */
export const AlignObjectsBottomIcon = /*#__PURE__*/ createIcon({
  name: "align-objects-bottom",
  motion: "nudge",
  parts: [
    { d: "M3 20H21" },
    { d: "M6 16V6A1 1 0 0 1 7 5H9A1 1 0 0 1 10 6V16A1 1 0 0 1 9 17H7A1 1 0 0 1 6 16Z", motion: { fx: "there", y: 1 } },
    { d: "M14 16V11A1 1 0 0 1 15 10H17A1 1 0 0 1 18 11V16A1 1 0 0 1 17 17H15A1 1 0 0 1 14 16Z", motion: { fx: "there", y: 1 } },
  ],
});

/** The edges step out a little and back. */
export const DistributeHorizontalIcon = /*#__PURE__*/ createIcon({
  name: "distribute-horizontal",
  motion: "nudge",
  parts: [
    { d: "M3 3L3 21", motion: { fx: "there", x: -0.75 } },
    { d: "M11 7L13 7A2 2 0 0 1 15 9L15 15A2 2 0 0 1 13 17L11 17A2 2 0 0 1 9 15L9 9A2 2 0 0 1 11 7Z" },
    { d: "M21 3L21 21", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The edges step out a little and back. */
export const DistributeVerticalIcon = /*#__PURE__*/ createIcon({
  name: "distribute-vertical",
  motion: "nudge",
  parts: [
    { d: "M21 3H3", motion: { fx: "there", y: -0.75 } },
    { d: "M17 11V13A2 2 0 0 1 15 15H9A2 2 0 0 1 7 13V11A2 2 0 0 1 9 9H15A2 2 0 0 1 17 11Z" },
    { d: "M21 21H3", motion: { fx: "there", y: 0.75 } },
  ],
});

/** Every glyph of the family, by name. */
export const designIcons = {
  layers: LayersIcon,
  palette: PaletteIcon,
  eyedropper: EyedropperIcon,
  "pen-tool": PenToolIcon,
  bezier: BezierIcon,
  vector: VectorIcon,
  shapes: ShapesIcon,
  frame: FrameIcon,
  crop: CropIcon,
  "scale-tool": ScaleToolIcon,
  "align-objects-left": AlignObjectsLeftIcon,
  "align-objects-center": AlignObjectsCenterIcon,
  "align-objects-right": AlignObjectsRightIcon,
  "align-objects-top": AlignObjectsTopIcon,
  "align-objects-middle": AlignObjectsMiddleIcon,
  "align-objects-bottom": AlignObjectsBottomIcon,
  "distribute-horizontal": DistributeHorizontalIcon,
  "distribute-vertical": DistributeVerticalIcon,
} as const;
