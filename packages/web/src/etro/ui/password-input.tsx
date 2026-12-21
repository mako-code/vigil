"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Input as BaseInput } from "@base-ui/react/input";
import { motion, useTransform, type MotionValue } from "motion/react";
import { ArrowBigUpIcon } from "@/etro/ui/icons-direction";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useParadigm } from "@/etro/lib/motion";
import type { SleightStatus } from "@/etro/lib/sleight";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { controlSurface } from "@/etro/ui/input";
import { MorphIcon } from "@/etro/ui/morph-icon";
import { eye } from "@/etro/ui/icons-toggles";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** password-input's words in German, keyed by the English it writes. */
const i18n = defineMessages("password-input", {
  de: {
    "Password shown": "Passwort angezeigt",
    "Password hidden": "Passwort verborgen",
    "Caps Lock is on": "Feststelltaste ist aktiv",
    "Show password": "Passwort anzeigen",
  },
});

/** What a password field shows for a value: one mask glyph per character, or the characters themselves. */
export function displayText(value: string, visible: boolean) {
  return visible ? value : "•".repeat(Array.from(value).length);
}

/**
 * The clip-paths for a wipe whose edge stands `edge` px into the text. Revealing runs from the first character to
 * the last: the new rendering shows before the edge and the old one after it. Hiding runs back from the last.
 * `start` is where the text begins inside a box `width` px wide; `rtl` mirrors the inline axis.
 */
export function wipeClips(edge: number, { start, width, reveal, rtl }: { start: number; width: number; reveal: boolean; rtl: boolean }) {
  const at = Math.max(0, Math.min(width, start + edge));
  const before = rtl ? `inset(0 0 0 ${width - at}px)` : `inset(0 ${width - at}px 0 0)`;
  const after = rtl ? `inset(0 ${width - at}px 0 0)` : `inset(0 0 0 ${at}px)`;
  return reveal ? { next: before, previous: after } : { next: after, previous: before };
}

/** Symbols a character passes through while it decodes. */
export const DECODE_NOISE = "#%&*+=?@$<>/{}[]";

/** How long a decode takes for a password of `n` characters, in ms: longer for longer ones, never past 320ms. */
export function decodeSpan(n: number): number {
  return Math.min(320, 120 + n * 14);
}

/**
 * The text a decode shows at `k`, from 0 to 1. Each character turns at its own moment along the sweep, passing
 * through a symbol: left to right to reveal, from the right back to hide. `noise` picks the symbol.
 */
export function decodeFrame(value: string, k: number, reveal: boolean, noise: (i: number) => string = (i) => DECODE_NOISE[i % DECODE_NOISE.length]!): string {
  const chars = Array.from(value);
  const n = chars.length;
  return chars
    .map((ch, i) => {
      const at = reveal ? i / n : (n - 1 - i) / n;
      const local = (k - at * 0.7) / 0.3;
      if (local <= 0) return reveal ? "•" : ch;
      if (local >= 1) return reveal ? ch : "•";
      return noise(i);
    })
    .join("");
}

/** A Sleight that checks the password, such as a sign-in in flight: its value draws a teal line along the foot. */
export type PasswordCheck = { value: MotionValue<number>; status: SleightStatus };

export type PasswordInputProps = Omit<BaseInput.Props, "type" | "size"> & {
  visible?: boolean;
  defaultVisible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
  /** Announced when the password is shown and hidden. */
  messages?: { shown: string; hidden: string; capsLock: string };
  size?: "sm" | "default" | "lg";
  /** The Sleight checking this password. While it works a teal line runs along the foot; it seals green or runs back red. */
  sleight?: PasswordCheck;
};

const DEFAULT_MESSAGES = { shown: msg("Password shown"), hidden: msg("Password hidden"), capsLock: msg("Caps Lock is on") };

/**
 * A password input whose reveal decodes. Show turns each dot into a passing symbol and then its letter, left to right;
 * Hide folds the letters back into dots from the right, and the eye's slash draws on and off with it. The field's value
 * never changes and the decode is drawn over it, hidden from assistive technology. The change is announced once, a
 * hint appears while Caps Lock is on, and a Sleight checking the password runs a teal line along the field's foot.
 */
