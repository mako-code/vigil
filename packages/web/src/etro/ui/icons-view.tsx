"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the view family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: filter, filter-clear. */
export const filter = /*#__PURE__*/ defineForms("filter", {
  filter: ["M20.045 6.092L14 13V19L10 21V13L3 5H21L20.045 6.092", mote(18, 6), mote(18, 6)],
  "filter-clear": ["M15.93 10.794L14 13V19L10 21V13L3 5H12.875", "M15.75 3.75L20.25 8.25", "M20.25 3.75L15.75 8.25"],
});

/** One icon in 2 states: asc (sort-asc), desc (sort-desc). */
export const sort = /*#__PURE__*/ defineForms("sort", {
  asc: ["M3.5 7.5L7 4L10.5 7.5", "M7 4V20", "M13 8H16", "M13 12H18.5", "M13 16H21"],
  desc: ["M3.5 16.5L7 20L10.5 16.5", "M7 4V20", "M13 8H21", "M13 12H18.5", "M13 16H16"],
});

/** One icon in 2 states: grid, list. */
export const layout = /*#__PURE__*/ defineForms("layout", {
  grid: ["M4 3L9 3A1 1 0 0 1 10 4L10 9A1 1 0 0 1 9 10L4 10A1 1 0 0 1 3 9L3 4A1 1 0 0 1 4 3Z", "M15 3L20 3A1 1 0 0 1 21 4L21 9A1 1 0 0 1 20 10L15 10A1 1 0 0 1 14 9L14 4A1 1 0 0 1 15 3Z", "M4 14L9 14A1 1 0 0 1 10 15L10 20A1 1 0 0 1 9 21L4 21A1 1 0 0 1 3 20L3 15A1 1 0 0 1 4 14Z", "M15 14L20 14A1 1 0 0 1 21 15L21 20A1 1 0 0 1 20 21L15 21A1 1 0 0 1 14 20L14 15A1 1 0 0 1 15 14Z", mote(6.5, 12), mote(17.5, 12)],
  list: ["M4 6L4.01 6A0 0 0 0 1 4.01 6L4.01 6A0 0 0 0 1 4.01 6L4 6A0 0 0 0 1 4 6L4 6A0 0 0 0 1 4 6Z", "M9 6L20 6A0 0 0 0 1 20 6L20 6A0 0 0 0 1 20 6L9 6A0 0 0 0 1 9 6L9 6A0 0 0 0 1 9 6Z", "M4 18L4.01 18A0 0 0 0 1 4.01 18L4.01 18A0 0 0 0 1 4.01 18L4 18A0 0 0 0 1 4 18L4 18A0 0 0 0 1 4 18Z", "M9 18L20 18A0 0 0 0 1 20 18L20 18A0 0 0 0 1 20 18L9 18A0 0 0 0 1 9 18L9 18A0 0 0 0 1 9 18Z", "M4 12L4.01 12A0 0 0 0 1 4.01 12L4.01 12A0 0 0 0 1 4.01 12L4 12A0 0 0 0 1 4 12L4 12A0 0 0 0 1 4 12Z", "M9 12L20 12A0 0 0 0 1 20 12L20 12A0 0 0 0 1 20 12L9 12A0 0 0 0 1 9 12L9 12A0 0 0 0 1 9 12Z"],
});

// ---------------------------------------------------------------- glyphs

/** The funnel dips and returns. */
export const FilterIcon = /*#__PURE__*/ createIcon({
  name: "filter",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M3 5H21L14 13V19L10 21V13Z", solid: false },
  ],
});

/** The cross turns into place over the funnel. */
export const FilterClearIcon = /*#__PURE__*/ createIcon({
  name: "filter-clear",
  motion: "turn",
  parts: [
    { d: "M15.93 10.794L14 13V19L10 21V13L3 5H12.875" },
    { d: "M15.75 3.75L20.25 8.25", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 6] } },
    { d: "M20.25 3.75L15.75 8.25", motion: { fx: "arrive", rotate: -90, opacity: 0, origin: [18, 6] } },
  ],
});

/** The arrow leans up. The bars stay. */
export const SortAscIcon = /*#__PURE__*/ createIcon({
  name: "sort-asc",
  motion: "nudge",
  parts: [
    { d: "M3.5 7.5L7 4L10.5 7.5", motion: { fx: "there", y: -1.5 } },
    { d: "M7 4V20", motion: { fx: "there", y: -1.5 } },
    { d: "M13 8H16" },
    { d: "M13 12H18.5" },
    { d: "M13 16H21" },
  ],
});

