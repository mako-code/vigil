import { boundsOf, compilePath, equalizePaths, formatPath, lerpNumbers, mapPath, pathPoints, structureMismatch, type Point } from "@/etro/lib/icon-path";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

/**
 * The shapes Etro icons are made of. A glyph is a list of parts drawn on a 24 unit grid. A family of forms is
 * the same strokes in several states, stroke k of one state becoming stroke k of the next. A stroke a state
 * does not have rests as a mote: every point at one place, faded out.
 */

/** Strokes keep their centre lines inside this box of the 24 unit grid, as lucide's do. */
export const SAFE_AREA = { min: 2, max: 22 } as const;

export const ICON_MOTIONS = ["draw", "nudge", "lift", "turn", "fill", "bloom", "breathe", "dissolve"] as const;

/** The verbs any icon can play. `morph`, the ninth, belongs to MorphIcon and a family of forms. */
export type IconMotion = (typeof ICON_MOTIONS)[number];

// ---------------------------------------------------------------- glyphs

/** How one part of a glyph moves when the glyph plays its own verb. Distances are grid units. */
export type PartMotion = {
  /**
   * `draw` writes the stroke on. `there` goes to a pose and comes back. `arrive` starts from a pose and
   * settles. `hold` keeps the pose for as long as the icon is held on. While it is on, `pulse` goes to the
   * pose and back again and again, and `loop` turns.
   */
  fx: "draw" | "there" | "arrive" | "hold" | "pulse" | "loop";
  x?: number;
  y?: number;
  /** Degrees, about `origin`. */
  rotate?: number;
  /** One number, or [x, y] to stretch one way. `hold` takes one number. */
  scale?: number | readonly [number, number];
  /** The opacity of the pose. */
  opacity?: number;
  /** The point the part turns and scales about. Defaults to the centre of the grid. */
  origin?: Point;
  /** Its place in the order. Each step waits 90 ms longer. */
  order?: number;
};

export type IconPart = {
  d: string;
  /** Painted solid instead of stroked, in every style. */
  fill?: boolean;
  /** Whether the fill style paints the part solid. Left unset, a stroke that closes on itself is solid. */
  solid?: boolean;
  /** The part the glyph is about: teal in duotone, a step higher in isometric. Left unset, it is the part that moves. */
  accent?: boolean;
  /** A resting opacity below 1, for a part that sits back. */
  dim?: number;
  /** The part is a gauge: the icon's `progress` sets how much of the stroke is drawn. */
  gauge?: boolean;
  /** The part follows a level: its height runs from this fraction to full as the icon's `progress` rises. */
  level?: number;
  motion?: PartMotion;
};

export type IconGlyph = {
  readonly name: string;
  readonly parts: readonly IconPart[];
  /** The verb the glyph plays unless told otherwise. */
  readonly motion: IconMotion;
  /** Which way `nudge` goes, as a direction on the grid: [1, 0] is right, [0, -1] is up. */
  readonly nudge?: Point;
  /** How far `turn` goes, in degrees. */
  readonly turn?: number;
};

const EDGE = 0.005;
const outside = (points: readonly Point[]) => {
  const box = boundsOf(points);
  return box.minX < SAFE_AREA.min - EDGE || box.minY < SAFE_AREA.min - EDGE || box.maxX > SAFE_AREA.max + EDGE || box.maxY > SAFE_AREA.max + EDGE;
};
const describe = (points: readonly Point[]) => {
  const box = boundsOf(points);
  return `x ${box.minX.toFixed(2)} to ${box.maxX.toFixed(2)}, y ${box.minY.toFixed(2)} to ${box.maxY.toFixed(2)}`;
};

/** What is wrong with a glyph, as sentences. Empty when it is drawn inside the safe area. */
export function checkGlyph(glyph: IconGlyph): string[] {
  const problems: string[] = [];
  if (!glyph.parts.length) problems.push(`${glyph.name}: no parts`);
  glyph.parts.forEach((part, i) => {
    const points = pathPoints(part.d);
    if (outside(points)) problems.push(`${glyph.name}: part ${i + 1} leaves the safe area (${describe(points)})`);
  });
  return problems;
}

// ---------------------------------------------------------------- forms

/** A stroke this state does not have. It rests at the point, faded out. */
export type Mote = { readonly mote: Point };
export const mote = (x: number, y: number): Mote => ({ mote: [x, y] });

export type StrokeInput = string | Mote | { d: string; fill?: boolean; opacity?: number };

export type FormInput =
  | readonly StrokeInput[]
  | {
      strokes: readonly StrokeInput[];
      /** The whole form turned about the centre, in degrees. */
      rotate?: number;
      /** The form turns for as long as it is shown: a working state. */
      spin?: boolean;
    };

export type FormStroke = { readonly d: string; readonly opacity: number; readonly fill: boolean };
export type IconForm = { readonly strokes: readonly FormStroke[]; readonly rotate: number; readonly spin: boolean };
export type IconForms<S extends string = string> = { readonly name: string; readonly states: Readonly<Record<S, IconForm>> };

