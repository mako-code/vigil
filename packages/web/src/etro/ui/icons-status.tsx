"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the status family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 3 states: copy, check, alert. */
export const copy = /*#__PURE__*/ defineForms("copy", {
  copy: ["M11 9L19 9A2 2 0 0 1 21 11L21 19A2 2 0 0 1 19 21L11 21A2 2 0 0 1 9 19L9 11A2 2 0 0 1 11 9Z", "M5 15A2 2 0 0 1 3 13V5A2 2 0 0 1 5 3H13A2 2 0 0 1 15 5", mote(12, 16.5)],
  check: ["M9 17L20 6A0 0 0 0 1 20 6L9 17A0 0 0 0 1 9 17L4 12A0 0 0 0 1 4 12L9 17A0 0 0 0 1 9 17Z", { d: "M11 21A2 2 0 0 1 9 19V11A2 2 0 0 1 11 9H19A2 2 0 0 1 21 11", opacity: 0 }, mote(12, 16.5)],
  alert: ["M12 3L12 3A2 2 0 0 1 13.73 4L21.24 17A2 2 0 0 1 19.51 20L4.49 20A2 2 0 0 1 2.76 17L10.27 4A2 2 0 0 1 12 3Z", "M12 13V9", "M12 16.5H12.01"],
});

/** One icon in 2 states: check (check-circle), x (x-circle). */
export const outcome = /*#__PURE__*/ defineForms("outcome", {
  check: ["M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", "M10.5 14.5L16 9", "M8 12L10.5 14.5"],
  x: ["M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", "M9 15L15 9", "M9 9L15 15"],
});

/** One icon in 3 states: download, working, done. */
export const download = /*#__PURE__*/ defineForms("download", {
  download: ["M20 15V18A3 3 0 0 1 17 21H7A3 3 0 0 1 4 18V15", "M12 3V15", "M7 10L12 15L17 10"],
  working: { strokes: ["M18.364 5.636C20.837 8.109 21.654 11.791 20.457 15.078C20.098 16.065 19.569 16.981 18.894 17.785C18.22 18.589 17.409 19.269 16.5 19.794C13.715 21.402 10.285 21.402 7.5 19.794C6.591 19.269 5.78 18.589 5.106 17.785C4.431 16.981 3.902 16.065 3.543 15.078C2.346 11.791 3.163 8.109 5.636 5.636", mote(12, 12), mote(12, 12)], spin: true },
  done: ["M20 15V18A3 3 0 0 1 17 21H7A3 3 0 0 1 4 18V15", mote(10.5, 11.5), "M7.5 8.5L10.5 11.5L16.5 5.5"],
});

/** One icon in 3 states: upload, working, done. */
export const upload = /*#__PURE__*/ defineForms("upload", {
  upload: ["M20 15V18A3 3 0 0 1 17 21H7A3 3 0 0 1 4 18V15", "M12 15V3", "M7 8L12 3L17 8"],
  working: { strokes: ["M18.364 5.636C20.837 8.109 21.654 11.791 20.457 15.078C20.098 16.065 19.569 16.981 18.894 17.785C18.22 18.589 17.409 19.269 16.5 19.794C13.715 21.402 10.285 21.402 7.5 19.794C6.591 19.269 5.78 18.589 5.106 17.785C4.431 16.981 3.902 16.065 3.543 15.078C2.346 11.791 3.163 8.109 5.636 5.636", mote(12, 12), mote(12, 12)], spin: true },
  done: ["M20 15V18A3 3 0 0 1 17 21H7A3 3 0 0 1 4 18V15", mote(10.5, 11.5), "M7.5 8.5L10.5 11.5L16.5 5.5"],
});

/** One icon in 2 states: cloud, cloud-off. */
export const cloud = /*#__PURE__*/ defineForms("cloud", {
  cloud: ["M6.811 6.88C7.027 6.611 7.267 6.36 7.53 6.129C8.727 5.078 10.291 4.547 11.88 4.65C13.469 4.753 14.951 5.484 16.001 6.68C17.052 7.877 17.583 9.441 17.48 11.03C19.576 11.288 21.111 13.132 20.984 15.24C20.891 16.781 19.934 18.075 18.601 18.662", "M18.601 18.662C18.11 18.878 17.569 18.999 17 19H7C4.8 19.01 2.915 17.429 2.544 15.26C2.172 13.092 3.422 10.973 5.5 10.25C5.58 9.01 6.043 7.836 6.811 6.88", mote(3, 3)],
  "cloud-off": ["M8.387 5.502C9.43 4.872 10.647 4.57 11.88 4.65C13.469 4.753 14.951 5.484 16.001 6.68C17.052 7.877 17.583 9.441 17.48 11.03C19.576 11.288 21.111 13.132 20.984 15.24C20.937 16.027 20.664 16.749 20.231 17.346", "M16.115 19H7C4.8 19.01 2.915 17.429 2.544 15.26C2.172 13.092 3.422 10.973 5.5 10.25C5.534 9.716 5.64 9.193 5.811 8.696", "M3 3L21 21"],
});

/** One icon in 2 states: send, sent. */
export const send = /*#__PURE__*/ defineForms("send", {
  send: ["M21 3L3 10.5L10.5 13.5L13.5 21Z", "M10.5 13.5L21 3", mote(8, 13), mote(16, 14)],
  sent: [mote(21, 3), mote(21, 3), "M2 12L7 17L18 6", "M13 16L14.5 17.5L22 10"],
});

