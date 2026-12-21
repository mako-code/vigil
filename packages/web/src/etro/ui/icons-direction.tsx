"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the direction family. Add the item again to update it.
import { defineForms } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 4 states: right (arrow-right), down (arrow-down), left (arrow-left), up (arrow-up). */
export const arrow = /*#__PURE__*/ defineForms("arrow", {
  right: ["M4 12H20", "M14 6L20 12L14 18"],
  down: { strokes: ["M4 12H20", "M14 6L20 12L14 18"], rotate: 90 },
  left: { strokes: ["M4 12H20", "M14 6L20 12L14 18"], rotate: 180 },
  up: { strokes: ["M4 12H20", "M14 6L20 12L14 18"], rotate: -90 },
});

/** One icon in 4 states: down (caret-down), left (caret-left), up (caret-up), right (caret-right). */
export const caret = /*#__PURE__*/ defineForms("caret", {
  down: ["M5 9H19L12 16Z"],
  left: { strokes: ["M5 9H19L12 16Z"], rotate: 90 },
  up: { strokes: ["M5 9H19L12 16Z"], rotate: 180 },
  right: { strokes: ["M5 9H19L12 16Z"], rotate: -90 },
});

// ---------------------------------------------------------------- glyphs

/** The arrow leans up and returns. */
export const ArrowUpIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M12 20V4" },
    { d: "M6 10L12 4L18 10", accent: true },
  ],
});

/** The arrow leans right and returns. */
export const ArrowRightIcon = /*#__PURE__*/ createIcon({
  name: "arrow-right",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M4 12H20" },
    { d: "M14 6L20 12L14 18", accent: true },
  ],
});

/** The arrow leans down and returns. */
export const ArrowDownIcon = /*#__PURE__*/ createIcon({
  name: "arrow-down",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M12 4V20" },
    { d: "M18 14L12 20L6 14", accent: true },
  ],
});

/** The arrow leans left and returns. */
export const ArrowLeftIcon = /*#__PURE__*/ createIcon({
  name: "arrow-left",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M20 12H4" },
    { d: "M10 18L4 12L10 6", accent: true },
  ],
});

/** The arrow leans to the corner and returns. */
export const ArrowUpRightIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up-right",
  motion: "nudge",
  nudge: [0.75, -0.75],
  parts: [
    { d: "M6 18L18 6" },
    { d: "M9 6H18V15", accent: true },
  ],
});

/** The arrow leans to the corner and returns. */
export const ArrowDownRightIcon = /*#__PURE__*/ createIcon({
  name: "arrow-down-right",
  motion: "nudge",
  nudge: [0.75, 0.75],
  parts: [
    { d: "M6 6L18 18" },
    { d: "M18 9V18H9", accent: true },
  ],
});

/** The arrow leans to the corner and returns. */
export const ArrowDownLeftIcon = /*#__PURE__*/ createIcon({
  name: "arrow-down-left",
  motion: "nudge",
  nudge: [-0.75, 0.75],
  parts: [
    { d: "M18 6L6 18" },
    { d: "M15 18H6V9", accent: true },
  ],
});

/** The arrow leans to the corner and returns. */
export const ArrowUpLeftIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up-left",
  motion: "nudge",
  nudge: [-0.75, -0.75],
  parts: [
    { d: "M18 18L6 6" },
    { d: "M6 15V6H15", accent: true },
  ],
});

/** The arrow leans down and returns. */
export const ArrowBigDownIcon = /*#__PURE__*/ createIcon({
  name: "arrow-big-down",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M12 21L4 13H9V4H15V13H20Z" },
  ],
});

/** The arrow leans left and returns. */
export const ArrowBigLeftIcon = /*#__PURE__*/ createIcon({
  name: "arrow-big-left",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M3 12L11 4V9H20V15H11V20Z" },
  ],
});

/** The arrow leans right and returns. */
export const ArrowBigRightIcon = /*#__PURE__*/ createIcon({
  name: "arrow-big-right",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M21 12L13 20V15H4V9H13V4Z" },
  ],
});

/** The arrow leans up and returns. */
export const ArrowBigUpIcon = /*#__PURE__*/ createIcon({
  name: "arrow-big-up",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M12 3L20 11H15V20H9V11H4Z" },
  ],
});

