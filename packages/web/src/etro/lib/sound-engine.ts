import { canVibrate, playTicks, stopHaptics, vibrate, type HapticSupport } from "@/etro/hooks/use-haptics";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

/**
 * Etro's sound and haptics: one sound and one haptic for each meaning, made in the browser from glass, wood and air,
 * tuned to the color pair, and off by default. No audio files: the whole set is a few kilobytes of patches.
 *
 * - The meaning map: 23 meanings, each with a patch, a haptic, a tier and what the eye sees at the same moment.
 * - The synth: schedules a patch on any audio context, live or offline, so a waveform is drawn from what is heard.
 * - The engine: settings, the gates every sound passes, one AudioContext made only after a touch, voices, and an
 *   optional recorded source read from a manifest the app serves.
 *
 * The gates, in order, for every sound that is not an audition:
 * 1. sound is on (it is off until a person turns it on) and the volume is above zero;
 * 2. a person has touched, clicked or typed on the page, and the audio context is ready: none exists before that,
 *    and it is made just after the press frame, never inside it;
 * 3. the page is visible;
 * 4. the meaning's tier is allowed: under "fewer sounds" (on with reduced motion, by default) only outcomes play;
 *    typing and the long-wait heartbeat need their own switch as well;
 * 5. the same meaning did not just play (each has a minimum gap).
 * An audition (a Play button on a sound board) skips 1 and 4 and can start the context in that first gesture.
 */

// ---------------------------------------------------------------- the meaning map

export type Meaning =
  | "press"
  | "release"
  | "toggle-on"
  | "toggle-off"
  | "select"
  | "focus"
  | "drag-start"
  | "snap"
  | "drop"
  | "seal"
  | "undone"
  | "warning"
  | "arrival"
  | "sent"
  | "delete"
  | "undo"
  | "sheet-open"
  | "sheet-close"
  | "page"
  | "roll"
  | "type"
  | "time-out"
  | "heartbeat";

/** Partial sets. glass: a free bar's inharmonic series. bell: a struck bell's hum, prime, tierce, quint and nominal. */
export type ToneSet = "glass" | "bell" | "round" | "pure";

export type ToneLayer = {
  k: "tone";
  /** Semitones from the mood's root. */
  n: number;
  /** Start offset, ms. */
  at?: number;
  gain: number;
  /** Attack, ms. For a reversed tone, the swell. */
  attack?: number;
  /** Time to fall silent, ms. Higher partials fall faster, as in struck glass. */
  decay: number;
  set?: ToneSet;
  /** How many partials of the set to use. Fewer is rounder. */
  partials?: number;
  /** A pitch glide: semitones, over ms. */
  glide?: readonly [semitones: number, ms: number];
  /** Played backwards: it swells and is cut, the sound of time running back. */
  reverse?: boolean;
  /** Takes the mood's bloom interval in place of `n`. */
  bloom?: boolean;
};

export type AirLayer = {
  k: "air";
  at?: number;
  gain: number;
  attack?: number;
  decay: number;
  /** Filter frequency in Hz, before the mood's and the tweak's brightness. */
  band: number;
  /** Where the filter sweeps to over the layer, Hz. */
  to?: number;
  q?: number;
  shape?: "band" | "low" | "high";
};

export type Layer = ToneLayer | AirLayer;

export type Patch = {
  layers: readonly Layer[];
  /** A lowpass on the whole voice, Hz, scaled by brightness: distance. */
  lp?: number;
};

/**
 * outcome: what happened to work or data. Plays under "fewer sounds".
 * touch: an answer to the hand. Dropped under "fewer sounds", where the motion and the press already answer.
 * texture: the quiet grain of moving through the interface. Dropped under "fewer sounds".
 */
export type Tier = "outcome" | "touch" | "texture";

/** A haptic: an Android vibrate pattern (on, off, on, ms) and the iPhone's switch ticks, as start offsets in ms. */
export type Haptic = { android: readonly number[]; ios: readonly number[] };

export type Group = "touch" | "drag" | "work" | "actions" | "space";

export type MeaningSpec = {
  id: Meaning;
  /** The meaning's name, as captions show it. */
  label: string;
  group: Group;
  tier: Tier;
  /** Off until a person turns it on separately, even with sound on. */
  optional?: "typing" | "heartbeat";
  /** What a person sees when it plays, so no sound is the only way the meaning is told. */
  seen: string;
  patch: Patch;
  haptic: Haptic;
  /** Plays of this meaning closer than this are dropped, ms. */
  gap: number;
};

