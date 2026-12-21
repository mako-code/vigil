"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the security family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: shield, shield-off. */
export const shield = /*#__PURE__*/ defineForms("shield", {
  shield: ["M17.437 17.376C16.124 19.001 14.25 20.25 12 21C7.5 19.5 4.5 16 4.5 11.5V6L5.122 5.751", "M5.122 5.751L12 3L19.5 6V11.5C19.5 13.75 18.75 15.751 17.437 17.376", mote(3, 3)],
  "shield-off": ["M15.967 18.852C14.851 19.768 13.51 20.497 12 21C7.5 19.5 4.5 16 4.5 11.5V7.385", "M7.632 4.747L12 3L19.5 6V11.5C19.5 13.011 19.162 14.409 18.542 15.657", "M3 3L21 21"],
});

// ---------------------------------------------------------------- glyphs

/** The shield lifts while it is held on. */
export const ShieldIcon = /*#__PURE__*/ createIcon({
  name: "shield",
  motion: "lift",
  parts: [
    { d: "M12 3L19.5 6V11.5C19.5 16 16.5 19.5 12 21C7.5 19.5 4.5 16 4.5 11.5V6Z", motion: { fx: "hold", y: -1 } },
  ],
});

/** The alert rises beside the shield. */
export const ShieldAlertIcon = /*#__PURE__*/ createIcon({
  name: "shield-alert",
  motion: "nudge",
  parts: [
    { d: "M13.554 20.375C13.06 20.611 12.541 20.82 12 21C7.5 19.5 4.5 16 4.5 11.5V6L12 3L19.5 6V11.5C19.5 12.065 19.453 12.615 19.361 13.147" },
    { d: "M18 15V18.5", motion: { fx: "draw" } },
    { d: "M18 21L18.01 21", motion: { fx: "arrive", opacity: 0, order: 3 } },
  ],
});

/** The slash writes on across the shield. */
export const ShieldOffIcon = /*#__PURE__*/ createIcon({
  name: "shield-off",
  motion: "draw",
  parts: [
    { d: "M15.967 18.852C14.851 19.768 13.51 20.497 12 21C7.5 19.5 4.5 16 4.5 11.5V7.385" },
    { d: "M7.632 4.747L12 3L19.5 6V11.5C19.5 13.011 19.162 14.409 18.542 15.657" },
    { d: "M3 3L21 21", motion: { fx: "draw" } },
  ],
});

/** The key turns a step in its lock and back. */
export const KeyRoundIcon = /*#__PURE__*/ createIcon({
  name: "key-round",
  motion: "nudge",
  parts: [
    { d: "M8 11.5C10.485 11.5 12.5 13.515 12.5 16C12.5 18.485 10.485 20.5 8 20.5C5.515 20.5 3.5 18.485 3.5 16C3.5 13.515 5.515 11.5 8 11.5", motion: { fx: "there", rotate: 15, origin: [8, 16] } },
    { d: "M6.5 17.5L6.51 17.5", motion: { fx: "there", rotate: 15, origin: [8, 16] } },
    { d: "M11.18 12.82L20 4", motion: { fx: "there", rotate: 15, origin: [8, 16] } },
    { d: "M17 7L18.77 8.77", motion: { fx: "there", rotate: 15, origin: [8, 16] } },
    { d: "M14.5 9.5L15.91 10.91", motion: { fx: "there", rotate: 15, origin: [8, 16] } },
  ],
});

/** The ridges write on from the outside in. */
export const FingerprintIcon = /*#__PURE__*/ createIcon({
  name: "fingerprint",
  motion: "draw",
  parts: [
    { d: "M4 15V12A8 8 0 0 1 20 12V13", motion: { fx: "draw", order: 0 } },
    { d: "M7.5 19V12A4.5 4.5 0 0 1 16.5 12V17", motion: { fx: "draw", order: 1 } },
    { d: "M10 21.5V12A2 2 0 0 1 14 12V19.5", motion: { fx: "draw", order: 2 } },
  ],
});

/** The dial turns a step and back. */
export const VaultIcon = /*#__PURE__*/ createIcon({
  name: "vault",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M12 7C14.761 7 17 9.239 17 12C17 14.761 14.761 17 12 17C9.239 17 7 14.761 7 12C7 9.239 9.239 7 12 7", solid: false },
    { d: "M12 12L12 10", motion: { fx: "there", rotate: 30, origin: [12, 12] } },
    { d: "M3 8L5 8" },
    { d: "M3 16L5 16" },
  ],
});

/** The cookie turns a step and settles. */
export const CookiesIcon = /*#__PURE__*/ createIcon({
  name: "cookies",
  motion: "nudge",
  parts: [
    { d: "M12 3A9 9 0 1 0 21 12A9 9 0 0 1 12 3Z", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M8 10L8.01 10", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M9.5 15.5L9.51 15.5", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M15 16L15.01 16", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
    { d: "M12.5 12L12.51 12", motion: { fx: "there", rotate: 12, origin: [12, 12] } },
  ],
});

/** Every glyph of the family, by name. */
export const securityIcons = {
  shield: ShieldIcon,
  "shield-alert": ShieldAlertIcon,
  "shield-off": ShieldOffIcon,
  "key-round": KeyRoundIcon,
  fingerprint: FingerprintIcon,
  vault: VaultIcon,
  cookies: CookiesIcon,
} as const;
