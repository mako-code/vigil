"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useNow, useNowKnown } from "@/etro/hooks/use-now";
import { PATINA } from "@/etro/lib/time-words";
import { cn } from "@/etro/lib/utils";

export type PatinaAge = "fresh" | "recent" | "settled";

/** How settled a thing is, from 0 (just arrived) to 1 (time has settled on it). The scale is in orders of time. */
export function patinaOf(elapsed: number, freshFor: number = PATINA.freshFor, settledAfter: number = PATINA.settledAfter): number {
  if (elapsed <= freshFor) return 0;
  if (elapsed >= settledAfter) return 1;
  return Math.log(elapsed / freshFor) / Math.log(settledAfter / freshFor);
}

const WEIGHT: Record<PatinaAge, number> = { fresh: 600, recent: 500, settled: 400 };

/** The mark moves in 24 steps over the whole scale, so between steps nothing on the page changes. */
const STEPS = 24;

export type PatinaProps = React.ComponentProps<"div"> & {
  /** When the thing arrived or last changed, in ms since the epoch. */
  at: number;
  /** How long it counts as fresh, in ms. */
  freshFor?: number;
  /** After how long time has fully settled on it, in ms. */
  settledAfter?: number;
};

/**
 * Patina. Age you can see. A fresh thing carries a teal hairline along its top, as wide as the box. The line shortens
 * toward its start as the thing ages and is gone once it has settled, and its title steps from semibold to regular.
 * No text fades: words keep their color and their contrast at every age. Mark the title with `data-patina="title"`.
 */
function Patina({ at, freshFor = PATINA.freshFor, settledAfter = PATINA.settledAfter, className, children, ...props }: PatinaProps) {
  const known = useNowKnown();
  const now = useNow(5000);
  const age = known ? Math.round(patinaOf(now - at, freshFor, settledAfter) * STEPS) / STEPS : 1;
  const tier: PatinaAge = age === 0 ? "fresh" : age < 1 ? "recent" : "settled";
  return (
    <div
      data-slot="patina"
      data-age={tier}
      className={cn(
        "relative",
        // The title's weight follows the age in three steps, never in between, so no line of text changes width as it ages.
        "[&_[data-patina=title]]:[font-weight:var(--patina-weight)]",
        className,
      )}
      {...props}
      style={{ ...props.style, "--patina-weight": WEIGHT[tier] } as React.CSSProperties}
    >
      <span
        aria-hidden="true"
        data-slot="patina-mark"
        data-timer=""
        className="pointer-events-none absolute inset-x-0 top-0 h-0.5 origin-left bg-signal [transition:scale_var(--etro-dur-morph)_var(--etro-spring-morph)] reduced:transition-none"
        style={{ scale: `${1 - age} 1` }}
      />
      {children}
    </div>
  );
}

export { Patina };
