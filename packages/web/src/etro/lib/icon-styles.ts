import type { IconGlyph, IconPart, PartMotion } from "@/etro/lib/icon-forms";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
import { distanceToPolyline, insidePolyline, pathPolylines, type Point } from "@/etro/lib/icon-path";

/**
 * The styles an Etro glyph is drawn in. Every style comes from the one drawing: its strokes, which of them close
 * into shapes, and which part it moves. Nothing is drawn twice.
 *
 *   line        the strokes, as drawn
 *   fill        closed shapes painted solid, with what lies on them cut out
 *   duotone     the strokes in ink over a flat lavender tint, with the part that moves in teal
 *   dot         the strokes set on Etro's dot matrix, eleven dots by eleven
 *   isometric   the glyph standing in front of a plate, its moving part a step nearer
 */
export const ICON_VARIANTS = ["line", "fill", "duotone", "dot", "isometric"] as const;
export type IconVariant = (typeof ICON_VARIANTS)[number];

// ---------------------------------------------------------------- optical size

/** The stroke on the 24 grid at the sizes Etro draws icons, and what that is on screen. */
export const OPTICAL_STROKE = [
  { size: 16, stroke: 1.5, px: 1 },
  { size: 20, stroke: 1.5, px: 1.25 },
  { size: 24, stroke: 1.5, px: 1.5 },
  { size: 32, stroke: 1.25, px: 1.67 },
  { size: 48, stroke: 1, px: 2 },
] as const;

/**
 * The stroke for a rendered size, as a share of the 1.5 the grid is drawn with. Up to 24 px the stroke is 1.5
 * units, the weight of the lines around it. Above, the line would grow with the icon: it is held to 1.67 px at 32
 * and to 2 px from 48 up, so a large icon stays a line drawing.
 */
export function opticalFactor(size: number): number {
  if (!(size > 24)) return 1;
  const px = Math.min(2, 1.5 + (size - 24) / 48);
  return Math.round(((px * 16) / size) * 1000) / 1000;
}

// ---------------------------------------------------------------- roles

export type PartRole = {
  /** Closes into a shape that the fill style paints and the duotone style tints. */
  solid: boolean;
  /** How many solid shapes it lies on. On an odd count it is cut out of the fill style. */
  depth: number;
  /** The part the glyph is about: the one that moves, unless the source names another. */
  accent: boolean;
};

const roleCache = new WeakMap<IconGlyph, PartRole[]>();

/** What each part of a glyph is to the styles. Worked out once for each glyph. */
export function partRoles(glyph: IconGlyph): PartRole[] {
  const cached = roleCache.get(glyph);
  if (cached) return cached;
  const lines = glyph.parts.map((part) => pathPolylines(part.d, 0.5)[0] ?? { points: [] as Point[], closed: false });
  const length = (points: readonly Point[]) => points.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - points[i - 1]![0], p[1] - points[i - 1]![1]) : 0), 0);
  const solid = glyph.parts.map((part, i) => {
    if (part.fill) return true;
    if (part.solid !== undefined) return part.solid;
    // A stroke that writes on or measures something is read as a line, so it stays one.
    if (part.gauge || part.level !== undefined || part.motion?.fx === "draw") return false;
    return lines[i]!.closed && length(lines[i]!.points) > 1;
  });
  const roles = glyph.parts.map((part, i): PartRole => {
    const points = lines[i]!.points;
    let depth = 0;
    lines.forEach((other, j) => {
      if (j === i || !solid[j] || other.points.length < 3 || !points.length) return;
      // Inside means clear of the edge, so an outline is not inside the fill it outlines.
      const inside = points.filter(([x, y]) => insidePolyline(x, y, other.points) && distanceToPolyline(x, y, other.points) > 0.2).length;
      if (inside / points.length >= 0.7) depth++;
    });
    return { solid: solid[i]!, depth, accent: part.accent ?? Boolean(part.motion) };
  });
  // When every part moves, no part stands apart from the rest.
  if (roles.every((role) => role.accent)) for (const role of roles) role.accent = false;
  roleCache.set(glyph, roles);
  return roles;
}

// ---------------------------------------------------------------- the dot matrix

/** Etro's dot matrix: dots two units apart, from 2 to 22, so eleven by eleven fill the live area. */
export const DOT_MATRIX = { pitch: 2, from: 2, to: 22, size: 1.5 } as const;

/**
 * The dot a coordinate belongs to. The cells lean a quarter unit outward, so a line that sits half way between two
 * rows goes to the outer one, a symmetric glyph stays symmetric, and a rounded corner keeps its edge a dot longer.
 */
