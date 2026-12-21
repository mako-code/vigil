"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cn } from "@/etro/lib/utils";
import { getPlatform, keyName } from "@/etro/hooks/use-platform";
import { useEtroLocale } from "@/etro/lib/etro-locale";

const MODIFIERS: Record<string, string> = { meta: "Meta", cmd: "Meta", ctrl: "Control", control: "Control", alt: "Alt", option: "Alt", shift: "Shift" };

function matches(event: KeyboardEvent, name: string) {
  const want = name.toLowerCase();
  if (want === "mod") return event.key === getPlatform().modKey;
  return event.key.toLowerCase() === (MODIFIERS[want] ?? name).toLowerCase();
}

/** True while the named key is held anywhere on the page. */
function useKeyHeld(name: string | undefined) {
  const [held, setHeld] = React.useState(false);
  React.useEffect(() => {
    if (!name) return;
    const down = (event: KeyboardEvent) => matches(event, name) && setHeld(true);
    const up = (event: KeyboardEvent) => matches(event, name) && setHeld(false);
    const release = () => setHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, [name]);
  return held;
}

export type KbdProps = React.ComponentProps<"kbd"> & {
  /**
   * A KeyboardEvent.key to follow, such as "k", "Shift" or "Enter", or "mod" for Cmd on Apple platforms and Ctrl
   * elsewhere. While that key is held, the keycap sinks and its line darkens.
   */
  listen?: string;
  /** Shows the pressed look without listening, for controlled use. */
  pressed?: boolean;
};

function Kbd({ className, listen, pressed, children, ...props }: KbdProps) {
  const { locale } = useEtroLocale();
  const held = useKeyHeld(listen);
  const down = pressed ?? held;
  return (
    <kbd
      data-slot="kbd"
      data-pressed={down || undefined}
      className={cn(
        // A keycap drawn with one line: 20px, the smallest corner, white on the page.
        "inline-flex min-h-5 min-w-5 items-center justify-center gap-1 rounded-sm border border-border bg-card px-1 font-mono text-meta leading-none font-medium text-muted-foreground select-none",
        "[&_svg:not([class*='size-'])]:size-3.5",
        // The keycap sinks a pixel and its line darkens while its key is held anywhere, or while the cap itself is
        // pressed, so a shortcut can be checked by trying it. It rises again on the press spring.
        "transition-[translate,color,border-color,background-color] duration-(--etro-dur-press) ease-press reduced:transition-none",
        "data-pressed:translate-y-px data-pressed:border-border-strong data-pressed:bg-muted data-pressed:text-foreground",
        "active:translate-y-px active:border-border-strong active:bg-muted active:text-foreground",
        "in-data-[slot=tooltip-content]:border-transparent in-data-[slot=tooltip-content]:bg-background/20",
        className,
      )}
      {...props}
    >
      {/* A key named in text reads as the reader's keyboard prints it: "Ctrl" is "Strg" in German. */}
      {typeof children === "string" ? keyName(children, locale) : children}
    </kbd>
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"kbd">) {
  return <kbd data-slot="kbd-group" className={cn("inline-flex items-center gap-1", className)} {...props} />;
}

export { Kbd, KbdGroup };
