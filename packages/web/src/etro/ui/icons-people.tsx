"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the people family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The person behind steps up beside the first and settles. */
export const UsersIcon = /*#__PURE__*/ createIcon({
  name: "users",
  motion: "nudge",
  parts: [
    { d: "M2.5 21A6.5 6.5 0 0 1 15.5 21", solid: true },
    { d: "M9 4.5C10.933 4.5 12.5 6.067 12.5 8C12.5 9.933 10.933 11.5 9 11.5C7.067 11.5 5.5 9.933 5.5 8C5.5 6.067 7.067 4.5 9 4.5" },
    { d: "M15.5 5A3 3 0 0 1 15.5 11", motion: { fx: "there", x: 0.75 } },
    { d: "M17.5 15.5A5.5 5.5 0 0 1 21.5 21", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The check writes on beside the person. */
export const UserCheckIcon = /*#__PURE__*/ createIcon({
  name: "user-check",
  motion: "nudge",
  parts: [
    { d: "M4.5 21C4.5 16.858 7.858 13.5 12 13.5C12.808 13.5 13.585 13.628 14.314 13.864" },
    { d: "M12 3.5C14.209 3.5 16 5.291 16 7.5C16 9.709 14.209 11.5 12 11.5C9.791 11.5 8 9.709 8 7.5C8 5.291 9.791 3.5 12 3.5" },
    { d: "M15 18.25L17 20.25L21 16.25", motion: { fx: "draw" } },
  ],
});

/** The minus slides into place beside the person. */
export const UserMinusIcon = /*#__PURE__*/ createIcon({
  name: "user-minus",
  motion: "nudge",
  parts: [
    { d: "M4.5 21C4.5 16.858 7.858 13.5 12 13.5C13.011 13.5 13.974 13.7 14.854 14.062" },
    { d: "M12 3.5C14.209 3.5 16 5.291 16 7.5C16 9.709 14.209 11.5 12 11.5C9.791 11.5 8 9.709 8 7.5C8 5.291 9.791 3.5 12 3.5" },
    { d: "M15 18H21", motion: { fx: "draw" } },
  ],
});

/** The head lifts in its ring while it is held on. */
export const UserCircleIcon = /*#__PURE__*/ createIcon({
  name: "user-circle",
  motion: "lift",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", solid: false },
    { d: "M5.73 19.79A6.5 6.5 0 0 1 18.27 19.79" },
    { d: "M12 6C13.933 6 15.5 7.567 15.5 9.5C15.5 11.433 13.933 13 12 13C10.067 13 8.5 11.433 8.5 9.5C8.5 7.567 10.067 6 12 6", motion: { fx: "hold", y: -1 } },
  ],
});

/** The details write on beside the photo. */
export const IdCardIcon = /*#__PURE__*/ createIcon({
  name: "id-card",
  motion: "draw",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z" },
    { d: "M8 7.5C9.105 7.5 10 8.395 10 9.5C10 10.605 9.105 11.5 8 11.5C6.895 11.5 6 10.605 6 9.5C6 8.395 6.895 7.5 8 7.5" },
    { d: "M5 16.5A3 3 0 0 1 11 16.5" },
    { d: "M14 10L18 10", motion: { fx: "draw", order: 0 } },
    { d: "M14 14L18 14", motion: { fx: "draw", order: 1 } },
  ],
});

/** The cross turns into place beside the person. */
export const UserXIcon = /*#__PURE__*/ createIcon({
  name: "user-x",
  motion: "turn",
  parts: [
    { d: "M4.5 21C4.5 16.858 7.858 13.5 12 13.5C12.937 13.5 13.834 13.672 14.66 13.986" },
    { d: "M12 3.5C14.209 3.5 16 5.291 16 7.5C16 9.709 14.209 11.5 12 11.5C9.791 11.5 8 9.709 8 7.5C8 5.291 9.791 3.5 12 3.5" },
    { d: "M15.75 15.75L20.25 20.25", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M20.25 15.75L15.75 20.25", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** Every glyph of the family, by name. */
export const peopleIcons = {
  users: UsersIcon,
  "user-check": UserCheckIcon,
  "user-minus": UserMinusIcon,
  "user-circle": UserCircleIcon,
  "id-card": IdCardIcon,
  "user-x": UserXIcon,
} as const;
