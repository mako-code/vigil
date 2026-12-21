"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { inputVariants } from "@/etro/ui/input";

export type NativeSelectProps = Omit<React.ComponentProps<"select">, "size"> & {
  size?: "sm" | "default" | "lg";
};

/**
 * One chevron at rest. While the control is focused or pressed it opens into an up-and-down pair, the mark of a
 * system picker, and closes back when you leave.
 */
function PickerMark() {
  const leg = "transition-[translate,opacity] duration-(--etro-dur-press) ease-press";
  return (
    // A box of no width in the line just after the select, so the chevron sits 12px inside the select's own end
    // whatever width the select is given.
    <span aria-hidden="true" className="pointer-events-none relative w-0 shrink-0 self-stretch">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        data-slot="native-select-icon"
        className="lucide pointer-events-none absolute end-3 top-1/2 size-3.5 -translate-y-1/2 overflow-visible text-muted-foreground"
      >
        <path
          d="M7 9L12 4L17 9"
          className={cn(leg, "translate-y-[5.5px] opacity-0 group-focus-within/native-select:translate-y-0 group-focus-within/native-select:opacity-100 group-active/native-select:translate-y-0 group-active/native-select:opacity-100")}
        />
        <path
          d="M7 15L12 20L17 15"
          className={cn(leg, "-translate-y-[5.5px] group-focus-within/native-select:translate-y-0 group-active/native-select:translate-y-0")}
        />
      </svg>
    </span>
  );
}

/**
 * The platform's own select, dressed in Etro's control edge. Use it on touch-first screens and in long
 * forms, where the operating system picker is faster than any custom popup.
 */
function NativeSelect({ className, size = "default", ...props }: NativeSelectProps) {
  return (
    // The chevron follows the select in its line, so it sits at the select's own end whatever width the select is
    // given. A select given a width of its own (w-auto, w-48) takes the wrapper with it, inline, so in a row of filters
    // it holds only its own width; neither runs past its line.
    <div
      data-slot="native-select-wrapper"
      className="group/native-select relative flex w-full max-w-full min-w-0 items-center align-middle has-[select:disabled]:opacity-50 has-[>select:not(.w-full)]:inline-flex has-[>select:not(.w-full)]:w-auto"
    >
      <select
        data-slot="native-select"
        className={cn(
          inputVariants({ size }),
          "max-w-full cursor-pointer appearance-none pe-8 disabled:opacity-100 pointer-coarse:text-base",
          "dark:[&_optgroup]:bg-popover dark:[&_option]:bg-popover",
          className,
        )}
        {...props}
      />
      <PickerMark />
    </div>
  );
}

function NativeSelectOption(props: React.ComponentProps<"option">) {
  return <option data-slot="native-select-option" {...props} />;
}

function NativeSelectOptGroup(props: React.ComponentProps<"optgroup">) {
  return <optgroup data-slot="native-select-optgroup" {...props} />;
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
