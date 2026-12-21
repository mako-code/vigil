"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { motion, useTransform, type MotionValue } from "motion/react";
import { cn } from "@/etro/lib/utils";
import { useParadigm } from "@/etro/lib/motion";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";
import { Roll } from "@/etro/ui/roll";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** status-mark's words in German, keyed by the English it writes. */
const i18n = defineMessages("status-mark", {
  de: {
    "Not started": "Nicht gestartet",
    "In progress": "Läuft",
    "Done": "Fertig",
    "Failed": "Fehlgeschlagen",
    "Queued": "In der Warteschlange",
    "Starting": "Startet",
    "Healthy": "Fehlerfrei",
    "Passed": "Bestanden",
    "Unhealthy": "Fehlerhaft",
    "Restarting": "Wird neu gestartet",
    "Paused": "Pausiert",
    "Stopping": "Wird gestoppt",
    "Stopped": "Gestoppt",
    "Skipped": "Übersprungen",
    "Canceled": "Abgebrochen",
    "Asleep": "Schläft",
    "Suspended": "Gesperrt",
    "Missing": "Fehlt",
  },
});

/**
 * Every status a mark can show. The first four are the general run states. The rest name what a container, a job, a
 * replica, a ticket or a sandbox stage can be in, and each draws with the same pen.
 */
export type MarkStatus =
  | "idle"
  | "running"
  | "success"
  | "error"
  | "queued"
  | "starting"
  | "healthy"
  | "passed"
  | "unhealthy"
  | "restarting"
  | "paused"
  | "stopping"
  | "stopped"
  | "failed"
  | "skipped"
  | "canceled"
  | "asleep"
  | "suspended"
  | "missing";

export const MARK_STATUSES: readonly MarkStatus[] = [
  "idle",
  "running",
  "success",
  "error",
  "queued",
  "starting",
  "healthy",
  "passed",
  "unhealthy",
  "restarting",
  "paused",
  "stopping",
  "stopped",
  "failed",
  "skipped",
  "canceled",
  "asleep",
  "suspended",
  "missing",
];

/** The statuses in which the system is at work: the ring breathes, or fills with `progress`. */
const WORKING: ReadonlySet<MarkStatus> = new Set(["running", "starting", "restarting", "stopping"]);
export const isWorking = (s: MarkStatus) => WORKING.has(s);

/** The four first statuses each newer one draws as, where it shares their drawing. */
const AS: Partial<Record<MarkStatus, "idle" | "running" | "success" | "error">> = {
  starting: "running",
  restarting: "running",
  stopping: "running",
  passed: "success",
  failed: "error",
};

/**
 * The drawing, in a 24-unit box centred on the origin: a hairline ring, a mote, and the things the mote can become.
 * Every status keeps the ring; only what is inside it changes.
 */
export const MARK = {
  ring: 9,
  mote: 1.7,
  /** The check, written from the start of its short stroke. */
  check: [
    [-3.9, 0.3],
    [-1.2, 3],
    [4.1, -2.8],
  ],
  /** The fault line: a short stem, with the mote come to rest under it. */
  stem: [
    [0, -4.8],
    [0, 1],
  ],
  dot: [0, 4.4],
  /** The share of the ring that parts at the top when a run fails. */
  gap: 0.14,
  /** The line weight, so the mote can shrink to exactly the pen's tip. */
  line: 1.5,
} as const;

/** The further strokes, each written by its dash: two bars, a cross, a dash, a slash and a small hollow ring. */
const PATHS = {
  bars: "M-2.6 -3.8V3.8M2.6 -3.8V3.8",
  cross: "M-3.2 -3.2L3.2 3.2M3.2 -3.2L-3.2 3.2",
  dash: "M-3.8 0H3.8",
  slash: "M-3.6 3.6L3.6 -3.6",
  hollow: "M0 -3.2A3.2 3.2 0 1 1 0 3.2A3.2 3.2 0 1 1 0 -3.2",
} as const;
type Stroke = keyof typeof PATHS;

/** One breath of a running mark, in ms, and how far the ring gathers in on the way. */
export const RUN_BREATH_MS = 2400;
export const RUN_GATHER = 0.62;

/** The mote's size, as a share of its own, when it is the whole dot of a healthy or unhealthy service. */
const DOT = 4 / MARK.mote;

/**
 * Where the mote rests in each status, and at what share of its size. It is never swapped for another shape: it
 * appears when work starts, becomes the pen's tip at the start of the check, drops to sit under the fault line, or
 * grows into the dot of a service that is up.
 */
