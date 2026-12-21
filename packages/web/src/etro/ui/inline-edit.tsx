"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { motion } from "motion/react";
import { AlertCircleIcon } from "@/etro/ui/icons-status";
import { PencilIcon } from "@/etro/ui/icons-actions";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { useSleight, type Sleight } from "@/etro/hooks/use-sleight";
import { feedback } from "@/etro/lib/feedback";
import type { WorkContext } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { Roll } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** inline-edit's words in German, keyed by the English it writes. */
const i18n = defineMessages("inline-edit", {
  de: {
    "Untitled": "Ohne Titel",
    "Saved {label}: {next}.": "{label} gespeichert: {next}.",
    "Couldn’t save. Try again.": "Speichern fehlgeschlagen. Versuchen Sie es erneut.",
    "Edit {label}: {words}": "{label} bearbeiten: {words}",
  },
});

export type InlineEditProps = {
  value?: string;
  defaultValue?: string;
  /**
   * Called with the committed text. Return a promise to show the new text at once with a teal line under it while
   * the work runs; if it rejects, the old text rolls back and the error message is shown. `ctx.report` takes real
   * progress from 0 to 1, and `ctx.signal` aborts when a newer commit replaces this one.
   */
  onValueCommit?: (value: string, ctx: WorkContext) => void | Promise<void>;
  /** Names the field for assistive tech, such as "Project name". */
  label: string;
  placeholder?: string;
  /** Returns a message to keep the field open and explain why the text cannot be saved. */
  validate?: (value: string) => string | null | undefined;
  /** Commits when focus leaves the field. With false, leaving cancels. Default true. */
  commitOnBlur?: boolean;
  disabled?: boolean;
  /** Height on the control ladder: 24, 28, 32 or 36 px. Pick the one that fits the text it sits in. */
  size?: "sm" | "default" | "lg" | "xl";
  className?: string;
  /** Whether the field is open. Pair with `onEditingChange`, or leave both out and the text opens on click. */
  editing?: boolean;
  defaultEditing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  /**
   * How the field opens. "click" makes the text a button. "manual" leaves the text plain, for a row or a tile that
   * opens it itself through `editing` (F2, double click), so no button sits inside another control.
   */
  openOn?: "click" | "manual";
  /** Selects only the name before the last dot when the field opens, as file managers do. Default false. */
  selectStem?: boolean;
  /** Where the words sit in their box. Default "start". */
  align?: "start" | "center";
  /** How long a slow commit usually takes, in ms. It paces the line under the new text. Default 900. */
  pace?: number;
  /** How long a failed commit's reason stays, in ms. By default it stays until the field opens again. */
  errorFor?: number;
};

const HEIGHT = { sm: "h-6", default: "h-7", lg: "h-8", xl: "h-9" } as const;

/** How long the line under the text stays after the work ends: its close or unwind, then a fade. */
const TAIL_MS = 440;

// Both faces share this box exactly: the same font, height and padding, so swapping them moves nothing. The edge
// is a ring drawn inside the box, so it takes no room from the words.
const face =
  "col-start-1 row-start-1 min-w-0 rounded-md px-2 [font:inherit] [letter-spacing:inherit] [color:inherit] text-start";

/** Where the selection lands when the field opens: the whole text, or the name before its extension. */
export function selectionFor(text: string, stem: boolean): [number, number] {
  const dot = text.lastIndexOf(".");
  return [0, stem && dot > 0 ? dot : text.length];
}

/**
 * Text that becomes a field in place. The field forms around the words without moving them: the edge and fill fade
 * in while the text stays where it was. Enter commits, Escape restores, and focus returns to the text afterwards.
 * A commit that takes time shows the new text at once, rolled in over the old, with a teal line drawn under it at
 * the pace of the work; if the work fails, the line draws back, the old text rolls back and the reason is shown.
 */
