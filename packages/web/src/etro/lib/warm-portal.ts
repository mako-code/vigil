"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { createRoot } from "react-dom/client";

/**
 * The first open of a popup pays for everything the page has not done yet. On the tap's own frame the browser compiles
 * the popup's code for the first time, works out its styles, loads the fonts its text is set in and shapes that text.
 * On a phone at 4x CPU that frame took 33 to 117 ms. The second open, which mounts the same content again, took one
 * frame.
 *
 * useWarmPortal does that first time while the page is idle. The first popup of each kind on a page mounts its content
 * hidden, as Base UI's `keepMounted` portal does, lays out a copy of it out of sight so its styles, fonts and text are
 * ready, and lets it go. Every popup of that kind then opens on warm code. Nothing is shown, focused or announced, and
 * every open still mounts its content and plays its motion exactly as before.
 *
 * Content mounted hidden never runs the open itself: placing the popup, moving focus, listening for a dismissal and
 * the open state's styles. A twin does: a small popup of the same kind, opened once in its own React root, in a
 * document of its own, then unmounted. It runs the kind's own components in the page's script, so their code is
 * compiled before the first tap, and a copy of what it drew is laid out once in the page, so the open state's styles
 * are ready too. A kind Base UI cannot keep mounted, such as Select, is warmed by its twin alone.
 */

const claimed = new Set<string>();

type Task = { run: () => void; live: boolean };
const queue: Task[] = [];
let pumping = false;

/** One task per idle period, after the page has loaded and its fonts are ready. Returns a cancel. */
function whenIdle(run: () => void): () => void {
  const task: Task = { run, live: true };
  queue.push(task);
  pump();
  return () => {
    task.live = false;
  };
}

function pump() {
  if (pumping || queue.length === 0) return;
  pumping = true;
  const next = () => {
    pumping = false;
    const task = queue.shift();
    if (task?.live) task.run();
    pump();
  };
  const idle = () => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(next, { timeout: 2000 });
    else setTimeout(next, 200);
  };
  const ready = () => void document.fonts.ready.then(idle, idle);
  if (document.readyState === "complete") ready();
  else window.addEventListener("load", ready, { once: true });
}

/** A box out of sight that nothing can reach: inert, hidden from assistive tech, 0 by 0, clipped and unpainted. */
function hiddenBox(doc: Document) {
  const host = doc.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("data-etro-warm", "");
  host.inert = true;
  host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict";
  return host;
}

/**
 * Lays out a copy of a hidden popup out of sight for one synchronous read, so its styles, fonts and text are ready.
 * `into` is the page, for a popup drawn in a document of its own.
 */
function layOutCopy(popup: HTMLElement, into: Document = popup.ownerDocument) {
  const doc = into;
  const copy = (doc === popup.ownerDocument ? popup.cloneNode(true) : doc.importNode(popup, true)) as HTMLElement;
  // The copy never takes part in the page: no ids, no form fields, nothing that loads or plays.
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of ["id", "hidden", "name", "form", "for", "autofocus", "tabindex"]) el.removeAttribute(name);
  }
  for (const el of copy.querySelectorAll("iframe, video, audio, object, embed, script")) el.remove();
  const host = hiddenBox(doc);
  host.append(copy);
  // Beside the popup's own portal, so the copy inherits what the popup does.
  (doc === popup.ownerDocument ? (popup.parentElement?.parentElement ?? doc.body) : doc.body).append(host);
  try {
    copy.getBoundingClientRect();
  } finally {
    host.remove();
  }
}

// ---------------------------------------------------------------- twins

/** Inside a twin, the box its portal renders into. Null everywhere else, so a real popup portals as it always has. */
const WarmHostContext = React.createContext<HTMLElement | null>(null);

/**
 * The box a popup's portal renders into while it is a twin, or undefined. Pass it as the portal's `container`: a twin's
 * popup then stays inside the inert, hidden box instead of reaching the page.
 */
export function useWarmHost(): HTMLElement | undefined {
  return React.useContext(WarmHostContext) ?? undefined;
}

const twins = new Set<string>();

export type WarmTwinOptions = {
  /** Frames the twin stays mounted. Three let an open place the popup, start its transitions and run its effects. */
  frames?: number;
  /**
   * Draws the twin in a document of its own, with no window, which is where a popup's twin belongs. An open Base UI
   * popup marks everything else in its document as behind it (data-base-ui-inert) and listens to that document, so in
   * the page it would mark the page for as long as it was open. In a document of its own it marks and hears nothing of
   * the page, and nothing in it can take focus. Its code still runs in the page's script, so it is compiled all the
   * same; a copy of what it drew is laid out in the page for its styles. Defaults to true. A twin that is not a popup
   * and reads the page's layout, such as a number measuring its figures, sets it false and draws in an inert box.
   */
  ownDocument?: boolean;
};

/** A twin that throws stops warming and says why only at debug level: it is never the page's error. */
const quiet = (kind: string) => (error: unknown) => console.debug(`[etro warm-portal] the ${kind} twin stopped:`, error);

/**
 * Mounts `Twin` once per page while the page is idle, in its own React root, and unmounts it `frames` frames later.
 * For a popup, `Twin` renders a small popup of `kind`, open, non-modal and with focus left where it is. Nothing in it
 * is shown, focused or announced.
 */
