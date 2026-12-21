"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Input as BaseInput } from "@base-ui/react/input";
import { cva, type VariantProps } from "class-variance-authority";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { Trace, useCaretTrace, useTrace } from "@/etro/ui/trace";

/**
 * The edge, fill and states every Etro text control shares, for a box that holds an input. A field rests on the
 * page, so it has a line and no shadow: the edge is `border-input`, held at 3:1, on a white fill. Under the pointer
 * the edge shifts a third of the way to lavender; with focus inside it turns lavender.
 */
const controlSurface = [
  "rounded-md border border-input bg-card text-foreground",
  "transition-[border-color,background-color] duration-(--etro-dur-fade) ease-out",
  "hover:border-mark-edge",
  "focus-within:border-mark focus-within:focus-ring-inset",
  "has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-50",
  "has-[input[aria-invalid=true]]:border-destructive has-[input[data-invalid]]:border-destructive",
];

/** A bare input drawn as its own field, for controls that cannot hold the traced frame. */
const inputVariants = cva(
  [
    "w-full min-w-0 rounded-md border border-input bg-card text-ui text-foreground",
    "placeholder:text-muted-foreground selection:bg-selected",
    "outline-none transition-[border-color,background-color] duration-(--etro-dur-fade) ease-out",
    "hover:border-mark-edge",
    "focus-visible:border-mark focus-visible:focus-ring-inset",
    // Pressing the field's label shows this ring from the moment the pointer goes down.
    "data-label-press:border-mark data-label-press:focus-ring-inset",
    "data-disabled:cursor-not-allowed data-disabled:opacity-50 disabled:cursor-not-allowed disabled:opacity-50",
    "aria-invalid:border-destructive data-invalid:border-destructive",
    "file:mr-3 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-ui file:font-medium file:text-foreground",
  ],
  {
    variants: {
      size: {
        sm: "min-h-7 px-2 py-0.5",
        default: "min-h-8 px-3 py-1",
        lg: "min-h-9 px-3 py-1.5",
      },
    },
    defaultVariants: { size: "default" },
  },
);

/**
 * The traced frame around the input. Pointed at, its edge shifts toward lavender and a hairline follows the pointer
 * along it; with focus its line turns lavender and a ring draws round it from the top both ways; while you type, the
 * hairline rides the caret along its foot. An invalid value turns the line and its hairline red.
 */
const frameVariants = cva(
  [
    "etro-host flex w-full min-w-0 items-center rounded-md border border-input bg-card text-ui text-foreground [--etro-bw:1px] [--etro-r:6px]",
    "transition-[border-color] duration-(--etro-dur-fade) ease-out",
    "data-hover:border-mark-edge focus-within:border-mark data-label-press:border-mark",
    "has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-50 has-[input:disabled]:data-hover:border-input",
    "has-[input[aria-invalid=true]]:border-destructive has-[input[data-invalid]]:border-destructive",
    // On a red line the hairline is a deeper red, so the edge still answers the pointer.
    "has-[input[aria-invalid=true]]:[--etro-rim-color:color-mix(in_oklab,var(--destructive),var(--foreground)_40%)] has-[input[data-invalid]]:[--etro-rim-color:color-mix(in_oklab,var(--destructive),var(--foreground)_40%)]",
  ],
  {
    variants: {
      size: {
        sm: "min-h-7 px-2",
        default: "min-h-8 px-3",
        lg: "min-h-9 px-3",
      },
    },
    defaultVariants: { size: "default" },
  },
);

export type InputProps = Omit<BaseInput.Props, "size"> & VariantProps<typeof inputVariants>;

const CARET_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

/**
 * A text input that joins Field validation and labelling automatically. `className` styles the traced frame, and
 * its text styles reach the input inside; every other prop, and the ref, go to the input.
 */
function Input({ className, size, type = "text", ref, style, ...props }: InputProps) {
  const host = React.useRef<HTMLSpanElement>(null);
  const field = React.useRef<HTMLInputElement>(null);
  const trace = useTrace<HTMLSpanElement>();
  const ride = useCaretTrace(host, field);
  const listen = React.useCallback(
    (el: HTMLInputElement | null) => {
      if (!el) return;
      const onInput = () => requestAnimationFrame(ride);
      const onKey = (e: KeyboardEvent) => CARET_KEYS.has(e.key) && ride();
      el.addEventListener("input", onInput);
      el.addEventListener("keyup", onKey);
      return () => {
        el.removeEventListener("input", onInput);
        el.removeEventListener("keyup", onKey);
      };
    },
    [ride],
  );
  return (
    <span
      data-slot="input-frame"
      ref={mergeRefs(host, trace) as React.Ref<HTMLSpanElement>}
      // A press on the frame's padding focuses the input, as a press on a bare field would.
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget || !field.current || field.current.disabled) return;
        e.preventDefault();
        field.current.focus();
      }}
      className={cn(frameVariants({ size }), className)}
    >
      <BaseInput
        data-slot="input"
        type={type}
        // Stretched past the frame's line by a pixel each way, so the input itself is the full control height.
        className="-my-px w-full min-w-0 self-stretch bg-transparent text-foreground outline-none placeholder:text-muted-foreground selection:bg-selected disabled:cursor-not-allowed file:mr-3 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-ui file:font-medium file:text-foreground"
        style={style}
        {...props}
        ref={mergeRefs(field, listen, ref) as React.Ref<HTMLInputElement>}
      />
      <Trace />
    </span>
  );
}

export { Input, inputVariants, controlSurface };
