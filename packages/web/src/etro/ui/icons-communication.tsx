"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the communication family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: mail, mail-open. */
export const mail = /*#__PURE__*/ defineForms("mail", {
  mail: ["M12 5L19 5A2 2 0 0 1 21 7L21 17A2 2 0 0 1 19 19L5 19A2 2 0 0 1 3 17L3 7A2 2 0 0 1 5 5Z", "M3 8L12 14L21 8"],
  "mail-open": ["M12 4L21 10A0 0 0 0 1 21 10L21 18A2 2 0 0 1 19 20L5 20A2 2 0 0 1 3 18L3 10A0 0 0 0 1 3 10Z", "M3 10L12 15.5L21 10"],
});

/** One icon in 2 states: phone, phone-off. */
export const phone = /*#__PURE__*/ defineForms("phone", {
  phone: ["M5.943 4H8.5L10 8.5L9.16 9.13", "M9.16 9.13L8 10C9.2 12.6 11.4 14.8 14 16L14.87 14.84", "M14.87 14.84L15.5 14L20 15.5V19C20 19.369 19.898 19.727 19.71 20.037", "M19.71 20.037C19.627 20.173 19.528 20.3 19.414 20.414C19.039 20.789 18.53 21 18 21C10 20.5 3.5 14 3 6C3 5.47 3.211 4.961 3.586 4.586C3.961 4.211 4.47 4 5 4H5.943", "M13.695 7.061C15.351 7.353 16.647 8.649 16.939 10.305", "M14.389 3.122C17.701 3.706 20.294 6.299 20.878 9.611", mote(3, 3)],
  "phone-off": ["M6.885 4H8.5L9.308 6.423", "M9.343 12.228C10.036 13.142 10.858 13.964 11.772 14.657", "M17.577 14.692L20 15.5V17.115", "M18.112 20.997C18.075 20.999 18.037 21 18 21C10 20.5 3.5 14 3 6C3 5.963 3.001 5.925 3.003 5.888", "M13.695 7.061C15.351 7.353 16.647 8.649 16.939 10.305", "M14.389 3.122C17.701 3.706 20.294 6.299 20.878 9.611", "M3 3L21 21"],
});

// ---------------------------------------------------------------- glyphs

/** Three dots condense in turn, each rising into place. */
export const MessageIcon = /*#__PURE__*/ createIcon({
  name: "message",
  motion: "fill",
  parts: [
    { d: "M6 4H18A3 3 0 0 1 21 7V14A3 3 0 0 1 18 17H11L6 21V17A3 3 0 0 1 3 14V7A3 3 0 0 1 6 4Z" },
    { d: "M8 10.5L8.01 10.5", motion: { fx: "arrive", y: 3, scale: 0, opacity: 0, origin: [8, 10.5], order: 0 } },
    { d: "M12 10.5L12.01 10.5", motion: { fx: "arrive", y: 3, scale: 0, opacity: 0, origin: [12, 10.5], order: 1.5 } },
    { d: "M16 10.5L16.01 10.5", motion: { fx: "arrive", y: 3, scale: 0, opacity: 0, origin: [16, 10.5], order: 3 } },
  ],
});

/** The flap dips and returns. */
export const MailIcon = /*#__PURE__*/ createIcon({
  name: "mail",
  motion: "nudge",
  parts: [
    { d: "M5 5L19 5A2 2 0 0 1 21 7L21 17A2 2 0 0 1 19 19L5 19A2 2 0 0 1 3 17L3 7A2 2 0 0 1 5 5Z" },
    { d: "M3 8L12 14L21 8", motion: { fx: "there", y: 1.5 } },
  ],
});

/** It lifts while it is held on. */
export const MailOpenIcon = /*#__PURE__*/ createIcon({
  name: "mail-open",
  motion: "lift",
  parts: [
    { d: "M12 4L21 10V18A2 2 0 0 1 19 20H5A2 2 0 0 1 3 18V10Z" },
    { d: "M3 10L12 15.5L21 10" },
  ],
});

/** Two waves leave the earpiece, the near one first. */
export const PhoneIcon = /*#__PURE__*/ createIcon({
  name: "phone",
  motion: "draw",
  parts: [
    { d: "M5 4H8.5L10 8.5L8 10C9.2 12.6 11.4 14.8 14 16L15.5 14L20 15.5V19A2 2 0 0 1 18 21C10 20.5 3.5 14 3 6A2 2 0 0 1 5 4Z" },
    { d: "M13.695 7.061C15.351 7.353 16.647 8.649 16.939 10.305", motion: { fx: "arrive", x: -2, y: 2, opacity: 0, order: 0 } },
    { d: "M14.389 3.122C17.701 3.706 20.294 6.299 20.878 9.611", motion: { fx: "arrive", x: -3, y: 3, opacity: 0, order: 2 } },
  ],
});

