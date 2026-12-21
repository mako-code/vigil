"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";

/**
 * Every signal that should make glass, blur and grain opaque. High contrast and forced colors count too,
 * because translucency lowers contrast in exactly the modes people choose to raise it.
 */
const QUERIES = ["(prefers-reduced-transparency: reduce)", "(prefers-contrast: more)", "(forced-colors: active)"];

function lists(): MediaQueryList[] {
  return QUERIES.map((q) => window.matchMedia(q));
}

function getSnapshot(): boolean {
  const root = document.documentElement;
  if (root.getAttribute("data-transparency") === "reduced" || root.getAttribute("data-contrast") === "more") return true;
  return lists().some((m) => m.matches);
}

function subscribe(onChange: () => void) {
  const mqls = lists();
  for (const m of mqls) m.addEventListener("change", onChange);
  // EtroProvider writes its transparency and contrast switches to <html>, so watch the attributes too.
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-transparency", "data-contrast"] });
  return () => {
    for (const m of mqls) m.removeEventListener("change", onChange);
    observer.disconnect();
  };
}

/**
 * True when surfaces should be opaque: the OS asks for reduced transparency, the app sets
 * `data-transparency="reduced"` on <html>, or high contrast or forced colors are on. Follows live changes.
 */
export function useReducedTransparency(): boolean {
  return React.useSyncExternalStore(subscribe, getSnapshot, () => false);
}
