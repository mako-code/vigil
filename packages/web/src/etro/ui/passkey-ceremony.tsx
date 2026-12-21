"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion, useTransform, type MotionValue } from "motion/react";
import { KeyRoundIcon } from "@/etro/ui/icons-security";
import { useSleight } from "@/etro/hooks/use-sleight";
import { useCipher } from "@/etro/lib/cipher";
import type { WorkContext } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { Button } from "@/etro/ui/button";
import { CipherText } from "@/etro/ui/decrypt-text";
import { DrawnAlert, DrawnCheck, IconSwap, Roll, Spinner } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** passkey-ceremony's words in German, keyed by the English it writes. */
const i18n = defineMessages("passkey-ceremony", {
  de: {
    "No passkey was created.": "Es wurde kein Passkey erstellt.",
    "The passkey prompt was closed.": "Die Passkey-Abfrage wurde geschlossen.",
    "Passkey saved.": "Passkey gespeichert.",
    "Signed in with your passkey.": "Mit Ihrem Passkey angemeldet.",
    "Create a passkey for this device.": "Erstellen Sie einen Passkey für dieses Gerät.",
    "Use the passkey on this device.": "Verwenden Sie den Passkey auf diesem Gerät.",
    "This device": "Dieses Gerät",
    "Try again": "Erneut versuchen",
    "Create passkey": "Passkey erstellen",
    "Use passkey": "Passkey verwenden",
    "Use another way": "Anderen Weg verwenden",
  },
});

/** The ceremony's milestones, reported by the work as they really happen. */
export type CeremonyPhase = "idle" | "challenge" | "verify" | "check" | "done" | "failed";

/** What the work may tell the ceremony beside a milestone: the server's challenge, so its first letters can show. */
export type CeremonyDetail = { challenge?: string };

/**
 * The work a ceremony runs: call `phase("verify")` once the challenge is with the authenticator and `phase("check")`
 * once it has signed. Pass the server's challenge as `phase("verify", { challenge })` to show its first letters.
 */
export type CeremonyWork = (ctx: WorkContext & { phase: (p: "verify" | "check", detail?: CeremonyDetail) => void }) => Promise<void>;

/** Concentric ridges of the fingerprint, outermost first. Each draws on in turn while the device waits. */
export const RIDGES = [
  "M5.2 9.2A7.6 7.6 0 0 1 18.8 9.2",
  "M3.6 13.4a8.6 8.6 0 0 1 .5-3.2",
  "M20 10.3a8.6 8.6 0 0 1 .5 3.1",
  "M7 18.6a7.3 7.3 0 0 1-1.4-5.2 6.4 6.4 0 0 1 12.8 0c0 1.7-.2 3.3-.7 4.9",
  "M9.6 20.6a9.6 9.6 0 0 1-1.7-7.2 4.1 4.1 0 0 1 8.2 0c0 2.6-.5 4.9-1.6 7",
  "M12 13.4c0 3-.6 5.5-1.8 7.6",
  "M12 13.4c0 2.4.4 4.4 1.2 6.1",
] as const;

/**
 * Where the packet stands on the line for a performance value: out to the device in the first quarter, held there while
 * the device waits, and back to the site in the last quarter.
 */
export function packetAt(v: number): number {
  return v < 0.25 ? v / 0.25 : v < 0.75 ? 1 : Math.max(0, 1 - (v - 0.75) / 0.25);
}

/** How much of ridge `i` of `n` is drawn at a performance value: they draw in turn between the challenge and the signature. */
export function ridgeDrawn(v: number, i: number, n: number = RIDGES.length): number {
  const p = Math.min(1, Math.max(0, (v - 0.25) / 0.5));
  const start = (i / n) * 0.62;
  return Math.min(1, Math.max(0, (p - start) / 0.38));
}

const STEPS = {
  "sign-in": ["Challenge sent to this device", "Confirm with your fingerprint, face or security key", "Signature checked"],
  register: ["A new passkey is requested", "Create it with your fingerprint, face or security key", "Passkey saved to your account"],
} as const;

/** The first letters of the server's challenge, as the step shows them. */
export const challengeShown = (challenge: string) => `${challenge.slice(0, 6)}…`;

