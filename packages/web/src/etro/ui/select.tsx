"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Select as BaseSelect } from "@base-ui/react/select";
import { ChevronDownIcon, ChevronUpIcon } from "@/etro/ui/icons-navigation";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { useWarmHost, useWarmOpen } from "@/etro/lib/warm-portal";
import { HighlightGlide } from "@/etro/ui/glide";
import { DrawnCheck, Roll } from "@/etro/ui/roll";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** select's words in German, keyed by the English it writes. */
const i18n = defineMessages("select", {
  de: {
    "Region": "Bereich",
    "Frankfurt": "Frankfurt",
    "London": "London",
  },
});

/** Trigger edge and states, shared with the other popup fields so they read as one family. */
const triggerBaseClassName = cn(
  "inline-flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-card text-start text-ui text-foreground",
  "transition-[border-color,background-color] duration-(--etro-dur-fade) ease-out",
  // Pointed at, the edge shifts toward lavender; open, it is lavender. A trigger that draws its own ring skips the outline.
  "outline-none hover:border-mark-edge",
  "focus-visible:border-mark not-data-ring:focus-visible:focus-ring-inset data-popup-open:border-mark",
  "data-disabled:cursor-not-allowed data-disabled:opacity-50 data-invalid:border-destructive aria-invalid:border-destructive",
  "[&_svg]:pointer-events-none [&_svg]:shrink-0",
);

/**
 * The same, with a press drawn in CSS for triggers that do not run the strike: the field snaps down and its edge
 * takes the lavender while it is held.
 */
const triggerClassName = cn(
  triggerBaseClassName,
  "pressable [--etro-scale-press:var(--etro-press-row)] active:not-data-disabled:border-mark active:not-data-disabled:bg-[color-mix(in_oklab,var(--card),var(--mark)_8%)]",
);

/**
 * The popup surface: it unfolds out of its anchor from Base UI's --transform-origin, from 94% and a step toward the
 * trigger, on the unfold spring, and folds back accelerating. It floats, so it has a shadow and no line. Dark grounds
 * and high contrast add the line, because a shadow does not read there.
 */
const popupClassName = cn(
  "etro-unfold relative isolate min-w-(--anchor-width) overflow-hidden rounded-xl border border-transparent bg-popover text-popover-foreground shadow-float outline-none dark:border-border hc:border-border",
);

/**
 * When the list lies over the trigger (Base UI's data-side="none"), it unfolds instead of growing: it starts as the
 * band of the chosen row, exactly over the trigger's text, and opens upward and downward from it on the reveal
 * spring, folding back into that band on close. The clip leaves 2rem at the sides so the shadow is never cut.
 */
const unfoldClassName = cn(
  "data-[side=none]:[clip-path:inset(-2rem)]",
  "data-[side=none]:data-starting-style:[clip-path:inset(var(--select-above,0px)_-2rem_var(--select-below,0px)_-2rem)] data-[side=none]:data-ending-style:[clip-path:inset(var(--select-above,0px)_-2rem_var(--select-below,0px)_-2rem)]",
  "data-[side=none]:data-starting-style:scale-100 data-[side=none]:data-ending-style:scale-100 data-[side=none]:data-starting-style:[filter:none] data-[side=none]:data-ending-style:[filter:none]",
  "data-[side=none]:[transition-property:clip-path,opacity] data-[side=none]:[transition-duration:var(--etro-dur-unfold),var(--etro-dur-fade)] data-[side=none]:[transition-timing-function:var(--etro-spring-unfold),ease-out]",
  "data-[side=none]:data-ending-style:[transition-duration:var(--etro-dur-exit)] data-[side=none]:data-ending-style:[transition-timing-function:cubic-bezier(0.3,0,0.8,0.15)]",
);

/**
 * A row in a list. It is 28px tall and rounded by the popup's corner less its 4px padding. One lavender wash glides
 * from row to row with the pointer or the keys. The chosen row carries the selection tint and a check that draws on
 * as the list arrives. The wash takes the tint's place while it is on that row, so the two never stack.
 */