/** The arrow leans down inside the ring. */
export const ArrowDownCircleIcon = /*#__PURE__*/ createIcon({
  name: "arrow-down-circle",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M12 8V16" },
    { d: "M15 13L12 16L9 13", accent: true },
  ],
});

/** The arrow leaves the line and returns. */
export const ArrowDownFromLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-down-from-line",
  motion: "nudge",
  parts: [
    { d: "M19 4H5" },
    { d: "M12 8V21", motion: { fx: "there", y: 1.5 } },
    { d: "M17 16L12 21L7 16", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The arrow leans down inside the box. */
export const ArrowDownSquareIcon = /*#__PURE__*/ createIcon({
  name: "arrow-down-square",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M12 8V16" },
    { d: "M15 13L12 16L9 13", accent: true },
  ],
});

/** The arrow runs up to the line and returns. */
export const ArrowDownToLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-down-to-line",
  motion: "nudge",
  parts: [
    { d: "M19 20H5" },
    { d: "M12 3V16", motion: { fx: "there", y: 1.5 } },
    { d: "M17 11L12 16L7 11", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The arrow leans left inside the ring. */
export const ArrowLeftCircleIcon = /*#__PURE__*/ createIcon({
  name: "arrow-left-circle",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M16 12H8" },
    { d: "M11 15L8 12L11 9", accent: true },
  ],
});

/** The arrow leaves the line and returns. */
export const ArrowLeftFromLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-left-from-line",
  motion: "nudge",
  parts: [
    { d: "M20 19V5" },
    { d: "M16 12H3", motion: { fx: "there", x: -1.5 } },
    { d: "M8 17L3 12L8 7", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The two heads part and return. */
export const ArrowLeftRightIcon = /*#__PURE__*/ createIcon({
  name: "arrow-left-right",
  motion: "nudge",
  parts: [
    { d: "M4 12H20" },
    { d: "M8 8L4 12L8 16", motion: { fx: "there", x: -1 } },
    { d: "M16 8L20 12L16 16", motion: { fx: "there", x: 1 } },
  ],
});

/** The arrow leans left inside the box. */
export const ArrowLeftSquareIcon = /*#__PURE__*/ createIcon({
  name: "arrow-left-square",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M16 12H8" },
    { d: "M11 15L8 12L11 9", accent: true },
  ],
});

/** The arrow runs up to the line and returns. */
export const ArrowLeftToLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-left-to-line",
  motion: "nudge",
  parts: [
    { d: "M4 19V5" },
    { d: "M21 12H8", motion: { fx: "there", x: -1.5 } },
    { d: "M13 17L8 12L13 7", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The arrow leans right inside the ring. */
export const ArrowRightCircleIcon = /*#__PURE__*/ createIcon({
  name: "arrow-right-circle",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M8 12H16" },
    { d: "M13 9L16 12L13 15", accent: true },
  ],
});

/** The arrow leaves the line and returns. */
export const ArrowRightFromLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-right-from-line",
  motion: "nudge",
  parts: [
    { d: "M4 5V19" },
    { d: "M8 12H21", motion: { fx: "there", x: 1.5 } },
    { d: "M16 7L21 12L16 17", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The arrow leans right inside the box. */
export const ArrowRightSquareIcon = /*#__PURE__*/ createIcon({
  name: "arrow-right-square",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M8 12H16" },
    { d: "M13 9L16 12L13 15", accent: true },
  ],
});

/** The arrow runs up to the line and returns. */
export const ArrowRightToLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-right-to-line",
  motion: "nudge",
  parts: [
    { d: "M20 5V19" },
    { d: "M3 12H16", motion: { fx: "there", x: 1.5 } },
    { d: "M11 7L16 12L11 17", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The arrow leans up inside the ring. */
export const ArrowUpCircleIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up-circle",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M12 16V8" },
    { d: "M9 11L12 8L15 11", accent: true },
  ],
});

/** The two heads part and return. */
export const ArrowUpDownIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up-down",
  motion: "nudge",
  parts: [
    { d: "M12 4V20" },
    { d: "M16 8L12 4L8 8", motion: { fx: "there", y: -1 } },
    { d: "M16 16L12 20L8 16", motion: { fx: "there", y: 1 } },
  ],
});

/** The arrow leaves the line and returns. */
export const ArrowUpFromLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up-from-line",
  motion: "nudge",
  parts: [
    { d: "M5 20H19" },
    { d: "M12 16V3", motion: { fx: "there", y: -1.5 } },
    { d: "M7 8L12 3L17 8", motion: { fx: "there", y: -1.5 } },
  ],
});

