import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

function subscribe(onChange: () => void) {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

const getSnapshot = () => typeof document === "undefined" || document.visibilityState !== "hidden";
const getServerSnapshot = () => true;

/**
 * True while the page is visible: false when the tab is in the background, the window is minimised
 * or the screen is locked. Visible on the server. Use it to pause polling, loops and timers.
 */
export function usePageVisibility(): boolean {
  return React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