/** One icon in 2 states: sync, sync-off. */
export const sync = /*#__PURE__*/ defineForms("sync", {
  sync: ["M4.122 10.611C4.415 8.948 5.212 7.474 6.345 6.341", "M6.345 6.341C7.641 5.046 9.378 4.199 11.303 4.03C14.91 3.715 18.279 5.861 19.518 9.264", "M19.5 4.5V9.25H14.75", "M19.878 13.389C19.585 15.052 18.788 16.526 17.655 17.659", "M17.655 17.659C16.359 18.954 14.622 19.801 12.697 19.97C9.09 20.285 5.721 18.139 4.482 14.736", "M4.5 19.5V14.75H9.25", mote(3, 3)],
  "sync-off": ["M4.122 10.611C4.289 9.66 4.622 8.771 5.087 7.972", "M7.972 5.087C8.968 4.507 10.098 4.136 11.303 4.03C14.91 3.715 18.279 5.861 19.518 9.264", "M19.5 4.5V9.25H14.75", "M19.878 13.389C19.711 14.34 19.378 15.229 18.913 16.028", "M16.028 18.913C15.032 19.493 13.902 19.864 12.697 19.97C9.09 20.285 5.721 18.139 4.482 14.736", "M4.5 19.5V14.75H9.25", "M3 3L21 21"],
});

/** One icon in 2 states: timer, timer-off. */
export const timer = /*#__PURE__*/ defineForms("timer", {
  timer: ["M10 2H14", "M12 14L15 11", "M18.591 18.535C17.148 20.628 14.734 22 12 22C7.582 22 4 18.418 4 14C4 11.266 5.372 8.852 7.465 7.409", "M7.465 7.409C8.754 6.52 10.316 6 12 6C16.418 6 20 9.582 20 14C20 15.684 19.48 17.246 18.591 18.535", mote(3, 3)],
  "timer-off": ["M10 2H14", mote(13.5, 12.5), "M17.197 20.082C15.799 21.278 13.984 22 12 22C7.582 22 4 18.418 4 14C4 12.016 4.722 10.201 5.918 8.803", "M9.338 6.453C10.171 6.16 11.067 6 12 6C16.418 6 20 9.582 20 14C20 14.933 19.84 15.829 19.547 16.662", "M3 3L21 21"],
});

// ---------------------------------------------------------------- glyphs

/** The check writes on. */
export const CheckIcon = /*#__PURE__*/ createIcon({
  name: "check",
  motion: "draw",
  parts: [
    { d: "M4 12L9 17L20 6" },
  ],
});

/** The check writes on inside the ring. */
export const CheckCircleIcon = /*#__PURE__*/ createIcon({
  name: "check-circle",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M8 12L10.5 14.5L16 9", motion: { fx: "draw" } },
  ],
});

/** The cross turns a quarter in its ring. */
export const XCircleIcon = /*#__PURE__*/ createIcon({
  name: "x-circle",
  motion: "turn",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M15 9L9 15", motion: { fx: "hold", rotate: 90 } },
    { d: "M9 9L15 15", motion: { fx: "hold", rotate: 90 } },
  ],
});

/** The stem writes on, then the dot lands. */
export const AlertIcon = /*#__PURE__*/ createIcon({
  name: "alert",
  motion: "draw",
  parts: [
    { d: "M10.27 4A2 2 0 0 1 13.73 4L21.24 17A2 2 0 0 1 19.51 20H4.49A2 2 0 0 1 2.76 17Z" },
    { d: "M12 9V13", motion: { fx: "draw", order: 0 } },
    { d: "M12 16.5L12.01 16.5", motion: { fx: "arrive", opacity: 0, order: 3 } },
  ],
});

/** The stem writes on, then the dot lands. */
export const AlertCircleIcon = /*#__PURE__*/ createIcon({
  name: "alert-circle",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M12 7.5V12.5", motion: { fx: "draw", order: 0 } },
    { d: "M12 16.5L12.01 16.5", motion: { fx: "arrive", opacity: 0, order: 3 } },
  ],
});

/** The stem writes on under its dot. */
export const InfoIcon = /*#__PURE__*/ createIcon({
  name: "info",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M12 7.5L12.01 7.5" },
    { d: "M12 11V16.5", motion: { fx: "draw" } },
  ],
});

/** The hook of the question writes on. */
export const HelpIcon = /*#__PURE__*/ createIcon({
  name: "help",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M8.5 9.5A3.5 3.5 0 1 1 12 13V14.5", motion: { fx: "draw" } },
    { d: "M12 18L12.01 18" },
  ],
});

/** A thread follows a mote round for as long as it is on. */
export const LoaderIcon = /*#__PURE__*/ createIcon({
  name: "loader",
  motion: "turn",
  parts: [
    { d: "M21 12C21 16.606 17.522 20.469 12.941 20.951C8.36 21.432 4.154 18.377 3.197 13.871C2.239 9.365 4.838 4.864 9.219 3.44", motion: { fx: "loop" } },
    { d: "M17.29 4.72H17.3", motion: { fx: "loop" } },
  ],
});