export function moteRest(status: MarkStatus): { x: number; y: number; scale: number } {
  switch (AS[status] ?? status) {
    case "running":
      return { x: 0, y: 0, scale: 1 };
    case "success":
      return { x: MARK.check[0][0], y: MARK.check[0][1], scale: MARK.line / 2 / MARK.mote };
    case "error":
      return { x: MARK.dot[0], y: MARK.dot[1], scale: 1.3 / MARK.mote };
    case "healthy":
    case "unhealthy":
      return { x: 0, y: 0, scale: DOT };
    default:
      return { x: 0, y: 0, scale: 0 };
  }
}

/** How far each stroke is undrawn, 0 to 1, in a status: the check and the stem are written only for their own result. */
export function strokeRest(status: MarkStatus): { check: number; stem: number; ringGap: number } {
  const s = AS[status] ?? status;
  return { check: s === "success" ? 0 : 1, stem: s === "error" ? 0 : 1, ringGap: s === "error" || s === "unhealthy" ? MARK.gap : 0 };
}

/** Which further stroke a status writes, and which filled shape it grows: a square when stopped, a low half when asleep. */
export function glyphRest(status: MarkStatus): { stroke: Stroke | null; shape: "square" | "half" | null } {
  switch (status) {
    case "paused":
      return { stroke: "bars", shape: null };
    case "canceled":
      return { stroke: "cross", shape: null };
    case "skipped":
      return { stroke: "dash", shape: null };
    case "suspended":
      return { stroke: "slash", shape: null };
    case "queued":
      return { stroke: "hollow", shape: null };
    case "stopped":
      return { stroke: null, shape: "square" };
    case "asleep":
      return { stroke: null, shape: "half" };
    default:
      return { stroke: null, shape: null };
  }
}

const line = (points: readonly (readonly number[])[]) => points.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join("");

const markVariants = cva("inline-flex items-center gap-2 align-middle", {
  variants: {
    // The size has its own variable name: `--mark` is the theme's lavender, which the running mark is drawn in.
    size: { sm: "gap-1.5 [--status-mark-size:1rem] text-ui", default: "[--status-mark-size:1.25rem] text-ui", lg: "[--status-mark-size:1.5rem] text-body" },
    // A chip: the status's tint and line round the mark and its words (look.md K3).
    variant: {
      mark: "",
      // Its tint and line are drawn by the skin inside it, which fits the current words (see CHIP_SKIN).
      chip: "relative isolate h-6 gap-1.5 px-2 [--chip-tint:color-mix(in_oklab,var(--status-tone)_10%,var(--card))] text-meta font-medium whitespace-nowrap text-foreground [--status-mark-size:0.875rem]",
    },
  },
  defaultVariants: { size: "default", variant: "mark" },
});

/**
 * The mark carries the status colour; the words stay in the ink (look.md K3). Running is the current step, so it
 * takes the lavender touch. The system at work (starting, restarting, stopping) takes the teal one. Statuses at rest
 * stay muted.
 */
const TONE: Record<MarkStatus, string> = {
  idle: "text-muted-foreground",
  running: "text-mark",
  success: "text-success-text",
  error: "text-destructive-text",
  queued: "text-muted-foreground",
  starting: "text-signal",
  healthy: "text-success-text",
  passed: "text-success-text",
  unhealthy: "text-warning-text",
  restarting: "text-signal",
  paused: "text-muted-foreground",
  stopping: "text-signal",
  stopped: "text-muted-foreground",
  failed: "text-destructive-text",
  skipped: "text-muted-foreground",
  canceled: "text-muted-foreground",
  asleep: "text-muted-foreground",
  suspended: "text-foreground",
  missing: "text-muted-foreground",
};

/**
 * A chip's capsule: its line, with its tint 1px inside it. The chip keeps the widest word's width so nothing beside
 * it moves; the capsule is cut back from the words' end to the current word, so it always fits its word,
 * and glides to a new word's width on a clip, never a resize.
 */
const CHIP_SKIN = cn(
  "pointer-events-none absolute -z-10 rounded-full [clip-path:inset(0_var(--chip-trim-r,0px)_0_var(--chip-trim-l,0px)_round_9999px)]",
  "transition-[clip-path,background-color] duration-(--etro-dur-moderate) ease-out reduced:transition-none data-[still]:transition-none",
);

