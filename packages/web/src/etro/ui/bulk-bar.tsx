"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion } from "motion/react";
import { MoreIcon } from "@/etro/ui/icons-actions";
import { RefreshIcon } from "@/etro/ui/icons-status";
import { CloseIcon } from "@/etro/ui/icons-navigation";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useSleight } from "@/etro/hooks/use-sleight";
import { cn } from "@/etro/lib/utils";
import { AnimatedNumber } from "@/etro/ui/animated-number";
import { Button } from "@/etro/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/etro/ui/dropdown-menu";
import { DrawnAlert, DrawnCheck, Roll } from "@/etro/ui/roll";
import { WorkButton } from "@/etro/ui/work-button";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** bulk-bar's words in German, keyed by the English it writes. */
const i18n = defineMessages("bulk-bar", {
  de: {
    "{doneCount} {past}. {failedCount} not changed.": "{doneCount} {past}. {failedCount} nicht geändert.",
    "Bulk actions": "Sammelaktionen",
    "Try {failedCount} again": "{failedCount} erneut versuchen",
    "Trying again": "Neuer Versuch",
    "Done": "Fertig",
    "Try again": "Erneut versuchen",
    "More bulk actions": "Weitere Sammelaktionen",
    "Clear the selection": "Auswahl aufheben",
    "selected": "ausgewählt",
    "{working} {animatedNumber} of": "{working} {animatedNumber} von",
    "{past}. {animatedNumber} not changed.": "{past}. {animatedNumber} nicht geändert.",
  },
});

/**
 * Bulk action bar: revoke ten keys, stop five containers, remove three seats.
 *
 * It rises from the list's foot into a strip that is always there, so nothing resizes and no row is hidden under it.
 * Its count rolls. An action is a Sleight with a true count: the bar says how many are done as the server confirms
 * each one, a teal line along its foot follows that real progress, and each row can roll its own status as it lands.
 * If some fail, the bar says how many did and how many did not, and offers to try those again. It never claims the
 * whole batch.
 */

export type BulkAction = {
  id: string;
  label: string;
  icon?: React.ReactNode;
  /** Draws the action in the destructive tone. */
  danger?: boolean;
  /** The verb in its working and finished forms, such as ["Suspending", "Suspended"]. */
  verb?: [working: string, done: string];
  /**
   * Runs the action on the chosen ids. Call `land(id, ok)` as the server answers for each one; resolve when every one
   * has answered. Without `run`, the bar calls `onAction` instead.
   */
  run?: (ids: string[], land: (id: string, ok: boolean) => void, signal: AbortSignal) => Promise<void>;
};

export type BulkOutcome = { action: string; done: string[]; failed: string[] };

export type BulkBarProps = {
  /** The chosen rows' ids. The bar rises when there is at least one. */
  selected: readonly string[];
  /** The rows' name, such as ["member", "members"]. */
  noun: [one: string, many: string];
  actions: BulkAction[];
  /** Clears the choice. */
  onClear: () => void;
  /** For an action without `run`. */
  onAction?: (id: string, ids: string[]) => void;
  /** Each row as the server answers for it, so the list can roll its status. */
  onLand?: (id: string, ok: boolean) => void;
  /** Once every row has answered. */
  onSettle?: (outcome: BulkOutcome) => void;
  /** What the strip says at rest, under the bar, such as "1,200 members". */
  rest?: React.ReactNode;
  /** How many actions stay as buttons before the rest go into More. Defaults to 2. */
  visible?: number;
  className?: string;
};

type Run = { action: BulkAction; ids: string[]; done: string[]; failed: string[]; state: "working" | "done" | "failed" };

