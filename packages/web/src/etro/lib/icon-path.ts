/**
 * Path data for icons that morph. Two paths with the same commands blend number by number, so every form of
 * a family is brought to one command sequence. `toCubic` rewrites any path as curves alone, and
 * `equalizePaths` gives a set of paths the same number of them.
 */

export type PathCommand = { cmd: string; args: number[] };
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

/** A path split into its command letters and one flat run of numbers, ready to blend. */
export type CompiledPath = { readonly cmds: readonly string[]; readonly nums: readonly number[] };

export type Point = readonly [number, number];
export type Box = { minX: number; minY: number; maxX: number; maxY: number };

const ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/iy;
const SEPARATOR = /[\s,]/;
const LETTER = /[a-z]/i;

/**
 * Splits path data into commands. Implicit repeats become explicit, so `M18 6 6 18` reads as M then L, and two
 * spellings of one shape share a structure.
 */
export function tokenizePath(d: string): PathCommand[] {
  const out: PathCommand[] = [];
  let i = 0;
  let cmd = "";
  const skip = () => {
    while (i < d.length && SEPARATOR.test(d[i]!)) i++;
  };
  const number = () => {
    skip();
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(d);
    if (!m) throw new Error(`icon-path: expected a number at ${i} in "${d}"`);
    i = NUMBER.lastIndex;
    return Number(m[0]);
  };
  // Arc flags are single digits that may run together, as in `a1 1 0 011 1`.
  const flag = () => {
    skip();
    const c = d[i];
    if (c !== "0" && c !== "1") throw new Error(`icon-path: expected an arc flag at ${i} in "${d}"`);
    i++;
    return c === "1" ? 1 : 0;
  };
  for (;;) {
    skip();
    if (i >= d.length) break;
    const c = d[i]!;
    if (LETTER.test(c)) {
      if (!(c.toUpperCase() in ARITY)) throw new Error(`icon-path: unknown command "${c}" in "${d}"`);
      cmd = c;
      i++;
    } else if (!cmd || cmd.toUpperCase() === "Z") {
      throw new Error(`icon-path: number without a command at ${i} in "${d}"`);
    } else if (cmd === "M") cmd = "L";
    else if (cmd === "m") cmd = "l";
    const upper = cmd.toUpperCase();
    const args: number[] = [];
    for (let k = 0; k < ARITY[upper]!; k++) args.push(upper === "A" && (k === 3 || k === 4) ? flag() : number());
    out.push({ cmd, args });
  }
  return out;
}

const signature = (c: PathCommand) => (c.cmd.toUpperCase() === "A" ? `${c.cmd}${c.args[3]}${c.args[4]}` : c.cmd);

/** The shape of a path without its numbers: command letters, with arc flags, since flags cannot blend. */
export function pathStructure(d: string): string {
  return tokenizePath(d).map(signature).join(" ");
}

/** Null when two paths can blend, or a sentence naming the first place they differ. */
export function structureMismatch(a: string, b: string): string | null {
  const ta = tokenizePath(a).map(signature);
  const tb = tokenizePath(b).map(signature);
  if (ta.length !== tb.length) return `${ta.length} commands against ${tb.length}`;
  const at = ta.findIndex((s, i) => s !== tb[i]);
  return at === -1 ? null : `command ${at + 1} is "${ta[at]}" against "${tb[at]}"`;
}

export const sameStructure = (a: string, b: string) => structureMismatch(a, b) === null;

export function compilePath(d: string): CompiledPath {
  const tokens = tokenizePath(d);
  return { cmds: tokens.map((t) => t.cmd), nums: tokens.flatMap((t) => t.args) };
}

const round = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return r === 0 ? "0" : String(r);
};

/** Writes commands and numbers back into path data. Arc flags snap to 0 or 1. */
export function formatPath(cmds: readonly string[], nums: ArrayLike<number>): string {
  let out = "";
  let at = 0;
  for (const cmd of cmds) {
    const upper = cmd.toUpperCase();
    out += cmd;
    for (let k = 0; k < ARITY[upper]!; k++, at++) {
      const v = nums[at]!;
      out += (k ? " " : "") + (upper === "A" && (k === 3 || k === 4) ? (v >= 0.5 ? "1" : "0") : round(v));
    }
  }
  return out;
}

