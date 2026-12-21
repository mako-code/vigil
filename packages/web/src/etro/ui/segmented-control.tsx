"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Radio } from "@base-ui/react/radio";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { Glide, boxOf, useGlide, type Box, type GlideHandle } from "@/etro/ui/glide";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";

type SegmentedControlContextValue = {
  value: unknown;
  select: (value: unknown) => void;
  size: "sm" | "default";
};

const SegmentedControlContext = React.createContext<SegmentedControlContextValue | null>(null);

/**
 * Hide the control for one layout read to find the first ancestor that clips or sizes independently of it.
 * Use that box's width so sliding a panel preserves its room. Only wider boxes are capped at the page edge.
 */
function roomFor(root: HTMLElement): { room: number; past: boolean } {
  const page = document.documentElement.clientWidth;
  const chain: HTMLElement[] = [];
  for (let a = root.parentElement; a && a !== document.documentElement; a = a.parentElement) chain.push(a);
  const before = chain.map((a) => a.getBoundingClientRect().width);
  const shown = root.style.display;
  root.style.display = "none";
  const after = chain.map((a) => a.getBoundingClientRect().width);
  root.style.display = shown;
  let hug: HTMLElement = root;
  for (let i = 0; i < chain.length; i++) {
    const a = chain[i]!;
    const cs = getComputedStyle(a);
    if (Math.abs(before[i]! - after[i]!) < 0.5 || cs.overflowX !== "visible") {
      const left = a.getBoundingClientRect().left + a.clientLeft + parseFloat(cs.paddingLeft);
      const inner = a.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (inner <= page) return roomIn(root, hug, inner, left + inner);
      const right = Math.min(left + inner, page);
      return roomIn(root, hug, Math.max(0, right - Math.max(left, 0)), right);
    }
    hug = a;
  }
  return roomIn(root, hug, page, page);
}

function roomIn(root: HTMLElement, hug: HTMLElement, inner: number, right: number) {
  const outer = (el: HTMLElement) => {
    const cs = getComputedStyle(el);
    return el.getBoundingClientRect().width + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight);
  };
  const own = root.getBoundingClientRect();
  const extra = outer(hug) - own.width;
  return { room: Math.floor(inner - extra), past: own.right > right + 0.5 };
}

const ITEM = ":scope > [data-slot=segmented-control-item]";

/** The chip spans the grid, which may extend beyond the viewport in either direction. */
function followSelection(root: HTMLElement, to: GlideHandle["to"]) {
  let last: { item: HTMLElement; box: Box; width: number } | null = null;
  return () => {
    const item = root.querySelector<HTMLElement>(`${ITEM}[data-checked]`);
    if (!item) {
      if (last) to(null);
      last = null;
      return;
    }
    const origin = root.querySelector<HTMLElement>("[data-slot=segmented-control-thumb]")?.offsetLeft ?? 0;
    const box = boxOf(item, { l: -origin, r: origin }, root);
    const width = root.clientWidth;
    // A resize notification for the new label must not cut its spring short.
    if (last?.item === item && last.width === width && last.box.l === box.l && last.box.r === box.r && last.box.t === box.t && last.box.b === box.b) return;
    if (root.hasAttribute("data-scroll")) {
      const left = item.offsetLeft;
      const right = left + item.offsetWidth;
      if (left < root.scrollLeft) root.scrollLeft = left - 2;
      else if (right > root.scrollLeft + width) root.scrollLeft = right - width + 2;
    }
    to(box, last && last.item !== item ? "glide" : "jump");
    last = { item, box, width };
  };
}

/**
 * Scroll whole labels when equal columns would squeeze them. Wait for 8px of spare room in both
 * measurements before switching back so the layout stays stable near the threshold.
 */
