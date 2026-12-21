"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { CloseIcon } from "@/etro/ui/icons-navigation";
import { useOriginRect, type OriginRect } from "@/etro/hooks/use-origin-rect";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useWarmHost, useWarmPortal, type WarmPortal } from "@/etro/lib/warm-portal";
import { FullscreenExitIcon, FullscreenIcon } from "@/etro/ui/icons-navigation";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** sheet's words in German, keyed by the English it writes. */
const i18n = defineMessages("sheet", {
  de: {
    "Close": "Schließen",
    "Open as a page": "Als Seite öffnen",
    "Back to a sheet": "Zurück zum Seitenblatt",
    "Edit profile": "Profil bearbeiten",
    "Changes save when you close the sheet.": "Änderungen werden gespeichert, wenn Sie das Blatt schließen.",
  },
});

type Side = "top" | "right" | "bottom" | "left";

/**
 * The element that opened the sheet, so the sheet returns to it live and it can receive the closing sheet. It also
 * carries the root's idle warm-up, which mounts the content hidden once so the first open runs on warm code.
 */
const OriginContext = React.createContext<(Pick<OriginRect, "capture" | "surfaceRef"> & { warm: WarmPortal }) | null>(null);

/** Whether the sheet can become the page, and whether it is the page now. */
type PromoteState = { promoted: boolean; setPromoted: (next: boolean) => void };
const PromoteContext = React.createContext<PromoteState | null>(null);

export type SheetProps = BaseDialog.Root.Props & {
  /**
   * Opt-in: the sheet is the page. Opened fully, it rises to fill the screen and its corners square off; it is the
   * same element, so its scroll and its fields keep their state. Any of these three props turns promotion on.
   */
  promoted?: boolean;
  onPromotedChange?: (promoted: boolean) => void;
  defaultPromoted?: boolean;
};

function Sheet({ promoted: promotedProp, onPromotedChange, defaultPromoted, onOpenChange, ...props }: SheetProps) {
  const { capture, surfaceRef } = useOriginRect();
  const warm = useWarmPortal("sheet", SheetTwin);
  const origin = React.useMemo(() => ({ capture, surfaceRef, warm }), [capture, surfaceRef, warm]);
  const promotable = promotedProp !== undefined || defaultPromoted !== undefined || onPromotedChange !== undefined;
  const [own, setOwn] = React.useState(defaultPromoted ?? false);
  const promoted = promotedProp === undefined ? own : promotedProp;
  const latest = React.useRef(onPromotedChange);
  latest.current = onPromotedChange;
  const setPromoted = React.useCallback(
    (next: boolean) => {
      if (promotedProp === undefined) setOwn(next);
      latest.current?.(next);
    },
    [promotedProp],
  );
  const promote = React.useMemo(() => (promotable ? { promoted, setPromoted } : null), [promotable, promoted, setPromoted]);
  return (
    <OriginContext.Provider value={origin}>
      <PromoteContext.Provider value={promote}>
        <BaseDialog.Root
          {...props}
          onOpenChange={(open, details) => {
            // Escape on the page goes back to the sheet first; the next Escape closes it.
            if (!open && promote?.promoted && details.reason === "escape-key") {
              details.cancel();
              setPromoted(false);
              return;
            }
            onOpenChange?.(open, details);
          }}
          onOpenChangeComplete={(open) => {
            // A sheet opened again starts as a sheet, unless the app holds its state.
            if (!open && promotedProp === undefined) setOwn(defaultPromoted ?? false);
            props.onOpenChangeComplete?.(open);
          }}
        />
      </PromoteContext.Provider>
    </OriginContext.Provider>
  );
}

/** The sheet's promotion, for a control of your own. Null outside a promotable sheet. */
function useSheetPromote(): PromoteState | null {
  return React.useContext(PromoteContext);
}

function SheetTrigger({ onClick, ...props }: BaseDialog.Trigger.Props) {
  const origin = React.useContext(OriginContext);
  return (
    <BaseDialog.Trigger
      data-slot="sheet-trigger"
      onClick={(event) => {
        origin?.capture(event.currentTarget);
        onClick?.(event);
      }}
      {...props}
    />
  );
}