/** The colour behind a chip's tint and line. */
const CHIP_TONE: Record<MarkStatus, string> = {
  idle: "var(--muted-foreground)",
  running: "var(--mark)",
  success: "var(--success)",
  error: "var(--destructive)",
  queued: "var(--muted-foreground)",
  starting: "var(--signal)",
  healthy: "var(--success)",
  passed: "var(--success)",
  unhealthy: "var(--warning)",
  restarting: "var(--signal)",
  paused: "var(--muted-foreground)",
  stopping: "var(--signal)",
  stopped: "var(--muted-foreground)",
  failed: "var(--destructive)",
  skipped: "var(--muted-foreground)",
  canceled: "var(--muted-foreground)",
  asleep: "var(--muted-foreground)",
  suspended: "var(--foreground)",
  missing: "var(--muted-foreground)",
};

export const STATUS_LABELS: Record<MarkStatus, string> = {
  idle: msg("Not started"),
  running: msg("In progress"),
  success: msg("Done"),
  error: msg("Failed"),
  queued: msg("Queued"),
  starting: msg("Starting"),
  healthy: msg("Healthy"),
  passed: msg("Passed"),
  unhealthy: msg("Unhealthy"),
  restarting: msg("Restarting"),
  paused: msg("Paused"),
  stopping: msg("Stopping"),
  stopped: msg("Stopped"),
  failed: msg("Failed"),
  skipped: msg("Skipped"),
  canceled: msg("Canceled"),
  asleep: msg("Asleep"),
  suspended: msg("Suspended"),
  missing: msg("Missing"),
};

/** Statuses whose ring sits back at less than full ink: nothing has happened yet, or nothing will. */
const FAINT: ReadonlySet<MarkStatus> = new Set(["idle", "queued", "skipped", "asleep"]);

export type StatusMarkProps = Omit<React.ComponentProps<"span">, "children"> &
  VariantProps<typeof markVariants> & {
    status: MarkStatus;
    /** Words for each status, such as { running: "Deploying", success: "Deployed" }. */
    labels?: Partial<Record<MarkStatus, string>>;
    /** Shows the label beside the mark. When false it is still read by screen readers. A chip always shows it. */
    showLabel?: boolean;
    /** What the status belongs to, such as "Build". Spoken before the label so an announcement has context. */
    name?: string;
    /**
     * A Sleight's value, 0 to 1. While the status is at work, the ring fills with it from the top instead of
     * breathing, so the wait reads as the work getting done, and it closes into the result when the work does.
     */
    progress?: MotionValue<number>;
    /** The statuses a chip can show, so it is as wide as the widest from the start. By default the ones in `labels`. */
    statuses?: readonly MarkStatus[];
  };

/**
 * A mark for every run state, drawn as a ring round a mote. While work runs the ring breathes round the mote, or fills
 * with the work's own progress. When it ends the ring comes to rest and the mote becomes the result: the tip of the pen
 * that writes a check inside the ring, or the point under a short fault line, with the ring parted above it. Other
 * statuses write their own stroke with the same pen: two bars, a cross, a dash, a slash, a square or a low half. Nothing
 * spins and nothing is swapped. A mark that mounts finished is drawn finished. Each change of status is announced once.
 * As a chip it sits in its status's tint with a line, and its words roll in place. The chip keeps room for its widest
 * word, so nothing beside it moves, while its capsule fits the word it shows.
 */