function PasswordInput({
  className,
  visible: visibleProp,
  defaultVisible = false,
  onVisibleChange,
  messages = DEFAULT_MESSAGES,
  size = "default",
  sleight,
  disabled,
  onKeyDown,
  onKeyUp,
  onBlur,
  ref,
  ...props
}: PasswordInputProps) {
  const t = useEtroMessages(i18n);
  const paradigm = useParadigm();
  const [visible, setVisible] = useControllableState({
    value: visibleProp,
    defaultValue: defaultVisible,
    onChange: onVisibleChange,
    name: "PasswordInput",
    prop: "visible",
  });
  const [announcement, setAnnouncement] = React.useState("");
  const [capsLock, setCapsLock] = React.useState(false);
  // While a decode runs the field holds plain text under the drawing, so its letters and the drawing line up.
  const [decoding, setDecoding] = React.useState(false);
  const input = React.useRef<HTMLInputElement | null>(null);
  const ghost = React.useRef<HTMLSpanElement | null>(null);
  const ghostText = React.useRef<HTMLSpanElement | null>(null);
  const run = React.useRef<{ frame: number; fades: Animation[] } | null>(null);

  const stop = () => {
    const r = run.current;
    run.current = null;
    if (!r) return;
    cancelAnimationFrame(r.frame);
    r.fades.forEach((a) => a.cancel());
  };

  const clear = () => {
    const el = input.current;
    const layer = ghost.current;
    const text = ghostText.current;
    if (el) {
      el.style.color = "";
      el.style.removeProperty("-webkit-text-fill-color");
      el.style.opacity = "";
    }
    if (layer) layer.style.opacity = "0";
    // Empty the layer once the decode is done, so no invisible copy of the password stays in the DOM.
    if (text) text.textContent = "";
    setDecoding(false);
  };

  /** Draws the decode over the field: dots turn through symbols into letters, or letters fold back into dots. */
  const decode = (wasVisible: boolean) => {
    const el = input.current;
    const layer = ghost.current;
    const text = ghostText.current;
    stop();
    if (!el || !layer || !text || !el.value) return;
    const value = el.value;
    const reveal = !wasVisible;
    text.style.translate = `${-el.scrollLeft}px 0`;
    layer.style.opacity = "1";

    if (paradigm === "reduced") {
      text.textContent = displayText(value, wasVisible);
      setDecoding(false);
      const fades = [
        layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 100, easing: "linear" }),
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, easing: "linear" }),
      ];
      fades[0]!.onfinish = clear;
      run.current = { frame: 0, fades };
      return;
    }

    setDecoding(true);
    el.style.color = "transparent";
    el.style.setProperty("-webkit-text-fill-color", "transparent");
    const span = decodeSpan(Array.from(value).length);
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / span);
      text.textContent = decodeFrame(value, k, reveal, () => DECODE_NOISE[Math.floor(Math.random() * DECODE_NOISE.length)]!);
      if (k < 1 && run.current) run.current.frame = requestAnimationFrame(step);
      else {
        run.current = null;
        clear();
      }
    };
    text.textContent = decodeFrame(value, 0, reveal);
    run.current = { frame: requestAnimationFrame(step), fades: [] };
  };

  React.useEffect(() => stop, []);

  const toggle = () => {
    const next = !visible;
    decode(visible);
    setVisible(next);
    setAnnouncement(next ? messages.shown : messages.hidden);
  };

  const readCaps = (event: React.KeyboardEvent) => {
    const on = event.getModifierState?.("CapsLock") ?? false;
    if (on !== capsLock) setCapsLock(on);
  };

  // Text starts where Input's does: 8, 10 or 12px in. The default's 10px is the wrapper's 2px plus the field's 8px.
  const text = cn("text-ui pointer-coarse:text-base", size === "lg" ? "ps-3" : "ps-2");
  const working = sleight?.status === "working";

  return (
    <div
      data-slot="password-input"
      data-visible={visible || undefined}
      data-check={sleight?.status && sleight.status !== "idle" ? sleight.status : undefined}
      aria-busy={working || undefined}
      className={cn(
        controlSurface,
        "relative flex w-full min-w-0 items-center gap-0.5 pe-0.5",
        size === "sm" && "min-h-7",
        size === "default" && "min-h-8 ps-0.5",
        size === "lg" && "min-h-9",
        className,
      )}
    >
      <span className="relative isolate flex min-w-0 flex-1 self-stretch">
        <BaseInput
          ref={mergeRefs(input, ref)}
          data-slot="password-input-control"
          type={visible || decoding ? "text" : "password"}
          autoComplete="current-password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={disabled}
          onKeyDown={(event) => {
            readCaps(event);
            onKeyDown?.(event);
          }}
          onKeyUp={(event) => {
            readCaps(event);
            onKeyUp?.(event);
          }}
          onBlur={(event) => {
            setCapsLock(false);
            onBlur?.(event);
          }}
          className={cn("min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground", text)}
          {...props}
        />
        <span
          ref={ghost}
          aria-hidden="true"
          data-slot="password-input-ghost"
          className={cn("pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre text-foreground tabular-nums opacity-0", text)}
        >
          <span ref={ghostText} />
        </span>
      </span>
      <span
        aria-hidden="true"
        title={messages.capsLock}
        className={cn(
          "inline-flex size-6 shrink-0 items-center justify-center text-warning-text",
          "transition-[opacity,scale] duration-(--etro-dur-fast) ease-out",
          capsLock ? "scale-100 opacity-100" : "pointer-events-none scale-75 opacity-0",
        )}
      >
        <ArrowBigUpIcon size={14} className="size-3.5" />
      </span>
      <button
        type="button"
        data-slot="password-input-toggle"
        aria-label={t("Show password")}
        aria-pressed={visible}
        disabled={disabled}
        onClick={toggle}
        className={cn(
          "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none [-webkit-tap-highlight-color:transparent] [touch-action:manipulation]",
          "hover:bg-accent hover:text-foreground focus-visible:focus-ring-inset pressable",
          "disabled:cursor-not-allowed",
        )}
      >
        <MorphIcon forms={eye} state={visible ? "eye-off" : "eye"} className="size-3.5" />
      </button>
      {sleight ? <CheckLine check={sleight} /> : null}
      <span data-slot="password-input-status" role="status" aria-live="polite" className="sr-only">
        {announcement}
        {capsLock ? ` ${messages.capsLock}` : ""}
      </span>
    </div>
  );
}

/** The checking line along the field's foot: teal while the check runs, green once it passes, red as it runs back. */
function CheckLine({ check }: { check: PasswordCheck }) {
  const scaleX = useTransform(check.value, (v) => v);
  return (
    <span aria-hidden="true" data-slot="password-input-check" className="pointer-events-none absolute inset-x-1.5 -bottom-px h-0.5 overflow-hidden rounded-full">
      <motion.i
        className={cn(
          "block size-full origin-left transition-[background-color,opacity] duration-(--etro-dur-fade) ease-out",
          check.status === "done" ? "bg-success" : check.status === "failed" ? "bg-destructive" : "bg-signal",
          check.status === "idle" && "opacity-0",
        )}
        style={{ scaleX }}
      />
    </span>
  );
}

export { PasswordInput };
