"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";

export type Rect = { x: number; y: number; width: number; height: number };
type Opener = Element | (() => Element | null);

/** How long the opener holds `data-origin-receipt` after a surface returns to it. */
export const RECEIPT_MS = 520;
/** Keeps the return point this far inside the viewport when the opener has scrolled away. */
const EDGE = 16;

/**
 * The classes that make a surface dissolve back toward its opener: it fades, shrinks around the opener's
 * point and drifts part of the way there. Add them to a Base UI popup, beside `motion-surface`.
 */
export const originReturnClass =
  "data-ending-style:opacity-0 data-ending-style:scale-(--origin-scale) data-ending-style:[translate:var(--origin-dx)_var(--origin-dy)] data-ending-style:duration-(--etro-dur-moderate) reduced:data-ending-style:scale-100 reduced:data-ending-style:[translate:0_0]";

/**
 * Where a surface should return to. A live opener gives its current rect. One that is gone or hidden gives
 * the rect it last had, so the surface still heads somewhere true. Either way the point is kept inside the
 * viewport, so a surface whose opener scrolled away drifts toward the edge it went past.
 */
export function returnPoint(live: Rect | null, last: Rect | null, viewport: { width: number; height: number }) {
  const r = live && live.width > 0 && live.height > 0 ? live : last;
  if (!r) return { x: viewport.width / 2, y: viewport.height / 2 };
  const clamp = (v: number, max: number) => Math.min(Math.max(v, EDGE), Math.max(EDGE, max - EDGE));
  return { x: clamp(r.x + r.width / 2, viewport.width), y: clamp(r.y + r.height / 2, viewport.height) };
}

/**
 * The return as CSS: a transform origin on the opener's point, a drift of a quarter of the way toward it
 * (never more than 96 px), and a scale that shrinks large surfaces a little more than small ones.
 */
export function returnStyle(surface: Rect, point: { x: number; y: number }) {
  const cx = surface.x + surface.width / 2;
  const cy = surface.y + surface.height / 2;
  const cap = (v: number) => Math.max(-96, Math.min(96, v));
  return {
    originX: point.x - surface.x,
    originY: point.y - surface.y,
    dx: cap((point.x - cx) * 0.25),
    dy: cap((point.y - cy) * 0.25),
    scale: surface.width * surface.height > 160_000 ? 0.9 : 0.94,
  };
}

const toRect = (r: DOMRectReadOnly): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });

/** The parts of a computed value split at spaces outside parentheses: `calc(70% + 12px) 0px` is two parts. */
function parts(v: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of v) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** One length of a computed `translate` in px. A percentage is of `size`, and mid-transition Chromium gives a
 * `calc()` of both (`calc(70% + 12px)`). */
function lengthOf(v: string, size: number): number {
  let total = 0;
  for (const m of v.matchAll(/([+-]\s+)?(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|%)/gi)) {
    const n = Number(m[2]) * (m[1]?.trim() === "-" ? -1 : 1);
    total += m[3] === "%" ? (n * size) / 100 : n;
  }
  return total;
}

/**
 * Where an element sits with its own translate, scale and transform undone, in viewport coordinates. It is the
 * same whether the element is at rest, in its starting style or partway through a transition, so an origin
 * measured from it on open is the origin measured again on close.
 */
export function restingRect(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const m = cs.transform && cs.transform !== "none" ? new DOMMatrixReadOnly(cs.transform) : new DOMMatrixReadOnly();
  const s = cs.scale && cs.scale !== "none" ? cs.scale.split(/\s+/).map(Number) : [1];
  const sx = s[0] ?? 1;
  const sy = s[1] ?? sx;
  const kx = sx * m.a;
  const ky = sy * m.d;
  const width = kx ? r.width / Math.abs(kx) : el.offsetWidth;
  const height = ky ? r.height / Math.abs(ky) : el.offsetHeight;
  const t = cs.translate && cs.translate !== "none" ? parts(cs.translate) : [];
  const tx = t[0] ? lengthOf(t[0], width) : 0;
  const ty = t[1] ? lengthOf(t[1], height) : 0;
  const [ox = 0, oy = 0] = cs.transformOrigin.split(/\s+/).map(parseFloat);
  return { x: r.x - tx - ox * (1 - kx) - sx * m.e, y: r.y - ty - oy * (1 - ky) - sy * m.f, width, height };
}