/** The bars dip in a wave from left to right. Progress sets their level. */
export const VoiceIcon = /*#__PURE__*/ createIcon({
  name: "voice",
  motion: "nudge",
  parts: [
    { d: "M4 10V14", level: 0.4, motion: { fx: "there", scale: [1, 0.8], origin: [4, 12], order: 0 } },
    { d: "M8 6V18", level: 0.2, motion: { fx: "there", scale: [1, 0.4], origin: [8, 12], order: 1 } },
    { d: "M12 3V21", level: 0.12, motion: { fx: "there", scale: [1, 0.35], origin: [12, 12], order: 2 } },
    { d: "M16 8V16", level: 0.3, motion: { fx: "there", scale: [1, 0.6], origin: [16, 12], order: 3 } },
    { d: "M20 10.5V13.5", level: 0.4, motion: { fx: "there", scale: [1, 0.8], origin: [20, 12], order: 4 } },
  ],
});

/** Three motes swell in turn while it is on. */
export const MoteClusterIcon = /*#__PURE__*/ createIcon({
  name: "mote-cluster",
  motion: "breathe",
  parts: [
    { d: "M9 8.5C12.038 8.5 14.5 10.962 14.5 14C14.5 17.038 12.038 19.5 9 19.5C5.962 19.5 3.5 17.038 3.5 14C3.5 10.962 5.962 8.5 9 8.5", motion: { fx: "pulse", scale: 1.08, origin: [9, 14], order: 0 } },
    { d: "M17.75 4.25C19.269 4.25 20.5 5.481 20.5 7C20.5 8.519 19.269 9.75 17.75 9.75C16.231 9.75 15 8.519 15 7C15 5.481 16.231 4.25 17.75 4.25", motion: { fx: "pulse", scale: 1.16, origin: [17.75, 7], order: 1 } },
    { d: "M19 15.75C19.69 15.75 20.25 16.31 20.25 17C20.25 17.69 19.69 18.25 19 18.25C18.31 18.25 17.75 17.69 17.75 17C17.75 16.31 18.31 15.75 19 15.75", motion: { fx: "pulse", scale: 1.3, origin: [19, 17], order: 2 } },
  ],
});

/** Two dots lead up into a thought, which writes on last. */
export const ReasoningIcon = /*#__PURE__*/ createIcon({
  name: "reasoning",
  motion: "draw",
  parts: [
    { d: "M3.5 20.5H3.51", motion: { fx: "arrive", scale: 0, opacity: 0, origin: [3.5, 20.5], order: 0 } },
    { d: "M7 15.5C7.69 15.5 8.25 16.06 8.25 16.75C8.25 17.44 7.69 18 7 18C6.31 18 5.75 17.44 5.75 16.75C5.75 16.06 6.31 15.5 7 15.5", motion: { fx: "arrive", scale: 0, opacity: 0, origin: [7, 16.75], order: 1 } },
    { d: "M14.25 2.5C17.978 2.5 21 5.522 21 9.25C21 12.978 17.978 16 14.25 16C10.522 16 7.5 12.978 7.5 9.25C7.5 5.522 10.522 2.5 14.25 2.5", motion: { fx: "draw", order: 2 } },
  ],
});

/** The first script fades back as the second comes forward. */
export const TranslateIcon = /*#__PURE__*/ createIcon({
  name: "translate",
  motion: "dissolve",
  parts: [
    { d: "M3 19L7.5 7L12 19", motion: { fx: "there", opacity: 0.2 } },
    { d: "M4.5 15H10.5", motion: { fx: "there", opacity: 0.2 } },
    { d: "M13 5H21", motion: { fx: "arrive", y: 1.5, opacity: 0, order: 1 } },
    { d: "M17 3V5", motion: { fx: "arrive", y: 1.5, opacity: 0, order: 1 } },
    { d: "M14.5 8.5L20 13", motion: { fx: "arrive", y: 1.5, opacity: 0, order: 1 } },
    { d: "M19.5 8.5L14 13", motion: { fx: "arrive", y: 1.5, opacity: 0, order: 1 } },
  ],
});

/** The tail of the at writes on round the letter. */
export const AtSignIcon = /*#__PURE__*/ createIcon({
  name: "at-sign",
  motion: "draw",
  parts: [
    { d: "M12 8.5C13.933 8.5 15.5 10.067 15.5 12C15.5 13.933 13.933 15.5 12 15.5C10.067 15.5 8.5 13.933 8.5 12C8.5 10.067 10.067 8.5 12 8.5" },
    { d: "M15.5 12V13.5A2.5 2.5 0 0 0 20.5 13.5V12A8.5 8.5 0 1 0 17 18.9", motion: { fx: "draw" } },
  ],
});

