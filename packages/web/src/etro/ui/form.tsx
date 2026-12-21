"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Form as BaseForm } from "@base-ui/react/form";
import { animate } from "motion/react";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { SPRING_SETTLE_MS, useParadigm, useSpring } from "@/etro/lib/motion";

/** How long after a pointer submit a move of focus counts as the form sending you to a field. */
const SUBMIT_WINDOW_MS = 1000;

/** The box a person sees for a focused control: the control itself, or the drawn field around a borderless one. */
export function visibleBox(el: HTMLElement, stop: HTMLElement): HTMLElement {
  for (let box: HTMLElement | null = el, i = 0; box && box !== stop && i < 3; box = box.parentElement, i++) {
    if (parseFloat(getComputedStyle(box).borderTopWidth) > 0) return box;
  }
  return el;
}

/**
 * A form that validates its Fields on submit, focuses the first invalid one, and shows server errors passed
 * through `errors` under the matching field by name. After a pointer submit that finds something wrong, a ring
 * leaves the submit button and lands on the field focus moved to, so the jump is followed instead of discovered.
 */
function Form({ className, children, onPointerDownCapture, onFocusCapture, ref, ...props }: BaseForm.Props) {
  const form = React.useRef<HTMLFormElement>(null);
  const ring = React.useRef<HTMLSpanElement>(null);
  const submit = React.useRef<{ el: HTMLElement; at: number } | null>(null);
  const track = useSpring("track");
  const paradigm = useParadigm();
  const reduced = paradigm === "reduced";
  const hide = React.useRef<ReturnType<typeof setTimeout>>(undefined);

  React.useEffect(() => () => clearTimeout(hide.current), []);

  const travel = (target: HTMLElement) => {
    const root = form.current;
    const el = ring.current;
    const from = submit.current;
    // The press itself focuses the button; the form moving focus on to a field is what the ring follows.
    if (!from || target === from.el || from.el.contains(target)) return;
    submit.current = null;
    if (!root || !el || reduced || performance.now() - from.at > SUBMIT_WINDOW_MS) return;
    const base = root.getBoundingClientRect();
    const a = from.el.getBoundingClientRect();
    const box = visibleBox(target, root);
    const b = box.getBoundingClientRect();
    const radius = (x: Element) => getComputedStyle(x).borderTopLeftRadius;
    el.style.opacity = "1";
    // The real focus ring takes over where the travelling one lands: once the spring has settled, not after its tail.
    clearTimeout(hide.current);
    hide.current = setTimeout(() => {
      el.style.opacity = "0";
    }, SPRING_SETTLE_MS[paradigm].track);
    animate(
      el,
      {
        x: [a.left - base.left, b.left - base.left],
        y: [a.top - base.top, b.top - base.top],
        width: [a.width, b.width],
        height: [a.height, b.height],
        borderRadius: [radius(from.el), radius(box)],
      },
      track,
    );
  };

  return (
    <BaseForm
      ref={mergeRefs(form, ref)}
      data-slot="form"
      className={cn("relative grid gap-6", className)}
      onPointerDownCapture={(event) => {
        onPointerDownCapture?.(event);
        const button = (event.target as HTMLElement).closest<HTMLElement>("button[type=submit],input[type=submit]");
        submit.current = button && event.button === 0 ? { el: button, at: performance.now() } : null;
      }}
      onFocusCapture={(event) => {
        onFocusCapture?.(event);
        if (submit.current) travel(event.target as HTMLElement);
      }}
      {...props}
    >
      {children}
      <span
        ref={ring}
        aria-hidden="true"
        data-slot="form-focus-ring"
        className="pointer-events-none absolute top-0 left-0 z-10 focus-ring-inset opacity-0"
      />
    </BaseForm>
  );
}

function FormActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="form-actions"
      className={cn("flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:items-center sm:justify-end", className)}
      {...props}
    />
  );
}

export { Form, FormActions };