export const MEANINGS: readonly MeaningSpec[] = [
  { id: "press", label: "Press", group: "touch", tier: "touch", gap: 18,
    seen: "The surface snaps down toward the contact.",
    patch: { layers: [{ k: "air", gain: 0.7481, attack: 0.4, decay: 14, band: 2600, q: 5 }, { k: "tone", n: 0, gain: 0.2244, attack: 1.2, decay: 55, set: "glass", partials: 3 }] },
    haptic: { android: [8], ios: [0] } },
  { id: "release", label: "Release", group: "touch", tier: "touch", gap: 18,
    seen: "The surface springs back to rest.",
    patch: { layers: [{ k: "air", gain: 0.2536, attack: 0.3, decay: 8, band: 4200, q: 6 }, { k: "tone", n: 7, gain: 0.0792, attack: 1, decay: 26, set: "pure" }] },
    haptic: { android: [4], ios: [] } },
  { id: "toggle-on", label: "Toggle on", group: "touch", tier: "touch", gap: 30,
    seen: "The thumb crosses and the fill pours in behind it.",
    patch: { layers: [{ k: "air", gain: 0.2872, attack: 0.4, decay: 12, band: 2000, q: 4 }, { k: "tone", n: -5, gain: 0.0547, attack: 1, decay: 40, set: "glass", partials: 2 }, { k: "tone", n: 7, at: 34, gain: 0.0821, attack: 1.5, decay: 70, set: "glass", partials: 3 }] },
    haptic: { android: [10], ios: [0] } },
  { id: "toggle-off", label: "Toggle off", group: "touch", tier: "touch", gap: 30,
    seen: "The thumb crosses back and the fill drains.",
    patch: { layers: [{ k: "air", gain: 0.2638, attack: 0.4, decay: 12, band: 1600, q: 4 }, { k: "tone", n: 0, gain: 0.0586, attack: 1, decay: 35, set: "glass", partials: 2 }, { k: "tone", n: -5, at: 30, gain: 0.0733, attack: 1.5, decay: 60, set: "round" }], lp: 4200 },
    haptic: { android: [6], ios: [0] } },
  { id: "select", label: "Select", group: "touch", tier: "touch", gap: 30,
    seen: "The chip travels and seats on the choice.",
    patch: { layers: [{ k: "air", gain: 0.2625, attack: 0.3, decay: 6, band: 5000, q: 8 }, { k: "tone", n: 12, gain: 0.1531, attack: 1, decay: 30, set: "glass", partials: 2 }] },
    haptic: { android: [6], ios: [0] } },
  { id: "focus", label: "Focus moves", group: "touch", tier: "texture", gap: 45,
    seen: "The focus ring draws round the next control.",
    patch: { layers: [{ k: "air", gain: 0.3903, attack: 0.3, decay: 7, band: 3800, q: 10 }, { k: "tone", n: 19, gain: 0.0426, attack: 1, decay: 14, set: "pure" }] },
    haptic: { android: [], ios: [] } },
  { id: "drag-start", label: "Drag start", group: "drag", tier: "touch", gap: 60,
    seen: "The row lifts and its shadow appears.",
    patch: { layers: [{ k: "air", gain: 0.3368, attack: 22, decay: 70, band: 900, to: 2400, q: 1.6 }, { k: "tone", n: 0, gain: 0.0459, attack: 18, decay: 60, set: "pure", glide: [2, 60] }] },
    haptic: { android: [12], ios: [0] } },
  { id: "snap", label: "Snap", group: "drag", tier: "touch", gap: 30,
    seen: "The rows below make room by one slot.",
    patch: { layers: [{ k: "air", gain: 1.0075, attack: 0.3, decay: 9, band: 3000, q: 7 }, { k: "tone", n: 12, gain: 0.096, attack: 0.8, decay: 16, set: "pure" }] },
    haptic: { android: [5], ios: [0] } },
  { id: "drop", label: "Drop", group: "drag", tier: "touch", gap: 60,
    seen: "The row settles into its new place.",
    patch: { layers: [{ k: "air", gain: 0.7063, attack: 1, decay: 30, band: 700, q: 0.7, shape: "low" }, { k: "tone", n: -12, gain: 0.1695, attack: 2, decay: 110, set: "glass", partials: 3 }, { k: "tone", n: -5, at: 18, gain: 0.0494, attack: 2, decay: 80, set: "pure" }] },
    haptic: { android: [16], ios: [0] } },
  { id: "seal", label: "Seal", group: "work", tier: "outcome", gap: 120,
    seen: "A line closes round the button and the status says done.",
    patch: { layers: [{ k: "air", gain: 0.06, attack: 2, decay: 40, band: 6000, q: 3 }, { k: "tone", n: 0, gain: 0.13, attack: 2, decay: 380, set: "glass" }, { k: "tone", n: 7, bloom: true, at: 70, gain: 0.11, attack: 3, decay: 520, set: "glass" }, { k: "tone", n: 24, at: 70, gain: 0.014, attack: 2, decay: 160, set: "pure" }], lp: 7000 },
    haptic: { android: [10, 70, 18], ios: [0, 110] } },
  { id: "undone", label: "Coming undone", group: "work", tier: "outcome", gap: 120,
    seen: "The work stops or unwinds, and the words say what failed.",
    patch: { layers: [{ k: "tone", n: -7, gain: 0.12, attack: 3, decay: 140, set: "round" }, { k: "tone", n: -10, at: 85, gain: 0.13, attack: 3, decay: 240, set: "round" }, { k: "air", gain: 0.1, attack: 10, decay: 160, band: 1400, to: 500, q: 1.2 }], lp: 3000 },
    haptic: { android: [24, 60, 24, 60, 24], ios: [0, 90, 180] } },
  { id: "warning", label: "Warning", group: "work", tier: "outcome", gap: 200,
    seen: "The field takes the warning line and says what to fix.",
    patch: { layers: [{ k: "tone", n: -5, gain: 0.11, attack: 1.5, decay: 80, set: "glass", partials: 3 }, { k: "tone", n: -5, at: 120, gain: 0.1, attack: 1.5, decay: 110, set: "glass", partials: 3 }] },
    haptic: { android: [18, 90, 18], ios: [0, 140] } },
  { id: "arrival", label: "Notification", group: "work", tier: "outcome", gap: 400,
    seen: "The new row arrives at the top and the count rolls.",
    patch: { layers: [{ k: "air", gain: 0.05, attack: 1, decay: 20, band: 3000, q: 2 }, { k: "tone", n: -12, gain: 0.12, attack: 6, decay: 420, set: "bell" }], lp: 2600 },
    haptic: { android: [8, 120, 8], ios: [] } },
  { id: "time-out", label: "Time running out", group: "work", tier: "outcome", gap: 200,
    seen: "The time line drains and the seconds count down.",
    patch: { layers: [{ k: "air", gain: 1.2773, attack: 0.5, decay: 25, band: 1100, q: 6 }, { k: "tone", n: -9, gain: 0.2484, attack: 1, decay: 45, set: "round" }] },
    haptic: { android: [6], ios: [] } },
  { id: "heartbeat", label: "Long wait", group: "work", tier: "texture", optional: "heartbeat", gap: 1500,
    seen: "The status mark's ring breathes while work runs.",
    patch: { layers: [{ k: "tone", n: -24, gain: 0.0482, attack: 8, decay: 70, set: "round" }, { k: "tone", n: -24, at: 160, gain: 0.0301, attack: 8, decay: 60, set: "round" }], lp: 900 },
    haptic: { android: [], ios: [] } },
  { id: "sent", label: "Message sent", group: "actions", tier: "outcome", gap: 120,
    seen: "The form folds into its sent state.",
    patch: { layers: [{ k: "air", gain: 0.6325, attack: 10, decay: 90, band: 1200, to: 5200, q: 1.4 }, { k: "tone", n: 7, at: 30, gain: 0.1581, attack: 1, decay: 50, set: "pure", glide: [5, 40] }] },
    haptic: { android: [10], ios: [0] } },
  { id: "delete", label: "Delete", group: "actions", tier: "outcome", gap: 120,
    seen: "The row collapses and the undo slot opens.",
    patch: { layers: [{ k: "air", gain: 2.0671, attack: 1, decay: 40, band: 500, q: 0.8, shape: "low" }, { k: "tone", n: -17, gain: 0.3758, attack: 2, decay: 90, set: "round", glide: [-3, 80] }], lp: 2400 },
    haptic: { android: [20], ios: [0] } },
  { id: "undo", label: "Undo", group: "actions", tier: "outcome", gap: 120,
    seen: "The row comes back to where it was.",
    patch: { layers: [{ k: "tone", n: 0, gain: 0.0874, attack: 70, decay: 70, set: "glass", partials: 3, reverse: true }, { k: "air", gain: 0.0635, attack: 60, decay: 8, band: 2400, q: 3 }] },
    haptic: { android: [6, 40, 10], ios: [0] } },
  { id: "sheet-open", label: "Sheet opens", group: "space", tier: "touch", gap: 120,
    seen: "The sheet presents from its edge and the page dims.",
    patch: { layers: [{ k: "air", gain: 0.1515, attack: 50, decay: 90, band: 500, to: 1800, q: 0.9 }, { k: "tone", n: -12, gain: 0.0185, attack: 40, decay: 90, set: "pure" }] },
    haptic: { android: [8], ios: [0] } },
  { id: "sheet-close", label: "Sheet closes", group: "space", tier: "touch", gap: 120,
    seen: "The sheet returns to its edge and the dim lifts.",
    patch: { layers: [{ k: "air", gain: 0.1824, attack: 20, decay: 90, band: 1800, to: 600, q: 0.9 }] },
    haptic: { android: [5], ios: [] } },
  { id: "page", label: "Page transition", group: "space", tier: "texture", gap: 150,
    seen: "The view changes and the tab line glides.",
    patch: { layers: [{ k: "air", gain: 0.0464, attack: 60, decay: 130, band: 800, to: 3200, q: 0.6 }], lp: 5000 },
    haptic: { android: [], ios: [] } },
  { id: "roll", label: "Number roll", group: "space", tier: "texture", gap: 24,
    seen: "The digits that changed turn on their wheels.",
    patch: { layers: [{ k: "air", gain: 0.506, attack: 0.3, decay: 5, band: 3400, q: 9 }, { k: "tone", n: 19, gain: 0.0316, attack: 0.5, decay: 10, set: "pure" }] },
    haptic: { android: [], ios: [] } },
  { id: "type", label: "Typing", group: "space", tier: "texture", optional: "typing", gap: 28,
    seen: "The character appears at the caret.",
    patch: { layers: [{ k: "air", gain: 0.2432, attack: 0.3, decay: 9, band: 1800, q: 2 }] },
    haptic: { android: [], ios: [] } },
];

