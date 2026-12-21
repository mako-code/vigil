"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  flexRender,
  useTable,
  type Cell,
  type Column,
  type ColumnDef,
  type Row,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Updater,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Menu } from "@base-ui/react/menu";
import { motion } from "motion/react";
import { ArrowDownIcon, ArrowUpIcon } from "@/etro/ui/icons-direction";
import { CheckIcon, RefreshIcon, AlertIcon } from "@/etro/ui/icons-status";
import { ChevronLeftIcon, ChevronRightIcon, ChevronsUpDownIcon } from "@/etro/ui/icons-navigation";
import { ColumnsIcon, GroupIcon } from "@/etro/ui/icons-view";
import { MoreIcon } from "@/etro/ui/icons-actions";
import { PinIcon, UnpinIcon } from "@/etro/ui/icons-toggles";
import { cn } from "@/etro/lib/utils";
import { useParadigm } from "@/etro/lib/motion";
import { useDebouncedValue } from "@/etro/hooks/use-debounced-value";
import { flip, measure, translateOf, EXIT_EASE, springTiming, useUnfoldIn, type FlipSnapshot } from "@/etro/hooks/use-flip";
import { useSeal, useSleight } from "@/etro/hooks/use-sleight";
import { Button } from "@/etro/ui/button";
import { Checkbox } from "@/etro/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/etro/ui/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@/etro/ui/native-select";
import { Patina } from "@/etro/ui/patina";
import { RollNumber } from "@/etro/ui/roll";
import { SearchInput } from "@/etro/ui/search-input";
import { StatusMark, type MarkStatus } from "@/etro/ui/status-mark";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/etro/ui/table";
import { defineMessages, type Translate, translator, useEtroMessages } from "@/etro/lib/etro-locale";

/** data-table's words in German, keyed by the English it writes. English lists only its plural forms. */
const i18n = defineMessages("data-table", {
  en: {
    "{count} results for {settledQuery}": { one: "{count} result for {settledQuery}", other: "{count} results for {settledQuery}" },
  },
  de: {
    "Sorting cleared": "Sortierung aufgehoben",
    "Sorted by {map}": "Sortiert nach {map}",
    "Search": "Suchen",
    "Nothing matches “{q}”.": "Nichts passt zu „{q}“.",
    "Select all rows": "Alle Zeilen auswählen",
    "Select all rows on this page": "Alle Zeilen auf dieser Seite auswählen",
    "Select {value}": "{value} auswählen",
    "The server could not sort that way. The rows are back in their earlier order.": "Der Server konnte so nicht sortieren. Die Zeilen stehen wieder in der vorherigen Reihenfolge.",
    "{count} results for {settledQuery}": { one: "{count} Ergebnis für {settledQuery}", other: "{count} Ergebnisse für {settledQuery}" },
    "Search cleared": "Suche zurückgesetzt",
    "{name} pinned to the start": "{name} an den Anfang angeheftet",
    "{name} unpinned": "{name} gelöst",
    "Grouped by {name}": "Gruppiert nach {name}",
    "Grouping cleared": "Gruppierung aufgehoben",
    "Page {index} of {pageCount}": "Seite {index} von {pageCount}",
    "Columns": "Spalten",
    "Show columns": "Spalten anzeigen",
    "Sort by": "Sortieren nach",
    "As listed": "Wie aufgeführt",
    "{value}. Reverse the order": "{value}. Reihenfolge umkehren",
    "Descending": "Absteigend",
    "Ascending": "Aufsteigend",
    "Confirming the order with the server": "Reihenfolge wird mit dem Server abgestimmt",
    "No rows yet.": "Noch keine Zeilen.",
    "{selectedCount} of {rowCount} selected · ": "{selectedCount} von {rowCount} ausgewählt · ",
    "Rows {firstRow}–{lastRow} of {filteredCount}": "Zeilen {firstRow}–{lastRow} von {filteredCount}",
    "No rows": "Keine Zeilen",
    "{caption} pages": "{caption}, Seiten",
    "Previous page": "Vorherige Seite",
    "Page {pageIndex} of {pageCount}": "Seite {pageIndex} von {pageCount}",
    "Next page": "Nächste Seite",
    "{name} column options": "Spaltenoptionen für {name}",
    "Sort ascending": "Aufsteigend sortieren",
    "Sort descending": "Absteigend sortieren",
    "Unpin column": "Spalte lösen",
    "Pin to the start": "An den Anfang heften",
    "Stop grouping": "Gruppierung aufheben",
    "Group by {name}": "Nach {name} gruppieren",
    "Resize {name}": "Größe von {name} ändern",
    "selected": "ausgewählt",
    "{value} details for {label}": "{value} Details für {label}",
    "Hide": "Ausblenden",
    "Show": "Anzeigen",
    "Loading rows": "Zeilen werden geladen",
    "Nothing was changed. The rows are still on the server.": "Nichts wurde geändert. Die Zeilen sind weiterhin auf dem Server.",
    "Try again": "Erneut versuchen",
  },
});

/**
 * The features every data table registers. Keep column definitions typed against these, through
 * `createDataTableColumns<Row>()`, so sorting, filtering, visibility, selection and pagination options are
 * all available on them.
 */
export const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic, datetime: sortFn_datetime, text: sortFn_text },
  columnFilteringFeature,
  globalFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  filterFns: { includesString: filterFn_includesString },
  columnVisibilityFeature,
  rowSelectionFeature,
  rowPaginationFeature,
  paginatedRowModel: createPaginatedRowModel(),
});

export type DataTableFeatures = typeof dataTableFeatures;
export type DataTableColumn<TData extends RowData> = ColumnDef<DataTableFeatures, TData, any>;

/** What a column's `meta` may say to the table. */
export type DataTableColumnMeta<TData = unknown> = {
  /** Right-aligns the column and sets its figures tabular. */
  align?: "right";
  /** The column's width in px, once the table holds widths (resizable or pinned columns, or the virtual window). */
  width?: number;
  /** The narrowest a seam can make it, in px. Defaults to 80. */
  minWidth?: number;
  /** The value rows group by under this column. A column with one can be grouped from its header menu. */
  groupValue?: (row: TData) => string;
  /** Hides the column while the table is narrower than this many px, as on a phone. Stacked cards show it again. */
  hideBelow?: number;
  /** Leaves the column out of the cards while rows stack. */
  hideStacked?: boolean;
  /** Lets the column's cells wrap onto more lines instead of staying on one. */
  wrap?: boolean;
  /** The column's name beside each value when rows stack, for a column whose header is not words. */
  label?: string;
};

/** The words a column goes by beside its value when rows stack: its label, or its string header, or none. */
function stackLabel(column: { columnDef: { header?: unknown; meta?: unknown } }): string {
  const meta = (column.columnDef.meta ?? {}) as DataTableColumnMeta;
  return meta.label ?? (typeof column.columnDef.header === "string" ? column.columnDef.header : "");
}

