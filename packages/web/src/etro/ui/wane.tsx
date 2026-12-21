"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useTransform, type MotionValue } from "motion/react";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { grainFor, grainNear, useClock, useDrawnNow, useNowKnown } from "@/etro/hooks/use-now";
import { springFor, useParadigm } from "@/etro/lib/motion";
import type { SleightStatus } from "@/etro/lib/sleight";
import { SAY_AT, WANE, countdown, exact, leftLong, leftParts } from "@/etro/lib/time-words";
import { cn } from "@/etro/lib/utils";
import { Roll } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** wane's words in German, keyed by the English it writes. */
const i18n = defineMessages("wane", {
  de: {
    "Expired": "Abgelaufen",
    "{name} expired": "{name} abgelaufen",
    "No expiry": "Läuft nicht ab",
    "Expires": "Läuft ab",
  },
});

export type WaneTone = "fresh" | "steady" | "waning" | "last" | "expired" | "endless";

/** The tone of a life with `left` ms of its `life` ms remaining. */
export function waneTone(left: number, life: number): WaneTone {
  if (left <= 0) return "expired";
  const share = life > 0 ? left / life : 0;
  if (share <= WANE.last) return "last";
  if (share <= WANE.waning) return "waning";
  return share >= WANE.fresh ? "fresh" : "steady";
}

/** The tone of a share of a life left, from 0 to 1, for a wane drawn from a share instead of from times. */
export const waneToneOf = (share: number): WaneTone => waneTone(share, 1);

/** The arc's ink, by tone: the foreground, amber in the last quarter, red in the last tenth. */
const INK: Record<WaneTone, string> = {
  fresh: "stroke-foreground bg-foreground",
  steady: "stroke-foreground bg-foreground",
  waning: "stroke-warning-text bg-warning-text",
  last: "stroke-destructive bg-destructive",
  expired: "stroke-border-strong bg-border-strong",
  endless: "stroke-border-strong bg-border-strong",
};

export type WaneRefill = { value: MotionValue<number>; status: SleightStatus };

export type WaneProps = Omit<React.ComponentProps<"span">, "children"> & {
  /** When this life began, in ms since the epoch. */
  issuedAt?: number;
  /** When it ends, in ms since the epoch. `null` is a life with no end: a dashed track and the words No expiry. */
  expiresAt?: number | null;
  /** The share of the life left, from 0 to 1, for a wane drawn without times. It then says no words of its own. */
  fraction?: number;
  shape?: "ring" | "line";
  /** The ring's diameter in px. */
  size?: 16 | 20 | 28 | 44 | 64 | 96;
  /** Shows the time left beside the drawing: in words, or as a countdown clock (4:07). Without it the words are still there for a screen reader. */
  words?: boolean | "clock";
  /** What the time is for, above a line: "Link works for". */
  label?: string;
  /** What is running out. With a name, the time left is said aloud at a few marks and when it ends. */
  name?: string;
  /** What the words say once the life has ended. */
  ended?: string;
  /** A Sleight renewing this life: while it works the drawing fills toward whole, and if it fails it falls back. */
  refill?: WaneRefill;
  /** Holds the drawing and the words where they are, as a paused timer does. */
  paused?: boolean;
  /** Lies along the bottom edge of the positioned box it sits in, inside its corners: a line on a card's own border. */
  edge?: boolean;
  /** The time the drawing stands at. Without it, the page's clock. */
  now?: number;
  onExpire?: () => void;
  /** Content inside a ring, such as a count. */
  children?: React.ReactNode;
};

const NOTCH_PX = { 16: 3.5, 20: 3.75, 28: 4.5, 44: 5, 64: 6, 96: 7 } as const;

/**
 * Wane. Time left, drawn as a line that shortens. On a ring the spent part opens clockwise from the top and a teal
 * notch marks now, the edge between what is spent and what is left. The line turns amber in its last quarter and red
 * in its last tenth, and the notch thickens once as it does. When the life ends the ring stands open and dashed. Given
 * more time, the line grows back on the glide spring; while a renewal runs, it fills toward whole.
 */
