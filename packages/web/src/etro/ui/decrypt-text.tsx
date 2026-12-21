"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { animate, motionValue, useMotionValue } from "motion/react";
import type { Sleight } from "@/etro/hooks/use-sleight";
import { CIPHER_TICK, MASK, scramble, type Cipher } from "@/etro/lib/cipher";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** decrypt-text's words in German, keyed by the English it writes. */
const i18n = defineMessages("decrypt-text", {
  de: {
    "Revealing": "Wird aufgedeckt",
    "Could not reveal": "Konnte nicht aufgedeckt werden",
    "Hidden": "Verborgen",
  },
});

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** A stand-in character for a place whose real character has not arrived: letters and digits, mixed. */
const unknown = (i: number) => "aA0a0Aa"[i % 7]!;
/** A secret resolving out of its scramble, per character, in ms. */
const RESOLVE_MS = 26;
const IDLE_VALUE = motionValue(0);

export type DecryptTextProps = Omit<React.ComponentProps<"span">, "children"> & {
  /** The text to resolve, or null while it has not arrived. Keep passing it until `onSettle(false)`. */
  value: string | null;
  revealed: boolean;
  /** Leading text that stays readable while the rest is hidden, such as a key's prefix. */
  prefix?: string;
  /** How many characters are hidden after the prefix, for the mask to show while there is no value to measure. */
  length?: number;
  /**
   * The Sleight of the work that fetches the value. While it works the hidden characters churn as far as the wait has
   * got; they resolve the moment it is done. If it fails, the churn drains back to dots.
   */
  sleight?: Pick<Sleight, "status" | "value">;
  /** How many characters churn ahead of the ones already resolved. */
  band?: number;
  /** Called when the text has resolved, and when it has gone back under. */
  onSettle?: (revealed: boolean) => void;
};

/**
 * Text that resolves out of a scramble, for a secret. Hidden, it is a prefix and a row of dots. Two fronts travel along
 * it: behind the first the characters are the real ones, between the two a band churns letters for letters and digits
 * for digits, and ahead of the second the dots wait. A hairline marks the front that moves. A second press mid-way
 * turns it round from wherever the fronts are. Nothing readable is shown that did not arrive.
 */
