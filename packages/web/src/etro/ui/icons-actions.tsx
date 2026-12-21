"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the actions family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: link, unlink. */
export const link = /*#__PURE__*/ defineForms("link", {
  link: ["M10 8H7A4 4 0 0 0 7 16H10", "M14 8H17A4 4 0 0 1 17 16H14", "M8 12H16", mote(12, 5), mote(12, 19)],
  unlink: ["M9 8H6A4 4 0 0 0 6 16H9", "M15 8H18A4 4 0 0 1 18 16H15", mote(12, 12), "M12 4V6", "M12 18V20"],
});

/** One icon in 2 states: plug, unplug. */
export const plug = /*#__PURE__*/ defineForms("plug", {
  plug: ["M10 2.5L10 6.5", "M14 2.5L14 6.5", "M7.692 6.5H18V10C18 12.198 16.819 14.119 15.057 15.164", "M15.057 15.164C14.161 15.695 13.116 16 12 16C8.686 16 6 13.314 6 10V6.5H7.692", "M12 16L12 21.5", mote(3, 3)],
  unplug: ["M10 2.5L10 6.5", "M14 2.5L14 6.5", "M9.385 6.5H18V10C18 11.432 17.499 12.746 16.662 13.777", "M13.027 15.912C12.694 15.97 12.35 16 12 16C8.686 16 6 13.314 6 10V8.885", "M12 16L12 21.5", "M3 3L21 21"],
});

// ---------------------------------------------------------------- glyphs

/** The lid lifts on its left hinge and closes again. */
export const TrashIcon = /*#__PURE__*/ createIcon({
  name: "trash",
  motion: "nudge",
  parts: [
    { d: "M10 10.5V16.5" },
    { d: "M14 10.5V16.5" },
    { d: "M6 6L7 19.2A2 2 0 0 0 9 21H15A2 2 0 0 0 17 19.2L18 6", solid: true },
    { d: "M4 6H20", motion: { fx: "there", y: -1.5, rotate: -7, origin: [4, 6] } },
    { d: "M9 6V4.5A1.5 1.5 0 0 1 10.5 3H13.5A1.5 1.5 0 0 1 15 4.5V6", motion: { fx: "there", y: -1.5, rotate: -7, origin: [4, 6] } },
  ],
});

/** The pencil writes the line under itself. */
export const PencilIcon = /*#__PURE__*/ createIcon({
  name: "pencil",
  motion: "draw",
  parts: [
    { d: "M15.5 4.5L19.5 8.5L8.5 19.5L3.5 20.5L4.5 15.5Z" },
    { d: "M13 7L17 11" },
    { d: "M13 20.5H20", motion: { fx: "draw" } },
  ],
});

/** The lid drops onto the box. */
export const ArchiveIcon = /*#__PURE__*/ createIcon({
  name: "archive",
  motion: "nudge",
  parts: [
    { d: "M4 4L20 4A1 1 0 0 1 21 5L21 8A1 1 0 0 1 20 9L4 9A1 1 0 0 1 3 8L3 5A1 1 0 0 1 4 4Z", motion: { fx: "arrive", y: -2.5 } },
    { d: "M5 9V18A2 2 0 0 0 7 20H17A2 2 0 0 0 19 18V9", solid: true },
    { d: "M10 13H14" },
  ],
});

/** Two links write out from the node they share. */
export const ShareIcon = /*#__PURE__*/ createIcon({
  name: "share",
  motion: "draw",
  parts: [
    { d: "M18 2C19.657 2 21 3.343 21 5C21 6.657 19.657 8 18 8C16.343 8 15 6.657 15 5C15 3.343 16.343 2 18 2" },
    { d: "M6 9C7.657 9 9 10.343 9 12C9 13.657 7.657 15 6 15C4.343 15 3 13.657 3 12C3 10.343 4.343 9 6 9" },
    { d: "M18 16C19.657 16 21 17.343 21 19C21 20.657 19.657 22 18 22C16.343 22 15 20.657 15 19C15 17.343 16.343 16 18 16" },
    { d: "M8.59 10.49L15.41 6.51", motion: { fx: "draw", order: 0 } },
    { d: "M8.59 13.51L15.42 17.49", motion: { fx: "draw", order: 1 } },
  ],
});

