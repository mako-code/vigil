"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Command as Cmdk } from "cmdk";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { createChangeEventDetails } from "@base-ui/react/internals/createBaseUIEventDetails";
import { SearchIcon } from "@/etro/ui/icons-navigation";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { describeHotkey, useHotkeyGlyphs, useHotkeys } from "@/etro/hooks/use-hotkeys";
import { usePlatform } from "@/etro/hooks/use-platform";
import { cn } from "@/etro/lib/utils";
import { EnterIcon } from "@/etro/ui/icons-direction";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** command's words in German, keyed by the English it writes. */
const i18n = defineMessages("command", {
  de: {
    "then": "dann",
    "Command palette": "Befehlspalette",
    "Search for a command to run": "Nach einem auszuführenden Befehl suchen",
  },
});

// ---------------------------------------------------------------- parts

/** What last moved the selection. Only a change of query moves the return mark with motion. */
function markVia(el: HTMLElement, via: "query" | "keys" | "pointer") {
  if (el.dataset.via !== via) el.dataset.via = via;
}

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

function Command({ className, onInputCapture, onKeyDownCapture, onPointerMoveCapture, ...props }: React.ComponentProps<typeof Cmdk>) {
  return (
    <Cmdk
      data-slot="command"
      onInputCapture={(event) => {
        markVia(event.currentTarget, "query");
        onInputCapture?.(event);
      }}
      onKeyDownCapture={(event) => {
        if (NAV_KEYS.has(event.key) || (event.ctrlKey && (event.key === "n" || event.key === "p" || event.key === "j" || event.key === "k")))
          markVia(event.currentTarget, "keys");
        onKeyDownCapture?.(event);
      }}
      onPointerMoveCapture={(event) => {
        markVia(event.currentTarget, "pointer");
        onPointerMoveCapture?.(event);
      }}
      className={cn(
        "group/command flex h-full w-full flex-col overflow-hidden rounded-2xl bg-popover text-ui text-popover-foreground",
        className,
      )}
      {...props}
    />
  );
}

