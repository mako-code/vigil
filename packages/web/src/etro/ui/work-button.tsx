"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion, useTransform } from "motion/react";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useSeal, useSleight, type Sleight } from "@/etro/hooks/use-sleight";
import type { Character, RunResult, SleightStatus, Work } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { Button, type ButtonProps } from "@/etro/ui/button";
import { DrawnAlert, DrawnCheck, IconSwap, Roll } from "@/etro/ui/roll";

export type WorkButtonLabels = Record<SleightStatus, string>;

export type WorkButtonProps<T = unknown> = Omit<ButtonProps, "onClick" | "children" | "working" | "loading" | "seal" | "morph"> & {
  /** The real work. The button works for exactly as long as this runs, and its outcome is this promise's. */
  work: Work<T>;
  /** The words for each state, such as { idle: "Pay", working: "Paying", done: "Paid", failed: "Try again" }. */
  labels: WorkButtonLabels;
  /** An icon beside the idle and working label. Done and failed draw a check and an alert in its place. */
  icon?: React.ReactNode;
  /** How the performance behaves. `pace` is how long the work usually takes, in ms. */
  character?: Character;
  /** Traces each run for the Sleight inspector. */
  name?: string;
  /** Runs before the work. Return false to stop, for example when a form is not ready. */
  check?: () => boolean;
  /** Called with the work's result once it ends. A run replaced by a newer one is not reported. */
  onSettle?: (result: RunResult<T>) => void;
  /** Share a Sleight that another part of the page performs. The button then runs the work on it. */
  sleight?: Sleight;
  /** Another performance already shows this work, so the button only says it in words: no line on its edge. */
  quiet?: boolean;
  /** How long the outcome's words stay before the idle label returns, in ms. False keeps them. */
  revert?: number | false;
};

const STATES: SleightStatus[] = ["idle", "working", "done", "failed"];

/**
 * A button that runs real work. While the work runs, a teal line is written round its edge from the top left, clockwise,
 * slowing as it nears the start, and closes only when the work completes; then a green line seals the edge and a check
 * draws. A failure runs the line back, seals the edge in red and draws an alert. The label rolls to the real state. The
 * button is as wide as its widest state from the start, so it never resizes.
 */
function WorkButton<T = unknown>({
  work,
  labels,
  icon,
  character,
  name,
  check,
  onSettle,
  sleight: shared,
  quiet = false,
  revert = 2000,
  variant = "secondary",
  className,
  ...props
}: WorkButtonProps<T>) {
  const own = useSleight(character ?? { pace: 1200, failure: "unwind" }, { name });
  const sleight = shared ?? own;
  const seal = useSeal(sleight.status, 1100);
  const announce = useAnnounce();
  const [shown, setShown] = React.useState<SleightStatus>("idle");
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // The words follow the work, and the outcome gives way to the idle label after `revert`.
  const status = sleight.status;
  React.useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    setShown(status);
    if (status !== "idle") announce(labels[status]);
    if ((status === "done" || status === "failed") && revert !== false) timer.current = setTimeout(() => setShown("idle"), revert);
    // Announce once per change of status; the labels' identity does not matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, revert]);

  const working = status === "working";
  const go = () => {
    if (working || (check && !check())) return;
    void sleight.run(work).then((r) => {
      if (!r.ok && r.superseded) return;
      onSettle?.(r);
    });
  };

  const glyphOf = (s: SleightStatus) => (s === "done" ? "done" : s === "failed" ? "failed" : icon ? "icon" : null);
  const glyph = glyphOf(shown);
  // On a filled button the check and the alert take the label's ink; the seal round the edge carries the colour.
  const tinted = variant !== "default" && variant !== "destructive";
  const edge = !quiet && !sleight.still && status !== "idle";
  return (
    <Button
      {...props}
      variant={variant}
      // The still form keeps a whole teal line on the edge while it works, as the theme draws a lap under reduced motion.
      working={working && !quiet && sleight.still}
      seal={seal}
      aria-busy={working || undefined}
      // Base UI marks a disabled button that keeps focus with aria-disabled. This prop replaces its value, so it keeps
      // that case, or a screen reader hears an enabled button that does nothing.
      aria-disabled={working || props["aria-disabled"] || (props.disabled && props.focusableWhenDisabled) || undefined}
      data-status={shown}
      className={cn(
        !props.size?.startsWith("icon") && [
          "h-auto max-w-full py-0.5 whitespace-normal [overflow-wrap:anywhere]",
          props.size === "lg" ? "min-h-9" : props.size === "sm" ? "min-h-7" : props.size === "xs" ? "min-h-6" : "min-h-8",
        ],
        className,
      )}
      onClick={go}
    >
      {edge ? <Edge value={sleight.value} status={status} /> : null}
      <span data-slot="work-button-face" className="inline-grid min-w-0 max-w-full grid-cols-1 overflow-clip">
        {STATES.map((s) => (
          <span key={s} aria-hidden="true" className="invisible col-start-1 row-start-1 inline-flex min-w-0 items-center justify-center gap-1.5">
            {glyphOf(s) ? <span className="size-4 shrink-0" /> : null}
            {labels[s]}
          </span>
        ))}
        <span className="col-start-1 row-start-1 inline-flex min-w-0 items-center justify-center">
          <span
            data-icon={glyph ? "" : undefined}
            className="relative inline-flex min-w-0 [transition:translate_var(--etro-dur-morph)_var(--etro-spring-morph)] data-icon:max-w-[calc(100%-1.375rem)] data-icon:translate-x-[0.6875rem] reduced:transition-none"
          >
            <span aria-hidden="true" className="absolute top-1/2 right-[calc(100%+0.375rem)] flex -translate-y-1/2">
              {glyph ? (
                <IconSwap k={glyph} className={cn("size-4!", tinted && glyph === "done" && "text-success-text", tinted && glyph === "failed" && "text-destructive-text")}>
                  {glyph === "done" ? <DrawnCheck /> : glyph === "failed" ? <DrawnAlert /> : icon}
                </IconSwap>
              ) : null}
            </span>
            <Roll k={shown}>{labels[shown]}</Roll>
          </span>
        </span>
      </span>
    </Button>
  );
}

/**
 * The dash that draws the edge's line to a share of the way round. A closed line is drawn solid: a dash exactly as
 * long as the edge ends a hair short of where it began, and its square end leaves a notch in the corner where the two
 * meet. Exported for tests.
 */
export function edgeDash(value: number): string {
  const drawn = Math.round(Math.max(0, value) * 10000) / 100;
  return drawn >= 100 ? "none" : `${drawn.toFixed(2)} 100`;
}

/** The Sleight on the button's own edge: a teal line written round it by the work's value. */
function Edge({ value, status }: { value: Sleight["value"]; status: SleightStatus }) {
  const dash = useTransform(value, edgeDash);
  return (
    <svg aria-hidden="true" data-slot="work-button-edge" className="pointer-events-none absolute inset-0 z-[2] size-full overflow-visible">
      <motion.rect
        x="1"
        y="1"
        rx="5"
        pathLength={100}
        fill="none"
        strokeWidth={2}
        data-status={status}
        // Once the work is done the line has closed; it lets go as the green seal draws over it.
        className="stroke-signal [transition:stroke_var(--etro-dur-fade)_ease-out,opacity_var(--etro-dur-exit)_ease-in_var(--etro-dur-roll)] data-[status=done]:opacity-0 data-[status=failed]:stroke-destructive"
        style={{ width: "calc(100% - 2px)", height: "calc(100% - 2px)", strokeDasharray: dash }}
      />
    </svg>
  );
}

export { WorkButton };