const isMote = (s: StrokeInput): s is Mote => typeof s === "object" && "mote" in s;
const pathOf = (s: StrokeInput) => (typeof s === "string" ? s : isMote(s) ? null : s.d);

/**
 * Builds a family from its states. Each state lists the same strokes in the same order, in any path notation.
 * Stroke k is brought to one structure across the states, and a `mote(x, y)` stands in where a state has no
 * such stroke. `checkForms` reports what could not be matched.
 */
export function defineForms<S extends string>(name: string, states: Record<S, FormInput>): IconForms<S> {
  const keys = Object.keys(states) as S[];
  const inputs = keys.map((key) => {
    const form = states[key];
    return Array.isArray(form) ? { strokes: form as readonly StrokeInput[], rotate: 0, spin: false } : (form as Exclude<FormInput, readonly StrokeInput[]>);
  });
  const slots = Math.max(...inputs.map((form) => form.strokes.length));
  const resolved: FormStroke[][] = keys.map(() => []);

  for (let k = 0; k < slots; k++) {
    const column = inputs.map((form) => form.strokes[k]);
    const drawn = column.flatMap((stroke) => (stroke === undefined ? [] : (pathOf(stroke) ?? [])));
    const matched = equalizePaths(drawn);
    const fill = column.some((stroke) => typeof stroke === "object" && !isMote(stroke) && stroke.fill === true);
    let next = 0;
    column.forEach((stroke, state) => {
      // A state with fewer strokes than its siblings is left short, for checkForms to report.
      if (stroke === undefined) return;
      if (isMote(stroke)) {
        const [x, y] = stroke.mote;
        resolved[state]!.push({ d: matched[0] ? mapPath(matched[0], () => [x, y]) : "", opacity: 0, fill });
        return;
      }
      resolved[state]!.push({ d: matched[next++]!, opacity: typeof stroke === "string" ? 1 : (stroke.opacity ?? 1), fill });
    });
  }

  const out = {} as Record<S, IconForm>;
  keys.forEach((key, state) => {
    out[key] = { strokes: resolved[state]!, rotate: inputs[state]!.rotate ?? 0, spin: inputs[state]!.spin ?? false };
  });
  return { name, states: out };
}

/** The strokes of a form that show, as the parts of a still glyph. */
export function partsOf(form: IconForm): IconPart[] {
  return form.strokes.filter((s) => s.opacity > 0).map((s) => ({ d: s.d, ...(s.fill ? { fill: true } : {}), ...(s.opacity < 1 ? { dim: s.opacity } : {}) }));
}

/** A form on the way to another: stroke k blended with stroke k. `t` runs from 0 to 1. */
export function blendForms(from: IconForm, to: IconForm, t: number): FormStroke[] {
  return from.strokes.map((a, k) => {
    const b = to.strokes[k]!;
    const ca = compilePath(a.d);
    return { d: formatPath(ca.cmds, lerpNumbers(ca.nums, compilePath(b.d).nums, t)), opacity: a.opacity + (b.opacity - a.opacity) * t, fill: a.fill };
  });
}

function turned(points: readonly Point[], degrees: number): Point[] {
  if (!degrees) return [...points];
  const a = (degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return points.map(([x, y]) => [12 + (x - 12) * cos - (y - 12) * sin, 12 + (x - 12) * sin + (y - 12) * cos]);
}

/**
 * What is wrong with a family, as sentences. Empty when every state has the same strokes, stroke k has one
 * structure in every state, and nothing that shows leaves the safe area, at rest or half way through a morph.
 */
export function checkForms(forms: IconForms): string[] {
  const problems: string[] = [];
  const entries = Object.entries(forms.states);
  const first = entries[0];
  if (!first) return [`${forms.name}: no states`];
  const [firstKey, firstForm] = first;

  for (const [key, form] of entries) {
    if (form.strokes.length !== firstForm.strokes.length) {
      problems.push(`${forms.name}: "${key}" has ${form.strokes.length} strokes and "${firstKey}" has ${firstForm.strokes.length}`);
      continue;
    }
    form.strokes.forEach((stroke, k) => {
      if (!stroke.d) problems.push(`${forms.name}: stroke ${k + 1} is a mote in every state`);
      else {
        const mismatch = structureMismatch(firstForm.strokes[k]!.d, stroke.d);
        if (mismatch) problems.push(`${forms.name}: stroke ${k + 1} of "${key}" cannot blend with "${firstKey}": ${mismatch}`);
      }
      if (stroke.opacity > 0 && stroke.d) {
        const points = turned(pathPoints(stroke.d), form.rotate);
        if (outside(points)) problems.push(`${forms.name}: stroke ${k + 1} of "${key}" leaves the safe area (${describe(points)})`);
      }
    });
  }
  if (problems.length) return problems;

  entries.forEach(([a, from], i) => {
    for (const [b, to] of entries.slice(i + 1)) {
      blendForms(from, to, 0.5).forEach((stroke, k) => {
        if (stroke.opacity <= 0) return;
        const points = pathPoints(stroke.d);
        if (outside(points)) problems.push(`${forms.name}: stroke ${k + 1} leaves the safe area between "${a}" and "${b}" (${describe(points)})`);
      });
    }
  });
  return problems;
}
