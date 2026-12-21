import { clsx, type ClassValue } from "clsx";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Etro names its own type sizes and shadows. tailwind-merge has to be told, or it reads `text-ui` as a text
 * color and `shadow-float` as a shadow color, and drops one of `text-ui text-muted-foreground`.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["meta", "ui", "body", "title", "heading"],
      shadow: ["float", "modal", "toast", "lift", "glow"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
