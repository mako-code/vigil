"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Drawer as BaseDrawer } from "@base-ui/react/drawer";
import { createChangeEventDetails } from "@base-ui/react/internals/createBaseUIEventDetails";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { useParadigm } from "@/etro/lib/motion";
import { useWarmHost, useWarmOpen } from "@/etro/lib/warm-portal";
import { cn } from "@/etro/lib/utils";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** drawer's words in German, keyed by the English it writes. */
const i18n = defineMessages("drawer", {
  de: {
    "Collapse sheet": "Blatt verkleinern",
    "Expand sheet": "Blatt vergrößern",
    "Release notes": "Versionshinweise",
    "What changed in this version.": "Was sich in dieser Version geändert hat.",
  },
});

type SnapPoint = BaseDrawer.Root.SnapPoint;

type DrawerContextValue = {
  snapPoints: readonly SnapPoint[] | undefined;
  snapPoint: SnapPoint | null;
  setSnapPoint: (point: SnapPoint | null) => void;
};

const DrawerContext = React.createContext<DrawerContextValue | null>(null);

/** The next snap point a tap on the handle moves to: up through the list, then back to the first. */
export function nextSnapPoint(points: readonly SnapPoint[], current: SnapPoint | null): SnapPoint | null {
  if (points.length === 0) return null;
  const i = current === null ? -1 : points.indexOf(current);
  return points[(i + 1) % points.length] ?? null;
}

type DrawerProps = BaseDrawer.Root.Props;

/**
 * A sheet that follows the finger. Base UI handles the physics: a flick faster than 0.5 px/ms
 * dismisses even below the distance threshold, a drag past the open edge is damped by a square
 * root (rubber band), and a fast fling can skip snap points. Inside DrawerContent, a mouse drag
 * selects text instead of moving the sheet.
 */
function Drawer({ snapPoints, snapPoint: snapPointProp, defaultSnapPoint, onSnapPointChange, ...props }: DrawerProps) {
  // The drawer reads its snap points from its popup, so it is never mounted hidden; a twin warms its first open.
  useWarmOpen("drawer", DrawerTwin);
  const [snapPoint, setSnapPointState] = useControllableState<SnapPoint | null>({
    value: snapPointProp,
    defaultValue: defaultSnapPoint ?? snapPoints?.[0] ?? null,
    name: "Drawer",
    prop: "snapPoint",
  });
  const setSnapPoint = React.useCallback(
    (point: SnapPoint | null, details: BaseDrawer.Root.SnapPointChangeEventDetails) => {
      setSnapPointState(point);
      onSnapPointChange?.(point, details);
    },
    [setSnapPointState, onSnapPointChange],
  );
  const ctx = React.useMemo<DrawerContextValue>(
    // The handle has no Base UI event behind it, so it reports reason "none".
    () => ({ snapPoints, snapPoint, setSnapPoint: (p) => setSnapPoint(p, createChangeEventDetails("none")) }),
    [snapPoints, snapPoint, setSnapPoint],
  );
  return (
    <DrawerContext.Provider value={ctx}>
      <BaseDrawer.Root
        snapPoints={snapPoints}
        {...(snapPoints ? { snapPoint, onSnapPointChange: setSnapPoint } : {})}
        {...props}
      />
    </DrawerContext.Provider>
  );
}