export function lerpNumbers(a: ArrayLike<number>, b: ArrayLike<number>, t: number): number[] {
  const out = new Array<number>(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i]! + (b[i]! - a[i]!) * t;
  return out;
}

/** Blends two paths of one structure. `t` may leave 0 to 1, so a spring can overshoot. */
export function lerpPath(a: string, b: string, t: number): string {
  const mismatch = structureMismatch(a, b);
  if (mismatch) throw new Error(`icon-path: cannot blend, ${mismatch}`);
  const ca = compilePath(a);
  return formatPath(ca.cmds, lerpNumbers(ca.nums, compilePath(b).nums, t));
}

/**
 * The same commands with every point at one place: a mote. A stroke blends to it to condense away, and from it
 * to condense out of nothing.
 */
export function collapsePath(d: string, x: number, y: number): string {
  const tokens = tokenizePath(d);
  const nums: number[] = [];
  tokens.forEach(({ cmd, args }, index) => {
    const upper = cmd.toUpperCase();
    const absolute = cmd === upper || (index === 0 && upper === "M");
    const px = absolute ? x : 0;
    const py = absolute ? y : 0;
    if (upper === "H") nums.push(px);
    else if (upper === "V") nums.push(py);
    else if (upper === "A") nums.push(0, 0, args[2]!, args[3]!, args[4]!, px, py);
    else for (let k = 0; k < args.length; k += 2) nums.push(px, py);
  });
  return formatPath(tokens.map((t) => t.cmd), nums);
}

// ---------------------------------------------------------------- curves

type Segment = [number, number, number, number, number, number];
type Subpath = { start: [number, number]; segments: Segment[]; closed: boolean };

const straight = (x0: number, y0: number, x1: number, y1: number): Segment => [
  x0 + (x1 - x0) / 3,
  y0 + (y1 - y0) / 3,
  x0 + ((x1 - x0) * 2) / 3,
  y0 + ((y1 - y0) * 2) / 3,
  x1,
  y1,
];

