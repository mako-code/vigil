"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Combobox as BaseCombobox } from "@base-ui/react/combobox";
import { motion, type MotionValue } from "motion/react";
import { CheckIcon, RefreshIcon } from "@/etro/ui/icons-status";
import { ChevronsUpDownIcon, PlusIcon, CloseIcon } from "@/etro/ui/icons-navigation";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useWarmPortal, type WarmPortal } from "@/etro/lib/warm-portal";
import { useSleight } from "@/etro/hooks/use-sleight";
import type { SleightStatus } from "@/etro/lib/sleight";
import { controlSurface } from "@/etro/ui/input";
import { DrawnAlert, IconSwap, Roll, Spinner } from "@/etro/ui/roll";
import { itemClassName, popupClassName } from "@/etro/ui/select";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** combobox's words in German, keyed by the English it writes. */
const i18n = defineMessages("combobox", {
  de: {
    "{label} was not made": "{label} wurde nicht erstellt",
    "{label} made and chosen": "{label} erstellt und ausgewählt",
    "Searching": "Wird gesucht",
    "Results did not load": "Ergebnisse wurden nicht geladen",
    "Clear": "Klar",
    "Show options": "Optionen anzeigen",
    "Results did not load.": "Ergebnisse wurden nicht geladen.",
    "Try again": "Erneut versuchen",
    "{more} more. Keep typing to narrow.": "{more} weitere. Tippen Sie weiter, um einzugrenzen.",
    "Creating “{label}”": "„{label}“ wird erstellt",
    "“{label}” was not made. Try again.": "„{label}“ wurde nicht erstellt. Versuchen Sie es erneut.",
    "Create “{label}”": "„{label}“ erstellen",
  },
});

/** What the person has typed to filter the list. Empty when the input only shows the chosen item. */
const QueryContext = React.createContext("");

/** The server's search and the Create row, for the parts that draw them. */
type Async = {
  /** True when results come from `load`. */
  remote: boolean;
  search: { status: SleightStatus; value: MotionValue<number>; failed: boolean; shown: number; total: number; retry: () => void };
  create: { status: SleightStatus; value: MotionValue<number>; label: string };
  seal: "done" | "failed" | null;
  announce: string;
};
const AsyncContext = React.createContext<Async | null>(null);
/** The root's idle warm-up, for its content. */
const WarmContext = React.createContext<WarmPortal | null>(null);

/** The Create row's item. It never becomes the value: choosing it runs `onCreate`. */
const CREATE = Symbol.for("etro.combobox.create");
type CreateItem = { [CREATE]: true; label: string; value: string };
export const isCreateItem = (item: unknown): item is CreateItem => typeof item === "object" && item !== null && CREATE in item;

export type ComboboxProps<Value, Multiple extends boolean | undefined = false> = BaseCombobox.Root.Props<Value, Multiple> & {
  /**
   * Asks a server for the items that match what was typed, a short pause after each key. A teal line laps the field's
   * foot while it answers. A newer question drops the one in flight.
   */
  load?: (query: string, signal: AbortSignal) => Promise<Value[]>;
  /** The pause after a key before `load` asks, in ms. Defaults to 140. */
  loadDelay?: number;
  /**
   * Makes a new item from typed words that match nothing, from a Create row at the foot of the list. The row works
   * while this runs, then the new item is chosen, or the row says it was not made.
   */
  onCreate?: (label: string) => Promise<Value>;
};

const labelOf = (item: unknown, toLabel?: (v: never) => string): string => {
  if (isCreateItem(item)) return item.label;
  if (toLabel) return toLabel(item as never);
  if (typeof item === "object" && item !== null && "label" in item) return String((item as { label: unknown }).label);
  return String(item ?? "");
};

/**
 * A text input that filters a list as you type. Pass `items` and render each one in ComboboxList. Pass `load` to ask
 * a server instead, and `onCreate` to make an item from words that match nothing.
 */
function Combobox<Value, Multiple extends boolean | undefined = false>({
  onInputValueChange,
  load,
  loadDelay = 140,
  onCreate,
  ...props
}: ComboboxProps<Value, Multiple>) {
  const tr = useEtroMessages(i18n);
  const [query, setQuery] = React.useState("");
  const [typed, setTyped] = React.useState("");
  const warm = useWarmPortal("combobox");
  const creating = React.useRef(false);
  const [ownOpen, setOwnOpen] = React.useState(props.defaultOpen ?? false);
  const open = props.open ?? ownOpen;
  const [ownValue, setOwnValue] = React.useState<unknown>(props.defaultValue ?? (props.multiple ? [] : null));
  const value = props.value !== undefined ? props.value : ownValue;

  // ---------------------------------------------------------------- the server's search, as a Sleight

  const search = useSleight({ pace: 450 }, { name: load ? "Combobox search" : undefined });
  const [results, setResults] = React.useState<Value[]>([]);
  const [total, setTotal] = React.useState(0);
  const [failed, setFailed] = React.useState(false);
  const limit = props.limit ?? (load ? 8 : -1);
  const ask = React.useCallback(
    (q: string) => {
      if (!load) return;
      setFailed(false);
      void search.run(({ signal }) => load(q, signal)).then((r) => {
        if (!r.ok && r.superseded) return;
        if (r.ok) {
          setResults(limit > 0 ? r.value.slice(0, limit) : r.value);
          setTotal(r.value.length);
        } else setFailed(true);
      });
    },
    // search.run is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [load, limit],
  );
  React.useEffect(() => {
    if (!load || !open) return;
    const t = setTimeout(() => ask(typed), loadDelay);
    return () => clearTimeout(t);
  }, [load, open, typed, loadDelay, ask]);

  // ---------------------------------------------------------------- Create

  const make = useSleight({ pace: 900, failure: "unwind" }, { name: onCreate ? "Combobox create" : undefined });
  const [seal, setSeal] = React.useState<"done" | "failed" | null>(null);
  React.useEffect(() => {
    if (!seal) return;
    const t = setTimeout(() => setSeal(null), 900);
    return () => clearTimeout(t);
  }, [seal]);
  const [announce, setAnnounce] = React.useState("");

  const toLabel = props.itemToStringLabel as ((v: never) => string) | undefined;
  const source = (load ? results : props.items) as readonly unknown[] | undefined;
  const flat = !!source && !source.some((g) => typeof g === "object" && g !== null && "items" in g && Array.isArray((g as { items: unknown }).items));
  const words = typed.trim();
  const exact = !!source && flat && source.some((item) => labelOf(item, toLabel).toLocaleLowerCase() === words.toLocaleLowerCase());
  const canCreate = !!onCreate && flat && words.length > 1 && !exact && !(load && (search.status === "working" || failed));
  const createItem = React.useMemo<CreateItem>(() => ({ [CREATE]: true, label: words, value: `create:${words}` }), [words]);
  const items = canCreate ? [...(source ?? []), createItem] : load ? results : props.items;

  const commit = (next: unknown, details: Parameters<NonNullable<BaseCombobox.Root.Props<Value, Multiple>["onValueChange"]>>[1]) => {
    setOwnValue(next);
    props.onValueChange?.(next as never, details);
  };

  const runCreate = (details: Parameters<NonNullable<BaseCombobox.Root.Props<Value, Multiple>["onValueChange"]>>[1]) => {
    if (!onCreate || make.status === "working") return;
    const label = words;
    void make.run(() => onCreate(label)).then((r) => {
      if (!r.ok) {
        if (!r.superseded) {
          setSeal("failed");
          setAnnounce(tr("{label} was not made", { label }));
        }
        return;
      }
      const made = r.value;
      commit(props.multiple ? [...((value as unknown[]) ?? []), made] : made, details);
      setAnnounce(tr("{label} made and chosen", { label }));
      setSeal("done");
      setResults((cur) => [...cur, made]);
      if (!props.multiple) {
        setOwnOpen(false);
        props.onOpenChange?.(false, details as never);
      }
    });
  };

  const async: Async | null =
    load || onCreate
      ? {
          remote: !!load,
          search: { status: search.status, value: search.value, failed, shown: results.length, total, retry: () => ask(typed) },
          create: { status: make.status, value: make.value, label: words },
          seal,
          announce,
        }
      : null;

  const rootProps = {
    "data-slot": "combobox",
    ...props,
    ...(load || onCreate
      ? {
          items: items as never,
          defaultValue: undefined,
          defaultOpen: undefined,
          limit: load ? -1 : props.limit,
          // The server has filtered already; the Create row always stays.
          filter: load ? null : props.filter === null ? null : (item: unknown, q: string, toString?: (item: unknown) => string) => isCreateItem(item) || (props.filter ? (props.filter as (i: unknown, q: string, s?: unknown) => boolean)(item, q, toString) : labelOf(item, toLabel).toLocaleLowerCase().includes(q.toLocaleLowerCase())),
          itemToStringLabel: ((item: unknown) => labelOf(item, toLabel)) as never,
          isItemEqualToValue: ((a: unknown, b: unknown) => (isCreateItem(a) || isCreateItem(b) ? a === b : props.isItemEqualToValue ? (props.isItemEqualToValue as (x: unknown, y: unknown) => boolean)(a, b) : Object.is(a, b))) as never,
          value: value as never,
          open,
          onOpenChange: (next: boolean, details: BaseCombobox.Root.ChangeEventDetails) => {
            // A press on the Create row keeps the list open, so the row can show its work.
            if (!next && details.reason === "item-press" && creating.current) {
              creating.current = false;
              details.cancel();
              return;
            }
            setOwnOpen(next);
            props.onOpenChange?.(next, details as never);
          },
        }
      : {}),
    onValueChange: (next: unknown, details: BaseCombobox.Root.ChangeEventDetails) => {
      const picked = Array.isArray(next) ? next.some(isCreateItem) : isCreateItem(next);
      if (picked) {
              details.cancel();
              creating.current = true;
              runCreate(details);
              return;
      }
      if (load || onCreate) {
              if (details.reason === "item-press" && next != null) setSeal("done");
              commit(next, details);
      } else props.onValueChange?.(next as never, details);
    },
    onInputValueChange: (value: string, details: BaseCombobox.Root.ChangeEventDetails) => {
      setQuery(details.reason === "input-change" ? value.trim() : "");
      if (details.reason === "input-change") setTyped(value);
      else if (details.reason === "input-clear" || details.reason === "clear-press") setTyped("");
      onInputValueChange?.(value, details);
    },
    inputRef: mergeRefs(unpinHiddenInput, props.inputRef),
  };

  return (
    <QueryContext.Provider value={query}>
      <WarmContext.Provider value={warm}>
        <AsyncContext.Provider value={async}>
          <BaseCombobox.Root {...(rootProps as BaseCombobox.Root.Props<Value, Multiple>)} />
        </AsyncContext.Provider>
      </WarmContext.Provider>
    </QueryContext.Provider>
  );
}

/** A letter without its accents, in lower case, so "sao" finds São the way the filter does. */
const foldChar = (c: string) => c.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** Where `query` matches in `text`, by character, or -1. */
export function matchAt(text: string, query: string): number {
  if (!query) return -1;
  const chars = Array.from(text).map(foldChar);
  if (chars.some((c) => c.length !== 1)) return -1;
  return chars.join("").indexOf(Array.from(query).map(foldChar).join(""));
}

/**
 * An option's label while a query filters the list: the label is muted and the letters that matched step up to
 * full ink and medium weight, each a beat after the one before, in the order they were typed. So every option
 * left in the list shows why it is there. The weight lands at once; only the ink fades in.
 */
function ComboboxMatch({ text }: { text: string }) {
  const query = React.useContext(QueryContext);
  const at = matchAt(text, query);
  if (at < 0) return <>{text}</>;
  const length = Array.from(query).length;
  return (
    <span data-slot="combobox-match" className="text-muted-foreground">
      {Array.from(text).map((ch, i) => {
        const k = i - at;
        const hit = k >= 0 && k < length;
        return (
          <span
            key={i}
            style={hit ? ({ "--match-delay": `${Math.min(k * 15, 60)}ms` } as React.CSSProperties) : undefined}
            className={cn(
              "transition-colors duration-(--etro-dur-fast) ease-out reduced:transition-none",
              hit && "font-medium text-foreground delay-(--match-delay)",
            )}
          >
            {ch}
          </span>
        );
      })}
    </span>
  );
}

/** The clear and open buttons inside the field: a 24px target, rounded by the field's corner less its inset. */
const iconButton = cn(
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none",
  "hover:bg-accent hover:text-foreground focus-visible:focus-ring-inset pressable",
  "[&_svg]:size-3.5",
);

type ComboboxInputProps = Omit<BaseCombobox.Input.Props, "size"> & {
  /** Shows a button that clears the input and the selection once there is something to clear. */
  showClear?: boolean;
  /** Shows a chevron that opens the list without typing. */
  showTrigger?: boolean;
  size?: "sm" | "default";
};