/** The halves press together and ease back. */
export const LinkIcon = /*#__PURE__*/ createIcon({
  name: "link",
  motion: "nudge",
  parts: [
    { d: "M10 8H7A4 4 0 0 0 7 16H10", motion: { fx: "there", x: 0.75 } },
    { d: "M14 8H17A4 4 0 0 1 17 16H14", motion: { fx: "there", x: -0.75 } },
    { d: "M8 12H16" },
  ],
});

/** The halves ease apart. */
export const UnlinkIcon = /*#__PURE__*/ createIcon({
  name: "unlink",
  motion: "nudge",
  parts: [
    { d: "M9 8H6A4 4 0 0 0 6 16H9", motion: { fx: "there", x: -0.75 } },
    { d: "M15 8H18A4 4 0 0 1 18 16H15", motion: { fx: "there", x: 0.75 } },
    { d: "M12 4V6" },
    { d: "M12 18V20" },
  ],
});

/** The code's modules write on, one after another. */
export const QrCodeIcon = /*#__PURE__*/ createIcon({
  name: "qr-code",
  motion: "draw",
  parts: [
    { d: "M4 3L9 3A1 1 0 0 1 10 4L10 9A1 1 0 0 1 9 10L4 10A1 1 0 0 1 3 9L3 4A1 1 0 0 1 4 3Z" },
    { d: "M6.5 6.5L6.51 6.5" },
    { d: "M15 3L20 3A1 1 0 0 1 21 4L21 9A1 1 0 0 1 20 10L15 10A1 1 0 0 1 14 9L14 4A1 1 0 0 1 15 3Z" },
    { d: "M17.5 6.5L17.51 6.5" },
    { d: "M4 14L9 14A1 1 0 0 1 10 15L10 20A1 1 0 0 1 9 21L4 21A1 1 0 0 1 3 20L3 15A1 1 0 0 1 4 14Z" },
    { d: "M6.5 17.5L6.51 17.5" },
    { d: "M14 14V17", motion: { fx: "draw", order: 0 } },
    { d: "M17 14H21", motion: { fx: "draw", order: 1 } },
    { d: "M17.5 17.5L17.51 17.5", motion: { fx: "draw", order: 2 } },
    { d: "M21 17.5V21", motion: { fx: "draw", order: 3 } },
    { d: "M14 21H18", motion: { fx: "draw", order: 4 } },
  ],
});

/** The blades close on their pivot and open again. */
export const ScissorsIcon = /*#__PURE__*/ createIcon({
  name: "scissors",
  motion: "nudge",
  parts: [
    { d: "M6 3C7.657 3 9 4.343 9 6C9 7.657 7.657 9 6 9C4.343 9 3 7.657 3 6C3 4.343 4.343 3 6 3", motion: { fx: "there", rotate: -8 } },
    { d: "M8.12 8.12L12 12", motion: { fx: "there", rotate: -8 } },
    { d: "M14.8 14.8L20 20", motion: { fx: "there", rotate: -8 } },
    { d: "M6 15C7.657 15 9 16.343 9 18C9 19.657 7.657 21 6 21C4.343 21 3 19.657 3 18C3 16.343 4.343 15 6 15", motion: { fx: "there", rotate: 8 } },
    { d: "M20 4L8.12 15.88", motion: { fx: "there", rotate: 8 } },
  ],
});

/** The cog makes a sixth of a turn and holds it. */
export const SettingsIcon = /*#__PURE__*/ createIcon({
  name: "settings",
  motion: "turn",
  parts: [
    { d: "M9.75 2.26A10 10 0 0 1 14.25 2.26L14.81 5.05A7.5 7.5 0 0 1 16.62 6.09L19.31 5.18A10 10 0 0 1 21.56 9.08L19.43 10.96A7.5 7.5 0 0 1 19.43 13.04L21.56 14.92A10 10 0 0 1 19.31 18.82L16.62 17.91A7.5 7.5 0 0 1 14.81 18.95L14.25 21.74A10 10 0 0 1 9.75 21.74L9.19 18.95A7.5 7.5 0 0 1 7.38 17.91L4.69 18.82A10 10 0 0 1 2.44 14.92L4.57 13.04A7.5 7.5 0 0 1 4.57 10.96L2.44 9.08A10 10 0 0 1 4.69 5.18L7.38 6.09A7.5 7.5 0 0 1 9.19 5.05L9.75 2.26Z", motion: { fx: "hold", rotate: 60 } },
    { d: "M12 9C13.657 9 15 10.343 15 12C15 13.657 13.657 15 12 15C10.343 15 9 13.657 9 12C9 10.343 10.343 9 12 9" },
  ],
});

