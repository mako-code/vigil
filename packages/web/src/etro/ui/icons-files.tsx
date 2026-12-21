"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the files family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: text (file-text), blank (file). */
export const fileText = /*#__PURE__*/ defineForms("file-text", {
  text: ["M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z", "M14 3V8H19", "M8.5 12L15.5 12", "M8.5 15L15.5 15", "M8.5 18L13 18"],
  blank: ["M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z", "M14 3V8H19", mote(8.5, 12), mote(8.5, 15), mote(8.5, 18)],
});

/** One icon in 2 states: folder, folder-open. */
export const folder = /*#__PURE__*/ defineForms("folder", {
  folder: ["M3 17V7A2 2 0 0 1 5 5H9L11.5 8H19A2 2 0 0 1 21 10V11", "M21 11V17A2 2 0 0 1 19 19H5A2 2 0 0 1 3 17"],
  "folder-open": ["M3 17V7A2 2 0 0 1 5 5H9L11.5 8H17A2 2 0 0 1 19 10V11", "M3 17L5.6 12.2A2 2 0 0 1 7.4 11H20A1.5 1.5 0 0 1 21.4 13.1L19.5 17.8A2 2 0 0 1 17.6 19H5A2 2 0 0 1 3 17"],
});

/** One icon in 2 states: image, image-off. */
export const image = /*#__PURE__*/ defineForms("image", {
  image: ["M20.121 20.121C19.559 20.684 18.796 21 18 21H6C5.204 21 4.441 20.684 3.879 20.121C3.316 19.559 3 18.796 3 18V6C3 5.204 3.316 4.441 3.879 3.879L3.879 3.879", "M3.879 3.879C4.441 3.316 5.204 3 6 3H18C18.796 3 19.559 3.316 20.121 3.879C20.684 4.441 21 5.204 21 6V18C21 18.796 20.684 19.559 20.121 20.121L20.121 20.121", "M8.5 6.5C9.328 6.5 10 7.172 10 8C10 8.828 9.328 9.5 8.5 9.5C7.672 9.5 7 8.828 7 8C7 7.172 7.672 6.5 8.5 6.5", "M3 16L8 12L12 15.5L13.647 13.647", "M13.647 13.647L16 11L21 15.5", mote(3, 3)],
  "image-off": ["M18.113 20.998L18 21H6C5.204 21 4.441 20.684 3.879 20.121C3.316 19.559 3 18.796 3 18V6L3.002 5.887", "M5.887 3.002L6 3H18C18.796 3 19.559 3.316 20.121 3.879C20.684 4.441 21 5.204 21 6V18L20.998 18.113", mote(8.5, 9.5), "M3 16L8 12L12 15.5L12.289 15.174", "M15.005 12.12L16 11L21 15.5", "M3 3L21 21"],
});

/** One icon in 2 states: one (user), many (users). */
export const people = /*#__PURE__*/ defineForms("people", {
  one: ["M4.5 21A7.5 7.5 0 0 1 19.5 21", "M12 3.5C14.209 3.5 16 5.291 16 7.5C16 9.709 14.209 11.5 12 11.5C9.791 11.5 8 9.709 8 7.5C8 5.291 9.791 3.5 12 3.5", mote(15.5, 8), mote(19.5, 18)],
  many: ["M2.5 21A6.5 6.5 0 0 1 15.5 21", "M9 4.5C10.933 4.5 12.5 6.067 12.5 8C12.5 9.933 10.933 11.5 9 11.5C7.067 11.5 5.5 9.933 5.5 8C5.5 6.067 7.067 4.5 9 4.5", "M15.5 5A3 3 0 0 1 15.5 11", "M17.5 15.5A5.5 5.5 0 0 1 21.5 21"],
});