function StatusMark({ className, size, variant, status, labels, showLabel = false, name, progress, statuses, style, ...props }: StatusMarkProps) {
  const t = useEtroMessages(i18n);
  const reduced = useParadigm() === "reduced";
  const svg = React.useRef<SVGSVGElement>(null);
  const ring = React.useRef<SVGCircleElement>(null);
  const breath = React.useRef<Animation | null>(null);
  const visible = usePageVisibility();
  const [inView, setInView] = React.useState(true);
  const working = WORKING.has(status);
  const filling = working && !!progress;
  const breathing = working && !filling;

  // The breath of a working mark, on the compositor. When the work ends the ring is left where the breath had it,
  // and its own transition carries it to rest from there, so the result never starts with a jump.
  React.useEffect(() => {
    const el = ring.current;
    if (!el || !breathing || reduced || typeof el.animate !== "function") return;
    const a = el.animate(
      [
        { scale: 1, opacity: 1 },
        { scale: RUN_GATHER, opacity: 0.55, offset: 0.55 },
        { scale: 1, opacity: 1 },
      ],
      { duration: RUN_BREATH_MS, iterations: Infinity, easing: "cubic-bezier(0.45, 0, 0.55, 1)" },
    );
    breath.current = a;
    return () => {
      breath.current = null;
      try {
        a.commitStyles();
      } catch {
        // The ring is no longer rendered; there is nothing to hand over.
      }
      // Cancelling rejects the animation's `finished` promise, which is expected here and not an error.
      a.finished.catch(() => {});
      a.cancel();
      requestAnimationFrame(() => {
        el.style.scale = "";
        el.style.opacity = "";
      });
    };
  }, [breathing, reduced]);

  React.useEffect(() => {
    const el = svg.current;
    if (!el || !breathing || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true));
    io.observe(el);
    return () => io.disconnect();
  }, [breathing]);

  React.useEffect(() => {
    const a = breath.current;
    if (!a) return;
    if (visible && inView) a.play();
    else a.pause();
  }, [visible, inView, breathing, reduced]);

  const wordOf = (s: MarkStatus) => labels?.[s] ?? t(STATUS_LABELS[s]);
  const label = wordOf(status);
  const chip = variant === "chip";
  const { trim, rtl, still, cellRef, wordRef } = useChipTrim(chip, label);
  const mote = moteRest(status);
  const stroke = strokeRest(status);
  const glyph = glyphRest(status);
  // One spring for the whole change: the ring settling, the mote travelling and the stroke being written.
  const move = "duration-(--etro-dur-present) ease-present reduced:transition-none";
  const draw = cn("[stroke-dasharray:1] transition-[stroke-dashoffset,opacity]", move);
  const ringOpacity = filling ? "opacity-25" : FAINT.has(status) ? "opacity-45" : undefined;

  return (
    <span
      role="status"
      data-slot="status-mark"
      data-status={status}
      data-variant={chip ? "chip" : undefined}
      className={cn(markVariants({ size, variant }), className)}
      style={chip ? ({ "--status-tone": CHIP_TONE[status], [rtl ? "--chip-trim-l" : "--chip-trim-r"]: `${trim}px`, ...style } as React.CSSProperties) : style}
      {...props}
    >
      {chip ? (
        <span
          aria-hidden="true"
          data-slot="status-mark-chip"
          data-still={still || undefined}
          className={cn(CHIP_SKIN, "inset-0 bg-[color-mix(in_oklab,var(--status-tone)_32%,var(--chip-tint))] hc:bg-(--status-tone)")}
        >
          <span data-still={still || undefined} className={cn(CHIP_SKIN, "inset-px bg-(--chip-tint)")} />
        </span>
      ) : null}
      <svg
        ref={svg}
        aria-hidden="true"
        // The breath lasts as long as the work does. It is a held working state, not a motion that has to settle.
        aria-busy={working || undefined}
        viewBox="-12 -12 24 24"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        data-slot="status-mark-glyph"
        className={cn("size-(--status-mark-size) shrink-0 overflow-visible transition-colors duration-(--etro-dur-moderate) ease-out", TONE[status])}
      >
        {/* The ring starts just before twelve o'clock, so the part it loses on a failure opens at the top. */}
        <circle
          ref={ring}
          data-slot="status-mark-ring"
          r={MARK.ring}
          pathLength={1}
          stroke="currentColor"
          strokeWidth={MARK.line}
          transform={`rotate(${-90 - (MARK.gap / 2) * 360})`}
          strokeDasharray={status === "missing" ? "0.06 0.0525" : "1 1"}
          style={{ strokeDashoffset: -stroke.ringGap }}
          className={cn("transition-[stroke-dashoffset,scale,opacity]", move, ringOpacity)}
        />
        {filling ? <Fill progress={progress!} /> : null}
        <path
          data-slot="status-mark-check"
          d={line(MARK.check)}
          pathLength={1}
          stroke="currentColor"
          strokeWidth={MARK.line}
          style={{ strokeDashoffset: stroke.check }}
          className={cn(draw, stroke.check !== 0 && "opacity-0")}
        />
        <path
          data-slot="status-mark-stem"
          d={line(MARK.stem)}
          pathLength={1}
          stroke="currentColor"
          strokeWidth={MARK.line}
          style={{ strokeDashoffset: stroke.stem }}
          className={cn(draw, stroke.stem !== 0 && "opacity-0")}
        />
        {(Object.keys(PATHS) as Stroke[]).map((k) => (
          <path
            key={k}
            data-slot={`status-mark-${k}`}
            d={PATHS[k]}
            pathLength={1}
            stroke="currentColor"
            strokeWidth={MARK.line}
            style={{ strokeDashoffset: glyph.stroke === k ? 0 : 1 }}
            className={cn(draw, glyph.stroke !== k && "opacity-0")}
          />
        ))}
        <rect
          data-slot="status-mark-square"
          x={-3.5}
          y={-3.5}
          width={7}
          height={7}
          rx={1.5}
          fill="currentColor"
          style={{ scale: glyph.shape === "square" ? 1 : 0 }}
          className={cn("origin-center [transform-box:fill-box] transition-[scale]", move)}
        />
        <path
          data-slot="status-mark-half"
          d="M-4.2 0.4A4.2 4.2 0 0 0 4.2 0.4Z"
          fill="currentColor"
          style={{ scale: glyph.shape === "half" ? 1 : 0 }}
          className={cn("origin-top [transform-box:fill-box] transition-[scale]", move)}
        />
        <circle
          data-slot="status-mark-mote"
          r={MARK.mote}
          fill="currentColor"
          style={{ translate: `${mote.x}px ${mote.y}px`, scale: mote.scale }}
          className={cn("transition-[translate,scale]", move)}
        />
      </svg>
      {chip ? (
        <>
          <span className="sr-only">
            {name ? `${name}: ` : null}
            {label}
          </span>
          {/* Every word the chip can show sits in one cell, so the chip keeps one width while its words roll; the skin
              is cut back to the word shown. */}
          <span ref={cellRef} aria-hidden="true" data-slot="status-mark-label" className="inline-grid justify-items-start">
            {[...new Set([label, ...(statuses ?? (Object.keys(labels ?? {}) as MarkStatus[])).map(wordOf)])].map((w) => (
              <span key={w} ref={w === label ? wordRef : undefined} className="invisible col-start-1 row-start-1">
                {w}
              </span>
            ))}
            <Roll k={label} nowrap className="col-start-1 row-start-1">
              {label}
            </Roll>
          </span>
        </>
      ) : (
        <span data-slot="status-mark-label" className={cn(status === "idle" ? "text-muted-foreground" : "text-foreground", !showLabel && "sr-only")}>
          {name ? <span className="sr-only">{name}: </span> : null}
          {label}
        </span>
      )}
    </span>
  );
}