/** The open ring turns for as long as the work runs. */
export const WorkingIcon = /*#__PURE__*/ createIcon({
  name: "working",
  motion: "turn",
  parts: [
    { d: "M18.364 5.636C20.837 8.109 21.654 11.791 20.457 15.078C20.098 16.065 19.569 16.981 18.894 17.785C18.22 18.589 17.409 19.269 16.5 19.794C13.715 21.402 10.285 21.402 7.5 19.794C6.591 19.269 5.78 18.589 5.106 17.785C4.431 16.981 3.902 16.065 3.543 15.078C2.346 11.791 3.163 8.109 5.636 5.636", motion: { fx: "loop" } },
  ],
});

/** The check writes on over the tray. */
export const DoneIcon = /*#__PURE__*/ createIcon({
  name: "done",
  motion: "draw",
  parts: [
    { d: "M20 15V18A3 3 0 0 1 17 21H7A3 3 0 0 1 4 18V15" },
    { d: "M7.5 8.5L10.5 11.5L16.5 5.5", motion: { fx: "draw" } },
  ],
});

/** The pulse writes on from the left. */
export const ActivityIcon = /*#__PURE__*/ createIcon({
  name: "activity",
  motion: "draw",
  parts: [
    { d: "M3 12H7L10 4L14 20L17 12H21" },
  ],
});

/** The stem writes on, then the dot lands. */
export const AlertOctagonIcon = /*#__PURE__*/ createIcon({
  name: "alert-octagon",
  motion: "draw",
  parts: [
    { d: "M8 2.5H16L21.5 8V16L16 21.5H8L2.5 16V8Z" },
    { d: "M12 7.5V12.5", motion: { fx: "draw", order: 0 } },
    { d: "M12 16.5L12.01 16.5", motion: { fx: "arrive", opacity: 0, order: 3 } },
  ],
});

/** The asterisk turns a sixth, back to itself. */
export const AsteriskIcon = /*#__PURE__*/ createIcon({
  name: "asterisk",
  motion: "turn",
  turn: 60,
  parts: [
    { d: "M12 4V20" },
    { d: "M5.07 8L18.93 16" },
    { d: "M5.07 16L18.93 8" },
  ],
});

/** The ribbon writes on under the medal. */
export const AwardIcon = /*#__PURE__*/ createIcon({
  name: "award",
  motion: "draw",
  parts: [
    { d: "M12 3C15.314 3 18 5.686 18 9C18 12.314 15.314 15 12 15C8.686 15 6 12.314 6 9C6 5.686 8.686 3 12 3" },
    { d: "M8.6 13.94L7 21.5L12 19L17 21.5L15.4 13.94", motion: { fx: "draw" } },
  ],
});

/** The bar writes on across the ring. */
export const BanIcon = /*#__PURE__*/ createIcon({
  name: "ban",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M4.93 4.93L19.07 19.07", motion: { fx: "draw" } },
  ],
});

/** The bolt strikes down and returns. */
export const BoltIcon = /*#__PURE__*/ createIcon({
  name: "bolt",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M14 2.5L4.5 13.5H11L10 21.5L19.5 10.5H13Z" },
  ],
});

/** The check writes on inside the box. */
export const CheckSquareIcon = /*#__PURE__*/ createIcon({
  name: "check-square",
  motion: "draw",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M8 12L10.5 14.5L16 9" },
  ],
});

/** The ring writes on. */
export const CircleIcon = /*#__PURE__*/ createIcon({
  name: "circle",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", solid: false },
  ],
});

/** The dashes step round by one. */
export const CircleDashedIcon = /*#__PURE__*/ createIcon({
  name: "circle-dashed",
  motion: "turn",
  turn: 60,
  parts: [
    { d: "M21.511 8.91C22.163 10.918 22.163 13.082 21.511 15.09" },
    { d: "M19.431 18.691C18.018 20.261 16.145 21.342 14.079 21.781" },
    { d: "M9.921 21.781C7.855 21.342 5.982 20.261 4.569 18.691" },
    { d: "M2.489 15.09C1.837 13.082 1.837 10.918 2.489 8.91" },
    { d: "M4.569 5.309C5.982 3.739 7.855 2.658 9.921 2.219" },
    { d: "M14.079 2.219C16.145 2.658 18.018 3.739 19.431 5.309" },
  ],
});

/** The dot condenses in the ring. */
export const CircleDotIcon = /*#__PURE__*/ createIcon({
  name: "circle-dot",
  motion: "fill",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", solid: false },
    { d: "M12 9.5C13.381 9.5 14.5 10.619 14.5 12C14.5 13.381 13.381 14.5 12 14.5C10.619 14.5 9.5 13.381 9.5 12C9.5 10.619 10.619 9.5 12 9.5", fill: true, motion: { fx: "arrive", scale: 0, opacity: 0 } },
  ],
});

/** The filled half turns to the other side. */
export const CircleHalfIcon = /*#__PURE__*/ createIcon({
  name: "circle-half",
  motion: "turn",
  turn: 180,
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", solid: false },
    { d: "M12 2A10 10 0 0 1 12 22Z", fill: true },
  ],
});

/** The long hand sweeps once round. The short hand moves on. */
export const ClockIcon = /*#__PURE__*/ createIcon({
  name: "clock",
  motion: "turn",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M12 12V6", motion: { fx: "arrive", rotate: -360 } },
    { d: "M12 12L16 14", motion: { fx: "arrive", rotate: -30 } },
  ],
});

