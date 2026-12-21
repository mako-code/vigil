"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useSurface } from "@/etro/ui/strike";
import { Trace, attachRow } from "@/etro/ui/trace";

/**
 * A checkbox in Kinetic hairline. Its whole row answers: pointed at, the box's edge shifts toward lavender and its
 * hairline sits on the side nearest the pointer; a press shrinks the box to 88% on the strike spring and lets it
 * spring back. Checking condenses the lavender fill from 40% of the box on the morph spring and draws the check on
 * 50ms behind it; unchecking undraws it from wherever it is. Focus draws the ring round the box.
 * The root is a 24px target; the visible box sits inside it.
 */
function Checkbox({ className, ref, ...props }: BaseCheckbox.Root.Props) {
  const surface = useSurface<HTMLElement>({ keys: [" "], trace: true });
  const row = React.useCallback((el: HTMLElement | null) => (el ? attachRow(el) : undefined), []);
  return (
    <BaseCheckbox.Root
      data-slot="checkbox"
      className={cn(
        "group/checkbox relative inline-grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm outline-none",
        "data-disabled:cursor-not-allowed data-disabled:opacity-50 data-readonly:cursor-default",
        // The box's edge, by state: invalid over checked over pointed at over rest.
        "data-hover:[--box-hover:var(--mark-edge)] data-row-hover:[--box-hover:var(--mark-edge)] data-disabled:[--box-hover:var(--input)]",
        "data-checked:[--box-on:var(--mark)] data-indeterminate:[--box-on:var(--mark)]",
        // Checked and pointed at, the fill deepens a little, as a filled button's does.
        "data-hover:[--box-fill:color-mix(in_oklab,var(--mark),var(--foreground)_14%)] data-row-hover:[--box-fill:color-mix(in_oklab,var(--mark),var(--foreground)_14%)] data-disabled:[--box-fill:var(--mark)]",
        "data-invalid:[--box-bad:var(--destructive)] aria-invalid:[--box-bad:var(--destructive)]",
        className,
      )}
      {...props}
      ref={mergeRefs(surface, row, ref) as React.Ref<HTMLButtonElement>}
      inputRef={mergeRefs(unpinHiddenInput, props.inputRef)}
    >
      <span
        data-slot="checkbox-box"
        aria-hidden="true"
        data-ring-from-parent=""
        className={cn(
          // A 16px box drawn with one line. Checked, the touch condenses into it and the check is drawn on.
          "etro-host etro-ctl grid size-4 place-items-center rounded-sm border bg-card text-mark-foreground [--etro-bw:1px] [--etro-r:4px] [--etro-rim-size:40px]",
          "border-[var(--box-bad,var(--box-on,var(--box-hover,var(--input))))]",
          "before:absolute before:-inset-px before:-z-10 before:rounded-[inherit] before:bg-[var(--box-fill,var(--mark))] before:opacity-0 before:scale-[calc(1-0.6*var(--etro-reach))]",
          "before:[transition:scale_var(--etro-dur-morph)_var(--etro-spring-morph),opacity_var(--etro-dur-fade)_ease-out,background-color_var(--etro-dur-fade)_ease-out]",
          "group-data-checked/checkbox:before:scale-100 group-data-checked/checkbox:before:opacity-100",
          "group-data-indeterminate/checkbox:before:scale-100 group-data-indeterminate/checkbox:before:opacity-100",
        )}
      >
        <Trace />
        <svg viewBox="0 0 24 24" fill="none" className="size-3 overflow-visible">
          <path
            d="M5 12.5l4.5 4.5L19 7.5"
            pathLength={1}
            stroke="currentColor"
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cn(
              "[stroke-dasharray:1_1] [stroke-dashoffset:1]",
              "transition-[stroke-dashoffset] duration-(--etro-dur-morph) ease-morph",
              "group-data-checked/checkbox:[stroke-dashoffset:0] group-data-checked/checkbox:delay-50",
              "group-data-indeterminate/checkbox:hidden",
            )}
          />
          <path
            d="M6 12h12"
            pathLength={1}
            stroke="currentColor"
            strokeWidth={3}
            strokeLinecap="round"
            className={cn(
              "[stroke-dasharray:1_1] [stroke-dashoffset:1]",
              "transition-[stroke-dashoffset] duration-(--etro-dur-morph) ease-morph",
              "group-data-indeterminate/checkbox:[stroke-dashoffset:0] group-data-indeterminate/checkbox:delay-50",
            )}
          />
        </svg>
      </span>
    </BaseCheckbox.Root>
  );
}

export { Checkbox };
