"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useBreath } from "@/etro/lib/mote";
import { cn } from "@/etro/lib/utils";

/**
 * The drawing's grid, in units: a sphere of radius 32, and in it a round window of radius 20 whose centre sits 4
 * to the right and 4 up. The sea lies level on the sphere's own centre line. At 16 and 24px every edge of the
 * window and the sea's surface land on whole pixels.
 */
export const GATE = { size: 64, radius: 32, window: 20, offset: 4, sea: 32 } as const;

const WINDOW_X = GATE.radius + GATE.offset;
const WINDOW_Y = GATE.radius - GATE.offset;
/** The lowest point of the window: where a drained sea stands. */
const FOOT = WINDOW_Y + GATE.window;

/** While the length of the work is unknown the sea swells between these two levels. */
export const GATE_SWELL = { low: 0.375, high: 0.875 } as const;

/** A level held to 0 to 1. Anything that is not a number is a drained window. */
export function clampLevel(level: number): number {
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
}

/**
 * Where the sea's surface stands on the grid for a level from 0 to 1. At 0 it is at the foot of the window, so
 * the window is empty. At 1 it lies on the sphere's centre line: a level sea, the drawing at rest.
 */
export function seaLine(level: number): number {
  return FOOT - (FOOT - GATE.sea) * clampLevel(level);
}

/** How far the swell lifts the sea above its low level, in grid units. */
export const SWELL_RISE = seaLine(GATE_SWELL.low) - seaLine(GATE_SWELL.high);

const SWELL: Keyframe[] = [{ translate: "0 0" }, { translate: `0 ${-SWELL_RISE}px` }, { translate: "0 0" }];

export type GateProps = Omit<React.ComponentProps<"svg">, "children"> & {
  /** How far the work has come, from 0 to 1. 0 is a drained window; 1 is the sea level on the sphere's centre line. */
  level?: number;
  /** For work of unknown length: the sea swells in place and `level` is not read. Still under reduced motion. */
  swell?: boolean;
  /**
   * Draws the sphere. Turn it off on an ink ground, where the ground is the sphere: the drawing is then cropped
   * to its window, which reads as a round window opened in the ink.
   */
  shell?: boolean;
};

/**
 * Etro's Gate, the logo: a sphere with one round window, and in the window only a level teal sea. It is the
 * system at work. The sea rises as the work does, lies level when the work is done, and drains away when it fails.
 * Every change of level is a transition on the settle spring, so a new level takes over from wherever the sea
 * stands. Nothing but the sea is ever drawn in the window.
 *
 * The sphere takes `currentColor`, the window takes `--gate-sky` (the ground it is cut into), and the sea is
 * the teal of `--signal`. It is a picture of progress, hidden from assistive technology: give the element around
 * it the progressbar role, or say the state in words.
 */
function Gate({ level = 0, swell = false, shell = true, className, ...props }: GateProps) {
  const id = React.useId();
  const swelling = React.useRef<SVGGElement>(null);
  useBreath(swelling, SWELL, { active: swell });
  const shown = swell ? GATE_SWELL.low : clampLevel(level);
  const box = shell ? `0 0 ${GATE.size} ${GATE.size}` : `${WINDOW_X - GATE.window} ${WINDOW_Y - GATE.window} ${GATE.window * 2} ${GATE.window * 2}`;
  return (
    <svg
      viewBox={box}
      aria-hidden="true"
      // The swell is a held working state: it lasts as long as the work, so the drawing says it is busy.
      aria-busy={swell || undefined}
      data-slot="gate"
      data-level={shown}
      data-swell={swell || undefined}
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      <defs>
        <clipPath id={id}>
          <circle cx={WINDOW_X} cy={WINDOW_Y} r={GATE.window} />
        </clipPath>
      </defs>
      {shell ? <circle data-slot="gate-sphere" cx={GATE.radius} cy={GATE.radius} r={GATE.radius} fill="currentColor" /> : null}
      <circle data-slot="gate-window" cx={WINDOW_X} cy={WINDOW_Y} r={GATE.window} style={{ fill: "var(--gate-sky, var(--background))" }} />
      <g clipPath={`url(#${id})`}>
        <g ref={swelling} className="[transition:translate_var(--etro-dur-settle)_var(--etro-spring-settle)] reduced:transition-none!">
          <rect
            data-slot="gate-sea"
            x={WINDOW_X - GATE.window}
            y={0}
            width={GATE.window * 2}
            height={GATE.window * 2}
            className="fill-signal [transition:translate_var(--etro-dur-settle)_var(--etro-spring-settle)] reduced:transition-none!"
            style={{ translate: `0 ${seaLine(shown)}px` }}
          />
        </g>
      </g>
    </svg>
  );
}

export { Gate };
