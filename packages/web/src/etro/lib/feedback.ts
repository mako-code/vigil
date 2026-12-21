"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { hapticsSupported } from "@/etro/hooks/use-haptics";
import { soundEngine, type Meaning, type SoundSettings } from "@/etro/lib/sound-engine";

/**
 * Felt feedback: Etro's sounds and haptics behind one call, for the five events most controls need. It is a thin call
 * into `sound-engine`, so it shares its settings, its gates and its one audio context. Both channels are off until a
 * person turns them on, and neither is ever the only signal. The visual change must land on the same frame.
 */
export type FeedbackEvent = "press" | "tick" | "success" | "error" | "warning";

/** Each event as the sound map's meaning: a press, a digit's roll, the seal, coming undone and the warning. */
export const FEEDBACK_MEANINGS: Record<FeedbackEvent, Meaning> = {
  press: "press",
  tick: "roll",
  success: "seal",
  error: "undone",
  warning: "warning",
};

export type FeedbackPreferences = {
  /** Etro's sounds through Web Audio. */
  sound: boolean;
  /** Haptics through navigator.vibrate, or the switch tick on an iPhone. */
  haptics: boolean;
  /** Volume, 0 to 1. */
  volume: number;
};

export const DEFAULT_FEEDBACK_PREFERENCES: FeedbackPreferences = Object.freeze({ sound: false, haptics: false, volume: 0.6 });

let last: { from: SoundSettings; prefs: FeedbackPreferences } | null = null;

/**
 * The current preferences: the sound settings' switches and volume. They live in `etro-sound` with the rest of the
 * sound settings; a preference stored under the old `etro-feedback` key is read once and moved there. On the server,
 * and before anything is stored, both channels are off.
 */
export function getFeedbackPreferences(): FeedbackPreferences {
  if (typeof window === "undefined") return DEFAULT_FEEDBACK_PREFERENCES;
  const s = soundEngine.getSettings();
  if (last?.from === s) return last.prefs;
  const prefs = { sound: s.sound, haptics: s.haptics, volume: s.volume };
  last = { from: s, prefs };
  return prefs;
}

/** Changes and stores the preferences. Call it from the control a person used, so sound can start right away. */
export function setFeedbackPreferences(next: Partial<FeedbackPreferences>): void {
  soundEngine.set(next);
}

/** The feedback preferences, kept in sync across components and tabs. */
export function useFeedbackPreferences(): FeedbackPreferences {
  return React.useSyncExternalStore(soundEngine.subscribe, getFeedbackPreferences, () => DEFAULT_FEEDBACK_PREFERENCES);
}

/** What this device can do, so a settings screen can hide a switch that would do nothing. */
export function feedbackSupport(): { sound: boolean; haptics: boolean } {
  if (typeof window === "undefined") return { sound: false, haptics: false };
  return {
    sound: "AudioContext" in window || "webkitAudioContext" in window,
    haptics: hapticsSupported(),
  };
}

/**
 * Plays felt feedback for an event: its sound and its haptic, each only if the person turned it on. press is a soft
 * wooden tick with glass; tick is a digit's roll, for detents; success is the seal; error is coming undone, a soft
 * falling third; warning is one note, twice.
 */
export function feedback(event: FeedbackEvent): void {
  if (typeof window === "undefined") return;
  soundEngine.play(FEEDBACK_MEANINGS[event], { haptic: true });
}
