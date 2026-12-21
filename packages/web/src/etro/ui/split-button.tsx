"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion, useTransform, type MotionValue } from "motion/react";
import { ChevronDownIcon } from "@/etro/ui/icons-navigation";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useSleight } from "@/etro/hooks/use-sleight";
import { toMs, useParadigm } from "@/etro/lib/motion";
import { mergeRefs } from "@/etro/lib/merge-refs";
import type { SleightStatus } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/etro/ui/dropdown-menu";
import { DrawnAlert, DrawnCheck, IconSwap, Roll } from "@/etro/ui/roll";
import { useStrike } from "@/etro/ui/strike";
import { Trace, useTrace } from "@/etro/ui/trace";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** split-button's words in German, keyed by the English it writes. */
const i18n = defineMessages("split-button", {
  de: {
    "More actions": "Weitere Aktionen",
    "{label} failed": "{label} fehlgeschlagen",
  },
});

/**
 * A split button: one main action with its variants beside it. Both halves share one edge, so the pointer's hairline
 * runs across the seam, and a press sinks only the half it lands in. Choosing a variant runs it from the main face:
 * the words roll to it, a teal line is written round the outside of the whole button by the real work, and the outcome
 * closes the line in green or comes undone in red. Holding Option (Alt) shows the first variant on the face; on touch a
 * long press on the face opens the variants.
 *
 * The face is as wide as its widest wording from the start, so the button never changes width while its words roll.
 */

export type SplitAction = {
  id: string;
  /** The words at rest: "Deploy". */
  label: string;
  /** While it runs, once it has, and if it failed: "Deploying", "Deployed", "Failed". */
  working?: string;
  done?: string;
  failed?: string;
  /** A 16px glyph for the face. */
  icon?: React.ReactNode;
  /** A line under the variant's name in the menu. */
  description?: React.ReactNode;
  shortcut?: string;
  disabled?: boolean;
  /** The real work. Resolve when it is done, reject when it failed. */
  run: () => Promise<unknown>;
  /** How long it usually takes, in ms. The line round the button is paced by it. */
  pace?: number;
};

export type SplitButtonProps = Omit<React.ComponentProps<"div">, "onChange"> & {
  /** The group's name: "Deploy billing-api". */
  label: string;
  action: SplitAction;
  variants: SplitAction[];
  /** What the menu half is called: "More deploy actions". */
  moreLabel?: string;
  /** Called with the action's id once its work has ended, with how it went. */
  onSettled?: (id: string, ok: boolean) => void;
};

const wordsOf = (a: SplitAction): Record<SleightStatus, string> => ({ idle: a.label, working: a.working ?? a.label, done: a.done ?? a.label, failed: a.failed ?? "Failed" });

let measureCanvas: HTMLCanvasElement | null = null;
const widths = new Map<string, number>();
/** The width of `text` in the element's font, from a canvas: no layout is read. */
function textWidth(text: string, el: Element): number {
  const cs = getComputedStyle(el);
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const key = `${font}\u0000${text}`;
  const hit = widths.get(key);
  if (hit !== undefined) return hit;
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return text.length * 7;
  ctx.font = font;
  const w = ctx.measureText(text).width;
  widths.set(key, w);
  return w;
}

/** Counts each time the page's fonts finish loading, so measured words can be measured again. */
function useFontsReady(): number {
  const [n, setN] = React.useState(0);
  React.useEffect(() => {
    if (typeof document === "undefined" || !("fonts" in document)) return;
    let live = true;
    const bump = () => {
      widths.clear();
      if (live) setN((x) => x + 1);
    };
    document.fonts.ready.then(bump);
    document.fonts.addEventListener("loadingdone", bump);
    return () => {
      live = false;
      document.fonts.removeEventListener("loadingdone", bump);
    };
  }, []);
  return n;
}

/**
 * A glyph and words centred in a face sized by every wording it may show, so the button never resizes. The words roll
 * when they change, and the pair slides to its new centre on the morph spring instead of jumping.
 */
