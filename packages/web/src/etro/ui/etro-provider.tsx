"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { MotionConfig } from "motion/react";
import { originOf, playChange, pointerOf, recentPress, relay, resolveLook, type EffectId, type Origin, type Press, type Relay, type Session } from "@/etro/lib/transition-engine";
import {
  DEFAULT_PARADIGM,
  MotionPreferencesContext,
  useSystemReducedMotion,
  type MotionPreferences,
  type Paradigm,
} from "@/etro/lib/motion";
import { defineMessages, msg } from "@/etro/lib/etro-locale";

/** etro-provider's words in German, keyed by the English it writes. Components that show them look them up here. */
defineMessages("etro-provider", {
  de: {
    "Small": "Klein",
    "Default": "Standard",
    "Large": "Groß",
    "Larger": "Größer",
    "Compact": "Kompakt",
    "Cozy": "Gemütlich",
    "Comfortable": "Bequem",
  },
});

type AppParadigm = Exclude<Paradigm, "reduced">;

/**
 * Etro's color pairs. Each sets the two touches: what you chose (`--mark`) and the system at work (`--signal`).
 * Tide is Etro's own, lavender and teal. The pairs ship in etro-pairs, which this provider brings, so any of them applies on `data-palette`.
 * Every one is built and proven by Etro's generatePair, in three tiers: balanced, muted and vivid.
 */
export const PALETTES = [
  "tide", "lagoon", "copper", "dusk", "garnet", "marigold", "fern", "harbor", "iris", "plum", "bloom",
  "haze", "seaglass", "clay", "rosewood", "sand", "sage", "slate", "heather", "graphite", "stone",
  "current", "reef", "kiln", "crimson", "saffron", "meadow", "jade", "azure", "cobalt", "orchid", "fuchsia",
] as const;
export type Palette = (typeof PALETTES)[number];

/** Text size steps. Every Etro size is in rem, so the root's font size scales the whole interface. */
export const TEXT_SIZES = {
  small: { label: msg("Small"), percent: 87.5 },
  default: { label: msg("Default"), percent: 100 },
  large: { label: msg("Large"), percent: 112.5 },
  larger: { label: msg("Larger"), percent: 125 },
} as const;
export type TextSize = keyof typeof TEXT_SIZES;

/** Density steps: a row's height and the inset beside each cell, in px, as `--etro-row` and `--etro-cell` on the root. */
export const DENSITY_STEPS = {
  compact: { label: msg("Compact"), row: 28, cell: 8 },
  cozy: { label: msg("Cozy"), row: 36, cell: 12 },
  comfortable: { label: msg("Comfortable"), row: 44, cell: 16 },
} as const;
export type Density = keyof typeof DENSITY_STEPS;

/** Open spacing is WCAG 1.4.12's text spacing, on every word under the root. */
export type Spacing = "default" | "open";

export type EtroProviderProps = {
  children: React.ReactNode;
  /** Motion temperament for the whole interface. Defaults to "balanced". */
  paradigm?: AppParadigm;
  defaultParadigm?: AppParadigm;
  onParadigmChange?: (paradigm: AppParadigm) => void;
  /** In-app motion switch. "reduce" forces reduced motion regardless of the OS. */
  motion?: "system" | "reduce";
  defaultMotion?: "system" | "reduce";
  onMotionChange?: (motion: "system" | "reduce") => void;
  /** "more" applies the high-contrast theme even when the OS does not ask for it. */
  contrast?: "system" | "more";
  /** "reduced" makes glass, blur and grain opaque, for engines that lack the media query. */
  transparency?: "system" | "reduced";
  /**
   * Row heights for lists and tables, as `--etro-row` and `--etro-cell` on the root: 44, 36 or 28px. "compact" also
   * sets 13px UI text for dense desktop apps.
   */
  density?: Density;
  /** Scales every Etro size through the root's font size: 87.5%, 100%, 112.5% or 125%. */
  textSize?: TextSize;
  /** "open" applies WCAG 1.4.12's text spacing to every word: letter spacing 0.12em, word spacing 0.16em, line height 1.5. */
  spacing?: Spacing;
  /** The color pair for everything beneath it. Left out, a nested provider keeps its parent's pair. */
  palette?: Palette;
  defaultPalette?: Palette;
  onPaletteChange?: (palette: Palette) => void;
  /** The pairs this app offers. A picker inside the provider shows these. Defaults to all 32. */
  palettes?: readonly Palette[];
  /**
   * Plays a change of contrast, density, text size, spacing or color pair across the page, through
   * `transition-engine`, instead of switching at once. True takes the default looks; an object names the look per
   * change. A preview of a pair, a paradigm and transparency always change at once.
   */
  transition?: boolean | ProviderLooks;
};