export type PasskeyCeremonyProps = Omit<React.ComponentProps<"div">, "children"> & {
  mode?: "sign-in" | "register";
  /** Where the passkey is used, shown at the start of the line. */
  site?: string;
  /** Runs the ceremony. Report each milestone with `phase`, so each part of the drawing waits for its own. */
  run: CeremonyWork;
  onDone?: () => void;
  /** Starts at once, as when the sign-in page offers the passkey itself. */
  autoStart?: boolean;
  /** Offered after a failure, to leave the ceremony for another way in. */
  onOtherWay?: () => void;
};

/**
 * The passkey ceremony, drawn. A teal packet carries the challenge from the site to the device; the fingerprint's
 * ridges draw in, outermost first, while the device waits for you; the packet carries the signature back and the
 * site's tile seals. Each part waits for its own milestone, so the ridges never finish before the authenticator
 * answers. Cancelled, the ridges unwind and Try again is offered.
 */
function PasskeyCeremony({ mode = "sign-in", site = "Etro", run, onDone, autoStart, onOtherWay, className, ...props }: PasskeyCeremonyProps) {
  const t = useEtroMessages(i18n);
  const [phase, setPhase] = React.useState<CeremonyPhase>("idle");
  const [challenge, setChallenge] = React.useState("");
  const show = useSleight({ pace: 1400, ceiling: 0.9, lead: 0.18, failure: "unwind", finish: 280 }, { name: "passkey-ceremony" });

  const start = async () => {
    // Only the server's own challenge is shown, once the work reports it.
    setChallenge("");
    setPhase("challenge");
    const r = await show.run((ctx) => {
      // Until the challenge is with the device the packet may only lead a little, so it never arrives early.
      ctx.report(0);
      return run({
        ...ctx,
        phase: (p, detail) => {
          if (detail?.challenge) setChallenge(challengeShown(detail.challenge));
          setPhase(p);
          ctx.report(p === "verify" ? 0.25 : 0.75);
        },
      });
    });
    if (r.ok) {
      setPhase("done");
      onDone?.();
    } else if (!r.superseded) setPhase("failed");
  };

  const started = React.useRef(false);
  React.useEffect(() => {
    if (autoStart && !started.current) {
      started.current = true;
      void start();
    }
    // Runs once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  const failed = phase === "failed";
  const done = phase === "done";
  const working = show.status === "working";
  const steps: readonly string[] = STEPS[mode];
  const at = phase === "challenge" ? 0 : phase === "verify" ? 1 : phase === "check" ? 2 : done ? 3 : -1;
  const words = failed
    ? mode === "register"
      ? t("No passkey was created.")
      : t("The passkey prompt was closed.")
    : done
      ? mode === "register"
        ? t("Passkey saved.")
        : t("Signed in with your passkey.")
      : at >= 0
        ? steps[at]!
        : mode === "register"
          ? t("Create a passkey for this device.")
          : t("Use the passkey on this device.");
  const cipher = useCipher(challenge, { pool: "key", stagger: 22, spin: 200 });

  return (
    <div data-slot="passkey-ceremony" data-phase={phase} aria-busy={working || undefined} className={cn("grid gap-4", className)} {...props}>
      <div aria-hidden="true" data-slot="passkey-ceremony-stage" className="flex items-center gap-3">
        <div data-seal={done ? "done" : undefined} className="etro-host relative grid shrink-0 justify-items-center gap-1 rounded-lg border border-border bg-card px-3 py-2 [--etro-bw:1px] [--etro-r:8px]">
          <span className="etro-seal" />
          <span className="grid size-10 place-items-center rounded-md border border-border-strong font-mono text-ui font-medium">{site.slice(0, 2)}</span>
          <span className="max-w-20 truncate text-meta text-muted-foreground">{site}</span>
        </div>
        <Track value={show.value} live={working} />
        <div
          data-failed={failed || undefined}
          className={cn("relative grid shrink-0 justify-items-center gap-1 rounded-lg border bg-card px-3 py-2 transition-colors duration-(--etro-dur-fade)", failed ? "border-destructive" : "border-border")}
        >
          <Ridges value={show.value} />
          <span className="text-meta text-muted-foreground">{t("This device")}</span>
        </div>
      </div>

      <ol data-slot="passkey-ceremony-steps" className="grid gap-2">
        {steps.map((s, i) => {
          const state = failed && i === Math.max(0, at) ? "failed" : i < at || done ? "done" : i === at ? "active" : "todo";
          return (
            <li key={s} data-state={state} aria-current={state === "active" ? "step" : undefined} className="flex min-w-0 items-center gap-2">
              <IconSwap k={state} size={16} className={cn(state === "done" ? "text-success" : state === "failed" ? "text-destructive" : state === "active" ? "text-foreground" : "text-muted-foreground")}>
                {state === "done" ? (
                  <DrawnCheck className="size-4" />
                ) : state === "active" ? (
                  <Spinner className="size-4" />
                ) : state === "failed" ? (
                  <DrawnAlert className="size-4" />
                ) : (
                  <span className="size-1.5 rounded-full bg-border-strong" />
                )}
              </IconSwap>
              <span className={cn("min-w-0 flex-1 text-ui", state === "todo" ? "text-muted-foreground" : "text-foreground")}>{s}</span>
              {i === 0 && phase !== "idle" && challenge ? <CipherText cipher={cipher} className="shrink-0 text-meta text-muted-foreground" /> : null}
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-center gap-2">
        {phase === "idle" || failed ? (
          <Button variant={phase === "idle" ? "default" : "secondary"} onClick={() => void start()}>
            <KeyRoundIcon aria-hidden="true" />
            {failed ? t("Try again") : mode === "register" ? t("Create passkey") : t("Use passkey")}
          </Button>
        ) : null}
        {failed && onOtherWay ? (
          <Button variant="ghost" onClick={onOtherWay}>
            {t("Use another way")}
          </Button>
        ) : null}
        <span className={cn("min-w-0 flex-1 text-ui", failed ? "text-destructive-text" : "text-muted-foreground")}>
          <Roll k={phase === "idle" || failed || done ? words : "running"}>{phase === "idle" || failed || done ? words : ""}</Roll>
        </span>
      </div>
      <span role={failed ? "alert" : "status"} className="sr-only">
        {phase === "idle" ? "" : words}
      </span>
    </div>
  );
}

/** The line between the site and the device, and the packet that travels it, by transform alone. */
function Track({ value, live }: { value: MotionValue<number>; live: boolean }) {
  const x = useTransform(value, (v) => `${(packetAt(v) * 100).toFixed(2)}%`);
  const shown = useTransform(value, (v) => (live && v > 0.002 && (v < 0.25 || v >= 0.75) && v < 0.999 ? 1 : 0));
  return (
    <div className="relative h-2.5 min-w-8 flex-1">
      <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border-strong" />
      {/* The packet's box is the line less its own width, so a translate of 100% lands it at the far end. */}
      <motion.span className="absolute inset-y-0 start-0 end-2.5" style={{ x }}>
        <motion.span className="block size-2.5 rounded-full bg-signal" style={{ opacity: shown }} />
      </motion.span>
    </div>
  );
}

/** The fingerprint, its ridges drawn in by the value between the challenge and the signature. */
function Ridges({ value }: { value: MotionValue<number> }) {
  return (
    <svg viewBox="0 0 24 24" width={44} height={44} fill="none" stroke="currentColor" strokeLinecap="round" className="[stroke-width:var(--etro-icon-stroke,1.5)]" aria-hidden="true">
      {RIDGES.map((d, i) => (
        <g key={i}>
          <path d={d} className="text-border" />
          <Ridge d={d} value={value} i={i} />
        </g>
      ))}
    </svg>
  );
}

function Ridge({ d, value, i }: { d: string; value: MotionValue<number>; i: number }) {
  const offset = useTransform(value, (v) => 1 - ridgeDrawn(v, i));
  return <motion.path d={d} pathLength={1} strokeDasharray="1 1" className="text-foreground" style={{ strokeDashoffset: offset }} />;
}

export { PasskeyCeremony };
