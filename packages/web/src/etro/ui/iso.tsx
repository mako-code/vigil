"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";

/** A point or a size in the scene: across to the right (x), across to the left (y), and up (z). */
export type Vec3 = readonly [number, number, number];

export type IsoPart = {
  id: string;
  /** The corner farthest from you, at the part's foot. */
  at: Vec3;
  /** Its size along x, y and z. */
  size: Vec3;
  /** What it is made of: paper is the lightest, stone a step darker, and ghost is a dashed outline of something not there yet. */
  tone?: "paper" | "stone" | "ghost";
  /** A touch on the part: mine edges it in lavender, as what is yours; now gives its top the teal of what is live. */
  accent?: "mine" | "now";
  /** Drawings on its faces, each in a square from 0 to 1 that the kit lays onto the face. */
  top?: React.ReactNode;
  left?: React.ReactNode;
  right?: React.ReactNode;
  /** Where it rests before the scene plays, as an offset from `at`. It travels home when the scene plays. */
  from?: Vec3;
  /** Where it goes when the scene plays, as an offset from `at`. Leave it out and it goes home. */
  to?: Vec3;
  /** Hidden until the scene plays. */
  arrives?: boolean;
  /** When its move begins once the scene plays, in ms. */
  delay?: number;
  /** Only the part of it inside this box is drawn, so it can sink into a slot or come out of a hatch. */
  within?: { at: Vec3; size: Vec3 };
  /** Lifts it over its neighbours in the painting order when its place alone would put it behind. */
  lift?: number;
  className?: string;
};

const COS = Math.cos(Math.PI / 6);

/** A scene point on the drawing, in scene units. */
export function project([x, y, z]: Vec3): [number, number] {
  return [(x - y) * COS, (x + y) * 0.5 - z];
}

const points = (list: Vec3[]) => list.map((p) => project(p).map((v) => +v.toFixed(3)).join(",")).join(" ");

/** The outline a box makes on the drawing: six corners. */
function outline([x, y, z]: Vec3, [w, d, h]: Vec3): Vec3[] {
  return [
    [x, y, z + h],
    [x + w, y, z + h],
    [x + w, y, z],
    [x + w, y + d, z],
    [x, y + d, z],
    [x, y + d, z + h],
  ];
}

/** The transform that lays a 0 to 1 square onto a parallelogram: `o` is its top left, `u` its top edge, `v` its side. */
function lay(o: Vec3, u: Vec3, v: Vec3): string {
  const [ox, oy] = project(o);
  const [ux, uy] = project([o[0] + u[0], o[1] + u[1], o[2] + u[2]]);
  const [vx, vy] = project([o[0] + v[0], o[1] + v[1], o[2] + v[2]]);
  return `matrix(${+(ux - ox).toFixed(4)} ${+(uy - oy).toFixed(4)} ${+(vx - ox).toFixed(4)} ${+(vy - oy).toFixed(4)} ${+ox.toFixed(4)} ${+oy.toFixed(4)})`;
}

/**
 * The order to paint parts in, farthest first. One box is behind another when it ends before the other begins
 * along x or along y, or lies wholly under it. Where two boxes share space, as a card does with the slot it sinks
 * into, the one with the smaller `lift` is painted first, then the one listed first.
 */
export function paintOrder(parts: IsoPart[]): IsoPart[] {
  const behind = (a: IsoPart, b: IsoPart) => {
    const under = a.at[2] + a.size[2] <= b.at[2] + 1e-6;
    const over = b.at[2] + b.size[2] <= a.at[2] + 1e-6;
    const back = a.at[0] + a.size[0] <= b.at[0] + 1e-6 || a.at[1] + a.size[1] <= b.at[1] + 1e-6;
    const front = b.at[0] + b.size[0] <= a.at[0] + 1e-6 || b.at[1] + b.size[1] <= a.at[1] + 1e-6;
    if (back !== front) return back;
    if (under !== over) return under;
    return (a.lift ?? 0) < (b.lift ?? 0);
  };
  const left = parts.map((part, index) => ({ part, index }));
  const out: IsoPart[] = [];
  while (left.length) {
    // Paint next whichever part has nothing left that belongs behind it.
    let pick = left.findIndex((c) => !left.some((o) => o !== c && behind(o.part, c.part)));
    if (pick < 0) pick = 0;
    out.push(left.splice(pick, 1)[0]!.part);
  }
  return out;
}

// ---------------------------------------------------------------- what the faces are drawn with

/**
 * A box is three flat faces. The top is the surface itself and the two sides step toward the ink in light and toward
 * the ground in dark, so the top is always the lightest face. Every edge is 1px, however the scene scales.
 */
