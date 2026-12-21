"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useInView } from "@/etro/hooks/use-in-view";
import type { IconGlyph, IconMotion, IconPart, PartMotion } from "@/etro/lib/icon-forms";
import { dotRuns, isometricDepth, isometricLayers, isometricMatrix, isometricStroke, ISOMETRIC, opticalFactor, partRoles, type IconVariant } from "@/etro/lib/icon-styles";

/** `swing` is a nudge that turns about the top of the icon instead of travelling: a bell, a tag, a lantern. */
export type IconVerb = IconMotion | "swing" | "none";

/**
 * What starts the verb. `hover` and `focus` are CSS alone: the icon answers its own hover, and that of the
 * nearest `group/icon`, link or button around it. `press` starts on pointerdown. `state` follows `play`.
 * `in-view` plays once when the icon scrolls into view. `manual` waits for `ref.play()`.
 */
export type IconTrigger = "hover" | "focus" | "press" | "state" | "in-view" | "manual";

/** The icon's `<svg>`, with a `play()` that runs its verb once. */
export type IconElement = SVGSVGElement & { play: () => void };

export type IconProps = Omit<React.ComponentProps<"svg">, "ref"> & {
  /** Width and height. A number also sets the optical stroke: thinner on the grid above 24 px. */
  size?: number | string;
  /** The style to draw in: line, fill, duotone, dot or isometric. Every style comes from the one drawing. */
  variant?: IconVariant;
  color?: string;
  /** Stroke weight on the 24 unit grid. Defaults to `--etro-icon-stroke`, 1.5, the variable every Etro icon reads. */
  strokeWidth?: number | string;
  /** Keeps the stroke the same number of pixels at any numeric size. */
  absoluteStrokeWidth?: boolean;
  /** Names the icon. Without it the icon is decorative and hidden from assistive technology. */
  label?: string;
  motion?: IconVerb;
  trigger?: IconTrigger | readonly IconTrigger[];
  /**
   * The state the icon follows. A verb that holds, such as `turn` or `lift`, stays on while this is truthy.
   * A verb that plays once runs each time this changes to a new truthy value.
   */
  play?: boolean | number | string | null;
  /** From 0 to 1: how much of a gauge glyph, such as the timer's ring, is drawn. */
  progress?: number;
  ref?: React.Ref<IconElement>;
};

// ---------------------------------------------------------------- input

let lastInput: "keyboard" | "pointer" | null = null;
let watching = false;

/** Starts noting whether the person last used the keyboard or a pointer. Safe to call many times. */
export function watchInput() {
  if (watching || typeof document === "undefined") return;
  watching = true;
  document.addEventListener("keydown", (event) => !event.metaKey && !event.ctrlKey && !event.altKey && (lastInput = "keyboard"), true);
  document.addEventListener("pointerdown", () => (lastInput = "pointer"), true);
}

/** True when the last thing the person did was press a key. A change made from the keyboard lands at once. */
export function madeFromKeyboard(): boolean {
  return lastInput === "keyboard";
}

/** One of the icon's own keyframes that runs to an end, as against a loop or another library's animation. */
const playsOnce = (animation: Animation) =>
  "animationName" in animation && String(animation.animationName).startsWith("etro-icon") && animation.effect?.getComputedTiming().iterations !== Infinity;

/** What an icon answers for: a link, a button, a `group/icon`, and the rows and items people pick from. */
const HOST = '.group\\/icon,a,button,label,summary,[role="option"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="treeitem"],[role="tab"],[role="radio"],[role="checkbox"],[role="switch"]';
const plays = new WeakMap<Element, number>();

/**
 * Runs an icon's verb once. `mark` is the attribute that turns the verb on while it runs: `data-play` for a verb
 * played by script, `data-touch` for one a finger started. `until` holds the attribute on for at least that long.
 */
function playIcon(el: Element, mark: "data-play" | "data-touch" = "data-play", until?: Promise<unknown>) {
  const id = (plays.get(el) ?? 0) + 1;
  plays.set(el, id);
  el.setAttribute(mark, "");
  // Hover may already hold these keyframes at their end, so each is sent back to its start by hand.
  const playing = typeof el.getAnimations === "function" ? el.getAnimations({ subtree: true }).filter(playsOnce) : [];
  for (const animation of playing) {
    animation.currentTime = 0;
    animation.play();
  }
  const settle = () => plays.get(el) === id && el.removeAttribute(mark);
  const finished = () => Promise.allSettled(playing.map((animation) => animation.finished));
  if (until) void Promise.all([playing.length ? finished() : new Promise((resolve) => setTimeout(resolve, 320)), until]).then(settle);
  else if (playing.length) void finished().then(settle);
  else setTimeout(settle, 1600);
}

