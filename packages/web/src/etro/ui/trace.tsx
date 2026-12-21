"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";

/**
 * Trace: an edge that answers. While a pointer that can hover is over a host, a 1px lavender hairline sits on the
 * border nearest it and slides along the edge a beat behind (110ms), and the border shifts toward lavender. Focus
 * draws a 2px ring round the host, opening from the top both ways and closing at the bottom in 280ms. A field's
 * hairline rides the caret along its foot while you type.
 *
 * The lines are the theme's `.etro-rim` and `.etro-ring`, drawn by `<Trace />` inside a host that has `etro-host`.
 * Set `--etro-r` to the host's corner and `--etro-bw` to its border width so they lie on its edge. Nothing glows:
 * both are crisp lines in a token color. Under reduced motion the hairline only fades and the ring is drawn whole.
 */

const isDisabled = (el: Element) => el.matches(":disabled, [data-disabled], [aria-disabled='true']");

/** Hover is for a pointer that can hover precisely. A touch screen, even one with a stylus, gets none. */
const finePointer = () => typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;

/**
 * Where each surface sits, kept outside the pointer's handlers. A handler that reads layout forces a layout pass
 * whenever something changed the page earlier in the same event, and on a long page on a phone that costs frames.
 * So a surface's box is read only where layout is already done: an IntersectionObserver reports it when the surface
 * is first watched, when it resizes, when it comes into view, and once scrolling or a resize settles.
 */
export type SurfaceBox = { left: number; top: number; width: number; height: number; at: number };

const boxes = new WeakMap<Element, SurfaceBox>();
const watching = new Map<Element, number>();
const shown = new Set<Element>();
/** Counts scrolls, window resizes and page reflows. A box reported before the latest one has a stale position. */
let moves = 0;
let settle: ReturnType<typeof setTimeout> | undefined;
let views: IntersectionObserver | null = null;
let sizes: ResizeObserver | null = null;

/** Asks for a fresh box: the next frame's intersection check reports it, after layout. */
const look = (el: Element) => {
  views?.unobserve(el);
  views?.observe(el);
};

const moved = () => {
  moves++;
  clearTimeout(settle);
  settle = setTimeout(() => shown.forEach(look), 100);
};

function observe() {
  if (views) return;
  views = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!watching.has(e.target)) continue;
      if (e.isIntersecting) shown.add(e.target);
      else shown.delete(e.target);
      const r = e.boundingClientRect;
      boxes.set(e.target, { left: r.left, top: r.top, width: r.width, height: r.height, at: moves });
    }
  });
  sizes = new ResizeObserver((entries) => {
    // The page growing or shrinking moves what sits below the change; a surface resizing moves only itself.
    for (const e of entries) {
      if (e.target === document.documentElement) moved();
      else look(e.target);
    }
  });
  sizes.observe(document.documentElement);
  window.addEventListener("scroll", moved, { capture: true, passive: true });
  window.addEventListener("resize", moved, { passive: true });
}

/** Whether the page has whole observers. A test's stand-in often lacks `unobserve`; then no box is kept. */
const canWatch = () =>
  typeof IntersectionObserver === "function" &&
  typeof IntersectionObserver.prototype?.unobserve === "function" &&
  typeof ResizeObserver === "function" &&
  typeof ResizeObserver.prototype?.unobserve === "function";

/** Keeps `el`'s box current until the returned cleanup runs. Trace and Strike may both watch one element. */
export function watchBox(el: Element): () => void {
  if (!canWatch()) return () => {};
  observe();
  const n = watching.get(el) ?? 0;
  watching.set(el, n + 1);
  if (!n) {
    views!.observe(el);
    sizes!.observe(el);
  }
  return () => {
    const left = (watching.get(el) ?? 1) - 1;
    if (left) return void watching.set(el, left);
    watching.delete(el);
    shown.delete(el);
    boxes.delete(el);
    views?.unobserve(el);
    sizes?.unobserve(el);
  };
}

