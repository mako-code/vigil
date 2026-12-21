"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Field as BaseField } from "@base-ui/react/field";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { Label } from "@/etro/ui/label";
import { DrawnAlert } from "@/etro/ui/roll";

/** Groups a label, a control, a description and an error, and wires their ids and validity together. */
function Field({ className, ...props }: BaseField.Root.Props) {
  return <BaseField.Root data-slot="field" className={cn("group/field grid content-start gap-1.5", className)} {...props} />;
}

function FieldLabel({ className, ...props }: BaseField.Label.Props) {
  return <BaseField.Label data-slot="field-label" render={<Label />} className={cn(className)} {...props} />;
}

function FieldDescription({ className, ...props }: BaseField.Description.Props) {
  return (
    <BaseField.Description
      data-slot="field-description"
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

/** One option inside a field that holds several, such as a checkbox in a checkbox group. */
function FieldItem({ className, ...props }: BaseField.Item.Props) {
  return <BaseField.Item data-slot="field-item" className={cn("flex items-center gap-2", className)} {...props} />;
}

type ErrorBodyProps = React.ComponentProps<"div"> & {
  leaving: boolean;
  onShow: (text: string) => void;
};

/** The visible message. Reports its text once each time a new message appears, so it is announced once. */
function ErrorBody({ ref, leaving, onShow, children, ...props }: ErrorBodyProps) {
  const own = React.useRef<HTMLDivElement | null>(null);
  const text = React.useRef("");
  React.useLayoutEffect(() => {
    const next = own.current?.querySelector("[data-error-text]")?.textContent?.trim() ?? "";
    if (leaving || !next || next === text.current) return;
    text.current = next;
    onShow(next);
  });
  React.useEffect(
    () => () => {
      text.current = "";
      onShow("");
    },
    [onShow],
  );
  return (
    <div {...props} ref={mergeRefs(own, ref)}>
      {/* The row the message unrolls from: it clips while the root's single grid row opens from 0 to its height. */}
      <div className="flex min-h-0 items-start gap-1.5 overflow-hidden">
      {/* A box as tall as the first line, so the mark centers on it whatever the line height is. */}
      <span aria-hidden="true" className="flex h-5 shrink-0 items-center">
        <DrawnAlert className="size-3.5" />
      </span>
      <div data-error-text="" className="relative w-fit max-w-full min-w-0 [&_ul]:grid [&_ul]:gap-0.5">
        {children}
        {/* Struck through once when the value is fixed, before the message leaves. */}
        <span
          aria-hidden="true"
          data-slot="field-error-strike"
          className={cn(
            "pointer-events-none absolute inset-x-0 top-2.5 h-px bg-current [clip-path:inset(0_100%_0_0)]",
            "transition-[clip-path] duration-(--etro-dur-press) ease-press",
            "group-data-ending-style/field-error:[clip-path:inset(0)] reduced:hidden",
          )}
        />
      </div>
      </div>
    </div>
  );
}

/**
 * Shows the field's validation or server error with an icon and text. A new message unrolls beneath the control on
 * the morph spring while its alert draws on. The message is linked to the control with aria-describedby, and a
 * polite live region announces each new message once. When the value is fixed, the message is struck through and
 * held for a moment before it folds away, so the complaint is seen answered.
 */
function FieldError({ className, ...props }: BaseField.Error.Props) {
  const [announcement, setAnnouncement] = React.useState("");
  return (
    <>
      <BaseField.Error
        data-slot="field-error"
        className={cn(
          "group/field-error grid grid-rows-[1fr] text-ui text-destructive-text",
          // A new error unrolls beneath the control: its one row opens from nothing on the morph spring.
          "[transition:grid-template-rows_var(--etro-dur-morph)_var(--etro-spring-morph),opacity_var(--etro-dur-fade)_ease-out]",
          "data-starting-style:grid-rows-[0fr] data-starting-style:opacity-0",
          // An answered error is struck through, held a moment so the answer is seen, and only then folds away.
          "data-ending-style:grid-rows-[0fr] data-ending-style:opacity-0",
          "data-ending-style:[transition:grid-template-rows_var(--etro-dur-exit)_cubic-bezier(0.3,0,0.8,0.15)_280ms,opacity_var(--etro-dur-exit)_cubic-bezier(0.3,0,0.8,0.15)_280ms]",
          "reduced:data-ending-style:[transition-delay:0ms]",
          className,
        )}
        render={(errorProps, state) => (
          <ErrorBody {...errorProps} leaving={state.transitionStatus === "ending"} onShow={setAnnouncement} />
        )}
        {...props}
      />
      <span data-slot="field-error-announcer" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </span>
    </>
  );
}

const FieldValidity = BaseField.Validity;

export { Field, FieldDescription, FieldError, FieldItem, FieldLabel, FieldValidity };
