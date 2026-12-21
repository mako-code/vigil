"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { getPlatform, keyName, type OS, usePlatform } from "@/etro/hooks/use-platform";
import { warmKeyGlyphs } from "@/etro/lib/warm-portal";
import { useEtroLocale } from "@/etro/lib/etro-locale";

// ---------------------------------------------------------------- parsing

export type KeyCombo = {
  /** Normalised key: lowercase `KeyboardEvent.key`, with " " spelled "space". */
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
};

/** One hotkey: a single combo, or a sequence such as `g then i`. */
export type Hotkey = { source: string; steps: KeyCombo[] };

const MODIFIERS: Record<string, "mod" | "ctrl" | "meta" | "alt" | "shift"> = {
  mod: "mod",
  ctrl: "ctrl",
  control: "ctrl",
  "⌃": "ctrl",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  "⌘": "meta",
  alt: "alt",
  option: "alt",
  opt: "alt",
  "⌥": "alt",
  shift: "shift",
  "⇧": "shift",
};

const KEY_ALIASES: Record<string, string> = {
  esc: "escape",
  return: "enter",
  " ": "space",
  spacebar: "space",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  del: "delete",
  ins: "insert",
  pgup: "pageup",
  pgdn: "pagedown",
  plus: "+",
  comma: ",",
  slash: "/",
  period: ".",
  dot: ".",
};

const normaliseKey = (k: string) => {
  const lower = k.toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
};

function parseCombo(raw: string): KeyCombo {
  const s = raw.trim();
  // A trailing "+" is the plus key itself: "+", "mod++".
  const parts = s === "+" ? ["+"] : s.endsWith("++") ? [...s.slice(0, -2).split("+"), "+"] : s.split("+");
  const combo: KeyCombo = { key: "", mod: false, ctrl: false, meta: false, alt: false, shift: false };
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) {
    const m = MODIFIERS[p.toLowerCase()];
    if (m && parts.length > 1) combo[m] = true;
    else if (combo.key) throw new Error(`use-hotkeys: "${raw}" names more than one key`);
    else combo.key = normaliseKey(p);
  }
  if (!combo.key) throw new Error(`use-hotkeys: "${raw}" names no key`);
  return combo;
}

/**
 * Parses `mod+k`, `shift+?`, `g then i`. Alternatives may be passed as an array or comma-separated
 * (`"mod+k, mod+p"`; spell the comma key as `comma`). `mod` is Command on Apple platforms and Control elsewhere.
 */
export function parseHotkeys(input: string | readonly string[]): Hotkey[] {
  const list = typeof input === "string" ? input.split(/,(?!\s*$)/) : [...input];
  return list
    .map((s) => s.trim())
    .filter(Boolean)
    .map((source) => ({ source, steps: source.split(/\s+then\s+/i).map(parseCombo) }));
}

// ---------------------------------------------------------------- matching

const MODIFIER_KEYS = new Set(["shift", "control", "alt", "meta", "os", "altgraph", "capslock", "fn", "hyper", "super"]);

/** The key an event names, normalised like a parsed combo. */
export function eventKey(e: Pick<KeyboardEvent, "key" | "code" | "altKey">): string {
  const key = normaliseKey(e.key ?? "");
  // Option on macOS turns letters into symbols (⌥K is "˚"). Fall back to the physical key only then,
  // so layouts such as AZERTY still match on the character they print.
  if (e.altKey && !/^[a-z0-9]$/.test(key) && e.code) {
    const m = e.code.match(/^(?:Key([A-Z])|Digit([0-9]))$/);
    if (m && (key.length === 1 || key === "dead")) return (m[1] ?? m[2])!.toLowerCase();
  }
  return key;
}

const isModifierEvent = (e: Pick<KeyboardEvent, "key">) => MODIFIER_KEYS.has((e.key ?? "").toLowerCase());

