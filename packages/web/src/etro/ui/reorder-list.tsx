"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Reorder, motion, useDragControls } from "motion/react";
import { ChevronDownIcon, ChevronUpIcon, GripVerticalIcon } from "@/etro/ui/icons-navigation";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { useReducedMotion } from "@/etro/hooks/use-reduced-motion";
import { useSpring } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** reorder-list's words in German, keyed by the English it writes. */
const i18n = defineMessages("reorder-list", {
  de: {
    "Lifted {value}, {position}. Arrow keys move it, Space drops it, Escape cancels.": "{value} angehoben, {position}. Pfeiltasten verschieben, Leertaste legt ab, Escape bricht ab.",
    "Dropped {value} at {position}.": "{value} bei {position} abgelegt.",
    "Cancelled. {value} is back at {position}.": "Abgebrochen. {value} ist wieder bei {position}.",
    "Moved {value} to {position}.": "{value} nach {position} verschoben.",
    "Drag a handle, or focus an item and press Space to lift it, the arrow keys to move it and Space to drop it.": "Ziehen Sie einen Griff oder fokussieren Sie einen Eintrag und drücken Sie die Leertaste zum Anheben, die Pfeiltasten zum Verschieben und die Leertaste zum Ablegen.",
    "Move {label} up": "{label} nach oben",
    "Move {label} down": "{label} nach unten",
  },
});

/** `values` with the item at `from` moved to `to`. */
export function moveItem<T>(values: readonly T[], from: number, to: number): T[] {
  const next = [...values];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}

/** "position 2 of 5" for the item at `index`. */
export const position = (index: number, count: number) => `position ${index + 1} of ${count}`;

type ListContextValue<T> = {
  values: readonly T[];
  getLabel: (value: T) => string;
  hintId: string;
  lifted: T | null;
  reorder: (next: T[], moved: T) => void;
  onLift: (value: T) => void;
  onDrop: (value: T) => void;
  onCancel: (value: T) => void;
  onDragStart: (value: T) => void;
  onDragEnd: (value: T) => void;
};

const ListContext = React.createContext<ListContextValue<unknown> | null>(null);

function useList<T>() {
  const ctx = React.useContext(ListContext) as ListContextValue<T> | null;
  if (!ctx) throw new Error("ReorderItem must be inside ReorderList");
  return ctx;
}

export type ReorderListProps<T> = Omit<React.ComponentProps<"ul">, "onReorder" | "children"> & {
  values: T[];
  onReorder: (values: T[]) => void;
  /** Spoken in announcements, such as the task's title. */
  getLabel: (value: T) => string;
  /** Names the list. */
  label: string;
  /** Visible instructions, linked to every item. Pass null to keep them for screen readers only. */
  hint?: React.ReactNode | null;
  children: React.ReactNode;
};

/**
 * A list people put in order. Drag an item by its handle and it follows the pointer while the others make room on
 * the settle spring. From the keyboard, Space lifts the focused item, the arrow keys move it one place with no
 * glide, Space drops it and Escape puts it back; every step is announced with its position. Move buttons do the
 * same for a single tap.
 */
function ReorderList<T>({ values, onReorder, getLabel, label, hint, className, children, ...props }: ReorderListProps<T>) {
  const t = useEtroMessages(i18n);
  const hintId = React.useId();
  const announce = useAnnounce({ interval: 300 });
  const [lifted, setLifted] = React.useState<T | null>(null);
  const liftedRef = React.useRef<{ value: T; from: number } | null>(null);
  const dragRef = React.useRef<{ value: T; from: number } | null>(null);
  const latest = React.useRef(values);
  React.useEffect(() => {
    latest.current = values;
  });

  const count = values.length;
  const ctx: ListContextValue<T> = {
    values,
    getLabel,
    hintId,
    lifted,
    reorder: (next, moved) => {
      latest.current = next;
      onReorder(next);
      // Keyboard moves speak each new place. Pointer drags speak once, when they end.
      if (liftedRef.current?.value === moved) announce(`${getLabel(moved)}, ${position(next.indexOf(moved), next.length)}`);
    },
    onLift: (value) => {
      const from = latest.current.indexOf(value);
      liftedRef.current = { value, from };
      setLifted(value);
      announce(t("Lifted {value}, {position}. Arrow keys move it, Space drops it, Escape cancels.", { value: getLabel(value), position: position(from, count) }));
    },
    onDrop: (value) => {
      liftedRef.current = null;
      setLifted(null);
      announce(t("Dropped {value} at {position}.", { value: getLabel(value), position: position(latest.current.indexOf(value), count) }));
    },
    onCancel: (value) => {
      const from = liftedRef.current?.from ?? latest.current.indexOf(value);
      liftedRef.current = null;
      setLifted(null);
      announce(t("Cancelled. {value} is back at {position}.", { value: getLabel(value), position: position(from, count) }));
    },
    onDragStart: (value) => {
      dragRef.current = { value, from: latest.current.indexOf(value) };
    },
    onDragEnd: (value) => {
      const start = dragRef.current;
      dragRef.current = null;
      const to = latest.current.indexOf(value);
      if (start && start.from !== to) announce(t("Moved {value} to {position}.", { value: getLabel(value), position: position(to, count) }));
    },
  };

  return (
    <ListContext.Provider value={ctx as ListContextValue<unknown>}>
      <div data-slot="reorder-list" className="grid gap-3">
        <Reorder.Group
          as="ul"
          axis="y"
          values={values}
          onReorder={(next: T[], moved: T) => ctx.reorder(next, moved)}
          aria-label={label}
          className={cn("relative grid gap-2", className)}
          {...(props as object)}
        >
          {children}
        </Reorder.Group>
        <p id={hintId} data-slot="reorder-list-hint" className={cn("text-meta text-muted-foreground", hint === null && "sr-only")}>
          {hint ?? t("Drag a handle, or focus an item and press Space to lift it, the arrow keys to move it and Space to drop it.")}
        </p>
      </div>
    </ListContext.Provider>
  );
}