export const MEANING: Record<Meaning, MeaningSpec> = Object.fromEntries(MEANINGS.map((m) => [m.id, m])) as Record<Meaning, MeaningSpec>;

// ---------------------------------------------------------------- moods

export type MoodId = "tide" | "copper" | "dusk" | "lagoon" | "iris" | "bloom";

/**
 * Each color pair tunes the set a little: its root (MIDI), the interval the seal blooms to, how bright the glass is
 * and how high the air sits. Tide is Etro's own lavender and teal and the reference.
 */
export type Mood = {
  id: string;
  root: number;
  /** The seal's bloom, in semitones above the root. */
  bloom: number;
  bright: number;
  air: number;
};

/** The six tuned moods. Every other color pair takes the nearest of these by hue, brighter or softer by its tier. */
export const MOODS: Record<MoodId, Mood> = {
  tide: { id: "tide", root: 88, bloom: 7, bright: 1, air: 1 },
  copper: { id: "copper", root: 86, bloom: 7, bright: 0.85, air: 0.92 },
  dusk: { id: "dusk", root: 85, bloom: 5, bright: 0.75, air: 0.85 },
  lagoon: { id: "lagoon", root: 90, bloom: 7, bright: 1.1, air: 1.1 },
  iris: { id: "iris", root: 87, bloom: 9, bright: 1.05, air: 1 },
  bloom: { id: "bloom", root: 89, bloom: 4, bright: 0.95, air: 1.05 },
};

/** The registry's other color pairs: the tuned mood nearest their hue, and their tier. */
const PAIR_MOODS: Record<string, readonly [MoodId, "muted" | "balanced" | "vivid"]> = {
  garnet: ["dusk", "balanced"],
  marigold: ["bloom", "balanced"],
  fern: ["lagoon", "balanced"],
  harbor: ["tide", "balanced"],
  plum: ["iris", "balanced"],
  haze: ["tide", "muted"],
  seaglass: ["lagoon", "muted"],
  clay: ["copper", "muted"],
  rosewood: ["dusk", "muted"],
  sand: ["bloom", "muted"],
  sage: ["lagoon", "muted"],
  slate: ["tide", "muted"],
  heather: ["iris", "muted"],
  graphite: ["tide", "muted"],
  stone: ["copper", "muted"],
  current: ["tide", "vivid"],
  reef: ["lagoon", "vivid"],
  kiln: ["copper", "vivid"],
  crimson: ["dusk", "vivid"],
  saffron: ["bloom", "vivid"],
  meadow: ["lagoon", "vivid"],
  jade: ["lagoon", "vivid"],
  azure: ["tide", "vivid"],
  cobalt: ["tide", "vivid"],
  orchid: ["iris", "vivid"],
  fuchsia: ["bloom", "vivid"],
};

/** Whether a name is a color pair the sounds can be tuned to. */
export const isMood = (name: string) => name in MOODS || name in PAIR_MOODS;

/** The tuning for a color pair, by its name. An unknown name is Tide. */
export function moodFor(pair: string | null | undefined): Mood {
  if (pair && pair in MOODS) return MOODS[pair as MoodId];
  const near = pair ? PAIR_MOODS[pair] : undefined;
  if (!near) return MOODS.tide;
  const [base, tier] = near;
  const k = tier === "vivid" ? 1.08 : tier === "muted" ? 0.9 : 1;
  const m = MOODS[base];
  return { id: pair!, root: m.root + (tier === "vivid" ? 1 : tier === "muted" ? -1 : 0), bloom: m.bloom, bright: m.bright * k, air: m.air * k };
}