export function warmTwin(kind: string, Twin: React.ComponentType, { frames = 3, ownDocument = true }: WarmTwinOptions = {}) {
  if (twins.has(kind) || typeof document === "undefined" || !document.fonts) return;
  twins.add(kind);
  whenIdle(() => {
    const doc = ownDocument ? document.implementation.createHTMLDocument("") : document;
    const host = hiddenBox(doc);
    doc.body.append(host);
    const root = createRoot(host, { onUncaughtError: quiet(kind), onCaughtError: quiet(kind), onRecoverableError: quiet(kind) });
    root.render(React.createElement(WarmHostContext.Provider, { value: host }, React.createElement(Twin)));
    let n = 0;
    const step = () => {
      if (++n < frames) return void requestAnimationFrame(step);
      try {
        if (ownDocument && host.firstElementChild) layOutCopy(host, document);
      } finally {
        root.unmount();
        host.remove();
      }
    };
    requestAnimationFrame(step);
  });
}

/**
 * Inside a twin: presses the first element under `ref` that matches `selector`, a frame after the twin mounts, the way a
 * tap's click would. The twin then runs the part's own first press, so its code and styles are ready for the real one.
 * The click is the twin's own event, inside its inert box: the page sees nothing.
 */
export function useTwinPress(ref: React.RefObject<HTMLElement | null>, selector: string) {
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => {
      ref.current?.querySelector<HTMLElement>(selector)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    return () => cancelAnimationFrame(frame);
  }, [ref, selector]);
}

/** Warms `kind`'s open with its twin, once per page, while the page is idle. Call it in the popup's root. */
export function useWarmOpen(kind: string, Twin: React.ComponentType) {
  const inTwin = React.useContext(WarmHostContext) !== null;
  React.useEffect(() => {
    if (!inTwin) warmTwin(kind, Twin);
  }, [inTwin, kind, Twin]);
}

// ---------------------------------------------------------------- key glyphs

/**
 * Key symbols the Etro faces do not carry. The first time a page sets one, the browser looks for a system face that
 * has it: 53 to 63 ms on a phone at 4x in Chromium, 59 ms in WebKit unthrottled. Once found, the face is reused.
 */
const KEY_GLYPHS = "⌘⌥⇧⌃↩↵⏎⌫⌦⎋⇥⇪␣←→↑↓";
let glyphsWarm = false;
let glyphsQueued = false;

/** Sets the key symbols once, out of sight, in the sans and mono faces, so the browser finds their fallback face now. */
function layOutKeyGlyphs() {
  if (glyphsWarm) return;
  glyphsWarm = true;
  const host = hiddenBox(document);
  for (const family of ["var(--font-sans, sans-serif)", "var(--font-mono, monospace)"]) {
    for (const weight of [400, 500]) {
      const span = document.createElement("span");
      span.style.cssText = `font-family:${family};font-weight:${weight};white-space:pre`;
      span.textContent = KEY_GLYPHS;
      host.append(span);
    }
  }
  document.body.append(host);
  try {
    host.firstElementChild?.getBoundingClientRect();
  } finally {
    host.remove();
  }
}

/**
 * Sets the key symbols once per page while the page is idle, so the first menu, palette or shortcut that shows ⌘ or ↩
 * finds the fallback face ready. A page with a popup does it in that popup's own warm-up turn.
 */
export function warmKeyGlyphs() {
  if (glyphsWarm || glyphsQueued || typeof document === "undefined" || !document.fonts) return;
  glyphsQueued = true;
  whenIdle(layOutKeyGlyphs);
}

// ---------------------------------------------------------------- content

export type WarmPortal = {
  /** Pass to the popup's portal as `keepMounted`. True only for the moment the content is mounted hidden to warm it. */
  keepMounted: boolean;
  /** Ref for the popup element, so its hidden content can be laid out once. */
  popupRef: (el: HTMLElement | null) => void;
};

/**
 * Warms the first popup of `kind` on the page while the page is idle, so its first open costs what a second open does.
 * Call it in the popup's root and pass the result to its content. Given a `twin`, the kind's open is warmed too.
 */
export function useWarmPortal(kind: string, twin?: React.ComponentType): WarmPortal {
  const [warm, setWarm] = React.useState(false);
  const popup = React.useRef<HTMLElement | null>(null);
  const popupRef = React.useCallback((el: HTMLElement | null) => {
    popup.current = el;
  }, []);
  // A twin's own root never warms anything: it is the warm-up.
  const inTwin = React.useContext(WarmHostContext) !== null;
  React.useEffect(() => {
    if (!inTwin && twin) warmTwin(kind, twin);
  }, [inTwin, kind, twin]);

  // Claim the kind and mount the content hidden at an idle moment. A real browser has document.fonts; a test DOM
  // without it never warms, so tests see the popup exactly as it was.
  React.useEffect(() => {
    if (inTwin || claimed.has(kind) || typeof document === "undefined" || !document.fonts) return;
    claimed.add(kind);
    let started = false;
    const cancel = whenIdle(() => {
      started = true;
      // A popup is where key symbols first show, in a menu's shortcuts or a palette's keys.
      layOutKeyGlyphs();
      setWarm(true);
    });
    return () => {
      cancel();
      // Unmounted before its turn: another popup of this kind may warm instead.
      if (!started) claimed.delete(kind);
    };
  }, [inTwin, kind]);

  // Once the hidden content has committed, lay out a copy of it and let it go.
  React.useEffect(() => {
    if (!warm) return;
    return whenIdle(() => {
      const el = popup.current;
      // Only hidden content: if the popup was opened meanwhile, the open has done the warming itself.
      if (el?.isConnected && (el.closest("[hidden]") || el.getClientRects().length === 0)) layOutCopy(el);
      setWarm(false);
    });
  }, [warm]);

  return React.useMemo(() => ({ keepMounted: warm, popupRef }), [warm, popupRef]);
}