/** True when the event matches the combo exactly. `apple` picks what `mod` means. */
export function matchesCombo(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  combo: KeyCombo,
  apple: boolean,
): boolean {
  if (eventKey(e) !== combo.key) return false;
  const wantCtrl = combo.ctrl || (combo.mod && !apple);
  const wantMeta = combo.meta || (combo.mod && apple);
  if (e.ctrlKey !== wantCtrl || e.metaKey !== wantMeta || e.altKey !== combo.alt) return false;
  // Symbols such as "?" already imply Shift on most layouts, so Shift is only strict for letters,
  // digits and named keys, or when the combo asks for it.
  const symbol = combo.key.length === 1 && !/[a-z0-9]/.test(combo.key);
  return combo.shift ? e.shiftKey : symbol || !e.shiftKey;
}

const TEXT_INPUT_EXCLUDED = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"]);

export type FormTag = "input" | "textarea" | "select";

/** Whether the event came from a place where people type: a text input, a textarea, a select or contenteditable. */
export function typingTarget(e: Event): "form" | "editable" | null {
  const el = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
  if (!el || typeof el !== "object" || !("tagName" in el)) return null;
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return "form";
  if (tag === "input" && !TEXT_INPUT_EXCLUDED.has(((el as HTMLInputElement).type ?? "").toLowerCase())) return "form";
  if (el.isContentEditable) return "editable";
  return null;
}

function formTagOf(e: Event): FormTag | null {
  const el = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
  const tag = el?.tagName?.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" ? tag : null;
}

// ---------------------------------------------------------------- scopes

type ScopeContextValue = {
  activeScopes: readonly string[];
  enableScope: (scope: string) => void;
  disableScope: (scope: string) => void;
  toggleScope: (scope: string) => void;
  setActiveScopes: (scopes: readonly string[]) => void;
};

/** `"*"` activates every scope. Without a provider every hotkey is active. */
const ALL = "*";
const DEFAULT_SCOPE = "global";

const ScopeContext = React.createContext<ScopeContextValue | null>(null);

/**
 * Holds the active hotkey scopes. A hotkey with `scope: "editor"` fires only while "editor" or `"*"`
 * is active; hotkeys without a scope belong to "global". Open a dialog with
 * `setActiveScopes(["dialog"])` to silence everything behind it.
 */
export function HotkeysProvider({
  initialScopes = [ALL],
  children,
}: {
  initialScopes?: readonly string[];
  children?: React.ReactNode;
}) {
  const [activeScopes, setScopes] = React.useState<readonly string[]>(initialScopes);
  const value = React.useMemo<ScopeContextValue>(
    () => ({
      activeScopes,
      setActiveScopes: (s) => setScopes([...s]),
      enableScope: (s) => setScopes((prev) => (prev.includes(s) ? prev : [...prev.filter((x) => x !== ALL), s])),
      disableScope: (s) => setScopes((prev) => prev.filter((x) => x !== s)),
      toggleScope: (s) =>
        setScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev.filter((x) => x !== ALL), s])),
    }),
    [activeScopes],
  );
  return React.createElement(ScopeContext.Provider, { value }, children);
}

const NO_PROVIDER: ScopeContextValue = {
  activeScopes: [ALL],
  enableScope: () => {},
  disableScope: () => {},
  toggleScope: () => {},
  setActiveScopes: () => {},
};

/** Read and change the active scopes of the nearest HotkeysProvider. */
export function useHotkeyScopes(): ScopeContextValue {
  return React.useContext(ScopeContext) ?? NO_PROVIDER;
}

// ---------------------------------------------------------------- hook

export type UseHotkeysOptions = {
  /** Turn the hotkeys off without unmounting. Default true. */
  enabled?: boolean;
  /** Scopes this hotkey belongs to. Default "global". See HotkeysProvider. */
  scope?: string | readonly string[];
  /** Fire while focus is in these form fields, or in all of them with `true`. Default false. */
  enableOnFormTags?: boolean | readonly FormTag[];
  /** Fire while focus is in a contenteditable element. Default false. */
  enableOnContentEditable?: boolean;
  /** Call preventDefault on the event that completes a hotkey. Default true. */
  preventDefault?: boolean;
  /** Fire again while the key auto-repeats. Default true. */
  repeat?: boolean;
  /** Milliseconds allowed between the steps of a sequence. Default 1000. */
  sequenceTimeout?: number;
  /** Listen on this element instead of the document. */
  target?: React.RefObject<HTMLElement | null>;
};