function ComboboxInput({ className, showClear = true, showTrigger = true, size = "default", ...props }: ComboboxInputProps) {
  const t = useEtroMessages(i18n);
  const async = React.useContext(AsyncContext);
  const searching = async?.remote && async.search.status === "working";
  return (
    <BaseCombobox.InputGroup
      data-slot="combobox-input-group"
      data-seal={async?.seal ?? undefined}
      // While the server answers, the field is busy: its lap is the work, not an answer to the key.
      aria-busy={searching || undefined}
      className={cn(controlSurface, "relative flex w-full min-w-0 items-center gap-0.5 pe-0.5", async && "etro-host [--etro-bw:1px] [--etro-r:6px]", size === "sm" ? "min-h-7" : "min-h-8", className)}
    >
      {async ? <span aria-hidden="true" className="etro-seal" /> : null}
      {searching ? <FootLap value={async.search.value} /> : null}
      {async ? (
        <span role="status" className="sr-only">
          {async.announce ||
            (async.remote
              ? async.search.status === "working"
                ? t("Searching")
                : async.search.failed
                  ? t("Results did not load")
                  : `${async.search.total} ${async.search.total === 1 ? "result" : "results"}`
              : "")}
        </span>
      ) : null}
      <BaseCombobox.Input
        aria-busy={searching || undefined}
        data-slot="combobox-input"
        className={cn(
          // The input is as tall as the field. It overlaps the 1px edge above and below, which shows through it.
          "-my-px min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-muted-foreground",
          size === "sm" ? "min-h-7 py-0.5 ps-2" : "min-h-8 py-1 ps-3",
        )}
        {...props}
      />
      {showClear ? (
        <BaseCombobox.Clear
          data-slot="combobox-clear"
          aria-label={t("Clear")}
          className={cn(
            iconButton,
            "[transition:opacity_var(--etro-dur-fast)_ease-out,color_var(--etro-dur-fast)_ease-out,background-color_var(--etro-dur-fast)_ease-out,scale_var(--etro-dur-press)_var(--etro-spring-press)] data-ending-style:scale-90 data-ending-style:opacity-0 data-starting-style:scale-90 data-starting-style:opacity-0",
          )}
        >
          <CloseIcon aria-hidden="true" />
        </BaseCombobox.Clear>
      ) : null}
      {showTrigger ? (
        <BaseCombobox.Trigger data-slot="combobox-trigger" aria-label={t("Show options")} className={iconButton}>
          <ChevronsUpDownIcon aria-hidden="true" />
        </BaseCombobox.Trigger>
      ) : null}
    </BaseCombobox.InputGroup>
  );
}

type ComboboxContentProps = BaseCombobox.Popup.Props &
  Pick<BaseCombobox.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset" | "anchor">;

/** The popup. It grows from the input and never animates its highlight. */
function ComboboxContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  ref,
  ...props
}: ComboboxContentProps) {
  const warm = React.useContext(WarmContext);
  return (
    <BaseCombobox.Portal keepMounted={warm?.keepMounted}>
      <BaseCombobox.Positioner
        className="z-50 outline-none"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
      >
        <BaseCombobox.Popup
          data-slot="combobox-content"
          className={cn(popupClassName, "w-(--anchor-width) max-w-(--available-width)", className)}
          {...props}
          ref={mergeRefs<HTMLDivElement>(warm?.popupRef, ref)}
        />
      </BaseCombobox.Positioner>
    </BaseCombobox.Portal>
  );
}

/**
 * A teal line along the field's foot while the server answers. It follows the search's Sleight: quick at first,
 * slower as it nears the end, and it closes only when the results arrive.
 */
function FootLap({ value }: { value: MotionValue<number> }) {
  return (
    <motion.span
      aria-hidden="true"
      data-slot="combobox-foot-lap"
      className="pointer-events-none absolute inset-x-1.5 -bottom-px h-0.5 origin-left rounded-full bg-signal"
      style={{ scaleX: value }}
    />
  );
}

function ComboboxList({ className, children, ...props }: BaseCombobox.List.Props) {
  const t = useEtroMessages(i18n);
  const async = React.useContext(AsyncContext);
  // The Create row draws itself; every other item goes to the caller's render function.
  const render =
    async && typeof children === "function"
      ? (item: unknown, index: number) => (isCreateItem(item) ? <ComboboxCreateRow key="etro-create" item={item} /> : (children as (item: unknown, index: number) => React.ReactNode)(item, index))
      : children;
  const more = async?.remote ? async.search.total - async.search.shown : 0;
  return (
    <>
      {async?.remote && async.search.failed ? (
        <div data-slot="combobox-notice" role="alert" className="flex items-center gap-2 px-3 py-2 text-ui text-foreground" onMouseDown={(e) => e.preventDefault()}>
          <DrawnAlert className="text-destructive-text" />
          <span className="min-w-0 flex-1">{t("Results did not load.")}</span>
          <button
            type="button"
            onClick={async.search.retry}
            className="pressable inline-flex h-6 shrink-0 touch-manipulation items-center gap-1 rounded-md px-2 text-meta font-medium text-mark outline-none [-webkit-tap-highlight-color:transparent] hover:bg-accent focus-visible:focus-ring-inset"
          >
            <RefreshIcon size={14} className="size-3.5" aria-hidden="true" />
            {t("Try again")}
          </button>
        </div>
      ) : null}
      <BaseCombobox.List
        data-slot="combobox-list"
        className={cn(
          "max-h-[min(var(--available-height),22rem)] scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:p-0",
          className,
        )}
        {...props}
      >
        {render as BaseCombobox.List.Props["children"]}
      </BaseCombobox.List>
      {more > 0 ? (
        <p data-slot="combobox-more" className="border-t border-border px-3 py-2 text-meta text-muted-foreground tabular-nums">
          {t("{more} more. Keep typing to narrow.", { more })}
        </p>
      ) : null}
    </>
  );
}

