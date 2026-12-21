"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the playback family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 3 states: play, pause, stop. */
export const playback = /*#__PURE__*/ defineForms("playback", {
  play: ["M13 8.25L13 8.25A0 0 0 0 0 13 8.25L7 4.5A0 0 0 0 0 7 4.5L7 19.5A0 0 0 0 0 7 19.5L13 15.75A0 0 0 0 0 13 15.75L13 15.75", "M13 8.25L13 8.25A0 0 0 0 1 13 8.25L19 12A0 0 0 0 1 19 12L19 12A0 0 0 0 1 19 12L13 15.75A0 0 0 0 1 13 15.75L13 15.75"],
  pause: ["M10 12L10 5A1 1 0 0 0 9 4L7 4A1 1 0 0 0 6 5L6 19A1 1 0 0 0 7 20L9 20A1 1 0 0 0 10 19L10 12", "M14 12L14 5A1 1 0 0 1 15 4L17 4A1 1 0 0 1 18 5L18 19A1 1 0 0 1 17 20L15 20A1 1 0 0 1 14 19L14 12"],
  stop: ["M12 5L12 5A0 0 0 0 0 12 5L7 5A2 2 0 0 0 5 7L5 17A2 2 0 0 0 7 19L12 19A0 0 0 0 0 12 19L12 19", "M12 5L12 5A0 0 0 0 1 12 5L17 5A2 2 0 0 1 19 7L19 17A2 2 0 0 1 17 19L12 19A0 0 0 0 1 12 19L12 19"],
});

/** One icon in 2 states: repeat, repeat-one. */
export const repeat = /*#__PURE__*/ defineForms("repeat", {
  repeat: ["M17 3L20 6L17 9", "M4 11V9A3 3 0 0 1 7 6H20", "M7 15L4 18L7 21", "M20 13V15A3 3 0 0 1 17 18H4", mote(12, 12)],
  "repeat-one": ["M17 3L20 6L17 9", "M4 11V9A3 3 0 0 1 7 6H20", "M7 15L4 18L7 21", "M20 13V15A3 3 0 0 1 17 18H4", "M11 10H12V14"],
});

/** One icon in 3 states: mute (volume-mute), low (volume-low), high (volume-high). */
export const volume = /*#__PURE__*/ defineForms("volume", {
  mute: ["M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z", "M16 9.5L21 14.5", "M21 9.5L16 14.5"],
  low: ["M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z", "M15.064 9.429C16.312 10.916 16.312 13.084 15.064 14.571", mote(17, 12)],
  high: ["M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z", "M15.064 9.429C16.312 10.916 16.312 13.084 15.064 14.571", "M17.657 6.343C20.781 9.467 20.781 14.533 17.657 17.657"],
});

/** One icon in 2 states: mic, mic-off. */
export const mic = /*#__PURE__*/ defineForms("mic", {
  mic: ["M12 17V21", "M9 21H15", "M6 11C6 14.314 8.686 17 12 17C13.389 17 14.668 16.528 15.685 15.736", "M15.685 15.736C17.094 14.638 18 12.925 18 11", "M12.135 13.997L12 14L12 14C11.204 14 10.441 13.684 9.879 13.121C9.316 12.559 9 11.796 9 11V9.74", "M9 9.74V6C9 5.204 9.316 4.441 9.879 3.879C10.441 3.316 11.204 3 12 3L12 3C12.796 3 13.559 3.316 14.121 3.879C14.684 4.441 15 5.204 15 6V11C15 11.796 14.684 12.559 14.121 13.121C13.591 13.652 12.882 13.963 12.135 13.997", mote(3, 3)],
  "mic-off": ["M12 17V21", "M9 21H15", "M6 11C6 14.314 8.686 17 12 17C12.638 17 13.254 16.9 13.831 16.716", "M17.08 14.195C17.663 13.27 18 12.174 18 11", "M10.91 13.795C10.527 13.646 10.175 13.418 9.879 13.121C9.582 12.825 9.354 12.473 9.205 12.09", "M9 6.115V6C9 5.204 9.316 4.441 9.879 3.879C10.441 3.316 11.204 3 12 3L12 3C12.796 3 13.559 3.316 14.121 3.879C14.684 4.441 15 5.204 15 6V11C15 11.329 14.946 11.652 14.843 11.958", "M3 3L21 21"],
});

/** One icon in 2 states: captions, captions-off. */
export const captions = /*#__PURE__*/ defineForms("captions", {
  captions: ["M6.443 5H19C19.796 5 20.559 5.316 21.121 5.879C21.684 6.441 22 7.204 22 8V16C22 16.796 21.684 17.559 21.121 18.121C20.773 18.47 20.347 18.724 19.884 18.867", "M19.884 18.867C19.6 18.954 19.302 19 19 19H5C4.204 19 3.441 18.684 2.879 18.121C2.316 17.559 2 16.796 2 16V8C2 7.204 2.316 6.441 2.879 5.879C3.441 5.316 4.204 5 5 5H6.443", "M10.5 9H8C7.735 9 7.48 9.105 7.293 9.293C7.105 9.48 7 9.735 7 10V14C7 14.265 7.105 14.52 7.293 14.707C7.48 14.895 7.735 15 8 15H10.5", "M17 9H14.5C14.235 9 13.98 9.105 13.793 9.293C13.605 9.48 13.5 9.735 13.5 10V14C13.5 14.265 13.605 14.52 13.793 14.707C13.98 14.895 14.235 15 14.5 15H17", mote(3, 3)],
  "captions-off": ["M7.885 5H19C19.796 5 20.559 5.316 21.121 5.879C21.684 6.441 22 7.204 22 8V16C22 16.796 21.684 17.559 21.121 18.121L21.063 18.178", "M16.115 19H5C4.204 19 3.441 18.684 2.879 18.121C2.316 17.559 2 16.796 2 16V8C2 7.204 2.316 6.441 2.879 5.879L2.937 5.822", "M7.006 9.891C7.002 9.927 7 9.963 7 10V14C7 14.265 7.105 14.52 7.293 14.707C7.48 14.895 7.735 15 8 15H10.5", "M17 9H14.5C14.235 9 13.98 9.105 13.793 9.293C13.605 9.48 13.5 9.735 13.5 10V10.615", "M3 3L21 21"],
});

