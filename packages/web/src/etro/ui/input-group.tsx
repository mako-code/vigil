"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Button as BaseButton } from "@base-ui/react/button";
import { Input as BaseInput } from "@base-ui/react/input";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/etro/lib/utils";
import { controlSurface } from "@/etro/ui/input";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** input-group's words in German, keyed by the English it writes. */
const i18n = defineMessages("input-group", {
  de: {
    "Loading": "Wird geladen",
  },
});

type InputGroupProps = React.ComponentProps<"div"> & {
  /** Shows a spinner at the trailing edge, sets aria-busy and keeps the field editable. */
  loading?: boolean;
  /** Announced by screen readers while loading. */
  loadingLabel?: string;
  disabled?: boolean;
};

/**
 * One control edge around an input and its addons, drawn like Input: a line, a white fill, one crisp ring on
 * focus. While you edit, the prefix and suffix close the last two pixels of gap to the text, so the fixed parts
 * and your own read as one line.
 */
function InputGroup({ className, loading = false, loadingLabel: loadingLabelProp, disabled, children, ...props }: InputGroupProps) {
  const t = useEtroMessages(i18n);
  const loadingLabel = loadingLabelProp === undefined ? t("Loading") : loadingLabelProp;
  return (
    <div
      role="group"
      data-slot="input-group"
      data-loading={loading || undefined}
      data-disabled={disabled || undefined}
      aria-busy={loading || undefined}
      className={cn(
        // The 2px inside the line puts text 10px in, where Input's starts, with every part on the 4px grid.
        "group/input-group relative flex min-h-8 w-full min-w-0 items-stretch px-0.5",
        controlSurface,
        "focus-within:border-ring focus-within:focus-ring-inset",
        "has-[[data-slot=input-group-control][aria-invalid=true]]:border-destructive",
        "data-disabled:cursor-not-allowed data-disabled:opacity-50",
        "has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-end]]:flex-col",
        className,
      )}
      {...props}
    >
      {children}
      <span
        aria-hidden={!loading}
        className={cn(
          "pointer-events-none flex items-center pe-2 text-muted-foreground transition-opacity duration-(--etro-dur-base) ease-out",
          loading ? "opacity-100" : "absolute end-0 h-full opacity-0",
        )}
      >
        <Spinner />
        {loading ? <span className="sr-only">{loadingLabel}</span> : null}
      </span>
    </div>
  );
}

/** Turns only while the group is loading, so a hidden spinner never runs. */
function Spinner() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="size-4 group-data-loading/input-group:animate-spin group-data-loading/input-group:reduced:animate-none"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

const addonVariants = cva(
  [
    "flex shrink-0 cursor-text items-center gap-1.5 text-ui text-muted-foreground select-none group-data-disabled/input-group:cursor-not-allowed",
    "[&>svg:not([class*='size-'])]:size-4",
    // On focus, a text or icon addon closes two pixels of its gap to the control, on the press spring. The step is
    // the paradigm's smallest travel, so reduced motion has none. Buttons never move under the pointer.
    "transition-[translate] duration-(--etro-dur-press) ease-press",
  ],
  {
    variants: {
      align: {
        "inline-start": [
          "order-first ps-2 pe-2 has-[>[data-slot=input-group-text]]:pe-0.5 has-[>button]:ps-0.5 has-[>button]:pe-1",
          "group-focus-within/input-group:not-has-[>button]:translate-x-(--etro-travel-xs) rtl:group-focus-within/input-group:not-has-[>button]:-translate-x-(--etro-travel-xs)",
        ],
        "inline-end": [
          "order-last ps-2 pe-2 has-[>[data-slot=input-group-text]]:ps-0.5 has-[>button]:ps-1 has-[>button]:pe-0.5 group-data-loading/input-group:hidden",
          "group-focus-within/input-group:not-has-[>button]:-translate-x-(--etro-travel-xs) rtl:group-focus-within/input-group:not-has-[>button]:translate-x-(--etro-travel-xs)",
        ],
        "block-start": "order-first w-full justify-start px-2 pt-2",
        "block-end": "order-last w-full justify-start px-1 pb-1",
      },
    },
    defaultVariants: { align: "inline-start" },
  },
);

type InputGroupAddonProps = React.ComponentProps<"div"> & VariantProps<typeof addonVariants>;

/** Text, an icon or buttons beside the input. A pointer press on the addon focuses the input. */
function InputGroupAddon({ className, align = "inline-start", onPointerDown, ...props }: InputGroupAddonProps) {
  return (
    <div
      data-slot="input-group-addon"
      data-align={align}
      className={cn(addonVariants({ align }), className)}
      onPointerDown={(e) => {
        onPointerDown?.(e);
        if (e.defaultPrevented || (e.target as HTMLElement).closest("button,a,input,textarea,select")) return;
        const control = e.currentTarget.parentElement?.querySelector<HTMLElement>("[data-slot=input-group-control]");
        if (!control) return;
        e.preventDefault();
        control.focus();
      }}
      {...props}
    />
  );
}

/** Plain text inside an addon, such as a protocol or a unit. */
function InputGroupText({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="input-group-text" className={cn("whitespace-nowrap", className)} {...props} />;
}

/** The text input. Its own edge is removed; the group draws the field. */
function InputGroupInput({ className, ...props }: BaseInput.Props) {
  return (
    <BaseInput
      data-slot="input-group-control"
      className={cn(
        // As tall as the field: it overlaps the 1px line above and below, which shows through it.
        "-my-px min-h-8 w-full min-w-0 flex-1 bg-transparent px-2 py-1 text-ui text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:text-base",
        "selection:bg-selected disabled:cursor-not-allowed",
        "[&::-webkit-search-cancel-button]:appearance-none",
        "group-has-[>[data-align=inline-start]]/input-group:ps-0 group-has-[>[data-align=inline-end]]/input-group:pe-0",
        className,
      )}
      {...props}
    />
  );
}

/** A multi-line control for groups with block addons, such as a prompt with a toolbar under it. */
function InputGroupTextarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="input-group-control"
      className={cn(
        "field-sizing-content min-h-16 w-full flex-1 resize-none bg-transparent px-2 py-2 text-ui text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:text-base",
        "selection:bg-selected",
        className,
      )}
      {...props}
    />
  );
}

const groupButtonVariants = cva(
  [
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 font-medium whitespace-nowrap outline-none select-none",
    "focus-visible:focus-ring-inset pressable data-disabled:cursor-not-allowed data-disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  ],
  {
    variants: {
      variant: {
        ghost: "text-muted-foreground hover:bg-accent hover:text-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklab,var(--secondary),var(--foreground)_6%)]",
        default: "bg-primary text-primary-foreground hover:bg-primary/88",
      },
      // Inline sizes sit 3px inside the field's 6px corner, so they take the 4px corner; toolbar sizes take 6px.
      size: {
        xs: "h-6 min-w-6 rounded-sm px-2 text-meta",
        sm: "h-7 min-w-7 rounded-md px-2 text-ui",
        "icon-xs": "size-6 rounded-sm",
        "icon-sm": "size-7 rounded-md",
      },
    },
    defaultVariants: { variant: "ghost", size: "xs" },
  },
);

type InputGroupButtonProps = BaseButton.Props & VariantProps<typeof groupButtonVariants>;

/** A compact button that sits inside an addon. */
function InputGroupButton({ className, variant, size, ...props }: InputGroupButtonProps) {
  return (
    <BaseButton data-slot="input-group-button" className={cn(groupButtonVariants({ variant, size }), className)} {...props} />
  );
}

export { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText, InputGroupTextarea };
