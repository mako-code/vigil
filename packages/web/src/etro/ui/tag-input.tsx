"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Input as BaseInput } from "@base-ui/react/input";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircleIcon } from "@/etro/ui/icons-status";
import { CloseIcon } from "@/etro/ui/icons-navigation";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { EASE_EXIT, useParadigm, useSpring } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";

/**
 * Marks an element while focus inside it is keyboard focus, which Base UI does not mark on a thumb. A
 * `:has(:focus-visible)` selector would do the same, but the page tests it again on every focus move.
 */
const focusVisibleWithin = {
  onFocus: (e: React.FocusEvent<HTMLElement>) => e.currentTarget.toggleAttribute("data-focus-visible", e.target.matches(":focus-visible")),
  onBlur: (e: React.FocusEvent<HTMLElement>) => e.currentTarget.removeAttribute("data-focus-visible"),
};
import { controlSurface } from "@/etro/ui/input";
import { defineMessages, type Translate, translator, useEtroMessages } from "@/etro/lib/etro-locale";

/** tag-input's words in German, keyed by the English it writes. */
const i18n = defineMessages("tag-input", {
  de: {
    "You can add up to {max} tags.": "Sie können bis zu {max} Schlagwörter hinzufügen.",
    "“{tag}” is already added.": "„{tag}“ ist bereits hinzugefügt.",
    "Add a tag": "Schlagwort hinzufügen",
    "Removed {original}.": "{original} entfernt.",
    "{plural} not added. {reason}": "{plural} nicht hinzugefügt. {reason}",
    "Removed {tag}.": "{tag} entfernt.",
    "{dropped}Editing {tag}. Enter saves, Escape restores.": "{dropped}{tag} wird bearbeitet. Eingabe speichert, Escape stellt wieder her.",
    "Restored {original}.": "{original} wiederhergestellt.",
    "Tags": "Schlagwörter",
    "Remove {tag}": "{tag} entfernen",
    "Press Enter or comma to add. Backspace edits the last tag. Arrow Left moves to the tags.": "Eingabe oder Komma fügt hinzu. Rücktaste bearbeitet das letzte Schlagwort. Pfeil nach links wechselt zu den Schlagwörtern.",
  },
});

/** Commas, semicolons, tabs and line breaks separate tags in typed and pasted text. */
const DELIMITERS = /[,;\t\n\r]+/;

/** Splits text into trimmed, non-empty tags. */
export function splitTags(text: string): string[] {
  return text
    .split(DELIMITERS)
    .map((t) => t.trim())
    .filter(Boolean);
}

export type TagRules = {
  max?: number;
  allowDuplicates?: boolean;
  transform?: (tag: string) => string;
  validate?: (tag: string, tags: readonly string[]) => string | null | undefined;
};

export type TagRejection = { tag: string; reason: string };

/**
 * Inserts tags at an index and reports which were added and which were turned away, and why.
 * Duplicates are compared without case. Rules apply to each tag in order, so a pasted list that
 * runs past `max` keeps its first tags.
 */
export function insertTags(
  tags: readonly string[],
  incoming: readonly string[],
  at: number,
  { max = Infinity, allowDuplicates = false, transform, validate }: TagRules = {}, tr: Translate = translator(i18n),
): { tags: string[]; added: string[]; rejected: TagRejection[] } {
  const next = [...tags];
  const added: string[] = [];
  const rejected: TagRejection[] = [];
  let index = Math.max(0, Math.min(at, next.length));
  for (const raw of incoming) {
    const tag = (transform ? transform(raw) : raw).trim();
    if (!tag) continue;
    if (next.length >= max) {
      rejected.push({ tag, reason: tr("You can add up to {max} tags.", { max }) });
      continue;
    }
    if (!allowDuplicates && next.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      rejected.push({ tag, reason: tr("“{tag}” is already added.", { tag }) });
      continue;
    }
    const problem = validate?.(tag, next);
    if (problem) {
      rejected.push({ tag, reason: problem });
      continue;
    }
    next.splice(index++, 0, tag);
    added.push(tag);
  }
  return { tags: next, added, rejected };
}

/** Stable keys that survive duplicates: the tag plus how many times it appeared before. */
const keyFor = (tags: readonly string[], i: number) => `${tags[i]}\u0000${tags.slice(0, i).filter((t) => t === tags[i]).length}`;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export type TagInputProps = TagRules & {
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (tags: string[]) => void;
  placeholder?: string;
  /** Adds the text being typed when focus leaves the field. Default true. */
  addOnBlur?: boolean;
  disabled?: boolean;
  /** Submits each tag as its own form value under this name. */
  name?: string;
  id?: string;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
};

type Editing = { index: number; original: string };

/**
 * A text field that turns entries into chips. Enter, comma or Tab adds the text; pasted lists split on
 * commas, semicolons and line breaks. Backspace in an empty field lifts the last chip back into the text
 * for editing, and ArrowLeft walks the chips.
 *
 * A chip's text sits exactly where the field's text does, so lifting a chip dissolves its fill around words
 * that never move, and pressing text into a chip forms the fill around them: a tag is never deleted and retyped.
 */