let touching = false;

/**
 * A finger cannot hover, so on a touch screen a hover verb plays on press: every icon in the pressed link, button or
 * `group/icon` plays once from pointerdown, and a verb that holds stays on until the finger lifts. Safe to call many times.
 */
export function watchTouch() {
  if (touching || typeof document === "undefined") return;
  touching = true;
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType === "mouse" || !(event.target instanceof Element)) return;
      const host = event.target.closest(HOST) ?? event.target.closest('[data-slot="icon"]');
      if (!host) return;
      const icons = host.matches('[data-slot="icon"]') ? [host] : host.querySelectorAll('[data-slot="icon"][data-trigger~="hover"]');
      if (!icons.length) return;
      const lifted = new Promise<void>((resolve) => {
        const end = () => {
          document.removeEventListener("pointerup", end, true);
          document.removeEventListener("pointercancel", end, true);
          resolve();
        };
        document.addEventListener("pointerup", end, true);
        document.addEventListener("pointercancel", end, true);
      });
      for (const icon of icons) if (icon.matches('[data-trigger~="hover"]')) playIcon(icon, "data-touch", lifted);
    },
    true,
  );
}

// ---------------------------------------------------------------- styles

/** Spins and breaths never run faster than this, in ms. */
export const ICON_LOOP_MS = 2400;

const ACTIVE =
  "--etro-i-nudge:etro-icon-nudge;--etro-i-swing:etro-icon-swing;--etro-i-draw:etro-icon-draw;--etro-i-pop:etro-icon-pop;--etro-i-there:etro-icon-there;--etro-i-arrive:etro-icon-arrive;--etro-i-ring:etro-icon-ring";
const HELD = "--etro-i-on:1;--etro-i-breathe:etro-icon-breathe;--etro-i-loop:etro-icon-loop;--etro-i-pulse:etro-icon-pulse";
const ROOT = ':where([data-slot="icon"])';
/** Icons their control moves itself, or marks data-icon-still: no verb of their own. */
const MOVES = ["translate", "-translate", "rotate", "-rotate", "scale"];
const SELF_MOVED = [
  "[data-icon-still] *",
  ...[...MOVES.map((m) => `hover:${m}`), "transition-transform", "transition-[rotate]", "transition-[translate]", "[transition:rotate", "[transition:translate"].map((c) => `[class*="${c}"]`),
  ...[...MOVES.map((m) => `hover:[&_svg]:${m}`), "[&_svg]:[transition:rotate"].map((c) => `[class*="${c}"] *`),
]
  .map((s) => `[data-slot="icon"]:is(${s})`)
  .join(",");
const STILL = [...ACTIVE.split(";"), ...HELD.split(";")].map((decl) => `${decl.split(":")[0]}:${decl.startsWith("--etro-i-on") ? 0 : "none"}`).join(";");
const GENERIC = (verb: string) => `:where([data-slot="icon"][data-motion="${verb}"]:not([data-own]))`;
// A part may sit inside a mask or a layer, so a glyph's own verb reaches every part under the icon.
const OWN = (fx: string) => `:where([data-slot="icon"][data-own]) [data-fx="${fx}"]`;
const IN = (variant: string) => `:where([data-slot="icon"][data-variant="${variant}"])`;
/** The flat tint a duotone glyph paints a shape with: a quarter of the color over whatever is behind it. */
const TINT = (color: string) => `color-mix(in oklab,${color} 26%,transparent)`;
const LAVENDER = "var(--etro-icon-tone,var(--mark,currentColor))";
const TEAL = "var(--etro-icon-accent,var(--signal,currentColor))";
const POSE =
  "translate:var(--etro-p-x,0px) var(--etro-p-y,0px);rotate:var(--etro-p-r,0deg);scale:var(--etro-p-s,1);opacity:var(--etro-p-a,var(--etro-p-rest,1))";
/**
 * An icon's verb is a small gesture inside a moving control, on quick beats: there and back is two 120ms strike
 * legs, a flip is 200ms on the morph curve. Both go to nothing under reduced motion.
 */
