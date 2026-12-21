"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the maps family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: fixed (locate-fixed), searching (locate). */
export const locate = /*#__PURE__*/ defineForms("locate", {
  fixed: ["M12 6C15.314 6 18 8.686 18 12C18 15.314 15.314 18 12 18C8.686 18 6 15.314 6 12C6 8.686 8.686 6 12 6", "M12 2.5L12 6", "M12 18L12 21.5", "M2.5 12L6 12", "M18 12L21.5 12", { d: "M12 10C13.105 10 14 10.895 14 12C14 13.105 13.105 14 12 14C10.895 14 10 13.105 10 12C10 10.895 10.895 10 12 10", fill: true }],
  searching: ["M12 6C15.314 6 18 8.686 18 12C18 15.314 15.314 18 12 18C8.686 18 6 15.314 6 12C6 8.686 8.686 6 12 6", "M12 2.5L12 6", "M12 18L12 21.5", "M2.5 12L6 12", "M18 12L21.5 12", mote(12, 12)],
});

// ---------------------------------------------------------------- glyphs

/** The pin lifts off its point and drops back. */
export const MapPinIcon = /*#__PURE__*/ createIcon({
  name: "map-pin",
  motion: "nudge",
  parts: [
    { d: "M12 21.5L6.31 13.58A7 7 0 1 1 17.69 13.58Z", motion: { fx: "there", y: -1.5 } },
    { d: "M12 7C13.381 7 14.5 8.119 14.5 9.5C14.5 10.881 13.381 12 12 12C10.619 12 9.5 10.881 9.5 9.5C9.5 8.119 10.619 7 12 7", solid: false, motion: { fx: "there", y: -1.5 } },
  ],
});

/** The pointer leans forward along its heading and returns. */
export const NavigationIcon = /*#__PURE__*/ createIcon({
  name: "navigation",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M12 3L19 20L12 16L5 20Z" },
  ],
});

/** The ring closes in on its target and opens. */
export const LocateIcon = /*#__PURE__*/ createIcon({
  name: "locate",
  motion: "nudge",
  parts: [
    { d: "M12 6C15.314 6 18 8.686 18 12C18 15.314 15.314 18 12 18C8.686 18 6 15.314 6 12C6 8.686 8.686 6 12 6", solid: false, motion: { fx: "there", scale: 0.85 } },
    { d: "M12 2.5L12 6" },
    { d: "M12 18L12 21.5" },
    { d: "M2.5 12L6 12" },
    { d: "M18 12L21.5 12" },
  ],
});

/** The ring closes in on the fixed point and opens. */
export const LocateFixedIcon = /*#__PURE__*/ createIcon({
  name: "locate-fixed",
  motion: "nudge",
  parts: [
    { d: "M12 6C15.314 6 18 8.686 18 12C18 15.314 15.314 18 12 18C8.686 18 6 15.314 6 12C6 8.686 8.686 6 12 6", solid: false, motion: { fx: "there", scale: 0.85 } },
    { d: "M12 2.5L12 6" },
    { d: "M12 18L12 21.5" },
    { d: "M2.5 12L6 12" },
    { d: "M18 12L21.5 12" },
    { d: "M12 10C13.105 10 14 10.895 14 12C14 13.105 13.105 14 12 14C10.895 14 10 13.105 10 12C10 10.895 10.895 10 12 10", fill: true, accent: true },
  ],
});

/** The way writes on from the start to the end. */
export const RouteIcon = /*#__PURE__*/ createIcon({
  name: "route",
  motion: "draw",
  parts: [
    { d: "M5 17C6.105 17 7 17.895 7 19C7 20.105 6.105 21 5 21C3.895 21 3 20.105 3 19C3 17.895 3.895 17 5 17" },
    { d: "M7 19H9A3 3 0 0 0 12 16V8A3 3 0 0 1 15 5H17", motion: { fx: "draw" } },
    { d: "M19 3C20.105 3 21 3.895 21 5C21 6.105 20.105 7 19 7C17.895 7 17 6.105 17 5C17 3.895 17.895 3 19 3" },
  ],
});

