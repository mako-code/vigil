"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the reactions family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: outline (heart), filled (heart-filled). */
export const heart = /*#__PURE__*/ defineForms("heart", {
  outline: [mote(12, 12.5), "M12 20.5L4.6 11.95A4.5 4.5 0 1 1 12 6.94A4.5 4.5 0 1 1 19.4 11.95Z"],
  filled: [{ d: "M12 20.5L4.6 11.95A4.5 4.5 0 1 1 12 6.94A4.5 4.5 0 1 1 19.4 11.95Z", fill: true }, "M12 20.5L4.6 11.95A4.5 4.5 0 1 1 12 6.94A4.5 4.5 0 1 1 19.4 11.95Z"],
});

/** One icon in 2 states: outline (star), filled (star-filled). */
export const star = /*#__PURE__*/ defineForms("star", {
  outline: [mote(12, 12.75), "M12 2.75L14.29 9.59L21.51 9.66L15.71 13.96L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L9.71 9.59Z"],
  filled: [{ d: "M12 2.75L14.29 9.59L21.51 9.66L15.71 13.96L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L9.71 9.59Z", fill: true }, "M12 2.75L14.29 9.59L21.51 9.66L15.71 13.96L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L9.71 9.59Z"],
});

/** One icon in 2 states: star, star-off. */
export const starOff = /*#__PURE__*/ defineForms("star-off", {
  star: ["M16.656 16.959L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L9.315 9.594", "M9.315 9.594L9.71 9.59L12 2.75L14.29 9.59L21.51 9.66L15.71 13.96L16.656 16.959", mote(3, 3)],
  "star-off": ["M17.845 20.73L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L6.734 9.619", "M10.403 7.518L12 2.75L14.29 9.59L21.51 9.66L16.362 13.477", "M3 3L21 21"],
});

/** One icon in 2 states: outline (bookmark), filled (bookmark-filled). */
export const bookmark = /*#__PURE__*/ defineForms("bookmark", {
  outline: [mote(12, 9), "M7 3.5H17A1 1 0 0 1 18 4.5V20.5L12 16.5L6 20.5V4.5A1 1 0 0 1 7 3.5Z"],
  filled: [{ d: "M7 3.5H17A1 1 0 0 1 18 4.5V20.5L12 16.5L6 20.5V4.5A1 1 0 0 1 7 3.5Z", fill: true }, "M7 3.5H17A1 1 0 0 1 18 4.5V20.5L12 16.5L6 20.5V4.5A1 1 0 0 1 7 3.5Z"],
});

/** One icon in 2 states: outline (thumbs-up), filled (thumbs-up-filled). */
export const thumbsUp = /*#__PURE__*/ defineForms("thumbs-up", {
  outline: [mote(13, 15), "M7 11L11 4A2.5 2.5 0 0 1 14.2 7L13.5 10H18.5A2.5 2.5 0 0 1 20.96 12.9L20 18.5A3 3 0 0 1 17 21H7", "M4 10L6 10A1 1 0 0 1 7 11L7 20A1 1 0 0 1 6 21L4 21A1 1 0 0 1 3 20L3 11A1 1 0 0 1 4 10Z"],
  filled: [{ d: "M7 11L11 4A2.5 2.5 0 0 1 14.2 7L13.5 10H18.5A2.5 2.5 0 0 1 20.96 12.9L20 18.5A3 3 0 0 1 17 21H7Z", fill: true }, "M7 11L11 4A2.5 2.5 0 0 1 14.2 7L13.5 10H18.5A2.5 2.5 0 0 1 20.96 12.9L20 18.5A3 3 0 0 1 17 21H7", "M4 10L6 10A1 1 0 0 1 7 11L7 20A1 1 0 0 1 6 21L4 21A1 1 0 0 1 3 20L3 11A1 1 0 0 1 4 10Z"],
});

// ---------------------------------------------------------------- glyphs

/** The heart fills while it is held on. */
export const HeartIcon = /*#__PURE__*/ createIcon({
  name: "heart",
  motion: "fill",
  parts: [
    { d: "M12 20.5L4.6 11.95A4.5 4.5 0 1 1 12 6.94A4.5 4.5 0 1 1 19.4 11.95Z", solid: false },
  ],
});