function Wane({
  issuedAt = 0,
  expiresAt = null,
  fraction,
  shape = "ring",
  size = 20,
  words = false,
  label,
  name,
  ended: endedProp,
  refill,
  paused = false,
  edge = false,
  now: at,
  onExpire,
  className,
  children,
  ...props
}: WaneProps) {
  const t = useEtroMessages(i18n);
  const ended = endedProp === undefined ? t("Expired") : endedProp;
  const clock = useClock();
  const known = useNowKnown() || at !== undefined;
  const paradigm = useParadigm();
  const timed = fraction === undefined && expiresAt !== null;
  const life = timed ? Math.max(1, expiresAt - issuedAt) : 1;
  // Read as often as the drawing can show, by the length of the life, and as often as the words can change.
  const left0 = timed ? expiresAt - clock.read() : 0;
  const grain = Math.min(grainFor(life, shape === "ring" ? size * 3 : 300), words === "clock" ? 1000 : words || name ? grainNear(left0) : Infinity);
  const clockNow = useDrawnNow(Math.max(250, Math.min(grain, 60_000)), timed && at === undefined && !paused);
  // Paused, the drawing and the words hold the time they paused at, however often the row renders.
  const held = React.useRef<number | null>(null);
  if (!paused) held.current = null;
  else held.current ??= clockNow;
  const now = at ?? held.current ?? clockNow;
  const left = timed ? expiresAt - now : 0;
  const share = !known && timed ? 1 : fraction !== undefined ? Math.min(1, Math.max(0, fraction)) : timed ? Math.min(1, Math.max(0, left / life)) : 0;
  const tone: WaneTone = expiresAt === null && fraction === undefined ? "endless" : fraction !== undefined ? waneToneOf(share) : known ? waneTone(left, life) : "fresh";
  const over = tone === "expired" || tone === "endless";

  // The share drawn: it follows the clock in steps, and grows back on a spring when more time is given.
  const drawn = useMotionValue(share);
  React.useEffect(() => {
    const grew = share > drawn.get() + 0.02;
    if (grew && paradigm !== "reduced") animate(drawn, share, springFor(paradigm, "glide"));
    else drawn.set(share);
  }, [drawn, paradigm, share]);
  // While a renewal runs or comes undone, the drawing fills toward whole by its value. Once done it seats on the new life.
  const idle = useMotionValue(0);
  const filling = !!refill && (refill.status === "working" || refill.status === "failed");
  const source = refill?.value ?? idle;
  const fill = useMotionValue(share);
  const compose = React.useCallback(() => {
    const d = drawn.get();
    const v = filling ? Math.min(1, Math.max(0, source.get())) : 0;
    fill.set(d + (1 - d) * v);
  }, [drawn, fill, filling, source]);
  useMotionValueEvent(drawn, "change", compose);
  useMotionValueEvent(source, "change", compose);
  React.useEffect(compose, [compose]);

  // The time left is said at a few marks, never every second, and once when it ends.
  const announce = useAnnounce({ politeness: "polite" });
  const last = React.useRef<number | null>(null);
  const expire = React.useRef(onExpire);
  React.useEffect(() => {
    expire.current = onExpire;
  });
  React.useEffect(() => {
    if (!timed || !known || paused) return;
    const prev = last.current;
    last.current = left;
    if (prev === null) return;
    if (prev > 0 && left <= 0) {
      expire.current?.();
      if (name) announce(t("{name} expired", { name }));
      return;
    }
    if (!name) return;
    for (const mark of SAY_AT) if (prev > mark && left <= mark && mark < life) announce(`${name}: ${leftLong(mark, undefined, t.locale)}`);
  }, [announce, known, left, life, name, paused, timed]);

  // The notch thickens once when the tone changes, never when it first appears.
  const toned = React.useRef(tone);
  const changed = toned.current !== tone;
  React.useEffect(() => {
    toned.current = tone;
  }, [tone]);

  const spoken = !timed ? (expiresAt === null && fraction === undefined ? t("No expiry") : "") : known ? leftLong(left, ended, t.locale) : "";
  const shown = words === "clock" ? [{ id: "c", text: left > 0 ? countdown(left) : ended }] : expiresAt === null ? [{ id: "w", text: t("No expiry") }] : leftParts(left, ended, t.locale);
  const wordsEl =
    words && known && (timed || expiresAt === null) ? (
      <span data-slot="wane-words" className={cn("inline-flex text-ui tabular-nums", words === "clock" && "font-mono", over ? "text-muted-foreground" : tone === "last" && "text-destructive-text")}>
        {/* Too narrow for the words, as in a longer language, they wrap between their parts rather than lose letters. */}
        <span aria-hidden="true" className="inline-flex flex-wrap">
          {shown.map((p) => (
            <Roll key={p.id} k={p.text} dir={-1} className="shrink-0 whitespace-pre-wrap [clip-path:inset(0_-4px)]">
              {p.text}
            </Roll>
          ))}
        </span>
        <span className="sr-only">{spoken}</span>
      </span>
    ) : spoken ? (
      <span className="sr-only">{spoken}</span>
    ) : null;

  const title = timed && known ? `${left > 0 ? t("Expires") : t("Expired")} ${exact(expiresAt, undefined, t.locale)}` : undefined;
  const thick = changed && paradigm !== "reduced";
  const common = {
    "data-slot": "wane",
    "data-shape": shape,
    "data-tone": tone,
    "data-paused": paused || undefined,
    title,
    ...props,
  };

  if (shape === "line") {
    return (
      <span
        {...common}
        // On an edge the insets set its width: a full width as well would run it 10px past the right corner.
        className={cn("grid gap-2", edge ? "pointer-events-none absolute inset-x-2.5 -bottom-0.5" : "w-full", className)}
      >
        {label && !edge ? (
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-meta text-muted-foreground">{tone === "expired" ? ended : label}</span>
            {wordsEl}
          </span>
        ) : null}
        <WaneLine fill={fill} tone={tone} over={over} thick={thick} edge={edge} />
        {label && !edge ? null : wordsEl}
      </span>
    );
  }

  const stroke = 42 / size;
  const notch = (NOTCH_PX[size] * 24) / size;
  return (
    <span {...common} className={cn("inline-flex items-center gap-2 align-middle", className)}>
      <span data-timer="" className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="col-start-1 row-start-1 size-full overflow-visible fill-none">
          <circle
            cx="12"
            cy="12"
            r="9"
            strokeWidth={stroke}
            className={cn("stroke-border hc:stroke-border-strong", over && "stroke-border-strong hc:stroke-foreground")}
            strokeDasharray={over ? "2.2 2.5" : undefined}
          />
          {over ? null : <RingArc fill={fill} stroke={stroke} tone={tone} notch={notch} thick={thick} />}
        </svg>
        {children ? <span className="col-start-1 row-start-1 grid place-items-center text-meta tabular-nums">{children}</span> : null}
      </span>
      {wordsEl}
    </span>
  );
}

