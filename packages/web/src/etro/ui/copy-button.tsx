"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { useParadigm } from "@/etro/lib/motion";
import { copyText } from "@/etro/hooks/use-copy-to-clipboard";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { Button, type ButtonProps } from "@/etro/ui/button";
import { MorphIcon, springTiming } from "@/etro/ui/morph-icon";
import { copy as copyForms, CopyIcon } from "@/etro/ui/icons-status";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** copy-button's words in German, keyed by the English it writes. */
const i18n = defineMessages("copy-button", {
  de: {
    "Copied": "Kopiert",
    "Copy failed": "Kopieren fehlgeschlagen",
  },
});

export type CopyButtonState = "idle" | "copying" | "copied" | "error";

/** Only the label shown takes room, so the button fits it; the others lie over it, faded, on one line. */
function SwapLabel({ show, children }: { show: boolean; children: React.ReactNode }) {
  return (
    <span
      aria-hidden={!show || undefined}
      className={cn(
        "transition-[opacity,translate] duration-(--etro-dur-fast) ease-out",
        !show && "pointer-events-none absolute inset-y-0 start-0 translate-y-(--etro-travel-xs) whitespace-nowrap opacity-0",
      )}
    >
      {children}
    </span>
  );
}

export type CopyButtonProps = Omit<ButtonProps, "value" | "loading" | "loadingLabel"> & {
  /** The text to copy, or a function that returns it. A rejected promise shows the failure state. */
  value: string | (() => string | Promise<string>);
  /** How long the copied or failed state shows before the button returns to idle, in ms. */
  resetAfter?: number;
  onCopied?: (text: string) => void;
  onCopyError?: (error: unknown) => void;
  /** Shown and announced once the clipboard accepts the text. */
  copiedLabel?: string;
  /** Shown and announced when the copy fails. */
  failedLabel?: string;
};

const FORM: Record<CopyButtonState, "copy" | "check" | "alert"> = { idle: "copy", copying: "copy", copied: "check", error: "alert" };

/**
 * A button that copies text and acts it out: on the press a faint duplicate of the glyph lifts off and thins
 * out, and once the clipboard answers, the sheets fold into a check, or gather into a warning when it refuses.
 */
function CopyButton({
  value,
  resetAfter = 2000,
  onCopied,
  onCopyError,
  copiedLabel: copiedLabelProp,
  failedLabel: failedLabelProp,
  children,
  className,
  variant = "ghost",
  size,
  onClick,
  onPointerDown,
  ...props
}: CopyButtonProps) {
  const t = useEtroMessages(i18n);
  const copiedLabel = copiedLabelProp === undefined ? t("Copied") : copiedLabelProp;
  const failedLabel = failedLabelProp === undefined ? t("Copy failed") : failedLabelProp;
  const [state, setState] = React.useState<CopyButtonState>("idle");
  const announce = useAnnounce();
  const attempt = React.useRef(0);
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const ghost = React.useRef<HTMLSpanElement>(null);
  const reduced = useParadigm() === "reduced";

  React.useEffect(() => () => clearTimeout(timer.current), []);

  const settle = (id: number, next: "copied" | "error") => {
    if (id !== attempt.current) return;
    setState(next);
    // Spoken only after the clipboard has answered, through the page's shared live region.
    announce(next === "copied" ? copiedLabel : failedLabel);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), resetAfter);
  };

  const copy = async () => {
    const id = ++attempt.current;
    clearTimeout(timer.current);
    setState("copying");
    try {
      const text = typeof value === "function" ? await value() : value;
      // copyText resolves only once the clipboard accepted the text, falling back to execCommand.
      await copyText(text);
      settle(id, "copied");
      onCopied?.(text);
    } catch (error) {
      settle(id, "error");
      onCopyError?.(error);
    }
  };

  /** The duplicate lifts off the glyph and thins out, from the first frame of the press, on the press spring's timeline. */
  const lift = () => {
    const el = ghost.current;
    if (!el || reduced || state === "copied" || state === "error" || typeof el.animate !== "function") return;
    const timing = springTiming(el, "press");
    if (timing.duration > 0) el.animate([{ translate: "0 0", opacity: 0.5 }, { translate: "0 -6px", opacity: 0 }], timing);
  };

  const labelled = children != null && children !== false;

  return (
    <Button
      data-slot="copy-button"
      data-state={state}
      variant={variant}
      size={size ?? (labelled ? "sm" : "icon-sm")}
      className={cn(
        "data-[state=error]:text-destructive-text data-[state=error]:hover:text-destructive-text",
        className,
      )}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        if (event.button === 0) lift();
      }}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void copy();
      }}
      {...props}
    >
      <span aria-hidden="true" className="relative grid size-4 place-items-center">
        {/* The sheets fold on the press spring: the answer to a press, on its own timeline, so it ends on time. */}
        <MorphIcon forms={copyForms} state={FORM[state]} spring="press" className="size-4" />
        <span ref={ghost} data-slot="copy-button-ghost" className="pointer-events-none absolute inset-0 grid place-items-center opacity-0">
          <CopyIcon motion="none" className="size-4" />
        </span>
      </span>
      {labelled ? (
        // Clipped sideways only: a wider hidden label never runs past the button.
        <span data-slot="copy-button-label" className="relative grid overflow-x-clip text-start">
          <SwapLabel show={state === "idle" || state === "copying"}>{children}</SwapLabel>
          <SwapLabel show={state === "copied"}>{copiedLabel}</SwapLabel>
          <SwapLabel show={state === "error"}>{failedLabel}</SwapLabel>
        </span>
      ) : null}
    </Button>
  );
}

export { CopyButton };