function SheetClose(props: BaseDialog.Close.Props) {
  return <BaseDialog.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal(props: BaseDialog.Portal.Props) {
  return <BaseDialog.Portal data-slot="sheet-portal" {...props} />;
}

/** Where the dimming waits before it spreads across the page: drawn back to the sheet's own edge. */
const shadeClass: Record<Side, string> = {
  right: "data-starting-style:[clip-path:inset(0_0_0_100%)] data-ending-style:[clip-path:inset(0_0_0_100%)]",
  left: "data-starting-style:[clip-path:inset(0_100%_0_0)] data-ending-style:[clip-path:inset(0_100%_0_0)]",
  top: "data-starting-style:[clip-path:inset(0_0_100%_0)] data-ending-style:[clip-path:inset(0_0_100%_0)]",
  bottom: "data-starting-style:[clip-path:inset(100%_0_0_0)] data-ending-style:[clip-path:inset(100%_0_0_0)]",
};

type SheetOverlayProps = BaseDialog.Backdrop.Props & {
  /** The edge the sheet sits on. The dimming spreads from that edge like the sheet's shadow falling. */
  side?: Side;
};

function SheetOverlay({ className, side = "right", ...props }: SheetOverlayProps) {
  return (
    <BaseDialog.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-[color-mix(in_oklab,var(--background)_calc(var(--etro-glass-tint)*60%),transparent)] backdrop-blur-[calc(var(--etro-glass-blur)/8)]",
        "dark:bg-[color-mix(in_oklab,black_calc(var(--etro-glass-tint)*65%),transparent)]",
        // The shade crosses the page a step ahead of the panel and is drawn back to the edge on close.
        "[clip-path:inset(0)] transition-[opacity,clip-path] duration-(--etro-dur-base) ease-out",
        "data-ending-style:duration-(--etro-dur-dismiss) data-ending-style:ease-[cubic-bezier(0.3,0,0.8,0.15)] data-ending-style:opacity-0 data-starting-style:opacity-0",
        "reduced:data-starting-style:[clip-path:inset(0)] reduced:data-ending-style:[clip-path:inset(0)]",
        shadeClass[side],
        className,
      )}
      {...props}
    />
  );
}

const sideClass: Record<Side, string> = {
  right: "inset-y-0 right-0 h-full w-[min(24rem,calc(100vw-3rem))] rounded-l-2xl border-l",
  left: "inset-y-0 left-0 h-full w-[min(24rem,calc(100vw-3rem))] rounded-r-2xl border-r",
  top: "inset-x-0 top-0 max-h-[85dvh] rounded-b-2xl border-b",
  bottom: "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)]",
};

/**
 * Where the present move starts the sheet: off its own edge, at full size. A docked panel keeps its edge, so it
 * travels and never scales. Under reduced motion the move's reach is zero and the sheet fades in place.
 */
const presentClass: Record<Side, string> = {
  right: "[--etro-present-x:100%] [--etro-present-y:0px]",
  left: "[--etro-present-x:-100%] [--etro-present-y:0px]",
  top: "[--etro-present-x:0px] [--etro-present-y:-100%]",
  bottom: "[--etro-present-x:0px] [--etro-present-y:100%]",
};

type SheetContentProps = BaseDialog.Popup.Props & {
  side?: Side;
  /** Renders the close button in the corner. */
  showCloseButton?: boolean;
};

/**
 * A promotable sheet is laid out as the whole page from the start and drawn as a sheet by transform and clip-path
 * alone, so becoming the page moves nothing but those two: it rises by its offset and its corners square off.
 * Beside the screen's edge a side sheet keeps its words in the sheet's width until it is the page, then they reflow.
 */
// A spacer as tall as the sheet's part beyond the screen's edge keeps the end of its scroll reachable.
const promoteClass: Record<Side, string> = {
  bottom:
    "inset-0 h-full max-h-none rounded-none border-t-0 [--sheet-gap:15dvh] [transform:translateY(var(--sheet-gap))] [clip-path:inset(0_0_0_0_round_var(--radius-2xl)_var(--radius-2xl)_0_0)] after:block after:h-(--sheet-gap) after:shrink-0 data-promoted:[transform:none] data-promoted:[clip-path:inset(0_0_0_0_round_0)] data-promoted:after:h-0",
  top: "inset-0 h-full max-h-none rounded-none border-b-0 [--sheet-gap:15dvh] [transform:translateY(calc(-1*var(--sheet-gap)))] [clip-path:inset(0_0_0_0_round_0_0_var(--radius-2xl)_var(--radius-2xl))] before:block before:h-(--sheet-gap) before:shrink-0 data-promoted:[transform:none] data-promoted:[clip-path:inset(0_0_0_0_round_0)] data-promoted:before:h-0",
  // A side sheet is the page's full width, clipped to the sheet; its words keep the sheet's width at its edge until
  // it is the page. The clip opens across the screen and the corners square off.
  right:
    "inset-0 h-full w-full rounded-none border-l-0 [--sheet-w:min(24rem,calc(100vw-3rem))] [clip-path:inset(0_0_0_calc(100%-var(--sheet-w))_round_var(--radius-2xl)_0_0_var(--radius-2xl))] [&>:not([data-slot=sheet-close]):not([data-slot=sheet-promote])]:ms-auto [&>:not([data-slot=sheet-close]):not([data-slot=sheet-promote])]:w-(--sheet-w) data-promoted:[clip-path:inset(0_0_0_0_round_0)] data-promoted:[&>:not([data-slot=sheet-close]):not([data-slot=sheet-promote])]:w-auto",
  left: "inset-0 h-full w-full rounded-none border-r-0 [--sheet-w:min(24rem,calc(100vw-3rem))] [clip-path:inset(0_calc(100%-var(--sheet-w))_0_0_round_0_var(--radius-2xl)_var(--radius-2xl)_0)] [&>:not([data-slot=sheet-close]):not([data-slot=sheet-promote])]:w-(--sheet-w) data-promoted:[clip-path:inset(0_0_0_0_round_0)] data-promoted:[&>:not([data-slot=sheet-close]):not([data-slot=sheet-promote])]:w-auto [&>[data-slot=sheet-close]]:right-[calc(100%-var(--sheet-w)+0.75rem)] [&>[data-slot=sheet-promote]]:right-[calc(100%-var(--sheet-w)+2.75rem)] data-promoted:[&>[data-slot=sheet-close]]:right-3 data-promoted:[&>[data-slot=sheet-promote]]:right-11",
};