/** The arrow leans up inside the box. */
export const ArrowUpSquareIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up-square",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M12 16V8" },
    { d: "M9 11L12 8L15 11", accent: true },
  ],
});

/** The arrow runs up to the line and returns. */
export const ArrowUpToLineIcon = /*#__PURE__*/ createIcon({
  name: "arrow-up-to-line",
  motion: "nudge",
  parts: [
    { d: "M5 4H19" },
    { d: "M12 21V8", motion: { fx: "there", y: -1.5 } },
    { d: "M7 13L12 8L17 13", motion: { fx: "there", y: -1.5 } },
  ],
});

/** The four arrows step in toward the middle and return. */
export const ArrowsInIcon = /*#__PURE__*/ createIcon({
  name: "arrows-in",
  motion: "nudge",
  parts: [
    { d: "M20 4L14 10", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M14 5V10H19", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M20 20L14 14", motion: { fx: "there", x: -1, y: -1 } },
    { d: "M19 14H14V19", motion: { fx: "there", x: -1, y: -1 } },
    { d: "M4 20L10 14", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M10 19V14H5", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M4 4L10 10", motion: { fx: "there", x: 1, y: 1 } },
    { d: "M5 10H10V5", motion: { fx: "there", x: 1, y: 1 } },
  ],
});

/** The two arrows close on the line and return. */
export const ArrowsInHorizontalIcon = /*#__PURE__*/ createIcon({
  name: "arrows-in-horizontal",
  motion: "nudge",
  parts: [
    { d: "M12 4V20" },
    { d: "M3 12H9", motion: { fx: "there", x: 1, y: 0 } },
    { d: "M6 9L9 12L6 15", motion: { fx: "there", x: 1, y: 0 } },
    { d: "M21 12H15", motion: { fx: "there", x: -1, y: 0 } },
    { d: "M18 9L15 12L18 15", motion: { fx: "there", x: -1, y: 0 } },
  ],
});

/** The two arrows close on the line and return. */
export const ArrowsInVerticalIcon = /*#__PURE__*/ createIcon({
  name: "arrows-in-vertical",
  motion: "nudge",
  parts: [
    { d: "M20 12H4" },
    { d: "M12 3V9", motion: { fx: "there", y: 1 } },
    { d: "M15 6L12 9L9 6", motion: { fx: "there", y: 1 } },
    { d: "M12 21V15", motion: { fx: "there", y: -1 } },
    { d: "M15 18L12 15L9 18", motion: { fx: "there", y: -1 } },
  ],
});

/** The four arrows step out to their corners and return. */
export const ArrowsOutIcon = /*#__PURE__*/ createIcon({
  name: "arrows-out",
  motion: "nudge",
  parts: [
    { d: "M14 10L20 4", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M15 4H20V9", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M14 14L20 20", motion: { fx: "there", x: 1, y: 1 } },
    { d: "M20 15V20H15", motion: { fx: "there", x: 1, y: 1 } },
    { d: "M10 14L4 20", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M9 20H4V15", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M10 10L4 4", motion: { fx: "there", x: -1, y: -1 } },
    { d: "M4 9V4H9", motion: { fx: "there", x: -1, y: -1 } },
  ],
});

/** The two arrows leave the line and return. */
export const ArrowsOutHorizontalIcon = /*#__PURE__*/ createIcon({
  name: "arrows-out-horizontal",
  motion: "nudge",
  parts: [
    { d: "M12 4V20" },
    { d: "M9 12H3", motion: { fx: "there", x: -1, y: 0 } },
    { d: "M6 9L3 12L6 15", motion: { fx: "there", x: -1, y: 0 } },
    { d: "M15 12H21", motion: { fx: "there", x: 1, y: 0 } },
    { d: "M18 9L21 12L18 15", motion: { fx: "there", x: 1, y: 0 } },
  ],
});

