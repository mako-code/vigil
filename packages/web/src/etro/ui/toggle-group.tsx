"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle as BaseToggle } from "@base-ui/react/toggle";
import { motion } from "motion/react";
import type { VariantProps } from "class-variance-authority";
import { cn } from "@/etro/lib/utils";
import { useSpring } from "@/etro/lib/motion";
import { useSeat } from "@/etro/lib/moves";
import { inputModality, ToggleShade, toggleVariants } from "@/etro/ui/toggle";

type ToggleVariants = VariantProps<typeof toggleVariants>;

type ToggleGroupContextValue = ToggleVariants & {
  multiple: boolean;
  chipId: string;
  /** True when the last change came from the keyboard, so the chip lands instead of travelling. */
  instant: boolean;
};

const ToggleGroupContext = React.createContext<ToggleGroupContextValue>({
  variant: "default",
  size: "default",
  multiple: false,
  chipId: "",
  instant: false,
});

export type ToggleGroupProps = BaseToggleGroup.Props & ToggleVariants;

/**
 * A set of toggles. The default variant is a segmented control: a quiet track with each chosen option on a white
 * chip drawn with a line, and in single choice the one chip is seated on the next option. The outline variant
 * joins lined toggles edge to edge, each with its own shade.
 */
function ToggleGroup({
  className,
  variant = "default",
  size = "default",
  multiple = false,
  children,
  onKeyDownCapture,
  onPointerDownCapture,
  ...props
}: ToggleGroupProps) {
  const chipId = React.useId();
  const [instant, setInstant] = React.useState(false);
  const context = React.useMemo(
    () => ({ variant, size, multiple: Boolean(multiple), chipId, instant }),
    [variant, size, multiple, chipId, instant],
  );
  return (
    <BaseToggleGroup
      data-slot="toggle-group"
      data-variant={variant}
      multiple={multiple}
      onKeyDownCapture={(event) => {
        setInstant(true);
        onKeyDownCapture?.(event);
      }}
      onPointerDownCapture={(event) => {
        setInstant(false);
        onPointerDownCapture?.(event);
      }}
      className={cn(
        // Too long for its line, as on a phone or in a longer language, the toggles wrap onto more rows of the track.
        "group/toggle-group relative isolate inline-flex w-fit max-w-full flex-wrap items-center data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch",
        variant === "default" && "gap-0.5 rounded-lg bg-muted p-0.5 text-muted-foreground",
        variant === "outline" && "gap-0",
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={context}>{children}</ToggleGroupContext.Provider>
    </BaseToggleGroup>
  );
}

/** The chip under a chosen segment. In single choice it is one shared element that moves to the next choice. */
function Chip() {
  const group = React.useContext(ToggleGroupContext);
  const seat = useSeat();
  const toggle = useSpring("toggle");
  const shared = !group.multiple;
  return (
    <motion.span
      aria-hidden="true"
      data-slot="toggle-group-chip"
      layoutId={shared ? group.chipId : undefined}
      initial={shared || group.instant ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={group.instant ? { duration: 0 } : shared ? seat : toggle}
      // Motion needs the radius inline to keep the corners round while the chip stretches between segments.
      style={{ borderRadius: "var(--radius-md)" }}
      className="pointer-events-none absolute inset-0 -z-10 border border-border bg-card dark:bg-secondary hc:border-foreground"
    />
  );
}

const SEGMENT_SIZE = {
  sm: "h-6 min-w-6 px-2 [&_svg:not([class*='size-'])]:size-3.5",
  default: "h-7 min-w-7 px-3",
  lg: "h-8 min-w-8 px-3",
} as const;

export type ToggleGroupItemProps = BaseToggle.Props & ToggleVariants;

function ToggleGroupItem({ className, variant, size, onKeyDown, onPointerDown, render, children, ...props }: ToggleGroupItemProps) {
  const group = React.useContext(ToggleGroupContext);
  const v = variant ?? group.variant ?? "default";
  const s = size ?? group.size ?? "default";
  return (
    <BaseToggle
      data-slot="toggle-group-item"
      className={cn(
        v === "default"
          ? [
              "relative inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md text-ui font-medium whitespace-nowrap select-none",
              "outline-none hover:text-foreground data-pressed:text-foreground focus-visible:focus-ring-inset",
              "data-disabled:cursor-not-allowed data-disabled:opacity-50",
              "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
              SEGMENT_SIZE[s],
            ]
          : [
              toggleVariants({ variant: v, size: s }),
              "focus-visible:z-10 data-pressed:z-[1]",
              "in-data-[orientation=horizontal]:not-first:-ms-px in-data-[orientation=horizontal]:not-first:rounded-s-none in-data-[orientation=horizontal]:not-last:rounded-e-none",
              "in-data-[orientation=vertical]:not-first:-mt-px in-data-[orientation=vertical]:not-first:rounded-t-none in-data-[orientation=vertical]:not-last:rounded-b-none",
            ],
        // The press: the option sinks and its neighbours step aside along the group's axis, then come back as the
        // choice lands. The step is the paradigm's smallest travel, so reduced motion has none.
        "[--tg-step:calc(var(--etro-travel-xs)*0.75)] [--tg-x:var(--tg-step)] [--tg-y:0px]",
        "in-data-[orientation=vertical]:[--tg-x:0px] in-data-[orientation=vertical]:[--tg-y:var(--tg-step)]",
        "[transition:color_var(--etro-dur-fast)_cubic-bezier(0.2,0,0,1),background-color_var(--etro-dur-fast)_cubic-bezier(0.2,0,0,1),border-color_var(--etro-dur-fast)_cubic-bezier(0.2,0,0,1),scale_var(--etro-dur-press)_var(--etro-spring-press),translate_var(--etro-dur-press)_var(--etro-spring-press)]",
        "active:not-data-disabled:scale-(--etro-scale-press)",
        "[&:has(+_:active:not([data-disabled]))]:[translate:calc(var(--tg-x)*-1)_calc(var(--tg-y)*-1)]",
        "[:active:not([data-disabled])+&]:[translate:var(--tg-x)_var(--tg-y)]",
        className,
      )}
      {...inputModality(onKeyDown, onPointerDown)}
      render={
        render ??
        ((htmlProps, state) => (
          <button type="button" {...htmlProps}>
            {v === "default" ? state.pressed ? <Chip /> : null : <ToggleShade />}
            {children}
          </button>
        ))
      }
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem };
