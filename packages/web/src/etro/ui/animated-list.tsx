"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { AnimatePresence, motion, useIsPresent, type Transition } from "motion/react";
import { EXIT_EASE, springTiming, useFlipOn, useFold } from "@/etro/hooks/use-flip";
import { useSleightSet } from "@/etro/hooks/use-sleight";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { useParadigm, useSpring } from "@/etro/lib/motion";
import type { WorkContext } from "@/etro/lib/sleight";
import { Roll } from "@/etro/ui/roll";
import { useArrive, type Edge, type MoveProps } from "@/etro/lib/moves";
import { cn } from "@/etro/lib/utils";
import { defineMessages, type Translate, translator, useEtroMessages } from "@/etro/lib/etro-locale";

/** animated-list's words in German, keyed by the English it writes. */
const i18n = defineMessages("animated-list", {
  de: {
    "New: {added}": "Neu: {added}",
    "{addedCount} new items. Latest: {added}": "{addedCount} neue Einträge. Neuester: {added}",
    "Removed {rowKey}": "{rowKey} entfernt",
    "Could not remove {rowKey}. It is back.": "{rowKey} konnte nicht entfernt werden. Der Eintrag ist wieder da.",
  },
});

type ListContextValue = {
  announce: (text: string) => void;
  layout: Transition;
  arrive: MoveProps;
};
const ListContext = React.createContext<ListContextValue | null>(null);

/** Joins what arrived in one burst into a single polite announcement. */
export function announcementFor(added: string[], t: Translate = translator(i18n)): string {
  if (added.length === 0) return "";
  if (added.length === 1) return t("New: {added}", { added: added[0] });
  return t("{addedCount} new items. Latest: {added}", { addedCount: added.length, added: added[added.length - 1] });
}

export type AnimatedListProps = React.HTMLAttributes<HTMLElement> & {
  as?: "ul" | "ol" | "div";
  /** Announce items added after the first render through a polite live region. */
  announce?: boolean;
  /** The edge new items arrive from: "top" for a feed that grows at the top, "bottom" for one that grows below. */
  edge?: Edge;
};

/**
 * A list whose items arrive and leave with Etro's shared arrive move while their neighbours reflow on the settle
 * spring, so the gap opens and closes instead of jumping. New items are announced once, politely, in batches.
 */
function AnimatedList({ as = "ul", announce = true, edge = "top", className, children, ...props }: AnimatedListProps) {
  const t = useEtroMessages(i18n);
  const [message, setMessage] = React.useState("");
  const pending = React.useRef<string[]>([]);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ready = React.useRef(false);
  const still = useParadigm() === "reduced";
  const settle = useSpring("settle");
  const arrive = useArrive({ edge });

  React.useEffect(() => {
    // Items present at first render are content, not news.
    const id = setTimeout(() => {
      ready.current = true;
    }, 0);
    return () => {
      clearTimeout(id);
      clearTimeout(timer.current);
    };
  }, []);

  const announceText = React.useCallback(
    (text: string) => {
      if (!announce || !ready.current || !text) return;
      // An item announces once, even if its effect runs twice (React strict mode, remounts).
      if (!pending.current.includes(text)) pending.current.push(text);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const next = announcementFor(pending.current, t);
        pending.current = [];
        // Clearing first makes a repeat of the same text announce again.
        setMessage("");
        requestAnimationFrame(() => setMessage(next));
      }, 160);
    },
    [announce],
  );

  const ctx = React.useMemo<ListContextValue>(
    () => ({ announce: announceText, layout: still ? { duration: 0 } : settle, arrive }),
    [announceText, still, settle, arrive],
  );

  const Tag = as as "ul";
  return (
    <ListContext.Provider value={ctx}>
      <Tag data-slot="animated-list" tabIndex={-1} className={cn("relative outline-none", className)} {...props}>
        {/* A leaving item takes itself out of the flow at once, so its neighbours close the gap while it leaves. */}
        <AnimatePresence initial={false}>
          {children}
        </AnimatePresence>
      </Tag>
      <span role="status" className="sr-only">
        {message}
      </span>
    </ListContext.Provider>
  );
}

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

export type AnimatedListItemProps = Omit<React.HTMLAttributes<HTMLLIElement>, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> & {
  as?: "li" | "div";
  /** What to announce when this item arrives. Defaults to its text. Pass false to stay silent. */
  announcement?: string | false;
  ref?: React.Ref<HTMLLIElement>;
};

