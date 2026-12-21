"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the editing family. Add the item again to update it.
import { defineForms } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 4 states: center (align-center), justify (align-justify), left (align-left), right (align-right). */
export const align = /*#__PURE__*/ defineForms("align", {
  center: ["M4 6H20", "M7.5 10H16.5", "M5 14H19", "M8.5 18H15.5"],
  justify: ["M4 6H20", "M4 10H20", "M4 14H20", "M4 18H20"],
  left: ["M4 6H20", "M4 10H13", "M4 14H18", "M4 18H11"],
  right: ["M4 6H20", "M11 10H20", "M6 14H20", "M13 18H20"],
});

/** One icon in 2 states: indent, outdent. */
export const indent = /*#__PURE__*/ defineForms("indent", {
  indent: ["M4 5H20", "M12 10H20", "M12 14H20", "M4 19H20", "M4 9L7 12L4 15"],
  outdent: ["M4 5H20", "M12 10H20", "M12 14H20", "M4 19H20", "M7 9L4 12L7 15"],
});

/** One icon in 2 states: ltr (text-ltr), rtl (text-rtl). */
export const textDirection = /*#__PURE__*/ defineForms("text-direction", {
  ltr: ["M9 9.5H8A2.75 2.75 0 0 1 8 4H14", "M9 4V14", "M13 4V14", "M5 19H19", "M16 16L19 19L16 22"],
  rtl: ["M9 9.5H8A2.75 2.75 0 0 1 8 4H14", "M9 4V14", "M13 4V14", "M5 19H19", "M8 16L5 19L8 22"],
});

// ---------------------------------------------------------------- glyphs

/** The two bowls write on from the stem. */
export const BoldIcon = /*#__PURE__*/ createIcon({
  name: "bold",
  motion: "draw",
  parts: [
    { d: "M7 4V20" },
    { d: "M7 4H12.5A4 4 0 0 1 12.5 12H7", motion: { fx: "draw", order: 0 } },
    { d: "M7 12H13.5A4 4 0 0 1 13.5 20H7", motion: { fx: "draw", order: 1 } },
  ],
});

/** The stem leans further and returns. */
export const ItalicIcon = /*#__PURE__*/ createIcon({
  name: "italic",
  motion: "nudge",
  parts: [
    { d: "M10 4H17" },
    { d: "M7 20H14" },
    { d: "M14 4L10 20", motion: { fx: "there", rotate: 6 } },
  ],
});

/** The line writes on under the letter. */
export const UnderlineIcon = /*#__PURE__*/ createIcon({
  name: "underline",
  motion: "draw",
  parts: [
    { d: "M7 4V11A5 5 0 0 0 17 11V4" },
    { d: "M5 20H19", motion: { fx: "draw" } },
  ],
});

/** The line writes on through the letter. */
export const StrikethroughIcon = /*#__PURE__*/ createIcon({
  name: "strikethrough",
  motion: "draw",
  parts: [
    { d: "M16 7.5C16 5.5 14.5 4 12 4S8 5.5 8 7.5C8 12 16 11.5 16 16.5C16 18.5 14.5 20 12 20S8 18.5 8 16.5" },
    { d: "M4 12H20", motion: { fx: "draw" } },
  ],
});

/** The stem writes on under the bar. */
export const TextIcon = /*#__PURE__*/ createIcon({
  name: "text",
  motion: "draw",
  parts: [
    { d: "M5 5H19" },
    { d: "M12 5V19", motion: { fx: "draw", order: 0 } },
    { d: "M9 19H15", motion: { fx: "draw", order: 1 } },
  ],
});

/** The bar writes on between the stems. */
export const HeadingIcon = /*#__PURE__*/ createIcon({
  name: "heading",
  motion: "draw",
  parts: [
    { d: "M6 5V19" },
    { d: "M18 5V19" },
    { d: "M6 12H18", motion: { fx: "draw" } },
  ],
});

/** The two stems write on from the bowl. */
export const ParagraphIcon = /*#__PURE__*/ createIcon({
  name: "paragraph",
  motion: "draw",
  parts: [
    { d: "M13 12H10A4 4 0 0 1 10 4H19" },
    { d: "M13 4V20", motion: { fx: "draw", order: 0 } },
    { d: "M17 4V20", motion: { fx: "draw", order: 1 } },
  ],
});

