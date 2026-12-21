"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { ArrowUpIcon } from "@/etro/ui/icons-direction";
import { ChevronDownIcon } from "@/etro/ui/icons-navigation";
import { MessageIcon } from "@/etro/ui/icons-communication";
import { PencilIcon, ShareIcon } from "@/etro/ui/icons-actions";
import { SignpostIcon } from "@/etro/ui/icons-maps";
import { useNow, useNowKnown } from "@/etro/hooks/use-now";
import { MINUTE } from "@/etro/lib/time-words";
import { cn } from "@/etro/lib/utils";
import { AnimatedList, AnimatedListItem } from "@/etro/ui/animated-list";
import { Avatar, AvatarFallback, initialsOf, toneFor } from "@/etro/ui/avatar";
import { Button } from "@/etro/ui/button";
import { RelativeTime } from "@/etro/ui/relative-time";
import { Timeline, TimelineItem, TimelineTime, TimelineTitle } from "@/etro/ui/timeline";
import { ToggleGroup, ToggleGroupItem } from "@/etro/ui/toggle-group";
import { defineMessages, type Translate, translator, useEtroMessages } from "@/etro/lib/etro-locale";

/** recent-activity's words in German, keyed by the English it writes. */
const i18n = defineMessages("recent-activity", {
  de: {
    "this morning": "heute Morgen",
    "this afternoon": "heute Nachmittag",
    "this evening": "heute Abend",
    "yesterday {part}": "gestern {part}",
    "on {toLocaleDateString}": "am {toLocaleDateString}",
    "Recent activity": "Letzte Aktivität",
    "Show": "Anzeigen",
    "All": "Alle",
    "Show {count} new": "{count} neue anzeigen",
    "Hide the {parts}": "{parts} ausblenden",
    "Show the {eventCount} {parts}": "Die {eventCount} {parts} anzeigen",
    "The {eventCount} {parts}": "Die {eventCount} {parts}",
    "Edited": "Bearbeitet",
  },
});

/** What happened: one of `kinds`. The defaults are "edit", "comment", "share" and "status". */
export type ActivityKind = "edit" | "comment" | "share" | "status" | (string & {});
export type ActivityEvent = {
  id: string;
  actor: string;
  kind: ActivityKind;
  /** What it touched: "Offline timetables". */
  target: string;
  at: number;
  /** The words of a comment, or the new status. */
  detail?: string;
  /** A line of detail under the sentence, such as where it came from: "From 203.0.113.9, Firefox on Linux". */
  note?: string;
};
/** One line of the story: a single event, or a run of similar ones folded together. */
export type ActivityLine = { id: string; actor: string; kind: ActivityKind; target: string; at: number; from: number; events: ActivityEvent[] };

type KindIcon = React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;

/** How one kind of event is told: its icon, its sentence, its filter and whether runs of it fold into one line. */
export type ActivityKindSpec = {
  icon: KindIcon;
  /** The line as a sentence, given when it happened in words, such as "this morning". */
  say: (line: ActivityLine, when: string) => string;
  /** The filter's words, such as "Uploads". Without them the kind has no filter of its own. */
  filter?: string;
  /** Runs of this kind by one person to one target fold into one line. */
  fold?: boolean;
  /** What a folded line's parts are called, such as "uploads". Defaults to "edits". */
  parts?: string;
  /** The line of detail under the sentence. Defaults to the first event's `note`. */
  note?: (line: ActivityLine) => string | undefined;
};

const detailOf = (line: ActivityLine) => line.events[0]!.detail;

/** The kinds told when the app passes none. */
export const ACTIVITY_KINDS: Record<string, ActivityKindSpec> = {
  edit: {
    icon: PencilIcon,
    filter: "Edits",
    fold: true,
    say: (line, when) => (line.events.length > 1 ? `${line.actor} made ${line.events.length} edits to ${line.target} ${when}` : `${line.actor} edited ${line.target}`),
  },
  comment: { icon: MessageIcon, filter: "Comments", say: (line) => `${line.actor} commented on ${line.target}${detailOf(line) ? `: “${detailOf(line)}”` : ""}` },
  share: { icon: ShareIcon, filter: "Sharing", say: (line) => `${line.actor} shared ${line.target}${detailOf(line) ? ` with ${detailOf(line)}` : ""}` },
  status: { icon: SignpostIcon, say: (line) => `${line.actor} marked ${line.target} as ${detailOf(line) ?? "changed"}` },
};