function SheetContent({ className, children, side = "right", showCloseButton = true, ref, ...props }: SheetContentProps) {
  // use-origin-rect remembers the opener, measures the panel where it rests (off its edge or not) and reads the
  // opener live again at close, so the panel returns to it and marks it as it comes back.
  const t = useEtroMessages(i18n);
  const origin = React.useContext(OriginContext);
  const promote = React.useContext(PromoteContext);
  const panelRef = origin?.surfaceRef;
  const host = useWarmHost();
  return (
    <SheetPortal keepMounted={origin?.warm.keepMounted} container={host}>
      <SheetOverlay side={side} />
      <BaseDialog.Popup
        data-slot="sheet-content"
        data-side={side}
        data-promoted={promote?.promoted ? "" : undefined}
        className={cn(
          // A sheet floats, so it has a shadow and no line on its open edge. Dark grounds and high contrast add the line.
          "fixed z-50 flex flex-col gap-5 overflow-y-auto overscroll-contain border-transparent bg-popover text-ui text-popover-foreground shadow-modal outline-none dark:border-border hc:border-border",
          // Presents from its edge on the present spring and dismisses back to it, faster, on an accelerating curve.
          "move-present [--etro-present-scale:1]",
          presentClass[side],
          // A dialog opened on top makes the sheet recede.
          "data-nested-dialog-open:scale-[calc(1-0.02*var(--nested-dialogs))] data-nested-dialog-open:opacity-90",
          sideClass[side],
          promote && [promoteClass[side], "[transition-property:opacity,scale,translate,transform,clip-path] reduced:[transition-property:opacity]"],
          className,
        )}
        {...props}
        ref={mergeRefs<HTMLDivElement>(panelRef, origin?.warm.popupRef, ref)}
      >
        {children}
        {showCloseButton ? (
          <BaseDialog.Close
            data-slot="sheet-close"
            className="absolute top-3 right-3 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:focus-ring pressable"
          >
            <CloseIcon size={14} className="size-3.5" aria-hidden="true" />
            <span className="sr-only">{t("Close")}</span>
          </BaseDialog.Close>
        ) : null}
      </BaseDialog.Popup>
    </SheetPortal>
  );
}

/**
 * Opt-in, inside a promotable sheet: opens the sheet as the page, and back. A toggle button named for what it does
 * next, pressed while the sheet is the page.
 */
function SheetPromote({ className, labels: labelsProp, ...props }: Omit<React.ComponentProps<"button">, "children"> & { labels?: { open: string; back: string } }) {
  const t = useEtroMessages(i18n);
  const labels = labelsProp ?? { open: t("Open as a page"), back: t("Back to a sheet") };
  const promote = React.useContext(PromoteContext);
  if (!promote) return null;
  const { promoted, setPromoted } = promote;
  const Glyph = promoted ? FullscreenExitIcon : FullscreenIcon;
  return (
    <button
      type="button"
      data-slot="sheet-promote"
      aria-pressed={promoted}
      aria-label={promoted ? labels.back : labels.open}
      onClick={() => setPromoted(!promoted)}
      className={cn(
        "absolute top-3 right-11 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none [-webkit-tap-highlight-color:transparent] [touch-action:manipulation] hover:bg-accent hover:text-foreground focus-visible:focus-ring pressable",
        className,
      )}
      {...props}
    >
      <Glyph size={14} />
    </button>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-2 p-6 pr-12 pb-0", className)} {...props} />;
}

function SheetBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-body" className={cn("flex-1 px-6", className)} {...props} />;
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col-reverse gap-2 p-6 pt-0 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: BaseDialog.Title.Props) {
  return (
    <BaseDialog.Title
      data-slot="sheet-title"
      className={cn("text-display text-2xl text-balance", className)}
      {...props}
    />
  );
}

function SheetDescription({ className, ...props }: BaseDialog.Description.Props) {
  return (
    <BaseDialog.Description
      data-slot="sheet-description"
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

/**
 * The sheet the idle warm-up opens once per page, out of sight and inert, so the first real open runs on compiled code
 * and styles. It is non-modal, so it never locks the page's scroll or hides the page from assistive tech.
 */
function SheetTwin() {
  const t = useEtroMessages(i18n);
  return (
    <Sheet open modal={false}>
      <SheetContent initialFocus={false} finalFocus={false}>
        <SheetHeader>
          <SheetTitle>{t("Edit profile")}</SheetTitle>
          <SheetDescription>{t("Changes save when you close the sheet.")}</SheetDescription>
        </SheetHeader>
      </SheetContent>
    </Sheet>
  );
}

export {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetPromote,
  SheetTitle,
  SheetTrigger,
  useSheetPromote,
};
