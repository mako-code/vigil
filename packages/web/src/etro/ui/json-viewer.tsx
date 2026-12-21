"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { ChevronRightIcon } from "@/etro/ui/icons-navigation";
import { flushSync } from "react-dom";
import { EXIT_EASE, springTiming } from "@/etro/hooks/use-flip";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { CopyButton } from "@/etro/ui/copy-button";
import { Glide, boxOf, useGlide } from "@/etro/ui/glide";
import { Roll, RollNumber } from "@/etro/ui/roll";
import { useStrike } from "@/etro/ui/strike";
import { defineMessages, translator, useEtroMessages, type Translate } from "@/etro/lib/etro-locale";

/** json-viewer's words in German, keyed by the English it writes. English lists only its plural forms. */
const i18n = defineMessages("json-viewer", {
  en: {
    "{n} items": { one: "{n} item", other: "{n} items" },
    "{n} keys": { one: "{n} key", other: "{n} keys" },
  },
  de: {
    "Path {focus}": "Pfad {focus}",
    "Copy value": "Wert kopieren",
    "{n} items": { one: "{n} Eintrag", other: "{n} Einträge" },
    "{n} keys": { one: "{n} Schlüssel", other: "{n} Schlüssel" },
  },
});

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type Branch = Json[] | { [key: string]: Json };
type Node = { path: string; key: string | number | null; value: Json; depth: number; parent: string | null };
/** A row of the tree: a node, or the brace that closes an open one. */
type Row = Node & { kind: "node" | "close"; setsize: number; posinset: number };

export const isBranch = (v: Json): v is Branch => typeof v === "object" && v !== null;

/** The path of a child, as code would write it: `$.rate.amount`, `$.events[0]`, `$["content-type"]`. */
export function childPath(path: string, key: string | number): string {
  if (typeof key === "number") return `${path}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

const entries = (v: Branch): [string | number, Json][] => (Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v));

/** The paths that start open: every branch above `depth`. */
export function openTo(value: Json, depth: number, path = "$", d = 0, out = new Set<string>()): Set<string> {
  if (!isBranch(value) || d >= depth) return out;
  out.add(path);
  for (const [k, v] of entries(value)) openTo(v, depth, childPath(path, k), d + 1, out);
  return out;
}

/** Every leaf's value as text, by path. */
function leaves(value: Json, path = "$", out = new Map<string, string>()): Map<string, string> {
  if (isBranch(value)) for (const [k, v] of entries(value)) leaves(v, childPath(path, k), out);
  else out.set(path, JSON.stringify(value));
  return out;
}

/** The leaves whose value changed between two payloads. A leaf that appeared or went is not a change. */
export function changedPaths(before: Json, after: Json): Set<string> {
  const a = leaves(before);
  const out = new Set<string>();
  for (const [p, v] of leaves(after)) if (a.has(p) && a.get(p) !== v) out.add(p);
  return out;
}

/** True when `row` lies inside the open node at `path`: one of its descendants, or its closing brace. */
export function insideBlock(row: string, path: string): boolean {
  if (row === `${path}#close`) return true;
  if (!row.startsWith(path) || row === path) return false;
  const next = row[path.length];
  return next === "." || next === "[";
}

/** An array counts items, an object keys. */
const countMessage = (v: Branch) => (Array.isArray(v) ? "{n} items" : "{n} keys");

/** A branch's size in words: "3 keys", "1 item". */
export function countWords(v: Branch, t: Translate = translator(i18n)): string {
  const n = entries(v).length;
  return t(countMessage(v), { n, count: n });
}

export type JsonViewerProps = Omit<React.ComponentProps<"div">, "children"> & {
  value: Json;
  /** Names the tree for screen readers, such as "Response body". */
  label: string;
  /** How many levels start open. */
  depth?: number;
  /** Shows the focused row's path above the tree, with a button that copies its value. */
  pathBar?: boolean;
};

/**
 * JSON viewer. A payload as a tree. Opening a node reveals its children by clip, top to bottom, while the rows below
 * slide down from where they were. A closed node shows its count, which rolls. When the payload changes, each value
 * that changed rolls to its new value and a hairline traces under it once. The focused row's path sits above it.
 */