/** The arrow leans down. The bars stay. */
export const SortDescIcon = /*#__PURE__*/ createIcon({
  name: "sort-desc",
  motion: "nudge",
  parts: [
    { d: "M3.5 16.5L7 20L10.5 16.5", motion: { fx: "there", y: 1.5 } },
    { d: "M7 4V20", motion: { fx: "there", y: 1.5 } },
    { d: "M13 8H21" },
    { d: "M13 12H18.5" },
    { d: "M13 16H16" },
  ],
});

/** The cells ease apart from the centre, one after another. */
export const GridIcon = /*#__PURE__*/ createIcon({
  name: "grid",
  motion: "nudge",
  parts: [
    { d: "M4 3L9 3A1 1 0 0 1 10 4L10 9A1 1 0 0 1 9 10L4 10A1 1 0 0 1 3 9L3 4A1 1 0 0 1 4 3Z", motion: { fx: "there", x: -0.75, y: -0.75, order: 0 } },
    { d: "M15 3L20 3A1 1 0 0 1 21 4L21 9A1 1 0 0 1 20 10L15 10A1 1 0 0 1 14 9L14 4A1 1 0 0 1 15 3Z", motion: { fx: "there", x: 0.75, y: -0.75, order: 1 } },
    { d: "M15 14L20 14A1 1 0 0 1 21 15L21 20A1 1 0 0 1 20 21L15 21A1 1 0 0 1 14 20L14 15A1 1 0 0 1 15 14Z", motion: { fx: "there", x: 0.75, y: 0.75, order: 2 } },
    { d: "M4 14L9 14A1 1 0 0 1 10 15L10 20A1 1 0 0 1 9 21L4 21A1 1 0 0 1 3 20L3 15A1 1 0 0 1 4 14Z", motion: { fx: "there", x: -0.75, y: 0.75, order: 3 } },
  ],
});

/** The rows write on from their bullets, top to bottom. */
export const ListIcon = /*#__PURE__*/ createIcon({
  name: "list",
  motion: "draw",
  parts: [
    { d: "M4 6L4.01 6" },
    { d: "M4 12L4.01 12" },
    { d: "M4 18L4.01 18" },
    { d: "M9 6H20", motion: { fx: "draw", order: 0 } },
    { d: "M9 12H20", motion: { fx: "draw", order: 1 } },
    { d: "M9 18H20", motion: { fx: "draw", order: 2 } },
  ],
});

/** The outer columns ease apart and close. */
export const ColumnsIcon = /*#__PURE__*/ createIcon({
  name: "columns",
  motion: "nudge",
  parts: [
    { d: "M4 3L6 3A1 1 0 0 1 7 4L7 20A1 1 0 0 1 6 21L4 21A1 1 0 0 1 3 20L3 4A1 1 0 0 1 4 3Z", motion: { fx: "there", x: -0.75 } },
    { d: "M11 3L13 3A1 1 0 0 1 14 4L14 20A1 1 0 0 1 13 21L11 21A1 1 0 0 1 10 20L10 4A1 1 0 0 1 11 3Z" },
    { d: "M18 3L20 3A1 1 0 0 1 21 4L21 20A1 1 0 0 1 20 21L18 21A1 1 0 0 1 17 20L17 4A1 1 0 0 1 18 3Z", motion: { fx: "there", x: 0.75 } },
  ],
});

/** The two objects close in a step and part. */
export const GroupIcon = /*#__PURE__*/ createIcon({
  name: "group",
  motion: "nudge",
  parts: [
    { d: "M3 8V6A3 3 0 0 1 6 3H8" },
    { d: "M16 3H18A3 3 0 0 1 21 6V8" },
    { d: "M21 16V18A3 3 0 0 1 18 21H16" },
    { d: "M8 21H6A3 3 0 0 1 3 18V16" },
    { d: "M7.5 6.5L11.5 6.5A1 1 0 0 1 12.5 7.5L12.5 11.5A1 1 0 0 1 11.5 12.5L7.5 12.5A1 1 0 0 1 6.5 11.5L6.5 7.5A1 1 0 0 1 7.5 6.5Z", motion: { fx: "there", x: 0.5, y: 0.5 } },
    { d: "M12.5 11.5L16.5 11.5A1 1 0 0 1 17.5 12.5L17.5 16.5A1 1 0 0 1 16.5 17.5L12.5 17.5A1 1 0 0 1 11.5 16.5L11.5 12.5A1 1 0 0 1 12.5 11.5Z", motion: { fx: "there", x: -0.5, y: -0.5 } },
  ],
});

