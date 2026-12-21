"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import { useParadigm } from "@/etro/lib/motion";

/**
 * True while motion is reduced, either by the operating system setting or by the in-app motion switch on
 * EtroProvider. It reads the effective paradigm, so it follows both live and nothing an app sets can lift it.
 */
export function useReducedMotion(): boolean {
  return useParadigm() === "reduced";
}