export type OriginRect = {
  /** Remembers the opener. Pass the element, or a function that finds it again at close time after a re-render. */
  capture: (opener: Opener) => void;
  /** A callback ref for a single opener, such as a trigger button. */
  openerRef: (el: Element | null) => void;
  /** A callback ref for the surface: the popup that grows from the opener and returns to it. */
  surfaceRef: (el: HTMLElement | null) => void;
};

/**
 * Keeps track of where an overlay came from, so it can grow out of its opener and return to it. The return
 * reads the opener's live rect at the moment of closing, after any scroll or re-render, and falls back to a
 * stand-in when the opener is gone. When the surface has gone, the opener holds `data-origin-receipt` for a
 * moment, so it can show a quiet tint as it receives it.
 */
export function useOriginRect(): OriginRect {
  const opener = React.useRef<Opener | null>(null);
  const last = React.useRef<Rect | null>(null);
  const receipt = React.useRef<number | null>(null);

  const resolve = React.useCallback((): Element | null => {
    const o = opener.current;
    const el = typeof o === "function" ? o() : o;
    return el && el.isConnected ? el : null;
  }, []);

  const capture = React.useCallback(
    (o: Opener) => {
      opener.current = o;
      const el = resolve();
      if (el) last.current = toRect(el.getBoundingClientRect());
    },
    [resolve],
  );

  const openerRef = React.useCallback(
    (el: Element | null) => {
      if (el) capture(el);
    },
    [capture],
  );

  const aim = React.useCallback(
    (surface: HTMLElement) => {
      const el = resolve();
      const live = el ? toRect(el.getBoundingClientRect()) : null;
      if (live && live.width > 0) last.current = live;
      const point = returnPoint(live, last.current, { width: window.innerWidth, height: window.innerHeight });
      // Measure the surface where it rests, whatever origin the last return left on it and wherever its motion has
      // it now: a child that read layout first can have started its entrance already.
      const s = returnStyle(restingRect(surface), point);
      surface.style.transformOrigin = `${s.originX}px ${s.originY}px`;
      surface.style.setProperty("--origin-dx", `${s.dx}px`);
      surface.style.setProperty("--origin-dy", `${s.dy}px`);
      surface.style.setProperty("--origin-scale", String(s.scale));
    },
    [resolve],
  );

  const receive = React.useCallback(() => {
    const el = resolve();
    if (!el) return;
    if (receipt.current) window.clearTimeout(receipt.current);
    el.setAttribute("data-origin-receipt", "");
    receipt.current = window.setTimeout(() => {
      el.removeAttribute("data-origin-receipt");
      receipt.current = null;
    }, RECEIPT_MS);
  }, [resolve]);

  React.useEffect(
    () => () => {
      if (receipt.current) window.clearTimeout(receipt.current);
    },
    [],
  );

  const surfaceRef = React.useCallback(
    (surface: HTMLElement | null) => {
      if (!surface) return;
      let closing = false;
      // Base UI marks the first and last frames of a surface with data-starting-style and data-ending-style.
      // The callback runs before the next frame is drawn, so the origin is in place before anything moves.
      const mo = new MutationObserver(() => {
        const ending = surface.hasAttribute("data-ending-style");
        if (surface.hasAttribute("data-starting-style") || (ending && !closing)) aim(surface);
        if (ending) closing = true;
        else if (closing && !surface.hasAttribute("data-ending-style")) {
          // A surface that stays mounted (keepMounted) ends here instead of unmounting.
          closing = false;
          if (surface.hidden || surface.hasAttribute("data-closed")) receive();
        }
      });
      mo.observe(surface, { attributes: true, attributeFilter: ["data-starting-style", "data-ending-style"] });
      if (surface.hasAttribute("data-starting-style")) aim(surface);
      return () => {
        mo.disconnect();
        if (closing) receive();
      };
    },
    [aim, receive],
  );

  return { capture, openerRef, surfaceRef };
}