/** One icon in 2 states: check (shield-check), plain (shield). */
export const shieldGuard = /*#__PURE__*/ defineForms("shield-guard", {
  check: ["M12 3L19.5 6V11.5C19.5 16 16.5 19.5 12 21C7.5 19.5 4.5 16 4.5 11.5V6Z", "M8.5 12L11 14.5L15.5 9.5"],
  plain: ["M12 3L19.5 6V11.5C19.5 16 16.5 19.5 12 21C7.5 19.5 4.5 16 4.5 11.5V6Z", mote(11, 13.5)],
});

// ---------------------------------------------------------------- glyphs

/** The corner folds over. Its crease writes on. */
export const FileIcon = /*#__PURE__*/ createIcon({
  name: "file",
  motion: "draw",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19", motion: { fx: "draw" } },
  ],
});

/** It lifts while it is held on. */
export const FolderIcon = /*#__PURE__*/ createIcon({
  name: "folder",
  motion: "lift",
  parts: [
    { d: "M3 7A2 2 0 0 1 5 5H9L11.5 8H19A2 2 0 0 1 21 10V17A2 2 0 0 1 19 19H5A2 2 0 0 1 3 17Z" },
  ],
});

/** It lifts while it is held on. */
export const FolderOpenIcon = /*#__PURE__*/ createIcon({
  name: "folder-open",
  motion: "lift",
  parts: [
    { d: "M3 17V7A2 2 0 0 1 5 5H9L11.5 8H17A2 2 0 0 1 19 10V11" },
    { d: "M3 17L5.6 12.2A2 2 0 0 1 7.4 11H20A1.5 1.5 0 0 1 21.4 13.1L19.5 17.8A2 2 0 0 1 17.6 19H5A2 2 0 0 1 3 17" },
  ],
});

/** The sun rises over the hills. */
export const ImageIcon = /*#__PURE__*/ createIcon({
  name: "image",
  motion: "lift",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z", solid: false },
    { d: "M8.5 6.5C9.328 6.5 10 7.172 10 8C10 8.828 9.328 9.5 8.5 9.5C7.672 9.5 7 8.828 7 8C7 7.172 7.672 6.5 8.5 6.5", motion: { fx: "arrive", y: 4, opacity: 0 } },
    { d: "M3 16L8 12L12 15.5L16 11L21 15.5" },
  ],
});

/** The bars rise from the floor, left to right. */
export const BarChartIcon = /*#__PURE__*/ createIcon({
  name: "bar-chart",
  motion: "draw",
  parts: [
    { d: "M5 21V15", motion: { fx: "draw", order: 0 } },
    { d: "M12 21V3", motion: { fx: "draw", order: 1 } },
    { d: "M19 21V9", motion: { fx: "draw", order: 2 } },
  ],
});

/** The line writes on and the arrowhead lands at its end. */
export const TrendingIcon = /*#__PURE__*/ createIcon({
  name: "trending",
  motion: "draw",
  parts: [
    { d: "M3 17L9 11L13 15L21 7", motion: { fx: "draw", order: 0 } },
    { d: "M15 7H21V13", motion: { fx: "arrive", x: -2, y: 2, opacity: 0, order: 2 } },
  ],
});

/** Today's dot condenses on the page. */
export const CalendarIcon = /*#__PURE__*/ createIcon({
  name: "calendar",
  motion: "fill",
  parts: [
    { d: "M8 2V5" },
    { d: "M16 2V5" },
    { d: "M5 3L19 3A2 2 0 0 1 21 5L21 19A2 2 0 0 1 19 21L5 21A2 2 0 0 1 3 19L3 5A2 2 0 0 1 5 3Z" },
    { d: "M3 9H21" },
    { d: "M8 13.5C8.552 13.5 9 13.948 9 14.5C9 15.052 8.552 15.5 8 15.5C7.448 15.5 7 15.052 7 14.5C7 13.948 7.448 13.5 8 13.5", motion: { fx: "arrive", scale: 0, opacity: 0, origin: [8, 14.5] } },
  ],
});

