"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import {
  ChartCartesian,
  ChartEndLabels,
  ChartFrame,
  ChartGrid,
  ChartKeyHint,
  ChartReadout,
  ChartReadoutRow,
  ChartReadoutTitle,
  ChartXAxis,
  ChartYAxis,
  Marker,
  axisTicks,
  barPath,
  chartNumber,
  fieldLabel,
  makeTickFormatter,
  scaleLinear,
  seriesFrameParts,
  seriesStyle,
  stackSeries,
  useChartFrame,
  useChartPlot,
  useChartReveal,
  useChartTargets,
  useFormatter,
  useMorph,
  type ChartDatum,
  type ChartFrameProps,
  type ChartSeries,
  type EndLabel,
  type ValueFormat,
} from "@/etro/ui/chart";
import { defineMessages, useEtroMessages, useProvidedLocale } from "@/etro/lib/etro-locale";

/** bar-chart's words in German, keyed by the English it writes. */
const i18n = defineMessages("bar-chart", {
  de: {
    "No data": "Keine Daten",
    ", total {fmt}": ", gesamt {fmt}",
    "Total": "Gesamt",
    "Use the arrow keys to move between": "Mit den Pfeiltasten wechseln Sie zwischen",
    "categories, Home and End to jump to the ends, and Escape to hide the readout.": "Kategorien, mit Pos1 und Ende springen Sie an die Enden, und Escape blendet die Anzeige aus.",
  },
});

export type BarChartProps = Omit<ChartFrameProps, "table" | "legend" | "children"> & {
  data: ChartDatum[];
  /** The field that names each category, such as a month or a feature. */
  index: string;
  /** The categories' name in the table view. Defaults to the index field, readable. */
  indexLabel?: string;
  indexFormat?: (value: ChartDatum[string], index: number) => string;
  series: ChartSeries[];
  format?: ValueFormat;
  locale?: Intl.LocalesArgument;
  /** Columns that rise from the bottom, or bars that grow to the right for long category names and rankings. */
  layout?: "vertical" | "horizontal";
  /** Stacks series in one bar per category, so its length reads as the total. */
  stacked?: boolean;
  /** Plot height for columns, in px. Bars laid on their side take 36px per category. */
  height?: number;
  /** Values at the bar tips: on when they fit, or never. Stacks show their total. */
  valueLabels?: "auto" | "none";
  /** Series names beside the last column. On by default for columns with two or more series. */
  endLabels?: boolean;
  /** The legend. Shown for two or more series unless set. */
  legend?: boolean;
};

/** Bars never grow thicker than this: the rest of each band is air. */
const MAX_BAR = 24;
const GAP = 2;
const ROW = 36;
const PAD = 22;
const END_LABEL_MIN = 440;

/**
 * Bars and columns, single, grouped or stacked. Bars rise from the baseline once when the chart enters view and
 * grow or shrink to new values on the settle spring. Data ends are rounded and bases square; stacked segments and
 * neighbouring bars are parted by a 2px gap of the surface.
 */
function BarChart({
  data,
  index,
  indexLabel,
  indexFormat,
  series,
  format,
  locale,
  layout,
  stacked = false,
  height,
  valueLabels,
  endLabels,
  legend,
  ...frame
}: BarChartProps) {
  const parts = seriesFrameParts({
    data,
    index,
    indexLabel,
    indexFormat,
    series,
    format,
    locale,
    title: frame.title,
    legend,
    legendKind: "bar",
    total: stacked && series.length > 1 ? "Total" : undefined,
  });
  return (
    <ChartFrame {...frame} legend={parts.legend} table={parts.table}>
      <BarPlot
        data={data}
        index={index}
        indexLabel={indexLabel}
        indexFormat={indexFormat}
        series={series}
        format={format}
        locale={locale}
        layout={layout}
        stacked={stacked}
        height={height}
        valueLabels={valueLabels}
        endLabels={endLabels}
      />
    </ChartFrame>
  );
}

type BarPlotProps = Omit<BarChartProps, keyof Omit<ChartFrameProps, "className"> | "legend">;

