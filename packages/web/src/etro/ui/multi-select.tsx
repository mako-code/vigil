"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Combobox as BaseCombobox } from "@base-ui/react/combobox";
import { animate, AnimatePresence, motion, useIsPresent, useMotionValue, type TargetAndTransition, type Transition } from "motion/react";
import { CloseIcon } from "@/etro/ui/icons-navigation";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { EASE_EXIT, springFor, useParadigm, useSpring } from "@/etro/lib/motion";
import { controlSurface } from "@/etro/ui/input";
import {
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxItem,
  ComboboxList,
  ComboboxSeparator,
} from "@/etro/ui/combobox";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** multi-select's words in German, keyed by the English it writes. */
const i18n = defineMessages("multi-select", {
  de: {
    "Selected": "Ausgewählt",
    "Remove {label}": "{label} entfernen",
  },
});

type Origin = { rect: DOMRect; at: number };

/** Where each pointer pick started, by chip key, so its chip can lift out of the list toward the field. */
const PickOrigins = React.createContext<React.RefObject<Map<string, Origin>> | null>(null);

/** How long a recorded pick stays fresh: long enough for the chip to mount, short enough never to be stale. */
const PICK_WINDOW_MS = 600;

/**
 * Picks several values from a filtered list. Each pick becomes a chip in the input: a pointer pick sends the row's
 * words up out of the list to seat as the new chip, and removing a chip while the list is open drops it back to its
 * row. Keyboard picks seat the chip at once.
 */
function MultiSelect<Value>(props: Omit<BaseCombobox.Root.Props<Value, true>, "multiple">) {
  const origins = React.useRef(new Map<string, Origin>());
  return (
    <PickOrigins.Provider value={origins}>
      <BaseCombobox.Root data-slot="multi-select" multiple {...props} inputRef={mergeRefs(unpinHiddenInput, props.inputRef)} />
    </PickOrigins.Provider>
  );
}

type Labelled = { label?: unknown; value?: unknown };

/** The chip text for a value: its `label`, else its `value`, else the value itself. */
export function chipText(value: unknown): string {
  if (value && typeof value === "object") {
    const v = value as Labelled;
    if (v.label != null) return String(v.label);
    if (v.value != null) return String(v.value);
  }
  return String(value);
}

/** A stable key for a value, so a chip keeps its identity while others enter and leave. */
export function chipKey(value: unknown): string {
  if (value && typeof value === "object" && (value as Labelled).value != null) return String((value as Labelled).value);
  return chipText(value);
}

/** A quiet 24px tag in the field, like Tag Input's: the secondary fill, the 4px corner and no line. */
const chipClassName = cn(
  "inline-flex h-6 max-w-full items-center rounded-sm bg-secondary ps-2 text-ui text-secondary-foreground outline-none",
  "data-highlighted:focus-ring-inset focus-visible:focus-ring-inset",
);

/** The box of an element's first line of text, where its words start. */
function textBox(el: Element): DOMRect {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rect = range.getClientRects()[0];
    if (rect) return rect;
  }
  return el.getBoundingClientRect();
}

type ChipShellProps = {
  chipKey: string;
  label: string;
  layout: Transition;
  reduced: boolean;
  children: React.ReactNode;
};

/**
 * One chip. A chip picked with the pointer starts where the row's words were and travels up to its place on the
 * reveal spring; a chip removed while its row is in view travels back down to it. Neighbours slide as chips come
 * and go. While leaving it swaps the live Base UI chip for an inert copy, so keyboard order and removal indexes
 * never count a ghost.
 */