function JsonViewer({ value, label, depth = 2, pathBar = true, className, ...props }: JsonViewerProps) {
  const t = useEtroMessages(i18n);
  const [open, setOpen] = React.useState(() => openTo(value, depth));
  const [focus, setFocus] = React.useState("$");
  const root = React.useRef<HTMLDivElement>(null);
  const running = React.useRef<Animation[]>([]);
  React.useEffect(() => () => running.current.forEach((a) => a.cancel()), []);

  // What changed since the last payload: those values roll and trace once.
  const [changed, setChanged] = React.useState<{ paths: Set<string>; stamp: number }>({ paths: new Set(), stamp: 0 });
  const last = React.useRef(value);
  React.useEffect(() => {
    const prev = last.current;
    last.current = value;
    if (prev === value) return;
    const paths = changedPaths(prev, value);
    if (paths.size) setChanged((c) => ({ paths, stamp: c.stamp + 1 }));
  }, [value]);

  // Every row in order: the tree is flat, each row a tree item at its level, as the tree view draws one.
  const rows = React.useMemo(() => {
    const out: Row[] = [];
    const walk = (v: Json, path: string, key: string | number | null, d: number, parent: string | null, setsize: number, posinset: number) => {
      out.push({ kind: "node", path, key, value: v, depth: d, parent, setsize, posinset });
      if (!isBranch(v) || !open.has(path)) return;
      const kids = entries(v);
      kids.forEach(([k, c], i) => walk(c, childPath(path, k), k, d + 1, path, kids.length, i + 1));
      out.push({ kind: "close", path: `${path}#close`, key: null, value: v, depth: d, parent: path, setsize: 0, posinset: 0 });
    };
    walk(value, "$", null, 0, null, 1, 1);
    return out;
  }, [value, open]);
  const visible = React.useMemo(() => rows.filter((r) => r.kind === "node"), [rows]);

  const rowEls = () => [...(root.current?.querySelectorAll<HTMLElement>("[data-row-path]") ?? [])];
  const stop = () => {
    running.current.forEach((a) => a.cancel());
    running.current = [];
  };
  const toggle = (path: string, next?: boolean) => {
    const isOpen = open.has(path);
    const want = next ?? !isOpen;
    if (want === isOpen) return;
    stop();
    const el = root.current;
    const timing = el ? springTiming(el, "morph") : null;
    if (want) {
      const commit = () => setOpen((o) => new Set(o).add(path));
      if (!el || !timing) return commit();
      const before = new Map(rowEls().map((r) => [r.dataset.rowPath!, r.offsetTop]));
      flushSync(commit);
      const els = rowEls();
      const added = els.filter((r) => insideBlock(r.dataset.rowPath!, path));
      const runs: Animation[] = [];
      // Each new row shows once the opening has passed it, so the block reads as one piece opening downward.
      added.forEach((r, i) =>
        runs.push(
          r.animate(
            [
              { clipPath: "inset(0 0 100% 0)", offset: 0 },
              { clipPath: "inset(0 0 100% 0)", offset: Math.min(0.99, i / added.length) },
              { clipPath: "inset(0 0 0% 0)", offset: Math.min(1, (i + 1) / added.length) },
            ],
            timing,
          ),
        ),
      );
      for (const r of els) {
        const top = before.get(r.dataset.rowPath!);
        if (top === undefined || added.includes(r)) continue;
        const dy = top - r.offsetTop;
        if (Math.abs(dy) > 0.5) runs.push(r.animate([{ translate: `0 ${dy.toFixed(1)}px` }, { translate: "0 0" }], timing));
      }
      running.current = runs;
      return;
    }
    const commit = () =>
      setOpen((o) => {
        const n = new Set(o);
        n.delete(path);
        return n;
      });
    if (!el || !timing) return commit();
    // The block folds away, accelerating, and the rows below rise to meet its node; then the layout lets go.
    const els = rowEls();
    const block = els.filter((r) => insideBlock(r.dataset.rowPath!, path));
    const end = els.indexOf(block[block.length - 1]!);
    const h = block.reduce((n, r) => n + r.offsetHeight, 0);
    const exit: KeyframeAnimationOptions = { duration: 180, easing: EXIT_EASE, fill: "forwards" };
    const runs = [
      ...block.map((r) => r.animate([{ opacity: 1 }, { opacity: 0 }], { ...exit, duration: 120 })),
      ...els.slice(end + 1).map((r) => r.animate([{ translate: "0 0" }, { translate: `0 ${-h}px` }], exit)),
    ];
    running.current = runs;
    Promise.all(runs.map((a) => a.finished)).then(
      () => {
        if (running.current !== runs) return;
        flushSync(commit);
        runs.forEach((a) => a.cancel());
        running.current = [];
      },
      () => {},
    );
  };

  // Rows are memoized; they toggle through this stable callback, which always calls the latest toggle.
  const toggleRef = React.useRef(toggle);
  React.useLayoutEffect(() => {
    toggleRef.current = toggle;
  });
  const onToggle = React.useCallback((path: string) => toggleRef.current(path), []);

  const focusPath = (path: string) => {
    setFocus(path);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus());
  };

  const onKey = (e: React.KeyboardEvent) => {
    const i = visible.findIndex((n) => n.path === focus);
    const node = visible[i];
    if (!node) return;
    const branch = isBranch(node.value);
    const go = (j: number) => visible[j] && focusPath(visible[j]!.path);
    switch (e.key) {
      case "ArrowDown":
        go(Math.min(visible.length - 1, i + 1));
        break;
      case "ArrowUp":
        go(Math.max(0, i - 1));
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(visible.length - 1);
        break;
      case "ArrowRight":
        if (branch && !open.has(node.path)) toggle(node.path, true);
        else if (branch) go(i + 1);
        break;
      case "ArrowLeft":
        if (branch && open.has(node.path)) toggle(node.path, false);
        else if (node.parent) focusPath(node.parent);
        break;
      case "Enter":
      case " ":
        if (branch) toggle(node.path);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  // One neutral wash glides from row to row under a mouse, never from touch.
  const wash = useGlide();
  const { to } = wash;
  const treeRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      root.current = el;
      if (!el) return;
      const over = (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        const row = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-slot=json-viewer-item]") : null;
        if (row && el.contains(row)) to(boxOf(row, {}, el));
      };
      const leave = () => to(null);
      el.addEventListener("pointerover", over);
      el.addEventListener("pointerleave", leave);
      return () => {
        el.removeEventListener("pointerover", over);
        el.removeEventListener("pointerleave", leave);
      };
    },
    [to],
  );

  const focusValue = visible.find((n) => n.path === focus)?.value;
  return (
    <div data-slot="json-viewer" className={cn("grid min-w-0 gap-2", className)} {...props}>
      {pathBar ? (
        <div data-slot="json-viewer-path" className="flex min-h-8 min-w-0 items-center gap-1 rounded-lg border border-border bg-muted py-0.5 pr-1 pl-3">
          <code className="min-w-0 flex-1 truncate font-mono text-meta text-foreground" aria-label={t("Path {focus}", { focus })}>
            <Roll k={focus} nowrap className="max-w-full [&>span]:truncate">
              {focus}
            </Roll>
          </code>
          <CopyButton value={() => JSON.stringify(focusValue ?? null, null, 2)} size="xs" variant="ghost">
            {t("Copy value")}
          </CopyButton>
        </div>
      ) : null}
      <div ref={treeRef} role="tree" aria-label={label} data-slot="json-viewer-tree" onKeyDown={onKey} className="relative isolate min-w-0 p-1 font-mono text-ui outline-none">
        <Glide glide={wash} kind="hover" slot="json-viewer-wash" className="-z-10" />
        {rows.map((r) =>
          r.kind === "close" ? (
            <div key={r.path} data-row-path={r.path} aria-hidden="true" className="relative flex min-h-5 pr-2" style={pad(r.depth)}>
              <Guides depth={r.depth} />
              <span className="mr-0.5 w-4 flex-none" />
              <span className="text-muted-foreground">{Array.isArray(r.value) ? "]" : "}"}</span>
            </div>
          ) : (
            <Item
              key={r.path}
              path={r.path}
              name={r.key}
              value={r.value}
              depth={r.depth}
              setsize={r.setsize}
              posinset={r.posinset}
              open={open.has(r.path)}
              focused={focus === r.path}
              hit={changed.paths.has(r.path) ? changed.stamp : 0}
              onFocusPath={setFocus}
              onToggle={onToggle}
            />
          ),
        )}
      </div>
    </div>
  );
}

