"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the toggles family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: eye, eye-off. */
export const eye = /*#__PURE__*/ defineForms("eye", {
  eye: ["M7.496 7.389C8.904 6.81 10.431 6.499 12 6.499C16.055 6.499 19.829 8.575 22 12C20.669 14.1 18.736 15.692 16.504 16.611", "M16.504 16.611C15.096 17.19 13.569 17.501 12 17.501C7.945 17.501 4.171 15.425 2 12C3.331 9.9 5.264 8.308 7.496 7.389", "M14.121 14.121C13.579 14.664 12.829 15 12 15C10.343 15 9 13.657 9 12C9 11.172 9.336 10.422 9.879 9.879", "M9.879 9.879C10.422 9.336 11.172 9 12 9C13.657 9 15 10.343 15 12C15 12.829 14.664 13.579 14.121 14.121", mote(3, 3)],
  "eye-off": ["M9.625 6.74C10.398 6.581 11.194 6.499 12 6.499C16.055 6.499 19.829 8.575 22 12C21.077 13.456 19.865 14.668 18.465 15.58", "M14.375 17.26C13.602 17.419 12.806 17.501 12 17.501C7.945 17.501 4.171 15.425 2 12C2.923 10.544 4.135 9.333 5.535 8.42", "M12.113 14.998L12 15C10.343 15 9 13.657 9 12L9.002 11.887", "M11.887 9.002L12 9C13.657 9 15 10.343 15 12L14.998 12.113", "M3 3L21 21"],
});

/** One icon in 2 states: lock, unlock. */
export const lock = /*#__PURE__*/ defineForms("lock", {
  lock: ["M6 10L18 10A2 2 0 0 1 20 12L20 19A2 2 0 0 1 18 21L6 21A2 2 0 0 1 4 19L4 12A2 2 0 0 1 6 10Z", "M12 14.5V16.5", "M8 10V7A4 4 0 0 1 16 7V10"],
  unlock: ["M6 10L18 10A2 2 0 0 1 20 12L20 19A2 2 0 0 1 18 21L6 21A2 2 0 0 1 4 19L4 12A2 2 0 0 1 6 10Z", "M12 14.5V16.5", "M8 10V7A4 4 0 0 1 15.46 5"],
});

/** One icon in 2 states: bell, bell-off. */
export const bell = /*#__PURE__*/ defineForms("bell", {
  bell: ["M10 20.5A2.25 2.25 0 0 0 14 20.5", "M19.567 16.959L18 15V10C18 6.686 15.314 4 12 4C9.802 4 7.881 5.181 6.836 6.943", "M6.836 6.943C6.305 7.839 6 8.884 6 10V15L4 17.5H20L19.567 16.959", "M12 2.5V4", mote(3, 3)],
  "bell-off": ["M10 20.5A2.25 2.25 0 0 0 14 20.5", "M18.461 15.576L18 15V10C18 6.686 15.314 4 12 4C10.568 4 9.254 4.501 8.223 5.338", "M6.088 8.973C6.03 9.306 6 9.65 6 10V15L4 17.5H14.615", "M12 2.5V4", "M3 3L21 21"],
});

/** One icon in 2 states: sun, moon. */
export const theme = /*#__PURE__*/ defineForms("theme", {
  sun: ["M15.35 13A3.5 3.5 0 1 1 11 8.65A3.5 3.5 0 0 1 15.35 13Z", "M12 5.5L12 2.5", "M16.6 7.4L18.72 5.28", "M18.5 12L21.5 12", "M16.6 16.6L18.72 18.72", "M12 18.5L12 21.5", "M7.4 16.6L5.28 18.72", "M5.5 12L2.5 12", "M7.4 7.4L5.28 5.28"],
  moon: ["M20 14.5A8.75 8.75 0 1 1 9.5 4A8 8 0 0 0 20 14.5Z", mote(11.5, 3.8), mote(13.5, 9.5), mote(19.5, 14.8), mote(17.7, 18.7), mote(11.5, 21.2), mote(5.3, 18.7), mote(2.8, 12.5), mote(5.3, 6.3)],
});

/** One icon in 2 states: pin, unpin. */
export const pin = /*#__PURE__*/ defineForms("pin", {
  pin: ["M12 15.5V21", "M8 3H16", "M9.5 3V9.5", "M9.5 9.5V10.5L7 15.5H17L16.856 15.211", "M16.856 15.211L14.5 10.5V3", mote(3, 3)],
  unpin: ["M12 15.5V21", "M8 3H16", "M9.5 3V6.615", "M8.872 11.757L7 15.5H12.615", "M15.615 12.73L14.5 10.5V3", "M3 3L21 21"],
});

/** One icon in 3 states: checked (checkbox-checked), indeterminate (checkbox-indeterminate), empty (checkbox). */
export const checkbox = /*#__PURE__*/ defineForms("checkbox", {
  checked: ["M7 4L17 4A3 3 0 0 1 20 7L20 17A3 3 0 0 1 17 20L7 20A3 3 0 0 1 4 17L4 7A3 3 0 0 1 7 4Z", "M8 12L11 15L16 9"],
  indeterminate: ["M7 4L17 4A3 3 0 0 1 20 7L20 17A3 3 0 0 1 17 20L7 20A3 3 0 0 1 4 17L4 7A3 3 0 0 1 7 4Z", "M8 12L16 12"],
  empty: ["M7 4L17 4A3 3 0 0 1 20 7L20 17A3 3 0 0 1 17 20L7 20A3 3 0 0 1 4 17L4 7A3 3 0 0 1 7 4Z", mote(12, 12)],
});

/** One icon in 2 states: flashlight, flashlight-off. */
export const flashlight = /*#__PURE__*/ defineForms("flashlight", {
  flashlight: ["M15 15V20C15 20.398 14.842 20.779 14.561 21.061C14.279 21.342 13.898 21.5 13.5 21.5H10.5C10.102 21.5 9.721 21.342 9.439 21.061C9.158 20.779 9 20.398 9 20V9L7.634 6.951", "M7.634 6.951L7 6V3H17V6L15 9V15", "M7 6H17", "M12 13L12.01 13", mote(3, 3)],
  "flashlight-off": ["M15 17.885V20C15 20.398 14.842 20.779 14.561 21.061C14.279 21.342 13.898 21.5 13.5 21.5H10.5C10.102 21.5 9.721 21.342 9.439 21.061C9.158 20.779 9 20.398 9 20V11.885", "M7 4.115V3H17V6L15 9V12.115", "M8.885 6H17", "M12 15L12.01 15", "M3 3L21 21"],
});

/** One icon in 2 states: checked (radio-button-checked), empty (radio-button). */
export const radio = /*#__PURE__*/ defineForms("radio", {
  checked: ["M12 3C16.971 3 21 7.029 21 12C21 16.971 16.971 21 12 21C7.029 21 3 16.971 3 12C3 7.029 7.029 3 12 3", { d: "M12 7.5C14.485 7.5 16.5 9.515 16.5 12C16.5 14.485 14.485 16.5 12 16.5C9.515 16.5 7.5 14.485 7.5 12C7.5 9.515 9.515 7.5 12 7.5", fill: true }],
  empty: ["M12 3C16.971 3 21 7.029 21 12C21 16.971 16.971 21 12 21C7.029 21 3 16.971 3 12C3 7.029 7.029 3 12 3", mote(12, 12)],
});

/** One icon in 2 states: signal, signal-off. */
export const signal = /*#__PURE__*/ defineForms("signal", {
  signal: ["M4 20L4 17", "M9 20L9 13", "M14 20V14", "M14 14V9", "M19 20V4.5", mote(3, 3)],
  "signal-off": ["M4 20L4 17", "M9 20L9 13", "M14 20V16.885", "M14 11.115V9", "M19 16.115V4.5", "M3 3L21 21"],
});

/** One icon in 2 states: low (signal-low), full (signal). */
export const signalStrength = /*#__PURE__*/ defineForms("signal-strength", {
  low: ["M4 20L4 17", "M9 20L9 13", mote(14, 20), mote(19, 20)],
  full: ["M4 20L4 17", "M9 20L9 13", "M14 20L14 9", "M19 20L19 4.5"],
});

/** One icon in 2 states: vibrate, silent. */
export const vibrate = /*#__PURE__*/ defineForms("vibrate", {
  vibrate: ["M15.999 18.061C15.984 18.569 15.775 19.053 15.414 19.414C15.039 19.789 14.53 20 14 20H10C9.47 20 8.961 19.789 8.586 19.414C8.211 19.039 8 18.53 8 18V6L8.001 5.939", "M8.001 5.939C8.016 5.431 8.225 4.947 8.586 4.586C8.961 4.211 9.47 4 10 4H14C14.53 4 15.039 4.211 15.414 4.586C15.789 4.961 16 5.47 16 6V18L15.999 18.061", "M4.5 9L4.5 15", "M19.5 9L19.5 15", mote(3, 3)],
  silent: ["M15.857 18.742C15.758 18.991 15.608 19.22 15.414 19.414C15.039 19.789 14.53 20 14 20H10C9.47 20 8.961 19.789 8.586 19.414C8.211 19.039 8 18.53 8 18V10.885", "M8.143 5.258C8.243 5.009 8.393 4.779 8.586 4.586C8.961 4.211 9.47 4 10 4H14C14.53 4 15.039 4.211 15.414 4.586C15.789 4.961 16 5.47 16 6V13.115", "M4.5 9L4.5 15", "M19.5 9L19.5 15", "M3 3L21 21"],
});

/** One icon in 2 states: off (toggle-off), on (toggle-on). */
export const toggle = /*#__PURE__*/ defineForms("toggle", {
  off: ["M7 7L17 7A5 5 0 0 1 22 12L22 12A5 5 0 0 1 17 17L7 17A5 5 0 0 1 2 12L2 12A5 5 0 0 1 7 7Z", { d: "M7 9C8.657 9 10 10.343 10 12C10 13.657 8.657 15 7 15C5.343 15 4 13.657 4 12C4 10.343 5.343 9 7 9", fill: true }],
  on: ["M7 7L17 7A5 5 0 0 1 22 12L22 12A5 5 0 0 1 17 17L7 17A5 5 0 0 1 2 12L2 12A5 5 0 0 1 7 7Z", { d: "M17 9C18.657 9 20 10.343 20 12C20 13.657 18.657 15 17 15C15.343 15 14 13.657 14 12C14 10.343 15.343 9 17 9", fill: true }],
});

/** One icon in 2 states: wifi, wifi-off. */
export const wifi = /*#__PURE__*/ defineForms("wifi", {
  wifi: ["M12 18.5L12.01 18.5", "M9.172 15.672C10.734 14.109 13.266 14.109 14.828 15.672", "M6.343 12.843C7.636 11.55 9.261 10.792 10.944 10.57", "M10.944 10.57C13.327 10.254 15.826 11.012 17.657 12.843", "M3.515 10.015C4.693 8.837 6.054 7.955 7.507 7.369", "M7.507 7.369C11.836 5.624 16.977 6.506 20.485 10.015", mote(3, 3)],
  "wifi-off": ["M12 18.5L12.01 18.5", "M9.172 15.672C9.859 14.984 10.734 14.599 11.632 14.517", "M6.343 12.843C6.975 12.211 7.687 11.707 8.445 11.33", "M13.532 10.647C15.044 10.941 16.487 11.673 17.657 12.843", "M3.515 10.015C4.135 9.395 4.806 8.856 5.515 8.4", "M9.622 6.737C13.428 5.97 17.534 7.063 20.485 10.015", "M3 3L21 21"],
});

/** One icon in 2 states: low (wifi-low), full (wifi). */
export const wifiStrength = /*#__PURE__*/ defineForms("wifi-strength", {
  low: ["M12 18.5L12.01 18.5", "M9.172 15.672C10.734 14.109 13.266 14.109 14.828 15.672", mote(12, 10.5), mote(12, 6.5)],
  full: ["M12 18.5L12.01 18.5", "M9.172 15.672C10.734 14.109 13.266 14.109 14.828 15.672", "M6.343 12.843C9.467 9.719 14.533 9.719 17.657 12.843", "M3.515 10.015C8.201 5.328 15.799 5.328 20.485 10.015"],
});

// ---------------------------------------------------------------- glyphs

/** The pupil looks up. */
export const EyeIcon = /*#__PURE__*/ createIcon({
  name: "eye",
  motion: "nudge",
  parts: [
    { d: "M2 12A11.84 11.84 0 0 1 22 12A11.84 11.84 0 0 1 2 12Z" },
    { d: "M12 9C13.657 9 15 10.343 15 12C15 13.657 13.657 15 12 15C10.343 15 9 13.657 9 12C9 10.343 10.343 9 12 9", motion: { fx: "there", y: -1 } },
  ],
});