/**
 * `el`'s box as last reported, without reading layout. Its size is always current; its position is current only
 * while `fresh` is true, that is, nothing has scrolled or reflowed since.
 */
export function keptBox(el: Element): (SurfaceBox & { fresh: boolean }) | null {
  const b = boxes.get(el);
  return b ? { ...b, fresh: b.at === moves } : null;
}

/** `el`'s box, read from layout at most once per scroll or resize. For work inside a frame, never inside a press. */
export function readBox(el: Element): SurfaceBox {
  const b = boxes.get(el);
  if (b && b.at === moves) return b;
  const r = el.getBoundingClientRect();
  const read = { left: r.left, top: r.top, width: r.width, height: r.height, at: moves };
  if (watching.has(el)) boxes.set(el, read);
  return read;
}

/**
 * Makes `el` trace the pointer: writes where it is (`--etro-px`, `--etro-py`) on each frame it moves, and marks
 * `data-hover` while it is over, never from touch, so hover never sticks on glass. Returns the cleanup.
 */
export function attachTrace(el: HTMLElement): () => void {
  let frame = 0;
  let last: { x: number; y: number } | null = null;
  const unwatch = watchBox(el);
  const place = () => {
    frame = 0;
    if (!last) return;
    const r = readBox(el);
    el.style.setProperty("--etro-px", `${(last.x - r.left).toFixed(1)}px`);
    el.style.setProperty("--etro-py", `${(last.y - r.top).toFixed(1)}px`);
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    last = { x: e.clientX, y: e.clientY };
    if (!frame) frame = requestAnimationFrame(place);
  };
  const onEnter = (e: PointerEvent) => {
    if (e.pointerType === "touch" || !finePointer() || isDisabled(el)) return;
    last = { x: e.clientX, y: e.clientY };
    place();
    // The hairline starts where the pointer came in, so its lag never slides it in from the last exit.
    void el.offsetWidth;
    el.setAttribute("data-hover", "");
  };
  const onLeave = () => el.removeAttribute("data-hover");
  el.addEventListener("pointerenter", onEnter);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerleave", onLeave);
  return () => {
    cancelAnimationFrame(frame);
    unwatch();
    el.removeEventListener("pointerenter", onEnter);
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerleave", onLeave);
    el.removeAttribute("data-hover");
  };
}

/**
 * A small control (a checkbox, a radio, a switch) answers its whole row: while a mouse or pen is over the label or
 * field item around it, the control is marked `data-row-hover` and told where the pointer is, so its edge shifts
 * toward lavender and its hairline sits on the side nearest the pointer. Returns the cleanup.
 */
export function attachRow(control: HTMLElement): () => void {
  const row = control.parentElement?.closest<HTMLElement>("label, [data-slot=field-item]");
  if (!row) return () => {};
  const unwatch = watchBox(control);
  let frame = 0;
  let last: { x: number; y: number } | null = null;
  const place = () => {
    frame = 0;
    if (!last) return;
    const r = readBox(control);
    control.style.setProperty("--etro-px", `${(last.x - r.left).toFixed(1)}px`);
    control.style.setProperty("--etro-py", `${(last.y - r.top).toFixed(1)}px`);
  };
  const enter = (e: PointerEvent) => {
    if (e.pointerType === "touch" || !finePointer() || control.matches("[data-disabled], [data-readonly]")) return;
    last = { x: e.clientX, y: e.clientY };
    place();
    control.setAttribute("data-row-hover", "");
  };
  const move = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    last = { x: e.clientX, y: e.clientY };
    if (!frame) frame = requestAnimationFrame(place);
  };
  const leave = () => control.removeAttribute("data-row-hover");
  row.addEventListener("pointerenter", enter);
  row.addEventListener("pointermove", move);
  row.addEventListener("pointerleave", leave);
  return () => {
    cancelAnimationFrame(frame);
    unwatch();
    row.removeEventListener("pointerenter", enter);
    row.removeEventListener("pointermove", move);
    row.removeEventListener("pointerleave", leave);
    control.removeAttribute("data-row-hover");
  };
}