/** One icon in 2 states: screen-share, screen-share-off. */
export const screenShare = /*#__PURE__*/ defineForms("screen-share", {
  "screen-share": ["M5.943 4H19C19.796 4 20.559 4.316 21.121 4.879C21.684 5.441 22 6.204 22 7V14C22 14.796 21.684 15.559 21.121 16.121C20.559 16.684 19.796 17 19 17H18.899", "M18.899 17H5C4.204 17 3.441 16.684 2.879 16.121C2.316 15.559 2 14.796 2 14V7C2 6.204 2.316 5.441 2.879 4.879C3.441 4.316 4.204 4 5 4H5.943", "M6 20.5H18", "M8.5 13.5L11 11", "M11 11L15 7", "M10.5 7H15V11.5", mote(3, 3)],
  "screen-share-off": ["M6.885 4H19C19.796 4 20.559 4.316 21.121 4.879C21.684 5.441 22 6.204 22 7V14C22 14.796 21.684 15.559 21.121 16.121C20.747 16.496 20.284 16.761 19.781 16.896", "M14.115 17H5C4.204 17 3.441 16.684 2.879 16.121C2.316 15.559 2 14.796 2 14V7C2 6.416 2.17 5.85 2.483 5.368", "M6 20.5H17.615", "M8.5 13.5L9.558 12.442", "M12.442 9.558L15 7", "M10.5 7H15V11.5", "M3 3L21 21"],
});

/** One icon in 2 states: video, video-off. */
export const video = /*#__PURE__*/ defineForms("video", {
  video: ["M6.942 7H13C13.53 7 14.039 7.211 14.414 7.586C14.789 7.961 15 8.47 15 9V15C15 15.245 14.955 15.485 14.87 15.71", "M14.87 15.71C14.77 15.972 14.616 16.212 14.414 16.414C14.039 16.789 13.53 17 13 17H4C3.47 17 2.961 16.789 2.586 16.414C2.211 16.039 2 15.53 2 15V9C2 8.47 2.211 7.961 2.586 7.586C2.961 7.211 3.47 7 4 7H6.942", "M17 12L22 8.5V15.5Z", "M5.5 10L5.51 10", mote(3, 3)],
  "video-off": ["M9.885 7H13C13.53 7 14.039 7.211 14.414 7.586C14.789 7.961 15 8.47 15 9V12.115", "M13.901 16.786C13.624 16.925 13.316 17 13 17H4C3.47 17 2.961 16.789 2.586 16.414C2.211 16.039 2 15.53 2 15V9C2 8.47 2.211 7.961 2.586 7.586C2.961 7.211 3.47 7 4 7H4.115", "M17 12L22 8.5V15.5Z", "M5.5 10L5.51 10", "M3 3L21 21"],
});

// ---------------------------------------------------------------- glyphs

/** The triangle leans forward and returns. */
export const PlayIcon = /*#__PURE__*/ createIcon({
  name: "play",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M7 4.5L19 12L7 19.5Z" },
  ],
});

/** The bars part and close. */
export const PauseIcon = /*#__PURE__*/ createIcon({
  name: "pause",
  motion: "nudge",
  parts: [
    { d: "M7 4L9 4A1 1 0 0 1 10 5L10 19A1 1 0 0 1 9 20L7 20A1 1 0 0 1 6 19L6 5A1 1 0 0 1 7 4Z", motion: { fx: "there", x: -1 } },
    { d: "M15 4L17 4A1 1 0 0 1 18 5L18 19A1 1 0 0 1 17 20L15 20A1 1 0 0 1 14 19L14 5A1 1 0 0 1 15 4Z", motion: { fx: "there", x: 1 } },
  ],
});

/** The square lifts while it is held on. */
export const StopIcon = /*#__PURE__*/ createIcon({
  name: "stop",
  motion: "lift",
  parts: [
    { d: "M7 5L17 5A2 2 0 0 1 19 7L19 17A2 2 0 0 1 17 19L7 19A2 2 0 0 1 5 17L5 7A2 2 0 0 1 7 5Z" },
  ],
});

/** The triangle steps back to the bar. */
export const SkipBackIcon = /*#__PURE__*/ createIcon({
  name: "skip-back",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M5 5V19" },
    { d: "M19 5L8.5 12L19 19Z" },
  ],
});

/** The triangle steps on to the bar. */
export const SkipForwardIcon = /*#__PURE__*/ createIcon({
  name: "skip-forward",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M19 5V19" },
    { d: "M5 5L15.5 12L5 19Z" },
  ],
});

/** The lines write on and cross. The arrowheads land last. */
export const ShuffleIcon = /*#__PURE__*/ createIcon({
  name: "shuffle",
  motion: "draw",
  parts: [
    { d: "M3 7H6.5C9.5 7 10.5 9 12 12S14.5 17 17.5 17H21", motion: { fx: "draw", order: 0 } },
    { d: "M3 17H6.5C9.5 17 10.5 15 12 12S14.5 7 17.5 7H21", motion: { fx: "draw", order: 1 } },
    { d: "M18 4L21 7L18 10", motion: { fx: "arrive", x: -2, opacity: 0, order: 4 } },
    { d: "M18 14L21 17L18 20", motion: { fx: "arrive", x: -2, opacity: 0, order: 5 } },
  ],
});

/** The loop makes half a turn. */
export const RepeatIcon = /*#__PURE__*/ createIcon({
  name: "repeat",
  motion: "turn",
  turn: 180,
  parts: [
    { d: "M17 3L20 6L17 9" },
    { d: "M4 11V9A3 3 0 0 1 7 6H20" },
    { d: "M7 15L4 18L7 21" },
    { d: "M20 13V15A3 3 0 0 1 17 18H4" },
  ],
});

/** The numeral condenses inside the loop. */
export const RepeatOneIcon = /*#__PURE__*/ createIcon({
  name: "repeat-one",
  motion: "fill",
  parts: [
    { d: "M17 3L20 6L17 9" },
    { d: "M4 11V9A3 3 0 0 1 7 6H20" },
    { d: "M7 15L4 18L7 21" },
    { d: "M20 13V15A3 3 0 0 1 17 18H4" },
    { d: "M11 10H12V14", motion: { fx: "arrive", scale: 0.2, opacity: 0 } },
  ],
});

