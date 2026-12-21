"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { EyeIcon, EyeOffIcon } from "@/etro/ui/icons-toggles";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useNow, useNowKnown } from "@/etro/hooks/use-now";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { Button } from "@/etro/ui/button";
import { CopyButton } from "@/etro/ui/copy-button";
import { Lifeline } from "@/etro/ui/lifeline";
import { IconSwap, Roll } from "@/etro/ui/roll";
import { Wane } from "@/etro/ui/wane";
import { defineMessages, type Translate, translator, useEtroMessages } from "@/etro/lib/etro-locale";

/** description-list's words in German, keyed by the English it writes. */
const i18n = defineMessages("description-list", {
  de: {
    "Copy {label}": "{label} kopieren",
    "{label} copied": "{label} kopiert",
    "{label} could not be copied": "{label} konnte nicht kopiert werden",
    "{label} shown. It hides again in {hideAfter} seconds.": "{label} angezeigt. Wird in {hideAfter} Sekunden wieder verborgen.",
    "Hidden": "Verborgen",
    "Hide {label}": "{label} verbergen",
    "Show {label}": "{label} anzeigen",
    "Expired": "Abgelaufen",
    "Expires in {days} days": "Läuft in {days} Tagen ab",
    "Expires in {hours} hours": "Läuft in {hours} Stunden ab",
    "Expires within the hour": "Läuft innerhalb der Stunde ab",
    "Expires": "Läuft ab",
  },
});

/**
 * Description list: label and value pairs on hairlines, for every detail page.
 *
 * - A changed value rolls in place, the way it changed.
 * - Copy sits at the row's end, and its sheets fold into a check once the clipboard has the value.
 * - A secret decodes left to right when it is shown, each character settling out of a run of others, and hides again
 *   on its own. A teal line under it shortens to the moment it hides.
 * - An expiry is a lifeline: solid for the time used, dashed for the time left, a teal notch at now.
 */

export type DescriptionItem = {
  id: string;
  label: string;
  value?: React.ReactNode;
  /** The value as words: what rolls, what copies and what a screen reader hears when `value` is not a string. */
  text?: string;
  /** Adds a copy button at the row's end. */
  copy?: boolean;
  /** Sets the value in the code face, for ids, keys and paths. */
  mono?: boolean;
  /** A value kept hidden until asked for. It hides again after `hideAfterMs` (30 seconds by default). */
  secret?: { value: string; masked?: string; hideAfterMs?: number };
  /** When the thing began and when it expires, in ms since the epoch. */
  expires?: { from: number; at: number };
};

export type DescriptionListProps = Omit<React.ComponentProps<"dl">, "children"> & {
  items: DescriptionItem[];
  /** One column of rows, or two side by side once there is room. */
  columns?: 1 | 2;
};

function DescriptionList({ items, columns = 1, className, ...props }: DescriptionListProps) {
  return (
    <dl data-slot="description-list" data-columns={columns} className={cn("grid text-ui", columns === 2 && "sm:grid-cols-2 sm:gap-x-8", className)} {...props}>
      {items.map((item) => (
        <Row key={item.id} item={item} />
      ))}
    </dl>
  );
}

const leadingNumber = (s: string | undefined) => Number(String(s ?? "").replace(/[^\d.-]/g, ""));

function Row({ item }: { item: DescriptionItem }) {
  const t = useEtroMessages(i18n);
  const words = item.text ?? (typeof item.value === "string" || typeof item.value === "number" ? String(item.value) : undefined);
  // A value that fell rolls down; anything else rolls up.
  const previous = React.useRef(words);
  const [dir, setDir] = React.useState<1 | -1>(1);
  if (words !== previous.current) {
    const a = leadingNumber(previous.current);
    const b = leadingNumber(words);
    setDir(Number.isFinite(a) && Number.isFinite(b) && b < a ? -1 : 1);
    previous.current = words;
  }
  return (
    <div data-slot="description-list-row" className="grid min-h-10 grid-cols-1 items-center gap-x-4 gap-y-0.5 border-b border-border py-2 last:border-b-0 sm:grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)] sm:gap-y-0 sm:py-1.5">
      <dt className="text-muted-foreground">{item.label}</dt>
      <dd className={cn("flex min-w-0 items-center gap-1 text-foreground", item.mono && "font-mono text-meta")}>
        {item.secret ? (
          <Secret secret={item.secret} label={item.label} />
        ) : item.expires ? (
          <Expiry expires={item.expires} label={item.label} />
        ) : (
          <span className="min-w-0 flex-1 break-words">
            <Roll k={words ?? item.id} dir={dir}>
              {item.value ?? words}
            </Roll>
          </span>
        )}
        {item.copy && words && !item.secret ? <CopyButton value={words} aria-label={t("Copy {label}", { label: item.label })} copiedLabel={t("{label} copied", { label: item.label })} failedLabel={t("{label} could not be copied", { label: item.label })} className="-my-1 shrink-0" /> : null}
      </dd>
    </div>
  );
}

const GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789";

/** A secret mid-decode: the first `settled` characters are true; the rest run through others, keeping `_` and `-`. */
export function decodeFrame(value: string, settled: number, tick: number): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    out += i < settled || ch === "_" || ch === "-" ? ch : GLYPHS[(tick + i * 7) % GLYPHS.length];
  }
  return out;
}

/** The secret with its middle masked: the first 8 and the last 4 characters show. */
export function maskSecret(value: string): string {
  return `${value.slice(0, 8)}${"•".repeat(Math.max(4, value.length - 12))}${value.slice(-4)}`;
}

/**
 * A secret that decodes when shown: each character runs through a few others and settles, left to right, in about
 * 520ms. It hides again after `hideAfterMs`, and a wane under it shortens to that moment. Under reduced motion it
 * shows at once.
 */
function Secret({ secret, label }: { secret: NonNullable<DescriptionItem["secret"]>; label: string }) {
  const tr = useEtroMessages(i18n);
  const reduced = useParadigm() === "reduced";
  const announce = useAnnounce();
  const hideAfter = secret.hideAfterMs ?? 30_000;
  const masked = secret.masked ?? maskSecret(secret.value);
  const [shownAt, setShownAt] = React.useState<number | null>(null);
  const [text, setText] = React.useState(masked);
  const frame = React.useRef(0);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    cancelAnimationFrame(frame.current);
    if (timer.current) clearTimeout(timer.current);
  };
  React.useEffect(() => () => stop(), []);

  const hide = (said?: string) => {
    stop();
    setShownAt(null);
    setText(masked);
    if (said) announce(said);
  };

  const reveal = () => {
    stop();
    setShownAt(Date.now());
    announce(tr("{label} shown. It hides again in {hideAfter} seconds.", { label, hideAfter: Math.round(hideAfter / 1000) }));
    timer.current = setTimeout(() => hide(`${label} hidden`), hideAfter);
    if (reduced) {
      setText(secret.value);
      return;
    }
    const start = performance.now();
    const n = secret.value.length;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 520);
      setText(decodeFrame(secret.value, Math.floor(t * n * 1.15), Math.floor(now / 40)));
      if (t < 1) frame.current = requestAnimationFrame(step);
      else setText(secret.value);
    };
    frame.current = requestAnimationFrame(step);
  };

  const shown = shownAt !== null;
  return (
    <span data-slot="description-list-secret" className="flex min-w-0 flex-1 items-center gap-1">
      <span className="relative min-w-0 flex-1 pb-1">
        <span aria-hidden="true" className={cn("block truncate font-mono text-meta", shown ? "text-foreground" : "text-muted-foreground")}>
          {text}
        </span>
        <span className="sr-only">{shown ? secret.value : tr("Hidden")}</span>
        {shownAt !== null ? <Wane shape="line" edge issuedAt={shownAt} expiresAt={shownAt + hideAfter} /> : null}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label={shown ? tr("Hide {label}", { label }) : tr("Show {label}", { label })} aria-pressed={shown} onClick={() => (shown ? hide() : reveal())} className="-my-1 shrink-0">
        <IconSwap k={shown ? "hide" : "show"}>{shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}</IconSwap>
      </Button>
      <CopyButton value={secret.value} aria-label={tr("Copy {label}", { label })} copiedLabel={tr("{label} copied", { label })} failedLabel={tr("{label} could not be copied", { label })} className="-my-1 shrink-0" />
    </span>
  );
}

/** How long is left, in words that change only when their unit does. */
export function expiryWords(left: number, t: Translate = translator(i18n)): string {
  if (left <= 0) return t("Expired");
  const days = Math.round(left / 86_400_000);
  if (days > 1) return t("Expires in {days} days", { days });
  const hours = Math.ceil(left / 3_600_000);
  return hours > 1 ? t("Expires in {hours} hours", { hours }) : t("Expires within the hour");
}

/** An expiry as a lifeline, with how long is left. It moves only when the minute turns. */
function Expiry({ expires, label }: { expires: { from: number; at: number }; label: string }) {
  const t = useEtroMessages(i18n);
  const known = useNowKnown();
  const now = useNow(60_000);
  const words = known ? expiryWords(expires.at - now, t) : t("Expires");
  const soon = known && expires.at - now > 0 && expires.at - now < 7 * 86_400_000;
  return (
    <span data-slot="description-list-expiry" className="grid min-w-0 flex-1 gap-1">
      <span className={cn("text-ui", soon ? "text-warning-text" : "text-foreground")}>
        <Roll k={words}>{words}</Roll>
      </span>
      <Lifeline name={label} bornAt={expires.from} endsAt={expires.at} className="max-w-56" />
    </span>
  );
}

export { DescriptionList };
