"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Menu } from "@base-ui/react/menu";
import { ChevronRightIcon } from "@/etro/ui/icons-navigation";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useWarmHost, useWarmPortal, type WarmPortal } from "@/etro/lib/warm-portal";
import { HighlightGlide } from "@/etro/ui/glide";
import { DrawnCheck } from "@/etro/ui/roll";
import { useStrike } from "@/etro/ui/strike";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** dropdown-menu's words in German, keyed by the English it writes. */
const i18n = defineMessages("dropdown-menu", {
  de: {
    "Actions": "Aktionen",
    "File": "Datei",
    "Rename": "Umbenennen",
    "Pinned": "Angeheftet",
    "List": "Liste",
    "Delete": "Löschen",
  },
});

/**
 * Menus in Kinetic hairline. A menu unfolds out of its trigger: from 94% and a step toward the anchor, on the unfold
 * spring, while its rows cascade in 16ms apart. One lavender wash glides from row to row with the pointer or the
 * keys, and the row under it turns its icon lavender and plays the icon's verb. Choosing presses the row; the menu
 * folds back into its trigger 150ms later, accelerating, in 120ms.
 */

/** How long a chosen row shows its press before its menu folds away. */
export const MENU_CHOSEN_MS = 150;
/** @deprecated The blink is gone: a chosen row presses and the menu folds 150ms later. */
export const MENU_BLINK_OFF_MS = 0;

/** Marks a row as chosen, so its menu holds open for 150ms to show the press before it folds. */
export function blinkMenuItem(el: HTMLElement) {
  el.dataset.chosen = "";
}

/** Positioner and popup classes shared by dropdown, context and menubar menus. */
export const menuPositionerClass = "z-50 outline-none";
export const menuPopupClass = cn(
  // A menu floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
  "etro-unfold relative isolate max-h-(--available-height) min-w-48 overflow-y-auto overscroll-contain rounded-xl border border-transparent bg-popover p-1 text-popover-foreground shadow-float outline-none dark:border-border hc:border-border",
  // A chosen row holds the menu open a moment so its press is seen.
  "has-[[data-chosen]]:data-ending-style:[transition-delay:150ms] reduced:has-[[data-chosen]]:data-ending-style:[transition-delay:0ms]",
);
export const menuItemClass = cn(
  // 28px rows, rounded by the menu's corner less its 4px padding. The wash that marks the highlighted row glides in
  // from the popup; a row in a popup without it takes the wash itself.
  "etro-item group/menu-item flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 py-1 text-ui outline-none select-none",
  // The wash is the highlight for the keys as for the pointer, so a row draws no outline of its own.
  "data-highlighted:bg-[var(--menu-highlight,var(--mark-wash))]",
  "data-disabled:pointer-events-none data-disabled:opacity-50",
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
  "[&_svg]:transition-colors [&_svg]:duration-(--etro-dur-fade) data-highlighted:[&_svg:not([class*='text-'])]:text-mark",
);

/** Marks the chosen row when the choice closes the menu. */
function useChosen(closes: boolean | undefined) {
  return (el: HTMLElement) => {
    if (closes !== false) blinkMenuItem(el);
  };
}

/** The root's idle warm-up, for its content. A submenu has none and mounts when it opens. */
const WarmContext = React.createContext<WarmPortal | null>(null);

function DropdownMenu(props: Menu.Root.Props) {
  const warm = useWarmPortal("menu", DropdownMenuTwin);
  return (
    <WarmContext.Provider value={warm}>
      <Menu.Root {...props} />
    </WarmContext.Provider>
  );
}

/** How far a press may travel and still be a tap, in px. */
const TAP_SLOP = 10;

/**
 * Carries a tap to its trigger when the page scrolled the trigger under it: the press landed on the trigger, but by the
 * release the trigger had moved, so the release, and on touch the press the browser sends after it, land on whatever
 * is under the finger now. The menu opens on that press and treats a release outside the trigger as a drag away that
 * cancels the open, so the tap did nothing. While a press that began on the trigger is armed, a stray press or
 * release that stays where the press was, yet no longer lies over the trigger, means the trigger moved: it is sent to
 * the trigger instead, and the stray click is swallowed, so the tap opens the menu and nothing else. A press that
 * travels is a drag and is left alone.
 */
