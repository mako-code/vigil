"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { animate, motion, useMotionValue, useTransform, type MotionValue } from "motion/react";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { springFor, useParadigm } from "@/etro/lib/motion";
import { useSurface } from "@/etro/ui/strike";
import { Trace, attachRow } from "@/etro/ui/trace";

/**
 * Geometry in px, measured inside the track's 1px line. The track is 34 by 18 there and the thumb 16, which leaves a
 * 1px gap all the way round. `drag` is how far a press travels before it counts as a drag. `ring`, `lean` and
 * `BLOOM_REACH` belong to the bloom the switch had before; they are kept for code that reads them.
 */
export const SWITCH = { width: 34, height: 18, gap: 1, knob: 16, ring: 1.5, lean: 0.34, drag: 4 } as const;

const travel = SWITCH.width - 2 * SWITCH.gap - SWITCH.knob;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** The thumb's left edge at rest. */
export function restX(checked: boolean): number {
  return SWITCH.gap + (checked ? travel : 0);
}

/** Where a dragged thumb lands: whichever side its centre is on. */
export function dropTarget(x: number): boolean {
  return x + SWITCH.knob / 2 > SWITCH.width / 2;
}

/**
 * The lavender fill pours across from the thumb's side: its clip-path when the thumb's left edge is at `x`. The fill
 * always reaches just past the thumb's far edge, so it covers the whole track when the switch is on.
 */
export function pourClip(x: number): string {
  // The fill spans the track and its line (36px), so the thumb's far edge sits 1px further in than inside the line.
  const covered = Math.min(SWITCH.width + 2, x + SWITCH.knob + SWITCH.gap + 2);
  return `inset(0px ${(SWITCH.width + 2 - covered).toFixed(2)}px 0px 0px round 999px)`;
}

/** @deprecated The bloom is gone; the fill pours from the thumb's side. How far the fill has travelled, 0 to 1. */
export function bloomAt(x: number, lean = 0, towards = 1): number {
  return clamp01((x - SWITCH.gap) / travel + towards * SWITCH.lean * lean);
}

/** @deprecated The bloom is gone. */
export const BLOOM_REACH = Math.ceil(Math.hypot(SWITCH.width - SWITCH.gap - SWITCH.knob / 2, SWITCH.height / 2));

/** @deprecated The bloom is gone; see `pourClip`. */
export function bloomClip(x: number, bloom: number): string {
  return `circle(${(BLOOM_REACH * bloom).toFixed(2)}px at ${(x + SWITCH.knob / 2).toFixed(2)}px 50%)`;
}

/** @deprecated The thumb is a solid disc now. */
export function thumbOpening(bloom: number): number {
  return (1 - bloom) * ((SWITCH.knob - 2 * SWITCH.ring) / SWITCH.knob);
}

function Thumb({ x, fill, checked, className, ...props }: React.ComponentProps<typeof motion.span> & { x: MotionValue<number>; fill: MotionValue<number>; checked: boolean }) {
  const paradigm = useParadigm();
  const shown = React.useRef(checked);
  // The thumb glides 16px on the glide spring and the fill's edge rides with it; the fill fades in or out in 150ms.
  React.useEffect(() => {
    if (shown.current === checked) return;
    shown.current = checked;
    if (paradigm === "reduced") x.jump(restX(checked));
    else animate(x, restX(checked), springFor(paradigm, "glide"));
    animate(fill, checked ? 1 : 0, { duration: paradigm === "reduced" ? 0.12 : 0.15, ease: "easeOut" });
  }, [checked, x, fill, paradigm]);
  return <motion.span {...props} className={className} style={{ x }} />;
}

export type SwitchProps = BaseSwitch.Root.Props;

/**
 * A switch in Kinetic hairline. Turned on, the thumb glides across and the lavender fill pours in behind it from the
 * thumb's side; turned off, it drains back. A press shrinks the thumb under the finger to 88% on the strike spring
 * and lets it spring back. Pointed at, the track's edge shifts toward lavender and its hairline follows the pointer;
 * focus draws the ring round the track. Drag the thumb across, or tap. Under reduced motion the thumb moves at once
 * and the fill fades in 120ms.
 *
 * The root is a 24px target, and the visible track sits inside it.
 */