function BarPlot({
  data,
  index,
  indexLabel,
  indexFormat,
  series,
  format,
  locale: localeProp,
  layout = "vertical",
  stacked = false,
  height: heightProp = 240,
  valueLabels = "auto",
  endLabels = true,
  className,
}: BarPlotProps) {
  // The locale given, else the provider's; "en-US" without either, as before the locale layer.
  const providedLocale = useProvidedLocale();
  const locale = localeProp ?? providedLocale ?? "en-US";
  const tr = useEtroMessages(i18n);
  const frame = useChartFrame();
  const fmt = useFormatter(format, locale);
  const { plot, plotRef, width, boxRef, box } = useChartPlot();
  const { revealed } = useChartReveal(plot);
  const vertical = layout === "vertical";
  const n = data.length;
  const k = series.length;
  const isStacked = stacked && k > 1;
  const labels = data.map((d, i) => (indexFormat ? indexFormat(d[index], i) : String(d[index] ?? "")));
  const styles = series.map((s, i) => seriesStyle(i, s.color));
  const raw = React.useMemo(() => series.map((s) => data.map((d) => chartNumber(d[s.key]))), [data, series]);
  const zeroed = React.useMemo(() => raw.map((row) => row.map((v) => v ?? 0)), [raw]);
  const zeros = React.useMemo(() => zeroed.map((row) => row.map(() => 0)), [zeroed]);

  const finalStack = isStacked ? stackSeries(zeroed) : null;
  const extent = finalStack ? [...finalStack.lower.flat(), ...finalStack.upper.flat()] : zeroed.flat();
  const ticks = axisTicks(Math.min(0, ...extent), Math.max(0, ...extent));
  const tickFormat = makeTickFormatter(format, locale, ticks);

  // Bars rise from the baseline the first time they are seen, then glide between values.
  const shown = useMorph(revealed ? zeroed : zeros, { enter: "zero" });
  const [d0, d1] = useMorph([[ticks[0]!, ticks[ticks.length - 1]!]])[0] as [number, number];
  const stack = isStacked ? stackSeries(shown) : null;

  const height = vertical ? heightProp : Math.max(ROW, n * ROW);
  const along = vertical ? width : height; // the category axis
  const band = n ? along / n : 0;
  const barSize = isStacked || k === 1 ? Math.min(MAX_BAR, band * 0.62) : Math.max(1, Math.min(MAX_BAR, (band * 0.74 - (k - 1) * GAP) / k));
  const groupSize = isStacked || k === 1 ? barSize : k * barSize + (k - 1) * GAP;
  const labelRoom = valueLabels === "auto" ? PAD : 6;
  const value = vertical
    ? scaleLinear([d0, d1], [height - 1, labelRoom])
    : scaleLinear([d0, d1], [0, Math.max(0, width - (valueLabels === "auto" ? 56 : 8))]);
  const zero = value(Math.min(Math.max(0, d0), d1));
  const bandStart = (i: number) => i * band + (band - groupSize) / 2;

  /** `rank` counts the segments beneath this one in its stack, or the bar's place in its group. */
  type Bar = { s: number; i: number; start: number; size: number; base: number; end: number; outer: boolean; rank: number };
  const bars: Bar[] = [];
  for (let s = 0; s < k; s++) {
    for (let i = 0; i < n; i++) {
      if (stack) {
        const lo = stack.lower[s]![i]!;
        const hi = stack.upper[s]![i]!;
        const sign = Math.sign(zeroed[s]![i]!);
        const outer = !zeroed.slice(s + 1).some((row) => Math.sign(row[i] ?? 0) === sign && row[i] !== 0);
        let base = value(lo);
        const end = value(hi);
        const dir = Math.sign(end - base);
        if (lo !== 0) base += dir * GAP;
        const rank = zeroed.slice(0, s).filter((row) => Math.sign(row[i] ?? 0) === sign && row[i] !== 0).length;
        bars.push({ s, i, start: bandStart(i), size: barSize, base, end, outer, rank });
      } else {
        const start = bandStart(i) + (k === 1 ? 0 : s * (barSize + GAP));
        bars.push({ s, i, start, size: barSize, base: zero, end: value(shown[s]![i]!), outer: true, rank: s });
      }
    }
  }
  /**
   * The hovered category opens up: a stack parts its segments, widening each 2px seam to 5px, and a group fans its
   * bars 2px further apart, so every part reads on its own. It closes again on the press spring.
   */
  const part = (b: Bar) => {
    if (b.i !== targets.hovered) return undefined;
    if (isStacked) {
      const shift = b.rank * 3 * Math.sign(b.end - b.base || -1);
      return vertical ? `translate(0px, ${shift}px)` : `translate(${shift}px, 0px)`;
    }
    if (k === 1) return undefined;
    const fan = (b.rank - (k - 1) / 2) * 2;
    return vertical ? `translate(${fan}px, 0px)` : `translate(0px, ${fan}px)`;
  };

  const targets = useChartTargets(n, { keys: "both", start: vertical ? "last" : "first" });
  const active = targets.active;
  const total = (i: number) => zeroed.reduce((sum, row) => sum + (row[i] ?? 0), 0);
  const display = (s: number, i: number) => (raw[s]?.[i] == null ? tr("No data") : fmt(raw[s]![i]!));
  const order = isStacked ? series.map((_, s) => s).reverse() : series.map((_, s) => s);
  const describe = (i: number) =>
    `${labels[i]}: ${order.map((s) => `${series[s]!.label} ${display(s, i)}`).join(", ")}${isStacked ? tr(", total {fmt}", { fmt: fmt(total(i)) }) : ""}`;

  // The far end of each category's bars, for value labels and the readout.
  const tip = (i: number) => {
    const ends = bars.filter((b) => b.i === i).map((b) => b.end);
    return vertical ? Math.min(zero, ...ends) : Math.max(zero, ...ends);
  };
  const showValues = valueLabels === "auto" && (k === 1 || isStacked) && n > 0 && n <= 16 && (vertical ? band >= 34 : true);

  const showEndLabels = vertical && endLabels && k > 1 && box.width >= END_LABEL_MIN && n > 0;
  const endItems: EndLabel[] = showEndLabels
    ? series.map((s, si) => {
        const bar = bars.find((b) => b.s === si && b.i === n - 1)!;
        return {
          key: s.key,
          y: isStacked ? (bar.base + bar.end) / 2 : bar.end,
          style: styles[si]!,
          label: s.label,
          value: display(si, n - 1),
        };
      })
    : [];

  const markers =
    !vertical && k > 1
      ? bars.flatMap((b) => {
          const length = Math.abs(b.end - b.base);
          if (isStacked ? length < 16 : length < 1) return [];
          const at = isStacked ? (b.base + b.end) / 2 : b.end + 9;
          return [{ key: `${b.s}-${b.i}`, x: at, y: b.start + b.size / 2, style: styles[b.s]! }];
        })
      : [];

  const locate = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = vertical ? event.clientX - rect.left : event.clientY - rect.top;
    return band > 0 ? Math.min(n - 1, Math.max(0, Math.floor(at / band))) : null;
  };

  const categoryAxis = labels.map((label, i) => ({ key: `${i}`, position: i * band + band / 2, label }));

  return (
    <div ref={boxRef} data-slot="bar-chart" data-layout={layout} className={cn("min-w-0", className)}>
      <ChartCartesian
        height={height}
        plotRef={plotRef}
        yAxis={
          vertical ? (
            <ChartYAxis ticks={ticks} y={value} format={tickFormat} height={height} />
          ) : (
            <div aria-hidden="true" data-slot="bar-chart-categories" className="relative pr-3 text-right text-ui" style={{ height }}>
              <span className="invisible block h-0 whitespace-nowrap">{labels.reduce((a, b) => (b.length > a.length ? b : a), "")}</span>
              {categoryAxis.map((c) => (
                <span key={c.key} className="absolute right-3 -translate-y-1/2 whitespace-nowrap text-foreground" style={{ top: Math.round(c.position) }}>
                  {c.label}
                </span>
              ))}
            </div>
          )
        }
        xAxis={
          vertical ? (
            <ChartXAxis width={width} items={categoryAxis} />
          ) : (
            <ChartXAxis width={width} items={ticks.map((t) => ({ key: `${t}`, position: value(t), label: tickFormat(t) }))} />
          )
        }
        endLabels={showEndLabels ? <ChartEndLabels height={height} className="pl-2" style={{ opacity: revealed ? 1 : 0 }} items={endItems} /> : null}
      >
        {width > 0 ? (
          <>
            <svg
              width={width}
              height={height}
              role="group"
              aria-labelledby={frame?.titleId}
              aria-describedby={frame?.hintId}
              className={cn("absolute inset-0 overflow-visible", vertical ? "touch-pan-y" : "touch-pan-x")}
              onPointerMove={(event) => targets.hover(locate(event))}
              onPointerLeave={() => targets.hover(null)}
            >
              <ChartGrid ticks={ticks} scale={value} length={vertical ? width : height} orientation={vertical ? "horizontal" : "vertical"} />
              {active !== null ? (
                <rect
                  aria-hidden="true"
                  {...(vertical
                    ? { x: active * band + 2, y: 0, width: Math.max(0, band - 4), height }
                    : { x: 0, y: active * band + 2, width, height: Math.max(0, band - 4) })}
                  rx={8}
                  // The active category sits on the selection tint, as the donut's active row does.
                  className="fill-selected"
                />
              ) : null}
              <g aria-hidden="true">
                {bars.map((b) => {
                  const d = barPath(layout, b.start, b.size, b.base, b.end, b.outer ? 4 : 0);
                  return d ? (
                    <path
                      key={`${b.s}-${b.i}`}
                      d={d}
                      fill={styles[b.s]!.color}
                      className="transition-transform duration-(--etro-dur-press) ease-press reduced:transition-none"
                      style={{ transform: part(b) }}
                    />
                  ) : null;
                })}
                {markers.map((m) => (
                  <Marker key={m.key} shape={m.style.marker} x={m.x} y={m.y} color={m.style.color} />
                ))}
              </g>
              {Array.from({ length: n }, (_, i) => (
                <rect
                  key={i}
                  {...targets.targetProps(i)}
                  role="img"
                  aria-label={describe(i)}
                  {...(vertical
                    ? { x: i * band + 1, y: 1, width: Math.max(0, band - 2), height: height - 2 }
                    : { x: 1, y: i * band + 1, width: Math.max(0, width - 2), height: Math.max(0, band - 2) })}
                  rx={8}
                  className="fill-transparent stroke-transparent outline-none focus-visible:stroke-ring"
                  strokeWidth={2}
                />
              ))}
            </svg>
            {showValues ? (
              <div
                aria-hidden="true"
                data-slot="bar-chart-values"
                className="pointer-events-none absolute inset-0 text-meta font-medium text-foreground tabular-nums transition-opacity duration-(--etro-dur-slow) ease-out reduced:transition-none"
                style={{ opacity: revealed ? 1 : 0 }}
              >
                {labels.map((_, i) => {
                  const v = isStacked ? total(i) : (raw[0]![i] ?? null);
                  if (v === null) return null;
                  const t = tip(i);
                  return (
                    <span
                      key={i}
                      className={cn("absolute whitespace-nowrap", vertical ? "-translate-x-1/2 -translate-y-full" : "-translate-y-1/2")}
                      style={vertical ? { left: Math.round(i * band + band / 2), top: Math.round(t - 4) } : { left: Math.round(t + 6), top: Math.round(i * band + band / 2) }}
                    >
                      {fmt(v)}
                    </span>
                  );
                })}
              </div>
            ) : null}
            <ChartReadout
              anchor={
                active === null
                  ? null
                  : vertical
                    ? { x: active * band + band / 2 + groupSize / 2, y: tip(active) }
                    : { x: tip(active), y: active * band + band / 2 }
              }
              width={width}
              height={height}
            >
              {active !== null ? (
                <>
                  <ChartReadoutTitle>{labels[active]}</ChartReadoutTitle>
                  {order.map((s) => (
                    <ChartReadoutRow key={series[s]!.key} kind="marker" style={styles[s]} label={series[s]!.label} value={display(s, active)} />
                  ))}
                  {isStacked ? (
                    <div className="mt-0.5 flex items-center gap-2 border-t border-border pt-1">
                      <span className="w-3" />
                      <span className="font-semibold text-foreground tabular-nums">{fmt(total(active))}</span>
                      <span className="text-muted-foreground">{tr("Total")}</span>
                    </div>
                  ) : null}
                </>
              ) : null}
            </ChartReadout>
          </>
        ) : null}
      </ChartCartesian>
      <ChartKeyHint id={frame?.hintId}>
        {tr("Use the arrow keys to move between")}{" "}{(indexLabel ?? fieldLabel(index)).toLowerCase()}{" "}{tr("categories, Home and End to jump to the ends, and Escape to hide the readout.")}
      </ChartKeyHint>
    </div>
  );
}

export { BarChart };