function ChipShell({ chipKey: key, label, layout, reduced, children }: ChipShellProps) {
  const present = useIsPresent();
  const origins = React.useContext(PickOrigins);
  const reveal = useSpring("reveal");
  const shell = React.useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);

  React.useLayoutEffect(() => {
    const origin = origins?.current.get(key);
    origins?.current.delete(key);
    const el = shell.current;
    if (!el || !origin || reduced || performance.now() - origin.at > PICK_WINDOW_MS) return;
    // Line the chip's words up with the row's, then let them travel home.
    const words = textBox(el);
    x.jump(origin.rect.left - words.left);
    y.jump(origin.rect.top - words.top);
    animate(x, 0, reveal);
    animate(y, 0, reveal);
    // Runs once, when the chip mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Leaving: back down to the row it came from when that row is on screen, else a quick fade in place. */
  const leave = (): TargetAndTransition => {
    const el = shell.current;
    const row = el && !reduced ? document.querySelector(`[data-slot=combobox-item][data-chip-key="${CSS.escape(key)}"]`) : null;
    if (!el || !row) return { opacity: 0, transition: { duration: reduced ? 0.1 : 0.12, ease: [...EASE_EXIT] } };
    const from = textBox(el);
    const to = textBox(row);
    return { x: to.left - from.left, y: to.top - from.top, opacity: 0, transition: { ...reveal, opacity: { duration: 0.2, ease: [...EASE_EXIT] } } };
  };

  return (
    <motion.div
      ref={shell}
      layout={!reduced}
      initial={false}
      exit="leave"
      variants={{ leave }}
      transition={{ layout }}
      style={{ x, y }}
      className="relative z-10 flex max-w-full"
    >
      {present ? (
        children
      ) : (
        <span aria-hidden="true" className={chipClassName}>
          <span className="min-w-0 truncate">{label}</span>
          <span className="inline-flex size-6 items-center justify-center">
            <CloseIcon size={14} className="size-3.5" />
          </span>
        </span>
      )}
    </motion.div>
  );
}

type MultiSelectInputProps = BaseCombobox.Input.Props & {
  /** Chip text for a selected value. Defaults to its `label`, then its `value`, then the value itself. */
  getChipLabel?: (value: unknown) => string;
  /** Names the list of chips for screen readers. */
  chipsLabel?: string;
};

function MultiSelectInput({
  className,
  placeholder,
  getChipLabel = chipText,
  chipsLabel: chipsLabelProp,
  ...props
}: MultiSelectInputProps) {
  const t = useEtroMessages(i18n);
  const chipsLabel = chipsLabelProp === undefined ? t("Selected") : chipsLabelProp;
  const paradigm = useParadigm();
  const reduced = paradigm === "reduced";
  const layout = springFor(paradigm, "settle");
  return (
    <BaseCombobox.InputGroup
      data-slot="multi-select-input-group"
      // Drawn like Input: 32px with one row of 24px chips, 2px inside the line, and text where Input's starts.
      className={cn(controlSurface, "flex min-h-8 w-full min-w-0 cursor-text items-center p-0.5", className)}
    >
      <BaseCombobox.Value>
        {(value: unknown[]) => (
          <BaseCombobox.Chips
            data-slot="multi-select-chips"
            aria-label={value.length > 0 ? chipsLabel : undefined}
            className="relative flex w-full min-w-0 flex-wrap items-center gap-1"
          >
            <AnimatePresence initial={false} mode="popLayout">
              {value.map((item) => {
                const label = getChipLabel(item);
                const key = chipKey(item);
                return (
                  <ChipShell key={key} chipKey={key} label={label} layout={layout} reduced={reduced}>
                    <BaseCombobox.Chip data-slot="multi-select-chip" aria-label={label} className={chipClassName}>
                      <span className="min-w-0 truncate">{label}</span>
                      <BaseCombobox.ChipRemove
                        data-slot="multi-select-chip-remove"
                        aria-label={t("Remove {label}", { label })}
                        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:focus-ring-inset"
                      >
                        <CloseIcon size={14} className="size-3.5" aria-hidden="true" />
                      </BaseCombobox.ChipRemove>
                    </BaseCombobox.Chip>
                  </ChipShell>
                );
              })}
            </AnimatePresence>
            <motion.div layout={reduced ? false : "position"} transition={{ layout }} className="flex min-w-28 flex-1">
              <BaseCombobox.Input
                data-slot="multi-select-input"
                placeholder={value.length > 0 ? undefined : placeholder}
                // Its text starts 8px in, where a chip's words do.
                className="h-6 w-full min-w-0 bg-transparent ps-2 pe-1 text-ui text-foreground outline-none selection:bg-selected placeholder:text-muted-foreground pointer-coarse:text-base"
                {...props}
              />
            </motion.div>
          </BaseCombobox.Chips>
        )}
      </BaseCombobox.Value>
    </BaseCombobox.InputGroup>
  );
}

/** A row in the list. A pointer pick records where its words start, so the new chip can lift out from there. */
function MultiSelectItem({ value, onClick, ...props }: React.ComponentProps<typeof ComboboxItem>) {
  const origins = React.useContext(PickOrigins);
  const key = chipKey(value);
  return (
    <ComboboxItem
      value={value}
      data-chip-key={key}
      onClick={(event) => {
        // detail is 0 for a click synthesised from Enter, which seats the chip at once.
        if (event.detail > 0 && !event.currentTarget.hasAttribute("data-selected")) {
          origins?.current.set(key, { rect: textBox(event.currentTarget), at: performance.now() });
        }
        onClick?.(event);
      }}
      {...props}
    />
  );
}

const MultiSelectContent = ComboboxContent;
const MultiSelectList = ComboboxList;
const MultiSelectEmpty = ComboboxEmpty;
const MultiSelectGroup = ComboboxGroup;
const MultiSelectGroupLabel = ComboboxGroupLabel;
const MultiSelectSeparator = ComboboxSeparator;

export {
  MultiSelect,
  MultiSelectContent,
  MultiSelectEmpty,
  MultiSelectGroup,
  MultiSelectGroupLabel,
  MultiSelectInput,
  MultiSelectItem,
  MultiSelectList,
  MultiSelectSeparator,
};
