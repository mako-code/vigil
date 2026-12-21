"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, type AnimationPlaybackControls } from "motion/react";
import { toMs, useParadigm, useSpring, type Purpose } from "@/etro/lib/motion";
import { compilePath, formatPath } from "@/etro/lib/icon-path";
import type { IconForm, IconForms } from "@/etro/lib/icon-forms";
import { ICON_BOX, ICON_LOOP_MS, IconStyles, madeFromKeyboard, useIconRoot, watchInput, type IconProps } from "@/etro/ui/icon";

/** A form as numbers: what a morph blends. */
type Pose = { nums: number[][]; opacity: number[]; rotate: number };

const compiled = new WeakMap<IconForm, { cmds: (readonly string[])[]; pose: Pose }>();

function compile(form: IconForm) {
  let entry = compiled.get(form);
  if (!entry) {
    const paths = form.strokes.map((s) => compilePath(s.d));
    entry = { cmds: paths.map((p) => p.cmds), pose: { nums: paths.map((p) => [...p.nums]), opacity: form.strokes.map((s) => s.opacity), rotate: form.rotate } };
    compiled.set(form, entry);
  }
  return entry;
}

/** The angle to turn to: the short way round, and straight there when the two ways are the same length. */
export function shortTurn(from: number, to: number): number {
  const delta = (((to - from) % 360) + 540) % 360 - 180;
  return Math.abs(delta) === 180 ? to : from + delta;
}

/** Whether this browser animates a path's shape as a CSS property, so a morph can run on a timeline of its own. */
function shapesAnimate(): boolean {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("d", 'path("M0 0")') && typeof Element.prototype.animate === "function";
}

/** A spring as Web Animations timing: the curve and the settle time the theme writes for it. */
export function springTiming(el: Element, spring: Purpose): { duration: number; easing: string } {
  const style = getComputedStyle(el);
  return { duration: toMs(style.getPropertyValue(`--etro-dur-${spring}`)), easing: style.getPropertyValue(`--etro-spring-${spring}`).trim() || "ease-out" };
}

/** How a stroke's opacity runs as a morph goes: a mote shows before it grows, and fades after it has shrunk. */
function fadeFrames(from: number, to: number): number[] {
  return [0, 0.25, 0.5, 0.75, 1].map((t) => from + (to - from) * (to > from ? 1 - (1 - t) ** 3 : t ** 3));
}

export type MorphIconProps<S extends string = string> = Omit<IconProps, "label" | "children" | "play" | "progress" | "variant"> & {
  /** A family of forms, such as `playback` from the playback icons. Its states are the ones `state` may name. */
  forms: IconForms<S>;
  state: NoInfer<S>;
  /** The spring the morph rides. A state flipping is `toggle`; a morph that answers a press, such as a copy, is `press`. */
  spring?: Purpose;
  /** Names the icon when it stands alone: one name, or a name for each state. */
  label?: string | Partial<Record<NoInfer<S>, string>>;
};

/**
 * One icon that becomes another. Stroke k of the old state becomes stroke k of the new one, a stroke the new
 * state lacks condenses into a mote, and one it gains condenses out of one. A change made from the keyboard,
 * or under reduced motion, lands at once. A reversal continues from what is drawn. Where the browser animates a
 * path's shape, the morph runs as Web Animations on the spring's own curve and time, so it ends on time however
 * busy the page is; elsewhere it is drawn frame by frame.
 */
function MorphIcon<S extends string>({ forms, ...props }: MorphIconProps<S>) {
  // A different family has different strokes, so it starts again instead of morphing.
  return <Morph key={forms.name} forms={forms as IconForms} {...(props as Omit<MorphIconProps, "forms">)} />;
}