function CommandInput({ className, ...props }: React.ComponentProps<typeof Cmdk.Input>) {
  return (
    // The line under the field stops at the text margin, so it reads as a rule in the palette, not as an edge.
    <div data-slot="command-input-wrapper" className="mx-4 flex h-12 items-center gap-2 border-b border-border">
      <SearchIcon size={16} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <Cmdk.Input
        data-slot="command-input"
        className={cn(
          "h-8 w-full min-w-0 bg-transparent text-body outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      />
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof Cmdk.List>) {
  return (
    <Cmdk.List
      data-slot="command-list"
      className={cn(
        "max-h-[min(24rem,60dvh)] scroll-py-2 overflow-x-hidden overflow-y-auto overscroll-contain p-2",
        className,
      )}
      {...props}
    />
  );
}

function CommandEmpty({ className, ...props }: React.ComponentProps<typeof Cmdk.Empty>) {
  return (
    <Cmdk.Empty
      data-slot="command-empty"
      className={cn("py-8 text-center text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof Cmdk.Group>) {
  return (
    <Cmdk.Group
      data-slot="command-group"
      className={cn(
        "overflow-hidden [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** A divider between groups. Decorative, so it stays out of the listbox's accessibility tree. */
function CommandSeparator({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="command-separator"
      role="none"
      className={cn("mx-2 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

type CommandItemProps = React.ComponentProps<typeof Cmdk.Item>;

/** The searchable text of an item: its own words, never the glyphs of its shortcut. */
export function commandItemText(node: React.ReactNode): string {
  const walk = (n: React.ReactNode): string => {
    if (typeof n === "string" || typeof n === "number") return String(n);
    if (Array.isArray(n)) return n.map(walk).join(" ");
    if (React.isValidElement<{ children?: React.ReactNode }>(n) && n.type !== CommandShortcut)
      return walk(n.props.children);
    return "";
  };
  return walk(node).replace(/\s+/g, " ").trim();
}

/**
 * A row. The one Enter will run carries a small return mark at its end. When typing changes the best match the
 * mark drops onto the new top row on the press spring; arrow keys and the pointer carry it with no motion at all.
 */
function CommandItem({ className, value, children, ...props }: CommandItemProps) {
  const text = value ?? commandItemText(children);
  return (
    <Cmdk.Item
      value={text || undefined}
      data-slot="command-item"
      className={cn(
        // 32px rows, rounded by the palette's corner less the list's 8px padding.
        "group/command-item relative flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-ui outline-none select-none",
        // The highlight follows the keyboard instantly. It never transitions, and it never recolours the row.
        "transition-none data-[selected=true]:bg-accent",
        // After a shortcut, the shortcut's auto margin takes the free space and the mark sits beside it.
        "[&>[data-slot=command-shortcut]~[data-slot=command-enter]]:ms-0",
        "data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <span
        data-slot="command-enter"
        aria-hidden="true"
        className={cn(
          "ms-auto flex -translate-y-1 opacity-0 group-data-[selected=true]/command-item:translate-y-0 group-data-[selected=true]/command-item:opacity-100",
          "transition-none group-data-[via=query]/command:transition-[translate,opacity] group-data-[via=query]/command:duration-(--etro-dur-press) group-data-[via=query]/command:ease-press",
        )}
      >
        <EnterIcon motion="none" className="size-3.5 text-muted-foreground" />
      </span>
    </Cmdk.Item>
  );
}

type CommandShortcutProps = Omit<React.ComponentProps<"kbd">, "children"> & {
  /** A shortcut such as "mod+shift+p" or "g then i". `mod` is ⌘ on macOS and Ctrl elsewhere. */
  keys: string;
};

/** Shows a shortcut in the glyphs of the person's platform: ⇧⌘P on macOS, Ctrl Shift P elsewhere. */
function CommandShortcut({ keys, className, ...props }: CommandShortcutProps) {
  const t = useEtroMessages(i18n);
  const steps = useHotkeyGlyphs(keys);
  const { os } = usePlatform();
  return (
    <kbd
      data-slot="command-shortcut"
      // A visual hint. The item is announced by its label; the shortcut is bound elsewhere.
      aria-hidden="true"
      title={describeHotkey(keys, os, t.locale)}
      className={cn(
        "ml-auto flex items-center gap-1 font-sans text-meta text-muted-foreground",
        className,
      )}
      {...props}
    >
      {steps.map((step, s) => (
        <span key={s} className="flex items-center gap-1">
          {s > 0 ? <span className="px-0.5">{t("then")}</span> : null}
          {step.map((k, i) => (
            <span
              key={`${k}-${i}`}
              className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border px-1 font-sans text-meta leading-none"
            >
              {k}
            </span>
          ))}
        </span>
      ))}
    </kbd>
  );
}

/** Data attributes, such as `data-testid`, which CommandDialog puts on the palette's root element. */
type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | undefined };

/** Splits data attributes from the rest of the props, for a component whose root renders no element of its own. */
function splitDataAttributes<T extends object>(all: T): { data: DataAttributes; props: Omit<T, `data-${string}`> } {
  const data: DataAttributes = {};
  const props = {} as Record<string, unknown>;
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith("data-")) data[key as `data-${string}`] = value as DataAttributes[`data-${string}`];
    else props[key] = value;
  }
  return { data, props: props as Omit<T, `data-${string}`> };
}

type CommandDialogProps = Omit<BaseDialog.Root.Props, "children"> & DataAttributes & {
  children?: React.ReactNode;
  title?: string;
  description?: string;
  /** Opens and closes the palette from anywhere. `mod` is ⌘ on macOS and Ctrl elsewhere. Pass null to turn off. */
  hotkey?: string | null;
  className?: string;
  /** Props for the inner Command, such as `filter` or `loop`. */
  commandProps?: React.ComponentProps<typeof Cmdk>;
};

/**
 * The palette in a dialog. It opens on the first frame with the search field focused and closes with a short
 * fade. Arrow keys move the selection without animation. Data attributes land on the palette itself, the popup that
 * holds it, since the dialog root renders no element.
 */
function CommandDialog({
  title: titleProp,
  description: descriptionProp,
  hotkey = "mod+k",
  children,
  className,
  commandProps,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...rest
}: CommandDialogProps) {
  const t = useEtroMessages(i18n);
  const title = titleProp === undefined ? t("Command palette") : titleProp;
  const description = descriptionProp === undefined ? t("Search for a command to run") : descriptionProp;
  const { data, props } = splitDataAttributes(rest);
  const popup = React.useRef<HTMLDivElement>(null);
  const [open, setOpenState] = useControllableState({
    value: openProp,
    defaultValue: defaultOpen,
    name: "CommandDialog",
    prop: "open",
  });
  const setOpen = (next: boolean, details: BaseDialog.Root.ChangeEventDetails) => {
    setOpenState(next);
    onOpenChange?.(next, details);
  };

  // Works from inside text fields too, including the palette's own search field, so the same keys close it.
  useHotkeys(hotkey ?? "mod+k", (event) => setOpen(!open, createChangeEventDetails("none", event)), {
    enabled: hotkey !== null,
    enableOnFormTags: true,
    repeat: false,
  });

  return (
    <BaseDialog.Root open={open} onOpenChange={setOpen} {...props}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop
          data-slot="command-dialog-overlay"
          className={cn(
            "fixed inset-0 z-50 bg-[color-mix(in_oklab,var(--background)_calc(var(--etro-glass-tint)*55%),transparent)] dark:bg-[color-mix(in_oklab,black_calc(var(--etro-glass-tint)*60%),transparent)]",
            "transition-opacity duration-(--etro-dur-fast) ease-exit data-ending-style:opacity-0",
          )}
        />
        <BaseDialog.Viewport className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-28 sm:pt-40">
          <BaseDialog.Popup
            {...data}
            ref={popup}
            data-slot="command-dialog"
            initialFocus={(type) => {
              const root = popup.current;
              if (!root || type === "touch") return root;
              const input = root.querySelector<HTMLInputElement>("input[cmdk-input]:enabled");
              if (!input || root.contains(root.ownerDocument.activeElement)) return true;

              // Base UI normally moves focus on the next frame. A query can arrive before then.
              input.focus();
              // Fall back to the dialog's normal target if the input couldn't take focus.
              return root.ownerDocument.activeElement !== input;
            }}
            className={cn(
              // The palette floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
              "w-full max-w-xl overflow-hidden rounded-2xl border border-transparent bg-popover shadow-modal outline-none dark:border-border hc:border-border",
              // Opens on the first frame and closes with a fade.
              "transition-opacity duration-(--etro-dur-fast) ease-exit data-ending-style:opacity-0",
              className,
            )}
          >
            <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
            <BaseDialog.Description className="sr-only">{description}</BaseDialog.Description>
            <Command label={title} loop {...commandProps}>
              {children}
            </Command>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
};
