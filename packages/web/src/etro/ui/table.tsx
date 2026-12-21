"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";

/**
 * Tracks whether a scroll container is scrolled and whether it can scroll at all. A container that can
 * scroll becomes a focusable region so keyboard users can scroll it too; one that cannot stays out of the
 * tab order.
 */
function useScrollState(ref: React.RefObject<HTMLElement | null>) {
  const [state, setState] = React.useState({ scrolled: false, scrollable: false });
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const next = {
        scrolled: el.scrollTop > 0,
        scrollable: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
      };
      setState((prev) => (prev.scrolled === next.scrolled && prev.scrollable === next.scrollable ? prev : next));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [ref]);
  return state;
}

/** Lets the caption name the scroll region without the caller wiring ids. */
const CaptionContext = React.createContext<{ id: string; register: (present: boolean) => void } | null>(null);

type TableProps = React.ComponentProps<"table"> & {
  /** Classes for the scroll container. Give it a max height to keep the header in view while rows scroll. */
  containerClassName?: string;
  /** Names the scroll region when it can scroll. Defaults to the table caption. */
  "aria-label"?: string;
};

/**
 * Marks the heading of the column under the pointer, so a cell's two coordinates both show: the row takes its
 * hover wash and the column's heading darkens to full ink. Pointer only; keyboard focus leaves headings alone.
 */
function markColumn(table: HTMLTableElement, index: number | null) {
  const head = table.tHead;
  const cells = head?.rows[head.rows.length - 1]?.cells;
  if (!cells) return;
  for (let i = 0; i < cells.length; i++) cells[i]!.toggleAttribute("data-col-hover", i === index);
}

function onPointerOverCell(event: React.PointerEvent<HTMLTableElement>) {
  if (event.pointerType !== "mouse") return;
  const cell = (event.target as Element).closest("td,th");
  const inBody = cell?.parentElement?.parentElement?.tagName === "TBODY";
  markColumn(event.currentTarget, cell && inBody ? (cell as HTMLTableCellElement).cellIndex : null);
}

/**
 * A semantic table inside its own scroll container. The header sticks to the top of the container, and its
 * line darkens once rows have scrolled beneath it. A table rests on the page: it has a line and no shadow.
 */
function Table({ className, containerClassName, "aria-label": ariaLabel, ...props }: TableProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const { scrolled, scrollable } = useScrollState(ref);
  const captionId = React.useId();
  const [hasCaption, setHasCaption] = React.useState(false);

  return (
    <CaptionContext.Provider value={{ id: captionId, register: setHasCaption }}>
      <div
        ref={ref}
        data-slot="table-container"
        data-scrolled={scrolled || undefined}
        tabIndex={scrollable ? 0 : undefined}
        role={scrollable ? "region" : undefined}
        aria-label={scrollable ? ariaLabel : undefined}
        aria-labelledby={scrollable && !ariaLabel ? props["aria-labelledby"] ?? (hasCaption ? captionId : undefined) : undefined}
        className={cn(
          "group/table relative w-full overflow-auto rounded-xl border border-border bg-card text-card-foreground",
          "outline-none focus-visible:focus-ring",
          containerClassName,
        )}
      >
        <table
          data-slot="table"
          className={cn("w-full caption-bottom border-separate border-spacing-0 text-ui", className)}
          {...props}
          onPointerOver={(event) => {
            onPointerOverCell(event);
            props.onPointerOver?.(event);
          }}
          onPointerLeave={(event) => {
            markColumn(event.currentTarget, null);
            props.onPointerLeave?.(event);
          }}
        />
      </div>
    </CaptionContext.Provider>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn(
        // Sticky cells, not a sticky thead: cells stick reliably in every engine.
        "[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:border-b [&_th]:border-border [&_th]:bg-card",
        "[&_th]:transition-[border-color] [&_th]:duration-(--etro-dur-base) [&_th]:ease-out",
        "group-data-scrolled/table:[&_th]:border-border-strong",
        className,
      )}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" className={cn("[&>tr:last-child>*]:border-b-0", className)} {...props} />;
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        // Totals stay in view at the bottom of the scroll container, the way the header stays at the top.
        "font-medium [&_td]:sticky [&_td]:bottom-0 [&_td]:z-10 [&_td]:border-b-0",
        "[&_td]:border-t [&_td]:border-border [&_td]:bg-[color-mix(in_oklab,var(--muted)_70%,var(--card))]",
        className,
      )}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        // Hover is the neutral tint and a chosen row is the selection tint. Colour only, so nothing moves or resizes.
        "transition-colors duration-(--etro-dur-fast) ease-out",
        "[tbody>&]:hover:bg-accent",
        "data-[state=selected]:bg-selected [tbody>&]:hover:data-[state=selected]:bg-selected",
        "aria-selected:bg-selected [tbody>&]:hover:aria-selected:bg-selected",
        className,
      )}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      scope="col"
      className={cn(
        "h-8 px-3 text-left align-middle text-meta font-medium whitespace-nowrap text-muted-foreground",
        // The heading of the column under the pointer darkens to full ink.
        "transition-colors duration-(--etro-dur-fast) ease-out data-col-hover:text-foreground reduced:transition-none",
        "first:pl-4 last:pr-4 [&:has([role=checkbox])]:w-10 [&:has([role=checkbox])]:pr-0",
        // A row header (scope="row") in the body reads like a cell with emphasis.
        "[tbody_&]:h-auto [tbody_&]:border-b [tbody_&]:border-border [tbody_&]:py-2 [tbody_&]:text-ui [tbody_&]:font-medium [tbody_&]:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "border-b border-border px-3 py-2 align-middle first:pl-4 last:pr-4 [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  const ctx = React.useContext(CaptionContext);
  const register = ctx?.register;
  React.useEffect(() => {
    register?.(true);
    return () => register?.(false);
  }, [register]);
  return (
    <caption
      id={ctx?.id}
      data-slot="table-caption"
      className={cn("px-4 py-3 text-left text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

export { Table, TableBody, TableCaption, TableCell, TableFooter, TableHead, TableHeader, TableRow };