export function carryScrolledTap(trigger: HTMLElement, down: { clientX: number; clientY: number }): () => void {
  const doc = trigger.ownerDocument;
  let carried = false;
  const inside = (e: Event) => e.target instanceof Node && trigger.contains(e.target);
  const still = (e: MouseEvent) => Math.abs(e.clientX - down.clientX) < TAP_SLOP && Math.abs(e.clientY - down.clientY) < TAP_SLOP;
  // The press began on the trigger and the pointer has not travelled, so if it is off the trigger now, the trigger moved.
  const moved = (e: MouseEvent) => {
    const r = trigger.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  const resend = (e: MouseEvent) => {
    const r = trigger.getBoundingClientRect();
    e.stopPropagation();
    e.preventDefault();
    carried = true;
    trigger.dispatchEvent(new MouseEvent(e.type, { bubbles: true, cancelable: true, composed: true, button: 0, buttons: e.type === "mousedown" ? 1 : 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  };
  const onPress = (e: MouseEvent) => {
    if (e.button !== 0 || inside(e) || !still(e) || !moved(e)) return;
    resend(e);
  };
  const onRelease = (e: MouseEvent) => {
    if (e.button !== 0 || inside(e) || !still(e) || !(carried || moved(e))) return;
    resend(e);
  };
  const onClick = (e: MouseEvent) => {
    stop();
    if (!carried || inside(e)) return;
    // The click belongs to the tap the trigger took, not to whatever scrolled under the finger.
    e.stopPropagation();
    e.preventDefault();
  };
  // The browser took the touch for a scroll: no tap to carry.
  const onCancel = () => stop();
  const timer = setTimeout(() => stop(), 1000);
  function stop() {
    clearTimeout(timer);
    doc.removeEventListener("mousedown", onPress, true);
    doc.removeEventListener("mouseup", onRelease, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("pointercancel", onCancel, true);
  }
  doc.addEventListener("mousedown", onPress, true);
  doc.addEventListener("mouseup", onRelease, true);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("pointercancel", onCancel, true);
  return stop;
}

function DropdownMenuTrigger({ onPointerDown, ...props }: Menu.Trigger.Props) {
  const armed = React.useRef<(() => void) | null>(null);
  React.useEffect(() => () => armed.current?.(), []);
  return (
    <Menu.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        armed.current?.();
        armed.current = event.button === 0 ? carryScrolledTap(event.currentTarget, event) : null;
      }}
    />
  );
}

function DropdownMenuPortal(props: Menu.Portal.Props) {
  return <Menu.Portal data-slot="dropdown-menu-portal" {...props} />;
}

type DropdownMenuContentProps = Menu.Popup.Props &
  Pick<Menu.Positioner.Props, "side" | "align" | "sideOffset" | "alignOffset" | "collisionPadding" | "anchor">;

function DropdownMenuContent({
  className,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  alignOffset,
  collisionPadding = 8,
  anchor,
  ref,
  ...props
}: DropdownMenuContentProps) {
  const warm = React.useContext(WarmContext);
  const host = useWarmHost();
  return (
    <Menu.Portal keepMounted={warm?.keepMounted} container={host}>
      <Menu.Positioner
        className={menuPositionerClass}
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        anchor={anchor}
      >
        <Menu.Popup data-slot="dropdown-menu-content" className={cn(menuPopupClass, className)} {...props} ref={mergeRefs<HTMLDivElement>(warm?.popupRef, ref)}>
          <HighlightGlide />
          {props.children as React.ReactNode}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

type DropdownMenuItemProps = Menu.Item.Props & {
  /** Indents the label to line up with checkbox and radio items. */
  inset?: boolean;
  variant?: "default" | "destructive";
};

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  onClick,
  closeOnClick = true,
  ref,
  ...props
}: DropdownMenuItemProps) {
  const chosen = useChosen(closeOnClick);
  const strike = useStrike<HTMLDivElement>({ keys: ["Enter", " "] });
  return (
    <Menu.Item
      data-slot="dropdown-menu-item"
      data-variant={variant}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        chosen(event.currentTarget);
        onClick?.(event);
      }}
      className={cn(
        menuItemClass,
        inset && "pl-8",
        // A destructive row keeps its words and icon in the status tone, on the wash as on the page.
        "data-[variant=destructive]:text-destructive-text data-[variant=destructive]:[&_svg:not([class*='text-'])]:text-destructive-text data-[variant=destructive]:data-highlighted:[&_svg:not([class*='text-'])]:text-destructive-text",
        className,
      )}
      {...props}
      ref={mergeRefs(strike, ref) as React.Ref<HTMLDivElement>}
    />
  );
}

/** A row that holds an on or off setting. Turning it on draws the check on; turning it off undraws it. */
function DropdownMenuCheckboxItem({ className, children, onClick, ref, ...props }: Menu.CheckboxItem.Props) {
  const chosen = useChosen(props.closeOnClick ?? false);
  const strike = useStrike<HTMLDivElement>({ keys: ["Enter", " "] });
  return (
    <Menu.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      onClick={(event) => {
        chosen(event.currentTarget);
        onClick?.(event);
      }}
      className={cn(menuItemClass, "pl-8", className)}
      {...props}
      ref={mergeRefs(strike, ref) as React.Ref<HTMLDivElement>}
    >
      <span className="pointer-events-none absolute left-2 flex size-4 items-center justify-center">
        <Menu.CheckboxItemIndicator keepMounted render={(indicatorProps, state) => (
          <span {...indicatorProps} className="flex">
            <DrawnCheck drawn={state.checked} className="size-4 text-mark" />
          </span>
        )} />
      </span>
      {children}
    </Menu.CheckboxItem>
  );
}

function DropdownMenuRadioGroup(props: Menu.RadioGroup.Props) {
  return <Menu.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

/** A row that is one choice of several. Its dot grows in from nothing on the morph spring when it is chosen. */
function DropdownMenuRadioItem({ className, children, onClick, ref, ...props }: Menu.RadioItem.Props) {
  const chosen = useChosen(props.closeOnClick ?? false);
  const strike = useStrike<HTMLDivElement>({ keys: ["Enter", " "] });
  return (
    <Menu.RadioItem
      data-slot="dropdown-menu-radio-item"
      onClick={(event) => {
        chosen(event.currentTarget);
        onClick?.(event);
      }}
      className={cn(menuItemClass, "pl-8", className)}
      {...props}
      ref={mergeRefs(strike, ref) as React.Ref<HTMLDivElement>}
    >
      <span className="pointer-events-none absolute left-2 flex size-4 items-center justify-center">
        <Menu.RadioItemIndicator
          keepMounted
          className="block size-1.5 scale-0 rounded-full bg-mark transition-[scale] duration-(--etro-dur-morph) ease-morph data-checked:scale-100"
        />
      </span>
      {children}
    </Menu.RadioItem>
  );
}

function DropdownMenuGroup(props: Menu.Group.Props) {
  return <Menu.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuLabel({ className, inset, ...props }: Menu.GroupLabel.Props & { inset?: boolean }) {
  return (
    <Menu.GroupLabel
      data-slot="dropdown-menu-label"
      className={cn("px-2 pt-2 pb-1 text-meta font-medium text-muted-foreground", inset && "pl-8", className)}
      {...props}
    />
  );
}

function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof Menu.Separator>) {
  return (
    <Menu.Separator
      data-slot="dropdown-menu-separator"
      // The divider stops at the text margin, not at the edge of the menu.
      className={cn("mx-2 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

/** A keyboard shortcut hint, set in the text face so key symbols match the labels. Visual only: menus announce the item label. */
function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      aria-hidden="true"
      className={cn("ml-auto pl-4 text-meta text-muted-foreground", className)}
      {...props}
    />
  );
}

function DropdownMenuSub(props: Menu.SubmenuRoot.Props) {
  // A submenu mounts only when it opens, as before. The warm-up is its root menu's alone.
  return (
    <WarmContext.Provider value={null}>
      <Menu.SubmenuRoot {...props} />
    </WarmContext.Provider>
  );
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: Menu.SubmenuTrigger.Props & { inset?: boolean }) {
  return (
    <Menu.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(
        menuItemClass,
        "data-popup-open:bg-[var(--menu-highlight,var(--mark-wash))]",
        inset && "pl-8",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon size={14} className="ml-auto size-3.5" aria-hidden="true" />
    </Menu.SubmenuTrigger>
  );
}

function DropdownMenuSubContent({ sideOffset = -4, alignOffset = -5, ...props }: DropdownMenuContentProps) {
  return (
    <DropdownMenuContent side="right" align="start" sideOffset={sideOffset} alignOffset={alignOffset} {...props} />
  );
}

/**
 * The menu the idle warm-up opens once per page, out of sight and inert, so the first real open runs on compiled code
 * and styles, its shortcut glyphs included. It is never shown, focused or announced.
 */
function DropdownMenuTwin() {
  const t = useEtroMessages(i18n);
  return (
    <DropdownMenu open modal={false}>
      <DropdownMenuTrigger>{t("Actions")}</DropdownMenuTrigger>
      <DropdownMenuContent finalFocus={false}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("File")}</DropdownMenuLabel>
          <DropdownMenuItem>
            {t("Rename")}
            <DropdownMenuShortcut>⌘R</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem checked>{t("Pinned")}</DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value="list">
          <DropdownMenuRadioItem value="list">{t("List")}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuItem variant="destructive">{t("Delete")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