const pad = (depth: number) => ({ paddingLeft: `${4 + depth * 16}px` });

/** The guide of each open node above a row: a hairline down its indent, so a block reads as one. */
function Guides({ depth }: { depth: number }) {
  return (
    <>
      {Array.from({ length: depth }, (_, k) => (
        <span key={k} aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-border-strong" style={{ left: `${4 + k * 16 + 7.5}px` }} />
      ))}
    </>
  );
}

type ItemProps = {
  path: string;
  name: string | number | null;
  value: Json;
  depth: number;
  setsize: number;
  posinset: number;
  open: boolean;
  focused: boolean;
  hit: number;
  onFocusPath: (p: string) => void;
  onToggle: (p: string) => void;
};

/** One row. Memoized on plain props, so opening a node redraws only the rows that changed. */
const Item = React.memo(function Item({ path, name: key, value, depth, setsize, posinset, open, focused, hit, onFocusPath, onToggle }: ItemProps) {
  const branch = isBranch(value);
  const strike = useStrike<HTMLDivElement>({ keys: [] });
  const [lo, hi] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  const count = branch ? entries(value).length : 0;
  const t = useEtroMessages(i18n);
  return (
    <div
      ref={strike}
      role="treeitem"
      aria-expanded={branch ? open : undefined}
      aria-level={depth + 1}
      aria-setsize={setsize}
      aria-posinset={posinset}
      aria-selected={focused}
      tabIndex={focused ? 0 : -1}
      data-path={path}
      data-row-path={path}
      data-slot="json-viewer-item"
      onFocus={() => onFocusPath(path)}
      onClick={(e) => {
        e.currentTarget.focus();
        if (branch) onToggle(path);
      }}
      className={cn(
        "etro-press relative flex min-h-6 items-start rounded-md py-0.5 pr-2 outline-none [--etro-press-scale:var(--etro-press-row)] [-webkit-tap-highlight-color:transparent] [touch-action:manipulation]",
        "focus-visible:focus-ring-inset",
        branch ? "cursor-pointer active:bg-mark-wash" : "cursor-default",
      )}
      style={pad(depth)}
    >
      <Guides depth={depth} />
      <span aria-hidden="true" className="mr-0.5 grid h-5 w-4 flex-none place-items-center text-muted-foreground">
        {branch ? <ChevronRightIcon size={14} className={cn("size-3.5 transition-[rotate] duration-(--etro-dur-morph) ease-morph", open && "rotate-90")} /> : null}
      </span>
      {key !== null ? (
        <>
          <span className={typeof key === "number" ? "text-muted-foreground" : "font-medium text-foreground"}>{typeof key === "number" ? key : `"${key}"`}</span>
          <span className="whitespace-pre text-muted-foreground">: </span>
        </>
      ) : null}
      {branch ? (
        <>
          <span className="text-muted-foreground">{lo}</span>
          {open ? null : (
            <>
              <span className="mx-1 inline-flex font-sans text-meta leading-5 whitespace-pre text-muted-foreground">
                {t(countMessage(value), { n: <RollNumber value={count} />, count })}
              </span>
              <span className="text-muted-foreground">{hi}</span>
            </>
          )}
        </>
      ) : (
        <Leaf value={value} hit={hit} />
      )}
    </div>
  );
});

