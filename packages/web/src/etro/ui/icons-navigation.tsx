"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the navigation family. Add the item again to update it.
import { defineForms, mote } from "@/etro/lib/icon-forms";
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- forms that morph

/** One icon in 2 states: menu, close. */
export const menu = /*#__PURE__*/ defineForms("menu", {
  menu: ["M4 6H20", "M4 12H20", "M4 18H20"],
  close: ["M6 6L18 18", mote(12, 12), "M6 18L18 6"],
});

/** One icon in 3 states: plus, minus, close. */
export const plus = /*#__PURE__*/ defineForms("plus", {
  plus: ["M5 12H19", "M12 5V19"],
  minus: ["M5 12H19", mote(12, 12)],
  close: { strokes: ["M3.5147186257614287 12H20.48528137423857", "M12 3.5147186257614287V20.48528137423857"], rotate: 45 },
});

/** One icon in 2 states: search, close. */
export const search = /*#__PURE__*/ defineForms("search", {
  search: ["M11 3C15.418 3 19 6.582 19 11C19 15.418 15.418 19 11 19C6.582 19 3 15.418 3 11C3 6.582 6.582 3 11 3", "M16.66 16.66L21 21"],
  close: ["M16.243 7.757C18.586 5.414 18.586 5.414 16.243 7.757C13.9 10.1 10.1 13.9 7.757 16.243C5.414 18.586 5.414 18.586 7.757 16.243C10.1 13.9 13.9 10.1 16.243 7.757", "M6 6L18 18"],
});

/** One icon in 4 states: down (chevron-down), up (chevron-up), right (chevron-right), left (chevron-left). */
export const chevron = /*#__PURE__*/ defineForms("chevron", {
  down: ["M6 9L12 15L18 9"],
  up: { strokes: ["M6 9L12 15L18 9"], rotate: 180 },
  right: { strokes: ["M6 9L12 15L18 9"], rotate: -90 },
  left: { strokes: ["M6 9L12 15L18 9"], rotate: 90 },
});

/** One icon in 2 states: fold (chevrons-down-up), unfold (chevrons-up-down). */
export const fold = /*#__PURE__*/ defineForms("fold", {
  fold: ["M7 4L12 9L17 4", "M7 20L12 15L17 20"],
  unfold: ["M7 9L12 4L17 9", "M7 15L12 20L17 15"],
});

/** One icon in 2 states: unfold (chevrons-left-right), fold (chevrons-right-left). */
export const foldHorizontal = /*#__PURE__*/ defineForms("fold-horizontal", {
  unfold: ["M15 7L20 12L15 17", "M9 7L4 12L9 17"],
  fold: ["M20 7L15 12L20 17", "M4 7L9 12L4 17"],
});

/** One icon in 2 states: collapse, expand. */
export const expand = /*#__PURE__*/ defineForms("expand", {
  collapse: ["M20 4L13.5 10.5", "M13.5 5V10.5H19", "M4 20L10.5 13.5", "M5 13.5H10.5V19"],
  expand: ["M13.5 10.5L20 4", "M14 4H20V10", "M10.5 13.5L4 20", "M4 14V20H10"],
});

/** One icon in 2 states: exit (fullscreen-exit), enter (fullscreen). */
export const fullscreen = /*#__PURE__*/ defineForms("fullscreen", {
  exit: ["M9 4V7A2 2 0 0 1 7 9H4", "M20 9H17A2 2 0 0 1 15 7V4", "M15 20V17A2 2 0 0 1 17 15H20", "M4 15H7A2 2 0 0 1 9 17V20"],
  enter: ["M4 9V6A2 2 0 0 1 6 4H9", "M15 4H18A2 2 0 0 1 20 6V9", "M20 15V18A2 2 0 0 1 18 20H15", "M9 20H6A2 2 0 0 1 4 18V15"],
});

/** One icon in 2 states: fold (menu-fold), unfold (menu-unfold). */
export const menuFold = /*#__PURE__*/ defineForms("menu-fold", {
  fold: ["M4 6H20", "M4 12H13", "M4 18H20", "M20 9L17 12L20 15"],
  unfold: ["M4 6H20", "M4 12H13", "M4 18H20", "M17 9L20 12L17 15"],
});

/** One icon in 2 states: closed (sidebar-closed), open (sidebar-open). */
export const sidebar = /*#__PURE__*/ defineForms("sidebar", {
  closed: ["M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z", "M9 3V21", "M14 9L17 12L14 15"],
  open: ["M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z", "M9 3V21", "M16 9L13 12L16 15"],
});

/** One icon in 2 states: closed (sidebar-right-closed), open (sidebar-right-open). */
export const sidebarRight = /*#__PURE__*/ defineForms("sidebar-right", {
  closed: ["M18 3H6A3 3 0 0 0 3 6V18A3 3 0 0 0 6 21H18A3 3 0 0 0 21 18V6A3 3 0 0 0 18 3Z", "M15 3V21", "M10 9L7 12L10 15"],
  open: ["M18 3H6A3 3 0 0 0 3 6V18A3 3 0 0 0 6 21H18A3 3 0 0 0 21 18V6A3 3 0 0 0 18 3Z", "M15 3V21", "M8 9L11 12L8 15"],
});

// ---------------------------------------------------------------- glyphs