const SCENE = cn(
  "group/iso block h-auto w-full overflow-visible",
  "[--dp-top:var(--card)] [--dp-left:color-mix(in_oklab,var(--card),var(--foreground)_5%)] [--dp-right:color-mix(in_oklab,var(--card),var(--foreground)_11%)] [--dp-line:color-mix(in_oklab,var(--foreground)_64%,var(--card))]",
  "dark:[--dp-left:color-mix(in_oklab,var(--card),var(--background)_55%)] dark:[--dp-right:color-mix(in_oklab,var(--card),var(--background)_92%)]",
  "hc:[--dp-line:var(--foreground)]",
);

/** A part's own tones. Stone is a step darker than paper; ghost is drawn only as a dashed outline. */
const PART = cn(
  "group/part",
  "data-[tone=stone]:[--dp-top:color-mix(in_oklab,var(--card),var(--foreground)_4%)] data-[tone=stone]:[--dp-left:color-mix(in_oklab,var(--card),var(--foreground)_9%)] data-[tone=stone]:[--dp-right:color-mix(in_oklab,var(--card),var(--foreground)_15%)]",
  "dark:data-[tone=stone]:[--dp-top:color-mix(in_oklab,var(--card),var(--background)_40%)] dark:data-[tone=stone]:[--dp-left:color-mix(in_oklab,var(--card),var(--background)_75%)] dark:data-[tone=stone]:[--dp-right:var(--background)]",
  // A part rests away from its place and travels home on the morph spring when the scene plays.
  "[translate:var(--dp-fx)_var(--dp-fy)] [transition:translate_var(--etro-dur-morph)_var(--etro-spring-morph),opacity_var(--etro-dur-fade)_ease-out]",
  "data-arrives:opacity-0 group-data-active/iso:[translate:var(--dp-tx,0)_var(--dp-ty,0)] group-data-active/iso:opacity-100 group-data-active/iso:[transition-delay:var(--dp-delay)]",
);

const FACE = cn(
  "stroke-(--dp-line) [stroke-linejoin:round] [stroke-width:1] [vector-effect:non-scaling-stroke]",
  "group-data-[tone=ghost]/part:fill-none group-data-[tone=ghost]/part:stroke-border-strong group-data-[tone=ghost]/part:[stroke-dasharray:3_3]",
  "group-data-[accent=mine]/part:stroke-mark",
);

/** A line drawn on a face: vents, ribs, lines of text, a handle. */
export const ISO_INK = "fill-none stroke-(--dp-line) [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1] [vector-effect:non-scaling-stroke]";
/** A flat mark on a face: a slot, a label plate. */
export const ISO_SOLID = "fill-(--dp-line) stroke-none";
/** A light that is on: live already. */
export const ISO_LIT = "fill-signal stroke-signal [stroke-width:1] [vector-effect:non-scaling-stroke]";
/** A light that comes on once the scene has played its move. */
export const ISO_LIGHT = cn(
  "fill-(--dp-top) stroke-(--dp-line) [stroke-width:1] [vector-effect:non-scaling-stroke] [transition:fill_var(--etro-dur-fade)_ease-out,stroke_var(--etro-dur-fade)_ease-out]",
  "group-data-active/iso:fill-signal group-data-active/iso:stroke-signal group-data-active/iso:[transition-delay:calc(var(--dp-delay,0ms)+var(--etro-dur-morph))]",
);
/** A light that stays off: a place for one. */
export const ISO_UNLIT = "fill-(--dp-top) stroke-(--dp-line) [stroke-width:1] [vector-effect:non-scaling-stroke]";
/**
 * A line that draws itself on when the scene plays, and undraws when it settles back. Give it `pathLength={1}`, a
 * stroke color, and a stroke width in the face's own measure (`drawnWidth`).
 */
export const ISO_DRAW = cn(
  "fill-none [stroke-dasharray:1_1] [stroke-dashoffset:1] [stroke-linecap:round] [stroke-linejoin:round] [transition:stroke-dashoffset_var(--etro-dur-exit)_ease-in]",
  "group-data-active/iso:[stroke-dashoffset:0] group-data-active/iso:[transition:stroke-dashoffset_calc(var(--etro-dur-draw)*1.6)_cubic-bezier(0.2,0,0,1)_var(--dp-delay,0ms)]",
);
/** Something on a face that turns a quarter when the scene plays, such as a vault's handle. */
export const ISO_TURN = cn(
  "[transform-box:fill-box] origin-center [transition:rotate_var(--etro-dur-morph)_var(--etro-spring-morph)]",
  "group-data-active/iso:[rotate:calc(90deg*var(--etro-reach))] group-data-active/iso:[transition-delay:var(--dp-delay,0ms)]",
);

/** The delay before a face's own mark moves, once the scene plays. */
export const isoDelay = (ms: number) => ({ "--dp-delay": `${ms}ms` }) as React.CSSProperties;

/**
 * The weight of a line that draws itself on, on a face `w` by `h` units. It is painted on the face, so its width is
 * given in the face's own measure, about 1.5px at the size scenes are shown.
 */
export const drawnWidth = (w: number, h: number) => 0.115 / Math.sqrt(w * h);

// ---------------------------------------------------------------- the scene

