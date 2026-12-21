"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";
import { useOriginRect, type OriginRect } from "@/etro/hooks/use-origin-rect";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { toMs, useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { Button } from "@/etro/ui/button";

type Origin = Pick<OriginRect, "capture" | "surfaceRef"> & {
  /** True once a trigger has opened the alert, so it grows from that trigger instead of rising from below. */
  opener: React.RefObject<boolean>;
};

/** Where the alert was opened from. It grows out of that element and returns to it, wherever it has moved. */
const OriginContext = React.createContext<Origin | null>(null);

function AlertDialog(props: BaseAlertDialog.Root.Props) {
  const { capture, surfaceRef } = useOriginRect();
  const opener = React.useRef(false);
  const origin = React.useMemo(() => ({ capture, surfaceRef, opener }), [capture, surfaceRef]);
  return (
    <OriginContext.Provider value={origin}>
      <BaseAlertDialog.Root {...props} />
    </OriginContext.Provider>
  );
}

function AlertDialogTrigger({ onClick, ...props }: BaseAlertDialog.Trigger.Props) {
  const origin = React.useContext(OriginContext);
  return (
    <BaseAlertDialog.Trigger
      data-slot="alert-dialog-trigger"
      onClick={(event) => {
        origin?.capture(event.currentTarget);
        if (origin) origin.opener.current = true;
        onClick?.(event);
      }}
      {...props}
    />
  );
}

function AlertDialogPortal(props: BaseAlertDialog.Portal.Props) {
  return <BaseAlertDialog.Portal data-slot="alert-dialog-portal" {...props} />;
}

function AlertDialogOverlay({ className, ...props }: BaseAlertDialog.Backdrop.Props) {
  return (
    <BaseAlertDialog.Backdrop
      data-slot="alert-dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-[color-mix(in_oklab,var(--background)_calc(var(--etro-glass-tint)*72%),transparent)] backdrop-blur-[calc(var(--etro-glass-blur)/6)]",
        "dark:bg-[color-mix(in_oklab,black_calc(var(--etro-glass-tint)*70%),transparent)]",
        "transition-opacity duration-(--etro-dur-base) ease-out data-ending-style:duration-(--etro-dur-fast) data-ending-style:opacity-0 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The popup's ref. The present move grows the alert from the opener's point and dismisses it back there:
 * use-origin-rect puts the transform origin on the opener, read live again at close, and the move scales about
 * it with no travel. An alert opened with no trigger keeps the move's own entrance, rising from just below.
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

function AlertDialogContent({ className, children, initialFocus, ref, ...props }: BaseAlertDialog.Popup.Props) {
  const surfaceRef = usePresentFromOpener();
  const popup = React.useRef<HTMLDivElement | null>(null);
  const popupRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      popup.current = el;
      return surfaceRef(el);
    },
    [surfaceRef],
  );
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <BaseAlertDialog.Viewport className="fixed inset-0 z-50 grid place-items-center overflow-y-auto p-4 sm:p-6">
        <BaseAlertDialog.Popup
          data-slot="alert-dialog-content"
          // Cancel holds the first focus, so Enter right after opening never confirms.
          initialFocus={initialFocus ?? (() => popup.current?.querySelector<HTMLElement>("[data-slot=alert-dialog-cancel]") ?? true)}
          className={cn(
            // An alert floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
            "relative grid w-full max-w-md gap-5 rounded-2xl border border-transparent bg-popover p-6 text-ui text-popover-foreground shadow-modal outline-none dark:border-border hc:border-border",
            "move-present",
            "data-nested-dialog-open:scale-[calc(1-0.03*var(--nested-dialogs))] data-nested-dialog-open:opacity-90",
            className,
          )}
          {...props}
          ref={mergeRefs(popupRef, ref)}
        >
          {children}
        </BaseAlertDialog.Popup>
      </BaseAlertDialog.Viewport>
    </AlertDialogPortal>
  );
}

function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(
        "flex flex-col gap-2 text-left",
        // With media, the icon takes a column of its own beside the title and description.
        "has-data-[slot=alert-dialog-media]:grid has-data-[slot=alert-dialog-media]:grid-cols-[auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-4 has-data-[slot=alert-dialog-media]:*:col-start-2",
        className,
      )}
      {...props}
    />
  );
}

/** An icon beside the title. The tone repeats what the title says; it never carries meaning alone. */
function AlertDialogMedia({
  className,
  tone = "default",
  ...props
}: React.ComponentProps<"div"> & { tone?: "default" | "destructive" | "warning" }) {
  return (
    <div
      data-slot="alert-dialog-media"
      data-tone={tone}
      aria-hidden="true"
      className={cn(
        "col-start-1! row-span-2 flex size-10 items-center justify-center rounded-full border border-border text-foreground [&_svg]:size-5",
        "data-[tone=destructive]:text-destructive-text data-[tone=warning]:text-warning-text",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn("mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}

function AlertDialogTitle({ className, ...props }: BaseAlertDialog.Title.Props) {
  return (
    <BaseAlertDialog.Title
      data-slot="alert-dialog-title"
      className={cn("text-display text-2xl text-balance", className)}
      {...props}
    />
  );
}

function AlertDialogDescription({ className, ...props }: BaseAlertDialog.Description.Props) {
  return (
    <BaseAlertDialog.Description
      data-slot="alert-dialog-description"
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

type ActionProps = BaseAlertDialog.Close.Props & Pick<React.ComponentProps<typeof Button>, "variant" | "size">;

/** How long the confirming action stays quiet after the alert opens. */
export const ARM_MS = 250;

/**
 * Confirms. An alert dialog only closes through its buttons or Escape, never an outside click. The action lands
 * quiet and ignores the pointer for a quarter of a second, then comes up to full strength, so a double-click on
 * the trigger can never fall through and confirm. Under reduced motion it waits the same time and then changes
 * at once.
 */
function AlertDialogAction({ variant = "default", size, ref: outerRef, ...props }: ActionProps) {
  const ref = React.useRef<HTMLButtonElement>(null);
  const [armed, setArmed] = React.useState(false);
  const reduced = useParadigm() === "reduced";
  React.useEffect(() => {
    const el = ref.current;
    const timer = window.setTimeout(() => setArmed(true), ARM_MS);
    if (!el || typeof el.animate !== "function") return () => window.clearTimeout(timer);
    const fade = toMs(getComputedStyle(el).getPropertyValue("--etro-dur-base")) || 180;
    const hold = ARM_MS / (ARM_MS + fade);
    const quiet = reduced
      ? el.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: ARM_MS, easing: "step-end" })
      : el.animate(
          [
            { opacity: 0.5, offset: 0 },
            { opacity: 0.5, offset: hold, easing: "cubic-bezier(0.2, 0, 0, 1)" },
            { opacity: 1, offset: 1 },
          ],
          { duration: ARM_MS + fade },
        );
    return () => {
      window.clearTimeout(timer);
      quiet.cancel();
    };
  }, [reduced]);
  return (
    <BaseAlertDialog.Close
      ref={mergeRefs(ref, outerRef)}
      data-slot="alert-dialog-action"
      data-arming={armed ? undefined : ""}
      render={<Button variant={variant} size={size} className="data-arming:pointer-events-none" />}
      {...props}
    />
  );
}

function AlertDialogCancel({ variant = "outline", size, ...props }: ActionProps) {
  return (
    <BaseAlertDialog.Close
      data-slot="alert-dialog-cancel"
      render={<Button variant={variant} size={size} />}
      {...props}
    />
  );
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
};
