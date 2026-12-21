import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

export type CopyState = "idle" | "copied" | "error";

function copyWithExecCommand(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const active = document.activeElement as HTMLElement | null;
  const selection = document.getSelection();
  const ranges: Range[] = [];
  if (selection) for (let i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i));

  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.tabIndex = -1;
  // Fixed and transparent so selecting it never scrolls or flashes; 12pt stops iOS from zooming.
  area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:12pt;pointer-events:none;";
  document.body.appendChild(area);
  let ok = false;
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    area.remove();
    if (selection) {
      selection.removeAllRanges();
      for (const r of ranges) selection.addRange(r);
    }
    active?.focus?.({ preventScroll: true });
  }
  return ok;
}

/**
 * Writes text to the clipboard. Uses the async Clipboard API, and falls back to a hidden textarea
 * and `execCommand("copy")` where the API is missing or refuses (insecure origins, older WebViews).
 * Resolves only after the text was accepted; rejects otherwise.
 */
export async function copyText(text: string): Promise<void> {
  const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return;
    } catch (err) {
      if (copyWithExecCommand(text)) return;
      throw err instanceof Error ? err : new Error("The clipboard refused the text.");
    }
  }
  if (copyWithExecCommand(text)) return;
  throw new Error("Copying is not supported in this browser.");
}

export type UseCopyToClipboardOptions = {
  /** Milliseconds before "copied" or "error" returns to "idle". Default 2000. 0 keeps the state. */
  timeout?: number;
  onCopy?: (text: string) => void;
  onError?: (error: Error) => void;
};

export type UseCopyToClipboard = {
  /** Resolves true once the clipboard accepted the text, false when it failed. Never rejects. */
  copy: (text: string) => Promise<boolean>;
  state: CopyState;
  error: Error | null;
  reset: () => void;
};

/**
 * Copy text and show the outcome. State moves to "copied" only after the clipboard accepts the text,
 * or to "error" when it fails, then returns to "idle" after `timeout`. A newer copy wins over a slower one.
 */
export function useCopyToClipboard({ timeout = 2000, onCopy, onError }: UseCopyToClipboardOptions = {}): UseCopyToClipboard {
  const [status, setStatus] = React.useState<{ state: CopyState; error: Error | null }>({ state: "idle", error: null });
  const attempt = React.useRef(0);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const callbacks = React.useRef({ onCopy, onError });
  React.useEffect(() => {
    callbacks.current = { onCopy, onError };
  });
  React.useEffect(
    () => () => {
      attempt.current++;
      clearTimeout(timer.current);
    },
    [],
  );

  const reset = React.useCallback(() => {
    attempt.current++;
    clearTimeout(timer.current);
    setStatus({ state: "idle", error: null });
  }, []);

  const copy = React.useCallback(
    async (text: string) => {
      const id = ++attempt.current;
      clearTimeout(timer.current);
      let error: Error | null = null;
      try {
        await copyText(text);
      } catch (err) {
        error = err instanceof Error ? err : new Error(String(err));
      }
      if (id !== attempt.current) return error === null;
      setStatus({ state: error ? "error" : "copied", error });
      if (error) callbacks.current.onError?.(error);
      else callbacks.current.onCopy?.(text);
      if (timeout > 0) {
        timer.current = setTimeout(() => {
          if (id === attempt.current) setStatus({ state: "idle", error: null });
        }, timeout);
      }
      return error === null;
    },
    [timeout],
  );

  return { copy, state: status.state, error: status.error, reset };
}