function TagInput({
  value: valueProp,
  defaultValue = [],
  onValueChange,
  placeholder: placeholderProp,
  addOnBlur = true,
  disabled = false,
  name,
  id: idProp,
  className,
  max,
  allowDuplicates,
  transform,
  validate,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
}: TagInputProps) {
  const tr = useEtroMessages(i18n);
  const placeholder = placeholderProp === undefined ? tr("Add a tag") : placeholderProp;
  const [tags, setTags] = useControllableState({ value: valueProp, defaultValue, onChange: onValueChange, name: "TagInput" });
  const [draft, setDraft] = React.useState("");
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const announce = useAnnounce();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const chipRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const layout = useSpring("settle");
  const toggle = useSpring("toggle");
  const reduced = useParadigm() === "reduced";
  /** The chip being lifted into the field, so its exit dissolves the fill and keeps the words. */
  const [lifted, setLifted] = React.useState<string | null>(null);
  const uid = React.useId();
  const id = idProp === undefined ? `${uid}-input` : idProp;
  const errorId = `${uid}-error`;
  const hintId = `${uid}-hint`;
  const rules: TagRules = { max, allowDuplicates, transform, validate };

  const commit = (text: string, { refocus = true } = {}) => {
    const parts = splitTags(text);
    if (!parts.length) {
      if (editing) {
        // An emptied edit removes the tag.
        announce(tr("Removed {original}.", { original: editing.original }));
        setEditing(null);
      }
      setDraft("");
      return true;
    }
    const at = editing ? editing.index : tags.length;
    const result = insertTags(tags, parts, at, rules, tr);
    if (result.added.length) setTags(result.tags);
    setEditing(null);
    setDraft("");
    if (result.rejected.length) {
      const first = result.rejected[0]!;
      setError(result.rejected.length === 1 ? first.reason : tr("{plural} not added. {reason}", { plural: plural(result.rejected.length, "tag"), reason: first.reason }));
    } else {
      setError(null);
    }
    const parts2: string[] = [];
    if (result.added.length === 1) parts2.push(`Added ${result.added[0]}.`);
    else if (result.added.length > 1) parts2.push(`Added ${plural(result.added.length, "tag")}.`);
    if (result.rejected.length) parts2.push(result.rejected.length === 1 ? result.rejected[0]!.reason : `${plural(result.rejected.length, "tag")} not added.`);
    if (parts2.length) announce(parts2.join(" "));
    if (refocus) inputRef.current?.focus();
    return result.rejected.length === 0;
  };

  const remove = (index: number, focusAfter: "previous" | "input") => {
    const tag = tags[index];
    if (tag === undefined) return;
    const next = tags.filter((_, i) => i !== index);
    setLifted(null);
    setTags(next);
    setError(null);
    announce(tr("Removed {tag}.", { tag }));
    if (focusAfter === "input" || next.length === 0) inputRef.current?.focus();
    else requestAnimationFrame(() => chipRefs.current[Math.max(0, index - 1)]?.focus());
  };

  /** Lifts a chip into the text field, selected, so typing replaces it and Backspace deletes it. */
  const edit = (index: number) => {
    const tag = tags[index];
    if (tag === undefined) return;
    // An edit emptied with Backspace is a removal; anything typed is kept as a tag first.
    const dropped = editing && !draft.trim() ? `Removed ${editing.original}. ` : "";
    if (draft.trim()) commit(draft, { refocus: false });
    setLifted(keyFor(tags, index));
    setTags(tags.filter((_, i) => i !== index));
    setEditing({ index, original: tag });
    setDraft(tag);
    setError(null);
    announce(tr("{dropped}Editing {tag}. Enter saves, Escape restores.", { dropped, tag }));
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const restore = () => {
    if (!editing) return;
    setTags(insertTags(tags, [editing.original], editing.index, { allowDuplicates: true }, tr).tags);
    setEditing(null);
    setDraft("");
    announce(tr("Restored {original}.", { original: editing.original }));
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && (draft.trim() || editing)) {
      e.preventDefault();
      commit(draft);
    } else if (e.key === "," || e.key === ";") {
      e.preventDefault();
      if (draft.trim()) commit(draft);
    } else if (e.key === "Tab" && !e.shiftKey && draft.trim()) {
      // Adds the tag and lets focus move on.
      commit(draft, { refocus: false });
    } else if (e.key === "Escape" && editing) {
      e.preventDefault();
      e.stopPropagation();
      restore();
    } else if (e.key === "Backspace" && draft === "" && tags.length) {
      e.preventDefault();
      edit(tags.length - 1);
    } else if (e.key === "ArrowLeft" && atStart && tags.length) {
      e.preventDefault();
      chipRefs.current[tags.length - 1]?.focus();
    }
  };

  const onChipKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const focus = (i: number) => {
      e.preventDefault();
      if (i >= tags.length) inputRef.current?.focus();
      else chipRefs.current[Math.max(0, i)]?.focus();
    };
    switch (e.key) {
      case "ArrowLeft":
        return focus(index - 1);
      case "ArrowRight":
        return focus(index + 1);
      case "Home":
        return focus(0);
      case "End":
        return focus(tags.length);
      case "Backspace":
        e.preventDefault();
        return remove(index, "previous");
      case "Delete":
        e.preventDefault();
        return remove(index, index === tags.length - 1 ? "input" : "previous");
      case "Enter":
      case " ":
      case "F2":
        e.preventDefault();
        return edit(index);
      case "Escape":
        return focus(tags.length);
    }
  };

  return (
    <div className={cn("grid gap-1.5", className)} data-slot="tag-input-root">
      <div
        data-slot="tag-input"
        data-disabled={disabled || undefined}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            inputRef.current?.focus();
          }
        }}
        className={cn(
          "flex min-h-8 w-full cursor-text flex-wrap items-center gap-1 p-0.5",
          controlSurface,
          disabled && "pointer-events-none cursor-not-allowed opacity-50",
        )}
      >
        <ul role="list" aria-label={tr("Tags")} className="contents">
          <AnimatePresence initial={false} mode="popLayout" custom={lifted}>
            {tags.map((tag, i) => {
              const key = keyFor(tags, i);
              // The fill and the remove button form around the words, or dissolve around them when the chip is
              // lifted. A chip removed outright leaves whole, quickly.
              const frame = {
                hidden: { opacity: 0 },
                visible: { opacity: 1, transition: toggle },
                exit: (l: string | null) => (l === key ? { opacity: 0, transition: toggle } : {}),
              };
              return (
                <motion.li
                  key={key}
                  layout="position"
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  variants={{
                    hidden: {},
                    visible: {},
                    exit: (l: string | null) =>
                      l === key || reduced ? {} : { opacity: 0, transition: { duration: 0.12, ease: [...EASE_EXIT] } },
                  }}
                  transition={{ layout }}
                  data-slot="tag-input-chip"
                  {...focusVisibleWithin}
                  className={cn(
                    "relative isolate inline-flex h-6 max-w-full items-center rounded-sm ps-2 text-ui text-secondary-foreground",
                    "data-focus-visible:focus-ring",
                  )}
                >
                  <motion.span
                    aria-hidden="true"
                    variants={frame}
                    data-slot="tag-input-chip-fill"
                    className="pointer-events-none absolute inset-0 -z-10 rounded-sm bg-secondary"
                  />
                  <span className="truncate">{tag}</span>
                  <motion.button
                  variants={frame}
                  ref={(node: HTMLButtonElement | null) => {
                    chipRefs.current[i] = node;
                  }}
                  type="button"
                  tabIndex={-1}
                  disabled={disabled}
                  aria-label={tr("Remove {tag}", { tag })}
                  aria-keyshortcuts="Backspace Delete Enter"
                  onClick={() => remove(i, "input")}
                  onKeyDown={(e) => onChipKeyDown(e, i)}
                  className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground"
                >
                  <CloseIcon size={14} className="size-3.5" aria-hidden="true" />
                  </motion.button>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
        <BaseInput
          ref={inputRef}
          id={id}
          type="text"
          value={draft}
          disabled={disabled}
          placeholder={tags.length ? undefined : placeholder}
          enterKeyHint="enter"
          autoComplete="off"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-invalid={error ? true : undefined}
          aria-describedby={cn(ariaDescribedBy, hintId, error && errorId) || undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onInputKeyDown}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (!DELIMITERS.test(text)) return;
            e.preventDefault();
            commit(draft + text);
          }}
          onBlur={() => {
            if (!addOnBlur) return;
            if (editing && !draft.trim()) return restore();
            if (draft.trim()) commit(draft, { refocus: false });
          }}
          data-slot="tag-input-control"
          // Its text starts 8px in, where a chip's words do, so a lifted chip's words land where they already are.
          className="h-6 min-w-24 flex-1 bg-transparent ps-2 pe-1 text-ui text-foreground outline-none selection:bg-selected placeholder:text-muted-foreground pointer-coarse:text-base"
        />
      </div>
      <span id={hintId} className="sr-only">
        {tr("Press Enter or comma to add. Backspace edits the last tag. Arrow Left moves to the tags.")}
      </span>
      {error ? (
        <p id={errorId} data-slot="tag-input-error" className="flex items-start gap-1.5 text-ui text-destructive-text">
          <span aria-hidden="true" className="flex h-5 shrink-0 items-center">
            <AlertCircleIcon size={14} className="size-3.5" />
          </span>
          <span>{error}</span>
        </p>
      ) : null}
      {name ? tags.map((t) => <input key={t} type="hidden" name={name} value={t} />) : null}
    </div>
  );
}

export { TagInput };