/** The two marks lift, one after the other. */
export const QuoteIcon = /*#__PURE__*/ createIcon({
  name: "quote",
  motion: "nudge",
  parts: [
    { d: "M5 11L9 11A1 1 0 0 1 10 12L10 16A1 1 0 0 1 9 17L5 17A1 1 0 0 1 4 16L4 12A1 1 0 0 1 5 11Z", motion: { fx: "there", y: -1.5, order: 0 } },
    { d: "M4 14V11A5 5 0 0 1 9 6", motion: { fx: "there", y: -1.5, order: 0 } },
    { d: "M15 11L19 11A1 1 0 0 1 20 12L20 16A1 1 0 0 1 19 17L15 17A1 1 0 0 1 14 16L14 12A1 1 0 0 1 15 11Z", motion: { fx: "there", y: -1.5, order: 1 } },
    { d: "M14 14V11A5 5 0 0 1 19 6", motion: { fx: "there", y: -1.5, order: 1 } },
  ],
});

/** Each line steps to the left edge in turn. */
export const AlignLeftIcon = /*#__PURE__*/ createIcon({
  name: "align-left",
  motion: "nudge",
  parts: [
    { d: "M4 6H20", motion: { fx: "there", x: -1, order: 0 } },
    { d: "M4 10H13", motion: { fx: "there", x: -1, order: 1 } },
    { d: "M4 14H18", motion: { fx: "there", x: -1, order: 2 } },
    { d: "M4 18H11", motion: { fx: "there", x: -1, order: 3 } },
  ],
});

/** Each line draws in toward the middle in turn. */
export const AlignCenterIcon = /*#__PURE__*/ createIcon({
  name: "align-center",
  motion: "nudge",
  parts: [
    { d: "M4 6H20", motion: { fx: "there", scale: [0.85, 1], order: 0 } },
    { d: "M7.5 10H16.5", motion: { fx: "there", scale: [0.85, 1], order: 1 } },
    { d: "M5 14H19", motion: { fx: "there", scale: [0.85, 1], order: 2 } },
    { d: "M8.5 18H15.5", motion: { fx: "there", scale: [0.85, 1], order: 3 } },
  ],
});

/** Each line steps to the right edge in turn. */
export const AlignRightIcon = /*#__PURE__*/ createIcon({
  name: "align-right",
  motion: "nudge",
  parts: [
    { d: "M4 6H20", motion: { fx: "there", x: 1, order: 0 } },
    { d: "M11 10H20", motion: { fx: "there", x: 1, order: 1 } },
    { d: "M6 14H20", motion: { fx: "there", x: 1, order: 2 } },
    { d: "M13 18H20", motion: { fx: "there", x: 1, order: 3 } },
  ],
});

/** Each line stretches to both edges in turn. */
export const AlignJustifyIcon = /*#__PURE__*/ createIcon({
  name: "align-justify",
  motion: "nudge",
  parts: [
    { d: "M4 6H20", motion: { fx: "there", scale: [0.85, 1], order: 0 } },
    { d: "M4 10H20", motion: { fx: "there", scale: [0.85, 1], order: 1 } },
    { d: "M4 14H20", motion: { fx: "there", scale: [0.85, 1], order: 2 } },
    { d: "M4 18H20", motion: { fx: "there", scale: [0.85, 1], order: 3 } },
  ],
});

/** The cross turns a quarter in the key. */
export const BackspaceIcon = /*#__PURE__*/ createIcon({
  name: "backspace",
  motion: "turn",
  parts: [
    { d: "M9 5H19A2 2 0 0 1 21 7V17A2 2 0 0 1 19 19H9L3 12Z" },
    { d: "M11.5 9.5L16.5 14.5", motion: { fx: "hold", rotate: 90, origin: [14, 12] } },
    { d: "M16.5 9.5L11.5 14.5", motion: { fx: "hold", rotate: 90, origin: [14, 12] } },
  ],
});

