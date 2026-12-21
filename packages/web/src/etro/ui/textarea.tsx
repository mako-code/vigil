"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Input as BaseInput } from "@base-ui/react/input";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { inputVariants } from "@/etro/ui/input";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** textarea's words in German, keyed by the English it writes. */
const i18n = defineMessages("textarea", {
  de: {
    "Mg": "Mg",
  },
});

export type TextareaProps = Omit<React.ComponentProps<"textarea">, "value" | "defaultValue"> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: BaseInput.Props["onValueChange"];
  /** Rows shown when empty. */
  minRows?: number;
  /** Rows before the textarea stops growing and scrolls instead. */
  maxRows?: number;
  /** Grow with the content. Turn off for a fixed, user-resizable box. */
  autosize?: boolean;
};

type Box = { padding: number; border: number; lineHeight: number };

function readBox(el: HTMLTextAreaElement): Box {
  const s = getComputedStyle(el);
  const px = (v: string) => Number.parseFloat(v) || 0;
  const lineHeight = px(s.lineHeight) || px(s.fontSize) * 1.5;
  return {
    padding: px(s.paddingTop) + px(s.paddingBottom),
    border: px(s.borderTopWidth) + px(s.borderBottomWidth),
    lineHeight,
  };
}

/**
 * The height the textarea needs for its text, clamped to whole rows. Measured on a hidden twin so the
 * visible textarea never collapses to measure, which is what makes other autosize textareas jump.
 */
export function measureHeight(content: number, box: Box, minRows: number, maxRows: number) {
  const min = minRows * box.lineHeight + box.padding;
  const max = maxRows * box.lineHeight + box.padding;
  const inner = Math.min(Math.max(content, min), max);
  return { height: inner + box.border, overflowing: content > max + 0.5 };
}

function Textarea({
  className,
  minRows = 3,
  maxRows = 12,
  autosize = true,
  rows,
  onInput,
  ref,
  ...props
}: TextareaProps) {
  const t = useEtroMessages(i18n);
  const own = React.useRef<HTMLTextAreaElement | null>(null);
  const twin = React.useRef<HTMLTextAreaElement | null>(null);
  const reduced = useParadigm() === "reduced";
  const last = React.useRef<number | null>(null);
  const settle = React.useRef(0);
  const done = React.useRef(0);

  /**
   * A new line arrives with the box already grown, and the edge answers: it darkens at once as it steps down, then
   * eases back over the slow duration. Unfocused, that is the lower border. While typing, the focus ring sits over
   * the border, so the ring itself darkens. The height never animates.
   */
  const answerGrowth = React.useCallback(
    (el: HTMLTextAreaElement) => {
      if (reduced) return;
      window.cancelAnimationFrame(settle.current);
      window.clearTimeout(done.current);
      el.dataset.grew = "step";
      settle.current = window.requestAnimationFrame(() => {
        settle.current = window.requestAnimationFrame(() => {
          el.dataset.grew = "settle";
          done.current = window.setTimeout(() => delete el.dataset.grew, 400);
        });
      });
    },
    [reduced],
  );

  const resize = React.useCallback(() => {
    const el = own.current;
    const shadow = twin.current;
    if (!el || !shadow || !autosize) return;
    const box = readBox(el);
    shadow.style.width = `${el.getBoundingClientRect().width}px`;
    shadow.value = el.value || el.placeholder || " ";
    const { height, overflowing } = measureHeight(shadow.scrollHeight, box, minRows, maxRows);
    if (last.current !== null && height > last.current + 0.5) answerGrowth(el);
    last.current = height;
    el.style.height = `${height}px`;
    el.style.overflowY = overflowing ? "auto" : "hidden";
  }, [autosize, minRows, maxRows, answerGrowth]);

  React.useEffect(
    () => () => {
      window.cancelAnimationFrame(settle.current);
      window.clearTimeout(done.current);
    },
    [],
  );

  // Before paint on every render, so controlled updates and the first frame are already the right height.
  React.useLayoutEffect(resize);

  // Re-measure when the width changes, and when text metrics change without any input: a user's text-spacing
  // stylesheet (WCAG 1.4.12), the compact density switch, or a web font finishing its load. The one-line probe
  // resizes whenever line height, letter spacing or font size changes.
  const probe = React.useRef<HTMLSpanElement | null>(null);
  React.useEffect(() => {
    const el = own.current;
    if (!el || !autosize || typeof ResizeObserver === "undefined") return;
    let width = -1;
    let frame: number | null = null;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === el) {
          const next = entry.contentRect.width;
          if (Math.abs(next - width) < 0.5) continue;
          width = next;
        }
        // Writing height while WebKit is delivering this observation would resize an observed box
        // in the same pass. Only external changes wait a frame. Typing still resizes immediately.
        frame ??= window.requestAnimationFrame(() => {
          frame = null;
          resize();
        });
        return;
      }
    });
    ro.observe(el);
    if (probe.current) ro.observe(probe.current);
    document.fonts?.addEventListener("loadingdone", resize);
    return () => {
      ro.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
      document.fonts?.removeEventListener("loadingdone", resize);
    };
  }, [autosize, resize]);

  const classes = cn(
    inputVariants(),
    "block min-h-0 py-1.5",
    autosize ? "resize-none" : "resize-y",
    className,
  );
  const growth =
    "data-[grew=step]:border-b-foreground/40 focus-visible:data-[grew=step]:outline-[color-mix(in_oklab,var(--ring),var(--foreground)_45%)] data-[grew=step]:transition-none data-[grew=settle]:[transition-duration:var(--etro-dur-slow)]";

  return (
    <>
      <BaseInput
        data-slot="textarea"
        render={
          <textarea
            rows={rows ?? minRows}
            ref={(node) => {
              own.current = node;
              if (typeof ref === "function") ref(node);
              else if (ref) ref.current = node;
            }}
            onInput={(event) => {
              resize();
              onInput?.(event);
            }}
          />
        }
        className={cn(classes, growth)}
        {...(props as BaseInput.Props)}
      />
      {autosize ? (
        <textarea
          ref={twin}
          aria-hidden="true"
          tabIndex={-1}
          readOnly
          rows={1}
          className={cn(classes, "pointer-events-none invisible absolute top-0 left-0 -z-10 h-0 min-h-0 overflow-hidden")}
        />
      ) : null}
      {autosize ? (
        <span
          ref={probe}
          aria-hidden="true"
          className={cn(classes, "pointer-events-none invisible absolute top-0 left-0 -z-10 h-auto min-h-0 w-auto border-0 p-0 whitespace-nowrap")}
        >
          {t("Mg")}
        </span>
      ) : null}
    </>
  );
}

export { Textarea };
