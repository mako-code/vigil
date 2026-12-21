"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, motionValue, useMotionValueEvent, type MotionValue } from "motion/react";
import type { Sleight } from "@/etro/hooks/use-sleight";
import { useParadigm } from "@/etro/lib/motion";
import { SKETCH_EASE, SKETCH_MS, curveAt, linePath, resample, smoothed, swept, useBuild, useFieldPaint, useSpringField } from "@/etro/lib/spring-field";
import { cn } from "@/etro/lib/utils";
import {
  ChartCartesian,
  ChartFrame,
  ChartGrid,
  ChartKeyHint,
  ChartXAxis,
  Marker,
  SeriesKey,
  chartNumber,
  fieldLabel,
  makeTickFormatter,
  nearestIndex,
  pointPositions,
  seriesFrameParts,
  seriesStyle,
  useChartFrame,
  useChartPlot,
  useChartTargets,
  useFormatter,
  type ChartFrameProps,
  type ChartReference,
  type Curve,
  type EndLabel,
  type SeriesPlotProps,
} from "@/etro/ui/chart";
import { ChartSideLabels, ChartYTicks, Crosshair, CrosshairRow, CrosshairTitle, LegendToggle, WorkNote, fixedTicks } from "@/etro/ui/chart-crosshair";
import { defineMessages, useEtroMessages, useProvidedLocale } from "@/etro/lib/etro-locale";

/** line-chart's words in German, keyed by the English it writes. */
const i18n = defineMessages("line-chart", {
  de: {
    "Legend": "Legende",
    "No data": "Keine Daten",
    "no data": "keine Daten",
    "Use the left and right arrow keys to move between": "Mit den Pfeiltasten links und rechts wechseln Sie zwischen",
    "points, Home and End to jump to the ends, and Escape to hide the readout.": "Punkten, mit Pos1 und Ende springen Sie an die Enden, und Escape blendet die Anzeige aus.",
  },
});

export type LineChartMark = {
  /** The point the note sits on, by its index value, such as "Nov 20". */
  at: string;
  label: string;
};

export type LineChartProps = Omit<ChartFrameProps, "table" | "legend" | "children"> &
  Omit<SeriesPlotProps, "variant" | "stacked" | "className"> & {
    /** The legend. Shown for two or more series unless set. Each key also hides and shows its line. */
    legend?: boolean;
    /** Dated notes: a dashed hairline and a few words at a point. */
    marks?: LineChartMark[];
    /**
     * The Sleight of the work fetching the next data. While it works, the lines become dashed ghosts and a teal line
     * sweeps them at the pace of the wait; pass the new data when it is done and the ghosts morph into it.
     */
    sleight?: Pick<Sleight, "status" | "value">;
    /** Change it to draw the lines again. */
    replay?: number;
  };

const PAD_X = 8;
const PAD_TOP = 14;
const PAD_BOTTOM = 2;
/** Below this width direct labels would squeeze the plot, so the legend carries identity alone. */
const END_LABEL_MIN = 440;

/** Each line's values with the gaps filled from its neighbours, so a spring always has somewhere to go. */
function filled(row: ReadonlyArray<number | null>, fallback: number): number[] {
  const out = row.map((v) => v ?? Number.NaN);
  for (let i = 0; i < out.length; i++) {
    if (!Number.isNaN(out[i]!)) continue;
    let a = i - 1;
    while (a >= 0 && Number.isNaN(out[a]!)) a--;
    let b = i + 1;
    while (b < out.length && Number.isNaN(row[b] ?? Number.NaN)) b++;
    const left = a >= 0 ? out[a]! : undefined;
    const right = b < out.length ? (row[b] as number) : undefined;
    out[i] = left !== undefined && right !== undefined ? left + ((right - left) * (i - a)) / (b - a) : (left ?? right ?? fallback);
  }
  return out;
}

