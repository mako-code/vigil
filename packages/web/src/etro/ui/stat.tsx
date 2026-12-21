"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useTransform } from "motion/react";
import { ArrowRightIcon } from "@/etro/ui/icons-direction";
import { cn } from "@/etro/lib/utils";
import { useParadigm, useSpring } from "@/etro/lib/motion";
import { WHEEL_REST, useFigureFit, type FigureFit, type FigureSlot } from "@/etro/ui/animated-number";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** stat's words in German, keyed by the English it writes. */
const i18n = defineMessages("stat", {
  de: {
    "Up": "Pfeil nach oben",
    "Down": "Ausgefallen",
    "No change": "Keine Änderung",
  },
});

/**
 * One visible piece of a formatted number. Digits are keyed by place value (`i0` is the ones, `f0` the first
 * decimal) so a digit keeps its column when the number grows or shrinks; everything else is a symbol.
 */
export type NumberSlot = { key: string; kind: "digit"; digit: number } | { key: string; kind: "symbol"; text: string };

/** Splits Intl parts into slots keyed by place value. */
export function numberSlots(parts: Intl.NumberFormatPart[]): NumberSlot[] {
  const intDigits = parts.filter((p) => p.type === "integer").reduce((n, p) => n + p.value.length, 0);
  let intSeen = 0;
  let fracSeen = 0;
  const seen: Record<string, number> = {};
  const slots: NumberSlot[] = [];
  for (const part of parts) {
    if (part.type === "integer" || part.type === "fraction") {
      for (const ch of part.value) {
        const digit = Number(ch);
        if (Number.isNaN(digit)) {
          slots.push({ key: `${part.type}-${ch}-${slots.length}`, kind: "symbol", text: ch });
          continue;
        }
        const key = part.type === "integer" ? `i${intDigits - 1 - intSeen++}` : `f${fracSeen++}`;
        slots.push({ key, kind: "digit", digit });
      }
      continue;
    }
    // A group separator belongs to the place it sits after, so 9,999 and 10,000 keep it in the same column.
    const n = (seen[part.type] = (seen[part.type] ?? 0) + 1);
    const key = part.type === "group" ? `g${intDigits - intSeen}` : `${part.type}-${n}`;
    slots.push({ key, kind: "symbol", text: part.value });
  }
  return slots;
}

/**
 * Where a digit wheel should travel. A wheel holds three cycles of 0 to 9 and rests in the middle one, at
 * index 10 + digit. `position` is where it is now, normalized into [10, 20). Going up, the digit always
 * rolls forward, so 9 to 0 continues into the next cycle; going down it always rolls back; with no trend it
 * takes the short way. Returns the index to animate to and the equivalent resting index to settle on.
 */
export function wheelTarget(position: number, to: number, trend: -1 | 0 | 1): { travel: number; rest: number } {
  const rest = 10 + to;
  if (trend > 0) return { travel: rest >= position ? rest : rest + 10, rest };
  if (trend < 0) return { travel: rest <= position ? rest : rest - 10, rest };
  const travel = [rest - 10, rest, rest + 10].reduce((a, b) =>
    Math.abs(b - position) < Math.abs(a - position) ? b : a,
  );
  return { travel, rest };
}

/** The same visual position, moved into the middle cycle. The wheel repeats every 10, so nothing visibly moves. */
export function normalizeWheel(position: number) {
  return ((((position - 10) % 10) + 10) % 10) + 10;
}

const DIGITS = Array.from({ length: 30 }, (_, i) => i % 10);
/** The figures a wheel shows. */
const GLYPHS = Array.from({ length: 10 }, (_, i) => String(i));