/** The three lines step right, one after another. */
export const MenuIcon = /*#__PURE__*/ createIcon({
  name: "menu",
  motion: "nudge",
  parts: [
    { d: "M4 6H20", motion: { fx: "there", x: 1.5, order: 0 } },
    { d: "M4 12H20", motion: { fx: "there", x: 1.5, order: 1 } },
    { d: "M4 18H20", motion: { fx: "there", x: 1.5, order: 2 } },
  ],
});

/** The cross turns a quarter. */
export const CloseIcon = /*#__PURE__*/ createIcon({
  name: "close",
  motion: "turn",
  turn: 90,
  parts: [
    { d: "M18 6L6 18" },
    { d: "M6 6L18 18" },
  ],
});

/** The plus turns a quarter. */
export const PlusIcon = /*#__PURE__*/ createIcon({
  name: "plus",
  motion: "turn",
  turn: 90,
  parts: [
    { d: "M5 12H19" },
    { d: "M12 5V19" },
  ],
});

/** The line draws in from both ends and returns. */
export const MinusIcon = /*#__PURE__*/ createIcon({
  name: "minus",
  motion: "nudge",
  parts: [
    { d: "M5 12H19", motion: { fx: "there", scale: [0.72, 1] } },
  ],
});

/** The lens leans toward what it looks for. */
export const SearchIcon = /*#__PURE__*/ createIcon({
  name: "search",
  motion: "nudge",
  nudge: [-0.7, -0.7],
  parts: [
    { d: "M21 21L16.66 16.66" },
    { d: "M11 3C15.418 3 19 6.582 19 11C19 15.418 15.418 19 11 19C6.582 19 3 15.418 3 11C3 6.582 6.582 3 11 3", solid: false },
  ],
});

/** The door writes on under the roof. */
export const HomeIcon = /*#__PURE__*/ createIcon({
  name: "home",
  motion: "draw",
  parts: [
    { d: "M4 10.5L12 3.5L20 10.5V19A2 2 0 0 1 18 21H6A2 2 0 0 1 4 19Z" },
    { d: "M10 21V15A2 2 0 0 1 14 15V21", motion: { fx: "draw" } },
  ],
});

/** The chevron dips and returns. */
export const ChevronDownIcon = /*#__PURE__*/ createIcon({
  name: "chevron-down",
  motion: "nudge",
  nudge: [0, 1],
  parts: [
    { d: "M6 9L12 15L18 9" },
  ],
});

/** The chevron rises and returns. */
export const ChevronUpIcon = /*#__PURE__*/ createIcon({
  name: "chevron-up",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M18 15L12 9L6 15" },
  ],
});

/** The chevron leans right and returns. */
export const ChevronRightIcon = /*#__PURE__*/ createIcon({
  name: "chevron-right",
  motion: "nudge",
  nudge: [1, 0],
  parts: [
    { d: "M9 18L15 12L9 6" },
  ],
});

/** The chevron leans left and returns. */
export const ChevronLeftIcon = /*#__PURE__*/ createIcon({
  name: "chevron-left",
  motion: "nudge",
  nudge: [-1, 0],
  parts: [
    { d: "M15 6L9 12L15 18" },
  ],
});

/** The open section writes its line. */
export const AccordionIcon = /*#__PURE__*/ createIcon({
  name: "accordion",
  motion: "draw",
  parts: [
    { d: "M4 3L20 3A1 1 0 0 1 21 4L21 8A1 1 0 0 1 20 9L4 9A1 1 0 0 1 3 8L3 4A1 1 0 0 1 4 3Z" },
    { d: "M5 12L19 12A2 2 0 0 1 21 14L21 19A2 2 0 0 1 19 21L5 21A2 2 0 0 1 3 19L3 14A2 2 0 0 1 5 12Z" },
    { d: "M7 16.5H17", motion: { fx: "draw" } },
  ],
});

/** The dots lift in a wave, row by row. */
export const AppsIcon = /*#__PURE__*/ createIcon({
  name: "apps",
  motion: "nudge",
  parts: [
    { d: "M5 4C5.552 4 6 4.448 6 5C6 5.552 5.552 6 5 6C4.448 6 4 5.552 4 5C4 4.448 4.448 4 5 4", motion: { fx: "there", y: -1.5, order: 0 } },
    { d: "M12 4C12.552 4 13 4.448 13 5C13 5.552 12.552 6 12 6C11.448 6 11 5.552 11 5C11 4.448 11.448 4 12 4", motion: { fx: "there", y: -1.5, order: 0 } },
    { d: "M19 4C19.552 4 20 4.448 20 5C20 5.552 19.552 6 19 6C18.448 6 18 5.552 18 5C18 4.448 18.448 4 19 4", motion: { fx: "there", y: -1.5, order: 0 } },
    { d: "M5 11C5.552 11 6 11.448 6 12C6 12.552 5.552 13 5 13C4.448 13 4 12.552 4 12C4 11.448 4.448 11 5 11", motion: { fx: "there", y: -1.5, order: 1 } },
    { d: "M12 11C12.552 11 13 11.448 13 12C13 12.552 12.552 13 12 13C11.448 13 11 12.552 11 12C11 11.448 11.448 11 12 11", motion: { fx: "there", y: -1.5, order: 1 } },
    { d: "M19 11C19.552 11 20 11.448 20 12C20 12.552 19.552 13 19 13C18.448 13 18 12.552 18 12C18 11.448 18.448 11 19 11", motion: { fx: "there", y: -1.5, order: 1 } },
    { d: "M5 18C5.552 18 6 18.448 6 19C6 19.552 5.552 20 5 20C4.448 20 4 19.552 4 19C4 18.448 4.448 18 5 18", motion: { fx: "there", y: -1.5, order: 2 } },
    { d: "M12 18C12.552 18 13 18.448 13 19C13 19.552 12.552 20 12 20C11.448 20 11 19.552 11 19C11 18.448 11.448 18 12 18", motion: { fx: "there", y: -1.5, order: 2 } },
    { d: "M19 18C19.552 18 20 18.448 20 19C20 19.552 19.552 20 19 20C18.448 20 18 19.552 18 19C18 18.448 18.448 18 19 18", motion: { fx: "there", y: -1.5, order: 2 } },
  ],
});

