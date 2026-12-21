"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { grainFor, useDrawnNow, useNowKnown } from "@/etro/hooks/use-now";
import { MINUTE, relativeLong } from "@/etro/lib/time-words";
import { cn } from "@/etro/lib/utils";
import { defineMessages, type Translate, translator, useEtroMessages } from "@/etro/lib/etro-locale";

/** lifeline's words in German, keyed by the English it writes. */
const i18n = defineMessages("lifeline", {
  de: {
    "{name} began {when}": "{name} begann {when}",
    "{label} {when}": "{label} {when}",
    "It has no end date": "Es hat kein Enddatum",
    "It ended {when}": "Es endete {when}",
    "It ends {when}": "Es endet {when}",
  },
});

export type LifelineEvent = { at: number; label: string };

export type LifelineProps = Omit<React.ComponentProps<"span">, "children"> & {
  /** What this is the life of, for the words: "API key". */
  name: string;
  /** When it began, in ms since the epoch. */
  bornAt: number;
  /** When it ends. Without an end the line runs on, open. */
  endsAt?: number | null;
  /** Moments in its life: last used, rotated, renewed. */
  events?: LifelineEvent[];
};

/** The life said as one sentence: when it began, each event, and when it ends. */
export function lifelineWords(name: string, bornAt: number, endsAt: number | null, events: LifelineEvent[], now: number, t: Translate = translator(i18n)): string {
  const over = endsAt !== null && now >= endsAt;
  const when = (at: number) => relativeLong(at, now, t.locale);
  return [
    t("{name} began {when}", { name, when: when(bornAt) }),
    ...events.map((e) => t("{label} {when}", { label: e.label, when: when(e.at) })),
    endsAt === null ? t("It has no end date") : over ? t("It ended {when}", { when: when(endsAt) }) : t("It ends {when}", { when: when(endsAt) }),
  ].join(". ");
}

/**
 * Lifeline. A record's whole life on one hairline: a tick where it began, a solid line for what has happened, a teal
 * notch at now, and a dashed line for what is still to come, up to the tick where it ends. Every record has a past, a
 * present and a future, and this is the smallest drawing of all three. Nothing moves but the notch, as fast as time.
 */
function Lifeline({ name, bornAt, endsAt = null, events = [], className, ...props }: LifelineProps) {
  const t = useEtroMessages(i18n);
  const known = useNowKnown();
  const clockNow = useDrawnNow(endsAt === null ? MINUTE : grainFor(endsAt - bornAt, 160));
  const now = known ? clockNow : bornAt;
  // Without an end the line shows the life so far and a third as much again, open.
  const end = endsAt ?? now + (now - bornAt) / 3;
  const whole = Math.max(1, end - bornAt);
  const at = (t: number) => Math.min(100, Math.max(0, ((t - bornAt) / whole) * 100));
  const here = at(now);
  const over = endsAt !== null && now >= endsAt;
  return (
    <span data-slot="lifeline" data-over={over || undefined} className={cn("block min-w-12", className)} {...props}>
      <svg aria-hidden="true" focusable="false" data-timer="" className="block h-3 w-full overflow-visible fill-none">
        <line x1="0" y1="6" x2={`${here}%`} y2="6" className={over ? "stroke-border-strong hc:stroke-foreground" : "stroke-foreground"} />
        {over ? null : <line x1={`${here}%`} y1="6" x2="100%" y2="6" strokeDasharray="4 4" className="stroke-border-strong hc:stroke-foreground" />}
        <line x1="0.5" y1="2" x2="0.5" y2="10" className="stroke-border-strong hc:stroke-foreground" />
        {endsAt === null ? null : <line x1="100%" y1="2" x2="100%" y2="10" className="stroke-border-strong hc:stroke-foreground" />}
        {events.map((e) => (
          <line key={`${e.label}-${e.at}`} x1={`${at(e.at)}%`} y1="3.5" x2={`${at(e.at)}%`} y2="8.5" className={over ? "stroke-border-strong" : "stroke-foreground"} />
        ))}
        {over || !known ? null : <line x1={`${here}%`} y1="0.5" x2={`${here}%`} y2="11.5" strokeWidth={2} className="stroke-signal" />}
      </svg>
      <span className="sr-only">{known ? `${lifelineWords(name, bornAt, endsAt, events, now, t)}.` : name}</span>
    </span>
  );
}

export { Lifeline };