/** A callback ref that makes its element trace the pointer. Stable for the life of the component. */
export function useTrace<T extends HTMLElement>(): React.RefCallback<T> {
  return React.useCallback((el: T | null) => (el ? attachTrace(el) : undefined), []);
}

let measureCanvas: HTMLCanvasElement | null = null;

/** How far into the field the caret sits, in px from the input's left edge. */
export function caretX(input: HTMLInputElement | HTMLTextAreaElement): number {
  const pos = input.selectionEnd ?? input.value.length;
  const text = input instanceof HTMLInputElement && input.type === "password" ? "•".repeat(pos) : input.value.slice(0, pos).split("\n").pop()!;
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return 0;
  const cs = getComputedStyle(input);
  ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  return ctx.measureText(text).width + parseFloat(cs.paddingLeft || "0") - input.scrollLeft;
}

/**
 * The hairline rides the caret along the host's foot while keys go into `input`, and lets go 700ms after the last
 * one. Call the returned function from the input's change and caret-moving key events.
 */
export function useCaretTrace(host: React.RefObject<HTMLElement | null>, input: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>) {
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return React.useCallback(() => {
    const h = host.current;
    const i = input.current;
    if (!h || !i) return;
    const hb = h.getBoundingClientRect();
    const ib = i.getBoundingClientRect();
    h.style.setProperty("--etro-px", `${(ib.left - hb.left + caretX(i)).toFixed(1)}px`);
    h.style.setProperty("--etro-py", `${hb.height.toFixed(1)}px`);
    h.setAttribute("data-typing", "");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => h.removeAttribute("data-typing"), 700);
  }, [host, input]);
}

export type TraceProps = {
  /** Draw the pointer's hairline on the rim. */
  rim?: boolean;
  /** Draw the focus ring. */
  ring?: boolean;
  /** The hairline's color when it is not the lavender, such as `var(--destructive)` on a field in error. */
  color?: string;
  className?: string;
};

/**
 * Marks `host` with `data-focus-ring` while a focus that shows a ring sits inside it: on its direct child, such as a
 * field's input, or anywhere within a host marked `data-ring-within`, such as a card. It listens on the host alone,
 * where a `:has(:focus-visible)` selector would be tested again on every focus move in the page. Returns the cleanup.
 */
export function attachRing(host: HTMLElement): () => void {
  const update = (e: FocusEvent) => {
    const t = e.target;
    if (!(t instanceof Element) || t === host) return;
    const inside = host.hasAttribute("data-ring-within") || t.parentElement === host;
    host.toggleAttribute("data-focus-ring", inside && t.matches(":focus-visible, input:focus, textarea:focus"));
  };
  const clear = () => host.removeAttribute("data-focus-ring");
  host.addEventListener("focusin", update);
  host.addEventListener("focusout", clear);
  return () => {
    host.removeEventListener("focusin", update);
    host.removeEventListener("focusout", clear);
    clear();
  };
}

/** Marks the host of a ring while focus that shows one is inside it. */
const ringRef = (span: HTMLSpanElement | null) => (span?.parentElement ? attachRing(span.parentElement) : undefined);

/** The lines a host draws on its own edge: the pointer's hairline and the focus ring. Decorative, so hidden. */
function Trace({ rim = true, ring = true, color, className }: TraceProps) {
  return (
    <>
      {rim ? (
        <span aria-hidden="true" data-slot="trace-rim" className={cn("etro-rim", className)} style={color ? ({ "--etro-rim-color": color } as React.CSSProperties) : undefined}>
          <span />
        </span>
      ) : null}
      {ring ? <span ref={ringRef} aria-hidden="true" data-slot="trace-ring" className={cn("etro-ring", className)} /> : null}
    </>
  );
}

export { Trace };