function AnimatedListItem({ as = "li", announcement, className, ref, ...props }: AnimatedListItemProps) {
  const ctx = React.useContext(ListContext);
  if (!ctx) throw new Error("AnimatedListItem must be used inside <AnimatedList>");
  const local = React.useRef<HTMLLIElement>(null);
  const present = useIsPresent();
  // On the render it starts to leave, the item is lifted out of the flow where it stands, so its neighbours' layout
  // closes the gap in that same commit. Read here, before the commit, while it is still in place.
  const popped = React.useRef<React.CSSProperties | null>(null);
  if (present) popped.current = null;
  else if (!popped.current && local.current) {
    const el = local.current;
    popped.current = { position: "absolute", top: el.offsetTop, left: el.offsetLeft, width: el.offsetWidth, height: el.offsetHeight, margin: 0 };
  }

  React.useEffect(() => {
    if (announcement === false) return;
    const text = announcement ?? local.current?.textContent?.trim().replace(/\s+/g, " ").slice(0, 120) ?? "";
    ctx.announce(text);
    // Announce on arrival only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Removing the item that holds focus would drop focus on the page. Hand it to a neighbour instead.
  React.useLayoutEffect(() => {
    const el = local.current;
    if (present || !el || !el.contains(document.activeElement)) return;
    const items = [...(el.parentElement?.querySelectorAll<HTMLElement>("[data-slot='animated-list-item']:not([data-exiting])") ?? [])];
    const after = items.find((i) => el.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING);
    const before = [...items].reverse().find((i) => el.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_PRECEDING);
    const target = (after ?? before)?.querySelector<HTMLElement>(FOCUSABLE) ?? (after ?? before) ?? el.parentElement;
    target?.focus({ preventScroll: true });
  }, [present]);

  const MotionTag = (as === "div" ? motion.div : motion.li) as typeof motion.li;
  return (
    <MotionTag
      ref={mergeRefs(local, ref)}
      layout
      data-slot="animated-list-item"
      data-exiting={present ? undefined : ""}
      inert={!present}
      // Arrive slides the item a short way in from the list's growing edge; leave is quicker and goes back out.
      {...ctx.arrive}
      transition={{ layout: ctx.layout }}
      className={cn(className)}
      {...(props as object)}
      style={popped.current ? { ...(props.style as object), ...popped.current } : props.style}
    />
  );
}

/* ---------------------------------------------------------------- rows that follow the server */

export type AnimatedRowsWords<T> = {
  /** The status after a removal, such as "Removed billing-export". */
  removed: (row: T) => string;
  undo: string;
  /** The status when the server refused a removal or an undo; the row is back where it was. */
  failed: (row: T) => string;
  /** The status at rest, such as "6 keys". */
  count: (n: number) => string;
  /** With it, the bar offers gathering: its label, such as "Gather the runs" or "Show all 5 runs". */
  gather?: (gathered: boolean, n: number) => string;
};

export type AnimatedRowsProps<T> = Omit<React.ComponentProps<"ul">, "children"> & {
  /** The rows, from the server. When this changes, every row travels to its new place and new ones unroll. */
  rows: readonly T[];
  /** A stable key for a row. */
  rowKey: (row: T) => string;
  /** Draws one row. `remove` takes it out, running `onRemove`. */
  children: (row: T, actions: { remove: () => void }) => React.ReactNode;
  /** The order, one of the app's own sort choices. */
  sort?: (a: T, b: T) => number;
  /** Which rows show, one of the app's own filter choices. */
  filter?: (row: T) => boolean;
  /** The app's work for a removal. The row leaves at once and comes back if this fails. */
  onRemove?: (row: T, ctx: WorkContext) => Promise<unknown>;
  /** The app's work for an undo. The row returns to its place once this succeeds. */
  onUndo?: (row: T, ctx: WorkContext) => Promise<unknown>;
  /** Rows after the first slide under it and wait as a stack of edges. */
  gathered?: boolean;
  defaultGathered?: boolean;
  onGatheredChange?: (gathered: boolean) => void;
  /** Every word the list says. */
  words?: Partial<AnimatedRowsWords<T>>;
  /** Class names for each row. */
  rowClassName?: string;
};

type Removal<T> = { row: T; key: string; failed: boolean };

/**
 * Rows that follow the server: sorted, sifted, arriving and leaving by transform alone. Each row travels to its new
 * place, the top one first; a new row unrolls from its top edge; a removed one is drawn out where it stood while the
 * rest close over it, and Undo puts it back in its place. Removing and undoing run the app's own work, and a refusal
 * puts the row back. Under reduced motion every change lands at once.
 */
function AnimatedRows<T>({
  rows,
  rowKey,
  children,
  sort,
  filter,
  onRemove,
  onUndo,
  gathered: gatheredProp,
  defaultGathered = false,
  onGatheredChange,
  words: wordsProp,
  rowClassName,
  className,
  ref,
  ...props
}: AnimatedRowsProps<T>) {
  const t = useEtroMessages(i18n);
  const words: AnimatedRowsWords<T> = {
    removed: (r) => t("Removed {rowKey}", { rowKey: rowKey(r) }),
    undo: "Undo",
    failed: (r) => t("Could not remove {rowKey}. It is back.", { rowKey: rowKey(r) }),
    count: (n) => `${n} ${n === 1 ? "row" : "rows"}`,
    ...wordsProp,
  };
  const still = useParadigm() === "reduced";
  const root = React.useRef<HTMLUListElement>(null);
  const [hidden, setHidden] = React.useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = React.useState<Removal<T> | null>(null);
  const work = useSleightSet({ pace: 700, failure: "unwind" }, { name: "Rows" });
  const [ownGathered, setOwnGathered] = React.useState(defaultGathered);
  const gathered = gatheredProp === undefined ? ownGathered : gatheredProp;

  const shown = React.useMemo(() => {
    const out = rows.filter((r) => !hidden.has(rowKey(r)) && (!filter || filter(r)));
    return sort ? [...out].sort(sort) : out;
  }, [rows, hidden, filter, sort, rowKey]);
  const keys = shown.map(rowKey);
  const signature = keys.join("\u0000");

  // Each row's element and its place at rest, for drawing out one that has left.
  const els = React.useRef(new Map<string, HTMLElement>());
  const places = React.useRef(new Map<string, { top: number; left: number; width: number; height: number }>());
  const seen = React.useRef<Set<string> | null>(null);
  useFlipOn(root, [signature], { spring: "glide", stagger: 14 });
  React.useLayoutEffect(() => {
    const list = root.current;
    if (!list) return;
    const now = new Set(keys);
    const before = seen.current;
    seen.current = now;
    if (before && !still && typeof list.animate === "function") {
      // A row that left is drawn out where it stood, as the same element, while the rest close over it.
      for (const key of before) {
        if (now.has(key)) continue;
        const el = els.current.get(key);
        const at = places.current.get(key);
        if (!el || el.isConnected || !at) continue;
        el.setAttribute("aria-hidden", "true");
        el.setAttribute("inert", "");
        el.removeAttribute("data-flip");
        Object.assign(el.style, { position: "absolute", top: `${at.top}px`, left: `${at.left}px`, width: `${at.width}px`, height: `${at.height}px`, margin: "0", pointerEvents: "none" });
        list.append(el);
        const out = el.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.96)" }], { duration: 140, easing: EXIT_EASE, fill: "forwards" });
        out.onfinish = () => el.remove();
        out.oncancel = () => el.remove();
      }
      // A new row unrolls from its top edge.
      const timing = springTiming(list, "unfold");
      for (const key of now) {
        if (before.has(key) || !timing) continue;
        els.current.get(key)?.animate([{ clipPath: "inset(0px 0px 100% 0px round 8px)", opacity: 0.4 }, { clipPath: "inset(0px 0px 0% 0px round 8px)", opacity: 1 }], timing);
      }
    }
    for (const key of now) {
      const el = els.current.get(key);
      if (el) places.current.set(key, { top: el.offsetTop, left: el.offsetLeft, width: el.offsetWidth, height: el.offsetHeight });
    }
    // The rows change with the signature alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, still]);

  // Gathered, each row after the first slides under it, a stack of edges 5px apart.
  React.useLayoutEffect(() => {
    const list = root.current;
    if (!list) return;
    const items = [...list.querySelectorAll<HTMLElement>(":scope > [data-slot=animated-rows-row]")];
    const first = items[0];
    items.forEach((el, i) => {
      if (!gathered || !first || i === 0) {
        el.style.transform = "";
        el.style.removeProperty("--rows-hide");
        return;
      }
      const dy = first.offsetTop - el.offsetTop + Math.min(i, 2) * 5;
      list.style.setProperty("--rows-first", `${first.offsetHeight}px`);
      el.style.transform = `translateY(${dy}px) scaleX(${(1 - Math.min(i, 2) * 0.04).toFixed(3)})`;
      el.style.setProperty("--rows-hide", i > 2 ? "0" : "1");
    });
  }, [gathered, signature]);

  const fold = useFold();
  const setGathered = (next: boolean) => {
    const list = root.current;
    const first = list?.querySelector<HTMLElement>(":scope > [data-slot=animated-rows-row]");
    const commit = () => {
      if (gatheredProp === undefined) setOwnGathered(next);
      onGatheredChange?.(next);
    };
    if (next && list && first) fold.close(list, first.offsetHeight + 10, commit);
    else fold.open(list ?? null, commit);
  };

  const remove = (row: T) => {
    const key = rowKey(row);
    setHidden((h) => new Set(h).add(key));
    setLast({ row, key, failed: false });
    if (!onRemove) return;
    void work.run(key, (ctx) => onRemove(row, ctx)).then((r) => {
      if (r.ok || r.superseded) return;
      // The server refused: the row comes back to its place, and the words say so.
      setHidden((h) => {
        const next = new Set(h);
        next.delete(key);
        return next;
      });
      setLast({ row, key, failed: true });
    });
  };
  const undo = () => {
    if (!last || last.failed) return;
    const { row, key } = last;
    const back = () => {
      setHidden((h) => {
        const next = new Set(h);
        next.delete(key);
        return next;
      });
      setLast(null);
    };
    if (!onUndo) return back();
    void work.run(`undo-${key}`, (ctx) => onUndo(row, ctx)).then((r) => {
      if (r.ok) back();
      else if (!r.superseded) setLast({ row, key, failed: true });
    });
  };

  return (
    <div data-slot="animated-rows" className="grid gap-2">
      <div data-slot="animated-rows-bar" className="flex min-h-7 flex-wrap items-center gap-2 text-ui">
        <span role="status" data-failed={last?.failed ? "" : undefined} className="min-w-0 flex-1 text-muted-foreground data-failed:text-destructive-text">
          {last ? (last.failed ? words.failed(last.row) : words.removed(last.row)) : words.count(shown.length)}
        </span>
        {words.gather && shown.length > 1 ? (
          <button
            type="button"
            data-slot="animated-rows-gather"
            aria-expanded={!gathered}
            onClick={() => setGathered(!gathered)}
            className="inline-flex h-7 cursor-pointer items-center rounded-md border border-input px-2 text-ui font-medium outline-none [-webkit-tap-highlight-color:transparent] [touch-action:manipulation] hover:bg-accent focus-visible:focus-ring pressable"
          >
            <Roll k={gathered ? "spread" : "gather"}>{words.gather(gathered, shown.length)}</Roll>
          </button>
        ) : null}
        {last && !last.failed ? (
          <button
            type="button"
            data-slot="animated-rows-undo"
            onClick={undo}
            className="inline-flex h-7 cursor-pointer items-center rounded-md px-2 text-ui font-medium text-mark outline-none [-webkit-tap-highlight-color:transparent] [touch-action:manipulation] hover:bg-accent focus-visible:focus-ring pressable"
          >
            {words.undo}
          </button>
        ) : null}
      </div>
      <ul
        ref={mergeRefs(root, ref)}
        data-slot="animated-rows-list"
        data-gathered={gathered ? "" : undefined}
        className={cn("relative grid gap-1.5", gathered && "h-[calc(var(--rows-first,2.75rem)+10px)]", className)}
        {...props}
      >
        {shown.map((row, i) => {
          const key = rowKey(row);
          return (
            <li
              key={key}
              ref={(el) => {
                if (el) els.current.set(key, el);
              }}
              data-slot="animated-rows-row"
              data-flip={key}
              aria-hidden={gathered && i > 0 ? true : undefined}
              inert={gathered && i > 0}
              style={{ zIndex: shown.length - i }}
              className={cn(
                "relative origin-bottom transition-[transform,opacity] duration-(--etro-dur-morph) ease-morph reduced:transition-none",
                gathered && i > 2 && "opacity-0",
                gathered && i > 0 && "[&>*]:opacity-0",
                "[&>*]:transition-opacity [&>*]:duration-(--etro-dur-fade)",
                rowClassName,
              )}
            >
              {children(row, { remove: () => remove(row) })}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export { AnimatedList, AnimatedListItem, AnimatedRows };