/** The tray dips a step to take the letter and returns. */
export const InboxIcon = /*#__PURE__*/ createIcon({
  name: "inbox",
  motion: "nudge",
  parts: [
    { d: "M5 4L19 4A3 3 0 0 1 22 7L22 17A3 3 0 0 1 19 20L5 20A3 3 0 0 1 2 17L2 7A3 3 0 0 1 5 4Z" },
    { d: "M2 13H7.5A1 1 0 0 1 8.5 14A3.5 3.5 0 0 0 15.5 14A1 1 0 0 1 16.5 13H22", motion: { fx: "there", y: 1 } },
  ],
});

/** The plus turns into place beside the envelope. */
export const MailPlusIcon = /*#__PURE__*/ createIcon({
  name: "mail-plus",
  motion: "nudge",
  parts: [
    { d: "M13.06 19H5C4.47 19 3.961 18.789 3.586 18.414C3.211 18.039 3 17.53 3 17V7C3 6.47 3.211 5.961 3.586 5.586C3.961 5.211 4.47 5 5 5H19C19.53 5 20.039 5.211 20.414 5.586C20.789 5.961 21 6.47 21 7V13.95" },
    { d: "M3 8L12 14L21 8" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The sound carries a step out and returns. */
export const MegaphoneIcon = /*#__PURE__*/ createIcon({
  name: "megaphone",
  motion: "nudge",
  parts: [
    { d: "M3 9.5A1.5 1.5 0 0 1 4.5 8H8L16 3.5V20.5L8 16H4.5A1.5 1.5 0 0 1 3 14.5Z" },
    { d: "M8 16L9.5 21" },
    { d: "M20.096 9.132C21.301 10.854 21.301 13.146 20.096 14.868", motion: { fx: "there", x: 1 } },
  ],
});

/** The plus turns into place beside the bubble. */
export const MessagePlusIcon = /*#__PURE__*/ createIcon({
  name: "message-plus",
  motion: "nudge",
  parts: [
    { d: "M13.06 17H11L6 21V17C5.204 17 4.441 16.684 3.879 16.121C3.316 15.559 3 14.796 3 14V7C3 6.204 3.316 5.441 3.879 4.879C4.441 4.316 5.204 4 6 4H18C18.796 4 19.559 4.316 20.121 4.879C20.684 5.441 21 6.204 21 7V13.95" },
    { d: "M8 10.5L8.01 10.5" },
    { d: "M12 10.5L12.01 10.5" },
    { d: "M16 10.5L16.01 10.5" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The bubble behind lifts a step and settles. */
export const MessagesIcon = /*#__PURE__*/ createIcon({
  name: "messages",
  motion: "nudge",
  parts: [
    { d: "M5 8H13A2 2 0 0 1 15 10V15A2 2 0 0 1 13 17H8L5 19.5V17A2 2 0 0 1 3 15V10A2 2 0 0 1 5 8Z" },
    { d: "M8 8V6A2 2 0 0 1 10 4H19A2 2 0 0 1 21 6V11A2 2 0 0 1 19 13H18V15.5L15 13", motion: { fx: "there", y: -0.75 } },
  ],
});

/** The slash writes on across the handset. */
export const PhoneOffIcon = /*#__PURE__*/ createIcon({
  name: "phone-off",
  motion: "draw",
  parts: [
    { d: "M6.885 4H8.5L9.308 6.423" },
    { d: "M9.343 12.228C10.036 13.142 10.858 13.964 11.772 14.657" },
    { d: "M17.577 14.692L20 15.5V17.115" },
    { d: "M18.112 20.997C18.075 20.999 18.037 21 18 21C10 20.5 3.5 14 3 6C3 5.963 3.001 5.925 3.003 5.888" },
    { d: "M13.695 7.061C15.351 7.353 16.647 8.649 16.939 10.305" },
    { d: "M14.389 3.122C17.701 3.706 20.294 6.299 20.878 9.611" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The arrow leans back a step and returns. */
export const ReplyIcon = /*#__PURE__*/ createIcon({
  name: "reply",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M9 5L4 10L9 15" },
    { d: "M4 10H14A6 6 0 0 1 20 16V19" },
  ],
});

/** Every glyph of the family, by name. */
export const communicationIcons = {
  message: MessageIcon,
  mail: MailIcon,
  "mail-open": MailOpenIcon,
  phone: PhoneIcon,
  voice: VoiceIcon,
  "mote-cluster": MoteClusterIcon,
  reasoning: ReasoningIcon,
  translate: TranslateIcon,
  "at-sign": AtSignIcon,
  inbox: InboxIcon,
  "mail-plus": MailPlusIcon,
  megaphone: MegaphoneIcon,
  "message-plus": MessagePlusIcon,
  messages: MessagesIcon,
  "phone-off": PhoneOffIcon,
  reply: ReplyIcon,
} as const;
