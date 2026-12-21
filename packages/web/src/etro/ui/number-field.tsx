"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { NumberField as BaseNumberField } from "@base-ui/react/number-field";
import { animate } from "motion/react";
import { MinusIcon, PlusIcon } from "@/etro/ui/icons-navigation";
import { ArrowLeftRightIcon } from "@/etro/ui/icons-direction";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useMotionTokens, useSpring } from "@/etro/lib/motion";
import { controlSurface } from "@/etro/ui/input";
import { labelClassName } from "@/etro/ui/label";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** number-field's words in German, keyed by the English it writes. */
const i18n = defineMessages("number-field", {
  de: {
    "Decrease": "Verringern",
    "Increase": "Erhöhen",
  },
});

const InputIdContext = React.createContext<string | undefined>(undefined);

/** A number input with steppers. Its label doubles as a scrub handle: drag it sideways to change the value. */
function NumberField({ className, id, ...props }: BaseNumberField.Root.Props) {
  const fallback = React.useId();
  const inputId = id ?? fallback;
  return (
    <InputIdContext.Provider value={inputId}>
      <BaseNumberField.Root
        data-slot="number-field"
        id={inputId}
        className={cn("group/number-field grid content-start gap-1.5", className)}
        {...props}
        inputRef={mergeRefs(unpinHiddenInput, props.inputRef)}
      />
    </InputIdContext.Provider>
  );
}

/**
 * The visible label, wrapped in a scrub area. Dragging it changes the value with no animation; on desktop
 * the pointer is locked so travel is unlimited, and a small floating cursor shows where the drag is.
 */
function NumberFieldScrubLabel({
  className,
  children,
  direction = "horizontal",
  pixelSensitivity = 4,
  ...props
}: BaseNumberField.ScrubArea.Props) {
  const inputId = React.useContext(InputIdContext);
  return (
    <BaseNumberField.ScrubArea
      data-slot="number-field-scrub-area"
      direction={direction}
      pixelSensitivity={pixelSensitivity}
      className={cn("w-fit cursor-ew-resize touch-none select-none data-[direction=vertical]:cursor-ns-resize", className)}
      {...props}
    >
      <label htmlFor={inputId} className={cn(labelClassName, "cursor-[inherit] decoration-input decoration-dashed underline-offset-4 hover:underline")}>
        {children}
      </label>
      <BaseNumberField.ScrubAreaCursor className="pointer-events-none">
        {/* It floats over the page, so it has a shadow and no line, except on dark grounds. */}
        <span className="flex size-6 items-center justify-center rounded-full bg-popover text-foreground shadow-float dark:border dark:border-border">
          <ArrowLeftRightIcon size={14} className="size-3.5" aria-hidden="true" />
        </span>
      </BaseNumberField.ScrubAreaCursor>
    </BaseNumberField.ScrubArea>
  );
}

/** The steppers sit 3px inside the field's 6px corner, as 24px targets with the 4px corner. */
const stepper = cn(
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none select-none",
  "hover:bg-accent hover:text-foreground focus-visible:focus-ring-inset pressable",
  "data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:hover:bg-transparent",
  "[&_svg]:size-3.5",
);

type NumberFieldGroupProps = BaseNumberField.Group.Props & { size?: "sm" | "default" | "lg" };

/** The input between a decrement and an increment button. Pass children to arrange the parts yourself. */
function NumberFieldGroup({ className, children, size = "default", ...props }: NumberFieldGroupProps) {
  return (
    <BaseNumberField.Group
      data-slot="number-field-group"
      className={cn(
        controlSurface,
        "flex w-full min-w-0 items-center gap-0.5 overflow-hidden px-0.5",
        size === "sm" && "h-7",
        size === "default" && "h-8",
        size === "lg" && "h-9",
        className,
      )}
      {...props}
    >
      {children ?? (
        <>
          <NumberFieldDecrement />
          <NumberFieldInput />
          <NumberFieldIncrement />
        </>
      )}
    </BaseNumberField.Group>
  );
}

function NumberFieldInput({ className, ...props }: BaseNumberField.Input.Props) {
  return (
    <BaseNumberField.Input
      data-slot="number-field-input"
      className={cn(
        "-my-px min-w-0 flex-1 self-stretch bg-transparent px-1 text-center text-ui text-foreground tabular-nums outline-none pointer-coarse:text-base",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Each press of a stepper ticks the number a step in its direction: up for an increase, down for a decrease, and
 * back on the press spring. Only the press that starts a step hops; held repeats, keys and scrubbing never move it.
 */
function useStepHop(direction: 1 | -1) {
  const press = useSpring("press");
  const { travel } = useMotionTokens();
  return (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.currentTarget.hasAttribute("data-disabled") || !travel.xs) return;
    const input = event.currentTarget.closest("[data-slot=number-field-group]")?.querySelector<HTMLElement>("[data-slot=number-field-input]");
    if (input) animate(input, { y: [-direction * travel.xs, 0] }, press);
  };
}

function NumberFieldDecrement({ className, children, onPointerDown, ...props }: BaseNumberField.Decrement.Props) {
  const t = useEtroMessages(i18n);
  const hop = useStepHop(-1);
  return (
    <BaseNumberField.Decrement
      data-slot="number-field-decrement"
      aria-label={t("Decrease")}
      className={cn(stepper, className)}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        hop(event);
      }}
      {...props}
    >
      {children ?? <MinusIcon aria-hidden="true" />}
    </BaseNumberField.Decrement>
  );
}

function NumberFieldIncrement({ className, children, onPointerDown, ...props }: BaseNumberField.Increment.Props) {
  const t = useEtroMessages(i18n);
  const hop = useStepHop(1);
  return (
    <BaseNumberField.Increment
      data-slot="number-field-increment"
      aria-label={t("Increase")}
      className={cn(stepper, className)}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        hop(event);
      }}
      {...props}
    >
      {children ?? <PlusIcon aria-hidden="true" />}
    </BaseNumberField.Increment>
  );
}

export { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput, NumberFieldScrubLabel };