/** The stem writes on, then the dot lands. */
export const ClockAlertIcon = /*#__PURE__*/ createIcon({
  name: "clock-alert",
  motion: "draw",
  parts: [
    { d: "M14.548 21.673C13.735 21.886 12.881 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2C17.523 2 22 6.477 22 12C22 12.881 21.886 13.735 21.673 14.548" },
    { d: "M12 12V6" },
    { d: "M12 12L15.384 13.692" },
    { d: "M18 15V18.5", motion: { fx: "draw" } },
    { d: "M18 21L18.01 21", motion: { fx: "arrive", opacity: 0, order: 3 } },
  ],
});

/** The check writes on beside the clock. */
export const ClockCheckIcon = /*#__PURE__*/ createIcon({
  name: "clock-check",
  motion: "draw",
  parts: [
    { d: "M13.974 21.805C13.336 21.933 12.676 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2C17.523 2 22 6.477 22 12C22 12.676 21.933 13.336 21.805 13.974" },
    { d: "M12 12V6" },
    { d: "M12 12L14.865 13.432" },
    { d: "M15 18.25L17 20.25L21 16.25", motion: { fx: "draw" } },
  ],
});

/** It lifts while it is held on. */
export const CloudIcon = /*#__PURE__*/ createIcon({
  name: "cloud",
  motion: "lift",
  parts: [
    { d: "M7 19A4.5 4.5 0 0 1 5.5 10.25A6 6 0 1 1 17.48 11.03A4 4 0 0 1 17 19Z" },
  ],
});