/** The middle column takes a step down and returns. */
export const KanbanIcon = /*#__PURE__*/ createIcon({
  name: "kanban",
  motion: "nudge",
  parts: [
    { d: "M4 3L6 3A1 1 0 0 1 7 4L7 18A1 1 0 0 1 6 19L4 19A1 1 0 0 1 3 18L3 4A1 1 0 0 1 4 3Z" },
    { d: "M11 3L13 3A1 1 0 0 1 14 4L14 12A1 1 0 0 1 13 13L11 13A1 1 0 0 1 10 12L10 4A1 1 0 0 1 11 3Z", motion: { fx: "there", y: 1 } },
    { d: "M18 3L20 3A1 1 0 0 1 21 4L21 15A1 1 0 0 1 20 16L18 16A1 1 0 0 1 17 15L17 4A1 1 0 0 1 18 3Z" },
  ],
});

/** The lines write on, each narrower than the last. */
export const ListFilterIcon = /*#__PURE__*/ createIcon({
  name: "list-filter",
  motion: "draw",
  parts: [
    { d: "M3 6L21 6", motion: { fx: "draw", order: 0 } },
    { d: "M6 12L18 12", motion: { fx: "draw", order: 1 } },
    { d: "M9 18L15 18", motion: { fx: "draw", order: 2 } },
  ],
});

/** The branches write on to their items. */
export const ListTreeIcon = /*#__PURE__*/ createIcon({
  name: "list-tree",
  motion: "draw",
  parts: [
    { d: "M3 5L14 5" },
    { d: "M6 5L6 19" },
    { d: "M6 12L9.5 12", motion: { fx: "draw", order: 0 } },
    { d: "M12 12L21 12" },
    { d: "M6 19L9.5 19", motion: { fx: "draw", order: 1 } },
    { d: "M12 19L21 19" },
  ],
});

/** The outer rows ease apart and close. */
export const RowsIcon = /*#__PURE__*/ createIcon({
  name: "rows",
  motion: "nudge",
  parts: [
    { d: "M21 4V6A1 1 0 0 1 20 7H4A1 1 0 0 1 3 6V4A1 1 0 0 1 4 3H20A1 1 0 0 1 21 4Z", motion: { fx: "there", y: -0.75 } },
    { d: "M21 11V13A1 1 0 0 1 20 14H4A1 1 0 0 1 3 13V11A1 1 0 0 1 4 10H20A1 1 0 0 1 21 11Z" },
    { d: "M21 18V20A1 1 0 0 1 20 21H4A1 1 0 0 1 3 20V18A1 1 0 0 1 4 17H20A1 1 0 0 1 21 18Z", motion: { fx: "there", y: 0.75 } },
  ],
});

/** The rules write on across the table. */
export const TableIcon = /*#__PURE__*/ createIcon({
  name: "table",
  motion: "draw",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M3 9L21 9", motion: { fx: "draw", order: 0 } },
    { d: "M3 15L21 15", motion: { fx: "draw", order: 1 } },
    { d: "M9.5 3L9.5 21", motion: { fx: "draw", order: 2 } },
  ],
});

/** The frame grows to its corners and settles. */
export const ZoomFitIcon = /*#__PURE__*/ createIcon({
  name: "zoom-fit",
  motion: "nudge",
  parts: [
    { d: "M3 8V6A3 3 0 0 1 6 3H8" },
    { d: "M16 3H18A3 3 0 0 1 21 6V8" },
    { d: "M21 16V18A3 3 0 0 1 18 21H16" },
    { d: "M8 21H6A3 3 0 0 1 3 18V16" },
    { d: "M10 8L14 8A2 2 0 0 1 16 10L16 14A2 2 0 0 1 14 16L10 16A2 2 0 0 1 8 14L8 10A2 2 0 0 1 10 8Z", motion: { fx: "there", scale: 1.2 } },
  ],
});

/** Every glyph of the family, by name. */
export const viewIcons = {
  filter: FilterIcon,
  "filter-clear": FilterClearIcon,
  "sort-asc": SortAscIcon,
  "sort-desc": SortDescIcon,
  grid: GridIcon,
  list: ListIcon,
  columns: ColumnsIcon,
  group: GroupIcon,
  kanban: KanbanIcon,
  "list-filter": ListFilterIcon,
  "list-tree": ListTreeIcon,
  rows: RowsIcon,
  table: TableIcon,
  "zoom-fit": ZoomFitIcon,
} as const;