/** An elliptical arc as `count` curves. An arc with no radius or no length becomes `count` straight pieces. */
function arcSegments(x0: number, y0: number, rx: number, ry: number, rotation: number, large: number, sweep: number, x1: number, y1: number, count: number): Segment[] {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if ((x0 === x1 && y0 === y1) || rx === 0 || ry === 0) {
    return Array.from({ length: count }, (_, s) =>
      straight(x0 + ((x1 - x0) * s) / count, y0 + ((y1 - y0) * s) / count, x0 + ((x1 - x0) * (s + 1)) / count, y0 + ((y1 - y0) * (s + 1)) / count),
    );
  }
  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x0 - x1) / 2;
  const dy = (y0 - y1) / 2;
  const xp = cos * dx + sin * dy;
  const yp = -sin * dx + cos * dy;
  // Radii too small to span the chord are scaled up, as the SVG specification asks.
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const den = rx * rx * yp * yp + ry * ry * xp * xp;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (k * rx * yp) / ry;
  const cyp = (-k * ry * xp) / rx;
  const cx = cos * cxp - sin * cyp + (x0 + x1) / 2;
  const cy = sin * cxp + cos * cyp + (y0 + y1) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const start = angle(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let delta = angle((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const step = delta / count;
  const handle = (4 / 3) * Math.tan(step / 4);
  const at = (a: number): [number, number] => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  const tangent = (a: number): [number, number] => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  const out: Segment[] = [];
  for (let s = 0; s < count; s++) {
    const a = start + step * s;
    const b = a + step;
    const [ax, ay] = at(a);
    const [bx, by] = s === count - 1 ? [x1, y1] : at(b);
    const [tax, tay] = tangent(a);
    const [tbx, tby] = tangent(b);
    out.push([ax + handle * tax, ay + handle * tay, bx - handle * tbx, by - handle * tby, bx, by]);
  }
  return out;
}

/** Reads any path into subpaths of curves. Every command becomes a fixed number of curves, whatever its size. */
function readSubpaths(d: string): Subpath[] {
  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  let x = 0;
  let y = 0;
  // The last control point, for the smooth commands S and T.
  let ctrlX = 0;
  let ctrlY = 0;
  let prev = "";
  const add = (segment: Segment) => {
    if (!current) {
      current = { start: [x, y], segments: [], closed: false };
      subpaths.push(current);
    }
    current.segments.push(segment);
    x = segment[4];
    y = segment[5];
  };
  for (const { cmd, args } of tokenizePath(d)) {
    const upper = cmd.toUpperCase();
    const ox = cmd === upper ? 0 : x;
    const oy = cmd === upper ? 0 : y;
    const [a, b, c, e, f, g, h] = args as [number, number, number, number, number, number, number];
    switch (upper) {
      case "M":
        x = a + ox;
        y = b + oy;
        current = { start: [x, y], segments: [], closed: false };
        subpaths.push(current);
        break;
      case "L":
        add(straight(x, y, a + ox, b + oy));
        break;
      case "H":
        add(straight(x, y, a + ox, y));
        break;
      case "V":
        add(straight(x, y, x, a + oy));
        break;
      case "C":
        ctrlX = c + ox;
        ctrlY = e + oy;
        add([a + ox, b + oy, ctrlX, ctrlY, f + ox, g + oy]);
        break;
      case "S": {
        const smooth = prev === "C" || prev === "S";
        const x1 = smooth ? 2 * x - ctrlX : x;
        const y1 = smooth ? 2 * y - ctrlY : y;
        ctrlX = a + ox;
        ctrlY = b + oy;
        add([x1, y1, ctrlX, ctrlY, c + ox, e + oy]);
        break;
      }
      case "Q":
      case "T": {
        const smooth = prev === "Q" || prev === "T";
        const qx = upper === "Q" ? a + ox : smooth ? 2 * x - ctrlX : x;
        const qy = upper === "Q" ? b + oy : smooth ? 2 * y - ctrlY : y;
        const ex = (upper === "Q" ? c : a) + ox;
        const ey = (upper === "Q" ? e : b) + oy;
        ctrlX = qx;
        ctrlY = qy;
        add([x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey]);
        break;
      }
      case "A":
        // The count follows the large-arc flag alone, so an arc and its collapsed twin always agree.
        for (const segment of arcSegments(x, y, a, b, c, e, f, g + ox, h + oy, e ? 4 : 2)) add(segment);
        break;
      default: {
        const open: Subpath = current ?? { start: [x, y], segments: [], closed: false };
        if (!current) subpaths.push(open);
        // A path that has not come home gets the line that takes it there. One that has is left alone,
        // so rewriting a path twice gives the same curves as rewriting it once.
        if (Math.abs(x - open.start[0]) > 1e-6 || Math.abs(y - open.start[1]) > 1e-6) add(straight(x, y, open.start[0], open.start[1]));
        open.closed = true;
        current = null;
      }
    }
    prev = upper;
  }
  return subpaths;
}

function writeSubpaths(subpaths: readonly Subpath[]): string {
  return subpaths
    .map((s) => `M${round(s.start[0])} ${round(s.start[1])}${s.segments.map((seg) => `C${seg.map(round).join(" ")}`).join("")}${s.closed ? "Z" : ""}`)
    .join("");
}

/**
 * Rewrites a path as absolute curves: `M C C … [Z]`. A line is one curve, an arc is two (four with the
 * large-arc flag) even when it has no size, and `Z` adds the line home unless the path is already there.
 * Equal sources give equal structures, so forms written in ordinary path notation can blend.
 */
export function toCubic(d: string): string {
  return writeSubpaths(readSubpaths(d));
}

const lengthOf = (x0: number, y0: number, s: Segment) =>
  Math.hypot(s[0] - x0, s[1] - y0) + Math.hypot(s[2] - s[0], s[3] - s[1]) + Math.hypot(s[4] - s[2], s[5] - s[3]);

function splitSegment(x0: number, y0: number, s: Segment, t: number): [Segment, Segment] {
  const mix = (a: number, b: number) => a + (b - a) * t;
  const ax = mix(x0, s[0]);
  const ay = mix(y0, s[1]);
  const bx = mix(s[0], s[2]);
  const by = mix(s[1], s[3]);
  const cx = mix(s[2], s[4]);
  const cy = mix(s[3], s[5]);
  const abx = mix(ax, bx);
  const aby = mix(ay, by);
  const bcx = mix(bx, cx);
  const bcy = mix(by, cy);
  const mx = mix(abx, bcx);
  const my = mix(aby, bcy);
  return [
    [ax, ay, abx, aby, mx, my],
    [bcx, bcy, cx, cy, s[4], s[5]],
  ];
}

const startOf = (s: Subpath, index: number): [number, number] => (index === 0 ? s.start : [s.segments[index - 1]![4], s.segments[index - 1]![5]]);

/** Halves the longest curve until the subpath has `count` of them. The shape does not change. */
function subdivide(s: Subpath, count: number) {
  while (s.segments.length < count) {
    let longest = 0;
    let best = -1;
    s.segments.forEach((segment, i) => {
      const [x0, y0] = startOf(s, i);
      const length = lengthOf(x0, y0, segment);
      if (length > best) {
        best = length;
        longest = i;
      }
    });
    const [x0, y0] = startOf(s, longest);
    s.segments.splice(longest, 1, ...splitSegment(x0, y0, s.segments[longest]!, 0.5));
  }
}

/**
 * Brings a set of paths to one structure: each becomes curves, and the shorter ones gain curves by halving
 * their longest. Paths that differ in subpaths, or in which are closed, come back as curves but unmatched.
 */
export function equalizePaths(paths: readonly string[]): string[] {
  const all = paths.map(readSubpaths);
  const first = all[0];
  const comparable = first !== undefined && all.every((subs) => subs.length === first.length && subs.every((s, i) => s.closed === first[i]!.closed));
  if (comparable) {
    first.forEach((_, i) => {
      const count = Math.max(...all.map((subs) => subs[i]!.segments.length));
      for (const subs of all) subdivide(subs[i]!, count);
    });
  }
  return all.map(writeSubpaths);
}

/** Moves every point of a path through `fn`. The result is curves. */
export function mapPath(d: string, fn: (x: number, y: number) => readonly [number, number]): string {
  return writeSubpaths(
    readSubpaths(d).map((s) => ({
      start: [...fn(s.start[0], s.start[1])] as [number, number],
      closed: s.closed,
      segments: s.segments.map((seg) => [...fn(seg[0], seg[1]), ...fn(seg[2], seg[3]), ...fn(seg[4], seg[5])] as Segment),
    })),
  );
}

export const translatePath = (d: string, dx: number, dy: number) => mapPath(d, (x, y) => [x + dx, y + dy]);

export const scalePath = (d: string, sx: number, sy = sx, cx = 12, cy = 12) => mapPath(d, (x, y) => [cx + (x - cx) * sx, cy + (y - cy) * sy]);

export function rotatePath(d: string, degrees: number, cx = 12, cy = 12): string {
  const a = (degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return mapPath(d, (x, y) => [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos]);
}

/** Strokes joined end to end into one. Each starts where the one before it stops. */
export function joinPaths(...paths: string[]): string {
  const subpaths = paths.flatMap(readSubpaths);
  const first = subpaths[0];
  if (!first) return "";
  return writeSubpaths([{ start: first.start, segments: subpaths.flatMap((s) => s.segments), closed: false }]);
}

/** The same stroke drawn from its other end. For a path with one subpath. */
export function reversePath(d: string): string {
  const [s] = readSubpaths(d);
  if (!s) return "";
  const points: [number, number][] = [s.start];
  for (const seg of s.segments) points.push([seg[0], seg[1]], [seg[2], seg[3]], [seg[4], seg[5]]);
  points.reverse();
  const segments: Segment[] = [];
  for (let i = 1; i < points.length; i += 3) segments.push([...points[i]!, ...points[i + 1]!, ...points[i + 2]!] as Segment);
  return writeSubpaths([{ start: points[0]!, segments, closed: s.closed }]);
}

/**
 * The stretch of a stroke between two places along it, each a fraction of its curves: 0 is the start, 1 the
 * end, and 0.5 the middle of the middle curve. For a path with one subpath.
 */
export function slicePath(d: string, from: number, to: number): string {
  const [s] = readSubpaths(d);
  if (!s) return "";
  const count = s.segments.length;
  const locate = (fraction: number) => {
    const scaled = Math.min(count, Math.max(0, fraction * count));
    const index = Math.min(count - 1, Math.floor(scaled));
    return { index, t: scaled - index };
  };
  const a = locate(from);
  const b = locate(to);
  const segments: Segment[] = [];
  let start: [number, number] = s.start;
  for (let i = a.index; i <= b.index; i++) {
    let [x0, y0] = startOf(s, i);
    let segment = s.segments[i]!;
    let t1 = i === b.index ? b.t : 1;
    if (i === a.index && a.t > 0) {
      const [head, tail] = splitSegment(x0, y0, segment, a.t);
      x0 = head[4];
      y0 = head[5];
      segment = tail;
      // The cut moved the start, so the end sits further along what is left.
      if (i === b.index) t1 = (b.t - a.t) / (1 - a.t);
    }
    if (i === a.index) start = [x0, y0];
    if (t1 < 1) segment = splitSegment(x0, y0, segment, t1)[0];
    segments.push(segment);
  }
  return writeSubpaths([{ start, segments, closed: false }]);
}

// ---------------------------------------------------------------- measuring

/** Points along a path, close enough together to measure what it covers. */
export function pathPoints(d: string, steps = 12): Point[] {
  const out: Point[] = [];
  for (const s of readSubpaths(d)) {
    out.push(s.start);
    s.segments.forEach((seg, i) => {
      const [x0, y0] = startOf(s, i);
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        out.push([
          u * u * u * x0 + 3 * u * u * t * seg[0] + 3 * u * t * t * seg[2] + t * t * t * seg[4],
          u * u * u * y0 + 3 * u * u * t * seg[1] + 3 * u * t * t * seg[3] + t * t * t * seg[5],
        ]);
      }
    });
  }
  return out;
}

/** One stroke of a path as a run of points. `closed` when it ends where it began. */
export type Polyline = { points: Point[]; closed: boolean };

/**
 * A path as polylines, one for each subpath, with points no further apart than `spacing` along the stroke. A
 * subpath is closed when it ends with Z or comes back to its start.
 */
export function pathPolylines(d: string, spacing = 0.25): Polyline[] {
  return readSubpaths(d).map((s) => {
    const points: Point[] = [s.start];
    s.segments.forEach((seg, i) => {
      const [x0, y0] = startOf(s, i);
      const steps = Math.max(1, Math.ceil(lengthOf(x0, y0, seg) / spacing));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        points.push([
          u * u * u * x0 + 3 * u * u * t * seg[0] + 3 * u * t * t * seg[2] + t * t * t * seg[4],
          u * u * u * y0 + 3 * u * u * t * seg[1] + 3 * u * t * t * seg[3] + t * t * t * seg[5],
        ]);
      }
    });
    const last = points[points.length - 1]!;
    return { points, closed: s.closed || (points.length > 2 && Math.hypot(last[0] - s.start[0], last[1] - s.start[1]) < 0.01) };
  });
}

/** How far a point is from a polyline. */
export function distanceToPolyline(x: number, y: number, points: readonly Point[]): number {
  if (points.length === 1) return Math.hypot(x - points[0]![0], y - points[0]![1]);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]!;
    const [bx, by] = points[i]!;
    const dx = bx - ax;
    const dy = by - ay;
    const span = dx * dx + dy * dy;
    const t = span ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / span)) : 0;
    const distance = Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
    if (distance < best) best = distance;
  }
  return best;
}

