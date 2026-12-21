"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the cloud family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The arrow rises into the cloud a step and returns. */
export const CloudUploadIcon = /*#__PURE__*/ createIcon({
  name: "cloud-upload",
  motion: "nudge",
  parts: [
    { d: "M7 19A4.5 4.5 0 0 1 5.5 10.25A6 6 0 1 1 17.48 11.03A4 4 0 0 1 17 19Z" },
    { d: "M12 17L12 11", motion: { fx: "there", y: -1 } },
    { d: "M9.5 13.5L12 11L14.5 13.5", motion: { fx: "there", y: -1 } },
  ],
});

/** The check writes on beside the cloud. */
export const CloudCheckIcon = /*#__PURE__*/ createIcon({
  name: "cloud-check",
  motion: "nudge",
  parts: [
    { d: "M12.551 19H7C4.8 19.01 2.915 17.429 2.544 15.26C2.172 13.092 3.422 10.973 5.5 10.25C5.603 8.661 6.334 7.179 7.53 6.129C8.727 5.078 10.291 4.547 11.88 4.65C13.469 4.753 14.951 5.484 16.001 6.68C17.052 7.877 17.583 9.441 17.48 11.03C18.789 11.191 19.879 11.971 20.483 13.047" },
    { d: "M15 18.25L17 20.25L21 16.25", motion: { fx: "draw" } },
  ],
});

/** The lights blink, one unit after the other. */
export const ServerIcon = /*#__PURE__*/ createIcon({
  name: "server",
  motion: "nudge",
  parts: [
    { d: "M5 3L19 3A2 2 0 0 1 21 5L21 9A2 2 0 0 1 19 11L5 11A2 2 0 0 1 3 9L3 5A2 2 0 0 1 5 3Z" },
    { d: "M7 7L7.01 7", motion: { fx: "there", opacity: 0.2, order: 0 } },
    { d: "M11 7L17 7" },
    { d: "M5 13L19 13A2 2 0 0 1 21 15L21 19A2 2 0 0 1 19 21L5 21A2 2 0 0 1 3 19L3 15A2 2 0 0 1 5 13Z" },
    { d: "M7 17L7.01 17", motion: { fx: "there", opacity: 0.2, order: 1 } },
    { d: "M11 17L17 17" },
  ],
});

/** The container lifts while it is held on, as a crane takes it. */
export const ContainerIcon = /*#__PURE__*/ createIcon({
  name: "container",
  motion: "lift",
  parts: [
    { d: "M4 6L20 6A2 2 0 0 1 22 8L22 16A2 2 0 0 1 20 18L4 18A2 2 0 0 1 2 16L2 8A2 2 0 0 1 4 6Z", motion: { fx: "hold", y: -1 } },
    { d: "M6 9L6 15", motion: { fx: "hold", y: -1 } },
    { d: "M10 9L10 15", motion: { fx: "hold", y: -1 } },
    { d: "M14 9L14 15", motion: { fx: "hold", y: -1 } },
    { d: "M18 9L18 15", motion: { fx: "hold", y: -1 } },
  ],
});

/** The top lifts while it is held on. */
export const DatabaseIcon = /*#__PURE__*/ createIcon({
  name: "database",
  motion: "lift",
  parts: [
    { d: "M4 6A8 3 0 1 1 20 6A8 3 0 1 1 4 6Z", motion: { fx: "hold", y: -1 } },
    { d: "M4 6L4 18" },
    { d: "M20 6L20 18" },
    { d: "M4 12A8 3 0 0 0 20 12" },
    { d: "M4 18A8 3 0 0 0 20 18" },
  ],
});

/** Every glyph of the family, by name. */
export const cloudIcons = {
  "cloud-upload": CloudUploadIcon,
  "cloud-check": CloudCheckIcon,
  server: ServerIcon,
  container: ContainerIcon,
  database: DatabaseIcon,
} as const;
