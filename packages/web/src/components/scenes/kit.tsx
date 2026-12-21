/**
 * What Vigil's scenes are drawn with, on Etro's iso kit (src/etro/ui/iso.tsx): marks laid on a part's faces (a dot, a
 * row of lines, a line that draws on), and the few parts several scenes share (the floor, a server's unit, a crate).
 * A face is a square from 0 to 1 laid onto the part's top, its left side (the one facing you on the left) or its
 * right side; a scene part is a box at `at` (its corner farthest from you, at its foot) of `size` (along x, y, z).
 */
import type * as React from 'react';
import { cn } from '@/etro/lib/utils';
import { ISO_INK, ISO_LIGHT, ISO_LIT, drawnWidth, isoDelay, type IsoPart, type Vec3 } from '@/etro/ui/iso';

export { ISO_DRAW, ISO_INK, ISO_LIGHT, ISO_LIT, ISO_SOLID, ISO_TURN, isoDelay } from '@/etro/ui/iso';
export type { IsoPart, Vec3 } from '@/etro/ui/iso';

/**
 * A light that comes on amber once the scene has played its move: what wants a person (an alert). Etro's own light
 * (ISO_LIGHT) comes on in the signal's teal, for what is live.
 */
export const ISO_ALARM = cn(
  'fill-(--dp-top) stroke-(--dp-line) [stroke-width:1] [vector-effect:non-scaling-stroke] [transition:fill_var(--etro-dur-fade)_var(--etro-spring-reveal),stroke_var(--etro-dur-fade)_var(--etro-spring-reveal)]',
  'group-data-active/iso:fill-warning group-data-active/iso:stroke-warning group-data-active/iso:[transition-delay:calc(var(--dp-delay,0ms)+var(--etro-dur-morph))]',
);

/**
 * A line that draws itself on, on a face `w` by `h` units, `ms` after the scene starts to play. It is painted on the
 * face, so its weight is given in the face's own measure: `--scene-ink` scene units across (set where the scene is
 * shown, so it reads as about 1.5px however large the scene is drawn), divided by the face's size across the line:
 * its height for a line along the face (`u`), its width for one up it (`v`), both for one that turns (`any`).
 */
export const drawn = (w: number, h: number, ms: number, along: 'u' | 'v' | 'any' = 'any') =>
  ({
    ...isoDelay(ms),
    strokeWidth: `calc(var(--scene-ink, ${drawnWidth(1, 1)}) / ${+(along === 'u' ? h : along === 'v' ? w : Math.sqrt(w * h)).toFixed(4)})`,
  }) as React.CSSProperties;

/** A round mark on a face `w` by `h` units, kept round whatever the face's shape. */
export function Dot({
  x,
  y,
  r,
  w,
  h,
  ...props
}: { x: number; y: number; r: number; w: number; h: number } & React.ComponentProps<'ellipse'>) {
  return <ellipse cx={x} cy={y} rx={r / w} ry={r / h} {...props} />;
}

/** A ring on a face `w` by `h` units, as a path: one that draws on closes whole. */
export function Ring({
  x,
  y,
  r,
  w,
  h,
  ...props
}: { x: number; y: number; r: number; w: number; h: number } & React.ComponentProps<'path'>) {
  const rx = +(r / w).toFixed(4);
  const ry = +(r / h).toFixed(4);
  return <path d={`M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`} {...props} />;
}

/** Evenly spaced strokes across a face, for vents, ribs and lines of text. `ends` shortens each in turn. */
export function Lines({
  from,
  to,
  at,
  count,
  upright = false,
  ends,
}: {
  from: number;
  to: number;
  at: [number, number];
  count: number;
  upright?: boolean;
  ends?: number[];
}) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => {
        const p = count === 1 ? at[0] : at[0] + ((at[1] - at[0]) * i) / (count - 1);
        const end = ends ? from + (to - from) * ends[i % ends.length]! : to;
        return upright ? (
          <line key={i} className={ISO_INK} x1={p} y1={from} x2={p} y2={end} />
        ) : (
          <line key={i} className={ISO_INK} x1={from} y1={p} x2={end} y2={p} />
        );
      })}
    </>
  );
}

/** The ground a scene stands on: a stone slab `w` by `d`. */
export const floor = (w: number, d: number): IsoPart => ({ id: 'floor', at: [0, 0, -0.35], size: [w, d, 0.35], tone: 'stone' });

/**
 * A server's unit, `w` by `d` and `h` high: vents and a light on its front. The light is on already (`lit`), comes on
 * once the scene has played (`late`, after `ms`), or is not drawn.
 */
export function unit(id: string, at: Vec3, size: Vec3, light: 'lit' | 'late' | 'none' = 'lit', ms = 0): IsoPart {
  const [w, , h] = size;
  return {
    id,
    at,
    size,
    left: (
      <>
        <Lines from={0.08} to={0.34} at={[0.32, 0.68]} count={3} />
        {light === 'none' ? null : (
          <Dot
            x={0.88}
            y={0.5}
            r={Math.min(0.18, h * 0.17)}
            w={w}
            h={h}
            className={light === 'late' ? ISO_LIGHT : ISO_LIT}
            style={light === 'late' ? isoDelay(ms) : undefined}
          />
        )}
      </>
    ),
    right: <line className={ISO_INK} x1={0.12} y1={0.5} x2={0.88} y2={0.5} />,
  };
}

/** A container: a crate with ribs on its sides. */
export const crate = (id: string, at: Vec3, size: Vec3 = [2.2, 2.2, 1.5]): IsoPart => ({
  id,
  at,
  size,
  left: <Lines upright from={0.16} to={0.84} at={[0.22, 0.78]} count={4} />,
  right: <Lines upright from={0.16} to={0.84} at={[0.22, 0.78]} count={4} />,
});

/** A sheet lying flat, its lines of text on top (a compose file, a Dockerfile, a plan). */
export const sheet = (id: string, at: Vec3, size: Vec3, ends: number[] = [1, 0.7, 0.9, 0.55, 0.8]): IsoPart => ({
  id,
  at,
  size,
  top: <Lines from={0.16} to={0.84} at={[0.16, 0.7]} count={ends.length} ends={ends} />,
});