/** The two arrows leave the line and return. */
export const ArrowsOutVerticalIcon = /*#__PURE__*/ createIcon({
  name: "arrows-out-vertical",
  motion: "nudge",
  parts: [
    { d: "M20 12H4" },
    { d: "M12 9V3", motion: { fx: "there", y: -1 } },
    { d: "M15 6L12 3L9 6", motion: { fx: "there", y: -1 } },
    { d: "M12 15V21", motion: { fx: "there", y: 1 } },
    { d: "M15 18L12 21L9 18", motion: { fx: "there", y: 1 } },
  ],
});

/** The caret dips and returns. */
export const CaretDownIcon = /*#__PURE__*/ createIcon({
  name: "caret-down",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M5 9H19L12 16Z" },
  ],
});

/** The caret leans left and returns. */
export const CaretLeftIcon = /*#__PURE__*/ createIcon({
  name: "caret-left",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M15 5V19L8 12Z" },
  ],
});

/** The caret leans right and returns. */
export const CaretRightIcon = /*#__PURE__*/ createIcon({
  name: "caret-right",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M9 19V5L16 12Z" },
  ],
});

/** The caret rises and returns. */
export const CaretUpIcon = /*#__PURE__*/ createIcon({
  name: "caret-up",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M19 15H5L12 8Z" },
  ],
});

/** The arrow turns the corner and steps right. */
export const CornerDownRightIcon = /*#__PURE__*/ createIcon({
  name: "corner-down-right",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M5 5V12A3 3 0 0 0 8 15H19" },
    { d: "M14 10L19 15L14 20", accent: true },
  ],
});

/** The arrow turns the corner and steps down. */
export const CornerLeftDownIcon = /*#__PURE__*/ createIcon({
  name: "corner-left-down",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M19 5H12A3 3 0 0 0 9 8V19" },
    { d: "M14 14L9 19L4 14", accent: true },
  ],
});

/** The arrow turns the corner and steps up. */
export const CornerLeftUpIcon = /*#__PURE__*/ createIcon({
  name: "corner-left-up",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M19 19H12A3 3 0 0 1 9 16V5" },
    { d: "M14 10L9 5L4 10", accent: true },
  ],
});

/** The arrow turns the corner and steps down. */
export const CornerRightDownIcon = /*#__PURE__*/ createIcon({
  name: "corner-right-down",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M5 5H12A3 3 0 0 1 15 8V19" },
    { d: "M10 14L15 19L20 14", accent: true },
  ],
});

/** The arrow turns the corner and steps up. */
export const CornerRightUpIcon = /*#__PURE__*/ createIcon({
  name: "corner-right-up",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M5 19H12A3 3 0 0 0 15 16V5" },
    { d: "M10 10L15 5L20 10", accent: true },
  ],
});

/** The arrow turns the corner and steps left. */
export const CornerUpLeftIcon = /*#__PURE__*/ createIcon({
  name: "corner-up-left",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M19 19V12A3 3 0 0 0 16 9H5" },
    { d: "M10 14L5 9L10 4", accent: true },
  ],
});

/** The arrow turns the corner and steps right. */
export const CornerUpRightIcon = /*#__PURE__*/ createIcon({
  name: "corner-up-right",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M5 19V12A3 3 0 0 1 8 9H19" },
    { d: "M14 14L19 9L14 4", accent: true },
  ],
});

/** The arrow steps left into the line. */
export const EnterIcon = /*#__PURE__*/ createIcon({
  name: "enter",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M19 5V12A3 3 0 0 1 16 15H5" },
    { d: "M10 10L5 15L10 20", accent: true },
  ],
});

/** The arrow leaves through the open corner of the frame. */
export const ExternalIcon = /*#__PURE__*/ createIcon({
  name: "external",
  motion: "nudge",
  parts: [
    { d: "M11 5H7A3 3 0 0 0 4 8V17A3 3 0 0 0 7 20H16A3 3 0 0 0 19 17V13" },
    { d: "M11 13L20 4", motion: { fx: "there", x: 1.5, y: -1.5 } },
    { d: "M14 4H20V10", motion: { fx: "there", x: 1.5, y: -1.5 } },
  ],
});