export type HotkeyHandler = (event: KeyboardEvent, hotkey: Hotkey) => void;

/**
 * Binds keyboard shortcuts. Combos (`mod+k`), symbols (`shift+?`) and sequences (`g then i`) are supported.
 * Keystrokes in text fields and contenteditable are ignored unless allowed, and IME composition is never
 * intercepted. The handler is read from a ref, so passing an inline function does not rebind listeners.
 */
export function useHotkeys(
  keys: string | readonly string[],
  handler: HotkeyHandler,
  {
    enabled = true,
    scope,
    enableOnFormTags = false,
    enableOnContentEditable = false,
    preventDefault = true,
    repeat = true,
    sequenceTimeout = 1000,
    target,
  }: UseHotkeysOptions = {},
): void {
  const keySignature = typeof keys === "string" ? keys : keys.join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hotkeys = React.useMemo(() => parseHotkeys(keys), [keySignature]);

  const handlerRef = React.useRef(handler);
  React.useEffect(() => {
    handlerRef.current = handler;
  });

  const { activeScopes } = useHotkeyScopes();
  const scopes = scope === undefined ? [DEFAULT_SCOPE] : typeof scope === "string" ? [scope] : scope;
  const scopeActive = activeScopes.includes(ALL) || scopes.some((s) => activeScopes.includes(s));
  const formTagsSignature = Array.isArray(enableOnFormTags) ? enableOnFormTags.join(",") : String(enableOnFormTags);

  React.useEffect(() => {
    if (!enabled || !scopeActive) return;
    const node: EventTarget | null = target ? target.current : typeof document === "undefined" ? null : document;
    if (!node) return;

    // Progress through each hotkey's steps, reset after sequenceTimeout.
    const progress = hotkeys.map(() => 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resetAll = () => progress.fill(0);
    const allowForm = (e: Event) => {
      if (enableOnFormTags === true) return true;
      if (!enableOnFormTags) return false;
      const tag = formTagOf(e);
      return tag !== null && (enableOnFormTags as readonly FormTag[]).includes(tag);
    };

    const onKeyDown = (event: Event) => {
      const e = event as KeyboardEvent;
      if (e.isComposing || e.keyCode === 229) return;
      if (isModifierEvent(e)) return;
      const typing = typingTarget(e);
      if (typing === "form" && !allowForm(e)) return;
      if (typing === "editable" && !enableOnContentEditable) return;

      const apple = getPlatform().isApple;
      let pending = false;
      hotkeys.forEach((hk, i) => {
        const step = hk.steps[progress[i]!]!;
        if (matchesCombo(e, step, apple)) progress[i]! += 1;
        else progress[i] = hk.steps.length > 1 && matchesCombo(e, hk.steps[0]!, apple) ? 1 : 0;

        if (progress[i] === hk.steps.length) {
          progress[i] = 0;
          if (e.repeat && !repeat) return;
          if (preventDefault) e.preventDefault();
          handlerRef.current(e, hk);
        } else if (progress[i]! > 0) {
          pending = true;
        }
      });

      clearTimeout(timer);
      if (pending) timer = setTimeout(resetAll, sequenceTimeout);
    };

    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("keydown", onKeyDown);
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeys, enabled, scopeActive, formTagsSignature, enableOnContentEditable, preventDefault, repeat, sequenceTimeout, target]);
}

// ---------------------------------------------------------------- display

const APPLE_MODS = { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" } as const;
const OTHER_MODS = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Win" } as const;

const KEY_GLYPHS: Record<string, [apple: string, other: string]> = {
  enter: ["↵", "Enter"],
  escape: ["Esc", "Esc"],
  backspace: ["⌫", "Backspace"],
  delete: ["⌦", "Del"],
  tab: ["⇥", "Tab"],
  space: ["Space", "Space"],
  arrowup: ["↑", "↑"],
  arrowdown: ["↓", "↓"],
  arrowleft: ["←", "←"],
  arrowright: ["→", "→"],
  pageup: ["PgUp", "PgUp"],
  pagedown: ["PgDn", "PgDn"],
  home: ["Home", "Home"],
  end: ["End", "End"],
};

/**
 * The glyphs to show for a hotkey on a platform, one array per step: `mod+shift+p` is
 * `[["⇧", "⌘", "P"]]` on macOS and `[["Ctrl", "Shift", "P"]]` elsewhere. Apple order is ⌃⌥⇧⌘.
 */
export function formatHotkey(hotkey: string | Hotkey, os: OS, locale?: string): string[][] {
  const hk = typeof hotkey === "string" ? parseHotkeys(hotkey)[0] : hotkey;
  if (!hk) return [];
  const apple = os === "mac" || os === "ios";
  const mods = apple ? APPLE_MODS : OTHER_MODS;
  return hk.steps.map((c) => {
    const ctrl = c.ctrl || (c.mod && !apple);
    const meta = c.meta || (c.mod && apple);
    const out: string[] = [];
    if (ctrl) out.push(mods.ctrl);
    if (c.alt) out.push(mods.alt);
    if (c.shift) out.push(mods.shift);
    if (meta) out.push(mods.meta);
    const glyph = KEY_GLYPHS[c.key];
    out.push(glyph ? glyph[apple ? 0 : 1] : /^f\d{1,2}$/.test(c.key) ? c.key.toUpperCase() : c.key.length === 1 ? c.key.toUpperCase() : c.key[0]!.toUpperCase() + c.key.slice(1));
    // A PC keyboard's caps in the reader's language: Strg, Umschalt, Entf under German.
    return apple ? out : out.map((cap) => keyName(cap, locale));
  });
}

const SPOKEN_DE: Record<string, string> = { Control: "Steuerung", Option: "Wahltaste", Shift: "Umschalt", Command: "Befehlstaste", Enter: "Eingabe", Escape: "Escape", Backspace: "Rücktaste", Delete: "Entfernen", Space: "Leertaste", then: "dann" };

/** A spoken label for a hotkey, for aria-keyshortcuts-style hints: "Command Shift P", "Control K then G". */
export function describeHotkey(hotkey: string | Hotkey, os: OS, locale?: string): string {
  const hk = typeof hotkey === "string" ? parseHotkeys(hotkey)[0] : hotkey;
  if (!hk) return "";
  const apple = os === "mac" || os === "ios";
  const de = !!locale && /^de(-|$)/i.test(locale);
  return hk.steps
    .map((c) => {
      const words: string[] = [];
      if (c.ctrl || (c.mod && !apple)) words.push("Control");
      if (c.alt) words.push(apple ? "Option" : "Alt");
      if (c.shift) words.push("Shift");
      if (c.meta || (c.mod && apple)) words.push(apple ? "Command" : "Windows");
      words.push(c.key.length === 1 ? c.key.toUpperCase() : c.key[0]!.toUpperCase() + c.key.slice(1));
      return words.map((w) => (de ? (SPOKEN_DE[w] ?? w) : w)).join(" ");
    })
    .join(de ? " dann " : " then ");
}

/**
 * formatHotkey for the current platform. Renders Ctrl glyphs on the server, then the real platform's. The key symbols'
 * fallback face is found once per page while it is idle, so a palette or menu that first shows ⌘ opens on time.
 */
export function useHotkeyGlyphs(hotkey: string): string[][] {
  const { os } = usePlatform();
  const { locale } = useEtroLocale();
  React.useEffect(() => warmKeyGlyphs(), []);
  return React.useMemo(() => formatHotkey(hotkey, os, locale), [hotkey, os, locale]);
}