function snap(v: number): number {
  const t = (v - 12) / DOT_MATRIX.pitch;
  const k = Math.sign(t) * Math.floor(Math.abs(t) + 0.5 + 0.25 / DOT_MATRIX.pitch);
  return Math.min(DOT_MATRIX.to, Math.max(DOT_MATRIX.from, 12 + k * DOT_MATRIX.pitch));
}

const STEP = 0.1;
/** A stroke lights a dot when it runs this far through the dot's cell. */
const THROUGH = 0.9;

/** The dots one stroke lights, in the order the stroke passes them. */
export function dotsAlong(d: string, filled = false): Point[] {
  const out: Point[] = [];
  for (const line of pathPolylines(d, STEP)) {
    const xs = line.points.map((p) => p[0]);
    const ys = line.points.map((p) => p[1]);
    // A shape smaller than the gap between two dots is one dot.
    if (Math.max(...xs) - Math.min(...xs) <= DOT_MATRIX.pitch + 0.5 && Math.max(...ys) - Math.min(...ys) <= DOT_MATRIX.pitch + 0.5) {
      out.push([snap((Math.max(...xs) + Math.min(...xs)) / 2), snap((Math.max(...ys) + Math.min(...ys)) / 2)]);
      continue;
    }
    const cells: { x: number; y: number; run: number; corner?: boolean }[] = [];
    line.points.forEach(([x, y], i) => {
      const cx = snap(x);
      const cy = snap(y);
      const previous = line.points[i - 1];
      const next = line.points[i + 1];
      const run = previous ? Math.hypot(x - previous[0], y - previous[1]) : 0;
      let last = cells[cells.length - 1];
      if (last && last.x === cx && last.y === cy) last.run += run;
      else cells.push((last = { x: cx, y: cy, run }));
      // A sharp corner is what a chevron or a check is known by, so its dot is lit however little of the stroke is in its cell.
      if (previous && next && Math.abs(Math.atan2((x - previous[0]) * (next[1] - y) - (y - previous[1]) * (next[0] - x), (x - previous[0]) * (next[0] - x) + (y - previous[1]) * (next[1] - y))) > 0.6) last.corner = true;
    });
    // A closed stroke ends in the cell it began in.
    const first = cells[0];
    const last = cells[cells.length - 1];
    if (line.closed && first && last && cells.length > 2 && first.x === last.x && first.y === last.y) {
      first.run += last.run;
      cells.pop();
    }
    let kept = cells.length === 1 ? cells : cells.filter((cell, i) => cell.corner || cell.run >= THROUGH || (!line.closed && (i === 0 || i === cells.length - 1) && cell.run >= THROUGH / 2));
    if (!kept.length && cells[0]) kept = [cells.reduce((a, b) => (b.run > a.run ? b : a))];
    // A diagonal that falls between the dots lights a staircase. Its inner corners come out, so it is one dot wide.
    const thin: typeof kept = [];
    kept.forEach((cell, i) => {
      const before = thin[thin.length - 1] ?? (line.closed ? kept[kept.length - 1] : undefined);
      const after = kept[i + 1] ?? (line.closed ? thin[0] : undefined);
      const p = DOT_MATRIX.pitch;
      const corner = before && after && Math.abs(before.x - after.x) === p && Math.abs(before.y - after.y) === p && Math.abs(before.x - cell.x) + Math.abs(before.y - cell.y) === p && Math.abs(after.x - cell.x) + Math.abs(after.y - cell.y) === p;
      if (!corner || cell.corner) thin.push(cell);
    });
    for (const cell of thin) out.push([cell.x, cell.y]);
    if (filled) {
      for (let y = DOT_MATRIX.from; y <= DOT_MATRIX.to; y += DOT_MATRIX.pitch) for (let x = DOT_MATRIX.from; x <= DOT_MATRIX.to; x += DOT_MATRIX.pitch) if (insidePolyline(x, y, line.points)) out.push([x, y]);
    }
  }
  return out;
}

/** Dots as one path: a stroke too short to see at each, which the round cap turns into a dot. */
export const dotPath = (dots: readonly Point[]) => dots.map(([x, y]) => `M${x} ${y}h.01`).join("");

export type DotRun = { d: string; dim?: number; motion?: PartMotion };

const dotCache = new WeakMap<IconGlyph, DotRun[]>();