/** The line through the points that have data, one run per stretch without a gap. */
function runsPath(xs: ArrayLike<number>, ys: ArrayLike<number>, raw: ReadonlyArray<number | null>, curve: Curve): string {
  let d = "";
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    const rx: number[] = [];
    const ry: number[] = [];
    for (let i = start; i < end; i++) {
      rx.push(xs[i]!);
      ry.push(ys[i]!);
    }
    if (rx.length > 1) d += curve === "linear" ? rx.map((x, i) => `${i ? "L" : "M"}${x.toFixed(1)},${ry[i]!.toFixed(1)}`).join("") : linePath(rx, ry);
    start = -1;
  };
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === null) flush(i);
    else if (start < 0) start = i;
  }
  flush(raw.length);
  return d;
}

/**
 * Lines that draw themselves. Each line is drawn left to right by a pen, one after another, the first time the chart
 * comes into view. A key in the legend hides its line, which undraws from where it is while the rest rise or fall
 * to the new scale together and the axis labels roll. Every point is a spring, so new data glides from what is drawn.
 * The crosshair's hairline glides to the nearest point and its label trails a beat behind.
 *
 * With a Sleight: while the next data loads, the lines become dashed ghosts, a teal line sweeps them at the pace of
 * the wait and they relax behind it. When the data arrives they morph into it and take their ink back. If the load
 * fails, the lines return exactly as they were and the words say so.
 */
function LineChart({
  data,
  index,
  indexLabel,
  indexFormat,
  series,
  format,
  locale,
  curve,
  height,
  includeZero,
  references,
  showPoints,
  endLabels,
  legend,
  marks,
  sleight,
  replay,
  ...frame
}: LineChartProps) {
  const t = useEtroMessages(i18n);
  const [hidden, setHidden] = React.useState<readonly string[]>([]);
  const parts = seriesFrameParts({ data, index, indexLabel, indexFormat, series, format, locale, title: frame.title, legend: false, legendKind: "line" });
  const styles = series.map((s, i) => seriesStyle(i, s.color));
  const showLegend = legend ?? series.length >= 2;
  const visible = series.filter((s) => !hidden.includes(s.key));
  const toggle = (key: string) =>
    setHidden((h) => (h.includes(key) ? h.filter((k) => k !== key) : visible.length > 1 ? [...h, key] : h));
  return (
    <ChartFrame
      {...frame}
      legend={
        showLegend ? (
          <ul data-slot="chart-legend" aria-label={t("Legend")} className="-ml-2 flex flex-wrap items-center gap-1">
            {series.map((s, i) => (
              <li key={s.key}>
                <LegendToggle label={s.label} color={styles[i]!.color} on={!hidden.includes(s.key)} onToggle={() => toggle(s.key)}>
                  <SeriesKey style={styles[i]!} kind="line" className={cn("transition-opacity duration-(--etro-dur-fade)", hidden.includes(s.key) && "opacity-40")} />
                </LegendToggle>
              </li>
            ))}
          </ul>
        ) : null
      }
      table={parts.table}
    >
      <StrokePlot
        data={data}
        index={index}
        indexLabel={indexLabel}
        indexFormat={indexFormat}
        series={series}
        hidden={hidden}
        format={format}
        locale={locale}
        curve={curve}
        height={height}
        includeZero={includeZero}
        references={references}
        showPoints={showPoints}
        endLabels={endLabels}
        marks={marks}
        sleight={sleight}
        replay={replay}
      />
    </ChartFrame>
  );
}

type StrokePlotProps = Omit<SeriesPlotProps, "variant" | "stacked" | "className"> & {
  hidden: readonly string[];
  marks?: LineChartMark[];
  sleight?: Pick<Sleight, "status" | "value">;
  replay?: number;
};

const IDLE_VALUE = motionValue(0);