function InlineEdit({
  value: valueProp,
  defaultValue = "",
  onValueCommit,
  label,
  placeholder: placeholderProp,
  validate,
  commitOnBlur = true,
  disabled = false,
  size = "default",
  className,
  editing: editingProp,
  defaultEditing = false,
  onEditingChange,
  openOn = "click",
  selectStem = false,
  align = "start",
  pace = 900,
  errorFor,
}: InlineEditProps) {
  const tr = useEtroMessages(i18n);
  const placeholder = placeholderProp === undefined ? tr("Untitled") : placeholderProp;
  const box = cn(face, HEIGHT[size], align === "center" && "text-center justify-center");
  const [value, setValue] = useControllableState({ value: valueProp, defaultValue, name: "InlineEdit" });
  const [editingState, setEditing] = useControllableState({
    value: editingProp,
    defaultValue: defaultEditing,
    onChange: onEditingChange,
    name: "InlineEdit",
    prop: "editing",
  });
  const sleight = useSleight({ pace, failure: "unwind" }, { name: label });
  const saving = sleight.status === "working";
  // The field never opens over a commit still on its way.
  const editing = editingState && !saving;
  // What is typed, or null while the field still holds the text it opened with.
  const [draft, setDraft] = React.useState<string | null>(null);
  const current = draft ?? value;
  // The text a slow commit shows while it runs, and which way the words last rolled.
  const [pending, setPending] = React.useState<string | null>(null);
  const [dir, setDir] = React.useState<1 | -1>(1);
  const [tail, setTail] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const announce = useAnnounce();
  const viewRef = React.useRef<HTMLElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const settled = React.useRef(false);
  const landed = React.useRef(false);
  const valueRef = React.useRef(value);
  valueRef.current = value;
  const timers = React.useRef<{ error?: ReturnType<typeof setTimeout>; tail?: ReturnType<typeof setTimeout> }>({});
  const errorId = React.useId();
  const errorRef = React.useRef<HTMLSpanElement>(null);
  // The reason floats under the text and stays on screen: it narrows to the room left and moves in from the edge.
  React.useLayoutEffect(() => {
    const el = errorRef.current;
    if (!el || typeof window === "undefined") return;
    // The host is read with the reason out of the flow, so no layout ever holds it past the edge: WebKit keeps the
    // widest scroll extent it has laid out until something else changes.
    el.style.display = "none";
    const vw = document.documentElement.clientWidth;
    const host = el.parentElement!.getBoundingClientRect();
    const room = align === "center" ? 2 * Math.min(host.left + host.width / 2 - 16, vw - 16 - host.left - host.width / 2) : vw - 16 - host.left;
    el.style.marginLeft = "0px";
    el.style.maxWidth = `${Math.min(288, vw - 32, Math.max(160, room))}px`;
    el.style.display = "";
    const r = el.getBoundingClientRect();
    let dx = 0;
    if (r.right > vw - 16) dx = vw - 16 - r.right;
    if (r.left + dx < 16) dx = 16 - r.left;
    el.style.marginLeft = `${Math.round(dx)}px`;
  }, [error]);
  React.useEffect(() => {
    const t = timers.current;
    return () => {
      clearTimeout(t.error);
      clearTimeout(t.tail);
    };
  }, []);

  // A commit that landed before its parent passed the new text keeps showing it until the parent does.
  React.useEffect(() => {
    if (!landed.current) return;
    landed.current = false;
    setPending(null);
  }, [value]);

  // Opening, from a click or from the parent: the field holds the text, focused, with the name selected before paint.
  const wasEditing = React.useRef(false);
  React.useLayoutEffect(() => {
    if (editing && !wasEditing.current) {
      settled.current = false;
      setDraft(null);
      setError(null);
      const input = inputRef.current;
      if (input) {
        input.focus({ preventScroll: true });
        const [start, end] = selectionFor(input.value, selectStem);
        input.setSelectionRange(start, end);
      }
    }
    wasEditing.current = editing;
    // Only on opening; the stem rule is read as it is then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const open = () => {
    if (disabled || saving) return;
    setDraft(null);
    setError(null);
    settled.current = false;
    setEditing(true);
  };

  const close = (refocus: boolean) => {
    settled.current = true;
    setEditing(false);
    if (refocus && openOn === "click") requestAnimationFrame(() => viewRef.current?.focus());
  };

  const cancel = (refocus: boolean) => {
    setDraft(null);
    setError(null);
    close(refocus);
  };

  const showError = (message: string, hold?: number) => {
    clearTimeout(timers.current.error);
    setError(message);
    if (hold) timers.current.error = setTimeout(() => setError((e) => (e === message ? null : e)), hold);
  };

  const commit = async (refocus: boolean) => {
    const next = current.trim();
    if (next === value) {
      setDraft(null);
      return close(refocus);
    }
    const problem = validate?.(next);
    if (problem) {
      showError(problem);
      announce(problem);
      feedback("error");
      return;
    }
    const previous = value;
    setDir(1);
    setValue(next);
    setDraft(null);
    setError(null);
    // The work gets its context now. Progress it reports before the performance starts is kept for it.
    const abort = new AbortController();
    let report: ((p: number) => void) | null = null;
    let early: number | null = null;
    const ctx: WorkContext = {
      report: (p) => (report ? report(p) : (early = Math.max(early ?? 0, p))),
      signal: abort.signal,
    };
    const result = onValueCommit?.(next, ctx);
    if (!result || typeof (result as Promise<void>).then !== "function") {
      announce(tr("Saved {label}: {next}.", { label, next }));
      return close(refocus);
    }
    landed.current = false;
    clearTimeout(timers.current.tail);
    setTail(false);
    setPending(next);
    close(refocus);
    const run = await sleight.run(({ report: say, signal }) => {
      report = say;
      if (early !== null) say(early);
      signal.addEventListener("abort", () => abort.abort(signal.reason), { once: true });
      return result as Promise<void>;
    });
    if (!run.ok && run.superseded) return;
    setTail(true);
    timers.current.tail = setTimeout(() => setTail(false), TAIL_MS);
    if (run.ok) {
      // A parent that passes the text keeps the new words showing until it passes them too.
      if (valueRef.current === next) setPending(null);
      else landed.current = true;
      announce(tr("Saved {label}: {next}.", { label, next }));
      feedback("success");
      return;
    }
    const e = run.error;
    const message = e instanceof Error && e.message ? e.message : tr("Couldn’t save. Try again.");
    setDir(-1);
    setPending(null);
    setValue(previous);
    showError(message, errorFor);
    announce(message);
    feedback("error");
  };

  // While a slow commit runs, the new text shows; a failed one puts the old text back.
  const shown = pending ?? value;
  const words = shown || placeholder;
  const viewProps = {
    "aria-describedby": error ? errorId : undefined,
    "aria-busy": saving || undefined,
    "data-slot": "inline-edit-view",
    className: cn(box, "relative inline-flex items-center outline-none", !shown && "text-muted-foreground", editing && "invisible opacity-0 transition-none"),
  } as const;
  const text = (
    <>
      <Roll k={words} dir={dir} nowrap className="w-full">
        <span className="block truncate">{words}</span>
      </Roll>
      {saving || tail ? <Lap sleight={sleight} /> : null}
    </>
  );

  return (
    <span
      data-slot="inline-edit"
      data-phase={editing ? "edit" : saving ? "saving" : "view"}
      className={cn("group/inline-edit relative inline-grid max-w-full align-baseline", className)}
    >
      {/* Sizes the shared cell to the longer of the text and the placeholder, plus room for the caret. Held to the
          cell where the cell is capped, so its hidden words never widen the page. */}
      <span aria-hidden="true" className={cn(box, "invisible inline-flex items-center overflow-clip whitespace-pre pe-3")}>
        {(editing ? current : shown) || placeholder}
      </span>
      {openOn === "click" ? (
        <button
          ref={viewRef as React.Ref<HTMLButtonElement>}
          type="button"
          disabled={disabled}
          aria-label={tr("Edit {label}: {words}", { label, words })}
          tabIndex={editing ? -1 : 0}
          onClick={open}
          {...viewProps}
          className={cn(
            viewProps.className,
            "cursor-text focus-visible:focus-ring",
            "pressable [--etro-scale-press:var(--etro-press-row)] hover:bg-accent active:bg-mark-wash disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          {text}
        </button>
      ) : (
        <span ref={viewRef as React.Ref<HTMLSpanElement>} {...viewProps}>
          {text}
        </span>
      )}
      {editing ? (
        <input
          ref={inputRef}
          value={current}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={placeholder}
          // size=1 drops the input's intrinsic width, so the shared cell stays as wide as the text.
          size={1}
          spellCheck={false}
          enterKeyHint="done"
          draggable={false}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          // The field's keys and presses are its own: a list or tile around it must not move, select or drag.
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void commit(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancel(true);
            }
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onDragStart={(e) => e.preventDefault()}
          onBlur={() => {
            if (settled.current) return;
            if (commitOnBlur && !error) void commit(false);
            else cancel(false);
          }}
          data-slot="inline-edit-input"
          className={cn(
            box,
            // Input's focus face: a white fill and one crisp 2px ring inside the edge. Both form around the words on
            // the toggle spring from nothing, so the text becomes editable where it stands.
            "w-full min-w-0 bg-card placeholder:text-muted-foreground selection:bg-selected pointer-coarse:text-base",
            "outline-solid outline-transparent -outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
            "transition-[background-color,outline-color] duration-(--etro-dur-toggle) ease-toggle reduced:transition-none",
            "starting:bg-transparent",
            error && "focus-visible:outline-destructive",
          )}
        />
      ) : null}
      {openOn === "click" ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute start-full top-1/2 ms-1 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity duration-(--etro-dur-fast)",
            "group-hover/inline-edit:opacity-100 group-focus-within/inline-edit:opacity-100",
            (editing || disabled || saving) && "hidden",
          )}
        >
          <PencilIcon size={14} className="size-3.5" />
        </span>
      ) : null}
      {error ? (
        <span
          ref={errorRef}
          id={errorId}
          data-slot="inline-edit-error"
          // It floats over what follows, so it has a shadow and no line, except on dark grounds.
          className={cn(
            "absolute top-full z-10 mt-1 flex w-max max-w-72 items-start gap-1.5 rounded-lg bg-popover px-2 py-1 text-ui font-normal text-destructive-text shadow-float [letter-spacing:normal] animate-materialize dark:border dark:border-border",
            align === "center" ? "start-1/2 -translate-x-1/2 rtl:translate-x-1/2" : "start-0",
          )}
        >
          <span aria-hidden="true" className="flex h-5 shrink-0 items-center">
            <AlertCircleIcon size={14} className="size-3.5" />
          </span>
          <span className="text-start">{error}</span>
        </span>
      ) : null}
    </span>
  );
}

/**
 * The commit's Sleight, under the new text: a teal line drawn from the start at the pace of the work, closing only
 * when the work is done, then letting go. A failure draws it back in red. Under reduced motion it moves in steps.
 */
function Lap({ sleight }: { sleight: Sleight }) {
  return (
    <span
      aria-hidden="true"
      data-slot="inline-edit-lap"
      data-status={sleight.status}
      className={cn(
        "pointer-events-none absolute inset-x-2 bottom-0.5 h-0.5 overflow-hidden rounded-full bg-signal/20",
        "transition-opacity duration-(--etro-dur-exit) ease-in data-[status=done]:opacity-0 data-[status=done]:delay-(--etro-dur-roll) data-[status=failed]:opacity-0 data-[status=failed]:delay-200",
      )}
    >
      <motion.span
        className="absolute inset-0 origin-left rounded-full bg-signal in-data-[status=failed]:bg-destructive rtl:origin-right"
        style={{ scaleX: sleight.value }}
      />
    </span>
  );
}

export { InlineEdit };