function BulkBar({ selected, noun, actions, onClear, onAction, onLand, onSettle, rest, visible = 2, className }: BulkBarProps) {
  const t = useEtroMessages(i18n);
  const sleight = useSleight({ pace: 1600, failure: "halt" }, { name: "Bulk action" });
  const announce = useAnnounce();
  const [run, setRun] = React.useState<Run | null>(null);
  const open = selected.length > 0 || !!run;
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.toggleAttribute("inert", !open);
  }, [open]);
  // A narrow bar keeps one action as a button and moves the rest into More, so its words stay on one line.
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 520));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const start = React.useCallback(
    (action: BulkAction, ids: string[]) => {
      if (!action.run) {
        onAction?.(action.id, ids);
        return Promise.resolve();
      }
      const done: string[] = [];
      const failed: string[] = [];
      setRun({ action, ids, done, failed, state: "working" });
      return sleight
        .run(async ({ report, signal }) => {
          await action.run!(
            ids,
            (id, ok) => {
              if (signal.aborted) return;
              (ok ? done : failed).push(id);
              // The line follows what the server has confirmed, so a refusal leaves it short of the end.
              report(done.length / ids.length);
              onLand?.(id, ok);
              setRun((r) => (r ? { ...r, done: [...done], failed: [...failed] } : r));
            },
            signal,
          );
          // Some rows that did not change make the whole run a failure: the line halts where the real count is.
          if (failed.length) throw new Error(`${failed.length} not changed`);
        })
        .then((r) => {
          if (!r.ok && r.superseded) return;
          const [, past] = action.verb ?? [action.label, action.label];
          setRun({ action, ids, done: [...done], failed: [...failed], state: failed.length ? "failed" : "done" });
          announce(failed.length ? t("{doneCount} {past}. {failedCount} not changed.", { doneCount: done.length, past: past.toLowerCase(), failedCount: failed.length }) : `${done.length} ${done.length === 1 ? noun[0] : noun[1]} ${past.toLowerCase()}`);
          onSettle?.({ action: action.id, done: [...done], failed: [...failed] });
          // The button that ran it says it failed too, so no part of the bar claims the whole batch.
          if (failed.length) throw new Error(`${failed.length} not changed`);
        });
    },
    // sleight.run is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onAction, onLand, onSettle, announce, noun],
  );

  const dismiss = () => {
    setRun(null);
    sleight.reset();
    onClear();
  };

  const keep = narrow ? Math.min(visible, 1) : visible;
  const head = actions.slice(0, keep);
  const more = actions.slice(keep);
  const phase = run ? run.state : "choose";
  const working = run?.state === "working";

  return (
    <div
      ref={ref}
      role="region"
      aria-label={t("Bulk actions")}
      data-slot="bulk-bar"
      data-open={open || undefined}
      className={cn("relative h-12 overflow-hidden border-t border-border bg-card", className)}
    >
      <div aria-hidden={open || undefined} className="flex h-full items-center px-4 text-ui text-muted-foreground tabular-nums">
        {rest}
      </div>
      <div
        data-slot="bulk-bar-panel"
        className={cn(
          "absolute inset-0 flex translate-y-full items-center justify-between gap-2 bg-card px-3 sm:px-4",
          "[transition:translate_var(--etro-dur-morph)_var(--etro-spring-morph)] in-data-open:translate-y-0 reduced:transition-none",
        )}
      >
        {run ? (
          <motion.span
            aria-hidden="true"
            data-slot="bulk-bar-progress"
            data-state={run.state}
            className="pointer-events-none absolute inset-x-0 top-0 h-0.5 origin-left bg-signal data-[state=failed]:bg-destructive data-[state=done]:bg-success"
            style={{ scaleX: sleight.value }}
          />
        ) : null}
        <div role="status" className="line-clamp-2 min-w-0 flex-1 text-ui text-muted-foreground">
          <Roll k={phase}>{run ? <ProgressWords run={run} noun={noun} /> : <Chosen count={selected.length} noun={noun} />}</Roll>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {run && !working ? (
            <>
              {run.state === "failed" ? (
                <WorkButton
                  size="sm"
                  variant="outline"
                  icon={<RefreshIcon aria-hidden="true" />}
                  labels={{ idle: t("Try {failedCount} again", { failedCount: run.failed.length }), working: t("Trying again"), done: t("Done"), failed: t("Try again") }}
                  quiet
                  work={() => start(run.action, run.failed)}
                />
              ) : null}
              <Button variant="ghost" size="sm" onClick={dismiss}>
                {t("Done")}
              </Button>
            </>
          ) : (
            <>
              {head.map((a) => (
                <ActionButton key={a.id} action={a} ids={selected} running={run?.action.id === a.id} disabled={working && run?.action.id !== a.id} start={start} />
              ))}
              {more.length ? (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t("More bulk actions")} disabled={working} />}>
                    <MoreIcon aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top">
                    {more.map((a) => (
                      <DropdownMenuItem key={a.id} variant={a.danger ? "destructive" : "default"} onClick={() => void start(a, [...selected]).catch(() => {})}>
                        {a.icon}
                        {a.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
              <Button variant="ghost" size="icon-sm" aria-label={t("Clear the selection")} onClick={onClear} disabled={working}>
                <CloseIcon aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** An action. On a phone it keeps its name as its label and shows only its icon. */
function ActionButton({ action, ids, running, disabled, start }: { action: BulkAction; ids: readonly string[]; running: boolean; disabled: boolean; start: (a: BulkAction, ids: string[]) => Promise<void> }) {
  const [working, past] = action.verb ?? [action.label, action.label];
  return (
    <WorkButton
      size="sm"
      variant={action.danger ? "outline" : "secondary"}
      aria-label={action.label}
      icon={action.icon}
      quiet
      disabled={disabled}
      labels={{ idle: action.label, working, done: past, failed: action.label }}
      className={cn(action.danger && "text-destructive-text")}
      work={() => start(action, [...ids])}
      data-running={running || undefined}
    />
  );
}

function Chosen({ count, noun }: { count: number; noun: [string, string] }) {
  const t = useEtroMessages(i18n);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1">
      <AnimatedNumber value={count} className="font-medium text-foreground" />
      <span>{count === 1 ? noun[0] : noun[1]}{" "}{t("selected")}</span>
    </span>
  );
}

function ProgressWords({ run, noun }: { run: Run; noun: [string, string] }) {
  const t = useEtroMessages(i18n);
  const [working, past] = run.action.verb ?? [run.action.label, run.action.label];
  const done = run.done.length;
  if (run.state === "working")
    return (
      <span className="inline-flex flex-wrap items-baseline gap-1">
        {t("{working} {animatedNumber} of", { working, animatedNumber: <AnimatedNumber value={done} className="font-medium text-foreground" /> })}{" "}<AnimatedNumber value={run.ids.length} />
      </span>
    );
  if (run.state === "done")
    return (
      <span className="inline-flex items-center gap-1.5">
        <DrawnCheck className="size-3.5 text-success-text" />
        <span>
          <AnimatedNumber value={done} className="font-medium text-foreground" /> {done === 1 ? noun[0] : noun[1]} {past.toLowerCase()}
        </span>
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5">
      <DrawnAlert className="size-3.5 shrink-0 text-destructive-text" />
      <span>
        <AnimatedNumber value={done} className="font-medium text-foreground" /> {t("{past}. {animatedNumber} not changed.", { past: past.toLowerCase(), animatedNumber: <AnimatedNumber value={run.failed.length} className="font-medium text-foreground" /> })}
      </span>
    </span>
  );
}

export { BulkBar };