const PRESS = "calc(120ms * var(--etro-reach, 1))";
const PRESS_EASE = "var(--etro-spring-strike,ease-out)";
const TOGGLE = "calc(200ms * var(--etro-reach, 1))";
const TOGGLE_EASE = "var(--etro-spring-morph,ease-out)";
/** Parts in turn start `most` apart, the last (`--etro-p-last`) by `spread`. */
const IN_TURN = (most: string, spread: string) => `calc(var(--etro-p-i,0)*min(${most},${spread}/max(var(--etro-p-last,1),1)))`;
const STAGGER = IN_TURN("40ms", "120ms");
const DRAW = `${TOGGLE} ${TOGGLE_EASE} ${STAGGER} both`;
/** Ordered strokes start half a beat apart, all within one beat. */
const DRAW_IN_TURN = `${TOGGLE} ${TOGGLE_EASE} ${IN_TURN(`${TOGGLE}/2`, TOGGLE)} both`;
const REDUCED: [string, string][] = [
  ['[data-slot="icon"],[data-slot="icon"] *', "animation:none!important"],
  ['[data-slot="icon"][data-motion="dissolve"]', "scale:none!important"],
  ['[data-slot="icon"][data-await]>*', "opacity:1"],
];

/**
 * Every verb as CSS, so hover and focus need no script. A trigger sets custom properties on the icon, and
 * each verb reads them: keyframes for the verbs that play once, transitions for the ones that hold.
 */