export const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

// ---------------------------------------------------------------- tweaks

/** A change to one sound: pitch in semitones, length and brightness as factors, level in dB. */
export type Tweak = { pitch: number; length: number; bright: number; level: number };
export const NO_TWEAK: Tweak = Object.freeze({ pitch: 0, length: 1, bright: 1, level: 0 });

/** The patch with a tweak folded in, as a person would copy it. */
export function tunedPatch(patch: Patch, t: Tweak): Patch {
  const k = Math.pow(10, t.level / 20);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return {
    ...(patch.lp ? { lp: Math.round(patch.lp * t.bright) } : null),
    layers: patch.layers.map((l) =>
      l.k === "tone"
        ? { ...l, n: round(l.n + t.pitch), gain: round(l.gain * k), decay: round(l.decay * t.length), ...(l.reverse && l.attack ? { attack: round(l.attack * t.length) } : null) }
        : { ...l, gain: round(l.gain * k), decay: round(l.decay * t.length), band: Math.round(l.band * t.bright), ...(l.to ? { to: Math.round(l.to * t.bright) } : null) },
    ),
  };
}

/** How long a patch lasts, ms, the tails included. */
export function patchLength(patch: Patch, t: Tweak = NO_TWEAK): number {
  let end = 0;
  for (const l of patch.layers) end = Math.max(end, (l.at ?? 0) + (l.attack ?? 1) * (l.k === "tone" && l.reverse ? t.length : 1) + l.decay * t.length);
  return Math.ceil(end + 20);
}

// ---------------------------------------------------------------- the synth

/** Partials as ratio, level and decay scale. Higher partials fall faster, as in struck glass. */
const SETS: Record<ToneSet, readonly (readonly [number, number, number])[]> = {
  // A free-free bar: the inharmonic series of a glass rod or a chime.
  glass: [
    [1, 1, 1],
    [2.756, 0.3, 0.5],
    [5.404, 0.11, 0.28],
    [8.933, 0.04, 0.16],
  ],
  // A struck bell: hum, prime, tierce, quint, nominal and two above. The hum outlasts the strike.
  bell: [
    [0.5, 0.25, 1.4],
    [1, 1, 1],
    [1.19, 0.35, 0.7],
    [1.5, 0.2, 0.55],
    [2, 0.42, 0.45],
    [2.51, 0.12, 0.3],
    [3.01, 0.06, 0.2],
  ],
  round: [
    [1, 1, 1],
    [2.01, 0.12, 0.5],
  ],
  pure: [[1, 1, 1]],
};

export type Render = {
  mood: Mood;
  tweak: Tweak;
  /** When to start, in the context's time. */
  when: number;
  /** 0 to 1: raises pitch up to three semitones, for time running out. */
  urgency?: number;
  /** Semitones added to every tone, for a digit's place in a roll. */
  step?: number;
  /** Where in the noise to start, 0 to 1. Offline renders use 0 so a waveform is the same every time. */
  grain?: number;
  /** Random pitch spread in semitones, for typing. */
  spread?: number;
};

export type Scheduled = { out: GainNode; sources: AudioScheduledSourceNode[]; end: number };

const noise = new WeakMap<BaseAudioContext, AudioBuffer>();

/** One second of white noise, the same samples in every context, so an offline render matches the live sound. */
function noiseOf(ac: BaseAudioContext): AudioBuffer {
  let buf = noise.get(ac);
  if (buf) return buf;
  buf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
  const data = buf.getChannelData(0);
  let s = 0x9e3779b9;
  for (let i = 0; i < data.length; i++) {
    // mulberry32
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    data[i] = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }
  noise.set(ac, buf);
  return buf;
}

const nyquist = (ac: BaseAudioContext) => Math.min(16000, ac.sampleRate / 2.2);
const clampHz = (ac: BaseAudioContext, f: number) => Math.min(nyquist(ac), Math.max(30, f));
const sec = (x: number) => x / 1000;

/** Schedules `patch` into `dest`. Returns the voice's output, its sources and when it falls silent. */
export function schedule(ac: BaseAudioContext, dest: AudioNode, patch: Patch, r: Render): Scheduled {
  const { mood, tweak } = r;
  const out = ac.createGain();
  out.gain.value = Math.pow(10, tweak.level / 20);
  let tail: AudioNode = out;
  if (patch.lp) {
    const lp = ac.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = clampHz(ac, patch.lp * mood.bright * tweak.bright);
    lp.Q.value = 0.5;
    out.connect(lp);
    tail = lp;
  }
  tail.connect(dest);

  const sources: AudioScheduledSourceNode[] = [];
  const shift = tweak.pitch + (r.urgency ?? 0) * 3 + (r.step ?? 0) + (r.spread ? (Math.random() * 2 - 1) * r.spread : 0);
  const root = hz(mood.root);
  let end = r.when;

  for (const layer of patch.layers) {
    const start = r.when + sec(layer.at ?? 0);
    const decay = sec(layer.decay * tweak.length);
    if (layer.k === "tone") {
      const n = (layer.bloom ? mood.bloom : layer.n) + shift;
      const base = root * Math.pow(2, n / 12);
      const swell = sec((layer.attack ?? 1) * (layer.reverse ? tweak.length : 1));
      const set = SETS[layer.set ?? "glass"].slice(0, layer.partials ?? 99);
      for (const [ratio, level, scale] of set) {
        const f = base * ratio;
        if (f > nyquist(ac)) continue;
        const osc = ac.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, start);
        if (layer.glide) osc.frequency.exponentialRampToValueAtTime(clampHz(ac, f * Math.pow(2, layer.glide[0] / 12)), start + sec(layer.glide[1] * tweak.length));
        const env = ac.createGain();
        const peak = layer.gain * level;
        let stop: number;
        if (layer.reverse) {
          // Swells over the attack on an exponential, the shape of a decay played backwards, then is cut.
          env.gain.setValueAtTime(0.0001, start);
          env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * (0.4 + 0.6 * scale)), start + swell);
          env.gain.linearRampToValueAtTime(0, start + swell + 0.012);
          stop = start + swell + 0.014;
        } else {
          stop = start + swell + decay * scale;
          env.gain.setValueAtTime(0, start);
          env.gain.linearRampToValueAtTime(peak, start + swell);
          env.gain.exponentialRampToValueAtTime(0.0001, stop);
        }
        osc.connect(env).connect(out);
        osc.start(start);
        osc.stop(stop + 0.01);
        sources.push(osc);
        end = Math.max(end, stop + 0.01);
      }
    } else {
      const src = ac.createBufferSource();
      src.buffer = noiseOf(ac);
      src.loop = true;
      const filter = ac.createBiquadFilter();
      filter.type = layer.shape === "low" ? "lowpass" : layer.shape === "high" ? "highpass" : "bandpass";
      const bright = mood.air * tweak.bright;
      const f0 = clampHz(ac, layer.band * bright);
      filter.frequency.setValueAtTime(f0, start);
      const attack = sec(layer.attack ?? 0.5);
      if (layer.to) filter.frequency.exponentialRampToValueAtTime(clampHz(ac, layer.to * bright), start + attack + decay);
      filter.Q.value = layer.q ?? 1;
      const env = ac.createGain();
      const stop = start + attack + decay;
      env.gain.setValueAtTime(0, start);
      env.gain.linearRampToValueAtTime(layer.gain, start + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, stop);
      src.connect(filter).connect(env).connect(out);
      src.start(start, (r.grain ?? Math.random()) * 0.9);
      src.stop(stop + 0.01);
      sources.push(src);
      end = Math.max(end, stop + 0.01);
    }
  }
  const last = sources[sources.length - 1];
  if (last) last.onended = () => out.disconnect();
  return { out, sources, end };
}

