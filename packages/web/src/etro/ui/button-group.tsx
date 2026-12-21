"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/etro/lib/utils";
import { Separator } from "@/etro/ui/separator";

/**
 * The seams between segments are hairlines of the control edge. The two seams that touch the segment under the
 * pointer, or with keyboard focus, draw back to short ticks on the press spring, so the action you are about to
 * take opens out of the shared surface while the group stays one piece. Separators between filled segments do the same.
 */
const buttonGroupVariants = cva(
  [
    "group/button-group relative isolate flex w-fit items-stretch",
    // Every segment is positioned, so the seam it draws sits on its own edge.
    "[&>*]:relative [&>*]:focus-visible:z-10",
    // A segment after another segment (not after a separator) draws the seam on its leading edge, over the
    // trailing line of the segment before it, which gives way.
    "[&>:not([data-slot=separator])+:not([data-slot=separator])]:before:pointer-events-none [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:absolute [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:z-20 [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:bg-input",
    "[&>:not([data-slot=separator])+:not([data-slot=separator])]:before:transition-[clip-path] [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:duration-(--etro-dur-press) [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:ease-press",
    "[&>[data-slot=separator]]:transition-[clip-path] [&>[data-slot=separator]]:duration-(--etro-dur-press) [&>[data-slot=separator]]:ease-press",
  ],
  {
    variants: {
      orientation: {
        horizontal: [
          "[&>*:not(:first-child)]:rounded-s-none [&>*:not(:last-child)]:rounded-e-none [&>[data-slot]:not(:first-child)]:border-s-0",
          "[&>:not([data-slot=separator]):has(+:not([data-slot=separator]))]:border-e-transparent",
          "[&>:not([data-slot=separator])+:not([data-slot=separator])]:before:-inset-y-px [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:-start-px [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:w-px",
          "[&>*:is(:hover,:focus-visible)]:before:[clip-path:inset(30%_0)] [&>*:is(:hover,:focus-visible)+*]:before:[clip-path:inset(30%_0)]",
          "[&>*:is(:hover,:focus-visible)+[data-slot=separator]]:[clip-path:inset(30%_0)] [&>[data-slot=separator]:has(+:is(:hover,:focus-visible))]:[clip-path:inset(30%_0)]",
        ],
        vertical: [
          "flex-col [&>*:not(:first-child)]:rounded-t-none [&>*:not(:last-child)]:rounded-b-none [&>[data-slot]:not(:first-child)]:border-t-0",
          "[&>:not([data-slot=separator]):has(+:not([data-slot=separator]))]:border-b-transparent",
          "[&>:not([data-slot=separator])+:not([data-slot=separator])]:before:-inset-x-px [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:-top-px [&>:not([data-slot=separator])+:not([data-slot=separator])]:before:h-px",
          "[&>*:is(:hover,:focus-visible)]:before:[clip-path:inset(0_30%)] [&>*:is(:hover,:focus-visible)+*]:before:[clip-path:inset(0_30%)]",
          "[&>*:is(:hover,:focus-visible)+[data-slot=separator]]:[clip-path:inset(0_30%)] [&>[data-slot=separator]:has(+:is(:hover,:focus-visible))]:[clip-path:inset(0_30%)]",
        ],
      },
    },
    defaultVariants: { orientation: "horizontal" },
  },
);

export type ButtonGroupProps = React.ComponentProps<"div"> & VariantProps<typeof buttonGroupVariants>;

function ButtonGroup({ className, orientation, ...props }: ButtonGroupProps) {
  const o = orientation ?? "horizontal";
  return (
    <div
      role="group"
      data-slot="button-group"
      data-orientation={o}
      className={cn(buttonGroupVariants({ orientation: o }), className)}
      {...props}
    />
  );
}

function ButtonGroupText({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="button-group-text"
      className={cn(
        "flex items-center gap-2 rounded-md border border-input bg-muted px-3 text-ui font-medium text-muted-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function ButtonGroupSeparator({ className, orientation = "vertical", ...props }: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="separator"
      orientation={orientation}
      className={cn("relative z-[1] m-0! self-stretch bg-input data-[orientation=vertical]:h-auto", className)}
      {...props}
    />
  );
}

export { ButtonGroup, ButtonGroupSeparator, ButtonGroupText, buttonGroupVariants };