/**
 * How a pair change plays. Ink spreads the new pair from the swatch as a circle. Relay hands it to each part marked
 * `data-etro-scope`, one a frame, nearest first, so no frame restyles the whole page: the phone's form. Stipple inks
 * the page again through a dither in four ticks, for a change of strength alone. Auto is Ink with a mouse or a key
 * and Relay on touch.
 */
export type PaletteLook = "auto" | "ink" | "relay" | "stipple" | EffectId;
/** The look for each kind of change. */
export type ProviderLooks = {
  /** Default "auto". */
  palette?: PaletteLook;
  /** Default "tighten": the stronger page is ruled across the old one a line at a time, in four ticks. */
  contrast?: EffectId;
  /** For density, text size and spacing. Default "density": parts marked `data-etro-share` travel to their new place and size. */
  density?: EffectId;
};
const DEFAULT_LOOKS: Required<ProviderLooks> = { palette: "auto", contrast: "tighten", density: "density" };

/** How a pair change asked for through `setPalette` should play: from where, and in which look. */
export type PaletteIntent = { at?: Origin | Element | Press | null; look?: PaletteLook };

function useControlled<T>(value: T | undefined, defaultValue: T, onChange?: (v: T) => void) {
  const [inner, setInner] = React.useState(defaultValue);
  const current = value ?? inner;
  const set = React.useCallback(
    (v: T) => {
      if (value === undefined) setInner(v);
      onChange?.(v);
    },
    [value, onChange],
  );
  return [current, set] as const;
}

type RootAttributes = Record<"data-paradigm" | "data-contrast" | "data-transparency" | "data-density" | "data-palette" | "data-text-size" | "data-spacing", string | null>;

/**
 * Every mounted provider registers here with its nesting depth. The deepest one owns the <html> attributes,
 * so a nested provider (a demo, a preview pane) applies while it is mounted and hands control back to its
 * parent when it unmounts, instead of wiping the page-level preference.
 */
const mounted = new Map<symbol, { depth: number; attrs: RootAttributes }>();

/** The one rule open spacing needs, gated by the root attribute. Added once, the first time any provider asks for it. */
const SPACING_RULE = ':root[data-spacing="open"] body :where(*) { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; line-height: 1.5 !important; }';

