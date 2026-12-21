"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { flushSync } from "react-dom";
import { Toggle } from "@base-ui/react/toggle";
import { comingColors, useThemeReveal, type RevealLook, type ThemeGrounds } from "@/etro/hooks/use-theme-reveal";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { toMs } from "@/etro/lib/motion";
import { isCover, originOf, playChange, resolveLook } from "@/etro/lib/transition-engine";
import { cn } from "@/etro/lib/utils";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** theme-toggle's words in German, keyed by the English it writes. */
const i18n = defineMessages("theme-toggle", {
  de: {
    "Dark theme": "Dunkler Modus",
  },
});

export type Theme = "light" | "dark";

function subscribe(onChange: () => void) {
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => mo.disconnect();
}
const readTheme = (): Theme => (document.documentElement.classList.contains("dark") ? "dark" : "light");

/** The theme the document shows now, from the `dark` class on <html>. Follows changes made by anything. */
export function useDocumentTheme(): Theme {
  return React.useSyncExternalStore(subscribe, readTheme, () => "light");
}

/** Sets the `dark` class on <html> and remembers the choice. Pass null as the key to skip storage. */
export function applyDocumentTheme(theme: Theme, storageKey: string | null = "etro-theme") {
  document.documentElement.classList.toggle("dark", theme === "dark");
  if (!storageKey) return;
  try {
    window.localStorage.setItem(storageKey, theme);
  } catch {}
}

/**
 * Switches the theme through `transition-engine`, from the control that asked. Auto opens Iris from it with a pointer
 * that hovers or a key, and raises Tide, a flat cover that moves on the frame after the tap, on touch. Under reduced
 * motion it cross-fades in 120 ms; without View Transitions a picture look switches at once. `apply` must change the
 * DOM before it returns. `keep` stays live above the pictures, so its own change shows from the first frame.
 */
export async function washTheme(apply: () => void, { reduced = false, keep, look = "auto" }: { reduced?: boolean; keep?: HTMLElement | null; look?: RevealLook } = {}) {
  const from = readTheme();
  const to: Theme = from === "dark" ? "light" : "dark";
  // A wash is started by a tap or a click, so the pointer that pressed last says which look auto takes.
  const fx = resolveLook(look, { detail: 1 });
  const session = playChange({
    look: fx,
    from,
    to,
    update: apply,
    revert: () => {},
    at: keep ? originOf(keep) : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    colors: isCover(fx) ? comingColors(to) : undefined,
    keep,
    reduced,
    // A wash keeps the pace it always had: a whole new view arriving, on the present spring's length.
    duration: toMs(getComputedStyle(document.documentElement).getPropertyValue("--etro-dur-present")) || 340,
  });
  await session.done;
}

export type ThemeToggleProps = Omit<Toggle.Props, "pressed" | "defaultPressed" | "onPressedChange" | "children"> & {
  /** The theme shown now. Leave it out to read and set the `dark` class on <html> directly. */
  theme?: Theme;
  /**
   * Called with the theme to show. With `wash`, it is called inside the change, under the picture or the cover, and
   * must apply a controlled theme before it returns.
   */
  onThemeChange?: (theme: Theme) => void;
  /** Where an uncontrolled toggle remembers the choice. Null skips storage. */
  storageKey?: string | null;
  /** Plays the change through `look`. False switches at once. */
  wash?: boolean;
  /**
   * How the page changes. Auto opens Iris from the toggle, prepared on a mouse press so it moves on the frame of the
   * click, and raises Tide on touch, which moves on the frame after the tap. Any of the eleven theme looks.
   */
  look?: RevealLook;
  /** The two themes' page colors, if your theme does not use the dark class. Left out, they are read from the page. */
  grounds?: ThemeGrounds;
  /** Accessible name. The pressed state says whether it is on. */
  label?: string;
};

