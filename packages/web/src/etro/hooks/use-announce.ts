"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";

export type Politeness = "polite" | "assertive";

export type UseAnnounceOptions = {
  /** Default politeness for this source. */
  politeness?: Politeness;
  /** A source speaks at most once per interval, in ms. The latest message in a burst is the one spoken. */
  interval?: number;
};

export type Announce = (message: string, options?: { politeness?: Politeness }) => void;

const ROOT_ATTR = "data-etro-announcer";
/** Spoken messages leave the region after this long, so a reading cursor never finds stale text. */
const CLEAR_AFTER = 7000;
/** A live region has to exist before it changes. A region created this instant waits this long. */
const FRESH_REGION_DELAY = 100;

let createdAt = -Infinity;

/**
 * Visually hidden in a fixed 1px box that both regions fill, and messages add words without a box of their own. So
 * speaking changes no box on the page: nothing grows, shifts or appears when a drag's result is announced on release.
 */
const HIDDEN: Partial<CSSStyleDeclaration> = {
  position: "absolute",
  width: "1px",
  height: "1px",
  margin: "-1px",
  padding: "0",
  border: "0",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  contain: "strict",
};

/** The page's single pair of live regions. Created on first use and shared by every source. */
function regions(): Record<Politeness, HTMLElement> {
  let root = document.querySelector<HTMLElement>(`[${ROOT_ATTR}]`);
  if (!root) {
    root = document.createElement("div");
    root.setAttribute(ROOT_ATTR, "");
    Object.assign(root.style, HIDDEN);
    for (const politeness of ["polite", "assertive"] as const) {
      // A log with additions only: each message is a new node, so several sources queue rather than overwrite,
      // and the same words can be spoken again later.
      const region = document.createElement("div");
      region.setAttribute("role", "log");
      region.setAttribute("aria-live", politeness);
      region.setAttribute("aria-relevant", "additions");
      region.setAttribute("aria-atomic", "false");
      region.dataset.politeness = politeness;
      Object.assign(region.style, { position: "absolute", inset: "0" });
      root.append(region);
    }
    document.body.append(root);
    createdAt = Date.now();
  }
  return {
    polite: root.querySelector<HTMLElement>('[data-politeness="polite"]')!,
    assertive: root.querySelector<HTMLElement>('[data-politeness="assertive"]')!,
  };
}

function speak(message: string, politeness: Politeness) {
  const region = regions()[politeness];
  const node = document.createElement("div");
  node.style.display = "contents";
  node.textContent = message;
  const wait = Math.max(0, FRESH_REGION_DELAY - (Date.now() - createdAt));
  // The region can be gone by the time a delayed message is placed: the page navigated, or (in tests) the document
  // was torn down. Then there is no one to speak to, so do nothing rather than reach for a window that is not there.
  const place = () => {
    if (!region.isConnected) return;
    region.append(node);
    globalThis.setTimeout(() => node.remove(), CLEAR_AFTER);
  };
  if (wait > 0) globalThis.setTimeout(place, wait);
  else place();
}

type SourceState = {
  lastSpoken: string | null;
  lastSpokenAt: number;
  lastAsked: string | null;
  lastAskedAt: number;
  pending: { message: string; politeness: Politeness } | null;
  timer: ReturnType<typeof setTimeout> | null;
};

/**
 * Announces to screen readers through one shared pair of live regions. Each hook is a source with its own
 * throttle: a stream of updates speaks at most once per `interval`, always ending on the latest message.
 * A message that repeats while its source keeps sending it is spoken once. Assertive messages skip the queue.
 */
export function useAnnounce({ politeness = "polite", interval = 1000 }: UseAnnounceOptions = {}): Announce {
  const state = React.useRef<SourceState>({
    lastSpoken: null,
    lastSpokenAt: -Infinity,
    lastAsked: null,
    lastAskedAt: -Infinity,
    pending: null,
    timer: null,
  });

  React.useEffect(() => {
    // Create the regions on mount, so they already exist when the first message arrives.
    regions();
    const s = state.current;
    return () => {
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      s.pending = null;
    };
  }, []);

  return React.useCallback<Announce>(
    (message, options) => {
      const s = state.current;
      const text = message.trim();
      if (!text || typeof document === "undefined") return;
      const level = options?.politeness ?? politeness;
      const now = Date.now();

      // The same words again while the source is still repeating them: say nothing, but keep the window open.
      if (text === s.lastAsked && now - s.lastAskedAt < interval) {
        s.lastAskedAt = now;
        return;
      }
      s.lastAsked = text;
      s.lastAskedAt = now;

      const say = (words: string, level: Politeness) => {
        s.lastSpoken = words;
        s.lastSpokenAt = Date.now();
        speak(words, level);
      };

      if (level === "assertive") {
        if (s.timer) clearTimeout(s.timer);
        s.timer = null;
        s.pending = null;
        say(text, level);
        return;
      }
      if (!s.timer && now - s.lastSpokenAt >= interval) {
        say(text, level);
        return;
      }
      s.pending = { message: text, politeness: level };
      s.timer ??= setTimeout(() => {
        s.timer = null;
        const next = s.pending;
        s.pending = null;
        // A burst that ends where it started has nothing new to say.
        if (next && next.message !== s.lastSpoken) say(next.message, next.politeness);
      }, Math.max(0, interval - (now - s.lastSpokenAt)));
    },
    [politeness, interval],
  );
}