function Morph({ forms, state, label, spring = "toggle", ...props }: MorphIconProps) {
  const form = forms.states[state] ?? Object.values(forms.states)[0]!;
  const [first] = React.useState(form);
  const name = typeof label === "string" ? label : label?.[state];
  const { root, size, color } = useIconRoot({ ...props, label: name });
  const svg = root.ref;

  const reduced = useParadigm() === "reduced";
  // The shape and its turn ride one spring: toggle for a state flipping, unless the owner names another.
  const transition = useSpring(spring);
  const drawn = React.useRef<Pose | null>(null);
  const spin = React.useRef<AnimationPlaybackControls | null>(null);
  /** The shape morph's Web Animations, one per stroke, while they run. */
  const shapes = React.useRef<Animation[]>([]);

  React.useEffect(watchInput, []);
  React.useEffect(
    () => () => {
      for (const a of shapes.current) a.cancel();
      shapes.current = [];
    },
    [],
  );

  React.useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const strokes = el.querySelectorAll<SVGPathElement>("[data-stroke]");
    const turner = el.querySelector<SVGGElement>("[data-turn]");
    const { cmds, pose: target } = compile(form);
    // What is drawn, changed in place by whatever is running, so a reversal starts from it.
    const mounting = drawn.current === null;
    const pose = (drawn.current ??= { nums: target.nums.map((n) => [...n]), opacity: [...target.opacity], rotate: target.rotate });
    const wasTurning = spin.current !== null;
    spin.current = null;
    const runs: AnimationPlaybackControls[] = [];

    const drawShape = () =>
      strokes.forEach((path, k) => {
        path.setAttribute("d", formatPath(cmds[k]!, pose.nums[k]!));
        path.style.opacity = String(Math.round(pose.opacity[k]! * 1000) / 1000);
      });
    const drawTurn = () => turner?.setAttribute("transform", `rotate(${Math.round(pose.rotate * 100) / 100} 12 12)`);
    const turnOn = () => {
      if (!form.spin || reduced) return;
      pose.rotate %= 360;
      const loop = animate(pose.rotate, pose.rotate + 360, {
        duration: ICON_LOOP_MS / 1000,
        ease: "linear",
        repeat: Infinity,
        onUpdate: (rotate) => {
          pose.rotate = rotate;
          drawTurn();
        },
      });
      spin.current = loop;
      runs.push(loop);
    };
    const stop = () => {
      for (const run of runs) run.stop();
    };
    // A shape morph still running: what it has drawn so far, read before it is let go.
    const caught = shapes.current.some((a) => a.playState === "running") ? [...strokes].map((path) => ({ d: getComputedStyle(path).getPropertyValue("d"), opacity: Number(getComputedStyle(path).opacity) })) : null;
    for (const a of shapes.current) a.cancel();
    shapes.current = [];

    // The first render already drew this form. Keys and reduced motion land on the new one at once.
    if (mounting || reduced || madeFromKeyboard()) {
      pose.nums = target.nums.map((n) => [...n]);
      pose.opacity = [...target.opacity];
      pose.rotate = target.rotate;
      drawShape();
      drawTurn();
      turnOn();
      return stop;
    }

    const timing = shapesAnimate() ? springTiming(el, spring) : null;
    if (timing && timing.duration > 0) {
      // On the spring's own timeline: each stroke's shape and opacity, from what is drawn to the new form. The new
      // form is written underneath first, so it is what stays when the animations end.
      strokes.forEach((path, k) => {
        const from = caught?.[k] ?? { d: `path("${formatPath(cmds[k]!, pose.nums[k]!)}")`, opacity: pose.opacity[k]! };
        const to = target.opacity[k]!;
        path.setAttribute("d", formatPath(cmds[k]!, target.nums[k]!));
        path.style.opacity = String(to);
        const fades = fadeFrames(from.opacity, to);
        const frames: Keyframe[] = fades.map((opacity, i) => ({ offset: i / (fades.length - 1), opacity }));
        frames[0]!.d = from.d;
        frames[frames.length - 1]!.d = `path("${formatPath(cmds[k]!, target.nums[k]!)}")`;
        shapes.current.push(path.animate(frames, timing));
      });
      pose.nums = target.nums.map((n) => [...n]);
      pose.opacity = [...target.opacity];
    } else {
      const from = { nums: pose.nums.map((n) => [...n]), opacity: [...pose.opacity] };
      runs.push(
        animate(0, 1, {
          ...transition,
          onUpdate: (t) => {
            const fade = Math.min(1, Math.max(0, t));
            pose.nums = from.nums.map((a, k) => a.map((v, i) => v + (target.nums[k]![i]! - v) * t));
            // A mote shows before it grows and fades after it has shrunk, so the eye can follow it.
            pose.opacity = from.opacity.map((a, k) => {
              const b = target.opacity[k]!;
              return a + (b - a) * (b > a ? 1 - (1 - fade) ** 3 : fade ** 3);
            });
            drawShape();
          },
        }),
      );
    }
    // A form caught mid-turn coasts forward to its rest. Anything else turns the short way.
    const turnTo = wasTurning ? pose.rotate + ((((target.rotate - pose.rotate) % 360) + 360) % 360) : shortTurn(pose.rotate, target.rotate);
    if (turnTo === pose.rotate) turnOn();
    else {
      runs.push(
        animate(pose.rotate, turnTo, {
          ...transition,
          ...(wasTurning ? { velocity: 360 / (ICON_LOOP_MS / 1000) } : null),
          onUpdate: (rotate) => {
            pose.rotate = rotate;
            drawTurn();
          },
          onComplete: () => {
            pose.rotate = target.rotate;
            drawTurn();
            turnOn();
          },
        }),
      );
    }
    return stop;
  }, [form, reduced, transition, spring, svg]);

  // A working form rests while it is off screen or the tab is hidden.
  React.useEffect(() => {
    const el = svg.current;
    if (!form.spin || !el || typeof IntersectionObserver === "undefined") return;
    let inView = true;
    const sync = () => (inView && document.visibilityState !== "hidden" ? spin.current?.play() : spin.current?.pause());
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry?.isIntersecting ?? true;
      sync();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [form, svg]);

  return (
    <>
      <IconStyles />
      <svg {...ICON_BOX} width={size} height={size} stroke={color} data-icon={forms.name} data-state={state} {...root}>
        <g data-turn="" transform={`rotate(${first.rotate} 12 12)`}>
          {first.strokes.map((stroke, k) => (
            <path key={k} data-stroke="" d={stroke.d} fill={stroke.fill ? "currentColor" : undefined} style={{ opacity: stroke.opacity }} />
          ))}
        </g>
      </svg>
    </>
  );
}

export { MorphIcon };