function DrawerTrigger(props: BaseDrawer.Trigger.Props) {
  return <BaseDrawer.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose(props: BaseDrawer.Close.Props) {
  return <BaseDrawer.Close data-slot="drawer-close" {...props} />;
}

function DrawerPortal(props: BaseDrawer.Portal.Props) {
  return <BaseDrawer.Portal data-slot="drawer-portal" {...props} />;
}

function DrawerOverlay({ className, ...props }: BaseDrawer.Backdrop.Props) {
  return (
    <BaseDrawer.Backdrop
      data-slot="drawer-overlay"
      className={cn(
        "fixed inset-0 z-50 min-h-dvh bg-[color-mix(in_oklab,var(--background)_calc(var(--etro-glass-tint)*60%),transparent)] dark:bg-[color-mix(in_oklab,black_calc(var(--etro-glass-tint)*65%),transparent)]",
        // Fades with the drag, so the page comes back as the sheet goes.
        "opacity-[calc(1-var(--drawer-swipe-progress,0))] transition-opacity duration-(--etro-dur-moderate) ease-out",
        "data-swiping:duration-0 data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[calc(var(--drawer-swipe-strength,1)*var(--etro-dur-moderate))]",
        className,
      )}
      {...props}
    />
  );
}

type DrawerContentProps = BaseDrawer.Popup.Props & {
  /** Shows the grab handle on bottom and top sheets. With snap points it is a button that cycles them. */
  showHandle?: boolean;
};

/** Where each kind of drawer waits off screen before it enters and after it leaves. */
const travelClass = cn(
  "data-[swipe-direction=down]:data-starting-style:[transform:translateY(100%)] data-[swipe-direction=down]:data-ending-style:[transform:translateY(100%)]",
  "data-[swipe-direction=up]:data-starting-style:[transform:translateY(-100%)] data-[swipe-direction=up]:data-ending-style:[transform:translateY(-100%)]",
  "data-[swipe-direction=right]:data-starting-style:[transform:translateX(100%)] data-[swipe-direction=right]:data-ending-style:[transform:translateX(100%)]",
  "data-[swipe-direction=left]:data-starting-style:[transform:translateX(-100%)] data-[swipe-direction=left]:data-ending-style:[transform:translateX(-100%)]",
);

function DrawerContent({ className, children, showHandle = true, ...props }: DrawerContentProps) {
  const reduced = useParadigm() === "reduced";
  const host = useWarmHost();
  return (
    <DrawerPortal container={host}>
      <DrawerOverlay />
      <BaseDrawer.Viewport data-slot="drawer-viewport" className="fixed inset-0 z-50">
        <BaseDrawer.Popup
          data-slot="drawer-content"
          className={cn(
            // A drawer floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
            "group/drawer absolute flex flex-col border-transparent bg-popover text-ui text-popover-foreground shadow-modal outline-none will-change-transform dark:border-border hc:border-border",
            // A slab of the same surface past the outer edge, so a rubber-band drag never shows a gap.
            "after:pointer-events-none after:absolute after:bg-inherit after:content-['']",
            // Bottom sheet (the default).
            "data-[swipe-direction=down]:inset-x-0 data-[swipe-direction=down]:bottom-0 data-[swipe-direction=down]:mx-auto data-[swipe-direction=down]:max-h-[calc(100dvh-3rem)] data-[swipe-direction=down]:w-full data-[swipe-direction=down]:max-w-xl data-[swipe-direction=down]:rounded-t-2xl data-[swipe-direction=down]:border-x data-[swipe-direction=down]:border-t",
            "data-[swipe-direction=down]:after:inset-x-0 data-[swipe-direction=down]:after:top-full data-[swipe-direction=down]:after:h-[50dvh]",
            "data-[swipe-direction=down]:[transform:translateY(calc(var(--drawer-snap-point-offset,0px)+var(--drawer-swipe-movement-y,0px)))]",
            // Top sheet.
            "data-[swipe-direction=up]:inset-x-0 data-[swipe-direction=up]:top-0 data-[swipe-direction=up]:mx-auto data-[swipe-direction=up]:max-h-[calc(100dvh-3rem)] data-[swipe-direction=up]:w-full data-[swipe-direction=up]:max-w-xl data-[swipe-direction=up]:rounded-b-2xl data-[swipe-direction=up]:border-x data-[swipe-direction=up]:border-b",
            "data-[swipe-direction=up]:after:inset-x-0 data-[swipe-direction=up]:after:bottom-full data-[swipe-direction=up]:after:h-[50dvh]",
            "data-[swipe-direction=up]:[transform:translateY(var(--drawer-swipe-movement-y,0px))]",
            // Side sheets.
            "data-[swipe-direction=right]:inset-y-0 data-[swipe-direction=right]:right-0 data-[swipe-direction=right]:w-[min(24rem,calc(100vw-3rem))] data-[swipe-direction=right]:rounded-l-2xl data-[swipe-direction=right]:border-l",
            "data-[swipe-direction=right]:after:inset-y-0 data-[swipe-direction=right]:after:left-full data-[swipe-direction=right]:after:w-[50vw]",
            "data-[swipe-direction=right]:[transform:translateX(var(--drawer-swipe-movement-x,0px))]",
            "data-[swipe-direction=left]:inset-y-0 data-[swipe-direction=left]:left-0 data-[swipe-direction=left]:w-[min(24rem,calc(100vw-3rem))] data-[swipe-direction=left]:rounded-r-2xl data-[swipe-direction=left]:border-r",
            "data-[swipe-direction=left]:after:inset-y-0 data-[swipe-direction=left]:after:right-full data-[swipe-direction=left]:after:w-[50vw]",
            "data-[swipe-direction=left]:[transform:translateX(var(--drawer-swipe-movement-x,0px))]",
            // Presents on the present spring. A release keeps its speed: Base UI shortens the exit for a fast fling.
            // The swipe drives one transform, so the drawer keeps its own travel instead of the present move's translate.
            "[transition:transform_var(--etro-dur-present)_var(--etro-spring-present),opacity_var(--etro-dur-fast)_cubic-bezier(0.2,0,0,1),scale_var(--etro-dur-base)_cubic-bezier(0.2,0,0,1)]",
            "data-ending-style:[transition:transform_calc(var(--drawer-swipe-strength,1)*var(--etro-dur-present)*0.8)_cubic-bezier(0.2,0,0,1),opacity_var(--etro-dur-fast)_cubic-bezier(0.3,0,0.8,0.15)]",
            "data-swiping:select-none data-swiping:[transition-duration:0ms]",
            // Reduced motion: no travel. The sheet fades in place in 120ms, or out from wherever the drag left it.
            reduced ? "data-starting-style:opacity-0 data-ending-style:opacity-0" : travelClass,
            // A drawer opened on top makes this one recede.
            "origin-top data-nested-drawer-open:scale-[calc(1-0.04*var(--nested-drawers))] data-nested-drawer-open:opacity-90",
            // How much of a bottom sheet lies below the screen at its snap point. Base UI's offset does not inherit,
            // so it is passed down to the body under a name that does.
            "data-[swipe-direction=down]:[--drawer-below:var(--drawer-snap-point-offset,0px)]",
            className,
          )}
          {...props}
        >
          {showHandle ? <DrawerHandle /> : null}
          <BaseDrawer.Content
            data-slot="drawer-body"
            // Tab and scrollIntoView stop short of the part below the screen.
            className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-pb-(--drawer-below)"
          >
            {children}
            {/* At a snap point the sheet's lower part lies below the screen, with the page behind it locked. This
                reach lets the body scroll that much further, so its last rows can be brought up into view. It takes
                no room in the layout, so the sheet's height, from which Base UI places the snap points, stays put. */}
            <div aria-hidden="true" data-slot="drawer-reach" className="relative shrink-0">
              <div className="absolute inset-x-0 top-0 h-(--drawer-below)" />
            </div>
          </BaseDrawer.Content>
        </BaseDrawer.Popup>
      </BaseDrawer.Viewport>
    </DrawerPortal>
  );
}

/**
 * The grab handle. Dragging it moves the sheet. With snap points, a tap moves to the next height
 * and a real button inside gives the keyboard the same control, so resizing never needs a drag
 * (WCAG 2.5.7). The button ignores the pointer, because Base UI never starts a swipe on a button.
 */
function DrawerHandle({ className }: { className?: string }) {
  const t = useEtroMessages(i18n);
  const ctx = React.useContext(DrawerContext);
  const points = ctx?.snapPoints;
  const bar = (
    <span className="block h-1 w-8 rounded-full bg-input transition-colors duration-(--etro-dur-fast) group-hover/handle:bg-border-strong" />
  );
  const wrapper = cn(
    "group/handle flex shrink-0 cursor-grab justify-center pt-2 pb-1 active:cursor-grabbing",
    "group-data-[swipe-direction=left]/drawer:hidden group-data-[swipe-direction=right]/drawer:hidden group-data-[swipe-direction=up]/drawer:order-last",
    className,
  );
  if (!ctx || !points || points.length < 2) {
    return (
      <div data-slot="drawer-handle" aria-hidden="true" className={wrapper}>
        <span className="flex h-6 w-16 items-center justify-center">{bar}</span>
      </div>
    );
  }
  const last = points[points.length - 1];
  const expanded = ctx.snapPoint === last;
  const cycle = () => ctx.setSnapPoint(nextSnapPoint(points, ctx.snapPoint));
  return (
    <div
      data-slot="drawer-handle"
      className={wrapper}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const start = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId };
        // Base UI captures the pointer for the swipe, so the release is read from the document.
        const onUp = (up: PointerEvent) => {
          if (up.pointerId !== start.id) return;
          document.removeEventListener("pointerup", onUp, true);
          // A tap cycles the snap points. The release that ends a drag does not.
          if (Math.hypot(up.clientX - start.x, up.clientY - start.y) <= 6 && up.timeStamp - start.t < 500) cycle();
        };
        document.addEventListener("pointerup", onUp, true);
      }}
    >
      <button
        type="button"
        aria-label={expanded ? t("Collapse sheet") : t("Expand sheet")}
        onClick={(e) => {
          // Pointer taps land on the wrapper; this handles Enter and Space.
          if (e.detail !== 0) return;
          e.stopPropagation();
          cycle();
        }}
        className="pointer-events-none flex h-6 w-16 items-center justify-center rounded-full outline-none focus-visible:focus-ring"
      >
        {bar}
      </button>
    </div>
  );
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-header"
      className={cn("flex flex-col gap-2 px-6 pt-3 pb-4 text-center sm:text-left", className)}
      {...props}
    />
  );
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-footer"
      className={cn("mt-auto flex flex-col gap-2 px-6 pt-2 pb-[calc(1.5rem+env(safe-area-inset-bottom))]", className)}
      {...props}
    />
  );
}

function DrawerTitle({ className, ...props }: BaseDrawer.Title.Props) {
  return (
    <BaseDrawer.Title
      data-slot="drawer-title"
      className={cn("text-display text-2xl text-balance", className)}
      {...props}
    />
  );
}

function DrawerDescription({ className, ...props }: BaseDrawer.Description.Props) {
  return (
    <BaseDrawer.Description
      data-slot="drawer-description"
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

/**
 * The drawer the idle warm-up opens once per page, out of sight and inert, so the first real open runs on compiled
 * code and styles. It is non-modal, so it never locks the page's scroll or hides the page from assistive tech.
 */
function DrawerTwin() {
  const t = useEtroMessages(i18n);
  return (
    <Drawer open modal={false}>
      <DrawerContent initialFocus={false} finalFocus={false}>
        <DrawerHeader>
          <DrawerTitle>{t("Release notes")}</DrawerTitle>
          <DrawerDescription>{t("What changed in this version.")}</DrawerDescription>
        </DrawerHeader>
      </DrawerContent>
    </Drawer>
  );
}

export {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHandle,
  DrawerHeader,
  DrawerOverlay,
  DrawerPortal,
  DrawerTitle,
  DrawerTrigger,
};