function DecryptText({ value, revealed, prefix = "", length = 24, sleight, band = 6, onSettle, className, ...props }: DecryptTextProps) {
  const t = useEtroMessages(i18n);
  const still = useParadigm() === "reduced";
  const status = sleight?.status ?? "idle";
  const wait = sleight?.value ?? IDLE_VALUE;
  const floor = prefix.length;
  const len = value === null ? floor + length : value.length;
  const open = revealed && value !== null && status !== "working" && status !== "failed";
  const waiting = revealed && status === "working";
  const lock = useMotionValue(open ? len : floor);
  const host = React.useRef<HTMLSpanElement>(null);
  const clear = React.useRef<HTMLSpanElement>(null);
  const flux = React.useRef<HTMLSpanElement>(null);
  const mask = React.useRef<HTMLSpanElement>(null);
  // React writes these once. After that they belong to paint, which runs on every frame a front moves.
  const [initial] = React.useState(() => ({ clear: open ? (value ?? "") : prefix, mask: MASK.repeat(open ? 0 : Math.max(0, len - floor)) }));
  const settle = React.useRef(onSettle);
  settle.current = onSettle;

  const charAt = (i: number) => (value !== null ? value[i]! : i < floor ? prefix[i]! : unknown(i));
  const paint = () => {
    const el = host.current;
    const locked = clamp(Math.floor(lock.get() + 1e-6), 0, len);
    const resolving = el?.hasAttribute("data-moving") ?? false;
    // The churn reaches as far as the wait has got, and always a band ahead of what is resolving.
    const waited = floor + wait.get() * (len - floor);
    const end = clamp(Math.round(Math.max(resolving ? locked + band : locked, status === "idle" || !revealed || still ? 0 : waited)), locked, len);
    const tick = Math.floor(performance.now() / CIPHER_TICK);
    let churn = "";
    for (let i = locked; i < end; i++) churn += scramble(charAt(i), i, tick);
    if (clear.current) clear.current.textContent = (value ?? prefix).slice(0, locked);
    if (flux.current) flux.current.textContent = churn;
    if (mask.current) mask.current.textContent = MASK.repeat(Math.max(0, len - end));
  };
  const painter = React.useRef(paint);
  painter.current = paint;

  // The wait: the churn follows the Sleight's value, and drains with it if the work fails.
  React.useLayoutEffect(() => {
    host.current?.toggleAttribute("data-churning", waiting && !still);
    painter.current();
    return wait.on("change", () => painter.current());
  }, [wait, waiting, still]);

  // The resolve: the lock front runs out to the end, or back to the prefix.
  React.useLayoutEffect(() => {
    const el = host.current;
    const to = open ? len : floor;
    if (Math.abs(lock.get() - to) < 0.001) {
      painter.current();
      return;
    }
    if (still) {
      lock.set(to);
      el?.removeAttribute("data-moving");
      painter.current();
      settle.current?.(open);
      return;
    }
    el?.setAttribute("data-moving", "");
    const reach = Math.abs(to - lock.get());
    // After a wait the result is not held back: it locks in within the flourish. With no wait, it resolves at its own pace.
    const ms = !open ? clamp(reach * 9, 140, 260) : status === "done" ? 260 : clamp(reach * RESOLVE_MS, 320, 900);
    const off = lock.on("change", () => painter.current());
    const run = animate(lock, to, {
      duration: ms / 1000,
      ease: open ? [0.3, 0, 0.3, 1] : [0.3, 0, 0.8, 0.15],
      onComplete: () => {
        el?.removeAttribute("data-moving");
        painter.current();
        settle.current?.(open);
      },
    });
    return () => {
      run.stop();
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, len, floor, still, lock]);

  const said = open ? value : waiting ? t("Revealing") : revealed && status === "failed" ? t("Could not reveal") : t("Hidden");
  const front = "relative inline-block h-[1em] w-0 align-[-0.12em] before:absolute before:-inset-y-0.5 before:-left-px before:w-px before:opacity-0 before:transition-opacity before:duration-(--etro-dur-exit) before:ease-in";
  return (
    <span
      ref={host}
      data-slot="decrypt-text"
      data-revealed={open ? "" : undefined}
      aria-busy={waiting || undefined}
      className={cn("group/dec block font-mono [font-variant-ligatures:none] break-all whitespace-pre-wrap [contain:layout_style]", className)}
      {...props}
    >
      <span aria-hidden="true">
        <span ref={clear} className="text-foreground">
          {initial.clear}
        </span>
        <i className={cn(front, "before:bg-mark group-data-[moving]/dec:before:opacity-100 group-data-[moving]/dec:before:transition-none")} />
        <span ref={flux} className="text-muted-foreground" />
        <i className={cn(front, "before:bg-signal group-data-[churning]/dec:group-not-data-[moving]/dec:before:opacity-100 group-data-[churning]/dec:before:transition-none")} />
        <span ref={mask} className="text-muted-foreground">
          {initial.mask}
        </span>
      </span>
      <span className="sr-only">{said}</span>
    </span>
  );
}

/**
 * Draws the cells of a `useCipher` change: masked and scrambling cells in the quiet ink, and a lavender caret on the
 * leading cell, on the side the front travels toward. Hidden from assistive technology; say the value beside it.
 */
function CipherText({ cipher, from = "start", className, ...props }: Omit<React.ComponentProps<"span">, "children"> & { cipher: Cipher; from?: "start" | "end" }) {
  return (
    <span aria-hidden="true" data-slot="cipher-text" data-busy={cipher.busy ? "" : undefined} className={cn("font-mono [font-variant-ligatures:none] break-all", className)} {...props}>
      {cipher.cells.map((ch, i) => (
        <span
          key={i}
          className={cn(
            (ch === MASK || cipher.spinning[i]) && "text-muted-foreground",
            cipher.head === i && "relative after:absolute after:inset-y-0 after:w-px after:bg-mark",
            cipher.head === i && (from === "start" ? "after:right-0" : "after:left-0"),
          )}
        >
          {ch}
        </span>
      ))}
    </span>
  );
}

export { CipherText, DecryptText };