/** The limiter every voice goes through, so overlapping sounds never clip. */
export function limiter(ac: BaseAudioContext): DynamicsCompressorNode {
  const c = ac.createDynamicsCompressor();
  c.threshold.value = -14;
  c.knee.value = 10;
  c.ratio.value = 6;
  c.attack.value = 0.002;
  c.release.value = 0.12;
  return c;
}

type OfflineCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;
const offlineCtor = () =>
  typeof window === "undefined" ? undefined : ((window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: OfflineCtor }).webkitOfflineAudioContext) as OfflineCtor | undefined);

/** Renders a patch offline into samples, through the same limiter, at unit volume. Null where there is no Web Audio. */
export async function renderOffline(patch: Patch, r: Omit<Render, "when" | "grain">, lengthMs: number, sampleRate = 24000): Promise<Float32Array | null> {
  const Ctor = offlineCtor();
  if (!Ctor) return null;
  const frames = Math.max(1, Math.ceil((lengthMs / 1000) * sampleRate));
  const ac = new Ctor(1, frames, sampleRate);
  const lim = limiter(ac);
  lim.connect(ac.destination);
  schedule(ac, lim, patch, { ...r, when: 0, grain: 0 });
  const buf = await ac.startRendering();
  return buf.getChannelData(0);
}

// ---------------------------------------------------------------- haptics

/**
 * Plays a meaning's haptic: its Android pattern through `navigator.vibrate`, or its iPhone ticks through the switch
 * checkbox, inside a touch only. Returns which way it went, or "none". Never throws.
 */
export function playHaptic(h: Haptic): HapticSupport {
  if (canVibrate()) return h.android.length && vibrate(h.android) ? "vibrate" : "none";
  return playTicks(h.ios) ? "switch" : "none";
}

// ---------------------------------------------------------------- settings

export type SoundSource = "synth" | "recorded";

export type SoundSettings = {
  sound: boolean;
  haptics: boolean;
  /** 0 to 1. Loudness follows its square, so the slider feels even. */
  volume: number;
  /** Fewer sounds: only outcomes. "system" follows reduced motion. */
  fewer: "system" | "on" | "off";
  typing: boolean;
  heartbeat: boolean;
  /** A color pair's name, or "pair" to follow the pair the page shows. */
  mood: string;
  source: SoundSource;
  tweaks: Partial<Record<Meaning, Tweak>>;
};

export const DEFAULT_SOUND_SETTINGS: SoundSettings = Object.freeze({
  sound: false,
  haptics: false,
  volume: 0.6,
  fewer: "system",
  typing: false,
  heartbeat: false,
  mood: "pair",
  source: "synth",
  tweaks: {},
}) as SoundSettings;

/** Where the browser keeps a person's choices, and where the five-event feedback kept them before. */
export const SOUND_STORAGE_KEY = "etro-sound";
const OLD_KEY = "etro-feedback";

/** Any value, as settings: unknown fields dropped, numbers clamped, everything off that is not on. */
export function sanitizeSoundSettings(v: unknown): SoundSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const vol = typeof o.volume === "number" && Number.isFinite(o.volume) ? Math.min(1, Math.max(0, o.volume)) : DEFAULT_SOUND_SETTINGS.volume;
  const tweaks: SoundSettings["tweaks"] = {};
  if (o.tweaks && typeof o.tweaks === "object") {
    for (const [k, t] of Object.entries(o.tweaks as Record<string, unknown>)) {
      if (!(k in MEANING) || !t || typeof t !== "object") continue;
      const x = t as Record<string, unknown>;
      const num = (n: unknown, d: number, lo: number, hi: number) => (typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d);
      tweaks[k as Meaning] = { pitch: num(x.pitch, 0, -12, 12), length: num(x.length, 1, 0.25, 3), bright: num(x.bright, 1, 0.25, 3), level: num(x.level, 0, -24, 12) };
    }
  }
  return {
    sound: o.sound === true,
    haptics: o.haptics === true,
    volume: vol,
    fewer: o.fewer === "on" || o.fewer === "off" ? o.fewer : "system",
    typing: o.typing === true,
    heartbeat: o.heartbeat === true,
    mood: typeof o.mood === "string" && (o.mood === "pair" || isMood(o.mood)) ? o.mood : "pair",
    source: o.source === "recorded" ? "recorded" : "synth",
    tweaks,
  };
}