export type ReorderItemProps<T> = {
  value: T;
  className?: string;
  children: React.ReactNode;
};

function ReorderItem<T>({ value, className, children }: ReorderItemProps<T>) {
  const t = useEtroMessages(i18n);
  const list = useList<T>();
  const controls = useDragControls();
  const reduced = useReducedMotion();
  const settle = useSpring("settle");
  const follow = useSpring("follow");
  const press = useSpring("press");
  const index = list.values.indexOf(value);
  const count = list.values.length;
  const label = list.getLabel(value);
  const isLifted = list.lifted === value;
  // Neighbours make room on the settle spring. A keyboard move is a key press, so it lands at once, with no glide.
  const transition = list.lifted !== null ? { duration: 0 } : settle;
  // A dragged row is in the hand: it lets go on follow, which never overshoots.
  const spring = "type" in follow && follow.type === "spring" ? follow : null;

  const move = (to: number) => list.reorder(moveItem(list.values, index, to), value);

  return (
    <Reorder.Item
      as="li"
      value={value}
      dragListener={false}
      dragControls={controls}
      transition={transition}
      dragTransition={spring ? { bounceStiffness: spring.stiffness, bounceDamping: spring.damping } : undefined}
      initial="rest"
      animate="rest"
      whileDrag="lifted"
      // The lift answers the press on the press spring.
      variants={{ rest: { scale: 1, transition: press }, lifted: { scale: reduced ? 1 : 1.02, transition: press } }}
      aria-describedby={list.hintId}
      data-slot="reorder-item"
      data-lifted={isLifted || undefined}
      onDragStart={() => list.onDragStart(value)}
      onDragEnd={() => list.onDragEnd(value)}
      onKeyDown={(e: React.KeyboardEvent<HTMLLIElement>) => {
        // Mirrors Motion's own keyboard grab, which runs right after this, so the lift can be announced.
        if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === " " && !e.repeat) {
          if (isLifted) list.onDrop(value);
          else list.onLift(value);
        } else if (e.key === "Escape" && isLifted) list.onCancel(value);
      }}
      onBlur={() => {
        if (isLifted) list.onDrop(value);
      }}
      className={cn(
        "group/item relative flex items-center gap-1 rounded-xl border border-border bg-card text-card-foreground outline-none select-none",
        // A lifted row is the one you chose: its line takes the touch.
        "focus-visible:focus-ring data-lifted:z-10 data-lifted:border-mark data-lifted:ring-1 data-lifted:ring-mark",
        className,
      )}
    >
      {/* While it is held, the row floats: a float shadow fades in under it, and goes again on the drop. */}
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] shadow-float"
        variants={{ rest: { opacity: 0, transition: press }, lifted: { opacity: 1, transition: press } }}
      />
      <span
        aria-hidden="true"
        data-slot="reorder-handle"
        onPointerDown={(e) => {
          e.preventDefault();
          controls.start(e);
        }}
        className="grid h-full min-h-11 w-9 shrink-0 cursor-grab touch-none place-items-center self-stretch rounded-s-xl text-muted-foreground hover:text-foreground active:cursor-grabbing"
      >
        <GripVerticalIcon size={16} className="size-4" />
      </span>
      <div className="min-w-0 flex-1 py-3 pe-4">{children}</div>
      <span
        data-slot="reorder-move"
        className={cn(
          "absolute inset-y-1 end-1 flex items-center gap-0.5 rounded-e-md bg-card ps-1 opacity-0 transition-opacity duration-(--etro-dur-fast)",
          "group-hover/item:opacity-100 group-focus-within/item:opacity-100 group-data-lifted/item:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <MoveButton label={t("Move {label} up", { label })} disabled={index <= 0} onClick={() => move(index - 1)}>
          <ChevronUpIcon />
        </MoveButton>
        <MoveButton label={t("Move {label} down", { label })} disabled={index >= count - 1} onClick={() => move(index + 1)}>
          <ChevronDownIcon />
        </MoveButton>
      </span>
    </Reorder.Item>
  );
}

/** Tap targets for a single pointer. Keyboard users have Space and the arrows on the item, so these skip the tab order. */
function MoveButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground pressable disabled:pointer-events-none disabled:opacity-30 [&_svg]:size-4"
    >
      {children}
    </button>
  );
}

export { ReorderItem, ReorderList };
