"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { useOriginRect, type OriginRect } from "@/etro/hooks/use-origin-rect";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { CloseIcon } from "@/etro/ui/icons-navigation";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** dialog's words in German, keyed by the English it writes. */
const i18n = defineMessages("dialog", {
  de: {
    "Close": "Schließen",
  },
});

type Origin = Pick<OriginRect, "capture" | "surfaceRef"> & {
  /** True once a trigger has opened the dialog, so it grows from that trigger instead of rising from below. */
  opener: React.RefObject<boolean>;
  /** The trigger that opened it, for a dialog that opens out of the trigger's own shape. */
  trigger: React.RefObject<HTMLElement | null>;
};

/** Where the dialog was opened from. It grows out of that element and returns to it, wherever it has moved. */
const OriginContext = React.createContext<Origin | null>(null);

function Dialog(props: BaseDialog.Root.Props) {
  const { capture, surfaceRef } = useOriginRect();
  const opener = React.useRef(false);
  const trigger = React.useRef<HTMLElement | null>(null);
  const origin = React.useMemo(() => ({ capture, surfaceRef, opener, trigger }), [capture, surfaceRef]);
  return (
    <OriginContext.Provider value={origin}>
      <BaseDialog.Root {...props} />
    </OriginContext.Provider>
  );
}

function DialogTrigger({ onClick, ...props }: BaseDialog.Trigger.Props) {
  const origin = React.useContext(OriginContext);
  return (
    <BaseDialog.Trigger
      data-slot="dialog-trigger"
      onClick={(event) => {
        origin?.capture(event.currentTarget);
        if (origin) {
          origin.opener.current = true;
          origin.trigger.current = event.currentTarget;
        }
        onClick?.(event);
      }}
      {...props}
    />
  );
}

