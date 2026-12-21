"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import { Separator as BaseSeparator } from "@base-ui/react/separator";
import { cn } from "@/etro/lib/utils";

export type SeparatorProps = BaseSeparator.Props & {
  /** Hides the separator from assistive technology when it only decorates. Defaults to true, like shadcn. */
  decorative?: boolean;
  /**
   * Draws the line out from its center as it scrolls into view, to mark where a new section begins. Off by default,
   * so separators in lists, menus and toolbars stay still while you scroll.
   */
  reveal?: boolean;
};

function Separator({ className, orientation = "horizontal", decorative = true, reveal = false, ...props }: SeparatorProps) {
  return (
    <BaseSeparator
      data-slot="separator"
      data-reveal={reveal || undefined}
      orientation={orientation}
      aria-hidden={decorative || undefined}
      className={cn(
        "shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:w-px data-[orientation=vertical]:self-stretch",
        // Scroll-linked, so it needs no JS and holds still when nothing scrolls.
        reveal && [
          "supports-[animation-timeline:view()]:animate-in supports-[animation-timeline:view()]:fade-in-0 supports-[animation-timeline:view()]:zoom-in-50",
          "supports-[animation-timeline:view()]:[animation-timeline:view()] supports-[animation-timeline:view()]:[animation-range:entry_0%_entry_100%]",
          "reduced:supports-[animation-timeline:view()]:animate-none",
        ],
        className,
      )}
      {...props}
    />
  );
}

export { Separator };