const sameSettings = (a: SoundSettings, b: SoundSettings) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- events

export type SoundPlayed = {
  kind: "sound";
  meaning: Meaning;
  source: SoundSource;
  /** In the context's clock, s. */
  start: number;
  end: number;
  ctx: BaseAudioContext;
  audition: boolean;
};
export type HapticFelt = { kind: "haptic"; meaning: Meaning; how: HapticSupport; audition: boolean };
/** The page asked for a meaning, whether or not anything played: for captions that show what a page would have said. */
export type SoundAsked = { kind: "asked"; meaning: Meaning; audition: boolean };
export type SoundEvent = SoundPlayed | HapticFelt | SoundAsked;

export type PlayOptions = {
  /** A person asked to hear this one sound: skips the on switch and the tier. */
  audition?: boolean;
  source?: SoundSource;
  /** 0 to 1, for time running out. */
  urgency?: number;
  /** Semitones, for a digit's place. */
  step?: number;
  /** Start later, in ms, on the audio clock. */
  delay?: number;
  /** Also play the meaning's haptic, if haptics are on. */
  haptic?: boolean;
};

// ---------------------------------------------------------------- recorded textures

export type TextureEntry = { name: Meaning; file: string; ms?: number; bytes?: number };
export type TextureManifest = { files: TextureEntry[] };

// ---------------------------------------------------------------- the engine

type AudioSessionNav = Navigator & { audioSession?: { type: string }; userActivation?: { isActive: boolean; hasBeenActive: boolean } };

const MAX_VOICES = 8;
const IDLE_MS = 60_000;
const REDUCED = "(prefers-reduced-motion: reduce)";
const GESTURES = ["pointerdown", "pointerup", "keydown", "touchend", "click"] as const;

export class SoundEngine {
  private own: SoundSettings = DEFAULT_SOUND_SETTINGS;
  private loaded = false;
  /** Settings the app holds, when it holds them. The engine then writes nothing of its own. */
  private held: SoundSettings | null = null;
  private onHeldChange: ((next: SoundSettings) => void) | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly events = new Set<(e: SoundEvent) => void>();

  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private voices: { out: GainNode; end: number }[] = [];
  private lastAt = new Map<Meaning, number>();
  private lastAsked = new Map<Meaning, number>();
  private idle: ReturnType<typeof setTimeout> | null = null;
  private holds = 0;
  private touched = false;
  private warming = false;
  private wired = false;
  private patches: Partial<Record<Meaning, Patch>> = {};

  /** The app's own motion switch. The system's reduced motion and EtroProvider's root attribute are read live. */
  appReduced = false;

  private manifestUrl: string | null = null;
  manifest: TextureManifest | null = null;
  private manifestLoad: Promise<TextureManifest | null> | null = null;
  private buffers = new Map<Meaning, Promise<AudioBuffer | null>>();
  private ready = new Map<Meaning, AudioBuffer>();

  constructor() {
    this.wire();
  }