function DialogPortal(props: BaseDialog.Portal.Props) {
  return <BaseDialog.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose(props: BaseDialog.Close.Props) {
  return <BaseDialog.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({ className, ...props }: BaseDialog.Backdrop.Props) {
  return (
    <BaseDialog.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        // The page behind dims flat, in the ink's own hue. No blur: nothing behind a dialog is lit or smeared.
        "fixed inset-0 z-50 bg-[oklch(0.2_0.02_285/0.2)] dark:bg-[oklch(0.1_0.01_285/0.55)]",
        "transition-opacity duration-(--etro-dur-present) ease-out data-ending-style:duration-(--etro-dur-exit) data-ending-style:opacity-0 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The popup's ref. The present move grows the dialog from the opener's point and dismisses it back there:
 * use-origin-rect puts the transform origin on the opener, read live again at close, and the move scales about
 * it with no travel. A dialog opened with no trigger keeps the move's own entrance, rising from just below.
 */
function usePresentFromOpener() {
  const origin = React.useContext(OriginContext);
  return React.useCallback(
    (popup: HTMLDivElement | null) => {
      if (!popup || !origin) return;
      // The origin is measured with the popup at its own place, so the point it grows from is exact.
      popup.style.setProperty("--etro-present-x", "0px");
      popup.style.setProperty("--etro-present-y", "0px");
      const release = origin.surfaceRef(popup);
      if (!origin.opener.current) {
        const transition = popup.style.transition;
        popup.style.transition = "none";
        popup.style.removeProperty("--etro-present-x");
        popup.style.removeProperty("--etro-present-y");
        popup.getBoundingClientRect();
        popup.style.transition = transition;
      }
      return release;
    },
    [origin],
  );
}

/** What the dialog's main action is: the element marked `data-dialog-main`, or the footer's last button. */
const mainOf = (popup: HTMLElement) => popup.querySelector<HTMLElement>("[data-dialog-main]") ?? [...popup.querySelectorAll<HTMLElement>("[data-slot=dialog-footer] button")].at(-1) ?? null;

/**
 * Where a dialog that opens from its trigger sits, and the shape it opens out of. It moves by `offset` so its main
 * action lands on the trigger, as far as the screen allows with a 16px margin, and its clip starts as the trigger's
 * box inside it. Boxes are in viewport px.
 */
export function issuePlacement(popup: DOMRect, main: DOMRect, trigger: DOMRect, view: { w: number; h: number }, margin = 16) {
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const dx = clamp(trigger.left - main.left, margin - popup.left, view.w - margin - popup.right);
  const dy = clamp(trigger.top - main.top, margin - popup.top, view.h - margin - popup.bottom);
  // The trigger's box, in the popup's own frame once it has moved.
  const l = trigger.left - (popup.left + dx);
  const t = trigger.top - (popup.top + dy);
  const clip = { top: Math.max(0, t), right: Math.max(0, popup.width - (l + trigger.width)), bottom: Math.max(0, popup.height - (t + trigger.height)), left: Math.max(0, l) };
  return { offset: { x: dx, y: dy }, clip };
}

/** Places a dialog that opens from its trigger, before its first frame is drawn. */
function useIssueFromTrigger(on: boolean) {
  const origin = React.useContext(OriginContext);
  return React.useCallback(
    (popup: HTMLDivElement | null) => {
      const trigger = origin?.trigger.current;
      if (!on || !popup || !trigger || !trigger.isConnected) return;
      const main = mainOf(popup);
      if (!main) return;
      const t = trigger.getBoundingClientRect();
      const radius = getComputedStyle(trigger).borderTopLeftRadius || "6px";
      // Read where the popup rests on its own: a ref runs again on a later render, after it has moved.
      popup.style.transform = "";
      const box = popup.getBoundingClientRect();
      // The action's place in the popup by layout, not as drawn: its contents start their cascade moved.
      let left = 0;
      let top = 0;
      for (let el: HTMLElement | null = main; el && el !== popup; el = el.offsetParent as HTMLElement | null) {
        left += el.offsetLeft;
        top += el.offsetTop;
      }
      const at = new DOMRect(box.left + left, box.top + top, main.offsetWidth, main.offsetHeight);
      const { offset, clip } = issuePlacement(box, at, t, { w: window.innerWidth, h: window.innerHeight });
      popup.style.transform = `translate(${offset.x.toFixed(1)}px, ${offset.y.toFixed(1)}px)`;
      popup.style.setProperty("--dialog-issue-from", `inset(${clip.top.toFixed(1)}px ${clip.right.toFixed(1)}px ${clip.bottom.toFixed(1)}px ${clip.left.toFixed(1)}px round ${radius})`);
    },
    [on, origin],
  );
}

type DialogContentProps = BaseDialog.Popup.Props & {
  /** Renders the close button in the corner. */
  showCloseButton?: boolean;
  /**
   * Opt-in: the dialog opens out of the trigger's own shape, and its main action (marked `data-dialog-main`, or the
   * footer's last button) sits where the trigger was, as far as the screen allows. Closed, it goes back into it.
   */
  fromTrigger?: boolean;
};

function DialogContent({ className, children, showCloseButton = true, fromTrigger = false, ref, ...props }: DialogContentProps) {
  const surfaceRef = usePresentFromOpener();
  const issueRef = useIssueFromTrigger(fromTrigger);
  return (
    <DialogPortal>
      <DialogOverlay />
      <BaseDialog.Viewport className="fixed inset-0 z-50 grid place-items-center overflow-y-auto p-4 sm:p-6">
        <BaseDialog.Popup
          data-slot="dialog-content"
          className={cn(
            // A dialog floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
            "relative grid w-full max-w-lg gap-5 rounded-2xl border border-transparent bg-popover p-6 text-ui text-popover-foreground shadow-modal outline-none dark:border-border hc:border-border",
            // Presents out of its opener on the present spring; what it holds arrives 80ms behind, 40ms apart.
            "move-present etro-cascade",
            // A dialog opened on top makes this one recede.
            "data-nested-dialog-open:scale-[calc(1-0.03*var(--nested-dialogs))] data-nested-dialog-open:opacity-90",
            // Opened from its trigger: no scale and no travel. It is a clip that opens out of the trigger's box.
            fromTrigger && [
              "[--etro-present-scale:1] [--etro-present-x:0px] [--etro-present-y:0px] [clip-path:inset(0_round_var(--radius-2xl))]",
              "[transition-property:opacity,scale,translate,clip-path] data-starting-style:[clip-path:var(--dialog-issue-from)] data-ending-style:[clip-path:var(--dialog-issue-from)] data-starting-style:!opacity-100",
              "reduced:data-starting-style:[clip-path:inset(0_round_var(--radius-2xl))] reduced:data-ending-style:[clip-path:inset(0_round_var(--radius-2xl))] reduced:data-starting-style:!opacity-0",
            ],
            className,
          )}
          data-from-trigger={fromTrigger ? "" : undefined}
          {...props}
          ref={mergeRefs(surfaceRef, issueRef, ref)}
        >
          {children}
          {showCloseButton ? <CornerClose /> : null}
        </BaseDialog.Popup>
      </BaseDialog.Viewport>
    </DialogPortal>
  );
}

/**
 * The close in a surface's corner: a ghost icon button that traces the pointer, strikes toward a press and draws the
 * ring, while its cross turns a quarter. Shared by dialogs and sheets.
 */
function CornerClose({ className }: { className?: string }) {
  const t = useEtroMessages(i18n);
  const surface = useSurface<HTMLButtonElement>({ keys: [" ", "Enter"] });
  return (
    <BaseDialog.Close
      data-slot="dialog-close"
      ref={surface}
      className={cn(
        "group/icon etro-host etro-press absolute top-3 right-3 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none [--etro-r:6px]",
        "hover:bg-accent hover:text-foreground data-press:bg-mark-wash",
        className,
      )}
    >
      <Trace />
      <CloseIcon className="size-3.5" aria-hidden="true" />
      <span className="sr-only">{t("Close")}</span>
    </BaseDialog.Close>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-2 pr-8 text-left", className)} {...props} />;
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}

/** Set in the display face: a dialog is a moment, and its headline says so. */
function DialogTitle({ className, ...props }: BaseDialog.Title.Props) {
  return (
    <BaseDialog.Title
      data-slot="dialog-title"
      className={cn("text-display text-2xl text-balance", className)}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: BaseDialog.Description.Props) {
  return (
    <BaseDialog.Description
      data-slot="dialog-description"
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