export const ICON_CSS = [
  // Every icon draws its weight from the one variable, so icons side by side in one control never differ.
  // The optical factor thins the stroke on the grid above 24 px, so a large icon stays a line drawing.
  `${ROOT}{overflow:visible;flex-shrink:0;stroke-width:calc(var(--etro-icon-stroke,1.5)*var(--etro-icon-optical,1))}`,
  `${ROOT} [data-fx],${ROOT}>[data-part]{transform-box:view-box;transform-origin:var(--etro-p-o,12px 12px)}`,
  // A solid part grows and turns about its own middle.
  `${ROOT} [data-fill]{transform-box:fill-box;transform-origin:center}`,

  // The styles. Fill paints closed shapes solid. Duotone tints them flat and draws the moving part in teal.
  `${IN("fill")} [data-solid]{fill:currentColor}`,
  `${IN("duotone")} [data-solid]{fill:${TINT(LAVENDER)}}`,
  `${IN("duotone")} [data-accent]{stroke:${TEAL}}`,
  `${IN("duotone")} [data-accent][data-solid]{fill:${TINT(TEAL)}}`,
  `${IN("duotone")} [data-accent][data-fill]{fill:${TEAL}}`,
  // The dot matrix: each dot is a round cap, and a part moves a whole dot at a time.
  `${IN("dot")}{stroke-width:var(--etro-icon-dot,1.5)}`,
  `${IN("dot")} [data-fx]{animation-timing-function:steps(2,jump-none);transition-timing-function:steps(2,jump-none)}`,
  // Isometric: the line keeps its width on screen whatever the view does to the drawing.
  `${IN("isometric")}{stroke-width:var(--etro-icon-iso,1.25)}`,
  `${IN("isometric")} path{vector-effect:non-scaling-stroke}`,
  `${IN("isometric")} [data-iso="plate"]{opacity:.5}`,
  `${IN("isometric")} [data-iso="trace"]{opacity:.22}`,
  ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${ROOT}>:nth-child(${n}){--etro-p-i:${n - 1}}`),

  // What turns a verb on.
  `@media (hover:hover) and (pointer:fine){:where(${HOST}):hover :where([data-slot="icon"][data-trigger~="hover"]),:where([data-slot="icon"][data-trigger~="hover"]):hover{${ACTIVE};${HELD}}}`,
  // A Kinetic hairline host marks hover itself (never from touch), and a menu or list row is highlighted from the
  // keys as well as the pointer: the icon inside plays its verb for either.
  `:where([data-hover],[data-highlighted]) :where([data-slot="icon"][data-trigger~="hover"]){${ACTIVE};${HELD}}`,
  `:where(${HOST}):focus-visible :where([data-slot="icon"][data-trigger~="focus"]){${ACTIVE};${HELD}}`,
  // Where the control moves the icon itself, the icon's verb keeps still, unless script, state or a finger plays it.
  // The :not weighs as much as the :hover above, so this wins by coming after it.
  `:where(${SELF_MOVED}):not([data-play],[data-on],[data-touch]){${STILL}}`,
  `:where([data-slot="icon"][data-play]){${ACTIVE}}`,
  `:where([data-slot="icon"][data-on]){${HELD}}`,
  // A finger cannot hover: on a touch screen the press plays the verb and holds it until the finger lifts.
  `:where([data-slot="icon"][data-touch]){${ACTIVE};${HELD}}`,

  // The verbs, on any icon.
  `${GENERIC("nudge")}{animation:var(--etro-i-nudge,none) calc(${PRESS}*2) ${PRESS_EASE} both}`,
  "@keyframes etro-icon-nudge{45%{translate:calc(var(--etro-icon-nx,0)*var(--etro-travel-xs,2px)) calc(var(--etro-icon-ny,-1)*var(--etro-travel-xs,2px))}}",
  `${GENERIC("swing")}{transform-origin:50% 12%;animation:var(--etro-i-swing,none) calc(${PRESS}*4) ease-in-out both}`,
  "@keyframes etro-icon-swing{25%{rotate:11deg}60%{rotate:-6deg}85%{rotate:2deg}}",
  `${GENERIC("lift")}{translate:0 calc(var(--etro-i-on,0)*var(--etro-travel-xs,2px)*-.5);transition:translate ${TOGGLE} ${TOGGLE_EASE}}`,
  `${GENERIC("turn")}{rotate:calc(var(--etro-i-on,0)*var(--etro-icon-turn,180deg));transition:rotate ${TOGGLE} ${TOGGLE_EASE}}`,
  `${GENERIC("fill")}>*{fill:currentColor;fill-opacity:var(--etro-i-on,0);transition:fill-opacity ${TOGGLE} ease-out}`,
  `${GENERIC("dissolve")}{opacity:calc(1 - var(--etro-i-on,0));scale:calc(1 + var(--etro-i-on,0)*.04);transition:opacity var(--etro-dur-base,180ms) ease-in,scale var(--etro-dur-base,180ms) ease-in}`,
  `${GENERIC("breathe")}{animation:var(--etro-i-breathe,none) ${ICON_LOOP_MS + 600}ms ease-in-out infinite;transition:opacity var(--etro-dur-moderate,240ms) ease-out}`,
  "@keyframes etro-icon-breathe{50%{opacity:.4}}",
  `:where([data-slot="icon"]:is([data-motion="draw"],[data-motion="bloom"]):not([data-own]))>[pathLength]{animation:var(--etro-i-draw,none) ${DRAW}}`,
  `:where([data-slot="icon"]:is([data-motion="draw"],[data-motion="bloom"]):not([data-own]))>[data-fill]{animation:var(--etro-i-pop,none) ${DRAW}}`,
  "@keyframes etro-icon-draw{from{stroke-dasharray:1.05 2;stroke-dashoffset:1.06}to{stroke-dasharray:1.05 2;stroke-dashoffset:0}}",
  "@keyframes etro-icon-pop{from{scale:0;opacity:0}}",
  `${ROOT}>[data-part="ring"]{opacity:0;animation:var(--etro-i-ring,none) calc(${TOGGLE}*1.5) ${TOGGLE_EASE} ${TOGGLE} both}`,
  "@keyframes etro-icon-ring{from{opacity:.55;scale:.5}to{opacity:0;scale:1.1}}",

  // A glyph's own verb, part by part.
  `${OWN("draw")}{animation:var(--etro-i-draw,none) ${DRAW_IN_TURN}}`,
  `${OWN("there")}{animation:var(--etro-i-there,none) calc(${PRESS}*2) ${PRESS_EASE} ${STAGGER} both}`,
  `@keyframes etro-icon-there{45%{${POSE}}}`,
  `${OWN("arrive")}{animation:var(--etro-i-arrive,none) ${TOGGLE} ${TOGGLE_EASE} ${STAGGER} both}`,
  `@keyframes etro-icon-arrive{from{${POSE}}}`,
  `${OWN("hold")}{translate:calc(var(--etro-p-x,0px)*var(--etro-i-on,0)) calc(var(--etro-p-y,0px)*var(--etro-i-on,0));rotate:calc(var(--etro-p-r,0deg)*var(--etro-i-on,0));scale:calc(1 + (var(--etro-p-s,1) - 1)*var(--etro-i-on,0));opacity:calc(var(--etro-p-rest,1) + (var(--etro-p-a,var(--etro-p-rest,1)) - var(--etro-p-rest,1))*var(--etro-i-on,0));transition:${["translate", "rotate", "scale", "opacity"].map((property) => `${property} ${TOGGLE} ${TOGGLE_EASE}`).join(",")}}`,
  `${OWN("pulse")}{animation:var(--etro-i-pulse,none) ${ICON_LOOP_MS + 600}ms ease-in-out calc(var(--etro-p-i,0)*400ms) infinite}`,
  `@keyframes etro-icon-pulse{50%{${POSE}}}`,
  `${OWN("loop")}{animation:var(--etro-i-loop,none) ${ICON_LOOP_MS}ms linear infinite}`,
  "@keyframes etro-icon-loop{to{rotate:1turn}}",
  `${ROOT}>[data-level]{transform-box:fill-box;transform-origin:center;scale:1 calc(var(--etro-p-l,.3) + (1 - var(--etro-p-l,.3))*var(--etro-icon-progress,1));transition:scale var(--etro-dur-track,210ms) var(--etro-spring-track,ease-out)}`,
  `${ROOT}>[data-gauge]{stroke-dasharray:1.02 2;stroke-dashoffset:calc(1.02 - var(--etro-icon-progress,1)*1.02);transition:stroke-dashoffset var(--etro-dur-track,210ms) var(--etro-spring-track,ease-out)}`,

  // Waiting to be seen, off screen, changed from the keyboard, and reduced motion.
  `@media (scripting:enabled){:where([data-slot="icon"][data-await]:not([data-play]))>*{opacity:0}}`,
  `[data-slot="icon"][data-paused],[data-slot="icon"][data-paused] *{animation-play-state:paused!important}`,
  `[data-slot="icon"][data-instant],[data-slot="icon"][data-instant] *{transition:none!important}`,
  `@media (prefers-reduced-motion:reduce){${REDUCED.map(([selector, rule]) => `${selector}{${rule}}`).join("")}}`,
  // The in-app motion switch sets the same floor as the operating system.
  ...REDUCED.map(([selector, rule]) => `${selector.split(",").map((part) => `[data-paradigm="reduced"] ${part}`).join(",")}{${rule}}`),
].join("");

/** The icon stylesheet. React keeps one copy in the document however many icons render it. */
export function IconStyles() {
  return (
    <style href="etro-icon" precedence="default">
      {ICON_CSS}
    </style>
  );
}

// ---------------------------------------------------------------- root

const HOLDS = new Set<IconVerb>(["lift", "turn", "fill", "breathe", "dissolve"]);

type RootOptions = Omit<IconProps, "children"> & {
  /** The glyph is playing its own verb, part by part. */
  own?: boolean;
  /** Something in the icon turns or breathes for as long as it is on. */
  loops?: boolean;
  nudge?: readonly [number, number];
  turn?: number;
};

/**
 * Everything an icon's `<svg>` needs: its size and weight, its name or its absence for assistive technology,
 * the attributes the verbs read, and the triggers that need script. Spread `root` on the element.
 */
export function useIconRoot({
  size = 24,
  variant = "line",
  color = "currentColor",
  strokeWidth,
  absoluteStrokeWidth = false,
  label,
  motion = "none",
  trigger,
  play,
  progress,
  ref,
  own = false,
  loops = false,
  nudge,
  turn,
  className,
  style,
  ...rest
}: RootOptions) {
  const node = React.useRef<SVGSVGElement>(null);
  const triggers = React.useMemo<readonly IconTrigger[]>(
    () => (trigger === undefined ? (play === undefined ? ["hover", "focus"] : ["state"]) : typeof trigger === "string" ? [trigger] : trigger),
    [trigger, play],
  );
  const has = (t: IconTrigger) => triggers.includes(t);
  const on = has("state") && Boolean(play);

  const run = React.useCallback(() => {
    if (node.current) playIcon(node.current);
  }, []);

  // On a touch screen the press stands in for hover.
  const hovers = has("hover");
  React.useEffect(() => {
    if (hovers) watchTouch();
  }, [hovers]);

  React.useImperativeHandle(ref, () => Object.assign(node.current as SVGSVGElement, { play: run }), [run]);

  // State: a verb that plays once runs when `play` becomes a new truthy value, unless a key caused it.
  const previous = React.useRef(play);
  const stateful = has("state");
  React.useEffect(() => {
    if (stateful) watchInput();
    const before = previous.current;
    previous.current = play;
    if (stateful && play && play !== before && !madeFromKeyboard()) run();
  }, [stateful, play, run]);

  const pressable = has("press");
  React.useEffect(() => {
    const el = node.current;
    if (!pressable || !el) return;
    const host = el.closest(HOST) ?? el;
    host.addEventListener("pointerdown", run);
    return () => host.removeEventListener("pointerdown", run);
  }, [pressable, run]);

  const watchesView = has("in-view");
  const seen = useInView(watchesView ? node : NOTHING, { once: true, amount: 0.6 });
  React.useEffect(() => {
    if (watchesView && seen) run();
  }, [watchesView, seen, run]);

  // A loop rests while the icon is off screen or the tab is hidden.
  const looping = (loops || motion === "breathe") && (on || has("hover"));
  React.useEffect(() => {
    const el = node.current;
    if (!looping || !el || typeof IntersectionObserver === "undefined") return;
    let inView = true;
    const sync = () => el.toggleAttribute("data-paused", !inView || document.visibilityState === "hidden");
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry?.isIntersecting ?? true;
      sync();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      el.removeAttribute("data-paused");
    };
  }, [looping]);

  const numeric = typeof size === "number" ? size : Number.NaN;
  const weight = absoluteStrokeWidth && strokeWidth !== undefined && !Number.isNaN(numeric) ? (Number(strokeWidth) * 24) / numeric : strokeWidth;
  // A weight that was asked for is drawn as asked. Only the default thins with size.
  const optical = strokeWidth !== undefined || variant === "dot" || variant === "isometric" ? 1 : opticalFactor(numeric);

  const root = {
    ...rest,
    ref: node,
    "data-slot": "icon",
    "data-variant": variant === "line" ? undefined : variant,
    "data-motion": motion === "none" ? undefined : motion,
    "data-own": own || undefined,
    "data-trigger": motion === "none" && !own ? undefined : triggers.join(" "),
    "data-on": on || undefined,
    // Read while rendering: the change and the key press that caused it reach React together.
    "data-instant": (stateful && HOLDS.has(motion) && madeFromKeyboard()) || undefined,
    "data-await": (watchesView && !seen) || undefined,
    focusable: false,
    ...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true }),
    className,
    style: {
      ...(weight !== undefined ? { "--etro-icon-stroke": weight } : null),
      ...(optical !== 1 ? { "--etro-icon-optical": optical } : null),
      ...(variant === "isometric" ? { "--etro-icon-iso": isometricStroke(numeric) } : null),
      ...(nudge ? { "--etro-icon-nx": nudge[0], "--etro-icon-ny": nudge[1] } : null),
      ...(turn !== undefined ? { "--etro-icon-turn": `${turn}deg` } : null),
      ...(progress !== undefined ? { "--etro-icon-progress": Math.min(1, Math.max(0, progress)) } : null),
      ...style,
    } as React.CSSProperties,
  };
  return { root, size, color };
}

const NOTHING: React.RefObject<Element | null> = { current: null };

/** The attributes every Etro glyph is drawn with: a 24 unit grid, round strokes, no fill. */
export const ICON_BOX = {
  xmlns: "http://www.w3.org/2000/svg",
  viewBox: "0 0 24 24",
  fill: "none",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** The ring `bloom` sends out once the mark is drawn. */
export function IconRing() {
  return <circle data-part="ring" cx="12" cy="12" r="10" />;
}

// ---------------------------------------------------------------- glyphs

/** The pose a part plays, as the custom properties the verbs read. */
function poseVars(m: PartMotion | undefined, dim?: number, level?: number): React.CSSProperties | undefined {
  if (!m && dim === undefined && level === undefined) return undefined;
  return {
    ...(dim !== undefined ? { "--etro-p-rest": dim } : null),
    ...(level !== undefined ? { "--etro-p-l": level } : null),
    ...(m ? { "--etro-p-i": m.order ?? 0 } : null),
    ...(m?.x !== undefined ? { "--etro-p-x": `${m.x}px` } : null),
    ...(m?.y !== undefined ? { "--etro-p-y": `${m.y}px` } : null),
    ...(m?.rotate !== undefined ? { "--etro-p-r": `${m.rotate}deg` } : null),
    ...(m?.scale !== undefined ? { "--etro-p-s": typeof m.scale === "number" ? m.scale : m.scale.join(" ") } : null),
    ...(m?.opacity !== undefined ? { "--etro-p-a": m.opacity } : null),
    ...(m?.origin ? { "--etro-p-o": `${m.origin[0]}px ${m.origin[1]}px` } : null),
  } as React.CSSProperties;
}

type PartProps = {
  part: IconPart;
  /** Painted as a shape by the style: solid in fill, tinted in duotone. */
  solid?: boolean;
  accent?: boolean;
  /** Drawn inside a mask, where black cuts: a stroke cuts a line, and a shape cuts a hole. */
  cut?: boolean;
  mask?: string;
  /** Still, whatever the glyph's verb: a part that only shows where the moving one stands. */
  still?: boolean;
};

function Part({ part, solid, accent, cut, mask, still }: PartProps) {
  const m = still ? undefined : part.motion;
  return (
    <path
      d={part.d}
      pathLength={1}
      data-fx={m?.fx}
      data-fill={part.fill || undefined}
      data-solid={(solid && !cut) || undefined}
      data-accent={accent || undefined}
      data-gauge={part.gauge || undefined}
      data-level={part.level !== undefined || undefined}
      fill={cut ? (solid ? "#000" : "none") : part.fill ? "currentColor" : undefined}
      stroke={cut ? "#000" : undefined}
      mask={mask}
      opacity={part.dim}
      style={poseVars(m, part.dim, part.level)}
    />
  );
}

/** Fill: closed shapes painted solid, and whatever lies on a shape cut out of it. */
function FillParts({ glyph }: { glyph: IconGlyph }) {
  const roles = partRoles(glyph);
  const id = `etro-i-${React.useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const cuts = glyph.parts.some((_, i) => roles[i]!.depth % 2 === 1);
  return (
    <>
      {cuts ? (
        // Wider than the grid, so a part that nudges past its edge keeps its paint.
        <mask id={id} maskUnits="userSpaceOnUse" x={-6} y={-6} width={36} height={36}>
          <rect x={-6} y={-6} width={36} height={36} fill="#fff" stroke="none" />
          {glyph.parts.map((part, i) => (roles[i]!.depth % 2 === 1 ? <Part key={i} part={part} solid={roles[i]!.solid} cut /> : null))}
        </mask>
      ) : null}
      {glyph.parts.map((part, i) => {
        const role = roles[i]!;
        if (role.depth % 2 === 1) return null;
        return <Part key={i} part={part} solid={role.solid} mask={cuts && role.solid && role.depth === 0 ? `url(#${id})` : undefined} />;
      })}
    </>
  );
}

/** Duotone: the strokes in ink, closed shapes tinted flat, and the part the glyph is about in the second color. */
function DuotoneParts({ glyph }: { glyph: IconGlyph }) {
  const roles = partRoles(glyph);
  return glyph.parts.map((part, i) => <Part key={i} part={part} solid={roles[i]!.solid && roles[i]!.depth === 0} accent={roles[i]!.accent} />);
}

/** Dot: the strokes on the dot matrix. A part moves a whole dot at a time, or its dots light in order. */
function DotParts({ glyph }: { glyph: IconGlyph }) {
  return dotRuns(glyph).map((run, i) => <path key={i} d={run.d} data-fx={run.motion?.fx} opacity={run.dim} style={poseVars(run.motion, run.dim)} />);
}

const PLATE = "M5 1H19A4 4 0 0 1 23 5V19A4 4 0 0 1 19 23H5A4 4 0 0 1 1 19V5A4 4 0 0 1 5 1Z";
/** The edges of the plate's far face that show past its near one: the left and the top. */
const PLATE_BACK = "M1 16V5A4 4 0 0 1 5 1H19A4 4 0 0 1 22 2.4";

/**
 * Isometric: a plate, the glyph's trace on it, the glyph standing in front, and its moving part a step nearer.
 * Played, the glyph steps toward the viewer and settles, and the moving part steps twice as far.
 */
function IsometricParts({ glyph }: { glyph: IconGlyph }) {
  const { body, accent } = isometricLayers(glyph);
  const plate = isometricMatrix(ISOMETRIC.plate);
  const layer = (parts: IconPart[], depth: number, rise: number, order: number) => {
    if (!parts.length) return null;
    const [x, y] = isometricDepth(rise);
    return (
      <g data-fx="there" style={{ "--etro-p-x": `${x}px`, "--etro-p-y": `${y}px`, "--etro-p-i": order } as React.CSSProperties}>
        <g transform={isometricMatrix(depth)}>
          {parts.map((part, i) => (
            <Part key={i} part={part} still />
          ))}
        </g>
      </g>
    );
  };
  return (
    <>
      <g data-iso="plate" transform={isometricMatrix(ISOMETRIC.plate - ISOMETRIC.slab)}>
        <path d={PLATE_BACK} />
      </g>
      <g data-iso="plate" transform={plate}>
        <path d={PLATE} />
      </g>
      <g data-iso="trace" transform={plate}>
        {glyph.parts.map((part, i) => (
          <Part key={i} part={part} still />
        ))}
      </g>
      {layer(body, ISOMETRIC.body, ISOMETRIC.lift, 0)}
      {layer(accent, ISOMETRIC.accent, ISOMETRIC.lift * 2, 1)}
    </>
  );
}

export type GlyphIconProps = IconProps & {
  /** The parts to draw. Children are drawn after them. */
  glyph?: IconGlyph;
};

/** In a style that already paints its shapes, the verb that fills them has nothing left to do, so the icon lifts. */
const styledVerb = (verb: IconVerb, variant: IconVariant): IconVerb => (verb === "fill" && (variant === "fill" || variant === "duotone") ? "lift" : verb);

/**
 * An Etro icon: decorative unless it has a `label`, drawn in `currentColor` on a 24 grid, and able to play one
 * verb. Pass a `glyph`, or draw your own paths as children. `variant` picks the style.
 */
function Icon({ glyph, motion, variant = "line", children, ...props }: GlyphIconProps) {
  const style = glyph ? variant : "line";
  const verb = styledVerb(motion ?? glyph?.motion ?? "none", style);
  const moves = glyph !== undefined && verb === styledVerb(glyph.motion, style);
  // A glyph plays its own verb part by part. On the dot matrix and in isometric the style moves the parts itself.
  const own = moves && (style === "isometric" || (style === "dot" ? dotRuns(glyph).some((run) => run.motion) : glyph.parts.some((part) => part.motion)));
  const { root, size, color } = useIconRoot({
    ...props,
    variant: style,
    motion: verb,
    own,
    loops: own && style !== "isometric" && glyph?.parts.some((part) => part.motion?.fx === "loop" || part.motion?.fx === "pulse"),
    nudge: glyph?.nudge,
    turn: glyph?.turn,
  });
  // The last part's turn.
  const last = !glyph ? 0 : own ? Math.max(0, ...glyph.parts.map((p) => p.motion?.order ?? 0)) : Math.min(glyph.parts.length, 9) - 1;
  return (
    <>
      <IconStyles />
      <svg {...ICON_BOX} width={size} height={size} stroke={color} data-icon={glyph?.name} {...root} style={{ ...root.style, "--etro-p-last": last } as React.CSSProperties}>
        {!glyph ? null : style === "fill" ? (
          <FillParts glyph={glyph} />
        ) : style === "duotone" ? (
          <DuotoneParts glyph={glyph} />
        ) : style === "dot" ? (
          <DotParts glyph={glyph} />
        ) : style === "isometric" ? (
          <IsometricParts glyph={glyph} />
        ) : (
          glyph.parts.map((part, index) => <Part key={index} part={part} />)
        )}
        {children}
        {verb === "bloom" && !own ? <IconRing /> : null}
      </svg>
    </>
  );
}

export type GlyphComponent = ((props: IconProps) => React.JSX.Element) & { glyph: IconGlyph; displayName: string };

/** Turns a glyph into a component: `createIcon(send)` gives `<SendIcon motion="nudge" />`. */
export function createIcon(glyph: IconGlyph): GlyphComponent {
  const Glyph = (props: IconProps) => <Icon glyph={glyph} {...props} />;
  Glyph.glyph = glyph;
  Glyph.displayName = `${glyph.name.replace(/(^|-)(\w)/g, (_m, _d: string, c: string) => c.toUpperCase())}Icon`;
  return Glyph;
}

export { Icon };