const itemClassName = cn(
  "etro-item flex min-h-7 cursor-default items-center gap-2 rounded-md py-1 ps-2 pe-8 text-ui outline-none select-none",
  "data-selected:bg-selected data-highlighted:bg-[var(--menu-highlight,var(--mark-wash))] data-selected:data-highlighted:bg-[var(--menu-highlight,var(--mark-wash))]",
  "data-disabled:pointer-events-none data-disabled:opacity-50",
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
);

/** Whether the open select is modal, so the popup can lay a transparent backdrop over the page it blocks. */
const ModalContext = React.createContext(true);

function Select<Value, Multiple extends boolean | undefined = false>({
  modal = true,
  ...props
}: BaseSelect.Root.Props<Value, Multiple>) {
  // Base UI's Select cannot keep its popup mounted, so its first open is warmed by a twin alone.
  useWarmOpen("select", SelectTwin);
  return (
    <ModalContext.Provider value={modal}>
      <BaseSelect.Root data-slot="select" modal={modal} {...props} inputRef={mergeRefs(unpinHiddenInput, props.inputRef)} />
    </ModalContext.Provider>
  );
}

type SelectTriggerProps = BaseSelect.Trigger.Props & { size?: "sm" | "default" | "lg" };

/**
 * The trigger traces the pointer along its edge, strikes toward a press, and draws the focus ring round itself. Its
 * chevron turns the short way while the list is open and dips toward it under the pointer.
 */
function SelectTrigger({ className, children, size = "default", ref, ...props }: SelectTriggerProps) {
  const surface = useSurface<HTMLElement>({ keys: [" ", "Enter"] });
  return (
    <BaseSelect.Trigger
      data-slot="select-trigger"
      data-size={size}
      data-ring=""
      ref={mergeRefs(surface, ref) as React.Ref<HTMLButtonElement>}
      className={cn(
        triggerBaseClassName,
        "etro-host etro-press group/select-trigger [--etro-bw:1px] [--etro-r:6px]",
        size === "sm" && "min-h-7 px-2 py-0.5",
        size === "default" && "min-h-8 px-3 py-1",
        size === "lg" && "min-h-9 px-3 py-1.5",
        className,
      )}
      {...props}
    >
      <Trace />
      {children}
      <BaseSelect.Icon data-slot="select-icon" className="flex text-muted-foreground">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={cn(
            "size-3.5 overflow-visible [stroke-width:var(--etro-icon-stroke,1.5)]",
            "[transition:rotate_var(--etro-dur-morph)_var(--etro-spring-morph),translate_var(--etro-dur-morph)_var(--etro-spring-morph)]",
            "group-data-hover/select-trigger:translate-y-[calc(1px*var(--etro-reach))] group-data-popup-open/select-trigger:translate-y-0 group-data-popup-open/select-trigger:rotate-180",
          )}
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </BaseSelect.Icon>
    </BaseSelect.Trigger>
  );
}

/** The chosen value. A new choice rolls in from below as the old one leaves upward. */
function SelectValue({ className, ...props }: BaseSelect.Value.Props) {
  return (
    <BaseSelect.Value
      data-slot="select-value"
      className={cn("flex min-w-0 flex-1 items-center gap-2 data-placeholder:text-muted-foreground", className)}
      render={(valueProps, state) => (
        <span {...valueProps}>
          <Roll k={state.placeholder ? "\u0000placeholder" : String(JSON.stringify(state.value))} nowrap className="min-w-0">
            <span className="flex min-w-0 items-center gap-2">{valueProps.children}</span>
          </Roll>
        </span>
      )}
      {...props}
    />
  );
}

