"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { CheckIcon, CopyIcon } from "@/etro/ui/icons-status";
import { useCopyToClipboard } from "@/etro/hooks/use-copy-to-clipboard";
import { cn } from "@/etro/lib/utils";
import { Button } from "@/etro/ui/button";
import { IconSwap } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** digest-chip's words in German, keyed by the English it writes. */
const i18n = defineMessages("digest-chip", {
  de: {
    "Copy {kind}": "{kind} kopieren",
    "Copied the {kind}": "{kind} kopiert",
    "Could not copy the {kind}": "{kind} konnte nicht kopiert werden",
  },
});

export type DigestChipProps = Omit<React.ComponentProps<"span">, "children"> & {
  /** The whole value: `sha256:…` for an image, or a 40-character commit. */
  value: string;
  /** How many characters of the hash show at rest. */
  short?: number;
  /** What the value is, for the button's name: "image digest", "commit". */
  kind: string;
};

/** A digest split into its algorithm, the characters shown at rest, and the rest of the hash. */
export function splitDigest(value: string, short: number) {
  const colon = value.indexOf(":");
  const algo = colon > 0 ? value.slice(0, colon + 1) : "";
  const hash = colon > 0 ? value.slice(colon + 1) : value;
  return { algo, head: hash.slice(0, short), tail: hash.slice(short) };
}

/**
 * A hash you can read whole and copy. At rest it shows its first characters. Point at it or focus it and the rest of
 * the hash is uncovered after them by a hard edge sweeping right, on a strip that floats over the chip's end and what
 * is beside it, so nothing around it moves. Pressing copies the whole value: the copy icon turns into a check and a green line
 * closes round the chip.
 */
function DigestChip({ value, short = 7, kind, className, ...props }: DigestChipProps) {
  const t = useEtroMessages(i18n);
  const { copy, state } = useCopyToClipboard();
  const [seal, setSeal] = React.useState<"done" | "failed" | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const { algo, head, tail } = splitDigest(value, short);
  const copied = state === "copied";
  // The strip mounts the first time it is asked for, so at rest it adds nothing to the page's width.
  const [open, setOpen] = React.useState(false);
  const [shown, setShown] = React.useState(false);
  const show = (v: boolean) => {
    setOpen(v);
    if (v) setShown(true);
  };

  const onCopy = async () => {
    const ok = await copy(value);
    setSeal(ok === false ? "failed" : "done");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSeal(null), 1100);
  };

  return (
    <span data-slot="digest-chip" className={cn("relative inline-flex max-w-full align-middle", className)} {...props}>
      <Button
        variant="outline"
        size="xs"
        seal={seal}
        onClick={onCopy}
        onPointerEnter={(e) => e.pointerType === "mouse" && show(true)}
        onPointerLeave={() => show(false)}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && show(true)}
        onBlur={() => show(false)}
        className="max-w-full gap-1.5 font-mono font-normal"
      >
        <span className="sr-only">{t("Copy {kind}", { kind })} </span>
        <span className="relative inline-flex min-w-0">
          <span className="min-w-0 truncate">
            {algo ? <span className="text-muted-foreground">{algo}</span> : null}
            {head}
            {/* The rest of the hash, for a screen reader; the strip after it shows it. */}
            <span className="sr-only">{tail}</span>
          </span>
          {tail && shown ? (
            <span
              aria-hidden="true"
              data-slot="digest-chip-tail"
              className={cn(
                "pointer-events-none absolute top-1/2 left-full z-10 flex h-6 max-w-[calc(100vw-2rem)] -translate-y-1/2 items-center overflow-hidden rounded-r-md bg-popover pr-2 whitespace-nowrap text-foreground shadow-float",
                // A hard edge moves left to right over the rest of the hash: a clip, no fade and no blur.
                "transition-[clip-path] duration-(--etro-dur-morph) ease-morph starting:[clip-path:inset(0_100%_0_0)] reduced:transition-none",
                open ? "[clip-path:inset(-8px_-24px_-24px_0)]" : "[clip-path:inset(0_100%_0_0)]",
              )}
            >
              {tail}
            </span>
          ) : null}
        </span>
        <IconSwap k={copied ? "check" : "copy"} size={14} className={cn("text-muted-foreground transition-colors duration-(--etro-dur-fade) group-hover/button:text-foreground", copied && "text-success-text")}>
          {copied ? <CheckIcon size={14} aria-hidden="true" className="size-3.5" /> : <CopyIcon size={14} aria-hidden="true" className="size-3.5" />}
        </IconSwap>
      </Button>
      <span className="sr-only" role="status">
        {copied ? t("Copied the {kind}", { kind }) : state === "error" ? t("Could not copy the {kind}", { kind }) : ""}
      </span>
    </span>
  );
}

export { DigestChip };