function useScrollingTrack(root: HTMLElement | null) {
  const [track, setTrack] = React.useState<{ count: number; max: number } | null>(null);
  const glide = useGlide();
  const { to } = glide;
  React.useLayoutEffect(() => {
    if (!root) return;
    const sync = followSelection(root, to);
    let entered: number | null = null;
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (!root.isConnected) return;
      const items = [...root.querySelectorAll<HTMLElement>(ITEM)];
      if (items.length < 2) {
        entered = null;
        setTrack(null);
        return;
      }
      const cs = getComputedStyle(root);
      const widest = Math.max(...items.map((i) => i.scrollWidth));
      const need = widest * items.length + parseFloat(cs.columnGap || "0") * (items.length - 1) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      const { room, past } = roomFor(root);
      const scroll = entered === null
        ? items.some((i) => i.scrollWidth > i.clientWidth + 1) || past || need > room + 0.5
        : room < Math.max(need, entered) + 8;
      entered = scroll ? entered ?? room : null;
      setTrack((t) => !scroll ? null : t?.count === items.length && Math.abs(t.max - room) <= 1 ? t : { count: items.length, max: Math.max(0, room) });
    };
    measure();
    sync();
    const schedule = () => {
      sync();
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const observe = () => {
      if (!ro) return;
      ro.disconnect();
      ro.observe(document.documentElement);
      if (root.parentElement) ro.observe(root.parentElement);
      ro.observe(root);
      for (const item of root.querySelectorAll(ITEM)) ro.observe(item);
    };
    observe();
    const mo = new MutationObserver((changes) => {
      if (changes.some((c) => c.type === "childList" && c.target === root)) {
        observe();
        schedule();
      } else sync();
    });
    mo.observe(root, { attributes: true, attributeFilter: ["data-checked", "data-scroll", "dir"], childList: true, subtree: true });
    return () => {
      ro?.disconnect();
      mo.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [root, to]);
  return { track, glide };
}

function useSegmentedControl() {
  const ctx = React.useContext(SegmentedControlContext);
  if (!ctx) throw new Error("SegmentedControlItem must be used inside <SegmentedControl>");
  return ctx;
}

export type SegmentedControlProps<Value = string> = Omit<
  RadioGroup.Props<Value>,
  "value" | "defaultValue" | "onValueChange"
> & {
  value?: Value;
  defaultValue?: Value;
  onValueChange?: (value: Value) => void;
  size?: "sm" | "default";
};

/**
 * One choice from a few. The chip stretches slightly as it travels. A new pointer or arrow-key
 * selection continues from the chip's current position, even mid-flight.
 */
function SegmentedControl<Value = string>({
  value: valueProp,
  defaultValue,
  onValueChange,
  size = "default",
  className,
  children,
  ref,
  style,
  ...props
}: SegmentedControlProps<Value>) {
  const [value, setValue] = useControllableState<Value | undefined>({
    value: valueProp,
    defaultValue,
    onChange: (next) => onValueChange?.(next as Value),
    name: "SegmentedControl",
  });
  const select = React.useCallback((next: unknown) => setValue(next as Value), [setValue]);
  const ctx = React.useMemo(() => ({ value, select, size }), [value, select, size]);
  const [root, setRoot] = React.useState<HTMLDivElement | null>(null);
  const { track, glide } = useScrollingTrack(root);

  return (
    <SegmentedControlContext.Provider value={ctx}>
      <RadioGroup<Value>
        data-slot="segmented-control"
        data-scroll={track ? true : undefined}
        // null keeps the group controlled when nothing is chosen yet.
        value={(value ?? null) as Value}
        onValueChange={(next) => select(next)}
        className={cn(
          "relative isolate inline-grid auto-cols-fr grid-flow-col items-stretch gap-0.5 rounded-lg bg-muted p-0.5 text-muted-foreground inset-ring inset-ring-border",
          "data-scroll:auto-cols-max data-scroll:overflow-x-auto data-scroll:overflow-y-hidden data-scroll:overscroll-x-contain data-scroll:[scrollbar-width:none] data-scroll:[&::-webkit-scrollbar]:hidden",
          "data-disabled:opacity-50",
          className,
        )}
        {...props}
        style={!track ? style : typeof style === "function" ? (state) => ({ ...style(state), maxWidth: track.max }) : { ...style, maxWidth: track.max }}
        ref={mergeRefs(setRoot, ref) as React.Ref<HTMLDivElement>}
      >
        <Glide glide={glide} kind="chip" slot="segmented-control-thumb" className="-z-10" style={track ? { gridColumn: `1 / span ${track.count}` } : undefined} />
        {children}
      </RadioGroup>
    </SegmentedControlContext.Provider>
  );
}

type SegmentedControlItemProps<Value = string> = Omit<Radio.Root.Props<Value>, "value"> & { value: Value };

function SegmentedControlItem<Value = string>({
  value,
  className,
  children,
  onPointerDown,
  disabled,
  ref,
  ...props
}: SegmentedControlItemProps<Value>) {
  const ctx = useSegmentedControl();
  const surface = useSurface<HTMLElement>({ keys: [" "] });
  return (
    <Radio.Root<Value>
      data-slot="segmented-control-item"
      value={value}
      disabled={disabled}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        // Start on the first mouse frame. Base UI resolves restrictions inherited from
        // a group or a field on the actual radio, before its normal click handler runs.
        if (event.pointerType !== "mouse" || event.button !== 0 || event.defaultPrevented || event.baseUIHandlerPrevented) return;
        if (!event.currentTarget.matches(":disabled, [data-disabled], [data-readonly]")) ctx.select(value);
      }}
      className={cn(
        "etro-host etro-press relative inline-flex min-w-6 cursor-pointer items-center justify-center gap-1.5 rounded-md text-ui font-medium whitespace-nowrap select-none [--etro-r:6px]",
        ctx.size === "sm" ? "h-6 px-2 [&_svg:not([class*='size-'])]:size-3.5" : "h-7 px-3",
        "outline-none not-data-disabled:hover:text-foreground data-checked:text-foreground",
        "data-checked:not-data-disabled:data-hover:bg-[color-mix(in_oklab,var(--mark)_9%,transparent)] data-press:bg-mark-wash",
        "data-readonly:cursor-default data-disabled:cursor-not-allowed data-disabled:opacity-50",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg]:transition-colors [&_svg]:duration-(--etro-dur-fade) data-checked:[&_svg:not([class*='text-'])]:text-mark",
        className,
      )}
      {...props}
      ref={mergeRefs(surface, ref) as React.Ref<HTMLButtonElement>}
      inputRef={mergeRefs(unpinHiddenInput, props.inputRef)}
    >
      <Trace rim={false} />
      {children}
    </Radio.Root>
  );
}

export { SegmentedControl, SegmentedControlItem };