/** The arrow passes the door. */
export const LogInIcon = /*#__PURE__*/ createIcon({
  name: "log-in",
  motion: "nudge",
  parts: [
    { d: "M3 12H14", motion: { fx: "there", x: 2 } },
    { d: "M9 7L14 12L9 17", motion: { fx: "there", x: 2 } },
    { d: "M14 3H18A3 3 0 0 1 21 6V18A3 3 0 0 1 18 21H14" },
  ],
});

/** The arrow leaves by the door. */
export const LogOutIcon = /*#__PURE__*/ createIcon({
  name: "log-out",
  motion: "nudge",
  parts: [
    { d: "M9 12H21", motion: { fx: "there", x: 2 } },
    { d: "M16 7L21 12L16 17", motion: { fx: "there", x: 2 } },
    { d: "M10 3H6A3 3 0 0 0 3 6V18A3 3 0 0 0 6 21H10" },
  ],
});

/** Two lines write on and meet in one. */
export const MergeIcon = /*#__PURE__*/ createIcon({
  name: "merge",
  motion: "draw",
  parts: [
    { d: "M4 6H7C10 6 10 12 13 12", motion: { fx: "draw", order: 0 } },
    { d: "M4 18H7C10 18 10 12 13 12", motion: { fx: "draw", order: 0 } },
    { d: "M13 12H20", motion: { fx: "draw", order: 1 } },
    { d: "M16 8L20 12L16 16", motion: { fx: "arrive", x: -2, opacity: 0, order: 4 } },
  ],
});

/** The four heads step outward and return. */
export const MoveIcon = /*#__PURE__*/ createIcon({
  name: "move",
  motion: "nudge",
  parts: [
    { d: "M12 3V21" },
    { d: "M3 12H21" },
    { d: "M9 6L12 3L15 6", motion: { fx: "there", y: -1 } },
    { d: "M18 9L21 12L18 15", motion: { fx: "there", x: 1 } },
    { d: "M15 18L12 21L9 18", motion: { fx: "there", y: 1 } },
    { d: "M6 15L3 12L6 9", motion: { fx: "there", x: -1 } },
  ],
});

/** The curl turns on the way it was going. */
export const RedoIcon = /*#__PURE__*/ createIcon({
  name: "redo",
  motion: "nudge",
  parts: [
    { d: "M15 5L20 10L15 15", motion: { fx: "there", rotate: 14 } },
    { d: "M20 10H10A5 5 0 0 0 10 20H14", motion: { fx: "there", rotate: 14 } },
  ],
});

/** The line writes on and parts in two. */
export const SplitIcon = /*#__PURE__*/ createIcon({
  name: "split",
  motion: "draw",
  parts: [
    { d: "M4 12H8", motion: { fx: "draw", order: 0 } },
    { d: "M8 12C11 12 11 6 14 6H20", motion: { fx: "draw", order: 1 } },
    { d: "M8 12C11 12 11 18 14 18H20", motion: { fx: "draw", order: 1 } },
    { d: "M17 3L20 6L17 9", motion: { fx: "arrive", x: -2, opacity: 0, order: 4 } },
    { d: "M17 15L20 18L17 21", motion: { fx: "arrive", x: -2, opacity: 0, order: 4 } },
  ],
});