/** It lifts while it is held on. */
export const VolumeMuteIcon = /*#__PURE__*/ createIcon({
  name: "volume-mute",
  motion: "lift",
  parts: [
    { d: "M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z" },
    { d: "M16 9.5L21 14.5" },
    { d: "M21 9.5L16 14.5" },
  ],
});

/** One wave leaves the speaker. */
export const VolumeLowIcon = /*#__PURE__*/ createIcon({
  name: "volume-low",
  motion: "draw",
  parts: [
    { d: "M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z" },
    { d: "M15.064 9.429C16.312 10.916 16.312 13.084 15.064 14.571", motion: { fx: "arrive", x: -2, opacity: 0 } },
  ],
});

/** Two waves leave the speaker, the near one first. */
export const VolumeHighIcon = /*#__PURE__*/ createIcon({
  name: "volume-high",
  motion: "draw",
  parts: [
    { d: "M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z" },
    { d: "M15.064 9.429C16.312 10.916 16.312 13.084 15.064 14.571", motion: { fx: "arrive", x: -2, opacity: 0, order: 0 } },
    { d: "M17.657 6.343C20.781 9.467 20.781 14.533 17.657 17.657", motion: { fx: "arrive", x: -3, opacity: 0, order: 1 } },
  ],
});

/** The capsule lifts while it is held on. */
export const MicIcon = /*#__PURE__*/ createIcon({
  name: "mic",
  motion: "lift",
  parts: [
    { d: "M12 17V21" },
    { d: "M9 21H15" },
    { d: "M6 11A6 6 0 0 0 18 11" },
    { d: "M12 3L12 3A3 3 0 0 1 15 6L15 11A3 3 0 0 1 12 14L12 14A3 3 0 0 1 9 11L9 6A3 3 0 0 1 12 3Z", motion: { fx: "hold", y: -1 } },
  ],
});

