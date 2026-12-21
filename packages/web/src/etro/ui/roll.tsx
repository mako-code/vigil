"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { AnimatePresence, animate, motion, useIsPresent, type AnimationPlaybackControls, type Transition, type Variants } from "motion/react";
import { springFor, useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";

/**
 * A label or a value that rolls on the roll spring (274ms): the old one leaves upward as the new one arrives from
 * below, and a value that falls rolls the other way. Under reduced motion they cross-fade in place. The words are
 * read once: the leaving copy is hidden from assistive technology.
 *
 * It wraps to its box as the text around it does, so a title or a status line never runs past a narrow screen.
 * Inside a button it stays on one line, as the button's own label does. Set `nowrap` for a figure or a short tag.
 *
 * Both faces share one grid cell. Their transforms and the box width use the same spring so adjacent labels
 * move together. A shared ResizeObserver tracks widths at rest. Each frame batches all changed rolls and
 * positions leaving faces inline to avoid the global restyle from Motion's popLayout.
 */
function Roll({
  k,
  children,
  dir = 1,
  nowrap = false,
  className,
}: {
  k: React.Key;
  children: React.ReactNode;
  dir?: 1 | -1;
  /** Keep one line whatever the box, for a figure or a short tag. */
  nowrap?: boolean;
  className?: string;
}) {
  const paradigm = useParadigm();
  const still = paradigm === "reduced";
  const transition = still ? { duration: 0.12 } : springFor(paradigm, "roll");
  const fade = { duration: still ? 0.12 : 0.15 };
  const box = React.useRef<HTMLSpanElement>(null);
  React.useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    watchWidth(el);
    return () => unwatchWidth(el);
  }, []);
  const shown = React.useRef(k);
  React.useLayoutEffect(() => {
    if (shown.current === k) return;
    shown.current = k;
    if (box.current) easeWidth(box.current, still ? null : springFor(paradigm, "roll"));
    // A new key is the change; the paradigm is read when it happens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k]);
  return (
    <span ref={box} data-slot="roll" data-nowrap={nowrap || undefined} className={cn("etro-roll", className)}>
      <AnimatePresence initial={false} custom={dir}>
        <Face
          key={k}
          dir={dir}
          variants={{
            enter: (d: number) => (still ? { opacity: 0 } : { opacity: 0, y: `${70 * d}%` }),
            center: { opacity: 1, y: "0%" },
            exit: (d: number) => (still ? { opacity: 0 } : { opacity: 0, y: `${-70 * d}%` }),
          }}
          transition={{ default: transition, opacity: fade }}
        >
          {children}
        </Face>
      </AnimatePresence>
    </span>
  );
}

/** One face of a roll. Once it starts to leave, assistive technology no longer reads it. */
function Face({ dir, variants, transition, children }: { dir: 1 | -1; variants: Variants; transition: Transition; children: React.ReactNode }) {
  const present = useIsPresent();
  return (
    <motion.span aria-hidden={present ? undefined : true} data-leaving={present ? undefined : ""} custom={dir} variants={variants} initial="enter" animate="center" exit="exit" transition={transition}>
      {children}
    </motion.span>
  );
}

// ---------------------------------------------------------------- the box's width

/** Each roll's width at rest, from one shared observer, so nothing is read from the page until a value changes. */
const widths = new WeakMap<Element, number>();
let observer: ResizeObserver | null = null;
function watchWidth(el: HTMLElement) {
  if (typeof ResizeObserver === "undefined") return;
  observer ??= new ResizeObserver((entries) => {
    for (const e of entries) widths.set(e.target, e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width);
  });
  observer.observe(el);
}
function unwatchWidth(el: HTMLElement) {
  observer?.unobserve(el);
  runs.get(el)?.stop();
  runs.delete(el);
}

const runs = new WeakMap<Element, AnimationPlaybackControls>();
/** The face held on one line while its box eases, so it lets go of the line once the box has its width. */
const heldOnOneLine = new WeakMap<Element, HTMLElement>();
const pending = new Map<HTMLElement, Transition | null>();
let flushing = false;

/** Eases a roll's box from the width it had to its new face's, with the roll. Null lands at once, under reduced motion. */
function easeWidth(el: HTMLElement, transition: Transition | null) {
  pending.set(el, transition);
  if (flushing) return;
  flushing = true;
  // After every roll in this commit has asked, and before the frame paints.
  queueMicrotask(flushWidths);
}

/**
 * Every roll that changed in a frame, read together and then written together, so many rolls lay the page out twice
 * at most. A leaving face is lifted out of the box at the width it had, so the box's own width is the new face's.
 */
function flushWidths() {
  flushing = false;
  const jobs = [...pending].filter(([el]) => el.isConnected);
  pending.clear();
  // Read: where each box is now, and how its words sit.
  const from = jobs.map(([el]) => (runs.has(el) ? el.getBoundingClientRect().width : (widths.get(el) ?? 0)));
  const align = jobs.map(([el]) => getComputedStyle(el).textAlign);
  // Write: the leaving faces stand where they were without holding the box open.
  jobs.forEach(([el], i) => {
    runs.get(el)?.stop();
    runs.delete(el);
    el.style.width = "";
    const held = heldOnOneLine.get(el);
    if (held) held.style.whiteSpace = "";
    heldOnOneLine.delete(el);
    const w = from[i]!;
    for (const face of el.querySelectorAll<HTMLElement>(":scope > span")) {
      // A quick A → B → A reuses A before it finishes leaving. It must size the grid again.
      const lifted = face.style.position === "absolute";
      if (!face.hasAttribute("data-leaving")) {
        if (lifted) Object.assign(face.style, {
          position: "", top: "", width: "", left: "", right: "", marginLeft: "", insetInlineStart: "", insetInlineEnd: "",
        });
        continue;
      }
      if (lifted) continue;
      const a = align[i];
      Object.assign(face.style, {
        position: "absolute",
        top: "0",
        width: w ? `${w}px` : "",
        ...(a === "center"
          ? { left: "50%", marginLeft: w ? `${-w / 2}px` : "" }
          : a === "right"
            ? { right: "0" }
            : a === "left"
              ? { left: "0" }
              : a === "end"
                ? { insetInlineEnd: "0" }
                : { insetInlineStart: "0" }),
      });
    }
  });
  // Read: each box's new width, its new face alone, and whether that face is one line at that width.
  const to = jobs.map(([el]) => el.getBoundingClientRect().width);
  const lines = jobs.map(([el]) => {
    const face = el.querySelector<HTMLElement>(":scope > :not([data-leaving])");
    if (!face) return null;
    const cs = getComputedStyle(face);
    if (/^(nowrap|pre)$/.test(cs.whiteSpace)) return { face, wraps: false, oneLine: true, hold: "" };
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
    // pre-wrap and break-spaces keep their spaces, so they are held on one line as pre; the rest as nowrap.
    const hold = /^(pre-wrap|break-spaces)$/.test(cs.whiteSpace) ? "pre" : "nowrap";
    return { face, wraps: true, oneLine: face.getBoundingClientRect().height <= line * 1.5, hold };
  });
  // Write: each box starts at its old width and eases to the new one. Words that take more than one line at their
  // new width take it at once, since easing the box would wrap them onto more lines and move what is below.
  jobs.forEach(([el, transition], i) => {
    const a = from[i]!;
    const b = to[i]!;
    const face = lines[i];
    if (!transition || !a || !b || Math.abs(a - b) < 0.5 || !face?.oneLine) return;
    // A line that may wrap is held on one line while its box eases, so it never wraps on the way.
    if (face.wraps) {
      face.face.style.whiteSpace = face.hold;
      heldOnOneLine.set(el, face.face);
    }
    el.style.width = `${a}px`;
    const run = animate(el, { width: [`${a}px`, `${b}px`] }, transition);
    runs.set(el, run);
    void run.then(() => {
      if (runs.get(el) !== run) return;
      runs.delete(el);
      el.style.width = "";
      face.face.style.whiteSpace = "";
      heldOnOneLine.delete(el);
    });
  });
}

/** A count that rolls the way it changed: up when it grows, down when it falls. */
function RollNumber({ value, className }: { value: number; className?: string }) {
  const previous = React.useRef(value);
  const [dir, setDir] = React.useState<1 | -1>(1);
  if (value !== previous.current) {
    setDir(value >= previous.current ? 1 : -1);
    previous.current = value;
  }
  return (
    <Roll k={value} dir={dir} nowrap className={cn("tabular-nums", className)}>
      {value}
    </Roll>
  );
}

export { Roll, RollNumber };

/**
 * One icon giving way to the next on the morph spring: the old one shrinks away with a turn as the new one grows
 * in its place. A check or an alert that arrives draws itself on. Under reduced motion they cross-fade.
 */
function IconSwap({ k, children, size = 16, className }: { k: React.Key; children: React.ReactNode; size?: 14 | 16 | 20; className?: string }) {
  const paradigm = useParadigm();
  const still = paradigm === "reduced";
  const t = still ? { duration: 0.12 } : springFor(paradigm, "morph");
  return (
    <span data-slot="icon-swap" className={cn("relative inline-grid shrink-0 place-items-center", className)} style={{ width: size, height: size }}>
      <AnimatePresence initial={false}>
        <motion.span
          key={k}
          className="col-start-1 row-start-1 grid place-items-center"
          initial={still ? { opacity: 0 } : { opacity: 0, scale: 0.5, rotate: -45 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          exit={still ? { opacity: 0 } : { opacity: 0, scale: 0.5, rotate: 45 }}
          transition={{ default: t, opacity: { duration: still ? 0.12 : 0.14 } }}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const GLYPH = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: false } as const;

/** A teal arc that laps once every 900ms: the system at work. A loader, so it runs unprompted; reduced motion holds it as a ring. */
function Spinner({ spinning = true, className }: { spinning?: boolean; className?: string }) {
  return (
    <svg {...GLYPH} data-slot="spinner" data-spinning={spinning ? "" : undefined} className={cn("etro-spinner size-4 overflow-visible [stroke-width:var(--etro-icon-stroke,1.5)]", className)}>
      <circle cx="12" cy="12" r="8" opacity={0.22} />
      <circle data-arc="" cx="12" cy="12" r="8" pathLength={1} />
    </svg>
  );
}

/** A check that draws on when it arrives or when `drawn` turns on, and undraws from where it is. */
function DrawnCheck({ drawn = true, className }: { drawn?: boolean; className?: string }) {
  return (
    <svg {...GLYPH} data-slot="drawn-check" data-etro-drawn={drawn ? "" : undefined} className={cn("size-4 overflow-visible [stroke-width:var(--etro-icon-stroke,1.5)]", className)}>
      <path data-etro-draw="" pathLength={1} d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

/** An alert whose ring draws on and whose stroke follows 120ms after. */
function DrawnAlert({ className }: { className?: string }) {
  return (
    <svg {...GLYPH} data-slot="drawn-alert" data-etro-drawn="" className={cn("size-4 overflow-visible [stroke-width:var(--etro-icon-stroke,1.5)]", className)}>
      <circle data-etro-draw="" pathLength={1} cx="12" cy="12" r="9" />
      <path data-etro-draw="" pathLength={1} style={{ "--etro-draw-delay": "120ms" } as React.CSSProperties} d="M12 7.5v5.5" />
      <circle cx="12" cy="16.6" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export { DrawnAlert, DrawnCheck, IconSwap, Spinner };