function ensureSpacingRule() {
  if (document.querySelector("style[data-etro-spacing]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-etro-spacing", "");
  style.textContent = SPACING_RULE;
  document.head.appendChild(style);
}

function applyRootAttributes() {
  let owner: { depth: number; attrs: RootAttributes } | undefined;
  for (const entry of mounted.values()) if (!owner || entry.depth >= owner.depth) owner = entry;
  const root = document.documentElement;
  const names: (keyof RootAttributes)[] = ["data-paradigm", "data-contrast", "data-transparency", "data-density", "data-palette", "data-text-size", "data-spacing"];
  for (const name of names) {
    const value = owner?.attrs[name] ?? null;
    if (value === null) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
  // Text size and density are values, not switches: the root's font size, and the row and inset tokens. A page that
  // never asks for them keeps its own root styles untouched.
  const size = owner?.attrs["data-text-size"] as TextSize | null | undefined;
  if (size) {
    root.style.fontSize = `${TEXT_SIZES[size].percent}%`;
    wrote.size = true;
  } else if (wrote.size) {
    root.style.removeProperty("font-size");
    wrote.size = false;
  }
  const density = (owner?.attrs["data-density"] ?? null) as Density | null;
  if (density) {
    root.style.setProperty("--etro-row", `${DENSITY_STEPS[density].row}px`);
    root.style.setProperty("--etro-cell", `${DENSITY_STEPS[density].cell}px`);
    wrote.density = true;
  } else if (wrote.density) {
    root.style.removeProperty("--etro-row");
    root.style.removeProperty("--etro-cell");
    wrote.density = false;
  }
  if (owner?.attrs["data-spacing"]) ensureSpacingRule();
}

/** What the providers have written to the root's own style, so they only ever take back what they wrote. */
const wrote = { size: false, density: false };

const DepthContext = React.createContext(0);

type PaletteState = {
  /** The chosen pair, or null when none is named and the theme's default draws. */
  palette: Palette | null;
  /** Chooses a pair. With `how`, a provider with `transition` plays it from that place, in that look. */
  setPalette: (palette: Palette, how?: PaletteIntent) => void;
  /** A pair on show while a picker is pointed at or focused, or null. It changes what is drawn, never the choice. */
  preview: Palette | null;
  previewPalette: (palette: Palette | null) => void;
  /** The pairs the app offers. */
  palettes: readonly Palette[];
};
const PaletteContext = React.createContext<PaletteState | null>(null);

/** Layout effects only in the browser, where there is a page to write. */
const useLayout = typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

/** What a change of root attributes is, for choosing its look. */
function kindOf(a: RootAttributes, b: RootAttributes): "palette" | "contrast" | "density" | null {
  if (a["data-palette"] !== b["data-palette"]) return "palette";
  if (a["data-contrast"] !== b["data-contrast"]) return "contrast";
  if (a["data-density"] !== b["data-density"] || a["data-text-size"] !== b["data-text-size"] || a["data-spacing"] !== b["data-spacing"]) return "density";
  return null;
}

type Running = { to: string; from: string; session?: Session; relay?: Relay; land: () => void };

/**
 * Registers this provider's root attributes and writes them, in a layout effect, so a change made inside
 * `flushSync` lands on <html> before it returns: under a transition's picture, never a frame after it. With
 * `play`, a change of pair, contrast or density plays through `transition-engine`, and the write is its `apply`.
 */
function useRootAttributes(attrs: RootAttributes, play?: (from: RootAttributes, to: RootAttributes, write: (a: RootAttributes) => void) => boolean) {
  const depth = React.useContext(DepthContext);
  const id = React.useMemo(() => Symbol("etro-provider"), []);
  const key = JSON.stringify(attrs);
  const latest = React.useRef(play);
  latest.current = play;
  const written = React.useRef<RootAttributes | null>(null);
  /** True while this provider is the deepest one mounted, so its preferences are the ones on <html>. */
  const owns = React.useCallback(() => {
    const mine = mounted.get(id);
    return !!mine && [...mounted.values()].every((entry) => entry.depth <= mine.depth);
  }, [id]);
  useLayout(() => {
    return () => {
      mounted.delete(id);
      written.current = null;
      applyRootAttributes();
    };
  }, [id]);
  useLayout(() => {
    const next = JSON.parse(key) as RootAttributes;
    const write = (a: RootAttributes) => {
      mounted.set(id, { depth, attrs: a });
      written.current = a;
      applyRootAttributes();
    };
    const from = written.current;
    if (from && owns() && latest.current?.(from, next, write)) return;
    write(next);
  }, [id, depth, key, owns]);
  return { depth, owns };
}

/** How far the page dips when the paradigm changes, before it comes back together. */
export const SETTLE_DIP = 0.88;

/** The display preferences the nearest provider applies: text size, spacing and density. */
export type DisplayState = { textSize: TextSize; spacing: Spacing; density: Density };
const DisplayContext = React.createContext<DisplayState>({ textSize: "default", spacing: "default", density: "comfortable" });

/** The text size, spacing and density the nearest EtroProvider applies. */
export function useDisplay(): DisplayState {
  return React.useContext(DisplayContext);
}

/**
 * Sets Etro's motion, contrast, transparency, density, text size, spacing and color pair preferences on <html> so
 * every component's CSS tokens follow them, and shares them with components through context.
 */
export function EtroProvider({
  children,
  paradigm: paradigmProp,
  defaultParadigm = DEFAULT_PARADIGM as AppParadigm,
  onParadigmChange,
  motion: motionProp,
  defaultMotion = "system",
  onMotionChange,
  contrast = "system",
  transparency = "system",
  density = "comfortable",
  textSize = "default",
  spacing = "default",
  palette: paletteProp,
  defaultPalette,
  onPaletteChange,
  palettes = PALETTES,
  transition = false,
}: EtroProviderProps) {
  const [paradigm, setParadigm] = useControlled(paradigmProp, defaultParadigm, onParadigmChange);
  const [motion, setMotion] = useControlled(motionProp, defaultMotion, onMotionChange);
  const systemReduced = useSystemReducedMotion();
  const reduced = systemReduced || motion === "reduce";

  const parentPalette = React.useContext(PaletteContext);
  const [ownPalette, setPalette] = useControlled<Palette | undefined>(paletteProp, defaultPalette, onPaletteChange as ((v: Palette | undefined) => void) | undefined);
  // A provider that names no pair keeps the one above it, so a nested provider for a preview leaves the page's pair.
  const palette = ownPalette ?? parentPalette?.palette ?? null;
  const [preview, previewPalette] = React.useState<Palette | null>(null);
  // What is drawn: this provider's preview, else its own pair, else whatever its parent is drawing.
  const drawn = preview ?? ownPalette ?? parentPalette?.preview ?? parentPalette?.palette ?? null;

  const effective: Paradigm = reduced ? "reduced" : paradigm;
  const looks = transition ? { ...DEFAULT_LOOKS, ...(transition === true ? {} : transition) } : null;
  const intent = React.useRef<{ palette: Palette; at: Origin; look: PaletteLook; touch: boolean } | null>(null);
  const running = React.useRef<Running | null>(null);
  const lastProp = React.useRef(paletteProp);
  const propChanged = lastProp.current !== paletteProp;
  lastProp.current = paletteProp;
  React.useEffect(() => () => running.current?.land(), []);

  /** Plays a change of the root attributes, or says it should be written at once. */
  const play = (from: RootAttributes, to: RootAttributes, write: (a: RootAttributes) => void): boolean => {
    const kind = looks ? kindOf(from, to) : null;
    const [a, b] = [JSON.stringify(from), JSON.stringify(to)];
    const now = running.current;
    // A change asked for again while one plays: back to where it came from turns it round, its own end sends it on.
    if (now?.session && b === now.from) return now.session.reverse(), true;
    if (now?.session && b === now.to) return now.session.forward(), true;
    now?.land();
    if (!looks || !kind) return false;
    const wish = intent.current;
    intent.current = null;
    const pair = to["data-palette"];
    // A pair on show while a picker is pointed at changes at once; a pair chosen, or set by the app, plays.
    if (kind === "palette" && !(wish && wish.palette === pair) && !propChanged) return false;
    const press = recentPress();
    const at = wish?.at ?? press ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const touch = wish?.touch ?? press?.pointerType === "touch";
    const choice = kind === "palette" ? (wish?.look ?? looks.palette) : kind === "contrast" ? looks.contrast : looks.density;
    const still = effective === "reduced";
    if (kind === "palette" && pair && (choice === "relay" || (choice === "auto" && touch)) && !still) {
      const mine: Running = { from: a, to: b, land: () => {} };
      const r = relay({ root: document.body, at, attribute: "data-palette", value: pair, commit: () => write(to) });
      mine.relay = r;
      mine.land = () => {
        r.cancel();
        write(to);
        if (running.current === mine) running.current = null;
      };
      running.current = mine;
      void r.done.then(() => {
        if (running.current === mine) running.current = null;
      });
      return true;
    }
    const look: EffectId = choice === "ink" ? "iris" : choice === "relay" ? "iris" : resolveLook(choice === "auto" ? "iris" : choice, null);
    const mine: Running = { from: a, to: b, land: () => mine.session?.finish() };
    mine.session = playChange({
      look,
      from: a,
      to: b,
      update: () => write(to),
      revert: () => write(from),
      at,
      share: kind === "density" ? document.body : null,
      reduced: still,
      after: () => {
        if (running.current === mine) running.current = null;
      },
    });
    running.current = mine;
    return true;
  };

  const { depth } = useRootAttributes(
    {
      "data-paradigm": effective,
      "data-contrast": contrast === "more" ? "more" : null,
      "data-transparency": transparency === "reduced" ? "reduced" : null,
      // Comfortable is the theme's own; the other steps are named on the root.
      "data-density": density === "comfortable" ? null : density,
      "data-palette": drawn,
      "data-text-size": textSize === "default" ? null : textSize,
      "data-spacing": spacing === "open" ? "open" : null,
    },
    looks ? play : undefined,
  );
  const display = React.useMemo<DisplayState>(() => ({ textSize, spacing, density }), [textSize, spacing, density]);

  // A new paradigm retunes every spring beneath the provider at once. The page itself holds still: it once dipped
  // and came back together, which read as a flash on every change.

  const value = React.useMemo<MotionPreferences>(
    () => ({ paradigm, motion, setParadigm, setMotion }),
    [paradigm, motion, setParadigm, setMotion],
  );

  const choosePalette = React.useCallback(
    (p: Palette, how?: PaletteIntent) => {
      if (how) {
        const press = recentPress();
        const at = how.at ? originOf(how.at) : (press ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 });
        const touch = how.at && !(how.at instanceof Element) ? pointerOf(how.at) === "touch" : press?.pointerType === "touch";
        intent.current = { palette: p, at, look: how.look ?? "auto", touch: !!touch };
      }
      (setPalette as (p: Palette) => void)(p);
    },
    [setPalette],
  );
  const paletteState = React.useMemo<PaletteState>(
    () => ({ palette, setPalette: choosePalette, preview, previewPalette, palettes }),
    [palette, choosePalette, preview, palettes],
  );

  return (
    <DepthContext.Provider value={depth + 1}>
      <MotionPreferencesContext.Provider value={value}>
        <PaletteContext.Provider value={paletteState}>
          <DisplayContext.Provider value={display}>
            <MotionConfig reducedMotion={reduced ? "always" : "user"}>{children}</MotionConfig>
          </DisplayContext.Provider>
        </PaletteContext.Provider>
      </MotionPreferencesContext.Provider>
    </DepthContext.Provider>
  );
}

/**
 * The color pair from the nearest EtroProvider, and a way to change it. `palette` is null when no provider names one,
 * which draws the theme's default pair. Outside a provider it is null and `setPalette` does nothing.
 */
export function usePalette(): PaletteState {
  return React.useContext(PaletteContext) ?? NO_PALETTE;
}
const NO_PALETTE: PaletteState = { palette: null, setPalette: () => {}, preview: null, previewPalette: () => {}, palettes: PALETTES };

/** Read and change motion preferences from anywhere inside EtroProvider. */
export function useMotionPreferences(): MotionPreferences {
  const ctx = React.useContext(MotionPreferencesContext);
  if (!ctx) throw new Error("useMotionPreferences must be used inside <EtroProvider>");
  return ctx;
}