/** The slash writes on across the microphone. */
export const MicOffIcon = /*#__PURE__*/ createIcon({
  name: "mic-off",
  motion: "draw",
  parts: [
    { d: "M12 17V21" },
    { d: "M9 21H15" },
    { d: "M6 11C6 14.314 8.686 17 12 17C12.638 17 13.254 16.9 13.831 16.716" },
    { d: "M17.08 14.195C17.663 13.27 18 12.174 18 11" },
    { d: "M10.91 13.795C10.527 13.646 10.175 13.418 9.879 13.121C9.582 12.825 9.354 12.473 9.205 12.09" },
    { d: "M9 6.115V6C9 5.204 9.316 4.441 9.879 3.879C10.441 3.316 11.204 3 12 3L12 3C12.796 3 13.559 3.316 14.121 3.879C14.684 4.441 15 5.204 15 6V11C15 11.329 14.946 11.652 14.843 11.958" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The record turns a step in its sleeve and settles. */
export const AlbumIcon = /*#__PURE__*/ createIcon({
  name: "album",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M12 7C14.761 7 17 9.239 17 12C17 14.761 14.761 17 12 17C9.239 17 7 14.761 7 12C7 9.239 9.239 7 12 7", solid: false },
    { d: "M12 12L12.01 12" },
    { d: "M9.181 10.974C9.484 10.141 10.141 9.484 10.974 9.181", motion: { fx: "there", rotate: 30, origin: [12, 12] } },
  ],
});

/** The corners ease out a step and back. */
export const AspectRatioIcon = /*#__PURE__*/ createIcon({
  name: "aspect-ratio",
  motion: "nudge",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z" },
    { d: "M6 12V9H9", motion: { fx: "there", x: -0.5, y: -0.5 } },
    { d: "M18 12V15H15", motion: { fx: "there", x: 0.5, y: 0.5 } },
  ],
});

/** The two Cs write on in the box. */
export const CaptionsIcon = /*#__PURE__*/ createIcon({
  name: "captions",
  motion: "draw",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z" },
    { d: "M10.5 9H8A1 1 0 0 0 7 10V14A1 1 0 0 0 8 15H10.5", motion: { fx: "draw", order: 0 } },
    { d: "M17 9H14.5A1 1 0 0 0 13.5 10V14A1 1 0 0 0 14.5 15H17", motion: { fx: "draw", order: 1 } },
  ],
});

/** The slash writes on across the captions. */
export const CaptionsOffIcon = /*#__PURE__*/ createIcon({
  name: "captions-off",
  motion: "draw",
  parts: [
    { d: "M7.885 5H19C19.796 5 20.559 5.316 21.121 5.879C21.684 6.441 22 7.204 22 8V16C22 16.796 21.684 17.559 21.121 18.121L21.063 18.178" },
    { d: "M16.115 19H5C4.204 19 3.441 18.684 2.879 18.121C2.316 17.559 2 16.796 2 16V8C2 7.204 2.316 6.441 2.879 5.879L2.937 5.822" },
    { d: "M7.006 9.891C7.002 9.927 7 9.963 7 10V14C7 14.265 7.105 14.52 7.293 14.707C7.48 14.895 7.735 15 8 15H10.5" },
    { d: "M17 9H14.5C14.235 9 13.98 9.105 13.793 9.293C13.605 9.48 13.5 9.735 13.5 10V10.615" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The reels turn a step and settle. */
export const CassetteIcon = /*#__PURE__*/ createIcon({
  name: "cassette",
  motion: "turn",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z" },
    { d: "M8 9C9.105 9 10 9.895 10 11C10 12.105 9.105 13 8 13C6.895 13 6 12.105 6 11C6 9.895 6.895 9 8 9", motion: { fx: "there", rotate: 30 } },
    { d: "M10 11L14 11" },
    { d: "M16 9C17.105 9 18 9.895 18 11C18 12.105 17.105 13 16 13C14.895 13 14 12.105 14 11C14 9.895 14.895 9 16 9", motion: { fx: "there", rotate: 30 } },
    { d: "M6 19L7.5 15.5H16.5L18 19" },
  ],
});

/** The waves write on from the corner. */
export const CastIcon = /*#__PURE__*/ createIcon({
  name: "cast",
  motion: "draw",
  parts: [
    { d: "M2 9V7A3 3 0 0 1 5 4H19A3 3 0 0 1 22 7V17A3 3 0 0 1 19 20H13" },
    { d: "M2.5 19.5L2.51 19.5" },
    { d: "M2 16.5C3.933 16.5 5.5 18.067 5.5 20", motion: { fx: "draw", order: 0 } },
    { d: "M2 13C5.866 13 9 16.134 9 20", motion: { fx: "draw", order: 1 } },
  ],
});

/** The clapper snaps down a step and lifts. */
export const ClapperboardIcon = /*#__PURE__*/ createIcon({
  name: "clapperboard",
  motion: "nudge",
  parts: [
    { d: "M3 10H19A2 2 0 0 1 21 12V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19Z" },
    { d: "M3 10L20.4 5.34L19.62 2.44L2.23 7.1Z", motion: { fx: "there", rotate: 12, origin: [3, 10] } },
    { d: "M3 14L21 14" },
  ],
});

/** The shine turns once round the disc. */
export const DiscIcon = /*#__PURE__*/ createIcon({
  name: "disc",
  motion: "turn",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", solid: false },
    { d: "M12 9C13.657 9 15 10.343 15 12C15 13.657 13.657 15 12 15C10.343 15 9 13.657 9 12C9 10.343 10.343 9 12 9", solid: false },
    { d: "M5.892 9.777C6.549 7.971 7.971 6.549 9.777 5.892", motion: { fx: "arrive", rotate: -360, origin: [12, 12] } },
  ],
});

/** The sticks tap a step and lift. */
export const DrumIcon = /*#__PURE__*/ createIcon({
  name: "drum",
  motion: "nudge",
  parts: [
    { d: "M3 9A9 3 0 0 1 21 9A9 3 0 0 1 3 9Z" },
    { d: "M3 9L3 17" },
    { d: "M21 9L21 17" },
    { d: "M3 17A9 3 0 0 0 21 17" },
    { d: "M9 6.17L5 2.5", motion: { fx: "there", rotate: 10, origin: [9, 6.17] } },
    { d: "M15 6.17L19 2.5", motion: { fx: "there", rotate: -10, origin: [15, 6.17] } },
  ],
});

/** The triangle lifts a step off its bar and settles. */
export const EjectIcon = /*#__PURE__*/ createIcon({
  name: "eject",
  motion: "nudge",
  parts: [
    { d: "M12 4L19.5 13H4.5Z", motion: { fx: "there", y: -1 } },
    { d: "M4.5 17.5L19.5 17.5" },
  ],
});

/** The levels write on from the floor. */
export const EqualizerIcon = /*#__PURE__*/ createIcon({
  name: "equalizer",
  motion: "draw",
  parts: [
    { d: "M4 20L4 13", motion: { fx: "draw", order: 0 } },
    { d: "M8 20L8 6", motion: { fx: "draw", order: 1 } },
    { d: "M12 20L12 9", motion: { fx: "draw", order: 2 } },
    { d: "M16 20L16 4", motion: { fx: "draw", order: 3 } },
    { d: "M20 20L20 12", motion: { fx: "draw", order: 4 } },
  ],
});

/** The triangles lean forward and return. */
export const FastForwardIcon = /*#__PURE__*/ createIcon({
  name: "fast-forward",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M3 6L12 12L3 18Z" },
    { d: "M12 6L21 12L12 18Z" },
  ],
});

/** The strip advances a step and settles back. */
export const FilmIcon = /*#__PURE__*/ createIcon({
  name: "film",
  motion: "nudge",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z" },
    { d: "M2 9L22 9" },
    { d: "M2 15L22 15" },
    { d: "M6 7L6.01 7", motion: { fx: "there", x: 1 } },
    { d: "M6 17L6.01 17", motion: { fx: "there", x: 1 } },
    { d: "M10 7L10.01 7", motion: { fx: "there", x: 1 } },
    { d: "M10 17L10.01 17", motion: { fx: "there", x: 1 } },
    { d: "M14 7L14.01 7", motion: { fx: "there", x: 1 } },
    { d: "M14 17L14.01 17", motion: { fx: "there", x: 1 } },
    { d: "M18 7L18.01 7", motion: { fx: "there", x: 1 } },
    { d: "M18 17L18.01 17", motion: { fx: "there", x: 1 } },
    { d: "M12 9L12 15", motion: { fx: "there", x: 1 } },
  ],
});

/** The arrow turns on a step and settles. */
export const Forward10Icon = /*#__PURE__*/ createIcon({
  name: "forward-10",
  motion: "turn",
  parts: [
    { d: "M19.52 9.26A8 8 0 1 0 19.52 14.74", motion: { fx: "there", rotate: 20, origin: [12, 12] } },
    { d: "M19.5 4.5V9.25H14.75", motion: { fx: "there", rotate: 20, origin: [12, 12] } },
    { d: "M8 11L8 16" },
    { d: "M12.25 11L12.25 11A1.75 1.75 0 0 1 14 12.75L14 14.25A1.75 1.75 0 0 1 12.25 16L12.25 16A1.75 1.75 0 0 1 10.5 14.25L10.5 12.75A1.75 1.75 0 0 1 12.25 11Z" },
  ],
});

/** The guitar sways a step and settles. */
export const GuitarIcon = /*#__PURE__*/ createIcon({
  name: "guitar",
  motion: "nudge",
  parts: [
    { d: "M15.06 14.2A3.5 3.5 0 1 0 8.94 14.2A4.5 4.5 0 1 0 15.06 14.2Z", motion: { fx: "there", rotate: -6, origin: [12, 20] } },
    { d: "M12 14.5C12.828 14.5 13.5 15.172 13.5 16C13.5 16.828 12.828 17.5 12 17.5C11.172 17.5 10.5 16.828 10.5 16C10.5 15.172 11.172 14.5 12 14.5", motion: { fx: "there", rotate: -6, origin: [12, 20] } },
    { d: "M12 5.5L12 9", motion: { fx: "there", rotate: -6, origin: [12, 20] } },
    { d: "M11.5 2L12.5 2A1 1 0 0 1 13.5 3L13.5 4.5A1 1 0 0 1 12.5 5.5L11.5 5.5A1 1 0 0 1 10.5 4.5L10.5 3A1 1 0 0 1 11.5 2Z", motion: { fx: "there", rotate: -6, origin: [12, 20] } },
  ],
});

/** The cups press in a step and part. */
export const HeadphonesIcon = /*#__PURE__*/ createIcon({
  name: "headphones",
  motion: "nudge",
  parts: [
    { d: "M4 15V13A8 8 0 0 1 20 13V15" },
    { d: "M4 15L6 15A1 1 0 0 1 7 16L7 20A1 1 0 0 1 6 21L4 21A1 1 0 0 1 3 20L3 16A1 1 0 0 1 4 15Z", motion: { fx: "there", x: 0.5 } },
    { d: "M18 15L20 15A1 1 0 0 1 21 16L21 20A1 1 0 0 1 20 21L18 21A1 1 0 0 1 17 20L17 16A1 1 0 0 1 18 15Z", motion: { fx: "there", x: -0.5 } },
  ],
});

/** The mic swings a step toward the mouth and back. */
export const HeadsetIcon = /*#__PURE__*/ createIcon({
  name: "headset",
  motion: "nudge",
  parts: [
    { d: "M4 13V12A8 8 0 0 1 20 12V13" },
    { d: "M4 13L6 13A1 1 0 0 1 7 14L7 18A1 1 0 0 1 6 19L4 19A1 1 0 0 1 3 18L3 14A1 1 0 0 1 4 13Z" },
    { d: "M18 13L20 13A1 1 0 0 1 21 14L21 18A1 1 0 0 1 20 19L18 19A1 1 0 0 1 17 18L17 14A1 1 0 0 1 18 13Z" },
    { d: "M19 19V19.5A2 2 0 0 1 17 21.5H13", motion: { fx: "there", rotate: 8, origin: [19, 19] } },
  ],
});

/** The loop writes on between its markers. */
export const LoopSectionIcon = /*#__PURE__*/ createIcon({
  name: "loop-section",
  motion: "draw",
  parts: [
    { d: "M4 6L4 20" },
    { d: "M8 15A4 4 0 1 1 16 15", motion: { fx: "draw" } },
    { d: "M14 13L16 15L18 13" },
    { d: "M20 6L20 20" },
  ],
});

/** The note lifts a step in the bubble and settles. */
export const LyricsIcon = /*#__PURE__*/ createIcon({
  name: "lyrics",
  motion: "nudge",
  parts: [
    { d: "M6 4H18A3 3 0 0 1 21 7V14A3 3 0 0 1 18 17H11L6 21V17A3 3 0 0 1 3 14V7A3 3 0 0 1 6 4Z" },
    { d: "M10 10.5C11.105 10.5 12 11.395 12 12.5C12 13.605 11.105 14.5 10 14.5C8.895 14.5 8 13.605 8 12.5C8 11.395 8.895 10.5 10 10.5", motion: { fx: "there", y: -0.75 } },
    { d: "M12 12.5L12 7.5", motion: { fx: "there", y: -0.75 } },
    { d: "M12 7.5L15.5 8.5", motion: { fx: "there", y: -0.75 } },
  ],
});

/** The arm swings a step and returns. */
export const MetronomeIcon = /*#__PURE__*/ createIcon({
  name: "metronome",
  motion: "nudge",
  parts: [
    { d: "M8 3H16L20 21H4Z" },
    { d: "M4.89 17L19.11 17" },
    { d: "M12 17L14.5 7", motion: { fx: "there", rotate: -20, origin: [12, 17] } },
  ],
});

/** The note lifts a step and settles. */
export const MusicNoteIcon = /*#__PURE__*/ createIcon({
  name: "music-note",
  motion: "nudge",
  nudge: [0, -0.75],
  parts: [
    { d: "M8 15C9.657 15 11 16.343 11 18C11 19.657 9.657 21 8 21C6.343 21 5 19.657 5 18C5 16.343 6.343 15 8 15" },
    { d: "M11 18L11 3" },
    { d: "M11 3C11 6 17 6 17 10" },
  ],
});

/** The notes lift a step and settle. */
export const MusicNotesIcon = /*#__PURE__*/ createIcon({
  name: "music-notes",
  motion: "nudge",
  nudge: [0, -0.75],
  parts: [
    { d: "M6.5 15.5C7.881 15.5 9 16.619 9 18C9 19.381 7.881 20.5 6.5 20.5C5.119 20.5 4 19.381 4 18C4 16.619 5.119 15.5 6.5 15.5" },
    { d: "M9 18L9 5" },
    { d: "M16.5 15.5C17.881 15.5 19 16.619 19 18C19 19.381 17.881 20.5 16.5 20.5C15.119 20.5 14 19.381 14 18C14 16.619 15.119 15.5 16.5 15.5" },
    { d: "M19 18L19 5" },
    { d: "M9 5L19 5" },
    { d: "M9 8.5L19 8.5" },
  ],
});

/** The levels write on beside the note. */
export const NowPlayingIcon = /*#__PURE__*/ createIcon({
  name: "now-playing",
  motion: "draw",
  parts: [
    { d: "M7 15C8.381 15 9.5 16.119 9.5 17.5C9.5 18.881 8.381 20 7 20C5.619 20 4.5 18.881 4.5 17.5C4.5 16.119 5.619 15 7 15" },
    { d: "M9.5 17.5L9.5 4" },
    { d: "M14 21L14 11", motion: { fx: "draw", order: 0 } },
    { d: "M18 21L18 7", motion: { fx: "draw", order: 1 } },
  ],
});

/** The bars part and close in the ring. */
export const PauseCircleIcon = /*#__PURE__*/ createIcon({
  name: "pause-circle",
  motion: "nudge",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M9.5 8H10.5A0.5 0.5 0 0 1 11 8.5V15.5A0.5 0.5 0 0 1 10.5 16H9.5A0.5 0.5 0 0 1 9 15.5V8.5A0.5 0.5 0 0 1 9.5 8Z", motion: { fx: "there", x: -0.5 } },
    { d: "M13.5 8H14.5A0.5 0.5 0 0 1 15 8.5V15.5A0.5 0.5 0 0 1 14.5 16H13.5A0.5 0.5 0 0 1 13 15.5V8.5A0.5 0.5 0 0 1 13.5 8Z", motion: { fx: "there", x: 0.5 } },
  ],
});