/** It lifts while it is held on. */
export const HeartFilledIcon = /*#__PURE__*/ createIcon({
  name: "heart-filled",
  motion: "lift",
  parts: [
    { d: "M12 20.5L4.6 11.95A4.5 4.5 0 1 1 12 6.94A4.5 4.5 0 1 1 19.4 11.95Z", fill: true },
    { d: "M12 20.5L4.6 11.95A4.5 4.5 0 1 1 12 6.94A4.5 4.5 0 1 1 19.4 11.95Z" },
  ],
});

/** The star fills while it is held on. */
export const StarIcon = /*#__PURE__*/ createIcon({
  name: "star",
  motion: "fill",
  parts: [
    { d: "M12 2.75L14.29 9.59L21.51 9.66L15.71 13.96L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L9.71 9.59Z", solid: false },
  ],
});

/** A fifth of a turn brings the star back to itself. */
export const StarFilledIcon = /*#__PURE__*/ createIcon({
  name: "star-filled",
  motion: "turn",
  turn: 72,
  parts: [
    { d: "M12 2.75L14.29 9.59L21.51 9.66L15.71 13.96L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L9.71 9.59Z", fill: true },
    { d: "M12 2.75L14.29 9.59L21.51 9.66L15.71 13.96L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L9.71 9.59Z" },
  ],
});

/** The ribbon fills while it is held on. */
export const BookmarkIcon = /*#__PURE__*/ createIcon({
  name: "bookmark",
  motion: "fill",
  parts: [
    { d: "M7 3.5H17A1 1 0 0 1 18 4.5V20.5L12 16.5L6 20.5V4.5A1 1 0 0 1 7 3.5Z", solid: false },
  ],
});

/** The ribbon dips and returns. */
export const BookmarkFilledIcon = /*#__PURE__*/ createIcon({
  name: "bookmark-filled",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M7 3.5H17A1 1 0 0 1 18 4.5V20.5L12 16.5L6 20.5V4.5A1 1 0 0 1 7 3.5Z", fill: true },
    { d: "M7 3.5H17A1 1 0 0 1 18 4.5V20.5L12 16.5L6 20.5V4.5A1 1 0 0 1 7 3.5Z" },
  ],
});

/** The thumb tips up from the wrist. */
export const ThumbsUpIcon = /*#__PURE__*/ createIcon({
  name: "thumbs-up",
  motion: "nudge",
  parts: [
    { d: "M7 11L11 4A2.5 2.5 0 0 1 14.2 7L13.5 10H18.5A2.5 2.5 0 0 1 20.96 12.9L20 18.5A3 3 0 0 1 17 21H7", solid: false, motion: { fx: "there", rotate: -9, origin: [3, 20] } },
    { d: "M4 10L6 10A1 1 0 0 1 7 11L7 20A1 1 0 0 1 6 21L4 21A1 1 0 0 1 3 20L3 11A1 1 0 0 1 4 10Z", solid: false, motion: { fx: "there", rotate: -9, origin: [3, 20] } },
  ],
});

/** The thumb tips up from the wrist. */
export const ThumbsUpFilledIcon = /*#__PURE__*/ createIcon({
  name: "thumbs-up-filled",
  motion: "nudge",
  parts: [
    { d: "M7 11L11 4A2.5 2.5 0 0 1 14.2 7L13.5 10H18.5A2.5 2.5 0 0 1 20.96 12.9L20 18.5A3 3 0 0 1 17 21H7Z", fill: true, motion: { fx: "there", rotate: -9, origin: [3, 20] } },
    { d: "M7 11L11 4A2.5 2.5 0 0 1 14.2 7L13.5 10H18.5A2.5 2.5 0 0 1 20.96 12.9L20 18.5A3 3 0 0 1 17 21H7", motion: { fx: "there", rotate: -9, origin: [3, 20] } },
    { d: "M4 10L6 10A1 1 0 0 1 7 11L7 20A1 1 0 0 1 6 21L4 21A1 1 0 0 1 3 20L3 11A1 1 0 0 1 4 10Z", solid: false, motion: { fx: "there", rotate: -9, origin: [3, 20] } },
  ],
});

