"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Toggle as BaseToggle } from "@base-ui/react/toggle";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/etro/lib/utils";

const toggleVariants = cva(
  [
    "group/toggle group/icon relative isolate inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap select-none",
    "text-muted-foreground outline-none hover:bg-accent focus-visible:focus-ring",
    "data-pressed:text-foreground",
    "data-disabled:cursor-not-allowed data-disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        default: "[--etro-toggle-r:var(--radius-md)]",
        // Rests on the page: a line, no shadow. The shade sits inside the line, so its corner is 1px tighter.
        outline:
          "border border-input bg-card text-foreground hover:border-border-strong [--etro-toggle-r:calc(var(--radius-md)-1px)]",
      },
      size: {
        sm: "h-7 min-w-7 px-2 text-ui [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-8 min-w-8 px-2 text-ui",
        lg: "h-9 min-w-9 px-3 text-ui",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

/**
 * The on state: a shade of the selection tint drawn down over the cap from its top edge, and rolled back up when
 * the toggle turns off. The clip carries the corner, so the shade keeps the cap's curve at every point of its
 * travel. A keyboard press shows the final state at once; reduced motion fades the whole shade.
 */
function ToggleShade() {
  return (
    <span
      aria-hidden="true"
      data-slot="toggle-shade"
      className={cn(
        "pointer-events-none absolute inset-0 -z-10 bg-selected",
        "[clip-path:inset(0_0_100%_0_round_var(--etro-toggle-r))] group-data-pressed/toggle:[clip-path:inset(0_0_0_0_round_var(--etro-toggle-r))]",
        "transition-[clip-path] duration-(--etro-dur-toggle) ease-toggle group-data-[input=keyboard]/toggle:transition-none",
        "reduced:[clip-path:inset(0_round_var(--etro-toggle-r))] reduced:opacity-0 reduced:group-data-pressed/toggle:opacity-100",
        "reduced:transition-opacity reduced:duration-100 reduced:ease-out",
      )}
    />
  );
}

/** Marks how the last activation happened, so a keyboard press skips the shade's travel and shows the final state. */
function inputModality<E extends HTMLElement>(
  onKeyDown?: React.KeyboardEventHandler<E>,
  onPointerDown?: React.PointerEventHandler<E>,
) {
  return {
    onKeyDown: (event: React.KeyboardEvent<E>) => {
      if (event.key === "Enter" || event.key === " ") event.currentTarget.dataset.input = "keyboard";
      onKeyDown?.(event);
    },
    onPointerDown: (event: React.PointerEvent<E>) => {
      event.currentTarget.dataset.input = "pointer";
      onPointerDown?.(event);
    },
  };
}

export type ToggleProps = BaseToggle.Props & VariantProps<typeof toggleVariants>;

/**
 * A two-state button. On, a shade of the selection tint is drawn down over it from the top edge and the label
 * takes full ink; off, the shade rolls back up. Etro icons inside answer the toggle's hover through `group/icon`.
 */
function Toggle({ className, variant, size, onKeyDown, onPointerDown, children, ...props }: ToggleProps) {
  return (
    <BaseToggle
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size }), "pressable", className)}
      {...inputModality(onKeyDown, onPointerDown)}
      {...props}
    >
      <ToggleShade />
      {children}
    </BaseToggle>
  );
}

export { Toggle, ToggleShade, toggleVariants, inputModality };