const LEAF: Record<string, string> = { string: "text-success-text", number: "text-warning-text", boolean: "text-info-text", object: "text-info-text" };

/** A value. When it changes, it rolls to the new value and a hairline traces under it once. */
function Leaf({ value, hit }: { value: Json; hit: number }) {
  const text = JSON.stringify(value);
  const line = React.useRef<HTMLSpanElement>(null);
  const reduced = useParadigm() === "reduced";
  React.useEffect(() => {
    const el = line.current;
    if (!hit || !el || reduced || typeof el.animate !== "function") return;
    // It draws on, holds still, then fades: three parts, each a short motion of its own.
    const a = el.animate(
      [
        { scale: "0 1", opacity: 1, easing: "cubic-bezier(0.2, 0, 0, 1)" },
        { scale: "1 1", opacity: 1, offset: 0.3 },
        { scale: "1 1", opacity: 1, offset: 0.7, easing: "ease-in" },
        { scale: "1 1", opacity: 0 },
      ],
      { duration: 1100 },
    );
    return () => a.cancel();
  }, [hit, reduced]);
  return (
    <span className={cn("relative min-w-0 [overflow-wrap:anywhere]", LEAF[typeof value])}>
      <Roll k={text}>{text}</Roll>
      <span ref={line} aria-hidden="true" className="pointer-events-none absolute inset-x-0 -bottom-px h-px origin-left bg-mark opacity-0" />
    </span>
  );
}

const MemoJsonViewer = React.memo(JsonViewer);

export { MemoJsonViewer as JsonViewer };