function SplitButtonFace({ k, words, glyph, sizes }: { k: React.Key; words: string; glyph: React.ReactNode; sizes: readonly string[] }) {
  const paradigm = useParadigm();
  const live = React.useRef<HTMLSpanElement>(null);
  const last = React.useRef<number | null>(null);
  const [w, setW] = React.useState<number | undefined>(undefined);
  const fonts = useFontsReady();
  React.useLayoutEffect(() => {
    if (live.current) setW(Math.ceil(textWidth(words, live.current)) + 1);
  }, [words, fonts]);
  React.useLayoutEffect(() => {
    const el = live.current;
    if (!el) return;
    const left = el.offsetLeft;
    if (last.current !== null && Math.abs(left - last.current) > 0.5 && paradigm !== "reduced" && typeof el.animate === "function") {
      const cs = getComputedStyle(el);
      const duration = toMs(cs.getPropertyValue("--etro-dur-morph"));
      if (duration) el.animate([{ translate: `${last.current - left}px 0px` }, { translate: "0px 0px" }], { duration, easing: cs.getPropertyValue("--etro-spring-morph").trim() || "ease-out" });
    }
    last.current = left;
  }, [words, w, paradigm]);
  return (
    <span aria-hidden="true" className="inline-grid min-w-0">
      {sizes.map((s) => (
        <span key={s} className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
          <span className="size-4 shrink-0" />
          {s}
        </span>
      ))}
      <span className="col-start-1 row-start-1 inline-flex items-center justify-center whitespace-nowrap">
        <span ref={live} className="inline-flex items-center gap-1.5">
          <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-4">{glyph}</span>
          <span className="inline-block text-left" style={{ width: w }}>
            <Roll k={k} nowrap>
              {words}
            </Roll>
          </span>
        </span>
      </span>
    </span>
  );
}

/** The work, written round the outside of the button by its value: teal while it runs, green when done, red when it failed. */
function SplitButtonEdge({ value, status, size }: { value: MotionValue<number>; status: SleightStatus; size: { w: number; h: number } }) {
  const dash = useTransform(value, (v) => `${(Math.max(0, v) * 100).toFixed(2)} 100`);
  return (
    <svg aria-hidden="true" data-slot="split-button-edge" className="pointer-events-none absolute -inset-[3px] z-[3] overflow-visible" width={size.w + 6} height={size.h + 6}>
      <motion.rect
        x={1}
        y={1}
        width={Math.max(0, size.w + 4)}
        height={Math.max(0, size.h + 4)}
        rx={8}
        pathLength={100}
        fill="none"
        strokeWidth={2}
        data-status={status}
        className="stroke-signal [transition:stroke_var(--etro-dur-fade)_ease-out,opacity_420ms_ease-in_900ms] data-[status=done]:stroke-success data-[status=done]:opacity-0 data-[status=failed]:stroke-destructive"
        style={{ strokeDasharray: dash }}
      />
    </svg>
  );
}

function SplitButton({ label, action, variants, moreLabel: moreLabelProp, onSettled, className, ...props }: SplitButtonProps) {
  const t = useEtroMessages(i18n);
  const moreLabel = moreLabelProp === undefined ? t("More actions") : moreLabelProp;
  const all = React.useMemo(() => [action, ...variants], [action, variants]);
  const [current, setCurrent] = React.useState(action.id);
  const [shown, setShown] = React.useState<SleightStatus>("idle");
  const [peek, setPeek] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const running = all.find((a) => a.id === current) ?? action;
  const sleight = useSleight({ pace: running.pace ?? 1600, failure: "unwind" }, { name: "split-button" });
  const announce = useAnnounce();
  const group = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ w: 0, h: 32 });
  const hovered = React.useRef(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const press = React.useRef<{ t: ReturnType<typeof setTimeout>; opened: boolean } | null>(null);
  const status = sleight.status;
  const working = status === "working";
  const sizes = React.useMemo(() => [...new Set(all.flatMap((a) => Object.values(wordsOf(a))))], [all]);

  React.useLayoutEffect(() => {
    const el = group.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSize({ w: el.offsetWidth, h: el.offsetHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  React.useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    setShown(status);
    const w = wordsOf(running);
    if (status !== "idle") announce(status === "failed" ? t("{label} failed", { label: running.label }) : w[status]);
    if (status === "done" || status === "failed")
      timer.current = setTimeout(() => {
        setShown("idle");
        setCurrent(action.id);
      }, 1800);
    // Announce once per change of status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  React.useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // Option (Alt) shows the first variant on the face while the pointer or focus is on the button.
  React.useEffect(() => {
    if (!variants.length) return;
    const down = (e: KeyboardEvent) => e.key === "Alt" && (hovered.current || group.current?.contains(document.activeElement)) && setPeek(true);
    const up = (e: KeyboardEvent) => e.key === "Alt" && setPeek(false);
    const blur = () => setPeek(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [variants.length]);

  const run = (a: SplitAction) => {
    if (working || a.disabled) return;
    if (timer.current) clearTimeout(timer.current);
    setCurrent(a.id);
    setPeek(false);
    void sleight.run(() => a.run()).then((r) => {
      if ("superseded" in r && r.superseded) return;
      onSettled?.(a.id, r.ok);
    });
  };

  const alt = variants.find((v) => !v.disabled);
  const face = peek && shown === "idle" && alt ? alt : running;
  const words = wordsOf(face)[shown];
  const glyph = shown === "done" ? <DrawnCheck /> : shown === "failed" ? <DrawnAlert /> : face.icon;
  const trace = useTrace<HTMLDivElement>();
  const mainStrike = useStrike<HTMLButtonElement>({ keys: [" ", "Enter"] });
  const moreStrike = useStrike<HTMLButtonElement>({ keys: [" ", "Enter"] });

  // On touch, a long press on the face opens the variants.
  const onMainPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch" || working || !variants.length) return;
    const p = {
      opened: false,
      t: setTimeout(() => {
        p.opened = true;
        setOpen(true);
      }, 480),
    };
    press.current = p;
  };
  const clearPress = () => press.current && clearTimeout(press.current.t);
  // Both halves draw on the group's one fill, so the button reads, and counts, as one filled action.
  const half = "relative inline-flex h-8 cursor-pointer items-center justify-center bg-transparent text-ui font-medium text-primary-foreground outline-none select-none [transition:background-color_var(--etro-dur-fade)_ease-out] aria-disabled:cursor-progress disabled:cursor-progress data-press:bg-[color-mix(in_oklab,var(--primary),var(--mark)_22%)] [@media(hover:hover)_and_(pointer:fine)]:hover:not-aria-disabled:not-disabled:bg-[color-mix(in_oklab,var(--primary),var(--mark)_14%)]";

  return (
    <div
      ref={mergeRefs(trace, group)}
      role="group"
      aria-label={label}
      data-slot="split-button"
      data-status={shown}
      aria-busy={working || undefined}
      className={cn(
        "etro-host relative inline-flex h-8 items-stretch rounded-md bg-primary [--etro-r:6px] [--etro-rim-color:color-mix(in_oklab,var(--mark)_60%,var(--primary-foreground))]",
        className,
      )}
      onPointerEnter={() => (hovered.current = true)}
      onPointerLeave={() => {
        hovered.current = false;
        setPeek(false);
      }}
      {...props}
    >
      <Trace ring={false} />
      {/* Under reduced motion the Sleight's value moves in steps, so the line is drawn in steps too, and never travels. */}
      {status !== "idle" ? <SplitButtonEdge value={sleight.value} status={status} size={size} /> : null}
      <button
        ref={mainStrike}
        type="button"
        data-slot="split-button-main"
        aria-disabled={working || undefined}
        aria-busy={working || undefined}
        onPointerDown={onMainPointerDown}
        onPointerUp={clearPress}
        onPointerCancel={clearPress}
        onPointerLeave={clearPress}
        onContextMenu={(e) => press.current && e.preventDefault()}
        onClick={(e) => {
          if (press.current?.opened) {
            press.current = null;
            return;
          }
          press.current = null;
          run((e.altKey || peek) && alt ? alt : action);
        }}
        className={cn("etro-host etro-press rounded-l-md pr-4 pl-3 [--etro-r:6px]", half)}
      >
        <Trace rim={false} />
        <SplitButtonFace k={`${face.id}-${shown}`} words={words} glyph={<IconSwap k={shown === "idle" || shown === "working" ? face.id : shown}>{glyph}</IconSwap>} sizes={sizes} />
        <span className="sr-only">{words}</span>
      </button>
      {variants.length ? (
        <>
          <span aria-hidden="true" className="my-2 w-px shrink-0 bg-[color-mix(in_oklab,var(--primary-foreground)_30%,var(--primary))]" />
          <DropdownMenu modal={false} open={open} onOpenChange={(o) => setOpen(o && !working)}>
            <DropdownMenuTrigger ref={moreStrike} data-slot="split-button-more" aria-label={moreLabel} disabled={working} className={cn("etro-host etro-press group/more w-8 rounded-r-md [--etro-r:6px] data-popup-open:bg-[color-mix(in_oklab,var(--primary),var(--mark)_22%)]", half)}>
              <Trace rim={false} />
              <ChevronDownIcon size={16} aria-hidden className="size-4 transition-[rotate] duration-(--etro-dur-morph) ease-(--etro-spring-morph) group-data-popup-open/more:rotate-180" />
            </DropdownMenuTrigger>
            <DropdownMenuContent anchor={group} align="start" className="min-w-[max(var(--anchor-width,0px),15rem)]">
              {variants.map((v) => (
                <DropdownMenuItem key={v.id} onClick={() => run(v)} disabled={v.disabled} className={v.description ? "py-0.5" : undefined}>
                  {v.icon}
                  <span className="grid min-w-0">
                    <span>{v.label}</span>
                    {v.description ? <span className="text-meta text-muted-foreground">{v.description}</span> : null}
                  </span>
                  {v.shortcut ? <DropdownMenuShortcut className="self-start pt-0.5 [@media(hover:none)]:hidden">{v.shortcut}</DropdownMenuShortcut> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : null}
    </div>
  );
}

export { SplitButton };
