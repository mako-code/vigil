"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { cn } from "@/etro/lib/utils";

function ResizablePanelGroup({ className, ...props }: React.ComponentProps<typeof Group>) {
  return <Group data-slot="resizable-panel-group" className={cn("size-full", className)} {...props} />;
}

function ResizablePanel({ className, ...props }: React.ComponentProps<typeof Panel>) {
  return <Panel data-slot="resizable-panel" className={cn("min-w-0", className)} {...props} />;
}

export type ResizableHandleProps = React.ComponentProps<typeof Separator> & {
  /** Shows a grip in the middle of the handle. */
  withHandle?: boolean;
};

/** How long the share readouts stay after a drag or a key press ends, before they fade. */
const READOUT_HOLD_MS = 600;

/** Each neighbouring panel's share of the group, in whole percent, from the panels' rendered sizes. */
function sharesOf(handle: HTMLElement): [number, number] | null {
  const before = handle.previousElementSibling;
  const after = handle.nextElementSibling;
  const group = handle.parentElement;
  if (!before || !after || !group) return null;
  const across = handle.getAttribute("aria-orientation") !== "horizontal";
  const size = (el: Element) => (across ? el.getBoundingClientRect().width : el.getBoundingClientRect().height);
  const total = across ? group.clientWidth : group.clientHeight;
  if (!total) return null;
  return [Math.round((size(before) / total) * 100), Math.round((size(after) / total) * 100)];
}

/**
 * A 1px seam with a 25px hit area drawn by its pseudo-element, so the target meets WCAG 2.5.8 while the seam stays a
 * hairline and takes no layout. While you drag it, or move it with the keys, each panel's share shows beside it as a
 * percentage that changes with your hand, and leaves shortly after you stop.
 */
function ResizableHandle({ withHandle, className, elementRef, ...props }: ResizableHandleProps) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [shares, setShares] = React.useState<[number, number] | null>(null);
  const [reading, setReading] = React.useState(false);
  // When a key last moved this seam. The library also writes its value on mount and on layout, which is no one's hand.
  const keyedAt = React.useRef(-Infinity);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof MutationObserver === "undefined") return;
    let hide: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(hide);
      hide = setTimeout(() => setReading(false), READOUT_HOLD_MS);
    };
    const observer = new MutationObserver((records) => {
      const dragging = el.getAttribute("data-separator") === "active";
      const moved = records.some((r) => r.attributeName === "aria-valuenow") && performance.now() - keyedAt.current < 400;
      if (dragging || moved) {
        setShares(sharesOf(el));
        setReading(true);
      }
      if (dragging) clearTimeout(hide);
      else if (moved || records.some((r) => r.attributeName === "data-separator" && r.oldValue === "active")) later();
    });
    observer.observe(el, { attributes: true, attributeOldValue: true, attributeFilter: ["data-separator", "aria-valuenow"] });
    return () => {
      observer.disconnect();
      clearTimeout(hide);
    };
  }, []);

  const readout = cn(
    "pointer-events-none absolute z-20 rounded-sm bg-card px-1 text-meta font-medium text-foreground tabular-nums",
    "opacity-0 transition-opacity duration-(--etro-dur-slow) ease-out group-data-reading/handle:opacity-100 group-data-reading/handle:duration-(--etro-dur-instant)",
  );

  return (
    <Separator
      data-slot="resizable-handle"
      data-reading={reading || undefined}
      onKeyDownCapture={() => {
        keyedAt.current = performance.now();
      }}
      elementRef={(node: HTMLDivElement | null) => {
        ref.current = node;
        if (typeof elementRef === "function") elementRef(node);
        else if (elementRef) (elementRef as React.RefObject<HTMLDivElement | null>).current = node;
      }}
      className={cn(
        "group/handle relative z-10 flex shrink-0 items-center justify-center outline-none",
        "before:absolute before:content-['']",
        "aria-[orientation=vertical]:w-px aria-[orientation=vertical]:cursor-col-resize aria-[orientation=vertical]:before:-inset-x-3 aria-[orientation=vertical]:before:inset-y-0",
        "aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:cursor-row-resize aria-[orientation=horizontal]:flex-col aria-[orientation=horizontal]:before:-inset-y-3 aria-[orientation=horizontal]:before:inset-x-0",
        className,
      )}
      {...props}
    >
      {/* The seam: a hairline that firms to the strong line on hover, focus and drag. */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0 bg-border transition-colors duration-(--etro-dur-fast) ease-out",
          "group-data-[separator=hover]/handle:bg-border-strong group-data-[separator=active]/handle:bg-border-strong group-focus-visible/handle:bg-border-strong",
        )}
      />
      {/* The focus ring, drawn around the seam so it reads against both panels. */}
      <span
        aria-hidden="true"
        data-slot="resizable-ring"
        className={cn(
          "pointer-events-none absolute rounded-full group-focus-visible/handle:focus-ring",
          "group-aria-[orientation=vertical]/handle:inset-y-1.5 group-aria-[orientation=vertical]/handle:w-1",
          "group-aria-[orientation=horizontal]/handle:inset-x-1.5 group-aria-[orientation=horizontal]/handle:h-1",
        )}
      />
      {withHandle ? (
        <span
          aria-hidden="true"
          className={cn(
            "relative z-10 grid place-items-center rounded-sm border border-input bg-card text-muted-foreground",
            "transition-colors duration-(--etro-dur-fast) group-data-[separator=active]/handle:border-border-strong group-data-[separator=active]/handle:text-foreground group-data-[separator=hover]/handle:border-border-strong group-data-[separator=hover]/handle:text-foreground",
            "group-aria-[orientation=vertical]/handle:h-6 group-aria-[orientation=vertical]/handle:w-3.5",
            "group-aria-[orientation=horizontal]/handle:h-3.5 group-aria-[orientation=horizontal]/handle:w-6",
          )}
        >
          <svg viewBox="0 0 6 10" className="size-2.5 group-aria-[orientation=horizontal]/handle:rotate-90" fill="currentColor">
            <circle cx="1.5" cy="1.5" r="1" />
            <circle cx="4.5" cy="1.5" r="1" />
            <circle cx="1.5" cy="5" r="1" />
            <circle cx="4.5" cy="5" r="1" />
            <circle cx="1.5" cy="8.5" r="1" />
            <circle cx="4.5" cy="8.5" r="1" />
          </svg>
        </span>
      ) : null}
      {/* Each panel's share, beside the seam on its own side. The separator already reports its value to assistive tech. */}
      <span
        aria-hidden="true"
        data-slot="resizable-share"
        data-side="before"
        className={cn(
          readout,
          "group-aria-[orientation=vertical]/handle:end-2 group-aria-[orientation=vertical]/handle:top-1/2 group-aria-[orientation=vertical]/handle:mt-4",
          "group-aria-[orientation=horizontal]/handle:bottom-2 group-aria-[orientation=horizontal]/handle:start-1/2 group-aria-[orientation=horizontal]/handle:ms-4",
        )}
      >
        {shares ? `${shares[0]}%` : null}
      </span>
      <span
        aria-hidden="true"
        data-slot="resizable-share"
        data-side="after"
        className={cn(
          readout,
          "group-aria-[orientation=vertical]/handle:start-2 group-aria-[orientation=vertical]/handle:top-1/2 group-aria-[orientation=vertical]/handle:mt-4",
          "group-aria-[orientation=horizontal]/handle:top-2 group-aria-[orientation=horizontal]/handle:start-1/2 group-aria-[orientation=horizontal]/handle:ms-4",
        )}
      >
        {shares ? `${shares[1]}%` : null}
      </span>
    </Separator>
  );
}

export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