/** A key presses a step and springs back. */
export const PianoKeysIcon = /*#__PURE__*/ createIcon({
  name: "piano-keys",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M8 3L10 3A1 1 0 0 1 11 4L11 11A1 1 0 0 1 10 12L8 12A1 1 0 0 1 7 11L7 4A1 1 0 0 1 8 3Z", fill: true },
    { d: "M14 3L16 3A1 1 0 0 1 17 4L17 11A1 1 0 0 1 16 12L14 12A1 1 0 0 1 13 11L13 4A1 1 0 0 1 14 3Z", fill: true, motion: { fx: "there", y: 0.75 } },
    { d: "M9 12L9 21" },
    { d: "M15 12L15 21" },
  ],
});

/** The triangle leans forward in its ring. */
export const PlayCircleIcon = /*#__PURE__*/ createIcon({
  name: "play-circle",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M9.5 8.25L15.5 12L9.5 15.75Z" },
  ],
});

/** The triangle leans toward the bars and returns. */
export const PlayPauseIcon = /*#__PURE__*/ createIcon({
  name: "play-pause",
  motion: "nudge",
  parts: [
    { d: "M3 5.5L11 12L3 18.5Z", motion: { fx: "there", x: 1 } },
    { d: "M15 5L15 19" },
    { d: "M20 5L20 19" },
  ],
});