/** The slash writes on across the cloud. */
export const CloudOffIcon = /*#__PURE__*/ createIcon({
  name: "cloud-off",
  motion: "draw",
  parts: [
    { d: "M8.387 5.502C9.43 4.872 10.647 4.57 11.88 4.65C13.469 4.753 14.951 5.484 16.001 6.68C17.052 7.877 17.583 9.441 17.48 11.03C19.576 11.288 21.111 13.132 20.984 15.24C20.937 16.027 20.664 16.749 20.231 17.346" },
    { d: "M16.115 19H7C4.8 19.01 2.915 17.429 2.544 15.26C2.172 13.092 3.422 10.973 5.5 10.25C5.534 9.716 5.64 9.193 5.811 8.696" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The two stripes write on. */
export const ConeIcon = /*#__PURE__*/ createIcon({
  name: "cone",
  motion: "draw",
  parts: [
    { d: "M10.5 3H13.5L18.5 21H5.5Z" },
    { d: "M3 21H21" },
    { d: "M8.56 10H15.44", motion: { fx: "draw", order: 0 } },
    { d: "M7.03 15.5H16.97", motion: { fx: "draw", order: 1 } },
  ],
});

/** The sheets ease apart. */
export const CopyIcon = /*#__PURE__*/ createIcon({
  name: "copy",
  motion: "nudge",
  parts: [
    { d: "M11 9L19 9A2 2 0 0 1 21 11L21 19A2 2 0 0 1 19 21L11 21A2 2 0 0 1 9 19L9 11A2 2 0 0 1 11 9Z", motion: { fx: "there", x: 0.75, y: 0.75 } },
    { d: "M5 15A2 2 0 0 1 3 13V5A2 2 0 0 1 5 3H13A2 2 0 0 1 15 5", motion: { fx: "there", x: -0.75, y: -0.75 } },
  ],
});

/** The check writes on the front sheet. */
export const CopyCheckIcon = /*#__PURE__*/ createIcon({
  name: "copy-check",
  motion: "draw",
  parts: [
    { d: "M11 9L19 9A2 2 0 0 1 21 11L21 19A2 2 0 0 1 19 21L11 21A2 2 0 0 1 9 19L9 11A2 2 0 0 1 11 9Z" },
    { d: "M5 15A2 2 0 0 1 3 13V5A2 2 0 0 1 5 3H13A2 2 0 0 1 15 5" },
    { d: "M12.5 15L14.5 17L18 13", motion: { fx: "draw" } },
  ],
});

/** The plus turns into place beside the copies. */
export const CopyPlusIcon = /*#__PURE__*/ createIcon({
  name: "copy-plus",
  motion: "nudge",
  parts: [
    { d: "M13.95 21H11C10.47 21 9.961 20.789 9.586 20.414C9.211 20.039 9 19.53 9 19V11C9 10.47 9.211 9.961 9.586 9.586C9.961 9.211 10.47 9 11 9H19C19.53 9 20.039 9.211 20.414 9.586C20.789 9.961 21 10.47 21 11V13.95" },
    { d: "M5 15A2 2 0 0 1 3 13V5A2 2 0 0 1 5 3H13A2 2 0 0 1 15 5" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The arrow drops into the tray and returns. */
export const DownloadIcon = /*#__PURE__*/ createIcon({
  name: "download",
  motion: "nudge",
  parts: [
    { d: "M12 15V3", motion: { fx: "there", y: 1.5 } },
    { d: "M20 15V18A3 3 0 0 1 17 21H7A3 3 0 0 1 4 18V15" },
    { d: "M7 10L12 15L17 10", motion: { fx: "there", y: 1.5 } },
  ],
});

/** A mote lifts out of the open box. */
export const EmptyIcon = /*#__PURE__*/ createIcon({
  name: "empty",
  motion: "nudge",
  parts: [
    { d: "M4 8V18A2 2 0 0 0 6 20H18A2 2 0 0 0 20 18V8", solid: false },
    { d: "M4 8L2.5 4.5" },
    { d: "M20 8L21.5 4.5" },
    { d: "M12 12C12.552 12 13 12.448 13 13C13 13.552 12.552 14 12 14C11.448 14 11 13.552 11 13C11 12.448 11.448 12 12 12", fill: true, motion: { fx: "there", y: -2.5 } },
  ],
});

/** The stem writes on over its dot. */
export const ExclamationIcon = /*#__PURE__*/ createIcon({
  name: "exclamation",
  motion: "draw",
  parts: [
    { d: "M12 4V14", motion: { fx: "draw" } },
    { d: "M12 19L12.01 19" },
  ],
});

/** The frown writes on. */
export const FaceFrownIcon = /*#__PURE__*/ createIcon({
  name: "face-frown",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M9 9.5L9.01 9.5" },
    { d: "M15 9.5L15.01 9.5" },
    { d: "M8 16A4.5 4.5 0 0 1 16 16", motion: { fx: "draw" } },
  ],
});

/** The mouth writes on, level. */
export const FaceNeutralIcon = /*#__PURE__*/ createIcon({
  name: "face-neutral",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M9 9.5L9.01 9.5" },
    { d: "M15 9.5L15.01 9.5" },
    { d: "M8.5 15H15.5", motion: { fx: "draw" } },
  ],
});

/** The smile writes on. */
export const FaceSmileIcon = /*#__PURE__*/ createIcon({
  name: "face-smile",
  motion: "draw",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M9 9.5L9.01 9.5" },
    { d: "M15 9.5L15.01 9.5" },
    { d: "M8 14A4.5 4.5 0 0 0 16 14", motion: { fx: "draw" } },
  ],
});

/** The pennant writes on from its pole. */
export const FlagIcon = /*#__PURE__*/ createIcon({
  name: "flag",
  motion: "draw",
  parts: [
    { d: "M5 21V4" },
    { d: "M5 4H17L14.5 8.5L17 13H5", motion: { fx: "draw" } },
  ],
});

/** The flame leans and returns. */
export const FlameIcon = /*#__PURE__*/ createIcon({
  name: "flame",
  motion: "nudge",
  parts: [
    { d: "M12 2.5C12 6.5 6 9.5 6 15A6 6 0 0 0 18 15C18 12.5 16.5 10.5 15.5 9.5C15.5 11 14.5 12 13.5 12C13.5 8.5 13 5 12 2.5Z", motion: { fx: "there", rotate: 6, origin: [12, 21] } },
  ],
});

/** The needle swings and returns. */
export const GaugeIcon = /*#__PURE__*/ createIcon({
  name: "gauge",
  motion: "nudge",
  parts: [
    { d: "M3 14C3 9.029 7.029 5 12 5C16.971 5 21 9.029 21 14" },
    { d: "M12 14L16 9", motion: { fx: "there", rotate: -30, origin: [12, 14] } },
  ],
});

/** The glass turns over. */
export const HourglassIcon = /*#__PURE__*/ createIcon({
  name: "hourglass",
  motion: "turn",
  turn: 180,
  parts: [
    { d: "M5 3H19" },
    { d: "M5 21H19" },
    { d: "M7 3V7L12 12L7 17V21" },
    { d: "M17 3V7L12 12L17 17V21" },
  ],
});

/** The ring turns an eighth, back to itself. */
export const LifeBuoyIcon = /*#__PURE__*/ createIcon({
  name: "life-buoy",
  motion: "turn",
  turn: 90,
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M12 8C14.209 8 16 9.791 16 12C16 14.209 14.209 16 12 16C9.791 16 8 14.209 8 12C8 9.791 9.791 8 12 8" },
    { d: "M4.93 4.93L9.17 9.17" },
    { d: "M14.83 9.17L19.07 4.93" },
    { d: "M14.83 14.83L19.07 19.07" },
    { d: "M9.17 14.83L4.93 19.07" },
  ],
});

/** The filament writes on inside the bulb. */
export const LightbulbIcon = /*#__PURE__*/ createIcon({
  name: "lightbulb",
  motion: "draw",
  parts: [
    { d: "M9 17.5C9 15.5 6.5 14 6.5 10A5.5 5.5 0 0 1 17.5 10C17.5 14 15 15.5 15 17.5Z" },
    { d: "M10 21H14" },
    { d: "M10 11L12 13L14 11", motion: { fx: "draw" } },
  ],
});

/** Two waves leave the dot on each side. */
export const LiveIcon = /*#__PURE__*/ createIcon({
  name: "live",
  motion: "draw",
  parts: [
    { d: "M12 10C13.105 10 14 10.895 14 12C14 13.105 13.105 14 12 14C10.895 14 10 13.105 10 12C10 10.895 10.895 10 12 10", fill: true },
    { d: "M15.535 7.787C16.781 8.832 17.5 10.374 17.5 12C17.5 13.626 16.781 15.168 15.535 16.213", motion: { fx: "arrive", x: -1.5, opacity: 0, order: 0 } },
    { d: "M8.465 16.213C7.219 15.168 6.5 13.626 6.5 12C6.5 10.374 7.219 8.832 8.465 7.787", motion: { fx: "arrive", x: 1.5, opacity: 0, order: 0 } },
    { d: "M18.106 4.723C20.258 6.528 21.5 9.192 21.5 12C21.5 14.808 20.258 17.472 18.106 19.277", motion: { fx: "arrive", x: -2.5, opacity: 0, order: 2 } },
    { d: "M5.894 19.277C3.742 17.472 2.5 14.808 2.5 12C2.5 9.192 3.742 6.528 5.894 4.723", motion: { fx: "arrive", x: 2.5, opacity: 0, order: 2 } },
  ],
});

/** The dots follow each other round for as long as it is on. */
export const LoaderDotsIcon = /*#__PURE__*/ createIcon({
  name: "loader-dots",
  motion: "turn",
  parts: [
    { d: "M12 3C12.552 3 13 3.448 13 4C13 4.552 12.552 5 12 5C11.448 5 11 4.552 11 4C11 3.448 11.448 3 12 3", fill: true, dim: 1, motion: { fx: "loop" } },
    { d: "M17.66 5.34C18.212 5.34 18.66 5.788 18.66 6.34C18.66 6.892 18.212 7.34 17.66 7.34C17.108 7.34 16.66 6.892 16.66 6.34C16.66 5.788 17.108 5.34 17.66 5.34", fill: true, dim: 0.85, motion: { fx: "loop" } },
    { d: "M20 11C20.552 11 21 11.448 21 12C21 12.552 20.552 13 20 13C19.448 13 19 12.552 19 12C19 11.448 19.448 11 20 11", fill: true, dim: 0.7, motion: { fx: "loop" } },
    { d: "M17.66 16.66C18.212 16.66 18.66 17.108 18.66 17.66C18.66 18.212 18.212 18.66 17.66 18.66C17.108 18.66 16.66 18.212 16.66 17.66C16.66 17.108 17.108 16.66 17.66 16.66", fill: true, dim: 0.55, motion: { fx: "loop" } },
    { d: "M12 19C12.552 19 13 19.448 13 20C13 20.552 12.552 21 12 21C11.448 21 11 20.552 11 20C11 19.448 11.448 19 12 19", fill: true, dim: 0.42, motion: { fx: "loop" } },
    { d: "M6.34 16.66C6.892 16.66 7.34 17.108 7.34 17.66C7.34 18.212 6.892 18.66 6.34 18.66C5.788 18.66 5.34 18.212 5.34 17.66C5.34 17.108 5.788 16.66 6.34 16.66", fill: true, dim: 0.3, motion: { fx: "loop" } },
    { d: "M4 11C4.552 11 5 11.448 5 12C5 12.552 4.552 13 4 13C3.448 13 3 12.552 3 12C3 11.448 3.448 11 4 11", fill: true, dim: 0.22, motion: { fx: "loop" } },
    { d: "M6.34 5.34C6.892 5.34 7.34 5.788 7.34 6.34C7.34 6.892 6.892 7.34 6.34 7.34C5.788 7.34 5.34 6.892 5.34 6.34C5.34 5.788 5.788 5.34 6.34 5.34", fill: true, dim: 0.15, motion: { fx: "loop" } },
  ],
});

/** The cross turns a quarter in the lens. */
export const NoResultsIcon = /*#__PURE__*/ createIcon({
  name: "no-results",
  motion: "turn",
  parts: [
    { d: "M11 3C15.418 3 19 6.582 19 11C19 15.418 15.418 19 11 19C6.582 19 3 15.418 3 11C3 6.582 6.582 3 11 3", solid: false },
    { d: "M16.66 16.66L21 21" },
    { d: "M8.5 8.5L13.5 13.5", motion: { fx: "hold", rotate: 90, origin: [11, 11] } },
    { d: "M13.5 8.5L8.5 13.5", motion: { fx: "hold", rotate: 90, origin: [11, 11] } },
  ],
});

/** The bar writes on along its track. Progress sets how far. */
export const ProgressIcon = /*#__PURE__*/ createIcon({
  name: "progress",
  motion: "draw",
  parts: [
    { d: "M6 9L18 9A3 3 0 0 1 21 12L21 12A3 3 0 0 1 18 15L6 15A3 3 0 0 1 3 12L3 12A3 3 0 0 1 6 9Z" },
    { d: "M6 12H18", gauge: true, motion: { fx: "draw" } },
  ],
});

/** The hook writes on over its dot. */
export const QuestionIcon = /*#__PURE__*/ createIcon({
  name: "question",
  motion: "draw",
  parts: [
    { d: "M7.5 8.5A4.5 4.5 0 1 1 12 13V15.5", motion: { fx: "draw" } },
    { d: "M12 19.5L12.01 19.5" },
  ],
});

/** One whole turn for each event. */
export const RefreshIcon = /*#__PURE__*/ createIcon({
  name: "refresh",
  motion: "turn",
  parts: [
    { d: "M19.518 14.736C18.19 18.384 14.434 20.553 10.611 19.878C6.787 19.204 4 15.882 4 12C4 8.118 6.787 4.796 10.611 4.122C14.434 3.447 18.19 5.616 19.518 9.264", motion: { fx: "arrive", rotate: -360 } },
    { d: "M19.5 4.5V9.25H14.75", motion: { fx: "arrive", rotate: -360 } },
  ],
});

/** The exhaust lights. */
export const RocketIcon = /*#__PURE__*/ createIcon({
  name: "rocket",
  motion: "nudge",
  parts: [
    { d: "M12 2.5C15.5 5 17 9 17 13V16H7V13C7 9 8.5 5 12 2.5Z" },
    { d: "M12 8C13.105 8 14 8.895 14 10C14 11.105 13.105 12 12 12C10.895 12 10 11.105 10 10C10 8.895 10.895 8 12 8" },
    { d: "M7 12.5L4 16V19.5L7 16" },
    { d: "M17 12.5L20 16V19.5L17 16" },
    { d: "M10 19.5V21.5", motion: { fx: "arrive", y: -1.5, opacity: 0, order: 0 } },
    { d: "M14 19.5V21.5", motion: { fx: "arrive", y: -1.5, opacity: 0, order: 1 } },
  ],
});

/** The plane leaves along its heading and returns. */
export const SendIcon = /*#__PURE__*/ createIcon({
  name: "send",
  motion: "nudge",
  nudge: [0.75, -0.75],
  parts: [
    { d: "M21 3L3 10.5L10.5 13.5L13.5 21Z" },
    { d: "M10.5 13.5L21 3" },
  ],
});

/** Two checks write on, one after the other. */
export const SentIcon = /*#__PURE__*/ createIcon({
  name: "sent",
  motion: "draw",
  parts: [
    { d: "M2 12L7 17L18 6", motion: { fx: "draw", order: 0 } },
    { d: "M13 16L14.5 17.5L22 10", motion: { fx: "draw", order: 2 } },
  ],
});

/** Each line dims in turn and returns. */
export const SkeletonIcon = /*#__PURE__*/ createIcon({
  name: "skeleton",
  motion: "nudge",
  parts: [
    { d: "M6.5 4C8.433 4 10 5.567 10 7.5C10 9.433 8.433 11 6.5 11C4.567 11 3 9.433 3 7.5C3 5.567 4.567 4 6.5 4", motion: { fx: "there", opacity: 0.3, order: 0 } },
    { d: "M13 6H21", motion: { fx: "there", opacity: 0.3, order: 1 } },
    { d: "M13 10H18", motion: { fx: "there", opacity: 0.3, order: 2 } },
    { d: "M3 16H21", motion: { fx: "there", opacity: 0.3, order: 3 } },
    { d: "M3 20H15", motion: { fx: "there", opacity: 0.3, order: 4 } },
  ],
});

/** The small z rises after the large one. */
export const SnoozeIcon = /*#__PURE__*/ createIcon({
  name: "snooze",
  motion: "nudge",
  parts: [
    { d: "M4 7H11L4 16H11" },
    { d: "M14 11H20L14 18H20", motion: { fx: "arrive", y: 2, opacity: 0 } },
  ],
});

/** Half a turn for each event. */
export const SyncIcon = /*#__PURE__*/ createIcon({
  name: "sync",
  motion: "turn",
  parts: [
    { d: "M4.122 10.611C4.75 7.045 7.696 4.346 11.303 4.03C14.91 3.715 18.279 5.861 19.518 9.264", motion: { fx: "arrive", rotate: -180 } },
    { d: "M19.5 4.5V9.25H14.75", motion: { fx: "arrive", rotate: -180 } },
    { d: "M19.878 13.389C19.25 16.955 16.304 19.654 12.697 19.97C9.09 20.285 5.721 18.139 4.482 14.736", motion: { fx: "arrive", rotate: -180 } },
    { d: "M4.5 19.5V14.75H9.25", motion: { fx: "arrive", rotate: -180 } },
  ],
});

/** The slash writes on across the arrows. */
export const SyncOffIcon = /*#__PURE__*/ createIcon({
  name: "sync-off",
  motion: "draw",
  parts: [
    { d: "M4.122 10.611C4.289 9.66 4.622 8.771 5.087 7.972" },
    { d: "M7.972 5.087C8.968 4.507 10.098 4.136 11.303 4.03C14.91 3.715 18.279 5.861 19.518 9.264" },
    { d: "M19.5 4.5V9.25H14.75" },
    { d: "M19.878 13.389C19.711 14.34 19.378 15.229 18.913 16.028" },
    { d: "M16.028 18.913C15.032 19.493 13.902 19.864 12.697 19.97C9.09 20.285 5.721 18.139 4.482 14.736" },
    { d: "M4.5 19.5V14.75H9.25" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The rings close on the centre, one after another. */
export const TargetIcon = /*#__PURE__*/ createIcon({
  name: "target",
  motion: "bloom",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", motion: { fx: "arrive", scale: 1.15, opacity: 0, order: 0 } },
    { d: "M12 6C15.314 6 18 8.686 18 12C18 15.314 15.314 18 12 18C8.686 18 6 15.314 6 12C6 8.686 8.686 6 12 6", solid: false, motion: { fx: "arrive", scale: 1.25, opacity: 0, order: 1 } },
    { d: "M12 10C13.105 10 14 10.895 14 12C14 13.105 13.105 14 12 14C10.895 14 10 13.105 10 12C10 10.895 10.895 10 12 10", fill: true, motion: { fx: "arrive", scale: 0, opacity: 0, order: 2 } },
  ],
});

/** The ring writes on once. Progress sets how much is left. */
export const TimerIcon = /*#__PURE__*/ createIcon({
  name: "timer",
  motion: "draw",
  parts: [
    { d: "M10 2H14" },
    { d: "M12 14L15 11" },
    { d: "M12 6C16.418 6 20 9.582 20 14C20 18.418 16.418 22 12 22C7.582 22 4 18.418 4 14C4 9.582 7.582 6 12 6", gauge: true, motion: { fx: "draw" } },
  ],
});

/** The slash writes on across the timer. */
export const TimerOffIcon = /*#__PURE__*/ createIcon({
  name: "timer-off",
  motion: "draw",
  parts: [
    { d: "M10 2H14" },
    { d: "M17.197 20.082C15.799 21.278 13.984 22 12 22C7.582 22 4 18.418 4 14C4 12.016 4.722 10.201 5.918 8.803" },
    { d: "M9.338 6.453C10.171 6.16 11.067 6 12 6C16.418 6 20 9.582 20 14C20 14.933 19.84 15.829 19.547 16.662" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The cup lifts and settles. */
export const TrophyIcon = /*#__PURE__*/ createIcon({
  name: "trophy",
  motion: "nudge",
  parts: [
    { d: "M7 3.5H17V9.5A5 5 0 0 1 7 9.5Z", motion: { fx: "there", y: -1.5 } },
    { d: "M7 5H4V7A3 3 0 0 0 7 10", motion: { fx: "there", y: -1.5 } },
    { d: "M17 5H20V7A3 3 0 0 1 17 10", motion: { fx: "there", y: -1.5 } },
    { d: "M12 14.5V17.5" },
    { d: "M9 20.5L10 17.5H14L15 20.5Z" },
  ],
});

/** The arrow rises from the tray and returns. */
export const UploadIcon = /*#__PURE__*/ createIcon({
  name: "upload",
  motion: "nudge",
  parts: [
    { d: "M12 3V15", motion: { fx: "there", y: -1.5 } },
    { d: "M17 8L12 3L7 8", motion: { fx: "there", y: -1.5 } },
    { d: "M20 15V18A3 3 0 0 1 17 21H7A3 3 0 0 1 4 18V15" },
  ],
});

/** The check writes on inside the seal. */
export const VerifiedIcon = /*#__PURE__*/ createIcon({
  name: "verified",
  motion: "draw",
  parts: [
    { d: "M19.1 7.9A4.6 4.6 0 0 1 19.1 16.1A4.6 4.6 0 0 1 12 20.2A4.6 4.6 0 0 1 4.9 16.1A4.6 4.6 0 0 1 4.9 7.9A4.6 4.6 0 0 1 12 3.8A4.6 4.6 0 0 1 19.1 7.9Z" },
    { d: "M8.5 12L11 14.5L15.5 9.5", motion: { fx: "draw" } },
  ],
});

/** The cross turns a quarter in its sign. */
export const XOctagonIcon = /*#__PURE__*/ createIcon({
  name: "x-octagon",
  motion: "turn",
  parts: [
    { d: "M8 2.5H16L21.5 8V16L16 21.5H8L2.5 16V8Z" },
    { d: "M9 9L15 15", motion: { fx: "hold", rotate: 90 } },
    { d: "M15 9L9 15", motion: { fx: "hold", rotate: 90 } },
  ],
});

/** Every glyph of the family, by name. */
export const statusIcons = {
  check: CheckIcon,
  "check-circle": CheckCircleIcon,
  "x-circle": XCircleIcon,
  alert: AlertIcon,
  "alert-circle": AlertCircleIcon,
  info: InfoIcon,
  help: HelpIcon,
  loader: LoaderIcon,
  working: WorkingIcon,
  done: DoneIcon,
  activity: ActivityIcon,
  "alert-octagon": AlertOctagonIcon,
  asterisk: AsteriskIcon,
  award: AwardIcon,
  ban: BanIcon,
  bolt: BoltIcon,
  "check-square": CheckSquareIcon,
  circle: CircleIcon,
  "circle-dashed": CircleDashedIcon,
  "circle-dot": CircleDotIcon,
  "circle-half": CircleHalfIcon,
  clock: ClockIcon,
  "clock-alert": ClockAlertIcon,
  "clock-check": ClockCheckIcon,
  cloud: CloudIcon,
  "cloud-off": CloudOffIcon,
  cone: ConeIcon,
  copy: CopyIcon,
  "copy-check": CopyCheckIcon,
  "copy-plus": CopyPlusIcon,
  download: DownloadIcon,
  empty: EmptyIcon,
  exclamation: ExclamationIcon,
  "face-frown": FaceFrownIcon,
  "face-neutral": FaceNeutralIcon,
  "face-smile": FaceSmileIcon,
  flag: FlagIcon,
  flame: FlameIcon,
  gauge: GaugeIcon,
  hourglass: HourglassIcon,
  "life-buoy": LifeBuoyIcon,
  lightbulb: LightbulbIcon,
  live: LiveIcon,
  "loader-dots": LoaderDotsIcon,
  "no-results": NoResultsIcon,
  progress: ProgressIcon,
  question: QuestionIcon,
  refresh: RefreshIcon,
  rocket: RocketIcon,
  send: SendIcon,
  sent: SentIcon,
  skeleton: SkeletonIcon,
  snooze: SnoozeIcon,
  sync: SyncIcon,
  "sync-off": SyncOffIcon,
  target: TargetIcon,
  timer: TimerIcon,
  "timer-off": TimerOffIcon,
  trophy: TrophyIcon,
  upload: UploadIcon,
  verified: VerifiedIcon,
  "x-octagon": XOctagonIcon,
} as const;
