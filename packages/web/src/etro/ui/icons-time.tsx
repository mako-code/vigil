"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the time family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The bells rock once on its crown. */
export const AlarmIcon = /*#__PURE__*/ createIcon({
  name: "alarm",
  motion: "nudge",
  parts: [
    { d: "M12 5.5C16.142 5.5 19.5 8.858 19.5 13C19.5 17.142 16.142 20.5 12 20.5C7.858 20.5 4.5 17.142 4.5 13C4.5 8.858 7.858 5.5 12 5.5" },
    { d: "M12 13L12 9" },
    { d: "M12 13L14.5 15" },
    { d: "M3 6.5L6.5 3", motion: { fx: "there", rotate: -12, origin: [4.75, 4.75] } },
    { d: "M21 6.5L17.5 3", motion: { fx: "there", rotate: 12, origin: [19.25, 4.75] } },
    { d: "M6.7 18.3L5 20.5" },
    { d: "M17.3 18.3L19 20.5" },
  ],
});

/** The days write on across the month. */
export const CalendarDaysIcon = /*#__PURE__*/ createIcon({
  name: "calendar-days",
  motion: "draw",
  parts: [
    { d: "M8 2V5" },
    { d: "M16 2V5" },
    { d: "M5 3L19 3A2 2 0 0 1 21 5L21 19A2 2 0 0 1 19 21L5 21A2 2 0 0 1 3 19L3 5A2 2 0 0 1 5 3Z" },
    { d: "M3 9H21" },
    { d: "M7.5 13L7.51 13", motion: { fx: "draw", order: 0 } },
    { d: "M12 13L12.01 13", motion: { fx: "draw", order: 1 } },
    { d: "M16.5 13L16.51 13", motion: { fx: "draw", order: 2 } },
    { d: "M7.5 17L7.51 17", motion: { fx: "draw", order: 3 } },
    { d: "M12 17L12.01 17", motion: { fx: "draw", order: 4 } },
    { d: "M16.5 17L16.51 17", motion: { fx: "draw", order: 5 } },
  ],
});

/** The range writes on across the days. */
export const CalendarRangeIcon = /*#__PURE__*/ createIcon({
  name: "calendar-range",
  motion: "draw",
  parts: [
    { d: "M8 2V5" },
    { d: "M16 2V5" },
    { d: "M5 3L19 3A2 2 0 0 1 21 5L21 19A2 2 0 0 1 19 21L5 21A2 2 0 0 1 3 19L3 5A2 2 0 0 1 5 3Z" },
    { d: "M3 9H21" },
    { d: "M8 12.5L16 12.5A2 2 0 0 1 18 14.5L18 14.5A2 2 0 0 1 16 16.5L8 16.5A2 2 0 0 1 6 14.5L6 14.5A2 2 0 0 1 8 12.5Z", motion: { fx: "draw" } },
  ],
});

/** The clock's hand sweeps once round. */
export const CalendarClockIcon = /*#__PURE__*/ createIcon({
  name: "calendar-clock",
  motion: "turn",
  parts: [
    { d: "M8 2V5" },
    { d: "M16 2V5" },
    { d: "M21 10V5A2 2 0 0 0 19 3H5A2 2 0 0 0 3 5V19A2 2 0 0 0 5 21H11" },
    { d: "M3 9L13 9" },
    { d: "M17 12C19.761 12 22 14.239 22 17C22 19.761 19.761 22 17 22C14.239 22 12 19.761 12 17C12 14.239 14.239 12 17 12" },
    { d: "M17 17L17 14.5", motion: { fx: "arrive", rotate: -360 } },
    { d: "M17 17L18.5 18" },
  ],
});

/** The plus turns into place beside the calendar. */
export const CalendarPlusIcon = /*#__PURE__*/ createIcon({
  name: "calendar-plus",
  motion: "nudge",
  parts: [
    { d: "M8 2V5" },
    { d: "M16 2V5" },
    { d: "M13.95 21H5C4.47 21 3.961 20.789 3.586 20.414C3.211 20.039 3 19.53 3 19V5C3 4.47 3.211 3.961 3.586 3.586C3.961 3.211 4.47 3 5 3H19C19.53 3 20.039 3.211 20.414 3.586C20.789 3.961 21 4.47 21 5V13.95" },
    { d: "M3 9H21" },
    { d: "M8 13.5C8.552 13.5 9 13.948 9 14.5C9 15.052 8.552 15.5 8 15.5C7.448 15.5 7 15.052 7 14.5C7 13.948 7.448 13.5 8 13.5" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** The check writes on beside the calendar. */
export const CalendarCheckIcon = /*#__PURE__*/ createIcon({
  name: "calendar-check",
  motion: "nudge",
  parts: [
    { d: "M8 2V5" },
    { d: "M16 2V5" },
    { d: "M13.343 21H5C4.47 21 3.961 20.789 3.586 20.414C3.211 20.039 3 19.53 3 19V5C3 4.47 3.211 3.961 3.586 3.586C3.961 3.211 4.47 3 5 3H19C19.53 3 20.039 3.211 20.414 3.586C20.789 3.961 21 4.47 21 5V13.343" },
    { d: "M3 9H21" },
    { d: "M8 13.5C8.552 13.5 9 13.948 9 14.5C9 15.052 8.552 15.5 8 15.5C7.448 15.5 7 15.052 7 14.5C7 13.948 7.448 13.5 8 13.5" },
    { d: "M15 18.25L17 20.25L21 16.25", motion: { fx: "draw" } },
  ],
});

/** The plus turns into place beside the clock. */
export const ClockPlusIcon = /*#__PURE__*/ createIcon({
  name: "clock-plus",
  motion: "nudge",
  parts: [
    { d: "M14.548 21.673C13.735 21.886 12.881 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2C17.523 2 22 6.477 22 12C22 12.881 21.886 13.735 21.673 14.548" },
    { d: "M12 12V6" },
    { d: "M12 12L15.384 13.692" },
    { d: "M18 15V21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
    { d: "M15 18H21", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 18] } },
  ],
});

/** Every glyph of the family, by name. */
export const timeIcons = {
  alarm: AlarmIcon,
  "calendar-days": CalendarDaysIcon,
  "calendar-range": CalendarRangeIcon,
  "calendar-clock": CalendarClockIcon,
  "calendar-plus": CalendarPlusIcon,
  "calendar-check": CalendarCheckIcon,
  "clock-plus": ClockPlusIcon,
} as const;