type SelectContentProps = BaseSelect.Popup.Props &
  Pick<BaseSelect.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset" | "alignItemWithTrigger">;

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = false,
  ref,
  ...props
}: SelectContentProps) {
  const modal = React.useContext(ModalContext);
  const host = useWarmHost();
  const reduced = useParadigm() === "reduced";
  // The band of the chosen row, measured once Base UI has laid the list over the trigger and before the first
  // paint. Under reduced motion the band stays unset and the list only fades.
  const unfoldRef = React.useCallback(
    (popup: HTMLDivElement | null) => {
      if (!popup || reduced) return;
      const frame = requestAnimationFrame(() => {
        if (popup.getAttribute("data-side") !== "none") return;
        const row = popup.querySelector<HTMLElement>("[role=option][data-selected]") ?? popup.querySelector<HTMLElement>("[role=option]");
        if (!row) return;
        const p = popup.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        const transition = popup.style.transition;
        popup.style.transition = "none";
        popup.style.setProperty("--select-above", `${Math.max(0, r.top - p.top).toFixed(1)}px`);
        popup.style.setProperty("--select-below", `${Math.max(0, p.bottom - r.bottom).toFixed(1)}px`);
        popup.getBoundingClientRect();
        popup.style.transition = transition;
      });
      return () => cancelAnimationFrame(frame);
    },
    [reduced],
  );
  return (
    <BaseSelect.Portal container={host}>
      {/* A modal select already blocks the page outside it; the backdrop makes that state visible to audits. */}
      {modal ? <BaseSelect.Backdrop data-slot="select-backdrop" className="fixed inset-0 z-50" /> : null}
      <BaseSelect.Positioner
        className="z-50 outline-none"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
      >
        <BaseSelect.Popup
          data-slot="select-content"
          className={cn(popupClassName, unfoldClassName, className)}
          {...props}
          ref={mergeRefs(unfoldRef, ref)}
        >
          <BaseSelect.ScrollUpArrow className="absolute inset-x-0 top-0 z-10 flex h-6 items-center justify-center bg-popover text-muted-foreground">
            <ChevronUpIcon size={16} className="size-4" aria-hidden="true" />
          </BaseSelect.ScrollUpArrow>
          <BaseSelect.List className="relative isolate max-h-[min(var(--available-height),22rem)] scroll-py-1 overflow-y-auto overscroll-contain p-1">
            <HighlightGlide />
            {children}
          </BaseSelect.List>
          <BaseSelect.ScrollDownArrow className="absolute inset-x-0 bottom-0 z-10 flex h-6 items-center justify-center bg-popover text-muted-foreground">
            <ChevronDownIcon size={16} className="size-4" aria-hidden="true" />
          </BaseSelect.ScrollDownArrow>
        </BaseSelect.Popup>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  );
}

function SelectItem({ className, children, ...props }: BaseSelect.Item.Props) {
  return (
    <BaseSelect.Item data-slot="select-item" className={cn(itemClassName, className)} {...props}>
      <BaseSelect.ItemText className="flex min-w-0 flex-1 items-center gap-2">{children}</BaseSelect.ItemText>
      <BaseSelect.ItemIndicator className="absolute end-2 flex size-4 items-center justify-center text-mark">
        <DrawnCheck className="size-4" />
      </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
  );
}

function SelectGroup({ className, ...props }: BaseSelect.Group.Props) {
  return <BaseSelect.Group data-slot="select-group" className={className} {...props} />;
}

function SelectGroupLabel({ className, ...props }: BaseSelect.GroupLabel.Props) {
  return (
    <BaseSelect.GroupLabel
      data-slot="select-group-label"
      className={cn("px-2 pt-2 pb-1 text-meta font-medium text-muted-foreground", className)}
      {...props}
    />
  );
}

function SelectSeparator({ className, ...props }: BaseSelect.Separator.Props) {
  return <BaseSelect.Separator data-slot="select-separator" className={cn("mx-2 my-1 h-px bg-border", className)} {...props} />;
}

function SelectLabel({ className, ...props }: BaseSelect.Label.Props) {
  return (
    <BaseSelect.Label
      data-slot="select-label"
      className={cn("text-ui font-medium text-foreground", className)}
      {...props}
    />
  );
}

/**
 * The select the idle warm-up opens once per page, out of sight and inert, so the first real open runs on compiled
 * code and styles. It is never shown, focused or announced.
 */
function SelectTwin() {
  const t = useEtroMessages(i18n);
  return (
    <Select open modal={false} defaultValue="frankfurt">
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent finalFocus={false}>
        <SelectGroup>
          <SelectGroupLabel>{t("Region")}</SelectGroupLabel>
          <SelectItem value="frankfurt">{t("Frankfurt")}</SelectItem>
          <SelectItem value="london">{t("London")}</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

export {
  itemClassName,
  popupClassName,
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  triggerClassName,
};