/** Each step moves on in turn. */
export const BreadcrumbIcon = /*#__PURE__*/ createIcon({
  name: "breadcrumb",
  motion: "nudge",
  parts: [
    { d: "M3 12H7", motion: { fx: "there", x: 1, order: 0 } },
    { d: "M10 8L14 12L10 16", motion: { fx: "there", x: 1, order: 1 } },
    { d: "M17 12H21", motion: { fx: "there", x: 1, order: 2 } },
  ],
});

/** The address writes on in the bar. */
export const BrowserIcon = /*#__PURE__*/ createIcon({
  name: "browser",
  motion: "draw",
  parts: [
    { d: "M6 4L18 4A3 3 0 0 1 21 7L21 17A3 3 0 0 1 18 20L6 20A3 3 0 0 1 3 17L3 7A3 3 0 0 1 6 4Z" },
    { d: "M3 9H21" },
    { d: "M6.5 6.5L6.51 6.5" },
    { d: "M11 6.5H18", motion: { fx: "draw" } },
  ],
});

/** The slides step along and return. */
export const CarouselIcon = /*#__PURE__*/ createIcon({
  name: "carousel",
  motion: "nudge",
  parts: [
    { d: "M3 8V16", motion: { fx: "there", x: -1.5 } },
    { d: "M9 5L15 5A2 2 0 0 1 17 7L17 17A2 2 0 0 1 15 19L9 19A2 2 0 0 1 7 17L7 7A2 2 0 0 1 9 5Z", motion: { fx: "there", x: -1.5 } },
    { d: "M21 8V16", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The chevron runs to the bar and returns. */
export const ChevronFirstIcon = /*#__PURE__*/ createIcon({
  name: "chevron-first",
  motion: "nudge",
  parts: [
    { d: "M6 6V18" },
    { d: "M17 6L11 12L17 18", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The chevron runs to the bar and returns. */
export const ChevronLastIcon = /*#__PURE__*/ createIcon({
  name: "chevron-last",
  motion: "nudge",
  parts: [
    { d: "M18 6V18" },
    { d: "M7 6L13 12L7 18", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The two chevrons dip, one after the other. */
export const ChevronsDownIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-down",
  motion: "nudge",
  parts: [
    { d: "M6 6L12 12L18 6", motion: { fx: "there", y: 1.5, order: 0 } },
    { d: "M6 13L12 19L18 13", motion: { fx: "there", y: 1.5, order: 1 } },
  ],
});

/** The two chevrons meet and return. */
export const ChevronsDownUpIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-down-up",
  motion: "nudge",
  parts: [
    { d: "M7 4L12 9L17 4", motion: { fx: "there", y: 1 } },
    { d: "M7 20L12 15L17 20", motion: { fx: "there", y: -1 } },
  ],
});

/** The two chevrons lean left, one after the other. */
export const ChevronsLeftIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-left",
  motion: "nudge",
  parts: [
    { d: "M18 6L12 12L18 18", motion: { fx: "there", order: 0, x: -1.5 } },
    { d: "M11 6L5 12L11 18", motion: { fx: "there", order: 1, x: -1.5 } },
  ],
});

/** The two chevrons part and return. */
export const ChevronsLeftRightIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-left-right",
  motion: "nudge",
  parts: [
    { d: "M15 7L20 12L15 17", motion: { fx: "there", x: 1 } },
    { d: "M9 7L4 12L9 17", motion: { fx: "there", x: -1 } },
  ],
});

/** The two chevrons lean right, one after the other. */
export const ChevronsRightIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-right",
  motion: "nudge",
  parts: [
    { d: "M6 18L12 12L6 6", motion: { fx: "there", order: 0, x: 1.5 } },
    { d: "M13 18L19 12L13 6", motion: { fx: "there", order: 1, x: 1.5 } },
  ],
});

/** The two chevrons meet and return. */
export const ChevronsRightLeftIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-right-left",
  motion: "nudge",
  parts: [
    { d: "M20 7L15 12L20 17", motion: { fx: "there", x: -1 } },
    { d: "M4 7L9 12L4 17", motion: { fx: "there", x: 1 } },
  ],
});

/** The two chevrons rise, one after the other. */
export const ChevronsUpIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-up",
  motion: "nudge",
  parts: [
    { d: "M18 18L12 12L6 18", motion: { fx: "there", order: 0, y: -1.5 } },
    { d: "M18 11L12 5L6 11", motion: { fx: "there", order: 1, y: -1.5 } },
  ],
});

/** The two chevrons part and return. */
export const ChevronsUpDownIcon = /*#__PURE__*/ createIcon({
  name: "chevrons-up-down",
  motion: "nudge",
  parts: [
    { d: "M7 9L12 4L17 9", motion: { fx: "there", y: -1 } },
    { d: "M7 15L12 20L17 15", motion: { fx: "there", y: 1 } },
  ],
});