function StrokePlot({
  data,
  index,
  indexLabel,
  indexFormat,
  series,
  hidden,
  format,
  locale: localeProp,
  curve = "monotone",
  height = 240,
  includeZero = true,
  references = [],
  showPoints = false,
  endLabels = true,
  marks = [],
  sleight,
  replay = 0,
}: StrokePlotProps) {
  // The locale given, else the provider's; "en-US" without either, as before the locale layer.
  const providedLocale = useProvidedLocale();
  const locale = localeProp ?? providedLocale ?? "en-US";
  const tr = useEtroMessages(i18n);
  const chartFrame = useChartFrame();
  const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const still = useParadigm() === "reduced";
  const fmt = useFormatter(format, locale);
  const { plot, plotRef, width, boxRef, box } = useChartPlot();
  const built = useBuild(plot, replay);
  const drawn = built || still;
  const n = data.length;
  const labels = data.map((d, i) => (indexFormat ? indexFormat(d[index], i) : String(d[index] ?? "")));
  const styles = series.map((s, i) => seriesStyle(i, s.color));
  const raw = React.useMemo(() => series.map((s) => data.map((d) => chartNumber(d[s.key]))), [data, series]);
  const shownIdx = series.map((s, k) => (hidden.includes(s.key) ? -1 : k)).filter((k) => k >= 0);

  const extent = shownIdx.flatMap((k) => raw[k]!.filter((v): v is number => v !== null));
  const lo = Math.min(...extent, ...references.map((r) => r.value));
  const hi = Math.max(...extent, ...references.map((r) => r.value));
  const ticks = fixedTicks(Number.isFinite(lo) ? lo : 0, Number.isFinite(hi) ? hi : 1, includeZero);
  const t0 = ticks[0]!;
  const t1 = ticks[ticks.length - 1]!;
  const tickFormat = makeTickFormatter(format, locale, ticks);
  const top = PAD_TOP;
  const bottom = height - PAD_BOTTOM;
  const yOf = React.useCallback((v: number) => bottom - ((v - t0) / (t1 - t0 || 1)) * (bottom - top), [bottom, top, t0, t1]);
  const xs = React.useMemo(() => pointPositions(n, PAD_X, Math.max(PAD_X, width - PAD_X)), [n, width]);
  const innerW = Math.max(0, width - 2 * PAD_X);

  // Each point of each line is a spring; the references ride the same field, so they glide with the scale.
  // A tenth of a pixel is as close as a drawn line can show, so the field lands there and stops.
  const field = useSpringField(() => new Array<number>(series.length * n + references.length).fill(bottom), 0.1);
  const reveals = React.useRef(new Map<string, MotionValue<number>>());
  const revealOf = (key: string) => {
    let mv = reveals.current.get(key);
    if (!mv) reveals.current.set(key, (mv = motionValue(still ? 1 : 0)));
    return mv;
  };
  const paths = React.useRef(new Map<string, SVGPathElement>());
  const clips = React.useRef(new Map<string, SVGRectElement>());
  const pens = React.useRef(new Map<string, SVGCircleElement>());
  const dots = React.useRef(new Map<string, SVGGElement>());
  const refLines = React.useRef<(SVGLineElement | null)[]>([]);
  const refLabels = React.useRef<(HTMLSpanElement | null)[]>([]);
  const ends = React.useRef<HTMLDivElement>(null);
  const revealClip = React.useRef<SVGRectElement>(null);
  const markIndex = (at: string | undefined) => (at === undefined ? -1 : data.findIndex((d) => String(d[index]) === at));

  /** A reference that names a point shows once the lines have drawn on as far as that point; any other shows at once. */
  const referenceShown = (r: ChartReference) => {
    const i = markIndex(r.at);
    if (r.at === undefined || i < 0 || xs[i] === undefined) return true;
    const reach = Math.min(1, ...shownIdx.map((k) => revealOf(series[k]!.key).get()));
    return PAD_X + reach * innerW >= xs[i]! - 0.5;
  };

  const paint = (values: Float64Array) => {
    if (values.length !== series.length * n + references.length) return;
    series.forEach((s, k) => {
      const ys = values.subarray(k * n, k * n + n);
      const reveal = revealOf(s.key).get();
      paths.current.get(s.key)?.setAttribute("d", runsPath(xs, ys, raw[k]!, curve));
      clips.current.get(s.key)?.setAttribute("width", String(Math.max(0, PAD_X + reveal * innerW + 6)));
      const pen = pens.current.get(s.key);
      if (pen) {
        const drawing = reveal > 0.004 && reveal < 0.996 && !still;
        pen.style.opacity = drawing ? "1" : "0";
        if (drawing) {
          const px = PAD_X + reveal * innerW;
          pen.setAttribute("cx", px.toFixed(1));
          pen.setAttribute("cy", curveAt(xs, ys, px).toFixed(1));
        }
      }
      for (let i = 0; i < n; i++) dots.current.get(`${s.key}:${i}`)?.setAttribute("transform", `translate(${(xs[i] ?? 0).toFixed(1)} ${ys[i]!.toFixed(1)})`);
    });
    // How far every line showing has drawn on, as one clip 12px past it on each side, the way chart's plot reports it.
    const reach = Math.min(1, ...shownIdx.map((k) => revealOf(series[k]!.key).get()));
    revealClip.current?.setAttribute("width", String(Math.max(0, PAD_X + reach * innerW + 12)));
    references.forEach((r, j) => {
      const y = Math.round(values[series.length * n + j]!) + 0.5;
      const line = refLines.current[j];
      if (line) {
        line.setAttribute("y1", String(y));
        line.setAttribute("y2", String(y));
        line.style.opacity = referenceShown(r) ? "1" : "0";
      }
      const label = refLabels.current[j];
      if (label) {
        label.style.translate = `0 ${(y - 1.5).toFixed(1)}px`;
        label.style.opacity = referenceShown(r) ? "1" : "0";
      }
    });
    // Direct labels arrive once the lines have drawn to the end; after that they glide with their lines.
    if (ends.current) ends.current.style.opacity = drawn && reach >= 0.99 ? "1" : "0";
  };
  useFieldPaint(field, paint, [xs, innerW, series, raw, curve, references, still, drawn]);

  // Targets: every line at its scale, gaps filled so a spring always has somewhere to go, then the references.
  const key = `${raw.map((row) => row.join(",")).join("|")}#${t0},${t1}#${references.map((r) => r.value).join(",")}`;
  const detail = React.useMemo(() => raw.map((row) => filled(row, t0).map(yOf)), [key, yOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const calm = React.useMemo(() => detail.map((ys) => smoothed(ys, Math.max(1, Math.round(n / 10)))), [detail, n]);
  const refTargets = React.useMemo(() => references.map((r) => yOf(r.value)), [references, yOf]);
  const status = sleight?.status ?? "idle";
  const waiting = status === "working";

  // The wait: the sweep travels at the pace of the work, and each line relaxes behind it.
  const scan = React.useRef<HTMLElement>(null);
  const value = sleight?.value ?? IDLE_VALUE;
  const sweep = (p: number) => {
    const el = scan.current;
    const showing = (waiting || status === "failed") && !still && p > 0.004 && p < 0.996;
    if (el) {
      el.style.translate = `${(PAD_X + p * innerW).toFixed(1)}px 0`;
      el.style.opacity = showing ? "1" : "0";
    }
    if (drawn && waiting && field.values.length === series.length * n + references.length) {
      field.to([...detail.flatMap((ys, k) => swept(ys, calm[k]!, p)), ...refTargets], { spring: "strike" });
    }
  };
  useMotionValueEvent(value, "change", sweep);

  // When the number of points changes, each line is first read off at the new points, so it morphs from the shape it
  // had and not from another line's values.
  const shape = React.useRef({ n, count: series.length });
  const waited = React.useRef(false);
  React.useEffect(() => {
    const targets = [...detail.flat(), ...refTargets];
    const was = shape.current;
    const size = series.length * n + references.length;
    if (drawn && (was.n !== n || was.count !== series.length) && field.values.length === was.n * was.count + references.length) {
      const old = Array.from(field.values);
      const reshaped = series.flatMap((_, k) => (k < was.count ? resample(old.slice(k * was.n, k * was.n + was.n), n) : new Array<number>(n).fill(bottom)));
      field.to([...reshaped, ...old.slice(was.n * was.count)].slice(0, size), { jump: true });
    }
    shape.current = { n, count: series.length };
    if (!drawn) field.to(new Array<number>(size).fill(bottom).map((v, i) => (i >= series.length * n ? targets[i]! : v)), { jump: true });
    else if (waiting) waited.current = true;
    else {
      // A result that was waited for is not held back: its wave crosses the plot inside the Sleight's flourish.
      const wave = waited.current ? 45 : 90;
      waited.current = false;
      field.to(targets, { spring: "morph", delay: (i) => (i < series.length * n ? ((i % n) / Math.max(1, n - 1)) * wave : 0) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, detail, refTargets, bottom, waiting]);

  // Each line is drawn by its own pen, one after another; a hidden line undraws from where it is.
  const opening = React.useRef(true);
  const hiddenKey = hidden.join(",");
  React.useEffect(() => {
    const k = Math.max(1, shownIdx.length);
    const gap = Math.min(0.14, 0.28 / Math.max(1, k - 1));
    let order = 0;
    const runs = series.map((s) => {
      const mv = revealOf(s.key);
      const to = drawn && !hidden.includes(s.key) ? 1 : 0;
      if (still) {
        mv.set(hidden.includes(s.key) ? 0 : 1);
        return null;
      }
      if (!drawn) {
        mv.set(0);
        return null;
      }
      const first = opening.current;
      const delay = first && to === 1 ? order++ * gap : 0;
      return animate(mv, to, { duration: ((first ? SKETCH_MS : SKETCH_MS * 0.6) / 1000), ease: SKETCH_EASE, delay });
    });
    opening.current = !drawn;
    const offs = series.map((s) => revealOf(s.key).on("change", () => paint(field.values)));
    paint(field.values);
    return () => {
      runs.forEach((r) => r?.stop());
      offs.forEach((off) => off());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, hiddenKey, still, series.length, innerW]);

  const targets = useChartTargets(n, { start: "last" });
  const active = targets.active;
  const value_ = (k: number, i: number) => (raw[k]?.[i] == null ? tr("No data") : fmt(raw[k]![i]!));
  const describe = (i: number) => `${labels[i]}: ${shownIdx.map((k) => `${series[k]!.label} ${raw[k]?.[i] == null ? tr("no data") : fmt(raw[k]![i]!)}`).join(", ")}`;
  const columns = xs.map((x, i) => ({
    left: i === 0 ? 0 : (xs[i - 1]! + x) / 2,
    right: i === xs.length - 1 ? width : (x + xs[i + 1]!) / 2,
  }));
  const lastIndex = raw.map((row) => {
    for (let i = row.length - 1; i >= 0; i--) if (row[i] !== null) return i;
    return -1;
  });
  const showEndLabels = endLabels && box.width >= END_LABEL_MIN && n > 0;
  const endItems: EndLabel[] = shownIdx.flatMap((k) => {
    const i = lastIndex[k]!;
    return i < 0 ? [] : [{ key: series[k]!.key, y: yOf(raw[k]![i]!), style: styles[k]!, label: series[k]!.label, value: fmt(raw[k]![i]!) }];
  });
  const ready = width > 0 && n > 0;

  return (
    <div ref={boxRef} data-slot="line-chart" data-work={status} aria-busy={waiting || undefined} className="group/line min-w-0">
      <ChartCartesian
        height={height}
        plotRef={plotRef}
        yAxis={<ChartYTicks ticks={ticks.map((t) => ({ at: yOf(t), label: tickFormat(t) }))} height={height} />}
        xAxis={<ChartXAxis width={width} items={labels.map((label, i) => ({ key: `${i}`, position: xs[i] ?? 0, label }))} />}
        endLabels={
          showEndLabels ? (
            <div ref={ends} style={{ opacity: drawn ? 1 : 0 }}>
              <ChartSideLabels height={height} className="pl-2" items={endItems} />
            </div>
          ) : null
        }
      >
        {ready ? (
          <>
            <svg
              width={width}
              height={height}
              role="group"
              aria-labelledby={chartFrame?.titleId}
              aria-describedby={chartFrame?.hintId}
              className="absolute inset-0 touch-pan-y overflow-visible"
              onPointerMove={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                targets.hover(nearestIndex(xs, event.clientX - rect.left));
              }}
              onPointerDown={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                targets.hover(nearestIndex(xs, event.clientX - rect.left));
              }}
              onPointerLeave={(event) => {
                // A touch keeps the point it read until focus moves on.
                if (event.pointerType !== "touch") targets.hover(null);
              }}
            >
              <defs>
                <clipPath id={`${uid}-reveal`}>
                  <rect ref={revealClip} x={-12} y={-16} width={0} height={height + 32} />
                </clipPath>
                {series.map((s) => (
                  <clipPath key={s.key} id={`${uid}-${s.key}`}>
                    <rect ref={(el) => void (el ? clips.current.set(s.key, el) : clips.current.delete(s.key))} x={-6} y={-16} width={0} height={height + 32} />
                  </clipPath>
                ))}
              </defs>
              <ChartGrid ticks={ticks} scale={yOf} length={width} />
              {marks.map((m) => {
                const i = markIndex(m.at);
                return i < 0 || xs[i] === undefined ? null : (
                  <line
                    key={m.at}
                    aria-hidden="true"
                    x1={Math.round(xs[i]!) + 0.5}
                    x2={Math.round(xs[i]!) + 0.5}
                    y1={top}
                    y2={bottom}
                    className="stroke-border-strong transition-opacity duration-(--etro-dur-fade) group-data-[work=working]/line:opacity-0"
                    strokeDasharray="2 3"
                    strokeWidth={1}
                  />
                );
              })}
              {references.map((r, j) => (
                <line
                  key={r.label}
                  ref={(el) => void (refLines.current[j] = el)}
                  aria-hidden="true"
                  x1={0}
                  x2={width}
                  y1={Math.round(yOf(r.value)) + 0.5}
                  y2={Math.round(yOf(r.value)) + 0.5}
                  data-slot="chart-reference-line"
                  className="stroke-muted-foreground/70 transition-opacity duration-(--etro-dur-fast) ease-out reduced:transition-none"
                  style={{ opacity: referenceShown(r) ? 1 : 0 }}
                  strokeDasharray="2 4"
                  strokeWidth={1}
                />
              ))}
              {series.map((s, k) => (
                <g key={s.key} aria-hidden="true" className="transition-opacity duration-(--etro-dur-fade)" style={{ color: styles[k]!.color, opacity: hidden.includes(s.key) && still ? 0 : 1 }}>
                  <g clipPath={`url(#${uid}-${s.key})`}>
                    <path
                      ref={(el) => void (el ? paths.current.set(s.key, el) : paths.current.delete(s.key))}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={styles[k]!.dash || undefined}
                      className="transition-[stroke-width] duration-(--etro-dur-fade) group-data-[work=working]/line:[stroke-dasharray:3_4] group-data-[work=working]/line:[stroke-width:1]"
                    />
                    {Array.from({ length: n }, (_, i) =>
                      raw[k]![i] !== null && (showPoints || i === lastIndex[k]) ? (
                        <g key={i} ref={(el) => void (el ? dots.current.set(`${s.key}:${i}`, el) : dots.current.delete(`${s.key}:${i}`))}>
                          <Marker shape={styles[k]!.marker} x={0} y={0} color={styles[k]!.color} />
                        </g>
                      ) : null,
                    )}
                  </g>
                  <circle
                    ref={(el) => void (el ? pens.current.set(s.key, el) : pens.current.delete(s.key))}
                    r={3}
                    className="fill-[var(--chart-surface,var(--card))]"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    style={{ opacity: 0 }}
                  />
                </g>
              ))}
              {columns.map((c, i) => (
                <rect
                  key={i}
                  {...targets.targetProps(i)}
                  role="img"
                  aria-label={describe(i)}
                  x={c.left + 1}
                  y={1}
                  width={Math.max(0, c.right - c.left - 2)}
                  height={height - 2}
                  rx={6}
                  className="fill-transparent stroke-transparent outline-none focus-visible:stroke-ring"
                  strokeWidth={2}
                />
              ))}
            </svg>
            {references.map((r, j) => (
              <span
                key={r.label}
                ref={(el) => void (refLabels.current[j] = el)}
                data-slot="chart-reference"
                // A label that names a point arrives with the line: it fades in as the draw-on reaches it.
                className="pointer-events-none absolute top-0 right-1 -translate-y-full rounded-sm bg-[var(--chart-surface,var(--card))] px-1 pb-0.5 text-meta leading-none text-muted-foreground transition-opacity duration-(--etro-dur-fast) ease-out reduced:transition-none"
                style={{ translate: `0 ${(Math.round(yOf(r.value)) - 1).toFixed(1)}px`, opacity: referenceShown(r) ? 1 : 0 }}
              >
                {r.label}
              </span>
            ))}
            {marks.map((m) => {
              const i = markIndex(m.at);
              if (i < 0 || xs[i] === undefined) return null;
              const left = xs[i]! > width * 0.7;
              return (
                <span
                  key={m.at}
                  aria-hidden="true"
                  data-slot="line-chart-mark"
                  className={cn(
                    "pointer-events-none absolute top-0 px-1.5 text-meta whitespace-nowrap text-muted-foreground transition-opacity duration-(--etro-dur-fade) group-data-[work=working]/line:opacity-0",
                    left ? "-translate-x-full" : "",
                  )}
                  style={{ left: Math.round(xs[i]!) }}
                >
                  {m.label}
                </span>
              );
            })}
            <i ref={scan} aria-hidden="true" data-slot="line-chart-scan" className="pointer-events-none absolute left-0 -ml-px w-px bg-signal opacity-0" style={{ top, bottom: PAD_BOTTOM }} />
            {sleight ? (
              <span className="pointer-events-none absolute -top-2 left-0">
                <WorkNote status={status} />
              </span>
            ) : null}
            <Crosshair
              x={active === null || xs[active] === undefined ? null : Math.round(xs[active]!) + 0.5}
              top={top - 6}
              bottom={PAD_BOTTOM}
              width={width}
              dots={active === null ? [] : shownIdx.filter((k) => raw[k]![active] !== null).map((k) => ({ y: yOf(raw[k]![active]!), color: styles[k]!.color }))}
            >
              {active === null ? null : (
                <>
                  <CrosshairTitle>{labels[active]}</CrosshairTitle>
                  {shownIdx.map((k) => (
                    <CrosshairRow key={series[k]!.key} color={styles[k]!.color} name={series[k]!.label} value={value_(k, active)} />
                  ))}
                </>
              )}
            </Crosshair>
          </>
        ) : null}
      </ChartCartesian>
      <ChartKeyHint id={chartFrame?.hintId}>
        {tr("Use the left and right arrow keys to move between")}{" "}{(indexLabel ?? fieldLabel(index)).toLowerCase()}{" "}{tr("points, Home and End to jump to the ends, and Escape to hide the readout.")}
      </ChartKeyHint>
      {marks.length ? <span className="sr-only">{marks.map((m) => `${m.at}: ${m.label}.`).join(" ")}</span> : null}
    </div>
  );
}

export { LineChart };
