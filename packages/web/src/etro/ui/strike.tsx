"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { attachTrace, keptBox, watchBox } from "@/etro/ui/trace";

/**
 * Strike: a touch lands where it touched. On pointer down the surface snaps to 96.5% of its size (88% for a 16px
 * control, 98.5% for a row, 99% for a card), leaning up to 1.5px toward the contact on the critically damped strike
 * spring, and its hairline sits at the contact. On release it springs back on the release spring, passing rest once.
 *
 * Script writes the state, in the input's own event so it lands on the next frame: `data-press` while pressed and
 * `--etro-press-x`, `--etro-press-y` from -1 to 1 for where. The theme's `.etro-press` moves the surface with
 * transforms only. A keyboard press lands in the middle. Under reduced motion the surface keeps its tone change and
 * does not move.
 *
 * A press reads nothing from layout. The contact is measured against the box Trace keeps, which observers report
 * after layout. A press that lands before the box is reported again after a scroll lands in the middle.
 */

const isDisabled = (el: Element) => el.matches(":disabled, [data-disabled], [aria-disabled='true']");

export type StrikeOptions = {
  /** Keys that press the surface, such as Space and Enter for a button. */
  keys?: readonly string[];
};

/**
 * Makes `el` strike on press. A press that lands on another striking surface inside it belongs to that one, so a
 * row's menu button presses itself and not the row. Returns the cleanup.
 */
export function attachStrike(el: HTMLElement, { keys = [] }: StrikeOptions = {}): () => void {
  let pressed: "pointer" | "key" | null = null;
  el.setAttribute("data-strike", "");
  const unwatch = watchBox(el);
  /** Presses at a viewport point, or in the middle when there is none to trust. */
  const strike = (at: { x: number; y: number } | null, by: "pointer" | "key") => {
    const box = keptBox(el);
    if (box) {
      const w = box.width;
      const h = box.height;
      const dx = at && box.fresh ? Math.min(w, Math.max(0, at.x - box.left)) : w / 2;
      const dy = at && box.fresh ? Math.min(h, Math.max(0, at.y - box.top)) : h / 2;
      el.style.setProperty("--etro-px", `${dx.toFixed(1)}px`);
      el.style.setProperty("--etro-py", `${dy.toFixed(1)}px`);
      el.style.setProperty("--etro-press-x", w ? ((dx / w - 0.5) * 2).toFixed(3) : "0");
      el.style.setProperty("--etro-press-y", h ? ((dy / h - 0.5) * 2).toFixed(3) : "0");
    } else {
      el.style.setProperty("--etro-press-x", "0");
      el.style.setProperty("--etro-press-y", "0");
    }
    el.setAttribute("data-press", "");
    pressed = by;
  };
  const release = () => {
    if (!pressed) return;
    pressed = null;
    el.removeAttribute("data-press");
  };
  // A control that opens a menu or a dialog on pointer down loses focus mid-press: the press holds until the pointer
  // lets go. Only a keyboard press ends with focus.
  const blur = () => pressed === "key" && release();
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || isDisabled(el)) return;
    const owner = e.target instanceof Element ? e.target.closest("[data-strike]") : null;
    if (owner && owner !== el) return;
    strike({ x: e.clientX, y: e.clientY }, "pointer");
    window.addEventListener("pointerup", release, { once: true });
    window.addEventListener("pointercancel", release, { once: true });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== el || e.repeat || !keys.includes(e.key) || isDisabled(el)) return;
    strike(null, "key");
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (keys.includes(e.key)) release();
  };
  el.addEventListener("pointerdown", onDown);
  el.addEventListener("blur", blur);
  if (keys.length) {
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("keyup", onKeyUp);
  }
  return () => {
    unwatch();
    el.removeEventListener("pointerdown", onDown);
    el.removeEventListener("blur", blur);
    el.removeEventListener("keydown", onKeyDown);
    el.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
    el.removeAttribute("data-press");
    el.removeAttribute("data-strike");
  };
}

/** A callback ref that makes its element strike on press. Stable while `keys` is. */
export function useStrike<T extends HTMLElement>({ keys = [] }: StrikeOptions = {}): React.RefCallback<T> {
  const list = keys.join("\u0000");
  return React.useCallback(
    (el: T | null) => (el ? attachStrike(el, { keys: list ? list.split("\u0000") : [] }) : undefined),
    [list],
  );
}

export type SurfaceOptions = StrikeOptions & {
  /** Trace the pointer along the edge. */
  trace?: boolean;
  /** Strike on press. */
  strike?: boolean;
};

/**
 * Both moves on one element, the way every pressable surface answers: the hairline follows the pointer along its
 * edge and a press strikes toward the contact. One stable callback ref.
 */
export function useSurface<T extends HTMLElement>({ keys = [], trace = true, strike = true }: SurfaceOptions = {}): React.RefCallback<T> {
  const list = keys.join("\u0000");
  return React.useCallback(
    (el: T | null) => {
      if (!el) return;
      const undo = [trace ? attachTrace(el) : null, strike ? attachStrike(el, { keys: list ? list.split("\u0000") : [] }) : null];
      return () => undo.forEach((u) => u?.());
    },
    [list, trace, strike],
  );
}