/** The cross turns a quarter in its box. */
export const CloseSquareIcon = /*#__PURE__*/ createIcon({
  name: "close-square",
  motion: "turn",
  turn: 90,
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M15 9L9 15" },
    { d: "M9 9L15 15" },
  ],
});

/** The two arrows meet toward the middle. */
export const CollapseIcon = /*#__PURE__*/ createIcon({
  name: "collapse",
  motion: "nudge",
  parts: [
    { d: "M20 4L13.5 10.5", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M13.5 5V10.5H19", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M4 20L10.5 13.5", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M5 13.5H10.5V19", motion: { fx: "there", x: 1, y: -1 } },
  ],
});

/** The looped square writes on. */
export const CommandIcon = /*#__PURE__*/ createIcon({
  name: "command",
  motion: "draw",
  parts: [
    { d: "M9 9V6.5A2.5 2.5 0 1 0 6.5 9H17.5A2.5 2.5 0 1 0 15 6.5V17.5A2.5 2.5 0 1 0 17.5 15H6.5A2.5 2.5 0 1 0 9 17.5V9", solid: false },
  ],
});

/** The caret rises and returns. */
export const ControlIcon = /*#__PURE__*/ createIcon({
  name: "control",
  motion: "nudge",
  nudge: [0, -1],
  parts: [
    { d: "M6 10L12 4L18 10" },
  ],
});

/** The pointer steps to its tip and returns. */
export const CursorIcon = /*#__PURE__*/ createIcon({
  name: "cursor",
  motion: "nudge",
  nudge: [-0.75, -0.75],
  parts: [
    { d: "M5 3L10 20L13 13L20 10Z" },
  ],
});

/** Three rays leave the tip of the pointer. */
export const CursorClickIcon = /*#__PURE__*/ createIcon({
  name: "cursor-click",
  motion: "nudge",
  parts: [
    { d: "M9 9L13 21L15.5 15.5L21 13Z" },
    { d: "M9 2V5", motion: { fx: "arrive", y: 2, opacity: 0 } },
    { d: "M2 9H5", motion: { fx: "arrive", x: 2, opacity: 0 } },
    { d: "M4 4L6 6", motion: { fx: "arrive", x: 1.5, y: 1.5, opacity: 0 } },
  ],
});

/** The panels ease apart, one after another. */
export const DashboardIcon = /*#__PURE__*/ createIcon({
  name: "dashboard",
  motion: "nudge",
  parts: [
    { d: "M5 3L9 3A2 2 0 0 1 11 5L11 11A2 2 0 0 1 9 13L5 13A2 2 0 0 1 3 11L3 5A2 2 0 0 1 5 3Z", motion: { fx: "there", x: -0.75, y: -0.75, order: 0 } },
    { d: "M15 3L20 3A1 1 0 0 1 21 4L21 7A1 1 0 0 1 20 8L15 8A1 1 0 0 1 14 7L14 4A1 1 0 0 1 15 3Z", motion: { fx: "there", x: 0.75, y: -0.75, order: 1 } },
    { d: "M16 11L19 11A2 2 0 0 1 21 13L21 19A2 2 0 0 1 19 21L16 21A2 2 0 0 1 14 19L14 13A2 2 0 0 1 16 11Z", motion: { fx: "there", x: 0.75, y: 0.75, order: 2 } },
    { d: "M4 16L10 16A1 1 0 0 1 11 17L11 20A1 1 0 0 1 10 21L4 21A1 1 0 0 1 3 20L3 17A1 1 0 0 1 4 16Z", motion: { fx: "there", x: -0.75, y: 0.75, order: 3 } },
  ],
});

/** The card rises into the frame. */
export const DialogIcon = /*#__PURE__*/ createIcon({
  name: "dialog",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z", dim: 0.5 },
    { d: "M9 8L15 8A2 2 0 0 1 17 10L17 14A2 2 0 0 1 15 16L9 16A2 2 0 0 1 7 14L7 10A2 2 0 0 1 9 8Z", motion: { fx: "arrive", y: 2, opacity: 0 } },
  ],
});

/** The sheet rises and settles. */
export const DrawerIcon = /*#__PURE__*/ createIcon({
  name: "drawer",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M3 14H21", motion: { fx: "there", y: -1.5 } },
    { d: "M10 17.5H14", motion: { fx: "there", y: -1.5 } },
  ],
});

/** The rows unfold under the field. */
export const DropdownIcon = /*#__PURE__*/ createIcon({
  name: "dropdown",
  motion: "nudge",
  parts: [
    { d: "M5 3L19 3A2 2 0 0 1 21 5L21 9A2 2 0 0 1 19 11L5 11A2 2 0 0 1 3 9L3 5A2 2 0 0 1 5 3Z" },
    { d: "M14 6L16 8L18 6" },
    { d: "M5 15H19", motion: { fx: "arrive", y: -2, opacity: 0, order: 0 } },
    { d: "M5 19H15", motion: { fx: "arrive", y: -2, opacity: 0, order: 1 } },
  ],
});

