import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

/** Short patterns tuned to read as distinct taps on Android hardware. On an iPhone each pulse is one tick. */
export const HAPTIC_PATTERNS = {
  selection: [8],
  light: [12],
  medium: [24],
  heavy: [40],
  success: [12, 60, 24],
  warning: [24, 80, 24],
  error: [36, 50, 36, 50, 36],
} as const satisfies Record<string, readonly number[]>;

export type HapticPreset = keyof typeof HAPTIC_PATTERNS;
export type HapticPattern = HapticPreset | number | readonly number[];

/** How this device gives haptics on the web: `navigator.vibrate`, the iPhone's switch tick, or not at all. */
export type HapticSupport = "vibrate" | "switch" | "none";

type Activation = { isActive: boolean; hasBeenActive: boolean };
const activation = () => (typeof navigator === "undefined" ? undefined : (navigator as Navigator & { userActivation?: Activation }).userActivation);

/** Android and its kin: `navigator.vibrate` plays a pattern. */
export function canVibrate(): boolean {
  try {
    return typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
  } catch {
    return false;
  }
}

let switchKnown: boolean | null = null;
/**
 * An iPhone or iPad whose Safari knows the switch checkbox. Safari 18 and later play the system's selection tick when
 * one changes, which is the only haptic an iPhone gives the web.
 */
export function canSwitchTick(): boolean {
  if (typeof document === "undefined" || typeof navigator === "undefined") return false;
  if (switchKnown !== null) return switchKnown;
  const apple = navigator.maxTouchPoints > 1 && /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  switchKnown = apple && "switch" in document.createElement("input");
  return switchKnown;
}

export function hapticSupport(): HapticSupport {
  return canVibrate() ? "vibrate" : canSwitchTick() ? "switch" : "none";
}

/** Whether this device has haptics on the web at all: vibrate, or the iPhone's switch tick. */
export function hapticsSupported(): boolean {
  return hapticSupport() !== "none";
}

// ---------------------------------------------------------------- the iPhone's tick

let label: HTMLLabelElement | null = null;
const timers = new Set<ReturnType<typeof setTimeout>>();

/** Plays the system tick once, by changing a hidden switch checkbox. It plays only inside a person's own touch. */
function tick() {
  try {
    if (!label) {
      label = document.createElement("label");
      label.setAttribute("aria-hidden", "true");
      label.style.display = "none";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.tabIndex = -1;
      input.setAttribute("switch", "");
      label.appendChild(input);
      document.head.appendChild(label);
    }
    label.click();
  } catch {}
}

/**
 * Plays switch ticks at these offsets, in ms from now. The first plays in the touch; later ones may not, and a tick
 * that comes without a touch never does, so a meaning that arrives on its own has no iPhone haptic. Returns false
 * when this device has no switch tick or there is no touch to play it in.
 */
export function playTicks(offsets: readonly number[]): boolean {
  if (!offsets.length || !canSwitchTick()) return false;
  const ua = activation();
  if (ua && !ua.isActive) return false;
  for (const at of offsets) {
    if (at <= 0) tick();
    else {
      const timer = setTimeout(() => {
        timers.delete(timer);
        tick();
      }, at);
      timers.add(timer);
    }
  }
  return true;
}

/** The iPhone has one strength, so a pattern is a count of ticks: one at the start of each pulse, 100 ms apart at least. */
export function ticksOf(pattern: readonly number[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (let i = 0; i < pattern.length; i++) {
    const ms = Math.max(0, pattern[i] ?? 0);
    if (i % 2 === 0 && ms > 0) {
      const last = out[out.length - 1];
      out.push(last === undefined ? at : Math.max(at, last + 100));
    }
    at += ms;
  }
  return out;
}

/** Stops a running pattern, on both kinds of phone. */
export function stopHaptics(): void {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  try {
    if (canVibrate()) navigator.vibrate(0);
  } catch {}
}

/**
 * Vibrates with a preset or a raw pattern. On Android it plays through `navigator.vibrate`; on an iPhone with
 * Safari 18 or later each pulse is one system tick, inside a touch only. A no-op that returns false where there are
 * no haptics on the web (desktop Safari, Firefox, Electron, Tauri), before any gesture, or when the browser refuses.
 * Never throws.
 */
export function vibrate(pattern: HapticPattern): boolean {
  const p = typeof pattern === "string" ? HAPTIC_PATTERNS[pattern] : pattern;
  if (p === undefined) return false;
  const list = typeof p === "number" ? [p] : p;
  try {
    if (canVibrate()) {
      // Chrome blocks and logs vibrate() before the first user gesture; skip quietly instead.
      const ua = activation();
      if (ua && !ua.hasBeenActive) return false;
      return navigator.vibrate(typeof p === "number" ? p : [...p]);
    }
    if (!list.some((ms) => ms > 0)) {
      stopHaptics();
      return false;
    }
    return playTicks(ticksOf(list));
  } catch {
    return false;
  }
}

export type UseHaptics = {
  /** False on the server, during hydration and where the device has no haptics on the web. */
  supported: boolean;
  /** `vibrate` on Android, `switch` on an iPhone, `none` elsewhere. */
  support: HapticSupport;
  vibrate: (pattern: HapticPattern) => boolean;
  /** Stops any running pattern. */
  cancel: () => void;
};

const subscribe = () => () => {};
const getServerSnapshot = (): HapticSupport => "none";

/** Haptic feedback through navigator.vibrate or the iPhone's switch tick, with feature detection. `enabled: false` turns every call into a no-op. */
export function useHaptics({ enabled = true }: { enabled?: boolean } = {}): UseHaptics {
  const support = React.useSyncExternalStore(subscribe, hapticSupport, getServerSnapshot);
  return React.useMemo(
    () => ({
      supported: support !== "none",
      support,
      vibrate: (pattern: HapticPattern) => (enabled ? vibrate(pattern) : false),
      cancel: stopHaptics,
    }),
    [support, enabled],
  );
}
