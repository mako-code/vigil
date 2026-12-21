"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";

const badgeVariants = cva(
  [
    // A tag is a small rectangle, not a pill: 20px tall, with the smallest corner.
    "inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-sm border px-1.5 text-meta font-medium whitespace-nowrap",
    "transition-colors duration-(--etro-dur-fast) outline-none focus-visible:focus-ring [&>svg]:pointer-events-none [&>svg]:size-3.5 [&>svg]:shrink-0",
  ],
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground [a&]:hover:bg-primary/88",
        secondary: "border-transparent bg-secondary text-secondary-foreground [a&]:hover:bg-[color-mix(in_oklab,var(--secondary),var(--foreground)_6%)]",
        outline: "border-input text-foreground [a&]:hover:border-border-strong [a&]:hover:bg-accent",
        // A status is a mark plus words: a faint tint of its colour with a line, the mark in the status tone, and
        // the words left in the ink.
        success: "border-success/30 bg-success/10 text-foreground [&>[data-slot^=badge-]]:text-success-text [&>svg]:text-success-text",
        warning: "border-warning/60 bg-warning/14 text-foreground dark:border-warning/40 [&>[data-slot^=badge-]]:text-warning-text [&>svg]:text-warning-text",
        info: "border-info/30 bg-info/10 text-foreground [&>[data-slot^=badge-]]:text-info-text [&>svg]:text-info-text",
        destructive: "border-destructive/30 bg-destructive/10 text-foreground [&>[data-slot^=badge-]]:text-destructive-text [&>svg]:text-destructive-text",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

const STATUS_VARIANTS = new Set(["success", "warning", "info", "destructive"]);

/**
 * The live dot breathes three times (about three seconds in all) when the badge appears, then rests as a flat dot,
 * so it draws the eye to a fresh status without becoming motion that needs a pause control (WCAG 2.2.2). It holds
 * still under reduced motion.
 */
/** One breath of the live dot's ring, and how many it takes. */
const BREATH = { ms: 1100, count: 3 } as const;

function LiveDot() {
  const ring = React.useRef<HTMLSpanElement>(null);
  const reduced = useParadigm() === "reduced";
  React.useEffect(() => {
    const el = ring.current;
    if (!el || reduced || typeof el.animate !== "function") return;
    // Each breath swells and fades without a pause, so the dot is either breathing or at rest, never in between.
    const breath = el.animate(
      [
        { transform: "scale(1)", opacity: 0.7 },
        { transform: "scale(2.4)", opacity: 0 },
      ],
      { duration: BREATH.ms, iterations: BREATH.count, easing: "cubic-bezier(0, 0, 0.2, 1)" },
    );
    return () => breath.cancel();
  }, [reduced]);
  return (
    <span aria-hidden="true" data-slot="badge-live-dot" className="relative flex size-1.5 shrink-0">
      <span ref={ring} className="absolute inline-flex size-full rounded-full bg-current opacity-0" />
      <span className="relative inline-flex size-1.5 rounded-full bg-current" />
    </span>
  );
}

/** The mark a status badge carries when it has no icon of its own, so a status is never colour on words alone. */
function StatusDot() {
  return (
    <span
      aria-hidden="true"
      data-slot="badge-dot"
      className="size-1.5 shrink-0 rounded-full bg-current [[data-slot=badge]:has(>svg)>&]:hidden"
    />
  );
}

export type BadgeProps = useRender.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    /** Shows a live dot before the label. */
    live?: boolean;
  };

function Badge({ className, variant, live = false, render, children, ...props }: BadgeProps) {
  return useRender({
    defaultTagName: "span",
    render,
    props: {
      "data-slot": "badge",
      "data-variant": variant ?? "default",
      className: cn(badgeVariants({ variant }), className),
      children: (
        <>
          {live ? <LiveDot /> : STATUS_VARIANTS.has(variant ?? "") ? <StatusDot /> : null}
          {children}
        </>
      ),
      ...props,
    },
  });
}

export { Badge, badgeVariants };