/** In the dot face a part moves by whole dots, or blinks: a turn or a scale would take its dots off the matrix. */
function dotMotion(motion: PartMotion, beat: number): PartMotion {
  const step = (v: number | undefined) => (v === undefined || Math.abs(v) < 0.5 ? 0 : Math.sign(v) * Math.max(DOT_MATRIX.pitch, Math.round(Math.abs(v) / DOT_MATRIX.pitch) * DOT_MATRIX.pitch));
  const x = step(motion.x);
  const y = step(motion.y);
  const order = (motion.order ?? 0) + beat;
  if (motion.fx === "draw") return { fx: "arrive", opacity: 0, order };
  if (motion.fx === "loop" || motion.fx === "pulse") return { fx: "pulse", opacity: 0.25, order };
  if (!x && !y) return { fx: motion.fx, opacity: motion.fx === "arrive" ? 0 : (motion.opacity ?? 0.25), order };
  return { fx: motion.fx, ...(x ? { x } : {}), ...(y ? { y } : {}), ...(motion.opacity !== undefined ? { opacity: motion.opacity } : {}), order };
}

/**
 * A glyph on the dot matrix: each part's dots as a path, with the pose it plays. A part that writes on is split
 * into three runs along its stroke, so its dots light in order. A dot belongs to the first part that lights it.
 */
export function dotRuns(glyph: IconGlyph): DotRun[] {
  const cached = dotCache.get(glyph);
  if (cached) return cached;
  const taken = new Set<string>();
  const writes = glyph.motion === "draw" || glyph.motion === "bloom";
  const moves = glyph.parts.some((part) => part.motion);
  const runs: DotRun[] = [];
  glyph.parts.forEach((part, index) => {
    const dots = dotsAlong(part.d, Boolean(part.fill)).filter(([x, y]) => {
      const key = `${x},${y}`;
      if (taken.has(key)) return false;
      taken.add(key);
      return true;
    });
    if (!dots.length) return;
    // A glyph with no part of its own to move writes on whole: its dots light in the order they were drawn.
    const motion = part.motion ?? (writes && !moves ? ({ fx: "draw", order: index } satisfies PartMotion) : undefined);
    const beats = motion?.fx === "draw" && dots.length >= 6 ? 3 : 1;
    for (let b = 0; b < beats; b++) {
      const slice = dots.slice(Math.round((b * dots.length) / beats), Math.round(((b + 1) * dots.length) / beats));
      runs.push({ d: dotPath(slice), ...(part.dim !== undefined ? { dim: part.dim } : {}), ...(motion ? { motion: dotMotion(motion, beats > 1 ? b : 0) } : {}) });
    }
  });
  dotCache.set(glyph, runs);
  return runs;
}

// ---------------------------------------------------------------- isometric

const COS30 = Math.cos(Math.PI / 6);

/**
 * The isometric view: the grid stands as a pane at half size, seen from the front and a little from the right, so
 * its lines to the right rise at thirty degrees. Depth runs toward the viewer, down and to the right. A plate
 * stands behind, the glyph on the pane, and the part it moves a step in front.
 */
export const ISOMETRIC = { scale: 0.5, x: 6.8, y: 9, plate: -3, body: 0, accent: 3, lift: 1.5, slab: 1.25 } as const;

/** A step of depth as it shows on screen, in grid units: toward the viewer is right and down. */
export const isometricDepth = (depth: number): Point => [Math.round(depth * COS30 * ISOMETRIC.scale * 1000) / 1000, Math.round(depth * 0.5 * ISOMETRIC.scale * 1000) / 1000];

/** The matrix that stands the grid as a pane at a depth, as an SVG transform. */
export function isometricMatrix(depth: number): string {
  const k = Math.round(COS30 * ISOMETRIC.scale * 10000) / 10000;
  const m = ISOMETRIC.scale / 2;
  const [dx, dy] = isometricDepth(depth);
  return `matrix(${k} ${-m} 0 ${ISOMETRIC.scale} ${Math.round((ISOMETRIC.x + dx) * 1000) / 1000} ${Math.round((ISOMETRIC.y + dy) * 1000) / 1000})`;
}

/** The line an isometric glyph is drawn with, in pixels: it does not scale with the icon, so a large tile stays fine. */
export function isometricStroke(size: number): number {
  return Number.isFinite(size) ? Math.round(Math.min(1.5, Math.max(1, size / 40)) * 100) / 100 : 1.25;
}

/** Which parts stand on the pane and which a step nearer. With no accent, the whole glyph is the body. */
export function isometricLayers(glyph: IconGlyph): { body: IconPart[]; accent: IconPart[] } {
  const roles = partRoles(glyph);
  const accent = glyph.parts.filter((_, i) => roles[i]!.accent);
  if (!accent.length) return { body: [...glyph.parts], accent: [] };
  return { body: glyph.parts.filter((_, i) => !roles[i]!.accent), accent };
}