/** The two arrows pass each other and return. */
export const SwapHorizontalIcon = /*#__PURE__*/ createIcon({
  name: "swap-horizontal",
  motion: "nudge",
  parts: [
    { d: "M4 8H20", motion: { fx: "there", x: 1.5 } },
    { d: "M16 4L20 8L16 12", motion: { fx: "there", x: 1.5 } },
    { d: "M20 16H4", motion: { fx: "there", x: -1.5 } },
    { d: "M8 12L4 16L8 20", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The two arrows pass each other and return. */
export const SwapVerticalIcon = /*#__PURE__*/ createIcon({
  name: "swap-vertical",
  motion: "nudge",
  parts: [
    { d: "M16 4V20", motion: { fx: "there", y: 1.5 } },
    { d: "M20 16L16 20L12 16", motion: { fx: "there", y: 1.5 } },
    { d: "M8 20V4", motion: { fx: "there", y: -1.5 } },
    { d: "M12 8L8 4L4 8", motion: { fx: "there", y: -1.5 } },
  ],
});

/** The head drops into its turn and returns. */
export const UTurnLeftIcon = /*#__PURE__*/ createIcon({
  name: "u-turn-left",
  motion: "nudge",
  parts: [
    { d: "M18 20V9A5 5 0 0 0 8 9V19" },
    { d: "M3 14L8 19L13 14", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The head drops into its turn and returns. */
export const UTurnRightIcon = /*#__PURE__*/ createIcon({
  name: "u-turn-right",
  motion: "nudge",
  parts: [
    { d: "M6 20V9A5 5 0 0 1 16 9V19" },
    { d: "M21 14L16 19L11 14", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The curl turns back the way it came. */
export const UndoIcon = /*#__PURE__*/ createIcon({
  name: "undo",
  motion: "nudge",
  parts: [
    { d: "M9 5L4 10L9 15", motion: { fx: "there", rotate: -14 } },
    { d: "M4 10H14A5 5 0 0 1 14 20H10", motion: { fx: "there", rotate: -14 } },
  ],
});

/** Every glyph of the family, by name. */
export const directionIcons = {
  "arrow-up": ArrowUpIcon,
  "arrow-right": ArrowRightIcon,
  "arrow-down": ArrowDownIcon,
  "arrow-left": ArrowLeftIcon,
  "arrow-up-right": ArrowUpRightIcon,
  "arrow-down-right": ArrowDownRightIcon,
  "arrow-down-left": ArrowDownLeftIcon,
  "arrow-up-left": ArrowUpLeftIcon,
  "arrow-big-down": ArrowBigDownIcon,
  "arrow-big-left": ArrowBigLeftIcon,
  "arrow-big-right": ArrowBigRightIcon,
  "arrow-big-up": ArrowBigUpIcon,
  "arrow-down-circle": ArrowDownCircleIcon,
  "arrow-down-from-line": ArrowDownFromLineIcon,
  "arrow-down-square": ArrowDownSquareIcon,
  "arrow-down-to-line": ArrowDownToLineIcon,
  "arrow-left-circle": ArrowLeftCircleIcon,
  "arrow-left-from-line": ArrowLeftFromLineIcon,
  "arrow-left-right": ArrowLeftRightIcon,
  "arrow-left-square": ArrowLeftSquareIcon,
  "arrow-left-to-line": ArrowLeftToLineIcon,
  "arrow-right-circle": ArrowRightCircleIcon,
  "arrow-right-from-line": ArrowRightFromLineIcon,
  "arrow-right-square": ArrowRightSquareIcon,
  "arrow-right-to-line": ArrowRightToLineIcon,
  "arrow-up-circle": ArrowUpCircleIcon,
  "arrow-up-down": ArrowUpDownIcon,
  "arrow-up-from-line": ArrowUpFromLineIcon,
  "arrow-up-square": ArrowUpSquareIcon,
  "arrow-up-to-line": ArrowUpToLineIcon,
  "arrows-in": ArrowsInIcon,
  "arrows-in-horizontal": ArrowsInHorizontalIcon,
  "arrows-in-vertical": ArrowsInVerticalIcon,
  "arrows-out": ArrowsOutIcon,
  "arrows-out-horizontal": ArrowsOutHorizontalIcon,
  "arrows-out-vertical": ArrowsOutVerticalIcon,
  "caret-down": CaretDownIcon,
  "caret-left": CaretLeftIcon,
  "caret-right": CaretRightIcon,
  "caret-up": CaretUpIcon,
  "corner-down-right": CornerDownRightIcon,
  "corner-left-down": CornerLeftDownIcon,
  "corner-left-up": CornerLeftUpIcon,
  "corner-right-down": CornerRightDownIcon,
  "corner-right-up": CornerRightUpIcon,
  "corner-up-left": CornerUpLeftIcon,
  "corner-up-right": CornerUpRightIcon,
  enter: EnterIcon,
  external: ExternalIcon,
  "log-in": LogInIcon,
  "log-out": LogOutIcon,
  merge: MergeIcon,
  move: MoveIcon,
  redo: RedoIcon,
  split: SplitIcon,
  "swap-horizontal": SwapHorizontalIcon,
  "swap-vertical": SwapVerticalIcon,
  "u-turn-left": UTurnLeftIcon,
  "u-turn-right": UTurnRightIcon,
  undo: UndoIcon,
} as const;