function Wheel({ slot, digit, trend, fit }: { slot: string; digit: number; trend: -1 | 0 | 1; fit: FigureFit }) {
  const transition = useSpring("settle");
  const index = useMotionValue(10 + digit);
  const y = useTransform(index, (i) => `${(-i / 30) * 100}%`);
  // Read at the moment the digit changes, so a re-render that only changes these never restarts a roll. Kept in a
  // layout effect declared first, so the roll below reads this render's trend.
  const latest = React.useRef({ trend, transition });
  React.useLayoutEffect(() => {
    latest.current = { trend, transition };
  });

  // A layout effect, so the box knows of the roll before the number plans its first frame.
  React.useLayoutEffect(() => {
    // The wheel is brought back to its middle cycle at the start of each roll, never at the end of one, so nothing
    // moves after the digits have landed.
    const position = normalizeWheel(index.get());
    index.jump(position);
    const { travel } = wheelTarget(position, digit, latest.current.trend);
    if (travel === position) return;
    const land = fit.roll(slot, index, position, travel);
    const controls = animate(index, travel, { ...latest.current.transition, ...WHEEL_REST, onComplete: land });
    return () => {
      controls.stop();
      land();
    };
  }, [digit, index, fit, slot]);

  return (
    // Clipped top and bottom only, so a wide digit passing through a box that is still opening or closing is never cut.
    <span ref={fit.box(slot)} data-slot="stat-value-digit" className="relative inline-block overflow-y-clip">
      {/* The digit itself, invisible, gives the box its width at rest: the face's own figure, so the number is set as
          the face sets it. FigureFit opens the box while the wheel rolls. Letter and line spacing overrides size it too. */}
      <span className="invisible">{digit}</span>
      <motion.span className="absolute inset-x-0 top-0 flex flex-col items-center" style={{ y }}>
        {DIGITS.map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </motion.span>
    </span>
  );
}

export type StatValueProps = Omit<React.ComponentProps<"span">, "children"> & {
  value: number;
  /** Intl.NumberFormat options, such as currency or compact notation. */
  format?: Intl.NumberFormatOptions;
  locale?: Intl.LocalesArgument;
  /**
   * Which way the digits roll. Defaults to the direction of the change, so an increase rolls every digit
   * upward, even 9 to 0.
   */
  trend?: -1 | 0 | 1;
};

/**
 * A number whose digits roll to each new value on the settle spring. At rest it is set in the face's own proportional,
 * kerned figures. While a digit rolls, its box opens to one width shared by every rolling digit, so passing digits never
 * shift the spacing, and it closes around the new digit as the wheel lands (see FigureFit). Assistive tech reads the
 * final value, never the frames in between.
 */
function StatValue({ className, value, format, locale, trend, ...props }: StatValueProps) {
  const formatter = React.useMemo(() => new Intl.NumberFormat(locale, format), [locale, format]);
  const formatted = formatter.format(value);
  const slots = React.useMemo(() => numberSlots(formatter.formatToParts(value)), [formatter, value]);
  const figures = React.useMemo<FigureSlot[]>(
    () => slots.map((s) => (s.kind === "digit" ? { key: s.key, text: String(s.digit), digit: true } : { key: s.key, text: s.text, digit: false })),
    [slots],
  );
  // Under reduced motion the settle spring is instant: there is no roll, so the figures stay as the face sets them.
  const still = useParadigm() === "reduced";
  const fit = useFigureFit(figures, GLYPHS, still);

  // The direction of the latest change. It only updates when the value moves, so later renders keep it.
  const [last, setLast] = React.useState({ value, direction: 0 as -1 | 0 | 1 });
  if (last.value !== value) setLast({ value, direction: Math.sign(value - last.value) as -1 | 1 });
  const rolling = trend ?? last.direction;

  return (
    <span
      data-slot="stat-value"
      // A hero figure: the display face (look.md T3). text-display stays outside cn(), which would drop it. The face's
      // tnum figures have a slashed zero, so it is off: the figures are proportional, and only a rolling digit is boxed.
      className={`text-display ${cn("inline-flex text-3xl text-foreground", className)}`}
      {...props}
    >
      <span ref={fit.root} aria-hidden="true" className="inline-flex whitespace-nowrap">
        {slots.map((slot) =>
          slot.kind === "digit" ? (
            <Wheel key={slot.key} slot={slot.key} digit={slot.digit} trend={rolling} fit={fit} />
          ) : (
            <span key={slot.key} ref={fit.box(slot.key)} className="whitespace-pre">
              {slot.text}
            </span>
          ),
        )}
      </span>
      <span className="sr-only">{formatted}</span>
    </span>
  );
}

function Stat({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stat"
      className={cn(
        "grid content-start gap-1 rounded-xl border border-border bg-card p-5 text-card-foreground",
        className,
      )}
      {...props}
    />
  );
}

function StatLabel({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="stat-label"
      className={cn("text-ui font-medium text-muted-foreground", className)}
      {...props}
    />
  );
}

export type StatDeltaProps = Omit<React.ComponentProps<"p">, "children"> & {
  /** The change as a fraction: 0.124 is +12.4%. */
  value: number;
  /** Which direction is good news. Latency and churn improve going down. */
  positive?: "up" | "down";
  /** Words after the change, such as "vs last week". */
  children?: React.ReactNode;
  locale?: Intl.LocalesArgument;
  /** Formats the change. Defaults to a signed percentage with one decimal. */
  format?: Intl.NumberFormatOptions;
};

type Direction = "up" | "down" | "flat";

/** The options StatDelta formats a change with: a signed percentage with one decimal, unless `format` says otherwise. */
export function deltaFormat(format?: Intl.NumberFormatOptions): Intl.NumberFormatOptions {
  return { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero", ...format };
}

/**
 * The direction a change shows, read from the number as it is printed, not the raw value. A change that rounds to
 * zero, such as 0.0004 shown as "0%", is flat: it gets no arrow turn and no good-or-bad colour.
 */
export function deltaDirection(value: number, format?: Intl.NumberFormatOptions, locale?: Intl.LocalesArgument): Direction {
  if (!Number.isFinite(value) || value === 0) return "flat";
  // Formatted with exceptZero whatever sign display the caller chose, so a sign appears exactly when the rounded change is not zero.
  const parts = new Intl.NumberFormat(locale, { ...deltaFormat(format), signDisplay: "exceptZero" }).formatToParts(value);
  if (parts.some((p) => p.type === "minusSign")) return "down";
  if (parts.some((p) => p.type === "plusSign")) return "up";
  return "flat";
}
/** The arrow's angle: a level arrow turned up for a rise and down for a fall. */
const ANGLE: Record<Direction, number> = { up: -45, flat: 0, down: 45 };

/**
 * The change since the last period, as an arrow, a signed number and words, colored by whether it is good news.
 * The arrow turns to match the trend on the toggle spring: when a rise becomes a fall it swings through level, and
 * the number and words change as it passes horizontal, so a reversal is seen happening.
 */
function StatDelta({ className, value, positive = "up", children, locale, format, ...props }: StatDeltaProps) {
  const t = useEtroMessages(i18n);
  const spring = useSpring("toggle");
  const formatKey = JSON.stringify(format ?? {});
  const directionOf = React.useCallback(
    (v: number) => deltaDirection(v, format, locale),
    // format is compared by value so an inline object does not change the direction every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [formatKey, String(locale)],
  );
  const rotate = useMotionValue(ANGLE[directionOf(value)]);
  const [shown, setShown] = React.useState(value);
  const latest = React.useRef(value);
  latest.current = value;
  const target = directionOf(value);
  // A change that keeps the side, such as a bigger rise, shows at once; one that crosses waits for the arrow.
  if (shown !== value && directionOf(shown) === target) setShown(value);

  React.useEffect(() => {
    const run = animate(rotate, ANGLE[target], spring);
    run.then(() => setShown(latest.current));
    return () => run.stop();
  }, [rotate, target, spring]);
  useMotionValueEvent(rotate, "change", (r) => {
    const side: Direction | null = r < -0.5 ? "up" : r > 0.5 ? "down" : null;
    if (side !== null && side === directionOf(latest.current)) setShown(latest.current);
  });

  const direction = directionOf(shown);
  const good = direction === "flat" ? null : direction === positive;
  const text = new Intl.NumberFormat(locale, deltaFormat(format)).format(direction === "flat" ? 0 : shown);
  const spoken = direction === "up" ? t("Up") : direction === "down" ? t("Down") : t("No change");
  return (
    <p
      data-slot="stat-delta"
      data-direction={direction}
      className={cn(
        "flex flex-wrap items-center gap-x-1.5 text-ui",
        good === null ? "text-muted-foreground" : good ? "text-success-text" : "text-destructive-text",
        className,
      )}
      {...props}
    >
      <span className="inline-flex items-center gap-0.5 font-medium tabular-nums">
        <motion.span aria-hidden="true" data-slot="stat-delta-arrow" className="inline-flex" style={{ rotate }}>
          <ArrowRightIcon size={16} className="size-4 shrink-0" />
        </motion.span>
        <span className="sr-only">{spoken} </span>
        {text}
      </span>
      {children ? <span className="text-muted-foreground">{children}</span> : null}
    </p>
  );
}

/** The SVG path for a sparkline through `data`, scaled into a width by height box with a little headroom. */
export function sparklinePath(data: number[], width: number, height: number, pad = 2) {
  if (data.length === 0) return { line: "", area: "" };
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const step = data.length > 1 ? width / (data.length - 1) : 0;
  const points = data.map((v, i) => [i * step, pad + (1 - (v - min) / span) * (height - pad * 2)] as const);
  const line = points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  return { line, area: `${line} L${width},${height} L0,${height} Z` };
}

type StatSparklineProps = Omit<React.ComponentProps<"svg">, "children"> & {
  data: number[];
};

/**
 * A small trend line under the value, in the first chart colour over a faint flat wash. It is decorative: say what
 * it shows in StatDelta or nearby text. When the data changes, the line glides to its new shape on the settle spring.
 */
function StatSparkline({ className, data, ...props }: StatSparklineProps) {
  const transition = useSpring("settle");
  const W = 120;
  const H = 32;
  const { line, area } = sparklinePath(data, W, H);
  return (
    <svg
      data-slot="stat-sparkline"
      aria-hidden="true"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className={cn("mt-2 h-10 w-full overflow-visible text-chart-1", className)}
      {...props}
    >
      <motion.path initial={false} animate={{ d: area }} transition={transition} fill="currentColor" fillOpacity={0.08} />
      <motion.path
        initial={false}
        animate={{ d: line }}
        transition={transition}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export { Stat, StatDelta, StatLabel, StatSparkline, StatValue };