/**
 * How far a chip's capsule is cut back from its reserved width: the widest word's width less the current word's.
 * The first measure is drawn as it is; later ones glide. Measured again when a font arrives or the words change.
 */
function useChipTrim(chip: boolean, label: string) {
  const cell = React.useRef<HTMLSpanElement | null>(null);
  const word = React.useRef<HTMLSpanElement | null>(null);
  const [trim, setTrim] = React.useState(0);
  const [rtl, setRtl] = React.useState(false);
  const [still, setStill] = React.useState(true);
  const measure = React.useCallback(() => {
    const c = cell.current;
    const w = word.current;
    if (!c || !w) return;
    setTrim(Math.max(0, Math.round(c.getBoundingClientRect().width - w.getBoundingClientRect().width)));
    setRtl(getComputedStyle(c).direction === "rtl");
  }, []);
  React.useLayoutEffect(() => {
    if (chip) measure();
  }, [chip, label, measure]);
  React.useEffect(() => {
    const c = cell.current;
    if (!chip || !c) return;
    // Glide only once the first measure has been drawn, so a chip never animates in from its reserved width.
    const frame = requestAnimationFrame(() => setStill(false));
    if (typeof ResizeObserver === "undefined") return () => cancelAnimationFrame(frame);
    const ro = new ResizeObserver(() => measure());
    ro.observe(c);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [chip, measure]);
  return { trim, rtl, still, cellRef: cell, wordRef: word };
}

/** The ring as a Sleight: an arc that fills from the top with the work's value. */
function Fill({ progress }: { progress: MotionValue<number> }) {
  const dash = useTransform(progress, (v) => `${Math.max(0.001, Math.min(1, v)).toFixed(4)} 1`);
  return (
    <motion.circle
      data-slot="status-mark-fill"
      r={MARK.ring}
      pathLength={1}
      stroke="currentColor"
      strokeWidth={MARK.line}
      transform="rotate(-90)"
      style={{ strokeDasharray: dash }}
    />
  );
}

export { StatusMark };