/** Whether a point is inside a polyline taken as a closed shape, by the even-odd rule. */
export function insidePolyline(x: number, y: number, points: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[i]!;
    const [bx, by] = points[j]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

export function boundsOf(points: readonly Point[]): Box {
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of points) {
    box.minX = Math.min(box.minX, x);
    box.minY = Math.min(box.minY, y);
    box.maxX = Math.max(box.maxX, x);
    box.maxY = Math.max(box.maxY, y);
  }
  return box;
}

/** The box a path's geometry covers, before its stroke. */
export const pathBounds = (d: string) => boundsOf(pathPoints(d));

// ---------------------------------------------------------------- shapes

const KAPPA = 0.5522847498;

export const line = (x1: number, y1: number, x2: number, y2: number) => `M${round(x1)} ${round(y1)}L${round(x2)} ${round(y2)}`;

export const polyline = (...points: Point[]) => points.map(([x, y], i) => `${i ? "L" : "M"}${round(x)} ${round(y)}`).join("");

/** A round dot: a stroke too short to see, which the round cap turns into a point. */
export const dot = (x: number, y: number) => `M${round(x)} ${round(y)}L${round(x + 0.01)} ${round(y)}`;

/** A circle as four curves from the top, clockwise. */
export function circle(cx: number, cy: number, r: number): string {
  const k = r * KAPPA;
  return (
    `M${round(cx)} ${round(cy - r)}` +
    `C${round(cx + k)} ${round(cy - r)} ${round(cx + r)} ${round(cy - k)} ${round(cx + r)} ${round(cy)}` +
    `C${round(cx + r)} ${round(cy + k)} ${round(cx + k)} ${round(cy + r)} ${round(cx)} ${round(cy + r)}` +
    `C${round(cx - k)} ${round(cy + r)} ${round(cx - r)} ${round(cy + k)} ${round(cx - r)} ${round(cy)}` +
    `C${round(cx - r)} ${round(cy - k)} ${round(cx - k)} ${round(cy - r)} ${round(cx)} ${round(cy - r)}`
  );
}