/**
 * Where the ring's notch meets a circle of radius `r`, `f` of the life left: (1 - f) of the way round clockwise from
 * the top of the 24-unit box. Rounded to a thousandth of a unit, so the server and every browser write the same digits
 * however their sine and cosine differ in the last bit; a thousandth is far below a pixel.
 */
export function notchPoint(f: number, r: number): { x: number; y: number } {
  const a = (1 - f) * 2 * Math.PI;
  return { x: Math.round((12 + r * Math.sin(a)) * 1000) / 1000, y: Math.round((12 - r * Math.cos(a)) * 1000) / 1000 };
}

function RingArc({ fill, stroke, tone, notch, thick }: { fill: MotionValue<number>; stroke: number; tone: WaneTone; notch: number; thick: boolean }) {
  // The spent part opens clockwise from the top: the arc that is left ends at the top and starts where now is.
  const dash = useTransform(fill, (f) => `${f.toFixed(4)} 1`);
  const offset = useTransform(fill, (f) => (f - 1).toFixed(4));
  // Now sits where the spent part meets what is left.
  const point = (r: number) => (f: number) => notchPoint(f, r);
  const inner = point(9 - notch * 0.55);
  const outer = point(9 + notch * 0.45);
  const x1 = useTransform(fill, (f) => inner(f).x);
  const y1 = useTransform(fill, (f) => inner(f).y);
  const x2 = useTransform(fill, (f) => outer(f).x);
  const y2 = useTransform(fill, (f) => outer(f).y);
  const notchWidth = (stroke * 48) / 42;
  return (
    <>
      <motion.circle
        cx="12"
        cy="12"
        r="9"
        pathLength={1}
        strokeWidth={stroke}
        className={cn("origin-center -rotate-90 transition-[stroke] duration-(--etro-dur-fade) ease-out [transform-box:view-box]", INK[tone])}
        style={{ strokeDasharray: dash, strokeDashoffset: offset }}
      />
      <motion.line
        key={tone}
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        className="stroke-signal"
        initial={thick ? { strokeWidth: notchWidth * 2.3 } : false}
        animate={{ strokeWidth: notchWidth }}
        transition={{ duration: 0.42, ease: [0.2, 0, 0, 1] }}
      />
    </>
  );
}

function WaneLine({ fill, tone, over, thick, edge }: { fill: MotionValue<number>; tone: WaneTone; over: boolean; thick: boolean; edge: boolean }) {
  const scale = useTransform(fill, (f) => f);
  // The notch travels the line's own width, in container units, so nothing it moves reaches past the line's box.
  const x = useTransform(fill, (f) => `calc(${(1 - f).toFixed(4)} * 100cqw)`);
  if (over) {
    return (
      <span
        aria-hidden="true"
        data-timer=""
        className="block h-px w-full bg-[image:repeating-linear-gradient(90deg,var(--border-strong)_0_4px,transparent_4px_8px)] hc:bg-[image:repeating-linear-gradient(90deg,var(--foreground)_0_4px,transparent_4px_8px)]"
      />
    );
  }
  return (
    <span aria-hidden="true" data-timer="" className={cn("@container relative block h-0.5 w-full", !edge && "bg-border hc:bg-border-strong")}>
      <motion.span className={cn("absolute inset-0 origin-right transition-[background-color] duration-(--etro-dur-fade) ease-out", INK[tone])} style={{ scaleX: scale }} />
      <motion.span className="absolute -top-1 -bottom-1 -left-px w-0.5" style={{ x }}>
        <motion.span
          key={tone}
          className="absolute inset-0 origin-center bg-signal"
          initial={thick ? { scaleX: 2 } : false}
          animate={{ scaleX: 1 }}
          transition={{ duration: 0.42, ease: [0.2, 0, 0, 1] }}
        />
      </motion.span>
    </span>
  );
}

export { Wane };