/** The row that makes a new item from typed words. Its plus turns into the work, then into the outcome. */
function ComboboxCreateRow({ item }: { item: CreateItem }) {
  const t = useEtroMessages(i18n);
  const async = React.useContext(AsyncContext);
  const status = async?.create.status ?? "idle";
  const working = status === "working";
  const label = working ? t("Creating “{label}”", { label: item.label }) : status === "failed" ? t("“{label}” was not made. Try again.", { label: item.label }) : t("Create “{label}”", { label: item.label });
  return (
    <BaseCombobox.Item value={item} data-slot="combobox-create" data-status={status} className={cn(itemClassName, "relative")} aria-busy={working || undefined}>
      <IconSwap k={working ? "work" : status === "failed" ? "failed" : "plus"} size={16} className={cn("text-muted-foreground", status === "failed" && "text-destructive-text")}>
        {working ? <Spinner /> : status === "failed" ? <DrawnAlert /> : <PlusIcon size={16} className="size-4" aria-hidden="true" />}
      </IconSwap>
      <span className="min-w-0 flex-1">
        <Roll k={label}>{label}</Roll>
      </span>
      {working && async ? (
        <motion.span aria-hidden="true" className="pointer-events-none absolute inset-x-2 bottom-0.5 h-px origin-left bg-signal" style={{ scaleX: async.create.value }} />
      ) : null}
    </BaseCombobox.Item>
  );
}

/** A row. Its text children show the letters that match what was typed; other children are left as they are. */
function ComboboxItem({ className, children, ...props }: BaseCombobox.Item.Props) {
  return (
    <BaseCombobox.Item data-slot="combobox-item" className={cn(itemClassName, className)} {...props}>
      {React.Children.map(children, (child) => (typeof child === "string" ? <ComboboxMatch text={child} /> : child))}
      <BaseCombobox.ItemIndicator className="absolute end-2 flex size-4 items-center justify-center text-mark">
        <CheckIcon size={16} className="size-4" aria-hidden="true" />
      </BaseCombobox.ItemIndicator>
    </BaseCombobox.Item>
  );
}

function ComboboxEmpty({ className, children, ...props }: BaseCombobox.Empty.Props) {
  const t = useEtroMessages(i18n);
  const async = React.useContext(AsyncContext);
  // While the server is still answering, nothing has been found yet, so the list says it is searching.
  const searching = async?.remote && async.search.status === "working";
  return (
    <BaseCombobox.Empty
      data-slot="combobox-empty"
      className={cn("px-3 py-2 text-ui text-muted-foreground empty:hidden empty:p-0", className)}
      {...props}
    >
      {searching ? t("Searching") : children}
    </BaseCombobox.Empty>
  );
}

function ComboboxGroup({ className, ...props }: BaseCombobox.Group.Props) {
  return <BaseCombobox.Group data-slot="combobox-group" className={className} {...props} />;
}

function ComboboxGroupLabel({ className, ...props }: BaseCombobox.GroupLabel.Props) {
  return (
    <BaseCombobox.GroupLabel
      data-slot="combobox-group-label"
      className={cn("px-2 pt-2 pb-1 text-meta font-medium text-muted-foreground", className)}
      {...props}
    />
  );
}

function ComboboxSeparator({ className, ...props }: BaseCombobox.Separator.Props) {
  return <BaseCombobox.Separator data-slot="combobox-separator" className={cn("mx-2 my-1 h-px bg-border", className)} {...props} />;
}

function ComboboxLabel({ className, ...props }: BaseCombobox.Label.Props) {
  return (
    <BaseCombobox.Label
      data-slot="combobox-label"
      className={cn("text-ui font-medium text-foreground", className)}
      {...props}
    />
  );
}

const ComboboxCollection = BaseCombobox.Collection;
const ComboboxStatus = BaseCombobox.Status;
const ComboboxValue = BaseCombobox.Value;
const useComboboxFilter = BaseCombobox.useFilter;

export {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxMatch,
  ComboboxSeparator,
  ComboboxStatus,
  ComboboxValue,
  useComboboxFilter,
};