/** The arrow leaves through the gap in the ring. */
export const EscapeIcon = /*#__PURE__*/ createIcon({
  name: "escape",
  motion: "nudge",
  parts: [
    { d: "M12 3C16.971 3 21 7.029 21 12C21 16.971 16.971 21 12 21C7.029 21 3 16.971 3 12" },
    { d: "M12 12L5 5", motion: { fx: "there", x: -1.25, y: -1.25 } },
    { d: "M5 9.5V5H9.5", motion: { fx: "there", x: -1.25, y: -1.25 } },
  ],
});

/** The two arrows part toward their corners. */
export const ExpandIcon = /*#__PURE__*/ createIcon({
  name: "expand",
  motion: "nudge",
  parts: [
    { d: "M13.5 10.5L20 4", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M14 4H20V10", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M10.5 13.5L4 20", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M4 14V20H10", motion: { fx: "there", x: -1, y: 1 } },
  ],
});

/** The four corners step outward and return. */
export const FullscreenIcon = /*#__PURE__*/ createIcon({
  name: "fullscreen",
  motion: "nudge",
  parts: [
    { d: "M4 9V6A2 2 0 0 1 6 4H9", motion: { fx: "there", x: -1, y: -1 } },
    { d: "M15 4H18A2 2 0 0 1 20 6V9", motion: { fx: "there", x: 1, y: -1 } },
    { d: "M20 15V18A2 2 0 0 1 18 20H15", motion: { fx: "there", x: 1, y: 1 } },
    { d: "M9 20H6A2 2 0 0 1 4 18V15", motion: { fx: "there", x: -1, y: 1 } },
  ],
});

/** The four corners step inward and return. */
export const FullscreenExitIcon = /*#__PURE__*/ createIcon({
  name: "fullscreen-exit",
  motion: "nudge",
  parts: [
    { d: "M9 4V7A2 2 0 0 1 7 9H4", motion: { fx: "there", x: 1, y: 1 } },
    { d: "M20 9H17A2 2 0 0 1 15 7V4", motion: { fx: "there", x: -1, y: 1 } },
    { d: "M15 20V17A2 2 0 0 1 17 15H20", motion: { fx: "there", x: -1, y: -1 } },
    { d: "M4 15H7A2 2 0 0 1 9 17V20", motion: { fx: "there", x: 1, y: -1 } },
  ],
});

/** The two rows of dots part and return. */
export const GripHorizontalIcon = /*#__PURE__*/ createIcon({
  name: "grip-horizontal",
  motion: "nudge",
  parts: [
    { d: "M20 9C20 9.552 19.552 10 19 10C18.448 10 18 9.552 18 9C18 8.448 18.448 8 19 8C19.552 8 20 8.448 20 9", motion: { fx: "there", y: -1 } },
    { d: "M13 9C13 9.552 12.552 10 12 10C11.448 10 11 9.552 11 9C11 8.448 11.448 8 12 8C12.552 8 13 8.448 13 9", motion: { fx: "there", y: -1 } },
    { d: "M6 9C6 9.552 5.552 10 5 10C4.448 10 4 9.552 4 9C4 8.448 4.448 8 5 8C5.552 8 6 8.448 6 9", motion: { fx: "there", y: -1 } },
    { d: "M20 15C20 15.552 19.552 16 19 16C18.448 16 18 15.552 18 15C18 14.448 18.448 14 19 14C19.552 14 20 14.448 20 15", motion: { fx: "there", y: 1 } },
    { d: "M13 15C13 15.552 12.552 16 12 16C11.448 16 11 15.552 11 15C11 14.448 11.448 14 12 14C12.552 14 13 14.448 13 15", motion: { fx: "there", y: 1 } },
    { d: "M6 15C6 15.552 5.552 16 5 16C4.448 16 4 15.552 4 15C4 14.448 4.448 14 5 14C5.552 14 6 14.448 6 15", motion: { fx: "there", y: 1 } },
  ],
});

/** The two columns of dots part and return. */
export const GripVerticalIcon = /*#__PURE__*/ createIcon({
  name: "grip-vertical",
  motion: "nudge",
  parts: [
    { d: "M9 4C9.552 4 10 4.448 10 5C10 5.552 9.552 6 9 6C8.448 6 8 5.552 8 5C8 4.448 8.448 4 9 4", motion: { fx: "there", x: -1 } },
    { d: "M9 11C9.552 11 10 11.448 10 12C10 12.552 9.552 13 9 13C8.448 13 8 12.552 8 12C8 11.448 8.448 11 9 11", motion: { fx: "there", x: -1 } },
    { d: "M9 18C9.552 18 10 18.448 10 19C10 19.552 9.552 20 9 20C8.448 20 8 19.552 8 19C8 18.448 8.448 18 9 18", motion: { fx: "there", x: -1 } },
    { d: "M15 4C15.552 4 16 4.448 16 5C16 5.552 15.552 6 15 6C14.448 6 14 5.552 14 5C14 4.448 14.448 4 15 4", motion: { fx: "there", x: 1 } },
    { d: "M15 11C15.552 11 16 11.448 16 12C16 12.552 15.552 13 15 13C14.448 13 14 12.552 14 12C14 11.448 14.448 11 15 11", motion: { fx: "there", x: 1 } },
    { d: "M15 18C15.552 18 16 18.448 16 19C16 19.552 15.552 20 15 20C14.448 20 14 19.552 14 19C14 18.448 14.448 18 15 18", motion: { fx: "there", x: 1 } },
  ],
});

/** The chevron leans left and returns. */
export const MenuFoldIcon = /*#__PURE__*/ createIcon({
  name: "menu-fold",
  motion: "nudge",
  parts: [
    { d: "M4 6H20" },
    { d: "M4 12H13" },
    { d: "M4 18H20" },
    { d: "M20 9L17 12L20 15", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The chevron leans right and returns. */
export const MenuUnfoldIcon = /*#__PURE__*/ createIcon({
  name: "menu-unfold",
  motion: "nudge",
  parts: [
    { d: "M4 6H20" },
    { d: "M4 12H13" },
    { d: "M4 18H20" },
    { d: "M17 9L20 12L17 15", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The line draws in and returns. */
export const MinusCircleIcon = /*#__PURE__*/ createIcon({
  name: "minus-circle",
  motion: "nudge",
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M8.5 12H15.5", motion: { fx: "there", scale: [0.72, 1] } },
  ],
});

/** The line draws in and returns. */
export const MinusSquareIcon = /*#__PURE__*/ createIcon({
  name: "minus-square",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M8.5 12H15.5", motion: { fx: "there", scale: [0.72, 1] } },
  ],
});

/** The dots step aside in turn. */
export const MoreVerticalIcon = /*#__PURE__*/ createIcon({
  name: "more-vertical",
  motion: "nudge",
  parts: [
    { d: "M12 4C12.552 4 13 4.448 13 5C13 5.552 12.552 6 12 6C11.448 6 11 5.552 11 5C11 4.448 11.448 4 12 4", motion: { fx: "there", x: 1.5, order: 0 } },
    { d: "M12 11C12.552 11 13 11.448 13 12C13 12.552 12.552 13 12 13C11.448 13 11 12.552 11 12C11 11.448 11.448 11 12 11", motion: { fx: "there", x: 1.5, order: 1 } },
    { d: "M12 18C12.552 18 13 18.448 13 19C13 19.552 12.552 20 12 20C11.448 20 11 19.552 11 19C11 18.448 11.448 18 12 18", motion: { fx: "there", x: 1.5, order: 2 } },
  ],
});

/** The two strokes write on. */
export const OptionIcon = /*#__PURE__*/ createIcon({
  name: "option",
  motion: "draw",
  parts: [
    { d: "M4 6H9L15 18H20", motion: { fx: "draw", order: 0 } },
    { d: "M14 6H20", motion: { fx: "draw", order: 2 } },
  ],
});

/** The divider steps in and returns. */
export const PanelBottomIcon = /*#__PURE__*/ createIcon({
  name: "panel-bottom",
  motion: "nudge",
  parts: [
    { d: "M3 18V6A3 3 0 0 1 6 3H18A3 3 0 0 1 21 6V18A3 3 0 0 1 18 21H6A3 3 0 0 1 3 18Z" },
    { d: "M3 15H21", motion: { fx: "there", y: -1.5 } },
  ],
});

/** The divider steps in and returns. */
export const PanelLeftIcon = /*#__PURE__*/ createIcon({
  name: "panel-left",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M9 3V21", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The divider steps in and returns. */
export const PanelRightIcon = /*#__PURE__*/ createIcon({
  name: "panel-right",
  motion: "nudge",
  parts: [
    { d: "M18 3H6A3 3 0 0 0 3 6V18A3 3 0 0 0 6 21H18A3 3 0 0 0 21 18V6A3 3 0 0 0 18 3Z" },
    { d: "M15 3V21", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The divider steps in and returns. */
export const PanelTopIcon = /*#__PURE__*/ createIcon({
  name: "panel-top",
  motion: "nudge",
  parts: [
    { d: "M21 6V18A3 3 0 0 1 18 21H6A3 3 0 0 1 3 18V6A3 3 0 0 1 6 3H18A3 3 0 0 1 21 6Z" },
    { d: "M21 9H3", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The small frame steps in and returns. */
export const PictureInPictureIcon = /*#__PURE__*/ createIcon({
  name: "picture-in-picture",
  motion: "nudge",
  parts: [
    { d: "M5 4L19 4A3 3 0 0 1 22 7L22 17A3 3 0 0 1 19 20L5 20A3 3 0 0 1 2 17L2 7A3 3 0 0 1 5 4Z" },
    { d: "M13 12L18 12A1 1 0 0 1 19 13L19 16A1 1 0 0 1 18 17L13 17A1 1 0 0 1 12 16L12 13A1 1 0 0 1 13 12Z", motion: { fx: "there", x: -1, y: -1 } },
  ],
});

/** The plus turns a quarter in its ring. */
export const PlusCircleIcon = /*#__PURE__*/ createIcon({
  name: "plus-circle",
  motion: "turn",
  turn: 90,
  parts: [
    { d: "M12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2" },
    { d: "M8.5 12H15.5" },
    { d: "M12 8.5V15.5" },
  ],
});

/** The plus turns a quarter in its box. */
export const PlusSquareIcon = /*#__PURE__*/ createIcon({
  name: "plus-square",
  motion: "turn",
  turn: 90,
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M8.5 12H15.5" },
    { d: "M12 8.5V15.5" },
  ],
});

/** The card unfolds from its trigger. */
export const PopoverIcon = /*#__PURE__*/ createIcon({
  name: "popover",
  motion: "nudge",
  parts: [
    { d: "M8 3H16" },
    { d: "M6 9H9.5L12 6L14.5 9H18A2 2 0 0 1 20 11V19A2 2 0 0 1 18 21H6A2 2 0 0 1 4 19V11A2 2 0 0 1 6 9Z", motion: { fx: "arrive", y: -2, opacity: 0 } },
    { d: "M8 13H16", motion: { fx: "arrive", y: -2, opacity: 0, order: 1 } },
    { d: "M8 17H13", motion: { fx: "arrive", y: -2, opacity: 0, order: 2 } },
  ],
});

/** The stem dips into the ring and returns. */
export const PowerIcon = /*#__PURE__*/ createIcon({
  name: "power",
  motion: "nudge",
  parts: [
    { d: "M16 6.072C19.136 7.882 20.665 11.573 19.727 15.071C18.79 18.568 15.621 21 12 21C8.379 21 5.21 18.568 4.273 15.071C3.335 11.573 4.864 7.882 8 6.072" },
    { d: "M12 3V11", motion: { fx: "there", y: 1.5 } },
  ],
});

/** The grip steps to the corner and returns. */
export const ResizeCornerIcon = /*#__PURE__*/ createIcon({
  name: "resize-corner",
  motion: "nudge",
  nudge: [0.75, 0.75],
  parts: [
    { d: "M20 10L10 20" },
    { d: "M20 15L15 20" },
    { d: "M19.5 19.5L19.51 19.5" },
  ],
});

/** The chevron leans into the page. */
export const SidebarClosedIcon = /*#__PURE__*/ createIcon({
  name: "sidebar-closed",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M9 3V21" },
    { d: "M14 9L17 12L14 15", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The chevron leans toward the rail. */
export const SidebarOpenIcon = /*#__PURE__*/ createIcon({
  name: "sidebar-open",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M9 3V21" },
    { d: "M16 9L13 12L16 15", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The chevron leans into the page. */
export const SidebarRightClosedIcon = /*#__PURE__*/ createIcon({
  name: "sidebar-right-closed",
  motion: "nudge",
  parts: [
    { d: "M18 3H6A3 3 0 0 0 3 6V18A3 3 0 0 0 6 21H18A3 3 0 0 0 21 18V6A3 3 0 0 0 18 3Z" },
    { d: "M15 3V21" },
    { d: "M10 9L7 12L10 15", motion: { fx: "there", x: -1.5 } },
  ],
});

/** The chevron leans toward the rail. */
export const SidebarRightOpenIcon = /*#__PURE__*/ createIcon({
  name: "sidebar-right-open",
  motion: "nudge",
  parts: [
    { d: "M18 3H6A3 3 0 0 0 3 6V18A3 3 0 0 0 6 21H18A3 3 0 0 0 21 18V6A3 3 0 0 0 18 3Z" },
    { d: "M15 3V21" },
    { d: "M8 9L11 12L8 15", motion: { fx: "there", x: 1.5 } },
  ],
});

/** The branches write on from the root. */
export const SitemapIcon = /*#__PURE__*/ createIcon({
  name: "sitemap",
  motion: "draw",
  parts: [
    { d: "M10 3L14 3A1 1 0 0 1 15 4L15 7A1 1 0 0 1 14 8L10 8A1 1 0 0 1 9 7L9 4A1 1 0 0 1 10 3Z" },
    { d: "M4 16L8 16A1 1 0 0 1 9 17L9 20A1 1 0 0 1 8 21L4 21A1 1 0 0 1 3 20L3 17A1 1 0 0 1 4 16Z" },
    { d: "M16 16L20 16A1 1 0 0 1 21 17L21 20A1 1 0 0 1 20 21L16 21A1 1 0 0 1 15 20L15 17A1 1 0 0 1 16 16Z" },
    { d: "M12 8V12", motion: { fx: "draw", order: 0 } },
    { d: "M6 16V12H18V16", motion: { fx: "draw", order: 1 } },
  ],
});

/** The stroke leans and returns. */
export const SlashIcon = /*#__PURE__*/ createIcon({
  name: "slash",
  motion: "nudge",
  parts: [
    { d: "M16 4L8 20", motion: { fx: "there", rotate: 8 } },
  ],
});

/** The halves ease apart at the divider. */
export const SplitHorizontalIcon = /*#__PURE__*/ createIcon({
  name: "split-horizontal",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M12 3V21", motion: { fx: "there", scale: [1, 0.75] } },
  ],
});

/** The halves ease apart at the divider. */
export const SplitVerticalIcon = /*#__PURE__*/ createIcon({
  name: "split-vertical",
  motion: "nudge",
  parts: [
    { d: "M21 6V18A3 3 0 0 1 18 21H6A3 3 0 0 1 3 18V6A3 3 0 0 1 6 3H18A3 3 0 0 1 21 6Z" },
    { d: "M21 12H3", motion: { fx: "there", scale: [0.75, 1] } },
  ],
});

/** The tab dividers write on. */
export const TabsIcon = /*#__PURE__*/ createIcon({
  name: "tabs",
  motion: "draw",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M3 9H21" },
    { d: "M9 3V9", motion: { fx: "draw", order: 0 } },
    { d: "M15 3V9", motion: { fx: "draw", order: 1 } },
  ],
});

/** The bubble rises from the point it names. */
export const TooltipIcon = /*#__PURE__*/ createIcon({
  name: "tooltip",
  motion: "nudge",
  parts: [
    { d: "M5 5H19A2 2 0 0 1 21 7V12A2 2 0 0 1 19 14H14.5L12 17L9.5 14H5A2 2 0 0 1 3 12V7A2 2 0 0 1 5 5Z", motion: { fx: "arrive", y: 2, opacity: 0 } },
    { d: "M8 9.5H16", motion: { fx: "arrive", y: 2, opacity: 0, order: 1 } },
    { d: "M12 20.5L12.01 20.5" },
  ],
});

/** The three dots step right in turn. */
export const WindowIcon = /*#__PURE__*/ createIcon({
  name: "window",
  motion: "nudge",
  parts: [
    { d: "M6 4L18 4A3 3 0 0 1 21 7L21 17A3 3 0 0 1 18 20L6 20A3 3 0 0 1 3 17L3 7A3 3 0 0 1 6 4Z" },
    { d: "M3 9H21" },
    { d: "M6.5 6.5L6.51 6.5", motion: { fx: "there", x: 1, order: 0 } },
    { d: "M9.5 6.5L9.51 6.5", motion: { fx: "there", x: 1, order: 1 } },
    { d: "M12.5 6.5L12.51 6.5", motion: { fx: "there", x: 1, order: 2 } },
  ],
});

/** The plus turns into place in the lens. */
export const ZoomInIcon = /*#__PURE__*/ createIcon({
  name: "zoom-in",
  motion: "turn",
  parts: [
    { d: "M11 3C15.418 3 19 6.582 19 11C19 15.418 15.418 19 11 19C6.582 19 3 15.418 3 11C3 6.582 6.582 3 11 3", solid: false },
    { d: "M16.66 16.66L21 21" },
    { d: "M8 11H14", motion: { fx: "arrive", rotate: -90, origin: [11, 11] } },
    { d: "M11 8V14", motion: { fx: "arrive", rotate: -90, origin: [11, 11] } },
  ],
});

/** The line draws in and returns. */
export const ZoomOutIcon = /*#__PURE__*/ createIcon({
  name: "zoom-out",
  motion: "nudge",
  parts: [
    { d: "M11 3C15.418 3 19 6.582 19 11C19 15.418 15.418 19 11 19C6.582 19 3 15.418 3 11C3 6.582 6.582 3 11 3", solid: false },
    { d: "M16.66 16.66L21 21" },
    { d: "M8 11H14", motion: { fx: "there", scale: [0.6, 1], origin: [11, 11] } },
  ],
});

/** Every glyph of the family, by name. */
export const navigationIcons = {
  menu: MenuIcon,
  close: CloseIcon,
  plus: PlusIcon,
  minus: MinusIcon,
  search: SearchIcon,
  home: HomeIcon,
  "chevron-down": ChevronDownIcon,
  "chevron-up": ChevronUpIcon,
  "chevron-right": ChevronRightIcon,
  "chevron-left": ChevronLeftIcon,
  accordion: AccordionIcon,
  apps: AppsIcon,
  breadcrumb: BreadcrumbIcon,
  browser: BrowserIcon,
  carousel: CarouselIcon,
  "chevron-first": ChevronFirstIcon,
  "chevron-last": ChevronLastIcon,
  "chevrons-down": ChevronsDownIcon,
  "chevrons-down-up": ChevronsDownUpIcon,
  "chevrons-left": ChevronsLeftIcon,
  "chevrons-left-right": ChevronsLeftRightIcon,
  "chevrons-right": ChevronsRightIcon,
  "chevrons-right-left": ChevronsRightLeftIcon,
  "chevrons-up": ChevronsUpIcon,
  "chevrons-up-down": ChevronsUpDownIcon,
  "close-square": CloseSquareIcon,
  collapse: CollapseIcon,
  command: CommandIcon,
  control: ControlIcon,
  cursor: CursorIcon,
  "cursor-click": CursorClickIcon,
  dashboard: DashboardIcon,
  dialog: DialogIcon,
  drawer: DrawerIcon,
  dropdown: DropdownIcon,
  escape: EscapeIcon,
  expand: ExpandIcon,
  fullscreen: FullscreenIcon,
  "fullscreen-exit": FullscreenExitIcon,
  "grip-horizontal": GripHorizontalIcon,
  "grip-vertical": GripVerticalIcon,
  "menu-fold": MenuFoldIcon,
  "menu-unfold": MenuUnfoldIcon,
  "minus-circle": MinusCircleIcon,
  "minus-square": MinusSquareIcon,
  "more-vertical": MoreVerticalIcon,
  option: OptionIcon,
  "panel-bottom": PanelBottomIcon,
  "panel-left": PanelLeftIcon,
  "panel-right": PanelRightIcon,
  "panel-top": PanelTopIcon,
  "picture-in-picture": PictureInPictureIcon,
  "plus-circle": PlusCircleIcon,
  "plus-square": PlusSquareIcon,
  popover: PopoverIcon,
  power: PowerIcon,
  "resize-corner": ResizeCornerIcon,
  "sidebar-closed": SidebarClosedIcon,
  "sidebar-open": SidebarOpenIcon,
  "sidebar-right-closed": SidebarRightClosedIcon,
  "sidebar-right-open": SidebarRightOpenIcon,
  sitemap: SitemapIcon,
  slash: SlashIcon,
  "split-horizontal": SplitHorizontalIcon,
  "split-vertical": SplitVerticalIcon,
  tabs: TabsIcon,
  tooltip: TooltipIcon,
  window: WindowIcon,
  "zoom-in": ZoomInIcon,
  "zoom-out": ZoomOutIcon,
} as const;