function Switch({ className, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClick, ref, ...props }: SwitchProps) {
  const paradigm = useParadigm();
  const initial = Boolean(props.checked ?? props.defaultChecked);
  const x = useMotionValue(restX(initial));
  const fill = useMotionValue(initial ? 1 : 0);
  const clipPath = useTransform(() => pourClip(x.get()));
  const root = React.useRef<HTMLElement | null>(null);
  const surface = useSurface<HTMLElement>({ keys: [" "] });
  const row = React.useCallback((el: HTMLElement | null) => (el ? attachRow(el) : undefined), []);
  const gesture = React.useRef<{ id: number; x: number; from: number; dir: 1 | -1; dragging: boolean } | null>(null);
  /** Set after a drag ends. The click that follows the release reads it to keep or cancel Base UI's toggle. */
  const landing = React.useRef<boolean | null>(null);

  const interactive = !props.disabled && !props.readOnly;
  const isChecked = () => root.current?.hasAttribute("data-checked") ?? false;
  const settle = (checked: boolean) => (paradigm === "reduced" ? x.jump(restX(checked)) : animate(x, restX(checked), springFor(paradigm, "glide")));

  return (
    <BaseSwitch.Root
      ref={mergeRefs(root, surface, row, ref)}
      data-slot="switch"
      className={cn(
        "group/switch relative inline-flex h-6 w-9 shrink-0 cursor-pointer touch-pan-y items-center rounded-full outline-none select-none",
        "data-disabled:cursor-not-allowed data-disabled:opacity-50 data-readonly:cursor-default",
        // The track's edge, by state: invalid over on over pointed at over rest.
        "data-hover:[--box-hover:var(--mark-edge)] data-row-hover:[--box-hover:var(--mark-edge)] data-disabled:[--box-hover:var(--input)]",
        "data-checked:[--box-on:var(--mark)] data-invalid:[--box-bad:var(--destructive)]",
        // On and pointed at, the fill deepens a little, as a filled button's does.
        "data-hover:[--box-fill:color-mix(in_oklab,var(--mark),var(--foreground)_14%)] data-row-hover:[--box-fill:color-mix(in_oklab,var(--mark),var(--foreground)_14%)] data-disabled:[--box-fill:var(--mark)]",
        className,
      )}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        if (!interactive || event.button !== 0 || event.defaultPrevented) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        gesture.current = { id: event.pointerId, x: event.clientX, from: x.get(), dir: rtl ? -1 : 1, dragging: false };
        landing.current = null;
      }}
      onPointerMove={(event) => {
        onPointerMove?.(event);
        const g = gesture.current;
        if (!g || g.id !== event.pointerId) return;
        const dx = (event.clientX - g.x) * g.dir;
        if (!g.dragging && Math.abs(dx) < SWITCH.drag) return;
        if (!g.dragging) {
          g.dragging = true;
          x.stop();
          animate(fill, 1, { duration: 0.12 });
        }
        // Direct manipulation: the thumb follows the finger with no spring while dragging, and the fill with it.
        x.jump(Math.min(Math.max(g.from + dx, SWITCH.gap), SWITCH.gap + travel));
      }}
      onPointerUp={(event) => {
        onPointerUp?.(event);
        const g = gesture.current;
        if (!g || g.id !== event.pointerId) return;
        gesture.current = null;
        if (!g.dragging) return;
        const target = dropTarget(x.get());
        landing.current = target;
        settle(target);
        if (target === isChecked()) animate(fill, target ? 1 : 0, { duration: 0.15 });
        // A release outside the switch sends no click, so apply the drop here if nothing claimed it.
        window.setTimeout(() => {
          if (landing.current === null) return;
          landing.current = null;
          if (target !== isChecked()) root.current?.click();
        });
      }}
      onPointerCancel={(event) => {
        onPointerCancel?.(event);
        if (!gesture.current) return;
        gesture.current = null;
        settle(isChecked());
        animate(fill, isChecked() ? 1 : 0, { duration: 0.15 });
      }}
      onClick={(event) => {
        onClick?.(event);
        const target = landing.current;
        if (target === null) return;
        landing.current = null;
        // After a drag, the release decides: keep Base UI's toggle only if the thumb was dropped on the other side.
        if (target === isChecked()) event.preventBaseUIHandler();
      }}
      {...props}
      inputRef={mergeRefs(unpinHiddenInput, props.inputRef)}
    >
      <span
        data-slot="switch-track"
        aria-hidden="true"
        data-ring-from-parent=""
        className={cn(
          "etro-host etro-ctl pointer-events-none h-5 w-9 rounded-full border bg-muted rtl:-scale-x-100 [--etro-bw:1px] [--etro-press-scale:0.94] [--etro-r:999px] [--etro-rim-size:48px]",
          "border-[var(--box-bad,var(--box-on,var(--box-hover,var(--input))))] transition-[border-color] duration-(--etro-dur-fade) ease-out",
        )}
      >
        <Trace />
        {/* The touch, poured in from the thumb's side. A flat fill with a crisp edge: ink, not a glow. */}
        <motion.span data-slot="switch-bloom" className="absolute -inset-px -z-10 rounded-full bg-[var(--box-fill,var(--mark))] transition-[background-color] duration-(--etro-dur-fade) ease-out" style={{ clipPath, opacity: fill }} />
        <BaseSwitch.Thumb
          data-slot="switch-thumb"
          render={(thumbProps, state) => (
            <Thumb
              {...(thumbProps as React.ComponentProps<typeof motion.span>)}
              x={x}
              fill={fill}
              checked={state.checked}
              className={cn(
                "etro-thumb absolute top-px left-0 size-4 rounded-full bg-card ring-1 ring-foreground/16",
                "data-checked:bg-mark-foreground data-checked:ring-transparent",
              )}
            />
          )}
        />
      </span>
    </BaseSwitch.Root>
  );
}

export { Switch };