/** The slash writes on across the eye. */
export const EyeOffIcon = /*#__PURE__*/ createIcon({
  name: "eye-off",
  motion: "draw",
  parts: [
    { d: "M9.625 6.74C10.398 6.581 11.194 6.499 12 6.499C16.055 6.499 19.829 8.575 22 12C21.077 13.456 19.865 14.668 18.465 15.58" },
    { d: "M14.375 17.26C13.602 17.419 12.806 17.501 12 17.501C7.945 17.501 4.171 15.425 2 12C2.923 10.544 4.135 9.333 5.535 8.42" },
    { d: "M12.113 14.998L12 15C10.343 15 9 13.657 9 12L9.002 11.887" },
    { d: "M11.887 9.002L12 9C13.657 9 15 10.343 15 12L14.998 12.113" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The shackle lifts and settles. */
export const LockIcon = /*#__PURE__*/ createIcon({
  name: "lock",
  motion: "nudge",
  parts: [
    { d: "M6 10L18 10A2 2 0 0 1 20 12L20 19A2 2 0 0 1 18 21L6 21A2 2 0 0 1 4 19L4 12A2 2 0 0 1 6 10Z" },
    { d: "M12 14.5V16.5" },
    { d: "M8 10V7A4 4 0 0 1 16 7V10", motion: { fx: "there", y: -1.5 } },
  ],
});

/** The shackle swings on its left leg. */
export const UnlockIcon = /*#__PURE__*/ createIcon({
  name: "unlock",
  motion: "nudge",
  parts: [
    { d: "M6 10L18 10A2 2 0 0 1 20 12L20 19A2 2 0 0 1 18 21L6 21A2 2 0 0 1 4 19L4 12A2 2 0 0 1 6 10Z" },
    { d: "M12 14.5V16.5" },
    { d: "M8 10V7A4 4 0 0 1 15.46 5", motion: { fx: "there", rotate: -9, origin: [8, 10] } },
  ],
});

/** The bell swings from its crown. The clapper follows. */
export const BellIcon = /*#__PURE__*/ createIcon({
  name: "bell",
  motion: "nudge",
  parts: [
    { d: "M10 20.5A2.25 2.25 0 0 0 14 20.5", motion: { fx: "there", rotate: 16, origin: [12, 3], order: 1 } },
    { d: "M4 17.5H20L18 15V10A6 6 0 0 0 6 10V15Z", motion: { fx: "there", rotate: 9, origin: [12, 3], order: 0 } },
    { d: "M12 2.5V4", motion: { fx: "there", rotate: 9, origin: [12, 3], order: 0 } },
  ],
});

/** The slash writes on across the bell. */
export const BellOffIcon = /*#__PURE__*/ createIcon({
  name: "bell-off",
  motion: "draw",
  parts: [
    { d: "M10 20.5A2.25 2.25 0 0 0 14 20.5" },
    { d: "M18.461 15.576L18 15V10C18 6.686 15.314 4 12 4C10.568 4 9.254 4.501 8.223 5.338" },
    { d: "M6.088 8.973C6.03 9.306 6 9.65 6 10V15L4 17.5H14.615" },
    { d: "M12 2.5V4" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The rays turn an eighth, back to where they were. */
export const SunIcon = /*#__PURE__*/ createIcon({
  name: "sun",
  motion: "turn",
  parts: [
    { d: "M12 8.5C13.933 8.5 15.5 10.067 15.5 12C15.5 13.933 13.933 15.5 12 15.5C10.067 15.5 8.5 13.933 8.5 12C8.5 10.067 10.067 8.5 12 8.5" },
    { d: "M12 5.5L12 2.5", motion: { fx: "hold", rotate: 45 } },
    { d: "M16.6 7.4L18.72 5.28", motion: { fx: "hold", rotate: 45 } },
    { d: "M18.5 12L21.5 12", motion: { fx: "hold", rotate: 45 } },
    { d: "M16.6 16.6L18.72 18.72", motion: { fx: "hold", rotate: 45 } },
    { d: "M12 18.5L12 21.5", motion: { fx: "hold", rotate: 45 } },
    { d: "M7.4 16.6L5.28 18.72", motion: { fx: "hold", rotate: 45 } },
    { d: "M5.5 12L2.5 12", motion: { fx: "hold", rotate: 45 } },
    { d: "M7.4 7.4L5.28 5.28", motion: { fx: "hold", rotate: 45 } },
  ],
});

/** The crescent rocks back and returns. */
export const MoonIcon = /*#__PURE__*/ createIcon({
  name: "moon",
  motion: "nudge",
  parts: [
    { d: "M20 14.5A8.75 8.75 0 1 1 9.5 4A8 8 0 0 0 20 14.5Z", motion: { fx: "there", rotate: -12 } },
  ],
});

/** The pin presses in. */
export const PinIcon = /*#__PURE__*/ createIcon({
  name: "pin",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M12 15.5V21" },
    { d: "M8 3H16" },
    { d: "M9.5 3V10.5L7 15.5H17L14.5 10.5V3" },
  ],
});

/** The slash writes on across the pin. */
export const UnpinIcon = /*#__PURE__*/ createIcon({
  name: "unpin",
  motion: "draw",
  parts: [
    { d: "M12 15.5V21" },
    { d: "M8 3H16" },
    { d: "M9.5 3V6.615" },
    { d: "M8.872 11.757L7 15.5H12.615" },
    { d: "M15.615 12.73L14.5 10.5V3" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The plane climbs a step and settles. */
export const AirplaneModeIcon = /*#__PURE__*/ createIcon({
  name: "airplane-mode",
  motion: "nudge",
  nudge: [0.707, -0.707],
  parts: [
    { d: "M18.718 5.282C19.425 5.99 19.071 7.05 18.01 8.111L14.828 11.293L16.95 19.778L15.536 21.192L12 14.121L8.818 17.303L9.172 20.485L8.111 21.546L5.99 18.01L2.454 15.889L3.515 14.828L6.697 15.182L9.879 12L2.808 8.464L4.222 7.05L12.707 9.172L15.889 5.99C16.95 4.929 18.01 4.575 18.718 5.282Z" },
  ],
});

/** The arrow turns a step round the phone and settles. */
export const AutoRotateIcon = /*#__PURE__*/ createIcon({
  name: "auto-rotate",
  motion: "nudge",
  parts: [
    { d: "M18.928 16C17.118 19.136 13.427 20.665 9.929 19.727C6.432 18.79 4 15.621 4 12C4 8.379 6.432 5.21 9.929 4.273C13.427 3.335 17.118 4.864 18.928 8", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M16.03 7.22L18.93 8L19.71 5.1", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M11 9L13 9A1.5 1.5 0 0 1 14.5 10.5L14.5 14.5A1.5 1.5 0 0 1 13 16L11 16A1.5 1.5 0 0 1 9.5 14.5L9.5 10.5A1.5 1.5 0 0 1 11 9Z" },
  ],
});

/** The check writes on beside the bell. */
export const BellCheckIcon = /*#__PURE__*/ createIcon({
  name: "bell-check",
  motion: "nudge",
  parts: [
    { d: "M10 20.5C10.386 21.249 11.158 21.719 12 21.719C12.546 21.719 13.062 21.522 13.463 21.179" },
    { d: "M18 12.46V10C18 6.686 15.314 4 12 4C8.686 4 6 6.686 6 10V15L4 17.5H12.483" },
    { d: "M12 2.5V4" },
    { d: "M15 18.25L17 20.25L21 16.25", motion: { fx: "draw" } },
  ],
});

/** The dot lands on the bell. */
export const BellDotIcon = /*#__PURE__*/ createIcon({
  name: "bell-dot",
  motion: "nudge",
  parts: [
    { d: "M10 20.5A2.25 2.25 0 0 0 14 20.5" },
    { d: "M14.501 4.544C13.739 4.195 12.892 4 12 4C8.686 4 6 6.686 6 10V15L4 17.5H20L18 15V10C18 9.93 17.999 9.86 17.996 9.79" },
    { d: "M12 2.5V4" },
    { d: "M18 5C18.552 5 19 5.448 19 6C19 6.552 18.552 7 18 7C17.448 7 17 6.552 17 6C17 5.448 17.448 5 18 5", fill: true, motion: { fx: "arrive", scale: 0, opacity: 0, origin: [18, 6] } },
  ],
});

/** The minus slides into place beside the bell. */
export const BellMinusIcon = /*#__PURE__*/ createIcon({
  name: "bell-minus",
  motion: "nudge",
  parts: [
    { d: "M10 20.5C10.386 21.249 11.158 21.719 12 21.719C12.722 21.719 13.392 21.374 13.812 20.804" },
    { d: "M18 12.96V10C18 6.686 15.314 4 12 4C8.686 4 6 6.686 6 10V15L4 17.5H12.985" },
    { d: "M12 2.5V4" },
    { d: "M15 18H21", motion: { fx: "draw" } },
  ],
});

/** The plus turns into place beside the bell. */
export const BellPlusIcon = /*#__PURE__*/ createIcon({
  name: "bell-plus",
  motion: "nudge",
  parts: [
    { d: "M10 20.5C10.386 21.249 11.158 21.719 12 21.719C12.722 21.719 13.392 21.374 13.812 20.804" },
    { d: "M18 12.96V10C18 6.686 15.314 4 12 4C8.686 4 6 6.686 6 10V15L4 17.5H12.985" },
    { d: "M12 2.5V4" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The bell swings from its crown and the rings spread a step. */
export const BellRingIcon = /*#__PURE__*/ createIcon({
  name: "bell-ring",
  motion: "nudge",
  parts: [
    { d: "M10 20.5A2.25 2.25 0 0 0 14 20.5", motion: { fx: "there", rotate: 16, origin: [12, 3], order: 1 } },
    { d: "M4 17.5H20L18 15V10A6 6 0 0 0 6 10V15Z", motion: { fx: "there", rotate: 9, origin: [12, 3], order: 0 } },
    { d: "M12 2.5V4", motion: { fx: "there", rotate: 9, origin: [12, 3], order: 0 } },
    { d: "M3.073 6.751C3.74 4.919 4.954 3.336 6.551 2.218", motion: { fx: "there", x: -1, order: 1 } },
    { d: "M17.449 2.218C19.046 3.336 20.26 4.919 20.927 6.751", motion: { fx: "there", x: 1, order: 1 } },
  ],
});

/** The rays turn an eighth, back to where they were. */
export const BrightnessHighIcon = /*#__PURE__*/ createIcon({
  name: "brightness-high",
  motion: "turn",
  parts: [
    { d: "M12 7.5C14.485 7.5 16.5 9.515 16.5 12C16.5 14.485 14.485 16.5 12 16.5C9.515 16.5 7.5 14.485 7.5 12C7.5 9.515 9.515 7.5 12 7.5", fill: true },
    { d: "M12 5L12 2.5", motion: { fx: "hold", rotate: 45 } },
    { d: "M16.95 7.05L18.72 5.28", motion: { fx: "hold", rotate: 45 } },
    { d: "M19 12L21.5 12", motion: { fx: "hold", rotate: 45 } },
    { d: "M16.95 16.95L18.72 18.72", motion: { fx: "hold", rotate: 45 } },
    { d: "M12 19L12 21.5", motion: { fx: "hold", rotate: 45 } },
    { d: "M7.05 16.95L5.28 18.72", motion: { fx: "hold", rotate: 45 } },
    { d: "M5 12L2.5 12", motion: { fx: "hold", rotate: 45 } },
    { d: "M7.05 7.05L5.28 5.28", motion: { fx: "hold", rotate: 45 } },
  ],
});

/** The dots close in a step and settle. */
export const BrightnessLowIcon = /*#__PURE__*/ createIcon({
  name: "brightness-low",
  motion: "nudge",
  parts: [
    { d: "M12 8C14.209 8 16 9.791 16 12C16 14.209 14.209 16 12 16C9.791 16 8 14.209 8 12C8 9.791 9.791 8 12 8" },
    { d: "M12 4.5L12.01 4.5", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
    { d: "M17.3 6.7L17.31 6.7", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
    { d: "M19.5 12L19.51 12", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
    { d: "M17.3 17.3L17.31 17.3", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
    { d: "M12 19.5L12.01 19.5", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
    { d: "M6.7 17.3L6.71 17.3", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
    { d: "M4.5 12L4.51 12", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
    { d: "M6.7 6.7L6.71 6.7", motion: { fx: "there", scale: 0.9, origin: [12, 12] } },
  ],
});

/** The box lifts while it is held on. */
export const CheckboxIcon = /*#__PURE__*/ createIcon({
  name: "checkbox",
  motion: "lift",
  parts: [
    { d: "M7 4L17 4A3 3 0 0 1 20 7L20 17A3 3 0 0 1 17 20L7 20A3 3 0 0 1 4 17L4 7A3 3 0 0 1 7 4Z" },
  ],
});

/** The check writes on in the box. */
export const CheckboxCheckedIcon = /*#__PURE__*/ createIcon({
  name: "checkbox-checked",
  motion: "draw",
  parts: [
    { d: "M7 4L17 4A3 3 0 0 1 20 7L20 17A3 3 0 0 1 17 20L7 20A3 3 0 0 1 4 17L4 7A3 3 0 0 1 7 4Z" },
    { d: "M8 12L11 15L16 9", motion: { fx: "draw" } },
  ],
});

/** The bar writes on in the box. */
export const CheckboxIndeterminateIcon = /*#__PURE__*/ createIcon({
  name: "checkbox-indeterminate",
  motion: "draw",
  parts: [
    { d: "M7 4L17 4A3 3 0 0 1 20 7L20 17A3 3 0 0 1 17 20L7 20A3 3 0 0 1 4 17L4 7A3 3 0 0 1 7 4Z" },
    { d: "M8 12L16 12", motion: { fx: "draw" } },
  ],
});

/** The dark half turns to the other side. */
export const ContrastIcon = /*#__PURE__*/ createIcon({
  name: "contrast",
  motion: "turn",
  turn: 180,
  parts: [
    { d: "M12 2.5C17.247 2.5 21.5 6.753 21.5 12C21.5 17.247 17.247 21.5 12 21.5C6.753 21.5 2.5 17.247 2.5 12C2.5 6.753 6.753 2.5 12 2.5", solid: false },
    { d: "M12 6.5A5.5 5.5 0 0 0 12 17.5Z", fill: true },
    { d: "M12 6.5A5.5 5.5 0 0 1 12 17.5" },
  ],
});

/** The pointer turns a step round the dial and back. */
export const DialIcon = /*#__PURE__*/ createIcon({
  name: "dial",
  motion: "nudge",
  parts: [
    { d: "M12 6C15.866 6 19 9.134 19 13C19 16.866 15.866 20 12 20C8.134 20 5 16.866 5 13C5 9.134 8.134 6 12 6", solid: false },
    { d: "M12 13L12 8.5", motion: { fx: "there", rotate: 30, origin: [12, 13] } },
    { d: "M2.5 13L2.51 13" },
    { d: "M5.28 6.28L5.29 6.28" },
    { d: "M12 3.5L12.01 3.5" },
    { d: "M18.72 6.28L18.73 6.28" },
    { d: "M21.5 13L21.51 13" },
  ],
});

/** The crescent rocks back and returns. */
export const DoNotDisturbIcon = /*#__PURE__*/ createIcon({
  name: "do-not-disturb",
  motion: "nudge",
  parts: [
    { d: "M16 12.5A7 7 0 1 1 9.5 4A6 6 0 0 0 16 12.5Z", motion: { fx: "there", rotate: -12 } },
    { d: "M15 19.5L21 19.5" },
  ],
});

/** The leaf sways a step in the battery and settles. */
export const EnergySaverIcon = /*#__PURE__*/ createIcon({
  name: "energy-saver",
  motion: "nudge",
  parts: [
    { d: "M5 6.5L16 6.5A3 3 0 0 1 19 9.5L19 14.5A3 3 0 0 1 16 17.5L5 17.5A3 3 0 0 1 2 14.5L2 9.5A3 3 0 0 1 5 6.5Z" },
    { d: "M21.5 10L21.5 14" },
    { d: "M6 15C6 11 9 9.5 14 9.5C14 13.5 11 15 6 15Z", motion: { fx: "there", rotate: -8, origin: [6, 15] } },
  ],
});

/** The lashes lift a step and settle. */
export const EyeClosedIcon = /*#__PURE__*/ createIcon({
  name: "eye-closed",
  motion: "nudge",
  parts: [
    { d: "M2 12A11.84 11.84 0 0 0 22 12" },
    { d: "M12 17.5L12 20.5", motion: { fx: "there", y: -0.5 } },
    { d: "M7 16.39L5.5 19", motion: { fx: "there", y: -0.5 } },
    { d: "M17 16.39L18.5 19", motion: { fx: "there", y: -0.5 } },
  ],
});

/** The switch presses a step and returns. */
export const FlashlightIcon = /*#__PURE__*/ createIcon({
  name: "flashlight",
  motion: "nudge",
  parts: [
    { d: "M7 3H17V6L15 9V20A1.5 1.5 0 0 1 13.5 21.5H10.5A1.5 1.5 0 0 1 9 20V9L7 6Z" },
    { d: "M7 6L17 6" },
    { d: "M12 13L12.01 13", motion: { fx: "there", y: 0.75 } },
  ],
});

/** The slash writes on across the torch. */
export const FlashlightOffIcon = /*#__PURE__*/ createIcon({
  name: "flashlight-off",
  motion: "draw",
  parts: [
    { d: "M15 17.885V20C15 20.398 14.842 20.779 14.561 21.061C14.279 21.342 13.898 21.5 13.5 21.5H10.5C10.102 21.5 9.721 21.342 9.439 21.061C9.158 20.779 9 20.398 9 20V11.885" },
    { d: "M7 4.115V3H17V6L15 9V12.115" },
    { d: "M8.885 6H17" },
    { d: "M12 15L12.01 15" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The point condenses a step and settles. */
export const FocusModeIcon = /*#__PURE__*/ createIcon({
  name: "focus-mode",
  motion: "nudge",
  parts: [
    { d: "M3 8V6A3 3 0 0 1 6 3H8" },
    { d: "M16 3H18A3 3 0 0 1 21 6V8" },
    { d: "M21 16V18A3 3 0 0 1 18 21H16" },
    { d: "M8 21H6A3 3 0 0 1 3 18V16" },
    { d: "M12 9C13.657 9 15 10.343 15 12C15 13.657 13.657 15 12 15C10.343 15 9 13.657 9 12C9 10.343 10.343 9 12 9", fill: true, motion: { fx: "there", scale: 0.8 } },
  ],
});

/** The dark half turns to the other side. */
export const InvertIcon = /*#__PURE__*/ createIcon({
  name: "invert",
  motion: "turn",
  turn: 180,
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z", solid: false },
    { d: "M21 6V18A3 3 0 0 1 18 21H6Z", fill: true },
  ],
});

/** The knob turns a step and back. */
export const KnobIcon = /*#__PURE__*/ createIcon({
  name: "knob",
  motion: "nudge",
  parts: [
    { d: "M12 3C16.971 3 21 7.029 21 12C21 16.971 16.971 21 12 21C7.029 21 3 16.971 3 12C3 7.029 7.029 3 12 3", solid: false },
    { d: "M12 6C15.314 6 18 8.686 18 12C18 15.314 15.314 18 12 18C8.686 18 6 15.314 6 12C6 8.686 8.686 6 12 6" },
    { d: "M12 8.5L12.01 8.5", motion: { fx: "there", rotate: 30, origin: [12, 12] } },
  ],
});

/** The crescent rocks back under its star and returns. */
export const MoonStarIcon = /*#__PURE__*/ createIcon({
  name: "moon-star",
  motion: "nudge",
  parts: [
    { d: "M20 14.5A8.75 8.75 0 1 1 9.5 4A8 8 0 0 0 20 14.5Z", motion: { fx: "there", rotate: -12 } },
    { d: "M17.5 4L17.51 4" },
    { d: "M20.5 8L20.51 8" },
  ],
});

/** The moon rises a step over the line and settles. */
export const NightShiftIcon = /*#__PURE__*/ createIcon({
  name: "night-shift",
  motion: "nudge",
  parts: [
    { d: "M17.6 11.75A6.13 6.13 0 1 1 10.25 4.4A5.6 5.6 0 0 0 17.6 11.75Z", motion: { fx: "there", y: -1 } },
    { d: "M3 19L21 19" },
  ],
});

/** The bars part a step and close. */
export const NotificationsPauseIcon = /*#__PURE__*/ createIcon({
  name: "notifications-pause",
  motion: "nudge",
  parts: [
    { d: "M2 17.5H18L16 15V10A6 6 0 0 0 4 10V15Z" },
    { d: "M8 20.5A2.25 2.25 0 0 0 12 20.5" },
    { d: "M10 2.5L10 4" },
    { d: "M20 3L20 8", motion: { fx: "there", x: -0.5 } },
    { d: "M22 3L22 8", motion: { fx: "there", x: 0.5 } },
  ],
});

/** The links write on from step to step. */
export const ProgressStepsIcon = /*#__PURE__*/ createIcon({
  name: "progress-steps",
  motion: "draw",
  parts: [
    { d: "M4.5 9.5C5.881 9.5 7 10.619 7 12C7 13.381 5.881 14.5 4.5 14.5C3.119 14.5 2 13.381 2 12C2 10.619 3.119 9.5 4.5 9.5", fill: true },
    { d: "M7 12L9.5 12", motion: { fx: "draw", order: 0 } },
    { d: "M12 9.5C13.381 9.5 14.5 10.619 14.5 12C14.5 13.381 13.381 14.5 12 14.5C10.619 14.5 9.5 13.381 9.5 12C9.5 10.619 10.619 9.5 12 9.5", fill: true },
    { d: "M14.5 12L17 12", motion: { fx: "draw", order: 1 } },
    { d: "M19.5 9.5C20.881 9.5 22 10.619 22 12C22 13.381 20.881 14.5 19.5 14.5C18.119 14.5 17 13.381 17 12C17 10.619 18.119 9.5 19.5 9.5", solid: false },
  ],
});

/** The ring lifts while it is held on. */
export const RadioButtonIcon = /*#__PURE__*/ createIcon({
  name: "radio-button",
  motion: "lift",
  parts: [
    { d: "M12 3C16.971 3 21 7.029 21 12C21 16.971 16.971 21 12 21C7.029 21 3 16.971 3 12C3 7.029 7.029 3 12 3", solid: false },
  ],
});

/** The dot fills its ring. */
export const RadioButtonCheckedIcon = /*#__PURE__*/ createIcon({
  name: "radio-button-checked",
  motion: "nudge",
  parts: [
    { d: "M12 3C16.971 3 21 7.029 21 12C21 16.971 16.971 21 12 21C7.029 21 3 16.971 3 12C3 7.029 7.029 3 12 3", solid: false },
    { d: "M12 7.5C14.485 7.5 16.5 9.515 16.5 12C16.5 14.485 14.485 16.5 12 16.5C9.515 16.5 7.5 14.485 7.5 12C7.5 9.515 9.515 7.5 12 7.5", fill: true, motion: { fx: "arrive", scale: 0.6 } },
  ],
});

/** The choice fills its ring. */
export const RadioGroupIcon = /*#__PURE__*/ createIcon({
  name: "radio-group",
  motion: "nudge",
  parts: [
    { d: "M6.5 3.5C8.433 3.5 10 5.067 10 7C10 8.933 8.433 10.5 6.5 10.5C4.567 10.5 3 8.933 3 7C3 5.067 4.567 3.5 6.5 3.5", solid: false },
    { d: "M6.5 5.5C7.328 5.5 8 6.172 8 7C8 7.828 7.328 8.5 6.5 8.5C5.672 8.5 5 7.828 5 7C5 6.172 5.672 5.5 6.5 5.5", fill: true, motion: { fx: "arrive", scale: 0.6 } },
    { d: "M13 7L21 7" },
    { d: "M6.5 13.5C8.433 13.5 10 15.067 10 17C10 18.933 8.433 20.5 6.5 20.5C4.567 20.5 3 18.933 3 17C3 15.067 4.567 13.5 6.5 13.5", solid: false },
    { d: "M13 17L21 17" },
  ],
});

/** The arrow tries to turn and the lock holds it. */
export const RotateLockIcon = /*#__PURE__*/ createIcon({
  name: "rotate-lock",
  motion: "nudge",
  parts: [
    { d: "M18.928 16C17.118 19.136 13.427 20.665 9.929 19.727C6.432 18.79 4 15.621 4 12C4 8.379 6.432 5.21 9.929 4.273C13.427 3.335 17.118 4.864 18.928 8", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M16.03 7.22L18.93 8L19.71 5.1", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M10 12L14 12A1 1 0 0 1 15 13L15 16A1 1 0 0 1 14 17L10 17A1 1 0 0 1 9 16L9 13A1 1 0 0 1 10 12Z" },
    { d: "M10.5 12V10.5A1.5 1.5 0 0 1 13.5 10.5V12" },
  ],
});

/** The choice slides a step and back. */
export const SegmentedIcon = /*#__PURE__*/ createIcon({
  name: "segmented",
  motion: "nudge",
  parts: [
    { d: "M5 6L19 6A3 3 0 0 1 22 9L22 15A3 3 0 0 1 19 18L5 18A3 3 0 0 1 2 15L2 9A3 3 0 0 1 5 6Z" },
    { d: "M9 6L9 18" },
    { d: "M15 6L15 18" },
    { d: "M5.5 10.75C6.19 10.75 6.75 11.31 6.75 12C6.75 12.69 6.19 13.25 5.5 13.25C4.81 13.25 4.25 12.69 4.25 12C4.25 11.31 4.81 10.75 5.5 10.75", fill: true, motion: { fx: "there", x: 1 } },
  ],
});

/** The bars write on from the floor, shortest first. */
export const SignalIcon = /*#__PURE__*/ createIcon({
  name: "signal",
  motion: "draw",
  parts: [
    { d: "M4 20L4 17", motion: { fx: "draw", order: 0 } },
    { d: "M9 20L9 13", motion: { fx: "draw", order: 1 } },
    { d: "M14 20L14 9", motion: { fx: "draw", order: 2 } },
    { d: "M19 20L19 4.5", motion: { fx: "draw", order: 3 } },
  ],
});

/** The bars write on from the floor, shortest first. */
export const SignalLowIcon = /*#__PURE__*/ createIcon({
  name: "signal-low",
  motion: "draw",
  parts: [
    { d: "M4 20L4 17", motion: { fx: "draw", order: 0 } },
    { d: "M9 20L9 13", motion: { fx: "draw", order: 1 } },
  ],
});

/** The slash writes on across the bars. */
export const SignalOffIcon = /*#__PURE__*/ createIcon({
  name: "signal-off",
  motion: "draw",
  parts: [
    { d: "M4 20L4 17" },
    { d: "M9 20L9 13" },
    { d: "M14 20V16.885" },
    { d: "M14 11.115V9" },
    { d: "M19 16.115V4.5" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The slash writes on across the phone. */
export const SilentIcon = /*#__PURE__*/ createIcon({
  name: "silent",
  motion: "draw",
  parts: [
    { d: "M15.857 18.742C15.758 18.991 15.608 19.22 15.414 19.414C15.039 19.789 14.53 20 14 20H10C9.47 20 8.961 19.789 8.586 19.414C8.211 19.039 8 18.53 8 18V10.885" },
    { d: "M8.143 5.258C8.243 5.009 8.393 4.779 8.586 4.586C8.961 4.211 9.47 4 10 4H14C14.53 4 15.039 4.211 15.414 4.586C15.789 4.961 16 5.47 16 6V13.115" },
    { d: "M4.5 9L4.5 15" },
    { d: "M19.5 9L19.5 15" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The knob slides a step along the track and back. */
export const SliderIcon = /*#__PURE__*/ createIcon({
  name: "slider",
  motion: "nudge",
  parts: [
    { d: "M3 12L6 12" },
    { d: "M9 9C10.657 9 12 10.343 12 12C12 13.657 10.657 15 9 15C7.343 15 6 13.657 6 12C6 10.343 7.343 9 9 9", motion: { fx: "there", x: 2 } },
    { d: "M12 12L21 12" },
  ],
});

/** The knobs part a step and close. */
export const SliderRangeIcon = /*#__PURE__*/ createIcon({
  name: "slider-range",
  motion: "nudge",
  parts: [
    { d: "M3 12L5.5 12" },
    { d: "M8 9.5C9.381 9.5 10.5 10.619 10.5 12C10.5 13.381 9.381 14.5 8 14.5C6.619 14.5 5.5 13.381 5.5 12C5.5 10.619 6.619 9.5 8 9.5", motion: { fx: "there", x: -1 } },
    { d: "M10.5 12L13.5 12" },
    { d: "M16 9.5C17.381 9.5 18.5 10.619 18.5 12C18.5 13.381 17.381 14.5 16 14.5C14.619 14.5 13.5 13.381 13.5 12C13.5 10.619 14.619 9.5 16 9.5", motion: { fx: "there", x: 1 } },
    { d: "M18.5 12L21 12" },
  ],
});

/** The knob steps to the next notch and back. */
export const SliderStepsIcon = /*#__PURE__*/ createIcon({
  name: "slider-steps",
  motion: "nudge",
  parts: [
    { d: "M3 10L9 10" },
    { d: "M12 7C13.657 7 15 8.343 15 10C15 11.657 13.657 13 12 13C10.343 13 9 11.657 9 10C9 8.343 10.343 7 12 7", motion: { fx: "there", x: 3 } },
    { d: "M15 10L21 10" },
    { d: "M3 17L3.01 17" },
    { d: "M7.5 17L7.51 17" },
    { d: "M12 17L12.01 17" },
    { d: "M16.5 17L16.51 17" },
    { d: "M21 17L21.01 17" },
  ],
});

/** The knob slides a step along the track and back. */
export const SliderVerticalIcon = /*#__PURE__*/ createIcon({
  name: "slider-vertical",
  motion: "nudge",
  parts: [
    { d: "M12 21V18" },
    { d: "M9 15C9 13.343 10.343 12 12 12C13.657 12 15 13.343 15 15C15 16.657 13.657 18 12 18C10.343 18 9 16.657 9 15", motion: { fx: "there", y: -2 } },
    { d: "M12 12V3" },
  ],
});

/** The plus swells a step and settles. */
export const StepperIcon = /*#__PURE__*/ createIcon({
  name: "stepper",
  motion: "nudge",
  parts: [
    { d: "M6 6L18 6A4 4 0 0 1 22 10L22 14A4 4 0 0 1 18 18L6 18A4 4 0 0 1 2 14L2 10A4 4 0 0 1 6 6Z" },
    { d: "M12 6L12 18" },
    { d: "M5 12L9 12" },
    { d: "M15 12L19 12", motion: { fx: "there", scale: 1.2 } },
    { d: "M17 10L17 14", motion: { fx: "there", scale: 1.2, origin: [17, 12] } },
  ],
});

/** The rays turn an eighth, back to where they were. */
export const SunDimIcon = /*#__PURE__*/ createIcon({
  name: "sun-dim",
  motion: "turn",
  parts: [
    { d: "M12 8.5C13.933 8.5 15.5 10.067 15.5 12C15.5 13.933 13.933 15.5 12 15.5C10.067 15.5 8.5 13.933 8.5 12C8.5 10.067 10.067 8.5 12 8.5" },
    { d: "M12 5.5L12 3", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
    { d: "M17.3 6.7L17.31 6.7", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
    { d: "M18.5 12L21 12", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
    { d: "M17.3 17.3L17.31 17.3", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
    { d: "M12 18.5L12 21", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
    { d: "M6.7 17.3L6.71 17.3", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
    { d: "M5.5 12L3 12", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
    { d: "M6.7 6.7L6.71 6.7", motion: { fx: "hold", rotate: 45, origin: [12, 12] } },
  ],
});

/** The dark half turns to the other side. */
export const SunMoonIcon = /*#__PURE__*/ createIcon({
  name: "sun-moon",
  motion: "turn",
  turn: 180,
  parts: [
    { d: "M12 7.5C14.485 7.5 16.5 9.515 16.5 12C16.5 14.485 14.485 16.5 12 16.5C9.515 16.5 7.5 14.485 7.5 12C7.5 9.515 9.515 7.5 12 7.5" },
    { d: "M12 7.5A4.5 4.5 0 0 1 12 16.5Z", fill: true },
    { d: "M12 18.5L12 21" },
    { d: "M7.4 16.6L5.64 18.36" },
    { d: "M5.5 12L3 12" },
    { d: "M7.4 7.4L5.64 5.64" },
    { d: "M12 5.5L12 3" },
  ],
});

/** The knob settles into the top. */
export const SwitchVerticalIcon = /*#__PURE__*/ createIcon({
  name: "switch-vertical",
  motion: "nudge",
  parts: [
    { d: "M7 17V7A5 5 0 0 1 12 2L12 2A5 5 0 0 1 17 7V17A5 5 0 0 1 12 22L12 22A5 5 0 0 1 7 17Z" },
    { d: "M9 7C9 5.343 10.343 4 12 4C13.657 4 15 5.343 15 7C15 8.657 13.657 10 12 10C10.343 10 9 8.657 9 7", fill: true, accent: true, motion: { fx: "arrive", y: 2 } },
  ],
});

/** The screen lifts on its stand while it is held on. */
export const ThemeAutoIcon = /*#__PURE__*/ createIcon({
  name: "theme-auto",
  motion: "lift",
  parts: [
    { d: "M5 3L19 3A3 3 0 0 1 22 6L22 14A3 3 0 0 1 19 17L5 17A3 3 0 0 1 2 14L2 6A3 3 0 0 1 5 3Z", solid: false, motion: { fx: "hold", y: -1 } },
    { d: "M12 3H19A3 3 0 0 1 22 6V14A3 3 0 0 1 19 17H12Z", fill: true, motion: { fx: "hold", y: -1 } },
    { d: "M12 17L12 21" },
    { d: "M8 21L16 21" },
  ],
});

/** The off button presses a step and returns. */
export const ToggleGroupIcon = /*#__PURE__*/ createIcon({
  name: "toggle-group",
  motion: "nudge",
  parts: [
    { d: "M4 6L9 6A2 2 0 0 1 11 8L11 16A2 2 0 0 1 9 18L4 18A2 2 0 0 1 2 16L2 8A2 2 0 0 1 4 6Z", fill: true },
    { d: "M15 6L20 6A2 2 0 0 1 22 8L22 16A2 2 0 0 1 20 18L15 18A2 2 0 0 1 13 16L13 8A2 2 0 0 1 15 6Z", motion: { fx: "there", y: 0.75 } },
  ],
});

/** The knob settles into the off side. */
export const ToggleOffIcon = /*#__PURE__*/ createIcon({
  name: "toggle-off",
  motion: "nudge",
  parts: [
    { d: "M7 7L17 7A5 5 0 0 1 22 12L22 12A5 5 0 0 1 17 17L7 17A5 5 0 0 1 2 12L2 12A5 5 0 0 1 7 7Z" },
    { d: "M7 9C8.657 9 10 10.343 10 12C10 13.657 8.657 15 7 15C5.343 15 4 13.657 4 12C4 10.343 5.343 9 7 9", fill: true, motion: { fx: "arrive", x: 2, opacity: 0 } },
  ],
});

/** The knob settles into the on side. */
export const ToggleOnIcon = /*#__PURE__*/ createIcon({
  name: "toggle-on",
  motion: "nudge",
  parts: [
    { d: "M7 7L17 7A5 5 0 0 1 22 12L22 12A5 5 0 0 1 17 17L7 17A5 5 0 0 1 2 12L2 12A5 5 0 0 1 7 7Z" },
    { d: "M17 9C18.657 9 20 10.343 20 12C20 13.657 18.657 15 17 15C15.343 15 14 13.657 14 12C14 10.343 15.343 9 17 9", fill: true, accent: true, motion: { fx: "arrive", x: -2 } },
  ],
});

/** The phone shakes a step to the side and settles. */
export const VibrateIcon = /*#__PURE__*/ createIcon({
  name: "vibrate",
  motion: "nudge",
  parts: [
    { d: "M10 4L14 4A2 2 0 0 1 16 6L16 18A2 2 0 0 1 14 20L10 20A2 2 0 0 1 8 18L8 6A2 2 0 0 1 10 4Z", motion: { fx: "there", x: 1 } },
    { d: "M4.5 9L4.5 15" },
    { d: "M19.5 9L19.5 15" },
  ],
});

/** The waves write on from the source outward. */
export const WifiIcon = /*#__PURE__*/ createIcon({
  name: "wifi",
  motion: "draw",
  parts: [
    { d: "M12 18.5L12.01 18.5" },
    { d: "M9.172 15.672C10.734 14.109 13.266 14.109 14.828 15.672", motion: { fx: "draw", order: 0 } },
    { d: "M6.343 12.843C9.467 9.719 14.533 9.719 17.657 12.843", motion: { fx: "draw", order: 1 } },
    { d: "M3.515 10.015C8.201 5.328 15.799 5.328 20.485 10.015", motion: { fx: "draw", order: 2 } },
  ],
});

/** The one wave writes on from the source. */
export const WifiLowIcon = /*#__PURE__*/ createIcon({
  name: "wifi-low",
  motion: "draw",
  parts: [
    { d: "M12 18.5L12.01 18.5" },
    { d: "M9.172 15.672C10.734 14.109 13.266 14.109 14.828 15.672", motion: { fx: "draw" } },
  ],
});

/** The slash writes on across the waves. */
export const WifiOffIcon = /*#__PURE__*/ createIcon({
  name: "wifi-off",
  motion: "draw",
  parts: [
    { d: "M12 18.5L12.01 18.5" },
    { d: "M9.172 15.672C9.859 14.984 10.734 14.599 11.632 14.517" },
    { d: "M6.343 12.843C6.975 12.211 7.687 11.707 8.445 11.33" },
    { d: "M13.532 10.647C15.044 10.941 16.487 11.673 17.657 12.843" },
    { d: "M3.515 10.015C4.135 9.395 4.806 8.856 5.515 8.4" },
    { d: "M9.622 6.737C13.428 5.97 17.534 7.063 20.485 10.015" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** Every glyph of the family, by name. */
export const toggleIcons = {
  eye: EyeIcon,
  "eye-off": EyeOffIcon,
  lock: LockIcon,
  unlock: UnlockIcon,
  bell: BellIcon,
  "bell-off": BellOffIcon,
  sun: SunIcon,
  moon: MoonIcon,
  pin: PinIcon,
  unpin: UnpinIcon,
  "airplane-mode": AirplaneModeIcon,
  "auto-rotate": AutoRotateIcon,
  "bell-check": BellCheckIcon,
  "bell-dot": BellDotIcon,
  "bell-minus": BellMinusIcon,
  "bell-plus": BellPlusIcon,
  "bell-ring": BellRingIcon,
  "brightness-high": BrightnessHighIcon,
  "brightness-low": BrightnessLowIcon,
  checkbox: CheckboxIcon,
  "checkbox-checked": CheckboxCheckedIcon,
  "checkbox-indeterminate": CheckboxIndeterminateIcon,
  contrast: ContrastIcon,
  dial: DialIcon,
  "do-not-disturb": DoNotDisturbIcon,
  "energy-saver": EnergySaverIcon,
  "eye-closed": EyeClosedIcon,
  flashlight: FlashlightIcon,
  "flashlight-off": FlashlightOffIcon,
  "focus-mode": FocusModeIcon,
  invert: InvertIcon,
  knob: KnobIcon,
  "moon-star": MoonStarIcon,
  "night-shift": NightShiftIcon,
  "notifications-pause": NotificationsPauseIcon,
  "progress-steps": ProgressStepsIcon,
  "radio-button": RadioButtonIcon,
  "radio-button-checked": RadioButtonCheckedIcon,
  "radio-group": RadioGroupIcon,
  "rotate-lock": RotateLockIcon,
  segmented: SegmentedIcon,
  signal: SignalIcon,
  "signal-low": SignalLowIcon,
  "signal-off": SignalOffIcon,
  silent: SilentIcon,
  slider: SliderIcon,
  "slider-range": SliderRangeIcon,
  "slider-steps": SliderStepsIcon,
  "slider-vertical": SliderVerticalIcon,
  stepper: StepperIcon,
  "sun-dim": SunDimIcon,
  "sun-moon": SunMoonIcon,
  "switch-vertical": SwitchVerticalIcon,
  "theme-auto": ThemeAutoIcon,
  "toggle-group": ToggleGroupIcon,
  "toggle-off": ToggleOffIcon,
  "toggle-on": ToggleOnIcon,
  vibrate: VibrateIcon,
  wifi: WifiIcon,
  "wifi-low": WifiLowIcon,
  "wifi-off": WifiOffIcon,
} as const;
