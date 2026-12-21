"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { Glide, boxOf, useMarkedGlide } from "@/etro/ui/glide";
import { useSurface } from "@/etro/ui/strike";
import { Trace, attachRow } from "@/etro/ui/trace";

const RING = "[data-slot=radio-group-item][data-checked] [data-slot=radio-group-ring]";

/**
 * One choice from a set, in Kinetic hairline. The rings stay where they are and one lavender dot glides between
 * them: its leading edge runs ahead and its trailing edge follows, so it travels as a short capsule and seats as a
 * dot. Arrow keys glide it the same way, and a new choice mid-flight continues from where it is.
 */
function RadioGroup({ className, children, ref, ...props }: BaseRadioGroup.Props) {
  const [root, setRoot] = React.useState<HTMLDivElement | null>(null);
  const glide = useMarkedGlide(root, RING, "data-checked", (ring, group) => boxOf(ring, { l: 4, t: 4, r: 4, b: 4 }, group));
  return (
    <BaseRadioGroup data-slot="radio-group" ref={mergeRefs(setRoot, ref) as React.Ref<HTMLDivElement>} className={cn("group/radio-group relative grid gap-1.5", className)} {...props}>
      {children}
      {/* The one dot, above the rings. Decorative: each radio carries its own checked state. */}
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-[3]">
        <Glide glide={glide} kind="dot" />
      </span>
    </BaseRadioGroup>
  );
}

/**
 * A single radio. The root is a 24px target; the visible ring sits inside it. Pointed at, from the radio or its row,
 * the ring's edge shifts toward lavender and its hairline sits on the side nearest the pointer; a press shrinks it to
 * 88% and lets it spring back; chosen, it turns lavender as the group's dot arrives in it.
 */
function RadioGroupItem({ className, ref, ...props }: BaseRadio.Root.Props) {
  const surface = useSurface<HTMLElement>({ keys: [" "] });
  const row = React.useCallback((el: HTMLElement | null) => (el ? attachRow(el) : undefined), []);
  return (
    <BaseRadio.Root
      data-slot="radio-group-item"
      className={cn(
        "group/radio relative inline-grid size-6 shrink-0 cursor-pointer place-items-center rounded-full outline-none",
        "data-disabled:cursor-not-allowed data-disabled:opacity-50 data-readonly:cursor-default",
        "data-hover:[--box-hover:var(--mark-edge)] data-row-hover:[--box-hover:var(--mark-edge)] data-disabled:[--box-hover:var(--input)]",
        "data-checked:[--box-on:var(--mark)] data-invalid:[--box-bad:var(--destructive)]",
        className,
      )}
      {...props}
      ref={mergeRefs(surface, row, ref) as React.Ref<HTMLButtonElement>}
      inputRef={mergeRefs(unpinHiddenInput, props.inputRef)}
    >
      <span
        data-slot="radio-group-ring"
        aria-hidden="true"
        data-ring-from-parent=""
        className={cn(
          // A 16px ring drawn with one line. The dot that marks the choice glides in from the group.
          "etro-host etro-ctl size-4 rounded-full border bg-card [--etro-bw:1px] [--etro-r:999px] [--etro-rim-size:40px]",
          "border-[var(--box-bad,var(--box-on,var(--box-hover,var(--input))))]",
        )}
      >
        <Trace />
      </span>
      {/* Kept for code that reads it: the chosen state, drawn by the group's gliding dot. */}
      <span data-slot="radio-group-indicator" className="hidden" />
    </BaseRadio.Root>
  );
}

export { RadioGroup, RadioGroupItem };
