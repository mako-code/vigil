"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the commerce family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The card slides a step out of its slot and back. */
export const CardIcon = /*#__PURE__*/ createIcon({
  name: "card",
  motion: "nudge",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 16A3 3 0 0 1 19 19L5 19A3 3 0 0 1 2 16L2 8A3 3 0 0 1 5 5Z", motion: { fx: "there", x: 1 } },
    { d: "M2 9.5L22 9.5", motion: { fx: "there", x: 1 } },
    { d: "M6 12.5L8 12.5A1 1 0 0 1 9 13.5L9 14.5A1 1 0 0 1 8 15.5L6 15.5A1 1 0 0 1 5 14.5L5 13.5A1 1 0 0 1 6 12.5Z", motion: { fx: "there", x: 1 } },
  ],
});

/** The note behind slides a step and settles. */
export const CashIcon = /*#__PURE__*/ createIcon({
  name: "cash",
  motion: "nudge",
  parts: [
    { d: "M4 8L17 8A2 2 0 0 1 19 10L19 17A2 2 0 0 1 17 19L4 19A2 2 0 0 1 2 17L2 10A2 2 0 0 1 4 8Z" },
    { d: "M10.5 11C11.881 11 13 12.119 13 13.5C13 14.881 11.881 16 10.5 16C9.119 16 8 14.881 8 13.5C8 12.119 9.119 11 10.5 11" },
    { d: "M5 8V6A2 2 0 0 1 7 4H20A2 2 0 0 1 22 6V14A2 2 0 0 1 20 16H19", motion: { fx: "there", x: 0.75, y: -0.75 } },
  ],
});

/** The clasp opens a step and closes. */
export const WalletIcon = /*#__PURE__*/ createIcon({
  name: "wallet",
  motion: "nudge",
  parts: [
    { d: "M5 5L19 5A3 3 0 0 1 22 8L22 17A3 3 0 0 1 19 20L5 20A3 3 0 0 1 2 17L2 8A3 3 0 0 1 5 5Z" },
    { d: "M22 10H17A2.5 2.5 0 0 0 17 15H22", motion: { fx: "there", x: 0.75 } },
    { d: "M17 12.5L17.01 12.5", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The lines print on down the slip. */
export const ReceiptIcon = /*#__PURE__*/ createIcon({
  name: "receipt",
  motion: "draw",
  parts: [
    { d: "M7 3H17A2 2 0 0 1 19 5V21L16.67 19L14.33 21L12 19L9.67 21L7.33 19L5 21V5A2 2 0 0 1 7 3Z" },
    { d: "M8.5 7.5L15.5 7.5", motion: { fx: "draw", order: 0 } },
    { d: "M8.5 11L15.5 11", motion: { fx: "draw", order: 1 } },
    { d: "M8.5 14.5L12.5 14.5", motion: { fx: "draw", order: 2 } },
  ],
});

/** The parcel lifts by its tape while it is held on. */
export const PackageIcon = /*#__PURE__*/ createIcon({
  name: "package",
  motion: "lift",
  parts: [
    { d: "M12 3L20 7V16.5L12 20.5L4 16.5V7Z", motion: { fx: "hold", y: -1 } },
    { d: "M4 7L12 11L20 7", motion: { fx: "hold", y: -1 } },
    { d: "M12 11L12 20.5", motion: { fx: "hold", y: -1 } },
    { d: "M8 5L16 9", motion: { fx: "hold", y: -1 } },
  ],
});

/** The box lifts while it is held on. */
export const BoxIcon = /*#__PURE__*/ createIcon({
  name: "box",
  motion: "lift",
  parts: [
    { d: "M12 3L20 7V16.5L12 20.5L4 16.5V7Z", motion: { fx: "hold", y: -1 } },
    { d: "M4 7L12 11L20 7", motion: { fx: "hold", y: -1 } },
    { d: "M12 11L12 20.5", motion: { fx: "hold", y: -1 } },
  ],
});

/** The top box lifts a step and settles. */
export const InventoryIcon = /*#__PURE__*/ createIcon({
  name: "inventory",
  motion: "nudge",
  parts: [
    { d: "M5 13L9 13A2 2 0 0 1 11 15L11 19A2 2 0 0 1 9 21L5 21A2 2 0 0 1 3 19L3 15A2 2 0 0 1 5 13Z" },
    { d: "M15 13L19 13A2 2 0 0 1 21 15L21 19A2 2 0 0 1 19 21L15 21A2 2 0 0 1 13 19L13 15A2 2 0 0 1 15 13Z" },
    { d: "M10 3L14 3A2 2 0 0 1 16 5L16 9A2 2 0 0 1 14 11L10 11A2 2 0 0 1 8 9L8 5A2 2 0 0 1 10 3Z", motion: { fx: "there", y: -1 } },
  ],
});

/** Every glyph of the family, by name. */
export const commerceIcons = {
  card: CardIcon,
  cash: CashIcon,
  wallet: WalletIcon,
  receipt: ReceiptIcon,
  package: PackageIcon,
  box: BoxIcon,
  inventory: InventoryIcon,
} as const;