  /**
   * Listens for a person's first touch, click or key, and primes the audio in each gesture while sound is on. Every
   * listener is passive and does nothing while sound is off.
   */
  private wire() {
    if (this.wired || typeof window === "undefined") return;
    this.wired = true;
    const mark = () => (this.touched = true);
    for (const t of ["pointerdown", "keydown", "touchstart"]) window.addEventListener(t, mark, { capture: true, passive: true });
    // WebKit lets audio start only inside a person's own event, so every gesture primes; priming does nothing unless
    // sound is on. A press on, or focus reaching, a control marked data-sound-warm (a Sound switch, a Play button)
    // makes the context after that frame, so the first sound is ready by the time the press lands.
    const prime = () => this.prime();
    const warm = (e: Event) => e.target instanceof Element && e.target.closest("[data-sound-warm]") && this.warm();
    for (const t of GESTURES) window.addEventListener(t, prime, { capture: true, passive: true });
    window.addEventListener("pointerdown", warm, { capture: true, passive: true });
    document.addEventListener("focusin", warm, { capture: true, passive: true });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.suspend();
    });
    window.addEventListener("storage", (e) => {
      if (this.held || (e.key !== SOUND_STORAGE_KEY && e.key !== null)) return;
      this.own = this.read();
      this.emit();
    });
  }

  // ---------------------------------------------------------------- settings

  /** The browser's own settings. The five-event feedback's old preference is read once and moved here. */
  private read(): SoundSettings {
    try {
      const raw = window.localStorage.getItem(SOUND_STORAGE_KEY);
      if (raw) return sanitizeSoundSettings(JSON.parse(raw));
      const old = window.localStorage.getItem(OLD_KEY);
      if (!old) return DEFAULT_SOUND_SETTINGS;
      const parsed = JSON.parse(old) as Record<string, unknown>;
      const moved = sanitizeSoundSettings({ sound: parsed.sound, haptics: parsed.haptics, volume: parsed.volume });
      window.localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(moved));
      window.localStorage.removeItem(OLD_KEY);
      return moved;
    } catch {
      return DEFAULT_SOUND_SETTINGS;
    }
  }

  getSettings = (): SoundSettings => {
    if (this.held) return this.held;
    if (typeof window === "undefined") return DEFAULT_SOUND_SETTINGS;
    if (!this.loaded) {
      this.loaded = true;
      this.own = this.read();
      this.wire();
    }
    return this.own;
  };

  /**
   * Hands the settings to the app: `settings` is the source and `onChange` hears every change a person makes. Pass
   * null to give them back to the browser's own store.
   */
  control(settings: SoundSettings | null, onChange?: (next: SoundSettings) => void) {
    const was = this.getSettings();
    this.held = settings ? sanitizeSoundSettings(settings) : null;
    this.onHeldChange = settings ? (onChange ?? null) : null;
    const now = this.getSettings();
    if (!sameSettings(was, now)) {
      this.apply(was, now);
      this.emit();
    }
  }

  /** Call it from the control a person used, so that turning sound on can start the audio in the same gesture. */
  set = (next: Partial<SoundSettings>) => {
    const was = this.getSettings();
    const merged = sanitizeSoundSettings({ ...was, ...next });
    if (sameSettings(was, merged)) return;
    if (this.held) {
      // The app holds the settings: the change shows at once and the app hears it.
      this.held = merged;
      this.onHeldChange?.(merged);
    } else {
      this.own = merged;
      try {
        window.localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(merged));
      } catch {}
    }
    this.apply(was, merged);
    this.emit();
  };

  private apply(was: SoundSettings, now: SoundSettings) {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(now.volume * now.volume, this.ctx.currentTime, 0.015);
    if (now.sound && !was.sound) this.prime();
    if (!now.sound && was.sound) this.silence();
    if (!now.haptics && was.haptics) stopHaptics();
  }

  subscribe = (fn: () => void) => {
    this.wire();
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private emit() {
    for (const l of this.listeners) l();
  }

  /** Hears every sound that plays and every haptic that is felt, for captions. Returns the unsubscribe. */
  onEvent(fn: (e: SoundEvent) => void) {
    this.events.add(fn);
    return () => void this.events.delete(fn);
  }
  private tell(e: SoundEvent) {
    for (const l of this.events) l(e);
  }

  tweakOf(m: Meaning): Tweak {
    return this.getSettings().tweaks[m] ?? NO_TWEAK;
  }

  /** Replaces meanings' patches, such as a tuned set the app ships. A meaning left out keeps Etro's own. */
  setPatches(patches: Partial<Record<Meaning, Patch>> | undefined) {
    this.patches = patches ?? {};
  }

  patchOf(m: Meaning): Patch {
    return this.patches[m] ?? MEANING[m].patch;
  }

  /** The tuning sounds play in now: the chosen pair, or the pair the page shows. */
  mood(): Mood {
    const chosen = this.getSettings().mood;
    if (chosen !== "pair") return moodFor(chosen);
    return moodFor(typeof document === "undefined" ? null : document.documentElement.getAttribute("data-palette"));
  }

  // ---------------------------------------------------------------- gates

  /** True once a person has touched, clicked or typed on the page. */
  interacted(): boolean {
    if (typeof navigator === "undefined") return false;
    const ua = (navigator as AudioSessionNav).userActivation;
    return this.touched || !!ua?.hasBeenActive;
  }

  /** Fewer sounds is on: by choice, or by reduced motion when following the system. */
  fewer(): boolean {
    const f = this.getSettings().fewer;
    if (f !== "system") return f === "on";
    if (this.appReduced || typeof window === "undefined") return this.appReduced;
    return document.documentElement.getAttribute("data-paradigm") === "reduced" || window.matchMedia(REDUCED).matches;
  }

  /** Whether a meaning plays under the current settings, before the on switch and the clock. */
  allows(m: Meaning): boolean {
    const spec = MEANING[m];
    const s = this.getSettings();
    if (spec.optional === "typing" && !s.typing) return false;
    if (spec.optional === "heartbeat" && !s.heartbeat) return false;
    return spec.tier === "outcome" || !this.fewer();
  }

  // ---------------------------------------------------------------- audio

  /**
   * The shared context, made only after a person has interacted. iOS: the session is ambient, so the ring/silent
   * switch mutes it and it mixes with whatever else is playing rather than stopping it.
   */
  private context(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof window === "undefined" || !this.interacted()) return null;
    const nav = navigator as AudioSessionNav;
    try {
      if (nav.audioSession) nav.audioSession.type = "ambient";
    } catch {}
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    try {
      this.ctx = new AC({ latencyHint: "interactive" });
    } catch {
      return null;
    }
    const s = this.getSettings();
    this.master = this.ctx.createGain();
    this.master.gain.value = s.volume * s.volume;
    this.master.connect(limiter(this.ctx)).connect(this.ctx.destination);
    return this.ctx;
  }

  /** Whether the audio context exists yet. None does before a person's first touch, click or key. */
  hasContext(): boolean {
    return this.ctx !== null;
  }

  /**
   * Makes the context just after the current frame is painted, so its one slow step (Chromium starts its audio service
   * with the first context) never lands in the frame of a press or a toggle. A context made outside a gesture starts
   * suspended; `prime` resumes it in the gesture that follows.
   */
  warm = () => {
    this.wire();
    if (this.ctx || this.warming || typeof window === "undefined" || !this.interacted()) return;
    this.warming = true;
    requestAnimationFrame(() =>
      setTimeout(() => {
        this.warming = false;
        this.context();
      }, 0),
    );
  };

  /**
   * Called in a person's own event while sound is on: resumes the context and plays one silent sample, which is what
   * WebKit needs to let a context run. Nothing is heard. With no context yet, it warms one instead.
   */
  prime = () => {
    if (!this.getSettings().sound && !this.ctx) return;
    const ac = this.ctx;
    if (!ac) return this.warm();
    if (ac.state !== "running") void ac.resume().catch(() => {});
    try {
      const b = ac.createBuffer(1, 1, ac.sampleRate);
      const src = ac.createBufferSource();
      src.buffer = b;
      src.connect(ac.destination);
      src.start();
    } catch {}
  };

  private suspend() {
    if (this.ctx && this.ctx.state === "running") void this.ctx.suspend().catch(() => {});
  }

  /** Stops every voice at once, for sound being turned off mid-sound. */
  private silence() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const v of this.voices) {
      v.out.gain.cancelScheduledValues(now);
      v.out.gain.setTargetAtTime(0, now, 0.008);
    }
    this.voices = [];
  }

  /** Keeps the context awake while work that will end in a sound is running. Returns the release. */
  hold(): () => void {
    this.holds++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.holds--;
      this.armIdle();
    };
  }

  private armIdle() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.holds === 0 && this.voices.every((v) => !this.ctx || v.end < this.ctx.currentTime)) this.suspend();
    }, IDLE_MS);
  }

  /** Plays a meaning's sound. Returns what played and when, or null when a gate said no. */
  play(m: Meaning, o: PlayOptions = {}): SoundPlayed | null {
    if (typeof window === "undefined") return null;
    const s = this.getSettings();
    // Asked once per gap, so a press heard by two bridges is one caption.
    const now = performance.now();
    if (now - (this.lastAsked.get(m) ?? -Infinity) >= MEANING[m].gap) {
      this.lastAsked.set(m, now);
      this.tell({ kind: "asked", meaning: m, audition: !!o.audition });
    }
    if (o.haptic) this.feel(m, { audition: o.audition });
    if (!o.audition && (!s.sound || !this.allows(m))) return null;
    if (s.volume <= 0 || !this.interacted() || document.visibilityState !== "visible") return null;
    // Keep ordinary feedback off the press frame. An explicit Play request
    // must work even when the click beats the deferred warm-up.
    const ac = o.audition ? this.context() : this.ctx;
    if (!ac) {
      this.warm();
      return null;
    }
    if (ac.state !== "running") void ac.resume().catch(() => {});
    const spec = MEANING[m];
    const when = ac.currentTime + 0.004 + (o.delay ?? 0) / 1000;
    const last = this.lastAt.get(m) ?? -Infinity;
    if (!o.audition && (when - last) * 1000 < spec.gap) return null;
    this.lastAt.set(m, when);

    this.voices = this.voices.filter((v) => v.end > ac.currentTime);
    while (this.voices.length >= MAX_VOICES) {
      const v = this.voices.shift()!;
      v.out.gain.cancelScheduledValues(ac.currentTime);
      v.out.gain.setTargetAtTime(0, ac.currentTime, 0.006);
    }

    const source = o.source ?? s.source;
    const mood = this.mood();
    let tweak = this.tweakOf(m);
    let voice: { out: GainNode; end: number } | null = source === "recorded" ? this.playRecorded(ac, m, mood.root, tweak, when) : null;
    const heard: SoundSource = voice ? "recorded" : "synth";
    if (!voice) {
      // Each key a little apart, so a run of typing never sounds like a machine.
      if (m === "type") tweak = { ...tweak, bright: tweak.bright * Math.pow(2, (Math.random() * 2 - 1) * 0.22) };
      voice = schedule(ac, this.master!, this.patchOf(m), { mood, tweak, when, urgency: o.urgency, step: o.step });
    }
    this.voices.push(voice);
    this.armIdle();
    const played: SoundPlayed = { kind: "sound", meaning: m, source: heard, start: when, end: voice.end, ctx: ac, audition: !!o.audition };
    this.tell(played);
    return played;
  }

  /** Plays a meaning's haptic. Off unless haptics are on, except for an audition. */
  feel(m: Meaning, o: { audition?: boolean } = {}): HapticSupport {
    const s = this.getSettings();
    if (!o.audition && (!s.haptics || !this.allowsHaptic(m))) return "none";
    const how = playHaptic(MEANING[m].haptic);
    this.tell({ kind: "haptic", meaning: m, how, audition: !!o.audition });
    return how;
  }

  /** Haptics follow the same tiers as sound under "fewer". */
  private allowsHaptic(m: Meaning) {
    return MEANING[m].tier === "outcome" || !this.fewer();
  }

  // ---------------------------------------------------------------- recorded

  /**
   * Where the recorded textures' manifest is: a JSON file the app serves, `{ files: [{ name, file }] }`, with each
   * file's path relative to it. Null turns the recorded source off, and the synthesized set plays.
   */
  setManifest(url: string | null | undefined) {
    const next = url ?? null;
    if (next === this.manifestUrl) return;
    this.manifestUrl = next;
    this.manifest = null;
    this.manifestLoad = null;
    this.buffers.clear();
    this.ready.clear();
    this.emit();
  }

  /** The textures' manifest, or null when the app gave none or it lists nothing. Loaded once. */
  loadManifest(): Promise<TextureManifest | null> {
    const url = this.manifestUrl;
    if (!url || typeof fetch === "undefined") return Promise.resolve(null);
    this.manifestLoad ??= fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<TextureManifest>) : null))
      .then((m) => (m && Array.isArray(m.files) && m.files.length ? m : null))
      .catch(() => null)
      .then((m) => {
        if (this.manifestUrl === url) {
          this.manifest = m;
          this.emit();
        }
        return m;
      });
    return this.manifestLoad;
  }

  hasTexture(m: Meaning) {
    return !!this.manifest?.files.some((f) => f.name === m);
  }

  /**
   * A texture's samples, decoded by an offline context so that no live audio exists before a person interacts. An
   * AudioBuffer is not tied to the context that decoded it.
   */
  texture(m: Meaning): Promise<AudioBuffer | null> {
    let p = this.buffers.get(m);
    if (p) return p;
    const entry = this.manifest?.files.find((f) => f.name === m);
    if (!entry || !this.manifestUrl) return Promise.resolve(null);
    const href = new URL(entry.file, new URL(this.manifestUrl, window.location.href)).href;
    p = fetch(href)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((data) => {
        const Ctor = offlineCtor();
        if (!data || !Ctor) return null;
        const ac = new Ctor(1, 1, 44100);
        return new Promise<AudioBuffer | null>((resolve) => {
          // The callback form: older WebKit has no promise from decodeAudioData.
          ac.decodeAudioData(data, resolve, () => resolve(null));
        });
      })
      .catch(() => null)
      .then((buffer) => {
        // Reading a waveform has already done the decoding. Share that work
        // with playback, unless the app changed manifests while we waited.
        if (buffer && this.buffers.get(m) === p) this.ready.set(m, buffer);
        return buffer;
      });
    this.buffers.set(m, p);
    return p;
  }

  /** Starts decoding every texture, so the first play of each is not late. */
  warmTextures() {
    for (const f of this.manifest?.files ?? []) void this.texture(f.name);
  }

  private playRecorded(ac: AudioContext, m: Meaning, root: number, tweak: Tweak, when: number) {
    const buf = this.ready.get(m);
    if (!buf) {
      void this.texture(m);
      return null;
    }
    const src = ac.createBufferSource();
    src.buffer = buf;
    // A mood and a tweak move the recording's pitch the way they move the synthesized tones.
    src.playbackRate.value = Math.pow(2, (root - MOODS.tide.root + tweak.pitch) / 12) / Math.max(0.25, tweak.length);
    const out = ac.createGain();
    out.gain.value = Math.pow(10, tweak.level / 20);
    src.connect(out).connect(this.master!);
    src.start(when);
    src.onended = () => out.disconnect();
    return { out, end: when + buf.duration / src.playbackRate.value };
  }
}

/** The page's one engine. */
export const soundEngine = new SoundEngine();