/** The head lifts while it is held on. */
export const UserIcon = /*#__PURE__*/ createIcon({
  name: "user",
  motion: "lift",
  parts: [
    { d: "M4.5 21A7.5 7.5 0 0 1 19.5 21", solid: true },
    { d: "M12 3.5C14.209 3.5 16 5.291 16 7.5C16 9.709 14.209 11.5 12 11.5C9.791 11.5 8 9.709 8 7.5C8 5.291 9.791 3.5 12 3.5", motion: { fx: "hold", y: -1 } },
  ],
});

/** The plus turns into place beside the person. */
export const UserPlusIcon = /*#__PURE__*/ createIcon({
  name: "user-plus",
  motion: "turn",
  parts: [
    { d: "M4.5 21C4.5 16.858 7.858 13.5 12 13.5C13.011 13.5 13.974 13.7 14.854 14.062" },
    { d: "M12 3.5C14.209 3.5 16 5.291 16 7.5C16 9.709 14.209 11.5 12 11.5C9.791 11.5 8 9.709 8 7.5C8 5.291 9.791 3.5 12 3.5" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The check writes on inside the shield. */
export const ShieldCheckIcon = /*#__PURE__*/ createIcon({
  name: "shield-check",
  motion: "draw",
  parts: [
    { d: "M12 3L19.5 6V11.5C19.5 16 16.5 19.5 12 21C7.5 19.5 4.5 16 4.5 11.5V6Z" },
    { d: "M8.5 12L11 14.5L15.5 9.5", motion: { fx: "draw" } },
  ],
});

/** The key makes a quarter turn and holds it. */
export const KeyIcon = /*#__PURE__*/ createIcon({
  name: "key",
  motion: "turn",
  turn: 90,
  parts: [
    { d: "M7.5 7.5C9.985 7.5 12 9.515 12 12C12 14.485 9.985 16.5 7.5 16.5C5.015 16.5 3 14.485 3 12C3 9.515 5.015 7.5 7.5 7.5" },
    { d: "M12 12H21" },
    { d: "M21 12V15" },
    { d: "M17.5 12V15" },
  ],
});

/** The pages lift a step from the spine and settle. */
export const BookOpenIcon = /*#__PURE__*/ createIcon({
  name: "book-open",
  motion: "nudge",
  parts: [
    { d: "M12 6.5C10 5 7 4.5 3 4.5V18.5C7 18.5 10 19 12 20.5", motion: { fx: "there", y: -0.75 } },
    { d: "M12 6.5C14 5 17 4.5 21 4.5V18.5C17 18.5 14 19 12 20.5", motion: { fx: "there", y: -0.75 } },
    { d: "M12 6.5L12 20.5" },
  ],
});

/** The check writes on beside the page. */
export const FileCheckIcon = /*#__PURE__*/ createIcon({
  name: "file-check",
  motion: "nudge",
  parts: [
    { d: "M13.343 21H7C6.47 21 5.961 20.789 5.586 20.414C5.211 20.039 5 19.53 5 19V5C5 4.47 5.211 3.961 5.586 3.586C5.961 3.211 6.47 3 7 3H14L19 8V12.551" },
    { d: "M14 3V8H19" },
    { d: "M15 18.25L17 20.25L21 16.25", motion: { fx: "draw" } },
  ],
});

/** The brackets part a step and close. */
export const FileCodeIcon = /*#__PURE__*/ createIcon({
  name: "file-code",
  motion: "nudge",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M10 12L8 14.5L10 17", motion: { fx: "there", x: -0.75 } },
    { d: "M14 12L16 14.5L14 17", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The arrow drops a step and returns. */
export const FileDownIcon = /*#__PURE__*/ createIcon({
  name: "file-down",
  motion: "nudge",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M12 11L12 18", motion: { fx: "there", y: 1 } },
    { d: "M9 15L12 18L15 15", motion: { fx: "there", y: 1 } },
  ],
});

/** The sun lifts a step over the hills and settles. */
export const FileImageIcon = /*#__PURE__*/ createIcon({
  name: "file-image",
  motion: "nudge",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M9.5 9.5L9.51 9.5", motion: { fx: "there", y: -1 } },
    { d: "M5 18L9.5 13.5L13 17L15 15L19 19" },
  ],
});

/** The shackle lifts and settles. */
export const FileLockIcon = /*#__PURE__*/ createIcon({
  name: "file-lock",
  motion: "nudge",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M10 13.5L14 13.5A1 1 0 0 1 15 14.5L15 17.5A1 1 0 0 1 14 18.5L10 18.5A1 1 0 0 1 9 17.5L9 14.5A1 1 0 0 1 10 13.5Z" },
    { d: "M10.5 13.5V12A1.5 1.5 0 0 1 13.5 12V13.5", motion: { fx: "there", y: -1 } },
  ],
});

/** The plus turns into place beside the page. */
export const FilePlusIcon = /*#__PURE__*/ createIcon({
  name: "file-plus",
  motion: "nudge",
  parts: [
    { d: "M13.95 21H7C6.47 21 5.961 20.789 5.586 20.414C5.211 20.039 5 19.53 5 19V5C5 4.47 5.211 3.961 5.586 3.586C5.961 3.211 6.47 3 7 3H14L19 8V13.06" },
    { d: "M14 3V8H19" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The signature writes on above its line. */
export const FileSignatureIcon = /*#__PURE__*/ createIcon({
  name: "file-signature",
  motion: "draw",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M8 15.5C9 12.5 10.5 12.5 11 14.5S12.5 16.5 14 13.5", motion: { fx: "draw" } },
    { d: "M8 18L16 18" },
  ],
});

/** The grid's lines write on. */
export const FileSpreadsheetIcon = /*#__PURE__*/ createIcon({
  name: "file-spreadsheet",
  motion: "draw",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M9 11L15 11A1 1 0 0 1 16 12L16 17A1 1 0 0 1 15 18L9 18A1 1 0 0 1 8 17L8 12A1 1 0 0 1 9 11Z" },
    { d: "M12 11L12 18", motion: { fx: "draw", order: 0 } },
    { d: "M8 14.5L16 14.5", motion: { fx: "draw", order: 1 } },
  ],
});

/** The page behind drops a step and returns. */
export const FileStackIcon = /*#__PURE__*/ createIcon({
  name: "file-stack",
  motion: "nudge",
  parts: [
    { d: "M6 5H12L16 9V17A2 2 0 0 1 14 19H6A2 2 0 0 1 4 17V7A2 2 0 0 1 6 5Z" },
    { d: "M12 5V9H16" },
    { d: "M19 11V19A2 2 0 0 1 17 21H8", motion: { fx: "there", x: 0.5, y: 0.5 } },
  ],
});

/** The lines write on down the page. */
export const FileTextIcon = /*#__PURE__*/ createIcon({
  name: "file-text",
  motion: "draw",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M8.5 12L15.5 12", motion: { fx: "draw", order: 0 } },
    { d: "M8.5 15L15.5 15", motion: { fx: "draw", order: 1 } },
    { d: "M8.5 18L13 18", motion: { fx: "draw", order: 2 } },
  ],
});

/** The arrow rises a step and returns. */
export const FileUpIcon = /*#__PURE__*/ createIcon({
  name: "file-up",
  motion: "nudge",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M12 18L12 11", motion: { fx: "there", y: -1 } },
    { d: "M9 14L12 11L15 14", motion: { fx: "there", y: -1 } },
  ],
});

/** The play mark leans forward and returns. */
export const FileVideoIcon = /*#__PURE__*/ createIcon({
  name: "file-video",
  motion: "nudge",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M10 11.5L15 14.5L10 17.5Z", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The pull slides a step down the zip and back. */
export const FileZipIcon = /*#__PURE__*/ createIcon({
  name: "file-zip",
  motion: "nudge",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M10 5L10.01 5" },
    { d: "M10 8L10.01 8" },
    { d: "M10 11L10.01 11" },
    { d: "M9.5 13.5L10.5 13.5A1 1 0 0 1 11.5 14.5L11.5 16.5A1 1 0 0 1 10.5 17.5L9.5 17.5A1 1 0 0 1 8.5 16.5L8.5 14.5A1 1 0 0 1 9.5 13.5Z", motion: { fx: "there", y: 1 } },
  ],
});

/** The back page lifts a step and settles. */
export const FilesIcon = /*#__PURE__*/ createIcon({
  name: "files",
  motion: "nudge",
  parts: [
    { d: "M5 7H11L15 11V19A2 2 0 0 1 13 21H5A2 2 0 0 1 3 19V9A2 2 0 0 1 5 7Z" },
    { d: "M11 7V11H15" },
    { d: "M7 7V5A2 2 0 0 1 9 3H15L19 7V15A2 2 0 0 1 17 17H15", motion: { fx: "there", x: 0.5, y: -0.5 } },
    { d: "M15 3V7H19", motion: { fx: "there", x: 0.5, y: -0.5 } },
  ],
});

/** The plus turns into place beside the folder. */
export const FolderPlusIcon = /*#__PURE__*/ createIcon({
  name: "folder-plus",
  motion: "nudge",
  parts: [
    { d: "M13.06 19H5C4.47 19 3.961 18.789 3.586 18.414C3.211 18.039 3 17.53 3 17V7C3 6.47 3.211 5.961 3.586 5.586C3.961 5.211 4.47 5 5 5H9L11.5 8H19C19.53 8 20.039 8.211 20.414 8.586C20.789 8.961 21 9.47 21 10V13.95" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The arrow rises a step and returns. */
export const FolderUpIcon = /*#__PURE__*/ createIcon({
  name: "folder-up",
  motion: "nudge",
  parts: [
    { d: "M3 7A2 2 0 0 1 5 5H9L11.5 8H19A2 2 0 0 1 21 10V17A2 2 0 0 1 19 19H5A2 2 0 0 1 3 17Z" },
    { d: "M12 16.5L12 11", motion: { fx: "there", y: -1 } },
    { d: "M9.5 13.5L12 11L14.5 13.5", motion: { fx: "there", y: -1 } },
  ],
});

/** The slash writes on across the picture. */
export const ImageOffIcon = /*#__PURE__*/ createIcon({
  name: "image-off",
  motion: "draw",
  parts: [
    { d: "M18.113 20.998L18 21H6C5.204 21 4.441 20.684 3.879 20.121C3.316 19.559 3 18.796 3 18V6L3.002 5.887" },
    { d: "M5.887 3.002L6 3H18C18.796 3 19.559 3.316 20.121 3.879C20.684 4.441 21 5.204 21 6V18L20.998 18.113" },
    { d: "M3 16L8 12L12 15.5L12.289 15.174" },
    { d: "M15.005 12.12L16 11L21 15.5" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The plus turns into place beside the picture. */
export const ImagePlusIcon = /*#__PURE__*/ createIcon({
  name: "image-plus",
  motion: "nudge",
  parts: [
    { d: "M13.95 21H6C5.204 21 4.441 20.684 3.879 20.121C3.316 19.559 3 18.796 3 18V6C3 5.204 3.316 4.441 3.879 3.879C4.441 3.316 5.204 3 6 3H18C18.796 3 19.559 3.316 20.121 3.879C20.684 4.441 21 5.204 21 6V13.95" },
    { d: "M8.5 6.5C9.328 6.5 10 7.172 10 8C10 8.828 9.328 9.5 8.5 9.5C7.672 9.5 7 8.828 7 8C7 7.172 7.672 6.5 8.5 6.5" },
    { d: "M3 16L8 12L12 15.5L16 11L18.181 12.963" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The back picture lifts a step and settles. */
export const ImagesIcon = /*#__PURE__*/ createIcon({
  name: "images",
  motion: "nudge",
  parts: [
    { d: "M5 7L15 7A2 2 0 0 1 17 9L17 19A2 2 0 0 1 15 21L5 21A2 2 0 0 1 3 19L3 9A2 2 0 0 1 5 7Z" },
    { d: "M7 9C7.828 9 8.5 9.672 8.5 10.5C8.5 11.328 7.828 12 7 12C6.172 12 5.5 11.328 5.5 10.5C5.5 9.672 6.172 9 7 9" },
    { d: "M3 19L8 14.5L12 18L14 16L17 19" },
    { d: "M7 7V6A3 3 0 0 1 10 3H18A3 3 0 0 1 21 6V14A3 3 0 0 1 18 17H17", motion: { fx: "there", x: 0.5, y: -0.5 } },
  ],
});

/** The cover lifts a step from the rings and settles. */
export const NotebookIcon = /*#__PURE__*/ createIcon({
  name: "notebook",
  motion: "nudge",
  parts: [
    { d: "M9 2L17 2A3 3 0 0 1 20 5L20 19A3 3 0 0 1 17 22L9 22A3 3 0 0 1 6 19L6 5A3 3 0 0 1 9 2Z", motion: { fx: "there", x: 0.5 } },
    { d: "M3.5 6L8.5 6" },
    { d: "M3.5 10L8.5 10" },
    { d: "M3.5 14L8.5 14" },
    { d: "M3.5 18L8.5 18" },
    { d: "M11.5 7L16.5 7" },
  ],
});

/** The corner curls over. Its crease writes on. */
export const StickyNoteIcon = /*#__PURE__*/ createIcon({
  name: "sticky-note",
  motion: "draw",
  parts: [
    { d: "M5 3H19A2 2 0 0 1 21 5V14L14 21H5A2 2 0 0 1 3 19V5A2 2 0 0 1 5 3Z" },
    { d: "M21 14H16A2 2 0 0 0 14 16V21", motion: { fx: "draw" } },
    { d: "M7 8L17 8" },
  ],
});

/** The sections write on across the page. */
export const TemplateIcon = /*#__PURE__*/ createIcon({
  name: "template",
  motion: "draw",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M3 9L21 9", motion: { fx: "draw", order: 0 } },
    { d: "M10 9L10 21", motion: { fx: "draw", order: 1 } },
  ],
});

/** Every glyph of the family, by name. */
export const fileIcons = {
  file: FileIcon,
  folder: FolderIcon,
  "folder-open": FolderOpenIcon,
  image: ImageIcon,
  "bar-chart": BarChartIcon,
  trending: TrendingIcon,
  calendar: CalendarIcon,
  user: UserIcon,
  "user-plus": UserPlusIcon,
  "shield-check": ShieldCheckIcon,
  key: KeyIcon,
  "book-open": BookOpenIcon,
  "file-check": FileCheckIcon,
  "file-code": FileCodeIcon,
  "file-down": FileDownIcon,
  "file-image": FileImageIcon,
  "file-lock": FileLockIcon,
  "file-plus": FilePlusIcon,
  "file-signature": FileSignatureIcon,
  "file-spreadsheet": FileSpreadsheetIcon,
  "file-stack": FileStackIcon,
  "file-text": FileTextIcon,
  "file-up": FileUpIcon,
  "file-video": FileVideoIcon,
  "file-zip": FileZipIcon,
  files: FilesIcon,
  "folder-plus": FolderPlusIcon,
  "folder-up": FolderUpIcon,
  "image-off": ImageOffIcon,
  "image-plus": ImagePlusIcon,
  images: ImagesIcon,
  notebook: NotebookIcon,
  "sticky-note": StickyNoteIcon,
  template: TemplateIcon,
} as const;