/** The part of a day, as people say it, relative to `now`. */
export function partOfDay(at: number, now: number, t: Translate = translator(i18n), locale = "en"): string {
  const d = new Date(at);
  const n = new Date(now);
  const day = Math.round((new Date(n.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  const h = d.getHours();
  const part = h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
  if (day === 0) return h < 12 ? t("this morning") : h < 18 ? t("this afternoon") : t("this evening");
  if (day === 1) return t("yesterday {part}", { part });
  return t("on {toLocaleDateString}", { toLocaleDateString: d.toLocaleDateString(locale === "en" ? "en-GB" : locale, { weekday: "long" }) });
}

/**
 * Folds runs of similar events into one line: the same person doing the same kind of thing to the same target, each
 * within `gap` ms of the last. Comments, shares and status changes stand alone, because their words matter.
 */
export function foldActivity(events: ActivityEvent[], gap = 2 * 3_600_000, folds: (kind: string) => boolean = (k) => k === "edit"): ActivityLine[] {
  const sorted = [...events].sort((a, b) => b.at - a.at);
  const lines: ActivityLine[] = [];
  for (const e of sorted) {
    const last = lines[lines.length - 1];
    if (last && folds(e.kind) && last.kind === e.kind && last.actor === e.actor && last.target === e.target && last.from - e.at <= gap) {
      last.events.push(e);
      last.from = e.at;
    } else lines.push({ id: e.id, actor: e.actor, kind: e.kind, target: e.target, at: e.at, from: e.at, events: [e] });
  }
  return lines;
}

/** A line as a sentence: "Mara Etro made 12 edits to Offline timetables this morning". A kind with no telling says what it is. */
export function lineSentence(line: ActivityLine, now: number, kinds: Record<string, ActivityKindSpec> = ACTIVITY_KINDS, t: Translate = translator(i18n), locale = "en"): string {
  const when = partOfDay(line.at, now, t, locale);
  const spec = kinds[line.kind] ?? ACTIVITY_KINDS[line.kind];
  return spec ? spec.say(line, when) : `${line.actor} ${line.kind} ${line.target}`;
}

/** The line of detail under a line's sentence: its kind's telling, or its newest event's `note`. */
export function lineNote(line: ActivityLine, kinds: Record<string, ActivityKindSpec> = ACTIVITY_KINDS): string | undefined {
  const spec = kinds[line.kind] ?? ACTIVITY_KINDS[line.kind];
  return (spec?.note ? spec.note(line) : line.events[0]!.note) || undefined;
}

export type RecentActivityProps = Omit<React.ComponentProps<"section">, "children"> & {
  /** What is already shown. */
  events: ActivityEvent[];
  /** What happened since, waiting behind the count until you ask for it. */
  waiting: ActivityEvent[];
  /** Moves the waiting events into the feed. */
  onShowWaiting: () => void;
  label?: string;
  /** How each kind is told: icon, sentence, filter and folding. Defaults to edits, comments, shares and status. */
  kinds?: Record<string, ActivityKindSpec>;
  /** Opens what a line touched. Each sentence becomes a button that calls it. */
  onOpen?: (line: ActivityLine) => void;
};

type Filter = "all" | ActivityKind;

/**
 * What happened, told as a story. Runs of similar events fold into one line, which opens into its parts. New events
 * wait behind a count while you read, and arrive together when you ask, so the list never moves under you.
 */
function RecentActivity({ events, waiting, onShowWaiting, label: labelProp, kinds = ACTIVITY_KINDS, onOpen, className, ...props }: RecentActivityProps) {
  const t = useEtroMessages(i18n);
  const label = labelProp === undefined ? t("Recent activity") : labelProp;
  const [filter, setFilter] = React.useState<Filter>("all");
  const [open, setOpen] = React.useState<Set<string>>(() => new Set());
  // The page's clock (use-now), so an app's sample day is told against its own time. Until the page knows the time,
  // each line is told against its own.
  const known = useNowKnown();
  const clockNow = useNow(MINUTE);
  const now = known ? clockNow : null;
  const titleId = React.useId();
  const lines = foldActivity(
    events.filter((e) => filter === "all" || e.kind === filter),
    undefined,
    (k) => !!(kinds[k] ?? ACTIVITY_KINDS[k])?.fold,
  );
  const filters = Object.entries(kinds).filter(([, spec]) => spec.filter);
  const count = waiting.filter((e) => filter === "all" || e.kind === filter).length;

  return (
    <section aria-labelledby={titleId} data-slot="recent-activity" className={cn("flex w-full flex-col gap-3", className)} {...props}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={titleId} className="text-title">
          {label}
        </h3>
        <ToggleGroup size="sm" value={[filter]} onValueChange={(v) => v[0] && setFilter(v[0] as Filter)} aria-label={t("Show")}>
          <ToggleGroupItem value="all">{t("All")}</ToggleGroupItem>
          {filters.map(([kind, spec]) => (
            <ToggleGroupItem key={kind} value={kind}>
              {spec.filter}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {/* New events wait here, counted, until you ask. Nothing below moves while you read. */}
      <div className="flex min-h-8 justify-center">
        {count ? (
          <Button variant="outline" size="sm" onClick={onShowWaiting} className="transition-[opacity,translate] duration-(--etro-dur-settle) ease-settle starting:-translate-y-1 starting:opacity-0">
            <ArrowUpIcon aria-hidden="true" />
            {t("Show {count} new", { count })}
          </Button>
        ) : null}
      </div>
      {/* A feed must hold articles, so an empty one is a plain box until the first line arrives. */}
      <AnimatedList as="div" role={lines.length ? "feed" : undefined} aria-labelledby={lines.length ? titleId : undefined} aria-busy={lines.length ? false : undefined} announce edge="top" className="flex flex-col">
        {lines.map((line, i) => {
          const spec = kinds[line.kind] ?? ACTIVITY_KINDS[line.kind];
          const Icon = spec?.icon ?? SignpostIcon;
          const parts = spec?.parts ?? "edits";
          const folded = line.events.length > 1;
          const isOpen = open.has(line.id);
          const sentence = lineSentence(line, now ?? line.at, kinds, t, t.locale);
          const note = lineNote(line, kinds);
          return (
            <AnimatedListItem
              key={line.id}
              as="div"
              role="article"
              aria-posinset={i + 1}
              aria-setsize={lines.length}
              aria-label={note ? `${sentence}. ${note}` : sentence}
              announcement={sentence}
              tabIndex={0}
              className="flex gap-3 rounded-lg px-2 py-2 outline-none focus-visible:focus-ring"
            >
              <Avatar size="sm" aria-hidden="true" className="shrink-0">
                <AvatarFallback tone={toneFor(line.actor)}>{initialsOf(line.actor)}</AvatarFallback>
              </Avatar>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                {onOpen ? (
                  <p className="text-ui">
                    <button
                      type="button"
                      data-slot="recent-activity-open"
                      onClick={() => onOpen(line)}
                      className="cursor-pointer touch-manipulation rounded-sm text-left outline-none [-webkit-tap-highlight-color:transparent] hover:text-mark focus-visible:focus-ring"
                    >
                      {sentence}
                    </button>
                  </p>
                ) : (
                  <p className="text-ui">{sentence}</p>
                )}
                {note ? (
                  <p data-slot="recent-activity-note" className="text-meta break-words text-muted-foreground">
                    {note}
                  </p>
                ) : null}
                <p className="flex items-center gap-2 text-meta text-muted-foreground">
                  <Icon aria-hidden="true" className="size-3.5" />
                  <RelativeTime date={line.at} format="short" />
                  {folded ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpen((o) => {
                          const next = new Set(o);
                          if (next.has(line.id)) next.delete(line.id);
                          else next.add(line.id);
                          return next;
                        })
                      }
                      className="-my-1 text-muted-foreground"
                    >
                      <ChevronDownIcon aria-hidden="true" className={cn("transition-transform duration-(--etro-dur-toggle) ease-toggle", isOpen && "rotate-180")} />
                      {isOpen ? t("Hide the {parts}", { parts }) : t("Show the {eventCount} {parts}", { eventCount: line.events.length, parts })}
                    </Button>
                  ) : null}
                </p>
                {folded && isOpen ? (
                  <Timeline className="mt-2" aria-label={t("The {eventCount} {parts}", { eventCount: line.events.length, parts })}>
                    {line.events.map((e) => (
                      <TimelineItem key={e.id} className="pb-3">
                        <TimelineTitle>{e.detail ?? (line.kind === "edit" ? t("Edited") : e.target)}</TimelineTitle>
                        <TimelineTime dateTime={new Date(e.at).toISOString()}>{new Date(e.at).toLocaleTimeString(t.locale === "en" ? "en-GB" : t.locale, { hour: "2-digit", minute: "2-digit" })}</TimelineTime>
                      </TimelineItem>
                    ))}
                  </Timeline>
                ) : null}
              </div>
            </AnimatedListItem>
          );
        })}
      </AnimatedList>
    </section>
  );
}

export { RecentActivity };
