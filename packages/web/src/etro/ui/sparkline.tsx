"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion } from "motion/react";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useMeasure } from "@/etro/hooks/use-measure";
import { useSpring } from "@/etro/lib/motion";
import {
  ChartReadout,
  ChartReadoutRow,
  Marker,
  areaPath,
  barPath,
  linePath,
  pointPositions,
  scaleLinear,
  seriesStyle,
  useChartReveal,
  useChartTargets,
  useFormatter,
  useMorph,
  type ChartColor,
  type Point,
  type ValueFormat,
} from "@/etro/ui/chart";
import { defineMessages, useEtroMessages, useProvidedLocale } from "@/etro/lib/etro-locale";

/** sparkline's words in German, keyed by the English it writes. */
const i18n = defineMessages("sparkline", {
  de: {
    "Point {i} of {dataCount}": "Punkt {i} von {dataCount}",
  },
});

export type SparklineProps = Omit<React.ComponentProps<"span">, "children" | "color"> & {
  data: number[];
  /** What the line shows, such as "p95 latency, last 24 hours". Starts the accessible name. */
  label: string;
  /** Optional names for each point, such as hours, used by the readout and point names. */
  labels?: string[];
  format?: ValueFormat;
  locale?: Intl.LocalesArgument;
  variant?: "line" | "area" | "bar";
  color?: ChartColor;
  /** Width in px. Leave it out to fill the container. */
  width?: number;
  height?: number;
  /** Marks the lowest and highest points. */
  showRange?: boolean;
  /** Adds a readout on hover and keyboard focus, with arrow keys to move between points. */
  interactive?: boolean;
};

/** The summary a sparkline speaks: where it started and ended, and its low and high. */
export function sparklineSummary(label: string, data: number[], fmt: (v: number) => string) {
  if (!data.length) return `${label}: no data`;
  const first = data[0]!;
  const last = data[data.length - 1]!;
  return `${label}: ${fmt(first)} to ${fmt(last)}, low ${fmt(Math.min(...data))}, high ${fmt(Math.max(...data))}`;
}

/**
 * A word-sized trend line for tables, stat tiles and lists. It draws on once when it scrolls into view and
 * glides to new data on the settle spring. Its accessible name says where it started, where it ended and its range.
 */