/** Each knob slides along its track and comes back. */
export const SlidersIcon = /*#__PURE__*/ createIcon({
  name: "sliders",
  motion: "nudge",
  parts: [
    { d: "M4 8H6.5" },
    { d: "M11.5 8H20" },
    { d: "M9 5.5C10.381 5.5 11.5 6.619 11.5 8C11.5 9.381 10.381 10.5 9 10.5C7.619 10.5 6.5 9.381 6.5 8C6.5 6.619 7.619 5.5 9 5.5", motion: { fx: "there", x: 2, order: 0 } },
    { d: "M4 16H12.5" },
    { d: "M17.5 16H20" },
    { d: "M15 13.5C16.381 13.5 17.5 14.619 17.5 16C17.5 17.381 16.381 18.5 15 18.5C13.619 18.5 12.5 17.381 12.5 16C12.5 14.619 13.619 13.5 15 13.5", motion: { fx: "there", x: -2, order: 1 } },
  ],
});

/** The dots lift in turn. */
export const MoreIcon = /*#__PURE__*/ createIcon({
  name: "more",
  motion: "nudge",
  parts: [
    { d: "M5 11C5.552 11 6 11.448 6 12C6 12.552 5.552 13 5 13C4.448 13 4 12.552 4 12C4 11.448 4.448 11 5 11", motion: { fx: "there", y: -2, order: 0 } },
    { d: "M12 11C12.552 11 13 11.448 13 12C13 12.552 12.552 13 12 13C11.448 13 11 12.552 11 12C11 11.448 11.448 11 12 11", motion: { fx: "there", y: -2, order: 1 } },
    { d: "M19 11C19.552 11 20 11.448 20 12C20 12.552 19.552 13 19 13C18.448 13 18 12.552 18 12C18 11.448 18.448 11 19 11", motion: { fx: "there", y: -2, order: 2 } },
  ],
});

/** The arrow rises out of the box a step and returns. */
export const ArchiveRestoreIcon = /*#__PURE__*/ createIcon({
  name: "archive-restore",
  motion: "nudge",
  parts: [
    { d: "M4 4L20 4A1 1 0 0 1 21 5L21 8A1 1 0 0 1 20 9L4 9A1 1 0 0 1 3 8L3 5A1 1 0 0 1 4 4Z" },
    { d: "M5 9V18A2 2 0 0 0 7 20H17A2 2 0 0 0 19 18V9", solid: true },
    { d: "M12 18L12 12.5", motion: { fx: "there", y: -1 } },
    { d: "M9.5 15L12 12.5L14.5 15", motion: { fx: "there", y: -1 } },
  ],
});