/** The needle swings off north and settles. */
export const CompassIcon = /*#__PURE__*/ createIcon({
  name: "compass",
  motion: "nudge",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2", solid: false },
    { d: "M12 5L14.5 12L12 19L9.5 12Z", motion: { fx: "there", rotate: 24, origin: [12, 12] } },
    { d: "M12 5L14.5 12H9.5Z", fill: true, motion: { fx: "there", rotate: 24, origin: [12, 12] } },
  ],
});

/** The meridian swings a step east and returns. */
export const GlobeIcon = /*#__PURE__*/ createIcon({
  name: "globe",
  motion: "nudge",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M2 12L22 12" },
    { d: "M12 2A4.5 10 0 0 1 12 22A4.5 10 0 0 1 12 2Z", solid: false, motion: { fx: "there", x: 1.5 } },
  ],
});

/** The top sign leans the way it points and returns. */
export const SignpostIcon = /*#__PURE__*/ createIcon({
  name: "signpost",
  motion: "nudge",
  parts: [
    { d: "M12 3L12 21" },
    { d: "M12 5H18L20 7L18 9H12", motion: { fx: "there", x: 1 } },
    { d: "M12 12H6L4 14L6 16H12" },
  ],
});

/** The truck pulls forward a step and settles. */
export const TruckIcon = /*#__PURE__*/ createIcon({
  name: "truck",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M5 17.5H4A2 2 0 0 1 2 15.5V7A2 2 0 0 1 4 5H12A2 2 0 0 1 14 7V17.5" },
    { d: "M14 9H17L21 13V16A1.5 1.5 0 0 1 19.5 17.5H19" },
    { d: "M9 17.5L15 17.5" },
    { d: "M7 15.5C8.105 15.5 9 16.395 9 17.5C9 18.605 8.105 19.5 7 19.5C5.895 19.5 5 18.605 5 17.5C5 16.395 5.895 15.5 7 15.5" },
    { d: "M17 15.5C18.105 15.5 19 16.395 19 17.5C19 18.605 18.105 19.5 17 19.5C15.895 19.5 15 18.605 15 17.5C15 16.395 15.895 15.5 17 15.5" },
  ],
});

/** The plane climbs a step and settles. */
export const PlaneIcon = /*#__PURE__*/ createIcon({
  name: "plane",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M12 2.5C13 2.5 13.5 3.5 13.5 5V9.5L21 14V16L13.5 13.5V18L16 20V21.5L12 20.5L8 21.5V20L10.5 18V13.5L3 16V14L10.5 9.5V5C10.5 3.5 11 2.5 12 2.5Z" },
  ],
});

/** The perforation writes on down the stub. */
export const TicketIcon = /*#__PURE__*/ createIcon({
  name: "ticket",
  motion: "draw",
  parts: [
    { d: "M2 8A2 2 0 0 1 4 6H20A2 2 0 0 1 22 8V10A2 2 0 0 0 22 14V16A2 2 0 0 1 20 18H4A2 2 0 0 1 2 16V14A2 2 0 0 0 2 10Z" },
    { d: "M15 9L15.01 9", motion: { fx: "draw", order: 0 } },
    { d: "M15 12L15.01 12", motion: { fx: "draw", order: 1 } },
    { d: "M15 15L15.01 15", motion: { fx: "draw", order: 2 } },
  ],
});

/** The case lifts by its handle while it is held on. */
export const SuitcaseIcon = /*#__PURE__*/ createIcon({
  name: "suitcase",
  motion: "lift",
  parts: [
    { d: "M5 7L19 7A3 3 0 0 1 22 10L22 17A3 3 0 0 1 19 20L5 20A3 3 0 0 1 2 17L2 10A3 3 0 0 1 5 7Z" },
    { d: "M8.5 7V5A1.5 1.5 0 0 1 10 3.5H14A1.5 1.5 0 0 1 15.5 5V7", motion: { fx: "hold", y: -1 } },
    { d: "M2 12.5L22 12.5" },
  ],
});

/** Every glyph of the family, by name. */
export const mapsIcons = {
  "map-pin": MapPinIcon,
  navigation: NavigationIcon,
  locate: LocateIcon,
  "locate-fixed": LocateFixedIcon,
  route: RouteIcon,
  compass: CompassIcon,
  globe: GlobeIcon,
  signpost: SignpostIcon,
  truck: TruckIcon,
  plane: PlaneIcon,
  ticket: TicketIcon,
  suitcase: SuitcaseIcon,
} as const;
