"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Input as BaseInput } from "@base-ui/react/input";
import { SearchIcon } from "@/etro/ui/icons-navigation";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useHotkeyGlyphs, useHotkeys } from "@/etro/hooks/use-hotkeys";
import { usePlatform } from "@/etro/hooks/use-platform";
import { controlSurface } from "@/etro/ui/input";
import { Kbd } from "@/etro/ui/kbd";
import { MorphIcon } from "@/etro/ui/morph-icon";
import { search } from "@/etro/ui/icons-navigation";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** search-input's words in German, keyed by the English it writes. */
const i18n = defineMessages("search-input", {
  de: {
    "Clear search": "Suche löschen",
  },
});

/** Sets an input's value the way typing does, so React and Base UI both see the change. */
function setNativeValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export type SearchInputProps = Omit<BaseInput.Props, "type" | "size"> & {
  /** The letter that focuses the field with Command (Apple) or Control (elsewhere). `null` turns it off. */
  shortcut?: string | null;
  /** Called after the clear button or Escape empties the field. */
  onClear?: () => void;
  size?: "sm" | "default" | "lg";
};

/**
 * A search field with a clear button and a shortcut hint. Command or Control plus the shortcut key focuses it
 * from anywhere on the page, and Escape clears it. The hint and the clear button trade places as you type, and
 * the clear button's lens runs its handle on through itself into a cross as it takes its seat.
 */
function SearchInput({
  className,
  shortcut = "k",
  onClear,
  size = "default",
  value,
  defaultValue,
  onValueChange,
  onKeyDown,
  disabled,
  ref,
  ...props
}: SearchInputProps) {
  const t = useEtroMessages(i18n);
  const platform = usePlatform();
  const input = React.useRef<HTMLInputElement | null>(null);
  const [typed, setTyped] = React.useState(() => String(defaultValue ?? "").length > 0);
  const filled = value !== undefined ? String(value).length > 0 : typed;

  useHotkeys(
    shortcut ? `mod+${shortcut}` : [],
    () => {
      input.current?.focus();
      input.current?.select();
    },
    { enabled: Boolean(shortcut) && !disabled, enableOnFormTags: true },
  );

  const clear = () => {
    const el = input.current;
    if (!el) return;
    setNativeValue(el, "");
    el.focus();
    onClear?.();
  };

  const glyphs = useHotkeyGlyphs(shortcut ? `mod+${shortcut}` : "");
  const keys = shortcut ? glyphs[0] : null;

  return (
    <div
      data-slot="search-input"
      data-filled={filled || undefined}
      className={cn(
        controlSurface,
        "group/search relative flex w-full min-w-0 items-center pe-0.5",
        size === "sm" && "min-h-7",
        size === "default" && "min-h-8 ps-0.5",
        size === "lg" && "min-h-9",
        className,
      )}
    >
      <SearchIcon size={16} aria-hidden="true" className={cn("pointer-events-none size-4 shrink-0 text-muted-foreground", size === "lg" ? "ms-3" : "ms-2")} />
      <BaseInput
        ref={mergeRefs(input, ref)}
        type="search"
        role="searchbox"
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        aria-keyshortcuts={shortcut ? `${platform.modKey}+${shortcut.toUpperCase()}` : undefined}
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        onValueChange={(next, details) => {
          setTyped(next.length > 0);
          onValueChange?.(next, details);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === "Escape" && event.currentTarget.value) {
            event.preventDefault();
            clear();
          }
        }}
        className={cn(
          "-my-px min-w-0 flex-1 self-stretch bg-transparent ps-2 pe-1 text-ui text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:text-base",
          "[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none",
        )}
        {...props}
      />
      <span className="inline-grid shrink-0 place-items-center justify-items-end">
        {keys ? (
          <Kbd
            aria-hidden="true"
            className={cn(
              "col-start-1 row-start-1 me-1.5 gap-0.5",
              "transition-[opacity,translate,color,border-color,background-color] duration-(--etro-dur-fast) ease-out",
              "group-focus-within/search:pointer-events-none group-focus-within/search:opacity-0",
              "group-data-filled/search:pointer-events-none group-data-filled/search:opacity-0",
            )}
          >
            {keys.map((k) => (
              <span key={k}>{k}</span>
            ))}
          </Kbd>
        ) : null}
        <button
          type="button"
          data-slot="search-input-clear"
          aria-label={t("Clear search")}
          tabIndex={filled ? 0 : -1}
          disabled={disabled}
          aria-hidden={!filled}
          onClick={clear}
          className={cn(
            "col-start-1 row-start-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none",
            // pressable's own list has no visibility, which has to hold until the fade ends, so the whole list is spelled out here.
            "[transition:opacity_var(--etro-dur-fast)_ease-out,color_var(--etro-dur-fast)_ease-out,background-color_var(--etro-dur-fast)_ease-out,visibility_var(--etro-dur-fast),scale_var(--etro-dur-press)_var(--etro-spring-press)]",
            "hover:bg-accent hover:text-foreground focus-visible:focus-ring-inset pressable",
            filled ? "opacity-100" : "pointer-events-none invisible opacity-0",
          )}
        >
          <MorphIcon forms={search} state={filled ? "close" : "search"} className="size-3.5" />
        </button>
      </span>
    </div>
  );
}

export { SearchInput };