/** The needle swings faster a step and settles. */
export const PlaybackSpeedIcon = /*#__PURE__*/ createIcon({
  name: "playback-speed",
  motion: "nudge",
  parts: [
    { d: "M4.21 17.5A9 9 0 1 1 19.79 17.5" },
    { d: "M12 13L16 9", motion: { fx: "there", rotate: 20, origin: [12, 13] } },
    { d: "M10.5 16.5L14 18.5L10.5 20.5Z" },
  ],
});

/** The note lifts a step beside the list and settles. */
export const PlaylistIcon = /*#__PURE__*/ createIcon({
  name: "playlist",
  motion: "nudge",
  parts: [
    { d: "M3 6L15 6" },
    { d: "M3 11L15 11" },
    { d: "M3 16L9 16" },
    { d: "M15.5 15.5C16.881 15.5 18 16.619 18 18C18 19.381 16.881 20.5 15.5 20.5C14.119 20.5 13 19.381 13 18C13 16.619 14.119 15.5 15.5 15.5", motion: { fx: "there", y: -1 } },
    { d: "M18 18L18 9", motion: { fx: "there", y: -1 } },
    { d: "M18 9L21 10", motion: { fx: "there", y: -1 } },
  ],
});

/** The plus turns into place beside the list. */
export const PlaylistPlusIcon = /*#__PURE__*/ createIcon({
  name: "playlist-plus",
  motion: "nudge",
  parts: [
    { d: "M3 6L15 6" },
    { d: "M3 11L15 11" },
    { d: "M3 16L9 16" },
    { d: "M18 12.96V9" },
    { d: "M18 9L21 10" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The waves write on round the speaker. */
export const PodcastIcon = /*#__PURE__*/ createIcon({
  name: "podcast",
  motion: "draw",
  parts: [
    { d: "M12 7.5C13.381 7.5 14.5 8.619 14.5 10C14.5 11.381 13.381 12.5 12 12.5C10.619 12.5 9.5 11.381 9.5 10C9.5 8.619 10.619 7.5 12 7.5" },
    { d: "M12 12.5L12 21.5" },
    { d: "M8.46 13.54A5 5 0 1 1 15.54 13.54", motion: { fx: "draw", order: 0 } },
    { d: "M6.34 15.66A8 8 0 1 1 17.66 15.66", motion: { fx: "draw", order: 1 } },
  ],
});

/** The play mark steps forward to the top line and returns. */
export const QueueIcon = /*#__PURE__*/ createIcon({
  name: "queue",
  motion: "nudge",
  parts: [
    { d: "M3 4L7 6.5L3 9Z", motion: { fx: "there", x: 1 } },
    { d: "M10 6.5L21 6.5" },
    { d: "M3 12L21 12" },
    { d: "M3 17.5L21 17.5" },
  ],
});

/** The antenna tips a step and settles. */
export const RadioIcon = /*#__PURE__*/ createIcon({
  name: "radio",
  motion: "nudge",
  parts: [
    { d: "M5 8L19 8A3 3 0 0 1 22 11L22 18A3 3 0 0 1 19 21L5 21A3 3 0 0 1 2 18L2 11A3 3 0 0 1 5 8Z" },
    { d: "M7 8L17.5 3", motion: { fx: "there", rotate: -8, origin: [7, 8] } },
    { d: "M16 11.5C17.657 11.5 19 12.843 19 14.5C19 16.157 17.657 17.5 16 17.5C14.343 17.5 13 16.157 13 14.5C13 12.843 14.343 11.5 16 11.5", solid: false },
    { d: "M5.5 12L10 12" },
    { d: "M5.5 15L10 15" },
    { d: "M5.5 18L10 18" },
  ],
});

/** The dot closes in a step and opens. */
export const RecordIcon = /*#__PURE__*/ createIcon({
  name: "record",
  motion: "nudge",
  parts: [
    { d: "M12 5.5C15.59 5.5 18.5 8.41 18.5 12C18.5 15.59 15.59 18.5 12 18.5C8.41 18.5 5.5 15.59 5.5 12C5.5 8.41 8.41 5.5 12 5.5", fill: true, motion: { fx: "there", scale: 0.85 } },
  ],
});

/** The triangle leans forward inside the turn and returns. */
export const ReplayIcon = /*#__PURE__*/ createIcon({
  name: "replay",
  motion: "nudge",
  parts: [
    { d: "M4.48 9.26A8 8 0 1 1 4.48 14.74" },
    { d: "M4.5 4.5V9.25H9.25" },
    { d: "M11.5 9.5L16 12L11.5 14.5Z", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The arrow turns back a step and settles. */
export const Replay10Icon = /*#__PURE__*/ createIcon({
  name: "replay-10",
  motion: "turn",
  parts: [
    { d: "M4.48 9.26A8 8 0 1 1 4.48 14.74", motion: { fx: "there", rotate: -20, origin: [12, 12] } },
    { d: "M4.5 4.5V9.25H9.25", motion: { fx: "there", rotate: -20, origin: [12, 12] } },
    { d: "M10.5 11L10.5 16" },
    { d: "M14.75 11L14.75 11A1.75 1.75 0 0 1 16.5 12.75L16.5 14.25A1.75 1.75 0 0 1 14.75 16L14.75 16A1.75 1.75 0 0 1 13 14.25L13 12.75A1.75 1.75 0 0 1 14.75 11Z" },
  ],
});

/** The triangles lean back and return. */
export const RewindIcon = /*#__PURE__*/ createIcon({
  name: "rewind",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M21 6L12 12L21 18Z" },
    { d: "M12 6L3 12L12 18Z" },
  ],
});

/** The arrow leaves the screen a step and returns. */
export const ScreenShareIcon = /*#__PURE__*/ createIcon({
  name: "screen-share",
  motion: "nudge",
  parts: [
    { d: "M5 4L19 4A3 3 0 0 1 22 7L22 14A3 3 0 0 1 19 17L5 17A3 3 0 0 1 2 14L2 7A3 3 0 0 1 5 4Z" },
    { d: "M6 20.5L18 20.5" },
    { d: "M8.5 13.5L15 7", motion: { fx: "there", x: 0.75, y: -0.75 } },
    { d: "M10.5 7H15V11.5", motion: { fx: "there", x: 0.75, y: -0.75 } },
  ],
});

/** The slash writes on across the screen. */
export const ScreenShareOffIcon = /*#__PURE__*/ createIcon({
  name: "screen-share-off",
  motion: "draw",
  parts: [
    { d: "M6.885 4H19C19.796 4 20.559 4.316 21.121 4.879C21.684 5.441 22 6.204 22 7V14C22 14.796 21.684 15.559 21.121 16.121C20.747 16.496 20.284 16.761 19.781 16.896" },
    { d: "M14.115 17H5C4.204 17 3.441 16.684 2.879 16.121C2.316 15.559 2 14.796 2 14V7C2 6.416 2.17 5.85 2.483 5.368" },
    { d: "M6 20.5H17.615" },
    { d: "M8.5 13.5L9.558 12.442" },
    { d: "M12.442 9.558L15 7" },
    { d: "M10.5 7H15V11.5" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The cone swells a step and settles. */
export const SpeakerIcon = /*#__PURE__*/ createIcon({
  name: "speaker",
  motion: "nudge",
  parts: [
    { d: "M8 2L16 2A3 3 0 0 1 19 5L19 19A3 3 0 0 1 16 22L8 22A3 3 0 0 1 5 19L5 5A3 3 0 0 1 8 2Z" },
    { d: "M12 5C12.828 5 13.5 5.672 13.5 6.5C13.5 7.328 12.828 8 12 8C11.172 8 10.5 7.328 10.5 6.5C10.5 5.672 11.172 5 12 5", solid: false },
    { d: "M12 11C13.933 11 15.5 12.567 15.5 14.5C15.5 16.433 13.933 18 12 18C10.067 18 8.5 16.433 8.5 14.5C8.5 12.567 10.067 11 12 11", solid: false, motion: { fx: "there", scale: 1.15 } },
    { d: "M12 14.5L12.01 14.5" },
  ],
});

/** The cones swell a step and settle. */
export const SpeakersIcon = /*#__PURE__*/ createIcon({
  name: "speakers",
  motion: "nudge",
  parts: [
    { d: "M4 4L9 4A2 2 0 0 1 11 6L11 18A2 2 0 0 1 9 20L4 20A2 2 0 0 1 2 18L2 6A2 2 0 0 1 4 4Z" },
    { d: "M6.5 8L6.51 8" },
    { d: "M6.5 11.5C7.881 11.5 9 12.619 9 14C9 15.381 7.881 16.5 6.5 16.5C5.119 16.5 4 15.381 4 14C4 12.619 5.119 11.5 6.5 11.5", solid: false, motion: { fx: "there", scale: 1.15 } },
    { d: "M15 4L20 4A2 2 0 0 1 22 6L22 18A2 2 0 0 1 20 20L15 20A2 2 0 0 1 13 18L13 6A2 2 0 0 1 15 4Z" },
    { d: "M17.5 8L17.51 8" },
    { d: "M17.5 11.5C18.881 11.5 20 12.619 20 14C20 15.381 18.881 16.5 17.5 16.5C16.119 16.5 15 15.381 15 14C15 12.619 16.119 11.5 17.5 11.5", solid: false, motion: { fx: "there", scale: 1.15 } },
  ],
});

/** The triangle steps back to the tick. */
export const StepBackIcon = /*#__PURE__*/ createIcon({
  name: "step-back",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M19 6L11 12L19 18Z" },
    { d: "M7 8V16" },
  ],
});

/** The triangle steps on to the tick. */
export const StepForwardIcon = /*#__PURE__*/ createIcon({
  name: "step-forward",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M5 6L13 12L5 18Z" },
    { d: "M17 8L17 16" },
  ],
});

/** The square lifts in its ring. */
export const StopCircleIcon = /*#__PURE__*/ createIcon({
  name: "stop-circle",
  motion: "nudge",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M9.5 8.5H14.5A1 1 0 0 1 15.5 9.5V14.5A1 1 0 0 1 14.5 15.5H9.5A1 1 0 0 1 8.5 14.5V9.5A1 1 0 0 1 9.5 8.5Z" },
  ],
});

/** The lines write on along the bottom of the frame. */
export const SubtitlesIcon = /*#__PURE__*/ createIcon({
  name: "subtitles",
  motion: "draw",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z" },
    { d: "M6 11L13 11", motion: { fx: "draw", order: 0 } },
    { d: "M15 11L18 11", motion: { fx: "draw", order: 1 } },
    { d: "M6 15L10 15", motion: { fx: "draw", order: 2 } },
    { d: "M12 15L18 15", motion: { fx: "draw", order: 3 } },
  ],
});

/** The prongs ring a step aside and settle. */
export const TuningForkIcon = /*#__PURE__*/ createIcon({
  name: "tuning-fork",
  motion: "nudge",
  parts: [
    { d: "M8 3V9A4 4 0 0 0 16 9V3", motion: { fx: "there", x: 0.5 } },
    { d: "M12 13L12 21" },
  ],
});

/** The triangle leans forward on the screen and returns. */
export const TvPlayIcon = /*#__PURE__*/ createIcon({
  name: "tv-play",
  motion: "nudge",
  parts: [
    { d: "M5 6L19 6A3 3 0 0 1 22 9L22 17A3 3 0 0 1 19 20L5 20A3 3 0 0 1 2 17L2 9A3 3 0 0 1 5 6Z" },
    { d: "M8 2.5L12 6L16 2.5" },
    { d: "M10 10L15 13L10 16Z", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The record light blinks once. */
export const VideoIcon = /*#__PURE__*/ createIcon({
  name: "video",
  motion: "nudge",
  parts: [
    { d: "M4 7L13 7A2 2 0 0 1 15 9L15 15A2 2 0 0 1 13 17L4 17A2 2 0 0 1 2 15L2 9A2 2 0 0 1 4 7Z" },
    { d: "M17 12L22 8.5V15.5Z" },
    { d: "M5.5 10L5.51 10", motion: { fx: "there", opacity: 0.2 } },
  ],
});

/** The slash writes on across the camera. */
export const VideoOffIcon = /*#__PURE__*/ createIcon({
  name: "video-off",
  motion: "draw",
  parts: [
    { d: "M9.885 7H13C13.53 7 14.039 7.211 14.414 7.586C14.789 7.961 15 8.47 15 9V12.115" },
    { d: "M13.901 16.786C13.624 16.925 13.316 17 13 17H4C3.47 17 2.961 16.789 2.586 16.414C2.211 16.039 2 15.53 2 15V9C2 8.47 2.211 7.961 2.586 7.586C2.961 7.211 3.47 7 4 7H4.115" },
    { d: "M17 12L22 8.5V15.5Z" },
    { d: "M5.5 10L5.51 10" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The label turns a step and settles. */
export const VinylIcon = /*#__PURE__*/ createIcon({
  name: "vinyl",
  motion: "turn",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", solid: false },
    { d: "M12 5.5C15.59 5.5 18.5 8.41 18.5 12C18.5 15.59 15.59 18.5 12 18.5C8.41 18.5 5.5 15.59 5.5 12C5.5 8.41 8.41 5.5 12 5.5", dim: 0.5 },
    { d: "M12 9.5C13.381 9.5 14.5 10.619 14.5 12C14.5 13.381 13.381 14.5 12 14.5C10.619 14.5 9.5 13.381 9.5 12C9.5 10.619 10.619 9.5 12 9.5", fill: true },
    { d: "M12 4L12 5.5", motion: { fx: "there", rotate: 30, origin: [12, 12] } },
  ],
});

/** The wave writes on from left to right. */
export const WaveformIcon = /*#__PURE__*/ createIcon({
  name: "waveform",
  motion: "draw",
  parts: [
    { d: "M2 12H4.5L7 8L9.5 16L12 4.5L14.5 19.5L17 9L19.5 14L22 12", motion: { fx: "draw" } },
  ],
});

/** Every glyph of the family, by name. */
export const playbackIcons = {
  play: PlayIcon,
  pause: PauseIcon,
  stop: StopIcon,
  "skip-back": SkipBackIcon,
  "skip-forward": SkipForwardIcon,
  shuffle: ShuffleIcon,
  repeat: RepeatIcon,
  "repeat-one": RepeatOneIcon,
  "volume-mute": VolumeMuteIcon,
  "volume-low": VolumeLowIcon,
  "volume-high": VolumeHighIcon,
  mic: MicIcon,
  "mic-off": MicOffIcon,
  album: AlbumIcon,
  "aspect-ratio": AspectRatioIcon,
  captions: CaptionsIcon,
  "captions-off": CaptionsOffIcon,
  cassette: CassetteIcon,
  cast: CastIcon,
  clapperboard: ClapperboardIcon,
  disc: DiscIcon,
  drum: DrumIcon,
  eject: EjectIcon,
  equalizer: EqualizerIcon,
  "fast-forward": FastForwardIcon,
  film: FilmIcon,
  "forward-10": Forward10Icon,
  guitar: GuitarIcon,
  headphones: HeadphonesIcon,
  headset: HeadsetIcon,
  "loop-section": LoopSectionIcon,
  lyrics: LyricsIcon,
  metronome: MetronomeIcon,
  "music-note": MusicNoteIcon,
  "music-notes": MusicNotesIcon,
  "now-playing": NowPlayingIcon,
  "pause-circle": PauseCircleIcon,
  "piano-keys": PianoKeysIcon,
  "play-circle": PlayCircleIcon,
  "play-pause": PlayPauseIcon,
  "playback-speed": PlaybackSpeedIcon,
  playlist: PlaylistIcon,
  "playlist-plus": PlaylistPlusIcon,
  podcast: PodcastIcon,
  queue: QueueIcon,
  radio: RadioIcon,
  record: RecordIcon,
  replay: ReplayIcon,
  "replay-10": Replay10Icon,
  rewind: RewindIcon,
  "screen-share": ScreenShareIcon,
  "screen-share-off": ScreenShareOffIcon,
  speaker: SpeakerIcon,
  speakers: SpeakersIcon,
  "step-back": StepBackIcon,
  "step-forward": StepForwardIcon,
  "stop-circle": StopCircleIcon,
  subtitles: SubtitlesIcon,
  "tuning-fork": TuningForkIcon,
  "tv-play": TvPlayIcon,
  video: VideoIcon,
  "video-off": VideoOffIcon,
  vinyl: VinylIcon,
  waveform: WaveformIcon,
} as const;