/**
 * A light and dark switch drawn as a horizon: the sun sinks below it as a crescent rises. The page changes through
 * one of the eleven looks from the toggle, and a second tap while it plays turns it round. It is a toggle button,
 * pressed when the dark theme is on.
 */
function ThemeToggle({
  theme: controlled,
  onThemeChange,
  storageKey = "etro-theme",
  wash = true,
  look = "auto",
  grounds,
  label: labelProp,
  className,
  ref,
  onPointerDown,
  ...props
}: ThemeToggleProps) {
  const t = useEtroMessages(i18n);
  const label = labelProp === undefined ? t("Dark theme") : labelProp;
  const documentTheme = useDocumentTheme();
  const shown = controlled ?? documentTheme;
  const clip = React.useId().replace(/:/g, "");
  const button = React.useRef<HTMLButtonElement>(null);
  const latest = React.useRef({ controlled, onThemeChange, storageKey });
  React.useLayoutEffect(() => {
    latest.current = { controlled, onThemeChange, storageKey };
  });
  const apply = React.useCallback((next: Theme) => {
    const { controlled: c, onThemeChange: on, storageKey: key } = latest.current;
    if (c === undefined) applyDocumentTheme(next, key);
    on?.(next);
  }, []);
  const reveal = useThemeReveal(apply, grounds, { look, theme: shown, keep: button });
  // The glyph answers on the frame of the tap: it follows what was asked for while the page changes.
  const theme = wash ? reveal.target : shown;

  const change = (dark: boolean, details: { event: Event }) => {
    const next: Theme = dark ? "dark" : "light";
    // A click opens from where it landed; a key, from the middle of the toggle.
    const click = details.event as MouseEvent;
    if (wash) return reveal.reveal(next, click.detail > 0 ? (click as PointerEvent) : (button.current ?? click));
    flushSync(() => {
      if (controlled === undefined) applyDocumentTheme(next, storageKey);
      onThemeChange?.(next);
    });
  };

  // The glyph flips with the state, on the toggle spring, before the page has started to wash.
  const body = "transition-[translate,opacity] duration-(--etro-dur-toggle) ease-toggle";
  return (
    <Toggle
      ref={mergeRefs(button, ref)}
      data-slot="theme-toggle"
      data-theme={theme}
      aria-label={label}
      pressed={theme === "dark"}
      onPressedChange={change}
      onPointerDown={(e) => {
        onPointerDown?.(e);
        if (wash) reveal.prepare(theme === "dark" ? "light" : "dark", e);
      }}
      className={cn(
        "group/theme relative inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none",
        "hover:bg-accent hover:text-accent-foreground focus-visible:focus-ring pressable",
        className,
      )}
      {...props}
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="size-5 overflow-visible">
        <defs>
          <clipPath id={`${clip}-sky`}>
            <rect x="-2" y="-4" width="28" height="22.25" />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clip}-sky)`} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <g data-slot="theme-toggle-sun" className={cn(body, "group-data-[theme=dark]/theme:translate-y-[15px] group-data-[theme=dark]/theme:opacity-40")}>
            <circle cx="12" cy="10.5" r="3.4" />
            {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => {
              const r = (a * Math.PI) / 180;
              const p = (d: number) => [12 + Math.cos(r) * d, 10.5 + Math.sin(r) * d].map((v) => v.toFixed(2));
              const [x1, y1] = p(5.5);
              const [x2, y2] = p(7.1);
              return <line key={a} x1={x1} y1={y1} x2={x2} y2={y2} />;
            })}
          </g>
          <path
            data-slot="theme-toggle-crescent"
            d="M10.82 4.61A6.5 6.5 0 1 0 18.39 12.18A5.5 5.5 0 0 1 10.82 4.61Z"
            className={cn(body, "translate-y-[15px] opacity-40 group-data-[theme=dark]/theme:translate-y-0 group-data-[theme=dark]/theme:opacity-100")}
          />
        </g>
        <path d="M3 19.25h18" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </Toggle>
  );
}

export { ThemeToggle };