/** The check writes on beside the ribbon. */
export const BookmarkCheckIcon = /*#__PURE__*/ createIcon({
  name: "bookmark-check",
  motion: "nudge",
  parts: [
    { d: "M12.574 16.883L12 16.5L6 20.5V4.5C6 4.235 6.105 3.98 6.293 3.793C6.48 3.605 6.735 3.5 7 3.5H17C17.265 3.5 17.52 3.605 17.707 3.793C17.895 3.98 18 4.235 18 4.5V12.46" },
    { d: "M15 18.25L17 20.25L21 16.25", motion: { fx: "draw" } },
  ],
});

/** The plus turns into place beside the ribbon. */
export const BookmarkPlusIcon = /*#__PURE__*/ createIcon({
  name: "bookmark-plus",
  motion: "nudge",
  parts: [
    { d: "M13.026 17.184L12 16.5L6 20.5V4.5C6 4.235 6.105 3.98 6.293 3.793C6.48 3.605 6.735 3.5 7 3.5H17C17.265 3.5 17.52 3.605 17.707 3.793C17.895 3.98 18 4.235 18 4.5V12.96" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The plus turns into place beside the face. */
export const EmojiPlusIcon = /*#__PURE__*/ createIcon({
  name: "emoji-plus",
  motion: "turn",
  parts: [
    { d: "M14.548 21.673C13.735 21.886 12.881 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2C17.523 2 22 6.477 22 12C22 12.881 21.886 13.735 21.673 14.548" },
    { d: "M9 9.5L9.01 9.5" },
    { d: "M15 9.5L15.01 9.5" },
    { d: "M8 14C8.772 15.497 10.315 16.438 12 16.438C12.437 16.438 12.865 16.375 13.272 16.255" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The arrows chase a step round and settle. */
export const RepostIcon = /*#__PURE__*/ createIcon({
  name: "repost",
  motion: "nudge",
  parts: [
    { d: "M5 18V8A3 3 0 0 1 8 5H17", motion: { fx: "there", x: 0.75 } },
    { d: "M14 2L17 5L14 8", motion: { fx: "there", x: 0.75 } },
    { d: "M19 6V16A3 3 0 0 1 16 19H7", motion: { fx: "there", x: -0.75 } },
    { d: "M10 16L7 19L10 22", motion: { fx: "there", x: -0.75 } },
  ],
});

/** The slash writes on across the star. */
export const StarOffIcon = /*#__PURE__*/ createIcon({
  name: "star-off",
  motion: "draw",
  parts: [
    { d: "M17.845 20.73L17.88 20.84L12 16.65L6.12 20.84L8.29 13.96L2.49 9.66L6.734 9.619" },
    { d: "M10.403 7.518L12 2.75L14.29 9.59L21.51 9.66L16.362 13.477" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The thumb tips down from the wrist. */
export const ThumbsDownIcon = /*#__PURE__*/ createIcon({
  name: "thumbs-down",
  motion: "nudge",
  parts: [
    { d: "M17 13L13 20A2.5 2.5 0 0 1 9.8 17L10.5 14H5.5A2.5 2.5 0 0 1 3.04 11.1L4 5.5A3 3 0 0 1 7 3H17", solid: false, motion: { fx: "there", rotate: -9, origin: [21, 4] } },
    { d: "M20 14H18A1 1 0 0 1 17 13V4A1 1 0 0 1 18 3H20A1 1 0 0 1 21 4V13A1 1 0 0 1 20 14Z", solid: false, motion: { fx: "there", rotate: -9, origin: [21, 4] } },
  ],
});

/** Every glyph of the family, by name. */
export const reactionIcons = {
  heart: HeartIcon,
  "heart-filled": HeartFilledIcon,
  star: StarIcon,
  "star-filled": StarFilledIcon,
  bookmark: BookmarkIcon,
  "bookmark-filled": BookmarkFilledIcon,
  "thumbs-up": ThumbsUpIcon,
  "thumbs-up-filled": ThumbsUpFilledIcon,
  "bookmark-check": BookmarkCheckIcon,
  "bookmark-plus": BookmarkPlusIcon,
  "emoji-plus": EmojiPlusIcon,
  repost: RepostIcon,
  "star-off": StarOffIcon,
  "thumbs-down": ThumbsDownIcon,
} as const;