export type IsoProps = Omit<React.ComponentProps<"svg">, "children"> & {
  parts: IsoPart[];
  /** Plays the scene: every part travels home from where it rests. */
  active?: boolean;
  /** Room round the drawing, in scene units. */
  pad?: number;
  /** Parts to size the drawing by, when the parts shown grow or shrink and the drawing should hold its scale. */
  bounds?: IsoPart[];
};

/**
 * A small scene in two and a half dimensions, built from boxes. Each box is three flat faces and their edges,
 * drawn at 1px however the scene is scaled, and the kit paints them back to front so nearer boxes cover farther
 * ones. Faces take drawings of their own, laid flat onto them. Parts move on the morph spring when the scene plays.
 */
function Iso({ parts, active = false, pad = 0.6, bounds, className, ...props }: IsoProps) {
  const id = React.useId();
  const ordered = React.useMemo(() => paintOrder(parts), [parts]);
  const box = React.useMemo(() => {
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    // The drawing holds every part where it rests and where it goes, so a part that waits above its place never
    // runs past the box the drawing sits in.
    for (const p of bounds ?? parts) {
      for (const shift of [p.from, p.to, [0, 0, 0] as const]) {
        if (!shift) continue;
        const at: Vec3 = [p.at[0] + shift[0], p.at[1] + shift[1], p.at[2] + shift[2]];
        for (const corner of outline(at, p.size)) {
          const [x, y] = project(corner);
          l = Math.min(l, x);
          r = Math.max(r, x);
          t = Math.min(t, y);
          b = Math.max(b, y);
        }
      }
    }
    return [l - pad, t - pad, r - l + pad * 2, b - t + pad * 2].map((v) => +v.toFixed(3)).join(" ");
  }, [parts, bounds, pad]);

  return (
    <svg viewBox={box} data-slot="iso" data-active={active || undefined} aria-hidden="true" focusable={false} className={cn(SCENE, className)} {...props}>
      {ordered.map((p) => {
        const [x, y, z] = p.at;
        const [w, d, h] = p.size;
        const [fx, fy] = p.from ? project(p.from) : [0, 0];
        const [tx, ty] = p.to ? project(p.to) : [0, 0];
        const clip = p.within ? `${id}-${p.id}` : undefined;
        const body = (
          <g
            data-part={p.id}
            data-tone={p.tone ?? "paper"}
            data-accent={p.accent}
            data-arrives={p.arrives || undefined}
            className={cn(PART, p.className)}
            style={{ "--dp-fx": `${fx.toFixed(3)}px`, "--dp-fy": `${fy.toFixed(3)}px`, "--dp-tx": `${tx.toFixed(3)}px`, "--dp-ty": `${ty.toFixed(3)}px`, "--dp-delay": `${p.delay ?? 0}ms` } as React.CSSProperties}
          >
            <g transform={lay([x, y, z + h], [w, 0, 0], [0, d, 0])} data-face="top">
              <rect width={1} height={1} className={cn(FACE, "fill-(--dp-top) group-data-[accent=now]/part:fill-signal")} />
              {p.top}
            </g>
            <g transform={lay([x, y + d, z + h], [w, 0, 0], [0, 0, -h])} data-face="left">
              <rect width={1} height={1} className={cn(FACE, "fill-(--dp-left)")} />
              {p.left}
            </g>
            <g transform={lay([x + w, y + d, z + h], [0, -d, 0], [0, 0, -h])} data-face="right">
              <rect width={1} height={1} className={cn(FACE, "fill-(--dp-right)")} />
              {p.right}
            </g>
          </g>
        );
        return clip ? (
          <g key={p.id} clipPath={`url(#${clip})`}>
            <clipPath id={clip}>
              <polygon points={points(outline(p.within!.at, p.within!.size))} />
            </clipPath>
            {body}
          </g>
        ) : (
          <React.Fragment key={p.id}>{body}</React.Fragment>
        );
      })}
    </svg>
  );
}

/**
 * Whether a scene should play. Under a fine pointer it plays while its card is pointed at or focused, and settles
 * back when the pointer leaves. On touch there is no hover, so it plays once it has scrolled into view.
 */
function usePlay(ref: React.RefObject<HTMLElement | null>): boolean {
  const [active, setActive] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      const on = () => setActive(true);
      const off = () => setActive(el.matches(":focus-within"));
      const blur = () => setActive(el.matches(":hover"));
      el.addEventListener("pointerenter", on);
      el.addEventListener("pointerleave", off);
      el.addEventListener("focusin", on);
      el.addEventListener("focusout", blur);
      return () => {
        el.removeEventListener("pointerenter", on);
        el.removeEventListener("pointerleave", off);
        el.removeEventListener("focusin", on);
        el.removeEventListener("focusout", blur);
      };
    }
    const io = new IntersectionObserver(([entry]) => setActive(Boolean(entry && entry.intersectionRatio >= 0.7)), { threshold: [0, 0.7] });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return active;
}

export { Iso, usePlay };