const q = (v: string) => v.replace(/["\\]/g, "\\$&");

/**
 * A wrapping cell lets the link buttons in it wrap too: a name that is a link breaks onto more lines with the cell. A
 * link button is found by its variant and size, which it keeps whatever part's slot it carries, such as a trigger's.
 */
const WRAP_LINKS =
  "[&_[data-variant=link][data-size]]:h-auto [&_[data-variant=link][data-size]]:min-h-6 [&_[data-variant=link][data-size]]:min-w-0 [&_[data-variant=link][data-size]]:shrink [&_[data-variant=link][data-size]]:justify-start [&_[data-variant=link][data-size]]:text-left [&_[data-variant=link][data-size]]:whitespace-normal [&_[data-variant=link][data-size]]:break-words";

/**
 * The table's phone form, as rules for its own container: columns that hide below a width, and rows that stack into
 * cards below `stackBelow`, the row's name first and each value under its column's name. Nothing is measured, so the
 * first paint is already the phone's.
 */
export function phoneRules(
  scope: string,
  columns: readonly { id: string; hideBelow?: number; hideStacked?: boolean; label?: string }[],
  { stackBelow, headerId, select, widths, windowed = false }: { stackBelow?: number; headerId?: string; select: boolean; widths: boolean; windowed?: boolean },
): string {
  const at = `[data-dt="${q(scope)}"]`;
  const out: string[] = [];
  const name = `dt-${scope}`;
  columns.forEach((c, i) => {
    if (!c.hideBelow || c.id === SELECT_ID) return;
    // A column hides only while the rows are a table. Stacked rows give each value its own line, so the card shows
    // it again; a column that would hide only below the stack width never hides (hideStacked hides it in the cards).
    if (stackBelow && c.hideBelow <= stackBelow) return;
    const rest = columns.map((_x, j) => (j === i ? "0px" : `var(--dt-w-${j})`)).join(" + ");
    const query = stackBelow ? `(width >= ${stackBelow}px) and (width < ${c.hideBelow}px)` : `(width < ${c.hideBelow}px)`;
    out.push(`@container ${name} ${query} { ${at} [data-col="${q(c.id)}"] { display: none; }${widths ? ` ${at} table { --dt-w-${i}: 0px; --dt-total: calc(${rest}); }` : ""} }`);
  });
  if (stackBelow) {
    const shown = columns.filter((c) => !c.hideStacked || c.id === SELECT_ID || c.id === headerId);
    const ends = shown.filter((c) => c.id !== SELECT_ID && c.id !== headerId && !c.label);
    const gone = columns.filter((c) => !shown.includes(c));
    // A virtual window's spacer rows keep their heights; every other row stacks.
    const tr = `${at} tbody > tr:not([data-slot="data-table-spacer"])`;
    const cell = `${tr} > td, ${tr} > th`;
    const rules = [
      // A virtual window keeps its scroll box: the rows stack inside it and are measured as they draw.
      windowed ? "" : `${at} [data-slot="table-container"] { overflow: visible; }`,
      `${at} table { display: block; width: 100% !important; }`,
      `${at} thead, ${at} colgroup { display: none; }`,
      `${at} [data-slot="data-table-stack-sort"] { display: flex; }`,
      `${at} tbody { display: block; }`,
      `${tr} { display: grid; grid-template-columns: auto minmax(0, 1fr)${" auto".repeat(ends.length)}; column-gap: 0.75rem; row-gap: 0.375rem; padding: 0.625rem 1rem; border-bottom: 1px solid var(--border);${windowed ? " height: auto !important;" : ""} }`,
      `${tr}:last-child { border-bottom: 0; }`,
      `${cell} { display: block; grid-column: 1 / -1; padding: 0; border: 0; height: auto; min-width: 0; position: static; text-align: start; white-space: normal; overflow-wrap: break-word; }`,
      `:is(${cell}) [data-variant="link"][data-size] { height: auto; min-height: 1.5rem; min-width: 0; flex-shrink: 1; justify-content: flex-start; text-align: start; white-space: normal; overflow-wrap: break-word; }`,
      // Label and value start on one 20px line: a baseline set by a value's leading icon lifted it above the label.
      `${tr} > td[data-label] { display: grid; grid-template-columns: minmax(5.5rem, 35%) minmax(0, 1fr); column-gap: 0.75rem; align-items: start; }`,
      `${tr} > td[data-label]::before { content: attr(data-label); color: var(--muted-foreground); font-size: var(--text-meta, 0.75rem); line-height: 1.25rem; }`,
      `${tr} > td[data-col="${SELECT_ID}"] { grid-column: 1; grid-row: 1; display: flex; align-items: center; }`,
      headerId ? `${tr} > td[data-col="${q(headerId)}"] { grid-column: ${select ? "2" : "1 / 3"}; grid-row: 1; display: block; font-weight: 500; }` : "",
      ...ends.map((c, k) => `${tr} > td[data-col="${q(c.id)}"] { grid-column: ${3 + k}; grid-row: 1; display: flex; align-items: center; justify-content: flex-end; }`),
      // :is() outranks td[data-label]'s grid, so a labelled column hides too.
      ...gone.map((c) => `${tr} > [data-col="${q(c.id)}"]:is(td, th, [data-label]) { display: none; }`),
    ].filter(Boolean);
    out.push(`@container ${name} (width < ${stackBelow}px) { ${rules.join(" ")} }`);
  }
  return out.join("\n");
}

/** A short hash of the rules, so a change of rules is a new stylesheet. */
function hashOf(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (h * 33) ^ text.charCodeAt(i);
  return (h >>> 0).toString(36);
}

/** A column helper bound to the data table's features. */
export const createDataTableColumns = <TData extends RowData>() => createColumnHelper<DataTableFeatures, TData>();

/** The words a column goes by: its string header, or its id. */
function columnName<TData extends RowData>(column: Column<DataTableFeatures, TData, unknown>) {
  const header = column.columnDef.header;
  return typeof header === "string" ? header : column.id;
}

/** "Sorted by Plan, ascending, then MRR, descending", or "Sorting cleared". */
export function describeSorting(sorting: SortingState, nameOf: (id: string) => string, t: Translate = translator(i18n)) {
  if (!sorting.length) return t("Sorting cleared");
  return t("Sorted by {map}", { map: sorting.map((s) => `${nameOf(s.id)}, ${s.desc ? "descending" : "ascending"}`).join(", then ") });
}

export type DataTableVirtual = {
  /** The height of the table's scroll box, such as 520 or "60svh". Defaults to 520. */
  height?: number | string;
  /** Each row's height in px. Defaults to 40. */
  rowHeight?: number;
  /** Rows drawn beyond each edge of the view. Defaults to 6. */
  overscan?: number;
};

export type DataTableProps<TData extends RowData> = {
  columns: Array<DataTableColumn<TData>>;
  data: TData[];
  /** A stable id per row, so selection and motion follow rows through sorting and paging. */
  getRowId: (row: TData) => string;
  /** The table's caption. Also names the selection checkboxes and announcements. */
  caption: string;
  /** Words for one row, used to name its checkbox, such as the customer name. */
  getRowLabel?: (row: TData) => string;
  /** Adds a checkbox column. Shift-click selects a range. */
  selectable?: boolean;
  pageSize?: number;
  searchLabel?: string;
  /** Shown in the body when nothing matches the search. */
  emptyMessage?: (query: string) => React.ReactNode;
  /** Extra toolbar content, such as actions for the selected rows. */
  actions?: (selected: TData[]) => React.ReactNode;
  className?: string;
  /** Classes for the table's scroll container, such as a max height. */
  containerClassName?: string;
  /** The sort the table opens with, such as `[{ id: "mrr", desc: true }]`. People can change it from the headers. */
  defaultSorting?: SortingState;

  /** The sort, held by you. Pair it with `onSortingChange`. */
  sorting?: SortingState;
  onSortingChange?: (sorting: SortingState) => void;
  /**
   * The server's answer to a new sort. The rows move at once, and a teal line laps under the sorted header until it
   * answers. If it rejects, the rows glide back to their earlier order and the table says why.
   */
  confirmSort?: (sorting: SortingState, signal: AbortSignal) => Promise<void>;
  /** The chosen rows by id, held by you. Pair it with `onRowSelectionChange`. */
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: (selection: RowSelectionState) => void;
  /**
   * Draws only the rows in view, inside a scroll box of its own, in place of pages. Every row is then one scroll away,
   * so a thousand rows scroll like ten.
   */
  virtual?: boolean | DataTableVirtual;
  /** The column whose `meta.groupValue` groups the rows. Pair it with `onGroupByChange`. */
  groupBy?: string | null;
  defaultGroupBy?: string | null;
  onGroupByChange?: (id: string | null) => void;
  /** A summary beside each group's count, such as its total. */
  groupSummary?: (rows: TData[], group: string) => React.ReactNode;
  /** Columns pinned to the start as the table opens. Pinned columns stay in view as the table scrolls sideways. */
  defaultPinned?: string[];
  /**
   * Columns pinned to the end, such as a row's actions: they ride at the table's end and stay in view while the rest
   * scrolls sideways under them, so a row's actions are never out of reach on a narrow screen.
   */
  pinEnd?: string[];
  /** Each header's menu can pin and unpin its column. */
  pinnable?: boolean;
  /** Each header ends in a seam that drags, or takes arrow keys, to resize its column. */
  resizable?: boolean;
  /** A row's details. Each row gains a chevron, and its details open under it. */
  renderExpanded?: (row: TData) => React.ReactNode;
  /** The rows whose details are open, by id, held by you, so a link can open a row. Pair it with `onExpandedChange`. */
  expanded?: string[];
  /** The rows whose details are open as the table first draws. */
  defaultExpanded?: string[];
  /** Called with the open rows' ids when a chevron opens or closes one. */
  onExpandedChange?: (expanded: string[]) => void;
  /** The column that names a row: it carries the chevron, the status and the patina. Defaults to the first column. */
  rowHeader?: string;
  /** When a row arrived or last changed, in ms since the epoch. A fresh row carries Patina's teal line, fading with age. */
  rowTime?: (row: TData) => number | null | undefined;
  /** A row's run state, shown as a status mark beside its name, such as `running` while it saves. */
  rowStatus?: (row: TData) => MarkStatus | undefined;
  /** Shows the search field. Defaults to true; turn it off when a facet bar or a query field filters the rows. */
  search?: boolean;
  /** Shows the Columns menu. Defaults to true. */
  columnsMenu?: boolean;
  /** Draws placeholder rows while the first rows load. */
  loading?: boolean;
  /** Shown in place of the rows when they could not be loaded. */
  error?: string | null;
  onRetry?: () => void;
  /** Sits under the rows, inside the table's frame: the place for a bulk action bar. */
  foot?: React.ReactNode;
  /** The names of the rows, such as ["member", "members"], for counts. Defaults to ["row", "rows"]. */
  noun?: [one: string, many: string];
  /**
   * Below this width in px, rows stack into cards: the row's name first, then each value under its column's name.
   * Columns with no words for a header ride at the end of the first line. With `virtual`, the stacked rows scroll in
   * the window and each is measured as it draws. Sorting moves to a Sort by control above the rows while they stack.
   */
  stackBelow?: number;
};

type DtRow<TData extends RowData> = Row<DataTableFeatures, TData>;
type Item<TData extends RowData> =
  | { kind: "group"; key: string; label: string; rows: DtRow<TData>[] }
  | { kind: "row"; key: string; row: DtRow<TData> }
  | { kind: "detail"; key: string; row: DtRow<TData> };

const SELECT = "select";
const SELECT_ID = SELECT;
const metaOf = <TData,>(column: { columnDef: { meta?: unknown } }) => (column.columnDef.meta ?? {}) as DataTableColumnMeta<TData>;

function without<T>(set: ReadonlySet<T>, v: T): Set<T> {
  const next = new Set(set);
  next.delete(v);
  return next;
}
const resolve = <T,>(u: Updater<T>, old: T): T => (typeof u === "function" ? (u as (o: T) => T)(old) : u);

/** Rows grouped by `groupValue`, in the order of their first row, with a group's rows hidden while it is folded. */
export function groupItems<TData extends RowData>(rows: DtRow<TData>[], groupValue: ((row: TData) => string) | undefined, collapsed: ReadonlySet<string>, expanded: ReadonlySet<string>, detail: boolean): Item<TData>[] {
  const out: Item<TData>[] = [];
  const push = (row: DtRow<TData>) => {
    out.push({ kind: "row", key: row.id, row });
    if (detail && expanded.has(row.id)) out.push({ kind: "detail", key: `detail:${row.id}`, row });
  };
  if (!groupValue) {
    rows.forEach(push);
    return out;
  }
  const groups = new Map<string, DtRow<TData>[]>();
  for (const row of rows) {
    const g = groupValue(row.original);
    const list = groups.get(g);
    if (list) list.push(row);
    else groups.set(g, [row]);
  }
  for (const [label, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push({ kind: "group", key: `group:${label}`, label, rows: list });
    if (!collapsed.has(label)) list.forEach(push);
  }
  return out;
}

/**
 * A data table on TanStack Table: search, sorting, column visibility, row selection and pagination, all
 * with the keyboard. When the order changes, from a header or from new data, rows glide from their old places to
 * their new ones, and a new sort is announced once.
 *
 * For records at scale it adds, each as a prop: a virtual window in place of pages; groups that fold, each with a
 * rolling count; columns pinned to the start, with a hairline once the table scrolls sideways; seams that resize a
 * column while a lavender line traces down the table and the width rolls beside it; rows whose details open under
 * them; a sort the server confirms while a teal line laps under its header, gliding back if it refuses; and Patina
 * on fresh rows.
 */
function DataTable<TData extends RowData>({
  columns,
  data: dataProp,
  getRowId,
  caption,
  getRowLabel,
  selectable = false,
  pageSize = 10,
  searchLabel: searchLabelProp,
  emptyMessage: emptyMessageProp,
  actions,
  className,
  containerClassName,
  defaultSorting,
  sorting: sortingProp,
  onSortingChange,
  confirmSort,
  rowSelection,
  onRowSelectionChange,
  virtual,
  groupBy: groupByProp,
  defaultGroupBy = null,
  onGroupByChange,
  groupSummary,
  defaultPinned,
  pinEnd,
  pinnable = false,
  resizable = false,
  renderExpanded,
  expanded: expandedProp,
  defaultExpanded,
  onExpandedChange,
  rowHeader,
  rowTime,
  rowStatus,
  search = true,
  columnsMenu = true,
  loading = false,
  error = null,
  onRetry,
  foot,
  noun = ["row", "rows"],
  stackBelow,
}: DataTableProps<TData>) {
  const tr = useEtroMessages(i18n);
  const searchLabel = searchLabelProp === undefined ? tr("Search") : searchLabelProp;
  const emptyMessage = emptyMessageProp ?? ((q) => tr("Nothing matches “{q}”.", { q }));
  const reduced = useParadigm() === "reduced";
  // New rows from outside, such as a facet chip's filter, render in a pass that yields, so the control that changed
  // them answers in the tap's frame and the rows follow.
  const data = React.useDeferredValue(dataProp);
  const windowed: DataTableVirtual | null = virtual ? (virtual === true ? {} : virtual) : null;
  const rowHeight = windowed?.rowHeight ?? 40;

  // ---------------------------------------------------------------- sort, held here so a refusal can put it back

  const [ownSorting, setOwnSorting] = React.useState<SortingState>(defaultSorting ?? []);
  const sorting = sortingProp === undefined ? ownSorting : sortingProp;
  const sortingRef = React.useRef(sorting);
  sortingRef.current = sorting;
  const confirm = useSleight({ pace: 700, failure: "unwind" }, { name: `${caption} sort` });
  const seal = useSeal(confirm.status, 500);
  const reverting = React.useRef<string | null>(null);
  const [lapCol, setLapCol] = React.useState<string | null>(null);

  const setSorting = React.useCallback(
    (next: SortingState) => {
      setOwnSorting(next);
      onSortingChange?.(next);
    },
    [onSortingChange],
  );
  const changeSorting = (u: Updater<SortingState>) => {
    const before = sortingRef.current;
    const next = resolve(u, before);
    setSorting(next);
    if (!confirmSort) return;
    setLapCol(next[0]?.id ?? before[0]?.id ?? null);
    void confirm
      .run(({ signal }) => confirmSort(next, signal))
      .then((r) => {
        if (r.ok || r.superseded) return;
        reverting.current = JSON.stringify(before);
        setSorting(before);
      });
  };

  // ---------------------------------------------------------------- the table

  const [grouping, setGrouping] = React.useState<string | null>(defaultGroupBy);
  const groupBy = groupByProp !== undefined ? groupByProp : grouping;
  const chooseGroup = React.useCallback(
    (id: string | null) => {
      setGrouping(id);
      onGroupByChange?.(id);
    },
    [onGroupByChange],
  );
  const [pinned, setPinned] = React.useState<string[]>(defaultPinned ?? []);
  const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(new Set());
  const [ownExpanded, setOwnExpanded] = React.useState<ReadonlySet<string>>(() => new Set(defaultExpanded));
  const expandedKey = expandedProp?.join("\u0000");
  const expanded = React.useMemo<ReadonlySet<string>>(
    () => (expandedProp ? new Set(expandedProp) : ownExpanded),
    // expandedKey stands for the ids held outside.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [expandedKey, ownExpanded],
  );
  const expandedNow = React.useRef(expanded);
  expandedNow.current = expanded;
  const setExpanded = (next: ReadonlySet<string>) => {
    expandedNow.current = next;
    if (expandedProp === undefined) setOwnExpanded(next);
    onExpandedChange?.([...next]);
  };

  const allColumns = React.useMemo<Array<DataTableColumn<TData>>>(() => {
    if (!selectable) return columns;
    const select: DataTableColumn<TData> = {
      id: SELECT,
      enableSorting: false,
      enableHiding: false,
      enableGlobalFilter: false,
      header: ({ table }) => {
        const all = windowed ? table.getIsAllRowsSelected() : table.getIsAllPageRowsSelected();
        const some = windowed ? table.getIsSomeRowsSelected() : table.getIsSomePageRowsSelected();
        return (
          <Checkbox
            aria-label={windowed ? tr("Select all rows") : tr("Select all rows on this page")}
            checked={all}
            indeterminate={!all && some}
            onCheckedChange={(checked) => (windowed ? table.toggleAllRowsSelected(checked) : table.toggleAllPageRowsSelected(checked))}
          />
        );
      },
      cell: ({ row }) => (
        <Checkbox
          aria-label={tr("Select {value}", { value: getRowLabel ? getRowLabel(row.original) : row.id })}
          checked={row.getIsSelected()}
          disabled={!row.getCanSelect()}
          onCheckedChange={(checked, details) =>
            row.getToggleSelectedHandler()({
              target: { checked },
              shiftKey: (details.event as MouseEvent | undefined)?.shiftKey ?? false,
            })
          }
        />
      ),
    };
    return [select, ...columns];
    // windowed is read for the header's words only; its identity changes each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, selectable, getRowLabel, !!windowed]);

  const table = useTable({
    features: dataTableFeatures,
    columns: allColumns,
    data,
    getRowId,
    globalFilterFn: "includesString",
    isRowRangeSelectionEvent: (e) => (e as { shiftKey?: boolean }).shiftKey === true,
    initialState: { pagination: { pageIndex: 0, pageSize }, sorting: defaultSorting ?? [] },
    state: rowSelection ? { sorting, rowSelection } : { sorting },
    onSortingChange: changeSorting,
    ...(rowSelection && onRowSelectionChange ? { onRowSelectionChange: (u: Updater<RowSelectionState>) => onRowSelectionChange(resolve(u, rowSelection)) } : {}),
  });

  const { globalFilter, pagination } = table.state;
  const query = String(globalFilter ?? "");
  const shown = windowed ? table.getSortedRowModel().rows : table.getRowModel().rows;
  const filteredCount = table.getFilteredRowModel().rows.length;
  const selected = table.getSelectedRowModel().rows.map((r) => r.original);
  const pageCount = Math.max(1, table.getPageCount());

  // ---------------------------------------------------------------- columns in order: select, pinned, the rest

  const leafIds = table.getVisibleLeafColumns().map((c) => c.id);
  const pinnedIds = pinned.filter((id) => leafIds.includes(id));
  const endIds = (pinEnd ?? []).filter((id) => id !== SELECT && leafIds.includes(id) && !pinnedIds.includes(id));
  const middle = leafIds.filter((id) => id !== SELECT && !pinnedIds.includes(id) && !endIds.includes(id));
  const orderedIds = [...(leafIds.includes(SELECT) ? [SELECT] : []), ...pinnedIds, ...middle, ...endIds];
  const orderKey = orderedIds.join("|");
  const headerId = rowHeader && leafIds.includes(rowHeader) ? rowHeader : orderedIds.find((id) => id !== SELECT);
  const holdsWidths = resizable || pinnedIds.length > 0 || pinnable || !!windowed;
  const groupCol = groupBy ? table.getColumn(groupBy) : undefined;
  const groupValue = groupCol ? metaOf<TData>(groupCol).groupValue : undefined;
  const groupable = table.getAllLeafColumns().some((c) => !!metaOf<TData>(c).groupValue);
  const headerMenus = pinnable || groupable;

  const [widths, setWidths] = React.useState<Record<string, number>>({});
  const widthOf = React.useCallback(
    (id: string) => {
      if (id === SELECT) return 40;
      const col = table.getColumn(id);
      return widths[id] ?? (col ? metaOf<TData>(col).width : undefined) ?? 160;
    },
    [table, widths],
  );

  const items = React.useMemo(
    () => groupItems(shown, groupValue, collapsed, expanded, !!renderExpanded),
    [shown, groupValue, collapsed, expanded, renderExpanded],
  );

  // ---------------------------------------------------------------- announcements

  const [announcement, setAnnouncement] = React.useState("");
  const nameOf = React.useCallback(
    (id: string) => {
      const col = table.getColumn(id);
      return col ? columnName(col) : id;
    },
    [table],
  );
  const sortKey = JSON.stringify(sorting);
  const lastSort = React.useRef(sortKey);
  React.useEffect(() => {
    if (lastSort.current === sortKey) return;
    lastSort.current = sortKey;
    if (reverting.current === sortKey) {
      reverting.current = null;
      setAnnouncement(tr("The server could not sort that way. The rows are back in their earlier order."));
      return;
    }
    setAnnouncement(describeSorting(JSON.parse(sortKey) as SortingState, nameOf, tr));
  }, [sortKey, nameOf]);

  // The result count is read when the typed query settles, so it is announced once per search, not per key.
  const settledQuery = useDebouncedValue(query, 600);
  const lastQuery = React.useRef(settledQuery);
  React.useEffect(() => {
    if (lastQuery.current === settledQuery) return;
    lastQuery.current = settledQuery;
    const n = filteredCount;
    setAnnouncement(settledQuery ? tr("{count} results for {settledQuery}", { settledQuery, count: n }) : tr("Search cleared"));
  }, [settledQuery, filteredCount]);

  // ---------------------------------------------------------------- the scroll box and the virtual window

  const root = React.useRef<HTMLDivElement>(null);
  const tableEl = React.useRef<HTMLTableElement>(null);
  const body = React.useRef<HTMLTableSectionElement>(null);
  const scrollBox = React.useCallback(() => tableEl.current?.parentElement ?? null, []);
  const headH = React.useRef(33);

  const virtualizer = useVirtualizer({
    count: windowed ? items.length : 0,
    getScrollElement: scrollBox,
    estimateSize: (i) => (items[i]?.kind === "detail" ? 120 : rowHeight),
    getItemKey: (i) => items[i]?.key ?? i,
    overscan: windowed?.overscan ?? 6,
    scrollMargin: headH.current,
  });
  const vItems = windowed ? virtualizer.getVirtualItems() : [];
  const drawn = windowed ? vItems.map((v) => ({ item: items[v.index]!, index: v.index, start: v.start })) : items.map((item, index) => ({ item, index, start: 0 }));
  const padTop = windowed && vItems.length ? vItems[0]!.start - headH.current : 0;
  const padBottom = windowed && vItems.length ? virtualizer.getTotalSize() - (vItems[vItems.length - 1]!.end - headH.current) : 0;

  // The box's size feeds the seams' line and the pinned edges. A sideways scroll draws the start's pinned hairline, and
  // the end's pinned hairline shows while more of the table lies under the end's pinned columns.
  React.useEffect(() => {
    const box = scrollBox();
    const host = root.current;
    if (!box || !host) return;
    let scrolled = false;
    let more = false;
    const onScroll = () => {
      const now = box.scrollLeft > 0;
      if (now !== scrolled) {
        scrolled = now;
        host.toggleAttribute("data-scrolled-x", now);
      }
      const rest = Math.abs(box.scrollLeft) + box.clientWidth < box.scrollWidth - 1;
      if (rest !== more) {
        more = rest;
        host.toggleAttribute("data-more-x", rest);
      }
    };
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            host.style.setProperty("--dt-view-h", `${box.clientHeight}px`);
            onScroll();
          });
    ro?.observe(box);
    if (tableEl.current) ro?.observe(tableEl.current);
    box.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      ro?.disconnect();
      box.removeEventListener("scroll", onScroll);
    };
  }, [scrollBox]);

  // Stacked rows hide the header, so a virtual window reads its height again when it hides or shows, and measures
  // each row as it draws, since a stacked row is as tall as its values.
  React.useEffect(() => {
    if (!windowed || !stackBelow || typeof ResizeObserver === "undefined") return;
    const head = tableEl.current?.querySelector<HTMLTableRowElement>("thead tr");
    if (!head) return;
    const ro = new ResizeObserver(() => {
      const h = readHeadH(head);
      if (h === headH.current) return;
      headH.current = h;
      virtualizer.measure();
    });
    ro.observe(head);
    return () => ro.disconnect();
  }, [windowed, stackBelow, virtualizer]);

  // Pinned columns stick at the sum of the widths before them, and the end's at the sum of the widths after them, read
  // from the header as it is drawn. A column hidden below its width reads as 0px, so the rest close up over it.
  React.useLayoutEffect(() => {
    const host = root.current;
    const head = tableEl.current?.querySelector<HTMLTableRowElement>("thead tr");
    if (!host || !head) return;
    headH.current = readHeadH(head);
    if (!pinnedIds.length && !endIds.length) return;
    const box = scrollBox();
    const place = () => {
      const ths = [...head.querySelectorAll<HTMLTableCellElement>("th")];
      let left = 0;
      if (pinnedIds.length)
        for (const th of ths) {
          const id = th.dataset.col;
          if (!id || (id !== SELECT && !pinnedIds.includes(id))) break;
          host.style.setProperty(`--dt-left-${orderedIds.indexOf(id)}`, `${left}px`);
          left += th.offsetWidth;
        }
      const ends: [string, number][] = [];
      let right = 0;
      for (const th of ths.reverse()) {
        const id = th.dataset.col;
        if (!id || !endIds.includes(id)) break;
        ends.push([id, right]);
        right += th.offsetWidth;
      }
      // Where the pinned columns at both ends would meet, in a box narrower than them all, the end's scroll with the
      // rest instead of covering the start's.
      const crowded = !!box && left + right > box.clientWidth;
      for (const [id, at] of ends) host.style.setProperty(`--dt-right-${orderedIds.indexOf(id)}`, crowded ? "auto" : `${at}px`);
    };
    place();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    for (const th of head.querySelectorAll("th")) ro?.observe(th);
    if (box && endIds.length) ro?.observe(box);
    return () => ro?.disconnect();
    // orderKey and pinnedIds describe the same order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderKey, widths]);

  // ---------------------------------------------------------------- rows travel (use-flip)

  // A new sort, new data, a fold or a detail opening moves rows: each glides from where it was drawn, mid-flight
  // included, to its new place, and a row that was not on screen fades in. Paging, searching and selecting never do.
  const placed = React.useRef<FlipSnapshot>(new Map());
  const starts = React.useRef(new Map<string, number>());
  const moveKey = `${sortKey}|${groupBy}|${[...collapsed].join(",")}|${[...expanded].join(",")}`;
  const lastMove = React.useRef({ moveKey, data });
  React.useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const moved = lastMove.current.moveKey !== moveKey || lastMove.current.data !== data;
    lastMove.current = { moveKey, data };
    if (moved && !reduced) {
      const before: FlipSnapshot = new Map();
      if (windowed) {
        // In a virtual window a row's last place is its last start, which no scroll changes. A row that was far from
        // the view fades in instead of streaking across.
        const box = scrollBox();
        const top = (box?.scrollTop ?? 0) - (box?.clientHeight ?? 0);
        const bottom = (box?.scrollTop ?? 0) + 2 * (box?.clientHeight ?? 0);
        for (const tr of el.querySelectorAll<HTMLElement>("tr[data-flip]")) {
          const id = tr.dataset.flip!;
          const was = starts.current.get(id);
          if (was === undefined || was < top || was > bottom) continue;
          const t = translateOf(tr);
          before.set(id, { x: t.x, y: was - headH.current + t.y });
        }
      } else {
        for (const tr of el.querySelectorAll<HTMLElement>("tr[data-flip]")) {
          const was = placed.current.get(tr.dataset.flip!);
          if (!was) continue;
          const t = translateOf(tr);
          before.set(tr.dataset.flip!, { x: was.x + t.x, y: was.y + t.y });
        }
      }
      flip(el, before, { selector: "tr[data-flip]", spring: "settle", appear: true });
    }
    if (windowed) starts.current = new Map(items.map((it, i) => [it.key, virtualizer.measurementsCache[i]?.start ?? 0]));
    else placed.current = measure(el, "tr[data-flip]");
  });

  // A resize can rewrap rows without a render. Re-read their places so the next move starts from where they are.
  React.useEffect(() => {
    const el = body.current;
    if (!el || windowed || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => (placed.current = measure(el, "tr[data-flip]")));
    ro.observe(el);
    return () => ro.disconnect();
  }, [windowed]);

  // ---------------------------------------------------------------- folds and details

  const toggleGroup = (label: string) => setCollapsed((cur) => (cur.has(label) ? without(cur, label) : new Set(cur).add(label)));
  const toggleExpanded = (id: string) => {
    if (!expandedNow.current.has(id)) {
      setExpanded(new Set(expandedNow.current).add(id));
      return;
    }
    // The details fold away by clip first, accelerating; then the rows below glide up.
    const panel = body.current?.querySelector<HTMLElement>(`[data-detail="${CSS.escape(id)}"]`);
    const exit = panel ? springTiming(panel, "exit") : null;
    if (!panel || !exit || reduced || typeof panel.animate !== "function") {
      setExpanded(without(expandedNow.current, id));
      return;
    }
    const h = panel.offsetHeight;
    panel
      .animate([{ clipPath: "inset(0px 0px 0px 0px)", opacity: 1 }, { clipPath: `inset(0px 0px ${h}px 0px)`, opacity: 0.4 }], { duration: Math.max(exit.duration, 160), easing: EXIT_EASE, fill: "forwards" })
      .finished.then(
        () => setExpanded(without(expandedNow.current, id)),
        () => {},
      );
  };

  // ---------------------------------------------------------------- seams

  const resizeTo = (id: string, w: number) => {
    setWidths((cur) => ({ ...cur, [id]: w }));
  };

  // Stable handlers, so a row or a header re-renders only when its own props change: choosing one row repaints that row.
  const live = React.useRef({ toggleGroup, toggleExpanded, resizeTo, chooseGroup, setPinned, setAnnouncement, nameOf });
  live.current = { toggleGroup, toggleExpanded, resizeTo, chooseGroup, setPinned, setAnnouncement, nameOf };
  const handlers = React.useMemo<Handlers>(
    () => ({
      toggleGroup: (g) => live.current.toggleGroup(g),
      toggleExpanded: (id) => live.current.toggleExpanded(id),
      resize: (id, w) => live.current.resizeTo(id, w),
      menu: (id, action) => {
        const l = live.current;
        const name = l.nameOf(id);
        if (action === "pin") {
          l.setPinned((p) => [...p.filter((x) => x !== id), id]);
          l.setAnnouncement(tr("{name} pinned to the start", { name }));
        } else if (action === "unpin") {
          l.setPinned((p) => p.filter((x) => x !== id));
          l.setAnnouncement(tr("{name} unpinned", { name }));
        } else if (action === "group") {
          l.chooseGroup(id);
          l.setAnnouncement(tr("Grouped by {name}", { name }));
        } else if (action === "ungroup") {
          l.chooseGroup(null);
          l.setAnnouncement(tr("Grouping cleared"));
        }
      },
    }),
    [],
  );

  const goToPage = (index: number) => {
    table.setPageIndex(index);
    setAnnouncement(tr("Page {index} of {pageCount}", { index: index + 1, pageCount }));
  };

  const firstRow = filteredCount === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const lastRow = Math.min(filteredCount, (pagination.pageIndex + 1) * pagination.pageSize);
  const hideable = table.getAllLeafColumns().filter((c) => c.getCanHide());
  const sortable = table.getAllLeafColumns().filter((c) => c.id !== SELECT && c.getCanSort());
  const confirming = confirm.status === "working";

  const rootStyle = React.useMemo(() => {
    // The virtual window always holds widths, so a table that holds none needs no variables.
    if (!holdsWidths) return undefined;
    const v: Record<string, string> = {};
    orderedIds.forEach((id, i) => (v[`--dt-w-${i}`] = `${widthOf(id)}px`));
    v["--dt-total"] = `${orderedIds.reduce((n, id) => n + widthOf(id), 0)}px`;
    if (windowed) v["--dt-height"] = typeof windowed.height === "string" ? windowed.height : `${windowed.height ?? 520}px`;
    return v as React.CSSProperties;
    // orderKey stands for orderedIds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdsWidths, orderKey, widthOf, windowed?.height]);

  const layout = React.useMemo<Layout>(
    () => ({ order: orderedIds, pinned: pinnedIds, end: endIds, headerId, colCount: orderedIds.length, expandable: !!renderExpanded, windowed: !!windowed, rowHeight, stack: !!stackBelow, fixed: holdsWidths }),
    // orderKey stands for orderedIds, pinnedIds and endIds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orderKey, pinnedIds.join("|"), endIds.join("|"), headerId, !!renderExpanded, !!windowed, rowHeight, !!stackBelow, holdsWidths],
  );
  // ---------------------------------------------------------------- the phone form

  const scope = "dt" + React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const stacks = !!stackBelow;
  const phoneCols = orderedIds.map((id) => {
    const column = table.getColumn(id);
    const meta = column ? metaOf<TData>(column) : {};
    return { id, hideBelow: meta.hideBelow, hideStacked: meta.hideStacked || undefined, label: column && id !== SELECT ? stackLabel(column) || undefined : undefined };
  });
  const phoneKey = JSON.stringify([phoneCols, stacks && stackBelow, headerId, holdsWidths, !!windowed]);
  const phone = React.useMemo(
    () => (phoneCols.some((c) => c.hideBelow) || stacks ? phoneRules(scope, phoneCols, { stackBelow: stacks ? stackBelow : undefined, headerId, select: orderedIds.includes(SELECT), widths: holdsWidths, windowed: !!windowed }) : ""),
    // phoneKey stands for the columns, the stack width, the row header and the widths.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [phoneKey, scope],
  );
  const shellStyle = React.useMemo(
    () => (phone ? ({ ...rootStyle, containerType: "inline-size", containerName: `dt-${scope}` } as React.CSSProperties) : rootStyle),
    [phone, rootStyle, scope],
  );

  const fns = React.useRef<Fns<TData>>({ renderExpanded, getRowLabel, groupSummary, flexCell: null });
  fns.current = { renderExpanded, getRowLabel, groupSummary, flexCell: (cell) => <CellBody cell={cell} /> };

  const showBody = !loading && !error && items.length > 0;
  const colCount = orderedIds.length;

  return (
    <div
      ref={root}
      data-slot="data-table"
      data-dt={phone ? scope : undefined}
      className={cn("group/dt grid grid-cols-[minmax(0,1fr)] gap-3", className)}
      style={shellStyle}
      data-confirming={confirming || undefined}
    >
      {phone ? (
        <style href={`etro-dt-${scope}-${hashOf(phone)}`} precedence="default">
          {phone}
        </style>
      ) : null}
      {search || columnsMenu || actions ? (
        <div data-slot="data-table-toolbar" className="flex flex-wrap items-center gap-2">
          {search ? (
            <SearchInput
              aria-label={searchLabel}
              placeholder={`${searchLabel}…`}
              shortcut={null}
              value={query}
              onValueChange={(value) => table.setGlobalFilter(value)}
              className="w-full max-w-64"
              size="sm"
            />
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {actions ? actions(selected) : null}
            {columnsMenu ? (
              <Menu.Root modal={false}>
                <Menu.Trigger render={<Button variant="outline" size="sm" />}>
                  <ColumnsIcon aria-hidden="true" />
                  {tr("Columns")}
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner sideOffset={6} align="end" className="z-50">
                    <Menu.Popup
                      data-slot="data-table-columns"
                      className={cn(
                        // A menu floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
                        "min-w-44 rounded-xl border border-transparent bg-popover p-1 text-ui text-popover-foreground shadow-float outline-none dark:border-border hc:border-border",
                        "move-reveal",
                      )}
                    >
                      <Menu.Group>
                        <Menu.GroupLabel className="px-2 pt-2 pb-1 text-meta font-medium text-muted-foreground">{tr("Show columns")}</Menu.GroupLabel>
                        {hideable.map((column) => (
                          <Menu.CheckboxItem
                            key={column.id}
                            checked={column.getIsVisible()}
                            onCheckedChange={(visible) => column.toggleVisibility(visible)}
                            closeOnClick={false}
                            className="flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 outline-none select-none data-highlighted:bg-accent"
                          >
                            <span className="grid size-4 place-items-center">
                              <Menu.CheckboxItemIndicator>
                                <CheckIcon size={16} className="size-4 text-mark" aria-hidden="true" />
                              </Menu.CheckboxItemIndicator>
                            </span>
                            {columnName(column)}
                          </Menu.CheckboxItem>
                        ))}
                      </Menu.Group>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            ) : null}
          </div>
        </div>
      ) : null}

      {stacks && sortable.length ? (
        // Stacked rows have no headers to sort from, so the sort stands above them while they stack.
        <div data-slot="data-table-stack-sort" className="hidden flex-wrap items-center gap-2">
          <label htmlFor={`${scope}-sort`} className="text-ui text-muted-foreground">
            {tr("Sort by")}
          </label>
          <NativeSelect
            id={`${scope}-sort`}
            size="sm"
            value={sorting[0]?.id ?? ""}
            onChange={(e) => {
              const id = e.currentTarget.value;
              changeSorting(id ? [{ id, desc: sorting[0]?.id === id ? sorting[0].desc : false }] : []);
            }}
            className="w-auto"
          >
            <NativeSelectOption value="">{tr("As listed")}</NativeSelectOption>
            {sortable.map((c) => (
              <NativeSelectOption key={c.id} value={c.id}>
                {columnName(c)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {sorting[0] ? (
            <Button variant="outline" size="sm" aria-label={tr("{value}. Reverse the order", { value: sorting[0].desc ? tr("Descending") : tr("Ascending") })} onClick={() => changeSorting([{ id: sorting[0]!.id, desc: !sorting[0]!.desc }])}>
              {sorting[0].desc ? <ArrowDownIcon aria-hidden="true" /> : <ArrowUpIcon aria-hidden="true" />}
              {sorting[0].desc ? tr("Descending") : tr("Ascending")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div data-slot="data-table-frame" className={cn(foot && "overflow-hidden rounded-xl border border-border bg-card")}>
        <Table
          ref={tableEl}
          containerClassName={cn(windowed && "h-(--dt-height)", foot && "rounded-none border-0", containerClassName)}
          className={cn(holdsWidths && "table-fixed")}
          style={holdsWidths ? { width: "max(100%, var(--dt-total))" } : undefined}
          aria-rowcount={windowed ? items.length + 1 : undefined}
          aria-busy={loading || confirming || undefined}
        >
          <TableCaption className="sr-only">{caption}</TableCaption>
          {holdsWidths ? (
            <colgroup>
              {orderedIds.map((id, i) => (
                <col key={id} data-col={id} style={{ width: `var(--dt-w-${i})` }} />
              ))}
            </colgroup>
          ) : null}
          <TableHeader>
            {table.getHeaderGroups().map((group) => {
              const byId = new Map(group.headers.map((h) => [h.column.id, h]));
              return (
                <TableRow key={group.id} aria-rowindex={windowed ? 1 : undefined}>
                  {orderedIds.map((id, i) => {
                    const header = byId.get(id);
                    if (!header) return null;
                    const column = header.column;
                    const sorted = column.getIsSorted();
                    const meta = metaOf<TData>(column);
                    const isPinned = id === SELECT ? pinnedIds.length > 0 : pinnedIds.includes(id);
                    const pinEdge = isPinned && id === pinnedIds[pinnedIds.length - 1];
                    const isEnd = endIds.includes(id);
                    return (
                      <TableHead
                        key={header.id}
                        data-col={id}
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                        data-pinned={isPinned || undefined}
                        data-pin-edge={pinEdge || undefined}
                        data-pinned-end={isEnd || undefined}
                        // Inline, because the header's own sticky rule outranks a class: pinned headings sit over the rest.
                        style={isPinned ? { left: `var(--dt-left-${i}, 0px)`, zIndex: 20 } : isEnd ? { right: `var(--dt-right-${i}, 0px)`, zIndex: 20 } : undefined}
                        className={cn(meta.align === "right" && "text-right", pinEdge && PIN_EDGE, isEnd && id === endIds[0] && END_EDGE)}
                      >
                        <div className={cn("flex min-w-0 items-center gap-1", meta.align === "right" && "justify-end")}>
                          {header.isPlaceholder ? null : column.getCanSort() ? (
                            <button
                              type="button"
                              onClick={(event) => column.getToggleSortingHandler()?.(event)}
                              className={cn(
                                "-mx-2 inline-flex h-7 min-w-0 cursor-pointer touch-manipulation items-center gap-1 rounded-md px-2 font-medium outline-none select-none [-webkit-tap-highlight-color:transparent]",
                                "pressable hover:bg-accent focus-visible:focus-ring-inset active:bg-mark-wash",
                                sorted && "text-foreground",
                                meta.align === "right" && "flex-row-reverse",
                              )}
                            >
                              <span className="truncate">
                                <table.FlexRender header={header} />
                              </span>
                              {sorted === "asc" ? (
                                <ArrowUpIcon size={14} className="size-3.5 shrink-0" aria-hidden="true" />
                              ) : sorted === "desc" ? (
                                <ArrowDownIcon size={14} className="size-3.5 shrink-0" aria-hidden="true" />
                              ) : (
                                <ChevronsUpDownIcon size={14} className="size-3.5 shrink-0" aria-hidden="true" />
                              )}
                            </button>
                          ) : (
                            <table.FlexRender header={header} />
                          )}
                          {headerMenus && id !== SELECT ? (
                            <HeaderMenu
                              id={id}
                              name={columnName(column)}
                              sorted={sorted || null}
                              canSort={column.getCanSort()}
                              pinnable={pinnable}
                              pinned={pinnedIds.includes(id)}
                              groupable={!!meta.groupValue}
                              grouped={groupBy === id}
                              onSort={(desc) => changeSorting([{ id, desc }])}
                              handlers={handlers}
                              end={meta.align === "right"}
                            />
                          ) : null}
                        </div>
                        {id === lapCol && (confirming || seal) ? <SortLap value={confirm.value} failed={confirm.status === "failed"} /> : null}
                        {id === lapCol && confirming ? <span className="sr-only">{tr("Confirming the order with the server")}</span> : null}
                        {resizable && id !== SELECT ? <Seam id={id} index={i} name={columnName(column)} width={widthOf(id)} initial={meta.width ?? 160} min={meta.minWidth ?? 80} rootRef={root} onResize={handlers.resize} /> : null}
                      </TableHead>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableHeader>
          <TableBody ref={body}>
            {showBody ? (
              <>
                {padTop > 0 ? <Spacer height={padTop} colCount={colCount} /> : null}
                {drawn.map(({ item, index }) => {
                  if (item.kind === "group") {
                    const chosen = item.rows.reduce((n, r) => (r.getIsSelected() ? n + 1 : n), 0);
                    return (
                      <GroupRow
                        key={item.key}
                        item={item as Extract<Item<any>, { kind: "group" }>}
                        index={index}
                        open={!collapsed.has(item.label)}
                        chosen={chosen}
                        layout={layout}
                        noun={noun}
                        handlers={handlers}
                        fns={fns as React.RefObject<Fns<any>>}
                        measure={windowed ? virtualizer.measureElement : undefined}
                      />
                    );
                  }
                  if (item.kind === "detail") {
                    return (
                      <DetailRow key={item.key} id={item.row.id} index={index} colCount={colCount} windowed={!!windowed} measure={windowed ? virtualizer.measureElement : undefined}>
                        {renderExpanded?.(item.row.original)}
                      </DetailRow>
                    );
                  }
                  const row = item.row;
                  return (
                    <BodyRow
                      key={item.key}
                      row={row as DtRow<any>}
                      original={row.original}
                      index={index}
                      selected={row.getIsSelected()}
                      open={expanded.has(row.id)}
                      status={rowStatus?.(row.original)}
                      time={rowTime?.(row.original) ?? null}
                      visible={orderKey}
                      defs={allColumns}
                      level={groupValue ? 2 : undefined}
                      layout={layout}
                      handlers={handlers}
                      fns={fns as React.RefObject<Fns<any>>}
                      measure={windowed && stackBelow ? virtualizer.measureElement : undefined}
                    />
                  );
                })}
                {padBottom > 0 ? <Spacer height={padBottom} colCount={colCount} /> : null}
              </>
            ) : (
              <TableRow>
                <TableCell colSpan={colCount} className={cn("text-center text-muted-foreground", loading ? "p-0" : "h-28")}>
                  {loading ? <SkeletonRows rowHeight={rowHeight} /> : error ? <TableError message={error} onRetry={onRetry} /> : query ? emptyMessage(query) : tr("No rows yet.")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {foot}
      </div>

      <div data-slot="data-table-footer" className="@container/paging flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-ui text-muted-foreground">
        <p className="tabular-nums">
          {selectable && selected.length ? tr("{selectedCount} of {rowCount} selected · ", { selectedCount: selected.length, rowCount: table.getCoreRowModel().rows.length }) : null}
          {windowed ? `${tr.fmt.number(filteredCount)} ${filteredCount === 1 ? noun[0] : noun[1]}` : filteredCount ? tr("Rows {firstRow}–{lastRow} of {filteredCount}", { firstRow, lastRow, filteredCount }) : tr("No rows")}
        </p>
        {windowed ? null : (
          <nav aria-label={tr("{caption} pages", { caption })} className="flex max-w-full items-center gap-2 @max-[11rem]/paging:w-full @max-[11rem]/paging:flex-wrap @max-[11rem]/paging:justify-center">
            <Button variant="outline" size="icon-sm" aria-label={tr("Previous page")} focusableWhenDisabled disabled={!table.getCanPreviousPage()} onClick={() => goToPage(pagination.pageIndex - 1)}>
              <ChevronLeftIcon aria-hidden="true" />
            </Button>
            <span className="min-w-24 text-center tabular-nums @max-[11rem]/paging:order-first @max-[11rem]/paging:min-w-0 @max-[11rem]/paging:basis-full">
              {tr("Page {pageIndex} of {pageCount}", { pageIndex: pagination.pageIndex + 1, pageCount })}
            </span>
            <Button variant="outline" size="icon-sm" aria-label={tr("Next page")} focusableWhenDisabled disabled={!table.getCanNextPage()} onClick={() => goToPage(pagination.pageIndex + 1)}>
              <ChevronRightIcon aria-hidden="true" />
            </Button>
          </nav>
        )}
      </div>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

/** The hairline on the pinned edge, drawn once the table has scrolled sideways. */
const PIN_EDGE =
  "after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-border-strong after:opacity-0 after:transition-opacity after:duration-(--etro-dur-fade) group-data-scrolled-x/dt:after:opacity-100 reduced:after:transition-none";
/** The hairline on the end's pinned edge, drawn while more of the table lies under the end's pinned columns. */
const END_EDGE =
  "before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-border-strong before:opacity-0 before:transition-opacity before:duration-(--etro-dur-fade) group-data-more-x/dt:before:opacity-100 reduced:before:transition-none";
/** A pinned cell is opaque, so the columns that scroll pass under it, and it takes its row's wash over the card. */
const PINNED_CELL = "sticky z-[1] [background:linear-gradient(var(--dt-wash),var(--dt-wash)),var(--card)]";

type Handlers = {
  toggleGroup: (label: string) => void;
  toggleExpanded: (id: string) => void;
  resize: (id: string, w: number) => void;
  menu: (id: string, action: "pin" | "unpin" | "group" | "ungroup") => void;
};
type Fns<TData> = {
  renderExpanded?: (row: TData) => React.ReactNode;
  getRowLabel?: (row: TData) => string;
  groupSummary?: (rows: TData[], group: string) => React.ReactNode;
  flexCell: ((cell: never) => React.ReactNode) | null;
};
type Layout = { order: string[]; pinned: string[]; end: string[]; headerId?: string; colCount: number; expandable: boolean; windowed: boolean; rowHeight: number; stack: boolean; fixed: boolean };

// ---------------------------------------------------------------- header parts

/** A teal line under the sorted header while the server confirms the order: it follows the Sleight, then lets go. */
function SortLap({ value, failed }: { value: ReturnType<typeof useSleight>["value"]; failed: boolean }) {
  return (
    <motion.span
      aria-hidden="true"
      data-slot="data-table-sort-lap"
      data-failed={failed || undefined}
      className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 origin-left rounded-full bg-signal data-failed:bg-destructive"
      style={{ scaleX: value }}
    />
  );
}

function HeaderMenu({
  id,
  name,
  sorted,
  canSort,
  pinnable,
  pinned,
  groupable,
  grouped,
  onSort,
  handlers,
  end = false,
}: {
  id: string;
  name: string;
  sorted: "asc" | "desc" | null;
  canSort: boolean;
  pinnable: boolean;
  pinned: boolean;
  groupable: boolean;
  grouped: boolean;
  onSort: (desc: boolean) => void;
  handlers: Handlers;
  /** The column is right-aligned: the trigger goes to the start, so the label keeps the values' edge. */
  end?: boolean;
}) {
  const t = useEtroMessages(i18n);
  if (!pinnable && !groupable) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        aria-label={t("{name} column options", { name })}
        className={cn(
          "pressable inline-grid size-6 shrink-0 cursor-pointer touch-manipulation place-items-center rounded-md text-muted-foreground outline-none [-webkit-tap-highlight-color:transparent] hover:bg-accent hover:text-foreground focus-visible:focus-ring-inset data-popup-open:bg-accent data-popup-open:text-foreground",
          end ? "order-first mr-auto" : "ml-auto",
        )}
      >
        <MoreIcon size={14} className="size-3.5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {canSort ? (
          <>
            <DropdownMenuItem onClick={() => onSort(false)}>
              <ArrowUpIcon aria-hidden="true" />
              {t("Sort ascending")}
              {sorted === "asc" ? <CheckIcon className="ml-auto text-mark" aria-hidden="true" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onSort(true)}>
              <ArrowDownIcon aria-hidden="true" />
              {t("Sort descending")}
              {sorted === "desc" ? <CheckIcon className="ml-auto text-mark" aria-hidden="true" /> : null}
            </DropdownMenuItem>
            {pinnable || groupable ? <DropdownMenuSeparator /> : null}
          </>
        ) : null}
        {pinnable ? (
          <DropdownMenuItem onClick={() => handlers.menu(id, pinned ? "unpin" : "pin")}>
            {pinned ? <UnpinIcon aria-hidden="true" /> : <PinIcon aria-hidden="true" />}
            {pinned ? t("Unpin column") : t("Pin to the start")}
          </DropdownMenuItem>
        ) : null}
        {groupable ? (
          <DropdownMenuItem onClick={() => handlers.menu(id, grouped ? "ungroup" : "group")}>
            <GroupIcon aria-hidden="true" />
            {grouped ? t("Stop grouping") : t("Group by {name}", { name: name.toLowerCase() })}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The seam at a header's end. Pointed at, focused or dragged, a lavender line traces down the whole table and the
 * width rolls beside it. Dragging writes the width straight to the table's variable, so no row re-renders until the
 * drag lets go. Arrow keys resize by 8px, 32px with Shift; Enter puts the column back to its first width.
 */
function Seam({ id, index, name, width, initial, min, rootRef, onResize }: { id: string; index: number; name: string; width: number; initial: number; min: number; rootRef: React.RefObject<HTMLDivElement | null>; onResize: (id: string, w: number) => void }) {
  const t = useEtroMessages(i18n);
  const max = 640;
  const [live, setLive] = React.useState<number | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const shownWidth = live ?? width;
  const write = (w: number) => {
    const host = rootRef.current;
    if (!host) return;
    host.style.setProperty(`--dt-w-${index}`, `${w}px`);
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    let w = width;
    let frame = 0;
    setDragging(true);
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.max(min, Math.min(max, width + ev.clientX - x0)));
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          write(w);
          setLive(w);
        });
    };
    const up = () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      write(w);
      setDragging(false);
      setLive(null);
      onResize(id, w);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 32 : 8;
    let w: number | null = null;
    if (e.key === "ArrowRight") w = width + step;
    if (e.key === "ArrowLeft") w = width - step;
    if (e.key === "Enter") w = initial;
    if (w === null) return;
    e.preventDefault();
    const next = Math.max(min, Math.min(max, w));
    write(next);
    onResize(id, next);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("Resize {name}", { name })}
      aria-valuenow={shownWidth}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-slot="data-table-seam"
      data-dragging={dragging || undefined}
      onPointerDown={onDown}
      onKeyDown={onKey}
      onDoubleClick={() => {
        write(initial);
        onResize(id, initial);
      }}
      className="group/seam absolute inset-y-0 -right-1.5 z-30 w-3 cursor-col-resize touch-none rounded-sm outline-none select-none [-webkit-tap-highlight-color:transparent] focus-visible:focus-ring-inset"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-1/2 h-(--dt-view-h,100%) w-px -translate-x-1/2 bg-mark opacity-0 transition-opacity duration-(--etro-dur-fade) ease-out group-hover/seam:opacity-100 group-focus-visible/seam:opacity-100 group-data-dragging/seam:opacity-100 reduced:transition-none"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1 left-[calc(50%+4px)] hidden h-6 items-center rounded-md bg-popover px-1.5 font-mono text-meta text-foreground shadow-float group-focus-visible/seam:inline-flex group-data-dragging/seam:inline-flex"
      >
        <RollNumber value={shownWidth} />
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- body parts

/** The header row's height, 0 while stacked rows hide it. */
function readHeadH(head: HTMLElement): number {
  const thead = head.parentElement;
  if (thead && getComputedStyle(thead).display === "none") return 0;
  return head.offsetHeight || 33;
}

function Spacer({ height, colCount }: { height: number; colCount: number }) {
  return (
    <tr aria-hidden="true" data-slot="data-table-spacer">
      <td colSpan={colCount} style={{ height, padding: 0, border: 0 }} />
    </tr>
  );
}

const GroupRow = React.memo(GroupRowImpl);

function GroupRowImpl({
  item,
  index,
  open,
  chosen,
  layout,
  noun,
  handlers,
  fns,
  measure,
}: {
  item: Extract<Item<any>, { kind: "group" }>;
  index: number;
  open: boolean;
  chosen: number;
  layout: Layout;
  noun: [string, string];
  handlers: Handlers;
  fns: React.RefObject<Fns<any>>;
  measure?: (el: Element | null) => void;
}) {
  const t = useEtroMessages(i18n);
  const summary = fns.current.groupSummary?.(
    item.rows.map((r) => r.original),
    item.label,
  );
  const n = item.rows.length;
  return (
    <TableRow ref={measure} data-index={index} data-flip={item.key} data-slot="data-table-group" aria-rowindex={layout.windowed ? index + 2 : undefined} className="bg-muted [tbody>&]:hover:bg-muted" style={layout.windowed ? { height: layout.rowHeight } : undefined}>
      <th scope="rowgroup" colSpan={layout.colCount} className="border-b border-border px-2 py-1 text-left font-normal">
        <div className="flex min-w-0 items-center gap-x-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => handlers.toggleGroup(item.label)}
          className="pressable inline-flex h-7 max-w-full touch-manipulation items-center gap-2 rounded-md px-2 text-ui outline-none [-webkit-tap-highlight-color:transparent] hover:bg-accent focus-visible:focus-ring-inset"
        >
          <ChevronRightIcon size={14} aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--etro-dur-morph) ease-morph reduced:transition-none", open && "rotate-90")} />
          <span className="truncate font-medium text-foreground">{item.label}</span>
          <span className="inline-flex shrink-0 items-center gap-1 text-meta text-muted-foreground tabular-nums">
            <RollNumber value={n} /> {n === 1 ? noun[0] : noun[1]}
          </span>
        </button>
        {chosen ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-meta text-muted-foreground tabular-nums">
            <RollNumber value={chosen} />{" "}{t("selected")}
          </span>
        ) : null}
        {summary ? <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{summary}</span> : null}
        </div>
      </th>
    </TableRow>
  );
}

function DetailRow({ id, index, colCount, windowed, measure, children }: { id: string; index: number; colCount: number; windowed: boolean; measure?: (el: Element | null) => void; children: React.ReactNode }) {
  const ref = useUnfoldIn<HTMLDivElement>();
  return (
    <TableRow ref={measure} data-index={index} data-flip={`detail:${id}`} data-slot="data-table-detail" aria-rowindex={windowed ? index + 2 : undefined} className="bg-card [tbody>&]:hover:bg-card">
      <TableCell colSpan={colCount} id={`dt-detail-${id}`} className="p-0">
        <div ref={ref} data-detail={id} className="px-4 py-3 pl-12">
          {children}
        </div>
      </TableCell>
    </TableRow>
  );
}

const BodyRow = React.memo(BodyRowImpl) as typeof BodyRowImpl;

/**
 * A cell's content. The column's renderer is called here, in one component of the cell's own, rather than mounted as a
 * component type of its own: columns made anew, such as by a useMemo whose inputs changed, then update their cells in
 * place. Mounted as its own type, each new renderer would remount its cells, so a button in one would lose focus, and
 * leave the page under a pointer, every time a clock it reads ticked.
 */
function CellBody({ cell }: { cell: Cell<DataTableFeatures, any, unknown> }) {
  const render = cell.column.columnDef.cell;
  if (typeof render !== "function" || (render.prototype as { isReactComponent?: unknown } | undefined)?.isReactComponent) return flexRender(render, cell.getContext());
  return render(cell.getContext());
}

/** One record. Memoized: it re-renders only when its own row, place or state changes. */
function BodyRowImpl({
  row,
  index,
  selected,
  open,
  status,
  time,
  level,
  layout,
  handlers,
  fns,
  measure,
}: {
  row: DtRow<any>;
  /** The row's data, so a change to it re-renders the row. */
  original: unknown;
  index: number;
  selected: boolean;
  open: boolean;
  status?: MarkStatus;
  time: number | null;
  /** The visible columns in order, so a change to them re-renders the row. */
  visible: string;
  /** The column definitions, so a new cell renderer re-renders the row. */
  defs: unknown;
  level?: number;
  layout: Layout;
  handlers: Handlers;
  fns: React.RefObject<Fns<any>>;
  /** A virtual window's measure, when its rows may stack and so vary in height. */
  measure?: (el: Element | null) => void;
}) {
  const t = useEtroMessages(i18n);
  const { order, pinned, end, headerId, expandable, windowed, rowHeight, stack, fixed } = layout;
  const cells = new Map(row.getVisibleCells().map((c) => [c.column.id, c]));
  const label = fns.current.getRowLabel ? fns.current.getRowLabel(row.original) : row.id;
  return (
    <TableRow
      ref={measure}
      data-index={measure ? index : undefined}
      data-row-id={row.id}
      data-flip={row.id}
      data-state={selected ? "selected" : undefined}
      aria-rowindex={windowed ? index + 2 : undefined}
      aria-level={level}
      // Opaque, so rows crossing during a re-sort cover each other instead of overprinting. The wash rides a variable,
      // so pinned cells can lay it over their own opaque card.
      className="bg-card [--dt-wash:transparent] hover:[--dt-wash:var(--accent)] data-[state=selected]:[--dt-wash:var(--selected)]"
      style={windowed ? { height: rowHeight } : undefined}
    >
      {order.map((id, i) => {
        const cell = cells.get(id);
        if (!cell) return null;
        const meta = metaOf(cell.column);
        const isPinned = id === SELECT ? pinned.length > 0 : pinned.includes(id);
        const pinEdge = isPinned && id === pinned[pinned.length - 1];
        const isEnd = end.includes(id);
        const isName = id === headerId;
        const content = fns.current.flexCell?.(cell as never);
        // Stacked, each value sits under its column's name; the name and the select box head the card.
        const stackName = stack && !isName && id !== SELECT ? stackLabel(cell.column) : undefined;
        return (
          <TableCell
            key={cell.id}
            data-col={id}
            data-label={stackName}
            data-pinned={isPinned || undefined}
            data-pinned-end={isEnd || undefined}
            style={isPinned ? { left: `var(--dt-left-${i}, 0px)` } : isEnd ? { right: `var(--dt-right-${i}, 0px)` } : undefined}
            className={cn(
              // Whole words, not letters, set how narrow a wrapping column gets, and where the columns take the widths
              // their content asks for, never under 8rem: only a word longer than the column breaks.
              meta.wrap ? cn("whitespace-normal break-words", !fixed && "min-w-32", WRAP_LINKS) : "whitespace-nowrap",
              meta.align === "right" && "text-right tabular-nums",
              windowed && "py-0",
              (isPinned || isEnd) && PINNED_CELL,
              pinEdge && PIN_EDGE,
              isEnd && id === end[0] && END_EDGE,
            )}
          >
            {isName ? (
              <span className="flex min-w-0 items-center gap-1.5">
                {expandable ? (
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={open ? `dt-detail-${row.id}` : undefined}
                    aria-label={t("{value} details for {label}", { value: open ? t("Hide") : t("Show"), label })}
                    onClick={() => handlers.toggleExpanded(row.id)}
                    className="pressable -ml-1 inline-grid size-6 shrink-0 cursor-pointer touch-manipulation place-items-center rounded-md text-muted-foreground outline-none [-webkit-tap-highlight-color:transparent] hover:bg-accent hover:text-foreground focus-visible:focus-ring-inset"
                  >
                    <ChevronRightIcon size={14} aria-hidden="true" className={cn("size-3.5 transition-transform duration-(--etro-dur-morph) ease-morph reduced:transition-none", open && "rotate-90")} />
                  </button>
                ) : null}
                {time != null ? (
                  <Patina at={time} className={cn("min-w-0 pt-0.5", meta.wrap || stack ? "break-words" : "truncate")}>
                    <span data-patina="title">{content}</span>
                  </Patina>
                ) : (
                  <span className={cn("min-w-0", meta.wrap || stack ? "break-words" : "truncate")}>{content}</span>
                )}
                {status ? <StatusMark status={status} size="sm" name={label} className="shrink-0" /> : null}
              </span>
            ) : (
              content
            )}
          </TableCell>
        );
      })}
    </TableRow>
  );
}

function SkeletonRows({ rowHeight }: { rowHeight: number }) {
  const t = useEtroMessages(i18n);
  return (
    <div role="status" aria-label={t("Loading rows")} className="grid">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} aria-hidden="true" className="flex items-center gap-6 border-b border-border px-4 last:border-b-0" style={{ height: rowHeight }}>
          <span className="h-2.5 rounded-full bg-muted" style={{ width: `${30 + ((i * 37) % 30)}%` }} />
          <span className="h-2.5 rounded-full bg-muted" style={{ width: `${14 + ((i * 23) % 12)}%` }} />
          <span className="h-2.5 rounded-full bg-muted" style={{ width: `${10 + ((i * 17) % 10)}%` }} />
        </div>
      ))}
    </div>
  );
}

function TableError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const t = useEtroMessages(i18n);
  return (
    <div role="alert" className="flex flex-wrap items-center justify-center gap-3 py-2 text-left">
      <AlertIcon size={20} className="size-5 shrink-0 text-destructive-text" aria-hidden="true" />
      <div className="grid gap-0.5">
        <p className="text-ui font-medium text-foreground">{message}</p>
        <p className="text-meta text-muted-foreground">{t("Nothing was changed. The rows are still on the server.")}</p>
      </div>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshIcon aria-hidden="true" />
          {t("Try again")}
        </Button>
      ) : null}
    </div>
  );
}

export { DataTable };
