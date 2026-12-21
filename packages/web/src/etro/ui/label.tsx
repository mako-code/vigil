"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** label's words in German, keyed by the English it writes. */
const i18n = defineMessages("label", {
  de: {
    "Required": "Pflichtfeld",
  },
});

// A disabled control's label fades with it: a native control before it (peer-disabled), a Base UI control marked
// `peer` (peer-data-disabled), or a disabled field around it. Under high contrast it keeps its words at 7:1 and
// shows the state in the quieter ink instead, while the control itself still fades.
const labelClassName = cn(
  "inline-flex items-center gap-2 text-ui font-medium text-foreground select-none",
  "peer-disabled:cursor-not-allowed peer-disabled:opacity-60 hc:peer-disabled:text-muted-foreground hc:peer-disabled:opacity-100",
  "peer-data-disabled:cursor-not-allowed peer-data-disabled:opacity-60 hc:peer-data-disabled:text-muted-foreground hc:peer-data-disabled:opacity-100",
  "group-data-disabled/field:cursor-not-allowed group-data-disabled/field:opacity-60",
  "hc:group-data-disabled/field:text-muted-foreground hc:group-data-disabled/field:opacity-100",
);

export type LabelProps = React.ComponentProps<"label"> & {
  /** Adds a quiet "Required" marker after the text. The control itself still needs `required`. */
  required?: boolean;
};

/**
 * Marks the label's control with `data-label-press` while the pointer is down on the label, so the control can
 * show its focus ring before the click lands, and you see which field the words belong to while you can still
 * slide off. A press on the control itself is left to the control.
 */
function markControl(event: React.PointerEvent<HTMLLabelElement>) {
  if (event.button !== 0) return;
  const control = event.currentTarget.control;
  if (!control || control.contains(event.target as Node) || control.matches(":disabled")) return;
  // The control's host, such as a field's frame, draws the ring round it.
  const host = control.parentElement?.classList.contains("etro-host") ? control.parentElement : null;
  control.setAttribute("data-label-press", "");
  host?.setAttribute("data-label-press", "");
  const clear = () => {
    control.removeAttribute("data-label-press");
    host?.removeAttribute("data-label-press");
    window.removeEventListener("pointerup", clear, true);
    window.removeEventListener("pointercancel", clear, true);
  };
  window.addEventListener("pointerup", clear, true);
  window.addEventListener("pointercancel", clear, true);
}

function Label({ className, required, children, onPointerDown, ...props }: LabelProps) {
  const t = useEtroMessages(i18n);
  return (
    <label
      data-slot="label"
      onPointerDown={(event) => {
        onPointerDown?.(event);
        if (!event.defaultPrevented) markControl(event);
      }}
      className={cn(labelClassName, className)}
      {...props}
    >
      {children}
      {required ? (
        <span aria-hidden="true" className="text-meta font-normal text-muted-foreground">
          {t("Required")}
        </span>
      ) : null}
    </label>
  );
}

export { Label, labelClassName };
