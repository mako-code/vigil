/**
 * Base UI keeps a hidden input beside each checkbox, radio, switch, select, combobox, number field and code field, so
 * the control works in a form. When the control has no `name`, Base UI pins that input with `position: fixed` at the
 * top left of the viewport, and Chromium gives every fixed box its own compositor layer, plus a layer for each box
 * painted over it. A table of 26 checkboxes carried 50 extra layers.
 *
 * Pass this as the control's `inputRef`. It sets the input the way Base UI sets a named one: absolute, at its own place
 * beside the control, 1px and clipped. It is laid out with the page and takes no layer. The input keeps its value,
 * form, validity, `aria-hidden` and `tabIndex`, so form submission and what assistive tech reads are unchanged. A
 * named input is already absolute and is left as it is.
 */
export function unpinHiddenInput(input: HTMLInputElement | null): void {
  if (!input || input.style.position !== "fixed") return;
  input.style.position = "absolute";
  input.style.top = "";
  input.style.left = "";
  input.style.margin = "-1px";
}
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