/** The arrow leans down beside the small letter. */
export const CaseLowerIcon = /*#__PURE__*/ createIcon({
  name: "case-lower",
  motion: "nudge",
  parts: [
    { d: "M8 10.5C10.209 10.5 12 12.291 12 14.5C12 16.709 10.209 18.5 8 18.5C5.791 18.5 4 16.709 4 14.5C4 12.291 5.791 10.5 8 10.5", solid: false },
    { d: "M12 10.5V18.5" },
    { d: "M19 9V19", motion: { fx: "there", y: 1.5 } },
    { d: "M16.5 16.5L19 19L21.5 16.5", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The arrow leans up beside the capital. */
export const CaseUpperIcon = /*#__PURE__*/ createIcon({
  name: "case-upper",
  motion: "nudge",
  parts: [
    { d: "M4 19L9.5 5L15 19" },
    { d: "M6 14H13" },
    { d: "M19 19V9", motion: { fx: "there", y: -1.5 } },
    { d: "M16.5 11.5L19 9L21.5 11.5", motion: { fx: "there", y: -1.5 } },
  ],
});

/** The cross turns into place beside the letter. */
export const ClearFormatIcon = /*#__PURE__*/ createIcon({
  name: "clear-format",
  motion: "turn",
  parts: [
    { d: "M4 5H14" },
    { d: "M9 5V19" },
    { d: "M15 14L20 19", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [17.5, 16.5] } },
    { d: "M20 14L15 19", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [17.5, 16.5] } },
  ],
});

/** The clip lifts and settles. */
export const ClipboardIcon = /*#__PURE__*/ createIcon({
  name: "clipboard",
  motion: "nudge",
  parts: [
    { d: "M9 4H7A2 2 0 0 0 5 6V20A2 2 0 0 0 7 22H17A2 2 0 0 0 19 20V6A2 2 0 0 0 17 4H15", solid: true },
    { d: "M10 2L14 2A1 1 0 0 1 15 3L15 5A1 1 0 0 1 14 6L10 6A1 1 0 0 1 9 5L9 3A1 1 0 0 1 10 2Z", motion: { fx: "there", y: -1 } },
  ],
});

/** The brackets part inside the box. */
export const CodeBlockIcon = /*#__PURE__*/ createIcon({
  name: "code-block",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M10 9L7 12L10 15", motion: { fx: "there", x: -0.75 } },
    { d: "M14 9L17 12L14 15", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The pencil leans in to write and returns. */
export const ComposeIcon = /*#__PURE__*/ createIcon({
  name: "compose",
  motion: "nudge",
  parts: [
    { d: "M11 4H7A3 3 0 0 0 4 7V17A3 3 0 0 0 7 20H17A3 3 0 0 0 20 17V13" },
    { d: "M18 3L21 6L12.5 14.5L9 15L9.5 11.5Z", motion: { fx: "there", x: -1, y: 1 } },
  ],
});

/** The caret blinks while it is on. */
export const CursorTextIcon = /*#__PURE__*/ createIcon({
  name: "cursor-text",
  motion: "breathe",
  parts: [
    { d: "M12 6V18" },
    { d: "M8 3.5H9.5A2.5 2.5 0 0 1 12 6" },
    { d: "M16 3.5H14.5A2.5 2.5 0 0 0 12 6" },
    { d: "M8 20.5H9.5A2.5 2.5 0 0 0 12 18" },
    { d: "M16 20.5H14.5A2.5 2.5 0 0 1 12 18" },
  ],
});

/** The cross turns a quarter in the key. */
export const DeleteForwardIcon = /*#__PURE__*/ createIcon({
  name: "delete-forward",
  motion: "turn",
  parts: [
    { d: "M15 5H5A2 2 0 0 0 3 7V17A2 2 0 0 0 5 19H15L21 12Z" },
    { d: "M12.5 9.5L7.5 14.5", motion: { fx: "hold", rotate: -90, origin: [10, 12] } },
    { d: "M7.5 9.5L12.5 14.5", motion: { fx: "hold", rotate: -90, origin: [10, 12] } },
  ],
});

/** The rule writes on between two lines of text. */
export const DividerIcon = /*#__PURE__*/ createIcon({
  name: "divider",
  motion: "draw",
  parts: [
    { d: "M6 6H18", dim: 0.5 },
    { d: "M3 12H21", motion: { fx: "draw" } },
    { d: "M6 18H18", dim: 0.5 },
  ],
});

/** The initial drops into the text. */
export const DropCapIcon = /*#__PURE__*/ createIcon({
  name: "drop-cap",
  motion: "nudge",
  parts: [
    { d: "M5 4L9 4A2 2 0 0 1 11 6L11 11A2 2 0 0 1 9 13L5 13A2 2 0 0 1 3 11L3 6A2 2 0 0 1 5 4Z", motion: { fx: "arrive", y: -2, opacity: 0 } },
    { d: "M14 6H21" },
    { d: "M14 11H21" },
    { d: "M3 16H21" },
    { d: "M3 20H21" },
  ],
});

/** The eraser rubs along the line and returns. */
export const EraserIcon = /*#__PURE__*/ createIcon({
  name: "eraser",
  motion: "nudge",
  parts: [
    { d: "M13.5 4L20 10.5L10.5 20H8L3.5 15.5Z", motion: { fx: "there", x: -1.5 } },
    { d: "M8.5 9L15 15.5", motion: { fx: "there", x: -1.5 } },
    { d: "M10.5 20H21" },
  ],
});

/** The small letter lifts beside the large one. */
export const FontIcon = /*#__PURE__*/ createIcon({
  name: "font",
  motion: "nudge",
  parts: [
    { d: "M3 18L8 5L13 18" },
    { d: "M4.9 13H11.1" },
    { d: "M18 11C19.933 11 21.5 12.567 21.5 14.5C21.5 16.433 19.933 18 18 18C16.067 18 14.5 16.433 14.5 14.5C14.5 12.567 16.067 11 18 11", solid: false, motion: { fx: "there", y: -1 } },
    { d: "M21.5 11V18", motion: { fx: "there", y: -1 } },
  ],
});

/** The four strokes write on. */
export const HashIcon = /*#__PURE__*/ createIcon({
  name: "hash",
  motion: "draw",
  parts: [
    { d: "M9.5 4L7.5 20", motion: { fx: "draw", order: 0 } },
    { d: "M16.5 4L14.5 20", motion: { fx: "draw", order: 1 } },
    { d: "M4.5 9H20", motion: { fx: "draw", order: 2 } },
    { d: "M4 15H19.5", motion: { fx: "draw", order: 3 } },
  ],
});

/** The numeral writes on beside the letter. */
export const Heading1Icon = /*#__PURE__*/ createIcon({
  name: "heading-1",
  motion: "draw",
  parts: [
    { d: "M4 6V18" },
    { d: "M12 6V18" },
    { d: "M4 12H12" },
    { d: "M16.5 10L19 8V18", motion: { fx: "draw" } },
  ],
});

/** The numeral writes on beside the letter. */
export const Heading2Icon = /*#__PURE__*/ createIcon({
  name: "heading-2",
  motion: "draw",
  parts: [
    { d: "M4 6V18" },
    { d: "M12 6V18" },
    { d: "M4 12H12" },
    { d: "M16 10A2.25 2.25 0 0 1 20.5 10C20.5 12.5 16 14.5 16 18H20.5", motion: { fx: "draw" } },
  ],
});

/** The numeral writes on beside the letter. */
export const Heading3Icon = /*#__PURE__*/ createIcon({
  name: "heading-3",
  motion: "draw",
  parts: [
    { d: "M4 6V18" },
    { d: "M12 6V18" },
    { d: "M4 12H12" },
    { d: "M16 8H20.5L18 12A3 3 0 1 1 15.75 16.25", motion: { fx: "draw" } },
  ],
});

/** The numeral writes on beside the letter. */
export const Heading4Icon = /*#__PURE__*/ createIcon({
  name: "heading-4",
  motion: "draw",
  parts: [
    { d: "M4 6V18" },
    { d: "M12 6V18" },
    { d: "M4 12H12" },
    { d: "M19.5 8L15.5 15H21.5", motion: { fx: "draw", order: 0 } },
    { d: "M19.5 12V18", motion: { fx: "draw", order: 1 } },
  ],
});

/** The marker draws its line. */
export const HighlightIcon = /*#__PURE__*/ createIcon({
  name: "highlight",
  motion: "draw",
  parts: [
    { d: "M11 12L17 6L21 10L15 16Z" },
    { d: "M11 12L9 17L15 16" },
    { d: "M3 21H14", motion: { fx: "draw" } },
  ],
});

/** The chevron pushes the lines in. */
export const IndentIcon = /*#__PURE__*/ createIcon({
  name: "indent",
  motion: "nudge",
  parts: [
    { d: "M4 5H20" },
    { d: "M12 10H20" },
    { d: "M12 14H20" },
    { d: "M4 19H20" },
    { d: "M4 9L7 12L4 15", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The brackets part and return. */
export const InlineCodeIcon = /*#__PURE__*/ createIcon({
  name: "inline-code",
  motion: "nudge",
  parts: [
    { d: "M8 8L4 12L8 16", motion: { fx: "there", x: -1 } },
    { d: "M16 8L20 12L16 16", motion: { fx: "there", x: 1 } },
    { d: "M13.5 6L10.5 18" },
  ],
});

/** The caret blinks once in the field. */
export const InputIcon = /*#__PURE__*/ createIcon({
  name: "input",
  motion: "nudge",
  parts: [
    { d: "M5 6L19 6A3 3 0 0 1 22 9L22 15A3 3 0 0 1 19 18L5 18A3 3 0 0 1 2 15L2 9A3 3 0 0 1 5 6Z" },
    { d: "M7 9.5V14.5", motion: { fx: "there", opacity: 0.15 } },
  ],
});

/** The two heads part under the letter. */
export const LetterSpacingIcon = /*#__PURE__*/ createIcon({
  name: "letter-spacing",
  motion: "nudge",
  parts: [
    { d: "M8 15L12 5L16 15" },
    { d: "M9.6 11H14.4" },
    { d: "M4 19.5H20" },
    { d: "M6 17.5L4 19.5L6 21.5", motion: { fx: "there", x: -1 } },
    { d: "M18 17.5L20 19.5L18 21.5", motion: { fx: "there", x: 1 } },
  ],
});

/** The arrow steps back to the start of the next line. */
export const LineBreakIcon = /*#__PURE__*/ createIcon({
  name: "line-break",
  motion: "nudge",
  parts: [
    { d: "M4 6H14" },
    { d: "M20 6V11A3 3 0 0 1 17 14H5", motion: { fx: "there", x: -1.5 } },
    { d: "M8.5 10.5L5 14L8.5 17.5", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The two heads part, and the lines hold. */
export const LineHeightIcon = /*#__PURE__*/ createIcon({
  name: "line-height",
  motion: "nudge",
  parts: [
    { d: "M11 6H21" },
    { d: "M11 12H21" },
    { d: "M11 18H21" },
    { d: "M5.5 4V20" },
    { d: "M3 6.5L5.5 4L8 6.5", motion: { fx: "there", y: -1 } },
    { d: "M3 17.5L5.5 20L8 17.5", motion: { fx: "there", y: 1 } },
  ],
});

/** The checks write on, top to bottom. */
export const ListChecksIcon = /*#__PURE__*/ createIcon({
  name: "list-checks",
  motion: "draw",
  parts: [
    { d: "M3 5L4.5 6.5L7.5 3.5", motion: { fx: "draw", order: 0 } },
    { d: "M11 5H21" },
    { d: "M3 12L4.5 13.5L7.5 10.5", motion: { fx: "draw", order: 1 } },
    { d: "M11 12H21" },
    { d: "M3 19L4.5 20.5L7.5 17.5", motion: { fx: "draw", order: 2 } },
    { d: "M11 19H21" },
  ],
});

/** The rows write on beside their numbers. */
export const ListOrderedIcon = /*#__PURE__*/ createIcon({
  name: "list-ordered",
  motion: "draw",
  parts: [
    { d: "M4.5 4L5.5 3.5V7" },
    { d: "M4 10.75A1.25 1.25 0 0 1 6.5 10.75L4 13.5H6.5" },
    { d: "M4 16.5H6.5L5 18.25A1.25 1.25 0 1 1 4 20.25" },
    { d: "M10 6H21", motion: { fx: "draw", order: 0 } },
    { d: "M10 12H21", motion: { fx: "draw", order: 1 } },
    { d: "M10 18H21", motion: { fx: "draw", order: 2 } },
  ],
});

/** The letter writes on. */
export const OmegaIcon = /*#__PURE__*/ createIcon({
  name: "omega",
  motion: "draw",
  parts: [
    { d: "M5 19H9.5V17A6.5 6.5 0 1 1 14.5 17V19H19" },
  ],
});

/** The chevron pulls the lines out. */
export const OutdentIcon = /*#__PURE__*/ createIcon({
  name: "outdent",
  motion: "nudge",
  parts: [
    { d: "M4 5H20" },
    { d: "M12 10H20" },
    { d: "M12 14H20" },
    { d: "M4 19H20" },
    { d: "M7 9L4 12L7 15", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The two pages ease apart. */
export const PageBreakIcon = /*#__PURE__*/ createIcon({
  name: "page-break",
  motion: "nudge",
  parts: [
    { d: "M5 3V7A2 2 0 0 0 7 9H17A2 2 0 0 0 19 7V3", motion: { fx: "there", y: -1 } },
    { d: "M3 12H6" },
    { d: "M10.5 12H13.5" },
    { d: "M18 12H21" },
    { d: "M5 21V17A2 2 0 0 1 7 15H17A2 2 0 0 1 19 17V21", motion: { fx: "there", y: 1 } },
  ],
});

/** The roller rolls along and returns. */
export const PaintRollerIcon = /*#__PURE__*/ createIcon({
  name: "paint-roller",
  motion: "nudge",
  parts: [
    { d: "M5 3L15 3A2 2 0 0 1 17 5L17 7A2 2 0 0 1 15 9L5 9A2 2 0 0 1 3 7L3 5A2 2 0 0 1 5 3Z", motion: { fx: "there", x: 1.5 } },
    { d: "M17 6H21V11H12V15" },
    { d: "M11 15L13 15A1 1 0 0 1 14 16L14 20A1 1 0 0 1 13 21L11 21A1 1 0 0 1 10 20L10 16A1 1 0 0 1 11 15Z" },
  ],
});

/** The arrow drops onto the board. */
export const PasteIcon = /*#__PURE__*/ createIcon({
  name: "paste",
  motion: "nudge",
  parts: [
    { d: "M9 4H7A2 2 0 0 0 5 6V20A2 2 0 0 0 7 22H17A2 2 0 0 0 19 20V6A2 2 0 0 0 17 4H15", solid: true },
    { d: "M10 2L14 2A1 1 0 0 1 15 3L15 5A1 1 0 0 1 14 6L10 6A1 1 0 0 1 9 5L9 3A1 1 0 0 1 10 2Z" },
    { d: "M12 10V17", motion: { fx: "there", y: 1.5 } },
    { d: "M9 14L12 17L15 14", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The slit writes on down the nib. */
export const PenIcon = /*#__PURE__*/ createIcon({
  name: "pen",
  motion: "draw",
  parts: [
    { d: "M8 3H16L19 12L12 21L5 12Z" },
    { d: "M12 10C12.828 10 13.5 10.672 13.5 11.5C13.5 12.328 12.828 13 12 13C11.172 13 10.5 12.328 10.5 11.5C10.5 10.672 11.172 10 12 10" },
    { d: "M12 13V21", motion: { fx: "draw" } },
  ],
});

/** The two arrows step toward the boxes they point at. */
export const ReplaceIcon = /*#__PURE__*/ createIcon({
  name: "replace",
  motion: "nudge",
  parts: [
    { d: "M5 3L9 3A2 2 0 0 1 11 5L11 9A2 2 0 0 1 9 11L5 11A2 2 0 0 1 3 9L3 5A2 2 0 0 1 5 3Z" },
    { d: "M15 13L19 13A2 2 0 0 1 21 15L21 19A2 2 0 0 1 19 21L15 21A2 2 0 0 1 13 19L13 15A2 2 0 0 1 15 13Z" },
    { d: "M14 6H16A2 2 0 0 1 18 8V10.5", motion: { fx: "there", y: 1 } },
    { d: "M16 8.5L18 10.5L20 8.5", motion: { fx: "there", y: 1 } },
    { d: "M10 18H8A2 2 0 0 1 6 16V13.5", motion: { fx: "there", y: -1 } },
    { d: "M4 15.5L6 13.5L8 15.5", motion: { fx: "there", y: -1 } },
  ],
});

/** The pointer steps into the marquee. */
export const SelectIcon = /*#__PURE__*/ createIcon({
  name: "select",
  motion: "nudge",
  parts: [
    { d: "M3 8V6A3 3 0 0 1 6 3H8" },
    { d: "M11 3H13" },
    { d: "M16 3H18A3 3 0 0 1 21 6V8" },
    { d: "M3 13V11" },
    { d: "M8 21H6A3 3 0 0 1 3 18V16" },
    { d: "M13 13L20.5 15.5L17 17L15.5 20.5Z", motion: { fx: "there", x: -1.25, y: -1.25 } },
  ],
});

/** The corners step outward and return. */
export const SelectAllIcon = /*#__PURE__*/ createIcon({
  name: "select-all",
  motion: "nudge",
  parts: [
    { d: "M3 8V6A3 3 0 0 1 6 3H8", motion: { fx: "there", x: -1, y: -1 } },
    { d: "M11 3H13" },
    { d: "M16 3H18A3 3 0 0 1 21 6V8", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M21 11V13" },
    { d: "M21 16V18A3 3 0 0 1 18 21H16", motion: { fx: "there", x: 1, y: 1 } },
    { d: "M13 21H11" },
    { d: "M8 21H6A3 3 0 0 1 3 18V16", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M3 13V11" },
  ],
});

/** The signature writes on over its line. */
export const SignatureIcon = /*#__PURE__*/ createIcon({
  name: "signature",
  motion: "draw",
  parts: [
    { d: "M3 17C5 13 6.5 8 8.5 8S9 16 11 16S13.5 11 15 11S15.5 15 17 15H21", motion: { fx: "draw" } },
    { d: "M3 21H21" },
  ],
});

/** The check writes on under the letter. */
export const SpellCheckIcon = /*#__PURE__*/ createIcon({
  name: "spell-check",
  motion: "draw",
  parts: [
    { d: "M4 16L8.5 4L13 16" },
    { d: "M5.5 12H11.5" },
    { d: "M13 18.5L15.5 21L21 15", motion: { fx: "draw" } },
  ],
});

/** The numeral drops into place. */
export const SubscriptIcon = /*#__PURE__*/ createIcon({
  name: "subscript",
  motion: "nudge",
  parts: [
    { d: "M4 6L12 16" },
    { d: "M12 6L4 16" },
    { d: "M16 13.5A2 2 0 0 1 20 13.5C20 15.5 16 16.5 16 19H20", motion: { fx: "arrive", y: -2, opacity: 0 } },
  ],
});

/** The numeral rises into place. */
export const SuperscriptIcon = /*#__PURE__*/ createIcon({
  name: "superscript",
  motion: "nudge",
  parts: [
    { d: "M4 8L12 18" },
    { d: "M12 8L4 18" },
    { d: "M16 5.5A2 2 0 0 1 20 5.5C20 7.5 16 8.5 16 11H20", motion: { fx: "arrive", y: 2, opacity: 0 } },
  ],
});

/** The letter writes on inside the box. */
export const TextBoxIcon = /*#__PURE__*/ createIcon({
  name: "text-box",
  motion: "draw",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M8 8H16", motion: { fx: "draw", order: 0 } },
    { d: "M12 8V16", motion: { fx: "draw", order: 1 } },
  ],
});

/** The bar of color writes on under the letter. */
export const TextColorIcon = /*#__PURE__*/ createIcon({
  name: "text-color",
  motion: "draw",
  parts: [
    { d: "M6 16L12 3L18 16" },
    { d: "M8.3 11H15.7" },
    { d: "M5 20.5H19", motion: { fx: "draw" } },
  ],
});

/** The two columns write on, line by line. */
export const TextColumnsIcon = /*#__PURE__*/ createIcon({
  name: "text-columns",
  motion: "draw",
  parts: [
    { d: "M4 6H10", motion: { fx: "draw", order: 0 } },
    { d: "M14 6H20", motion: { fx: "draw", order: 0 } },
    { d: "M4 10H10", motion: { fx: "draw", order: 1 } },
    { d: "M14 10H20", motion: { fx: "draw", order: 1 } },
    { d: "M4 14H10", motion: { fx: "draw", order: 2 } },
    { d: "M14 14H20", motion: { fx: "draw", order: 2 } },
    { d: "M4 18H10", motion: { fx: "draw", order: 3 } },
    { d: "M14 18H20", motion: { fx: "draw", order: 3 } },
  ],
});

/** The plus turns into place beside the letter. */
export const TextGrowIcon = /*#__PURE__*/ createIcon({
  name: "text-grow",
  motion: "turn",
  parts: [
    { d: "M4 19L9.5 5L15 19" },
    { d: "M6 14H13" },
    { d: "M16 8H22", motion: { fx: "arrive", rotate: -90, origin: [19, 8] } },
    { d: "M19 5V11", motion: { fx: "arrive", rotate: -90, origin: [19, 8] } },
  ],
});

/** The arrow leans right and returns. */
export const TextLtrIcon = /*#__PURE__*/ createIcon({
  name: "text-ltr",
  motion: "nudge",
  parts: [
    { d: "M9 9.5H8A2.75 2.75 0 0 1 8 4H14" },
    { d: "M9 4V14" },
    { d: "M13 4V14" },
    { d: "M5 19H19", motion: { fx: "there", x: 1.5 } },
    { d: "M16 16L19 19L16 22", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The arrow leans left and returns. */
export const TextRtlIcon = /*#__PURE__*/ createIcon({
  name: "text-rtl",
  motion: "nudge",
  parts: [
    { d: "M9 9.5H8A2.75 2.75 0 0 1 8 4H14" },
    { d: "M9 4V14" },
    { d: "M13 4V14" },
    { d: "M5 19H19", motion: { fx: "there", x: -1.5 } },
    { d: "M8 16L5 19L8 22", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The line draws in and returns. */
export const TextShrinkIcon = /*#__PURE__*/ createIcon({
  name: "text-shrink",
  motion: "nudge",
  parts: [
    { d: "M4 19L9.5 5L15 19" },
    { d: "M6 14H13" },
    { d: "M16 8H22", motion: { fx: "there", scale: [0.6, 1], origin: [19, 8] } },
  ],
});

/** The small letter lifts beside the large one. */
export const TextSizeIcon = /*#__PURE__*/ createIcon({
  name: "text-size",
  motion: "nudge",
  parts: [
    { d: "M3 6H13" },
    { d: "M8 6V19" },
    { d: "M15 11H21", motion: { fx: "there", y: -1.5 } },
    { d: "M18 11V19", motion: { fx: "there", y: -1.5 } },
  ],
});

/** Two lines write on in the field. */
export const TextareaIcon = /*#__PURE__*/ createIcon({
  name: "textarea",
  motion: "draw",
  parts: [
    { d: "M6 4L18 4A3 3 0 0 1 21 7L21 17A3 3 0 0 1 18 20L6 20A3 3 0 0 1 3 17L3 7A3 3 0 0 1 6 4Z" },
    { d: "M7 9H17", motion: { fx: "draw", order: 0 } },
    { d: "M7 13H13", motion: { fx: "draw", order: 1 } },
    { d: "M17.5 13.5L14.5 16.5" },
  ],
});

/** The bracket writes on under the word. */
export const WholeWordIcon = /*#__PURE__*/ createIcon({
  name: "whole-word",
  motion: "draw",
  parts: [
    { d: "M8 10.5C9.381 10.5 10.5 11.619 10.5 13C10.5 14.381 9.381 15.5 8 15.5C6.619 15.5 5.5 14.381 5.5 13C5.5 11.619 6.619 10.5 8 10.5" },
    { d: "M10.5 10.5L10.5 15.5" },
    { d: "M14 7L14 15.5" },
    { d: "M16.5 10.5C17.881 10.5 19 11.619 19 13C19 14.381 17.881 15.5 16.5 15.5C15.119 15.5 14 14.381 14 13C14 11.619 15.119 10.5 16.5 10.5" },
    { d: "M4 18V20H20V18", motion: { fx: "draw" } },
  ],
});

/** The second line writes round and back. */
export const WrapTextIcon = /*#__PURE__*/ createIcon({
  name: "wrap-text",
  motion: "draw",
  parts: [
    { d: "M4 6H20" },
    { d: "M4 12H17A3 3 0 0 1 17 18H12.5", motion: { fx: "draw", order: 0 } },
    { d: "M15 15.5L12.5 18L15 20.5", motion: { fx: "arrive", x: 2, opacity: 0, order: 3 } },
    { d: "M4 18H8" },
  ],
});

/** Every glyph of the family, by name. */
export const editingIcons = {
  bold: BoldIcon,
  italic: ItalicIcon,
  underline: UnderlineIcon,
  strikethrough: StrikethroughIcon,
  text: TextIcon,
  heading: HeadingIcon,
  paragraph: ParagraphIcon,
  quote: QuoteIcon,
  "align-left": AlignLeftIcon,
  "align-center": AlignCenterIcon,
  "align-right": AlignRightIcon,
  "align-justify": AlignJustifyIcon,
  backspace: BackspaceIcon,
  "case-lower": CaseLowerIcon,
  "case-upper": CaseUpperIcon,
  "clear-format": ClearFormatIcon,
  clipboard: ClipboardIcon,
  "code-block": CodeBlockIcon,
  compose: ComposeIcon,
  "cursor-text": CursorTextIcon,
  "delete-forward": DeleteForwardIcon,
  divider: DividerIcon,
  "drop-cap": DropCapIcon,
  eraser: EraserIcon,
  font: FontIcon,
  hash: HashIcon,
  "heading-1": Heading1Icon,
  "heading-2": Heading2Icon,
  "heading-3": Heading3Icon,
  "heading-4": Heading4Icon,
  highlight: HighlightIcon,
  indent: IndentIcon,
  "inline-code": InlineCodeIcon,
  input: InputIcon,
  "letter-spacing": LetterSpacingIcon,
  "line-break": LineBreakIcon,
  "line-height": LineHeightIcon,
  "list-checks": ListChecksIcon,
  "list-ordered": ListOrderedIcon,
  omega: OmegaIcon,
  outdent: OutdentIcon,
  "page-break": PageBreakIcon,
  "paint-roller": PaintRollerIcon,
  paste: PasteIcon,
  pen: PenIcon,
  replace: ReplaceIcon,
  select: SelectIcon,
  "select-all": SelectAllIcon,
  signature: SignatureIcon,
  "spell-check": SpellCheckIcon,
  subscript: SubscriptIcon,
  superscript: SuperscriptIcon,
  "text-box": TextBoxIcon,
  "text-color": TextColorIcon,
  "text-columns": TextColumnsIcon,
  "text-grow": TextGrowIcon,
  "text-ltr": TextLtrIcon,
  "text-rtl": TextRtlIcon,
  "text-shrink": TextShrinkIcon,
  "text-size": TextSizeIcon,
  textarea: TextareaIcon,
  "whole-word": WholeWordIcon,
  "wrap-text": WrapTextIcon,
} as const;