/** The arrow leaves the tray a step and returns. */
export const ExportIcon = /*#__PURE__*/ createIcon({
  name: "export",
  motion: "nudge",
  parts: [
    { d: "M4 13V18A2 2 0 0 0 6 20H18A2 2 0 0 0 20 18V13" },
    { d: "M9 14L18 5", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M12 5H18V11", motion: { fx: "there", x: 1, y: -1 } },
  ],
});

/** The mirror image flips across the line. */
export const FlipHorizontalIcon = /*#__PURE__*/ createIcon({
  name: "flip-horizontal",
  motion: "nudge",
  parts: [
    { d: "M9.5 6L2.5 18H9.5Z" },
    { d: "M12 4L12.01 4" },
    { d: "M12 8L12.01 8" },
    { d: "M12 12L12.01 12" },
    { d: "M12 16L12.01 16" },
    { d: "M12 20L12.01 20" },
    { d: "M14.5 6L21.5 18H14.5Z", dim: 0.5, motion: { fx: "arrive", x: -2, opacity: 0 } },
  ],
});

/** The hammer strikes a step and lifts. */
export const HammerIcon = /*#__PURE__*/ createIcon({
  name: "hammer",
  motion: "nudge",
  parts: [
    { d: "M3.5 5.5A1.5 1.5 0 0 1 5 4H15L19.5 6V8H5A1.5 1.5 0 0 1 3.5 6.5Z", motion: { fx: "there", rotate: -12, origin: [12, 21] } },
    { d: "M12 8L12 8A1.5 1.5 0 0 1 13.5 9.5L13.5 19.5A1.5 1.5 0 0 1 12 21L12 21A1.5 1.5 0 0 1 10.5 19.5L10.5 9.5A1.5 1.5 0 0 1 12 8Z", motion: { fx: "there", rotate: -12, origin: [12, 21] } },
  ],
});

/** The hands sweep back once round. */
export const HistoryIcon = /*#__PURE__*/ createIcon({
  name: "history",
  motion: "turn",
  parts: [
    { d: "M4.48 9.26A8 8 0 1 1 4.48 14.74" },
    { d: "M4.5 4.5V9.25H9.25" },
    { d: "M12 12L12 8", motion: { fx: "arrive", rotate: 360 } },
    { d: "M12 12L14.5 13.5", motion: { fx: "arrive", rotate: 30 } },
  ],
});

/** The arrow pushes a step into the folder and returns. */
export const MoveToIcon = /*#__PURE__*/ createIcon({
  name: "move-to",
  motion: "nudge",
  parts: [
    { d: "M3 10V7A2 2 0 0 1 5 5H9L11.5 8H19A2 2 0 0 1 21 10V17A2 2 0 0 1 19 19H5A2 2 0 0 1 3 17V16" },
    { d: "M2 13L12 13", motion: { fx: "there", x: 1 } },
    { d: "M9 10L12 13L9 16", motion: { fx: "there", x: 1 } },
  ],
});

/** The clip tilts a step and settles. */
export const PaperclipIcon = /*#__PURE__*/ createIcon({
  name: "paperclip",
  motion: "nudge",
  parts: [
    { d: "M16 8V16A4 4 0 0 1 8 16V6A3 3 0 0 1 14 6V14", motion: { fx: "there", rotate: -10, origin: [12, 12] } },
  ],
});

/** The plug pushes up a step into its socket and settles. */
export const PlugIcon = /*#__PURE__*/ createIcon({
  name: "plug",
  motion: "nudge",
  parts: [
    { d: "M10 2.5L10 6.5", motion: { fx: "there", y: -1 } },
    { d: "M14 2.5L14 6.5", motion: { fx: "there", y: -1 } },
    { d: "M6 6.5H18V10A6 6 0 0 1 6 10Z", motion: { fx: "there", y: -1 } },
    { d: "M12 16L12 21.5" },
  ],
});

/** The page feeds out of the slot. */
export const PrintIcon = /*#__PURE__*/ createIcon({
  name: "print",
  motion: "nudge",
  parts: [
    { d: "M7 8V4A1 1 0 0 1 8 3H14L17 6V8" },
    { d: "M5 8L19 8A3 3 0 0 1 22 11L22 14A3 3 0 0 1 19 17L5 17A3 3 0 0 1 2 14L2 11A3 3 0 0 1 5 8Z" },
    { d: "M6 14L18 14" },
    { d: "M7 14V20A1 1 0 0 0 8 21H16A1 1 0 0 0 17 20V14", motion: { fx: "arrive", y: -3 } },
  ],
});

/** One whole turn back for each event. */
export const ResetIcon = /*#__PURE__*/ createIcon({
  name: "reset",
  motion: "turn",
  parts: [
    { d: "M4.482 14.736C5.81 18.384 9.566 20.553 13.389 19.878C17.213 19.204 20 15.882 20 12C20 8.118 17.213 4.796 13.389 4.122C9.566 3.447 5.81 5.616 4.482 9.264", motion: { fx: "arrive", rotate: 360 } },
    { d: "M4.5 4.5V9.25H9.25", motion: { fx: "arrive", rotate: 360 } },
  ],
});

/** The scan line sweeps up and back. */
export const ScanIcon = /*#__PURE__*/ createIcon({
  name: "scan",
  motion: "nudge",
  parts: [
    { d: "M3 8V6A3 3 0 0 1 6 3H8" },
    { d: "M16 3H18A3 3 0 0 1 21 6V8" },
    { d: "M21 16V18A3 3 0 0 1 18 21H16" },
    { d: "M8 21H6A3 3 0 0 1 3 18V16" },
    { d: "M6 12L18 12", motion: { fx: "there", y: -3 } },
  ],
});

/** The tag swings on its hole and settles. */
export const TagIcon = /*#__PURE__*/ createIcon({
  name: "tag",
  motion: "nudge",
  parts: [
    { d: "M3 12L9 5H19A2 2 0 0 1 21 7V17A2 2 0 0 1 19 19H9Z", motion: { fx: "there", rotate: 8, origin: [9.5, 12] } },
    { d: "M9.5 10.5C10.328 10.5 11 11.172 11 12C11 12.828 10.328 13.5 9.5 13.5C8.672 13.5 8 12.828 8 12C8 11.172 8.672 10.5 9.5 10.5", solid: false },
  ],
});

/** The finger presses a step and lifts. */
export const TapIcon = /*#__PURE__*/ createIcon({
  name: "tap",
  motion: "nudge",
  parts: [
    { d: "M10 21V10.5A2 2 0 0 1 14 10.5V21", motion: { fx: "there", y: 1 } },
    { d: "M7.302 8.79C8.02 6.815 9.898 5.5 12 5.5C14.102 5.5 15.98 6.815 16.698 8.79" },
    { d: "M4.639 6.25C6.157 3.62 8.963 2 12 2C15.037 2 17.843 3.62 19.361 6.25" },
  ],
});

/** The slash writes on across the plug. */
export const UnplugIcon = /*#__PURE__*/ createIcon({
  name: "unplug",
  motion: "draw",
  parts: [
    { d: "M10 2.5L10 6.5" },
    { d: "M14 2.5L14 6.5" },
    { d: "M9.385 6.5H18V10C18 11.432 17.499 12.746 16.662 13.777" },
    { d: "M13.027 15.912C12.694 15.97 12.35 16 12 16C8.686 16 6 13.314 6 10V8.885" },
    { d: "M12 16L12 21.5" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The wand flicks a step and settles. */
export const WandIcon = /*#__PURE__*/ createIcon({
  name: "wand",
  motion: "nudge",
  parts: [
    { d: "M3.5 20.5L15 9", motion: { fx: "there", rotate: -10, origin: [3.5, 20.5] } },
    { d: "M13.5 7.5L16.5 10.5", motion: { fx: "there", rotate: -10, origin: [3.5, 20.5] } },
    { d: "M19 5L19.01 5" },
    { d: "M20.5 9.5L20.51 9.5" },
    { d: "M15 3.5L15.01 3.5" },
  ],
});

/** The wrench turns a step and back. */
export const WrenchIcon = /*#__PURE__*/ createIcon({
  name: "wrench",
  motion: "nudge",
  parts: [
    { d: "M13.68 12.44A5 5 0 0 0 20.55 5.93L17.95 8.53L15.47 6.05L18.07 3.45A5 5 0 0 0 11.56 10.32L3.94 17.94A1.5 1.5 0 0 0 6.06 20.06Z", motion: { fx: "there", rotate: -12, origin: [5, 19] } },
  ],
});

/** Every glyph of the family, by name. */
export const actionIcons = {
  trash: TrashIcon,
  pencil: PencilIcon,
  archive: ArchiveIcon,
  share: ShareIcon,
  link: LinkIcon,
  unlink: UnlinkIcon,
  "qr-code": QrCodeIcon,
  scissors: ScissorsIcon,
  settings: SettingsIcon,
  sliders: SlidersIcon,
  more: MoreIcon,
  "archive-restore": ArchiveRestoreIcon,
  export: ExportIcon,
  "flip-horizontal": FlipHorizontalIcon,
  hammer: HammerIcon,
  history: HistoryIcon,
  "move-to": MoveToIcon,
  paperclip: PaperclipIcon,
  plug: PlugIcon,
  print: PrintIcon,
  reset: ResetIcon,
  scan: ScanIcon,
  tag: TagIcon,
  tap: TapIcon,
  unplug: UnplugIcon,
  wand: WandIcon,
  wrench: WrenchIcon,
} as const;
