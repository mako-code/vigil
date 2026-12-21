"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { parseColor, readTheme, refreshTheme, toCss, type Rgb, type Theme } from "@/etro/lib/shader-runtime";
import { EFFECTS, useThemeTransition, type LookChoice, type NextColors, type Origin, type Press, type ThemeLook } from "@/etro/lib/transition-engine";

/** How long Iris, the picture that opens from the control, takes to cross the page, in ms. */
export const REVEAL_MS = EFFECTS.iris.duration;
/** As a cover (Tide): how long the cover takes to close over the page, and to open again. */
export const COVER_MS = 320;
export const CLEAR_MS = 420;
const SAMPLES = 24;

/** The reveal's pace: quick out of the control, slower as it reaches the far corner. */
export const revealEase = (k: number) => 1 - Math.pow(1 - k, 2.4);

/** How far the page's farthest corner is from a point, in px: the radius a reveal has to reach. */
export const revealReach = (x: number, y: number, width: number, height: number) => Math.hypot(Math.max(x, width - x), Math.max(y, height - y));

/** A circle the new page can be clipped to, as keyframes on the reveal's pace. */
export function revealFrames(x: number, y: number, reach: number): { clipPath: string }[] {
  return Array.from({ length: SAMPLES + 1 }, (_, i) => ({ clipPath: `circle(${(revealEase(i / SAMPLES) * (reach + 48)).toFixed(1)}px at ${x}px ${y}px)` }));
}

/** A radius on those keyframes, as a share of its full reach, at a share `k` of its time: their own piecewise curve. */
export function seamAt(k: number): number {
  const t = Math.min(1, Math.max(0, k));
  const i = Math.min(SAMPLES - 1, Math.floor(t * SAMPLES));
  return revealEase(i / SAMPLES) + (revealEase((i + 1) / SAMPLES) - revealEase(i / SAMPLES)) * (t * SAMPLES - i);
}

export type ThemeName = "light" | "dark";
/** The two themes' page colors, as CSS colors, with their high-contrast versions where they differ. */
export type ThemeGrounds = { light: string; dark: string; lightHc?: string; darkHc?: string };
/** Where a reveal starts: a point in the viewport, the control that asked for it, or the event of its tap. */
export type RevealOrigin = Origin | Element | Press;
/** One of the eleven looks, or auto: Iris, prepared on a mouse press, for a pointer that hovers; Tide on touch. */
export type RevealLook = ThemeLook | "auto";

export type ThemeRevealOptions = {
  /** How the theme changes. Auto opens Iris from the control with a mouse or a key, and raises Tide on touch. */
  look?: RevealLook;
  /** The theme shown now. Left out, it is read from the dark class on <html>. */
  theme?: ThemeName;
  /** The control, lifted out of the pictures so its own change shows from the first frame. */
  keep?: React.RefObject<HTMLElement | null>;
};

/** Each theme's colors, kept from the last time the page showed it. */
const seen: Partial<Record<string, NextColors>> = {};
const keyOf = (name: ThemeName, strong: boolean) => `${name}${strong ? "+" : ""}`;
const css = (c: Rgb) => toCss(c);
const colorsOf = (t: Theme): NextColors => ({ ground: css(t.page), line: css(t.edge), signal: css(t.signal) });

/**
 * The colors the next theme will have, before the page has them, for a look that covers the page in the coming
 * ground. In order: the app's own, what the page had the last time it showed that theme, the dark theme read from a
 * hidden `.dark` probe, and failing those the current ink, which a light page is close to. The tokens package is not
 * read: an item never imports it.
 */
export function comingColors(next: ThemeName, grounds?: ThemeGrounds): NextColors {
  const root = document.documentElement;
  const now = readTheme(root);
  const own = (now.strong ? grounds?.[next === "dark" ? "darkHc" : "lightHc"] : undefined) ?? grounds?.[next];
  const parsed = own ? parseColor(own) : null;
  const kept = seen[keyOf(next, now.strong)];
  if (parsed) return { ...(kept ?? colorsOf(now)), ground: css([parsed[0], parsed[1], parsed[2]]) };
  if (kept) return kept;
  if (next === "dark") {
    const probe = document.createElement("span");
    probe.className = "dark";
    probe.style.display = "none";
    document.body.appendChild(probe);
    const t = readTheme(probe);
    probe.remove();
    return colorsOf(t);
  }
  return { ground: css(now.ink), line: css(now.edge), signal: css(now.signal) };
}

/** Keeps the colors of the theme the page shows now, for the next time a cover needs them. */
function remember() {
  refreshTheme();
  const t = readTheme(document.documentElement);
  seen[keyOf(t.dark ? "dark" : "light", t.strong)] = colorsOf(t);
}

const subscribe = (onChange: () => void) => {
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => mo.disconnect();
};
const readClass = (): ThemeName => (document.documentElement.classList.contains("dark") ? "dark" : "light");

/**
 * A theme switch that opens from the control that made it, through `transition-engine`: one run that turns round.
 * `reveal(next, origin)` plays it; a second call for the theme it came from plays it back from where it is.
 *
 * The look is a prop. Auto opens Iris from the tap with a mouse or a key, prepared on the press so it moves on the
 * frame of the click, and raises Tide on touch: a picture holds a slow phone's screen 45 to 80 ms before it moves,
 * and a cover moves on the next frame. Under reduced motion the page cross-fades in 120 ms. Render `ring` once: the
 * lines drawn over the page go in it, so they take its colors.
 */
export function useThemeReveal(setTheme: (theme: ThemeName) => void, grounds?: ThemeGrounds, options: ThemeRevealOptions = {}) {
  const page = React.useSyncExternalStore(subscribe, readClass, () => "light" as ThemeName);
  const host = React.useRef<HTMLDivElement>(null);
  const latest = React.useRef({ grounds, look: options.look ?? "auto" });
  React.useLayoutEffect(() => {
    latest.current = { grounds, look: options.look ?? "auto" };
  });
  const colors = React.useCallback((next: ThemeName) => comingColors(next, latest.current.grounds), []);
  const apply = React.useCallback(
    (next: ThemeName) => {
      if (typeof document !== "undefined") remember();
      setTheme(next);
    },
    [setTheme],
  );
  const change = useThemeTransition({ theme: options.theme ?? page, setTheme: apply, colors, host, keep: options.keep });
  const { go, prepare: ready } = change;

  const reveal = React.useCallback(
    (next: ThemeName, origin: RevealOrigin, look?: RevealLook) => {
      go(next, (look ?? latest.current.look) as LookChoice, origin instanceof Element ? { currentTarget: origin } : (origin as Press | Origin));
    },
    [go],
  );
  /** Call on pointerdown: with a mouse, a picture look is taken and the page changed under it before the click. */
  const prepare = React.useCallback((next: ThemeName, press: React.PointerEvent | PointerEvent, look?: RevealLook) => ready(next, (look ?? latest.current.look) as LookChoice, press), [ready]);

  return {
    reveal,
    prepare,
    /** The theme asked for. It moves on the frame of the tap, so a control can show it at once. */
    target: change.target,
    /** True while a change plays. */
    busy: change.busy,
    /** The layer the lines over the page are drawn in. Render it once. */
    ring: React.createElement("div", {
      ref: host,
      "aria-hidden": true,
      "data-slot": "theme-reveal",
      "data-active": change.busy ? "" : undefined,
      className: "pointer-events-none fixed inset-0 z-[2147483646] hidden data-active:block",
    }),
  };
}