function Sparkline({
  data,
  label,
  labels,
  format,
  locale: localeProp,
  variant = "line",
  color = "chart-1",
  width: fixedWidth,
  height = 28,
  showRange = false,
  interactive = false,
  className,
  style,
  ref: outerRef,
  ...props
}: SparklineProps) {
  // The locale given, else the provider's; "en-US" without either, as before the locale layer.
  const providedLocale = useProvidedLocale();
  const locale = localeProp ?? providedLocale ?? "en-US";
  const t = useEtroMessages(i18n);
  const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const fmt = useFormatter(format, locale);
  const [measure, size] = useMeasure<HTMLSpanElement>();
  const el = React.useRef<HTMLSpanElement | null>(null);
  const ref = React.useCallback(
    (node: HTMLSpanElement | null) => {
      el.current = node;
      return measure(node);
    },
    [measure],
  );
  const { progress, revealed } = useChartReveal(el);
  const width = fixedWidth ?? size.width;
  const tone = seriesStyle(0, color);
  const isBar = variant === "bar";
  const [shown] = useMorph([isBar && !revealed ? data.map(() => 0) : data], { enter: "zero" }) as [number[]];
  const lo = Math.min(isBar ? 0 : Infinity, ...data);
  const hi = Math.max(isBar ? 0 : -Infinity, ...data);
  const pad = isBar ? 1 : 4;
  const y = scaleLinear([lo, hi === lo ? lo + 1 : hi], [height - (isBar ? 0 : pad), pad]);
  const band = data.length ? width / data.length : 0;
  const xs = isBar ? data.map((_, i) => i * band + band / 2) : pointPositions(data.length, pad, Math.max(pad, width - pad));
  const points: Point[] = shown.map((v, i) => [xs[i] ?? 0, y(v)] as const);
  const targets = useChartTargets(interactive ? data.length : 0, { start: "last" });
  const active = interactive ? targets.active : null;
  const minAt = data.indexOf(Math.min(...data));
  const maxAt = data.indexOf(Math.max(...data));
  const summary = sparklineSummary(label, data, fmt);
  const pointName = (i: number) => labels?.[i] ?? t("Point {i} of {dataCount}", { i: i + 1, dataCount: data.length });
  const follow = useSpring("follow");
  // The end dot stands for "now". Pointing at an hour rolls it back to that hour along the curve.
  const dotAt = points[active ?? points.length - 1];

  const marks =
    width > 0 && data.length ? (
      <>
        <defs>
          <clipPath id={`${uid}-reveal`}>
            <rect x={-6} y={-6} width={(width + 12) * Math.max(0, isBar ? 1 : progress)} height={height + 12} />
          </clipPath>
          <linearGradient id={`${uid}-fill`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={tone.color} stopOpacity={0.24} />
            <stop offset="1" stopColor={tone.color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <g aria-hidden="true" clipPath={`url(#${uid}-reveal)`}>
          {isBar ? (
            <path
              d={shown.map((v, i) => barPath("vertical", i * band + band * 0.18, Math.min(10, band * 0.64), y(0), y(v), 2)).join("")}
              fill={tone.color}
            />
          ) : (
            <>
              {variant === "area" ? (
                <path d={areaPath(points, points.map(([x]) => [x, height] as const))} fill={`url(#${uid}-fill)`} />
              ) : null}
              <path
                d={linePath(active === null ? points : points.slice(0, active + 1))}
                fill="none"
                stroke={tone.color}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {active !== null && active < points.length - 1 ? (
                // What came after the hour you are reading turns to a dotted trace, still in full ink.
                <path
                  d={linePath(points.slice(active))}
                  fill="none"
                  stroke={tone.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeDasharray="0.1 4"
                />
              ) : null}
              {showRange ? (
                <>
                  <circle cx={points[minAt]![0]} cy={points[minAt]![1]} r={2.5} className="fill-[var(--chart-surface,var(--card))]" stroke={tone.color} strokeWidth={1.5} />
                  <circle cx={points[maxAt]![0]} cy={points[maxAt]![1]} r={2.5} className="fill-[var(--chart-surface,var(--card))]" stroke={tone.color} strokeWidth={1.5} />
                </>
              ) : null}
              {dotAt ? (
                <motion.g
                  initial={false}
                  animate={{ x: dotAt[0], y: dotAt[1] }}
                  transition={targets.hovered !== null ? follow : { duration: 0 }}
                >
                  <Marker shape="circle" x={0} y={0} size={active === null ? 6 : 8} color={tone.color} />
                </motion.g>
              ) : null}
            </>
          )}
        </g>
      </>
    ) : null;

  return (
    <span
      ref={mergeRefs(ref, outerRef)}
      data-slot="sparkline"
      role={interactive ? "group" : "img"}
      aria-label={summary}
      className={cn("relative inline-block min-w-12 align-middle", !fixedWidth && "w-full", className)}
      style={{ height, width: fixedWidth, ...style }}
      {...props}
    >
      <svg
        width={width}
        height={height}
        aria-hidden={interactive ? undefined : true}
        className="absolute inset-0 overflow-visible"
        onPointerMove={
          interactive
            ? (event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const at = event.clientX - rect.left;
                let best = 0;
                xs.forEach((x, i) => {
                  if (Math.abs(x - at) < Math.abs(xs[best]! - at)) best = i;
                });
                targets.hover(best);
              }
            : undefined
        }
        onPointerLeave={interactive ? () => targets.hover(null) : undefined}
      >
        {marks}
        {interactive && width > 0
          ? xs.map((x, i) => {
              const left = i === 0 ? 0 : (xs[i - 1]! + x) / 2;
              const right = i === xs.length - 1 ? width : (x + xs[i + 1]!) / 2;
              return (
                <rect
                  key={i}
                  {...targets.targetProps(i)}
                  role="img"
                  aria-label={`${pointName(i)}: ${fmt(data[i]!)}`}
                  x={left}
                  y={-4}
                  width={Math.max(0, right - left)}
                  height={height + 8}
                  rx={4}
                  className="fill-transparent stroke-transparent outline-none focus-visible:stroke-ring"
                  strokeWidth={2}
                />
              );
            })
          : null}
      </svg>
      {interactive ? (
        <ChartReadout
          anchor={active !== null && points[active] ? { x: points[active]![0], y: points[active]![1] } : null}
          width={width}
          height={height}
          className="min-w-0 px-2 py-1"
        >
          {active !== null ? <ChartReadoutRow label={pointName(active)} value={fmt(data[active]!)} /> : null}
        </ChartReadout>
      ) : null}
    </span>
  );
}

export { Sparkline };