/**
 * A rounded rectangle from its top edge, clockwise, as four edges and four corners. With no height it is a
 * line drawn there and back, and with no size a dot, so a box can blend into either.
 */
export function roundedRect(x: number, y: number, w: number, h: number, r: number): string {
  const right = x + w;
  const bottom = y + h;
  return (
    `M${round(x + r)} ${round(y)}L${round(right - r)} ${round(y)}A${r} ${r} 0 0 1 ${round(right)} ${round(y + r)}` +
    `L${round(right)} ${round(bottom - r)}A${r} ${r} 0 0 1 ${round(right - r)} ${round(bottom)}` +
    `L${round(x + r)} ${round(bottom)}A${r} ${r} 0 0 1 ${round(x)} ${round(bottom - r)}` +
    `L${round(x)} ${round(y + r)}A${r} ${r} 0 0 1 ${round(x + r)} ${round(y)}Z`
  );
}

/**
 * An open arc of a circle. Angles are in degrees, clockwise from three o'clock, and the arc runs from `from`
 * to `to` whichever way that is, as `segments` curves.
 */
export function arc(cx: number, cy: number, r: number, from: number, to: number, segments = Math.max(1, Math.ceil(Math.abs(to - from) / 90))): string {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const step = rad(to - from) / segments;
  const k = (4 / 3) * Math.tan(step / 4) * r;
  let a = rad(from);
  let out = `M${round(cx + r * Math.cos(a))} ${round(cy + r * Math.sin(a))}`;
  for (let s = 0; s < segments; s++) {
    const b = a + step;
    out +=
      `C${round(cx + r * Math.cos(a) - k * Math.sin(a))} ${round(cy + r * Math.sin(a) + k * Math.cos(a))}` +
      ` ${round(cx + r * Math.cos(b) + k * Math.sin(b))} ${round(cy + r * Math.sin(b) - k * Math.cos(b))}` +
      ` ${round(cx + r * Math.cos(b))} ${round(cy + r * Math.sin(b))}`;
    a = b;
  }
  return out;
}
