"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set. Add the item again to update it.

/**
 * The whole Etro icon set in one import: 632 glyphs in 29 families, and 69 families of forms that morph.
 * Each family is also its own registry item, for an app that wants only part of the set.
 */
export * from "@/etro/ui/icons-navigation";
export * from "@/etro/ui/icons-direction";
export * from "@/etro/ui/icons-playback";
export * from "@/etro/ui/icons-editing";
export * from "@/etro/ui/icons-toggles";
export * from "@/etro/ui/icons-reactions";
export * from "@/etro/ui/icons-view";
export * from "@/etro/ui/icons-status";
export * from "@/etro/ui/icons-actions";
export * from "@/etro/ui/icons-communication";
export * from "@/etro/ui/icons-files";
export * from "@/etro/ui/icons-marks";
export * from "@/etro/ui/icons-people";
export * from "@/etro/ui/icons-security";
export * from "@/etro/ui/icons-commerce";
export * from "@/etro/ui/icons-charts";
export * from "@/etro/ui/icons-code";
export * from "@/etro/ui/icons-cloud";
export * from "@/etro/ui/icons-devices";
export * from "@/etro/ui/icons-maps";
export * from "@/etro/ui/icons-time";
export * from "@/etro/ui/icons-weather";
export * from "@/etro/ui/icons-health";
export * from "@/etro/ui/icons-science";
export * from "@/etro/ui/icons-food";
export * from "@/etro/ui/icons-places";
export * from "@/etro/ui/icons-sports";
export * from "@/etro/ui/icons-design";
export * from "@/etro/ui/icons-accessibility";

import type { IconForms } from "@/etro/lib/icon-forms";
import { navigationIcons, menu, plus, search, chevron, fold, foldHorizontal, expand, fullscreen, menuFold, sidebar, sidebarRight } from "@/etro/ui/icons-navigation";
import { directionIcons, arrow, caret } from "@/etro/ui/icons-direction";
import { playbackIcons, playback, repeat, volume, mic, captions, screenShare, video } from "@/etro/ui/icons-playback";
import { editingIcons, align, indent, textDirection } from "@/etro/ui/icons-editing";
import { toggleIcons, eye, lock, bell, theme, pin, checkbox, flashlight, radio, signal, signalStrength, vibrate, toggle, wifi, wifiStrength } from "@/etro/ui/icons-toggles";
import { reactionIcons, heart, star, starOff, bookmark, thumbsUp } from "@/etro/ui/icons-reactions";
import { viewIcons, filter, sort, layout } from "@/etro/ui/icons-view";
import { statusIcons, copy, outcome, download, upload, cloud, send, sync, timer } from "@/etro/ui/icons-status";
import { actionIcons, link, plug } from "@/etro/ui/icons-actions";
import { communicationIcons, mail, phone } from "@/etro/ui/icons-communication";
import { fileIcons, fileText, folder, image, people, shieldGuard } from "@/etro/ui/icons-files";
import { markIcons, daybreak } from "@/etro/ui/icons-marks";
import { peopleIcons } from "@/etro/ui/icons-people";
import { securityIcons, shield } from "@/etro/ui/icons-security";
import { commerceIcons } from "@/etro/ui/icons-commerce";
import { chartsIcons } from "@/etro/ui/icons-charts";
import { codeIcons } from "@/etro/ui/icons-code";
import { cloudIcons } from "@/etro/ui/icons-cloud";
import { devicesIcons, camera, battery } from "@/etro/ui/icons-devices";
import { mapsIcons, locate } from "@/etro/ui/icons-maps";
import { timeIcons } from "@/etro/ui/icons-time";
import { weatherIcons } from "@/etro/ui/icons-weather";
import { healthIcons } from "@/etro/ui/icons-health";
import { scienceIcons } from "@/etro/ui/icons-science";
import { foodIcons } from "@/etro/ui/icons-food";
import { placesIcons, door } from "@/etro/ui/icons-places";
import { sportsIcons, dice } from "@/etro/ui/icons-sports";
import { designIcons } from "@/etro/ui/icons-design";
import { accessibilityIcons } from "@/etro/ui/icons-accessibility";

/** Every family with its glyphs, in the order a gallery shows them. */
export const iconFamilies = {
  navigation: navigationIcons,
  direction: directionIcons,
  playback: playbackIcons,
  editing: editingIcons,
  toggles: toggleIcons,
  reactions: reactionIcons,
  view: viewIcons,
  status: statusIcons,
  actions: actionIcons,
  communication: communicationIcons,
  files: fileIcons,
  marks: markIcons,
  people: peopleIcons,
  security: securityIcons,
  commerce: commerceIcons,
  charts: chartsIcons,
  code: codeIcons,
  cloud: cloudIcons,
  devices: devicesIcons,
  maps: mapsIcons,
  time: timeIcons,
  weather: weatherIcons,
  health: healthIcons,
  science: scienceIcons,
  food: foodIcons,
  places: placesIcons,
  sports: sportsIcons,
  design: designIcons,
  accessibility: accessibilityIcons,
} as const;

/** The families of forms that morph, under the family of glyphs each belongs to. */
export const iconMorphs: Record<keyof typeof iconFamilies, readonly IconForms[]> = {
  navigation: [menu, plus, search, chevron, fold, foldHorizontal, expand, fullscreen, menuFold, sidebar, sidebarRight],
  direction: [arrow, caret],
  playback: [playback, repeat, volume, mic, captions, screenShare, video],
  editing: [align, indent, textDirection],
  toggles: [eye, lock, bell, theme, pin, checkbox, flashlight, radio, signal, signalStrength, vibrate, toggle, wifi, wifiStrength],
  reactions: [heart, star, starOff, bookmark, thumbsUp],
  view: [filter, sort, layout],
  status: [copy, outcome, download, upload, cloud, send, sync, timer],
  actions: [link, plug],
  communication: [mail, phone],
  files: [fileText, folder, image, people, shieldGuard],
  marks: [daybreak],
  people: [],
  security: [shield],
  commerce: [],
  charts: [],
  code: [],
  cloud: [],
  devices: [camera, battery],
  maps: [locate],
  time: [],
  weather: [],
  health: [],
  science: [],
  food: [],
  places: [door],
  sports: [dice],
  design: [],
  accessibility: [],
};
