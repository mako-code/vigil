import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

export type OS = "mac" | "windows" | "linux" | "ios" | "android" | "unknown";
export type Runtime = "web" | "electron" | "tauri";

export type Platform = {
  os: OS;
  runtime: Runtime;
  isElectron: boolean;
  isTauri: boolean;
  /** macOS or iOS, where shortcuts use Command. */
  isApple: boolean;
  isMobile: boolean;
  /** The event flag `mod` maps to: Command on Apple platforms, Control elsewhere. */
  mod: "meta" | "ctrl";
  /** The `KeyboardEvent.key` value of the modifier. */
  modKey: "Meta" | "Control";
  /** Short label for shortcut hints. */
  modLabel: "⌘" | "Ctrl";
  /** Spoken or long-form name of the modifier. */
  modName: "Command" | "Control";
  /** False during server rendering and hydration, when the platform cannot be known yet. */
  detected: boolean;
};

type NavigatorLike = {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  userAgentData?: { platform?: string; mobile?: boolean };
};

type GlobalLike = {
  __TAURI__?: unknown;
  __TAURI_INTERNALS__?: unknown;
  isTauri?: unknown;
  process?: { versions?: { electron?: string } };
};

function osFrom(nav: NavigatorLike): OS {
  const ua = nav.userAgent ?? "";
  const hint = (nav.userAgentData?.platform ?? nav.platform ?? "").toLowerCase();
  if (/android/i.test(ua) || hint === "android") return "android";
  if (/iphone|ipad|ipod/i.test(ua) || hint === "ios" || /^(iphone|ipad|ipod)/.test(hint)) return "ios";
  // iPadOS 13+ reports a desktop Mac user agent; touch points give it away.
  if ((hint.startsWith("mac") || /macintosh/i.test(ua)) && (nav.maxTouchPoints ?? 0) > 1) return "ios";
  if (hint.startsWith("mac") || /mac os x|macintosh/i.test(ua)) return "mac";
  if (hint.startsWith("win") || /windows/i.test(ua)) return "windows";
  if (hint.includes("linux") || hint.includes("chrome os") || hint.includes("cros") || /linux|cros|x11/i.test(ua)) return "linux";
  return "unknown";
}

function runtimeFrom(nav: NavigatorLike, g: GlobalLike): Runtime {
  if (g.__TAURI_INTERNALS__ !== undefined || g.__TAURI__ !== undefined || g.isTauri === true) return "tauri";
  if (typeof g.process?.versions?.electron === "string" || /\belectron\//i.test(nav.userAgent ?? "")) return "electron";
  return "web";
}

function build(os: OS, runtime: Runtime, mobile: boolean, detected: boolean): Platform {
  const isApple = os === "mac" || os === "ios";
  return {
    os,
    runtime,
    isElectron: runtime === "electron",
    isTauri: runtime === "tauri",
    isApple,
    isMobile: mobile || os === "ios" || os === "android",
    mod: isApple ? "meta" : "ctrl",
    modKey: isApple ? "Meta" : "Control",
    modLabel: isApple ? "⌘" : "Ctrl",
    modName: isApple ? "Command" : "Control",
    detected,
  };
}

/** Pure detection from a navigator and a global object. Exported for tests and non-React code. */
export function detectPlatform(nav: NavigatorLike, g: GlobalLike = {}): Platform {
  return build(osFrom(nav), runtimeFrom(nav, g), nav.userAgentData?.mobile === true, true);
}

/** What the server renders: nothing is known, and shortcut hints fall back to Ctrl. */
export const SERVER_PLATFORM: Platform = build("unknown", "web", false, false);

let cached: Platform | null = null;

/**
 * The current platform, detected once and cached. Returns SERVER_PLATFORM outside a browser,
 * so it is safe to call anywhere, including event handlers that run on the server in tests.
 */
export function getPlatform(): Platform {
  if (cached) return cached;
  if (typeof navigator === "undefined" || typeof window === "undefined") return SERVER_PLATFORM;
  try {
    cached = detectPlatform(navigator as NavigatorLike, window as unknown as GlobalLike);
  } catch {
    cached = SERVER_PLATFORM;
  }
  return cached;
}

const subscribe = () => () => {};
const getServerPlatform = () => SERVER_PLATFORM;

/**
 * The operating system, the desktop runtime (Electron or Tauri) and the platform's shortcut modifier.
 * The server and hydration pass render SERVER_PLATFORM, then the real platform, so markup never mismatches.
 */
export function usePlatform(): Platform {
  return React.useSyncExternalStore(subscribe, getPlatform, getServerPlatform);
}

// The names a German PC keyboard prints. Esc, Alt, Tab and Apple's glyphs read the same.
const DE_KEYS: Record<string, string> = { Ctrl: "Strg", Shift: "Umschalt", Enter: "Eingabe", Backspace: "Rücktaste", Del: "Entf", Delete: "Entf", PgUp: "Bild↑", PgDn: "Bild↓", PageUp: "Bild↑", PageDown: "Bild↓", Home: "Pos1", End: "Ende", Space: "Leertaste", Ins: "Einfg", Insert: "Einfg" };

/** A key as a PC keyboard in the locale prints it: "Ctrl" is "Strg" under "de". Every other name is returned as given. */
export const keyName = (cap: string, locale?: string): string => (locale && /^de(-|$)/i.test(locale) ? (DE_KEYS[cap] ?? cap) : cap);
