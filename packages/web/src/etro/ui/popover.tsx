"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { useOriginRect, type OriginRect } from "@/etro/hooks/use-origin-rect";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useWarmHost, useWarmPortal, type WarmPortal } from "@/etro/lib/warm-portal";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** popover's words in German, keyed by the English it writes. */
const i18n = defineMessages("popover", {
  de: {
    "Share": "Anteil",
    "Anyone with the link can view.": "Alle mit dem Link können es ansehen.",
  },
});

type Side = NonNullable<BasePopover.Positioner.Props["side"]>;

type PopoverContextValue = Pick<OriginRect, "capture" | "surfaceRef"> & {
  /** The side the popover opens on, learned from its content, so a press can point the arrow there first. */
  side: Side;
  setSide: (side: Side) => void;
  /** Mounts the content hidden once while the page is idle, so the first open runs on warm code. */
  warm: WarmPortal;
};

const PopoverContext = React.createContext<PopoverContextValue | null>(null);

function Popover(props: BasePopover.Root.Props) {
  const { capture, surfaceRef } = useOriginRect();
  const [side, setSide] = React.useState<Side>("bottom");
  const warm = useWarmPortal("popover", PopoverTwin);
  const ctx = React.useMemo(() => ({ capture, surfaceRef, side, setSide, warm }), [capture, surfaceRef, side, warm]);
  return (
    <PopoverContext.Provider value={ctx}>
      <BasePopover.Root {...props} />
    </PopoverContext.Provider>
  );
}

/**
 * The press arrow: on pointerdown a small tail grows out of the trigger's edge on the side the popover will
 * open, and the surface forms at its tip on release. Slide off before releasing and it draws back in. It hides
 * once the popup is open, where the popup's own arrow takes its place.
 */
const pressArrow: Record<string, string> = {
  bottom:
    "after:top-full after:left-1/2 after:h-1.5 after:w-3 after:-translate-x-1/2 after:origin-top after:scale-y-0 after:[clip-path:polygon(50%_0,100%_100%,0_100%)] active:hover:after:scale-y-100",
  top: "after:bottom-full after:left-1/2 after:h-1.5 after:w-3 after:-translate-x-1/2 after:origin-bottom after:scale-y-0 after:[clip-path:polygon(0_0,100%_0,50%_100%)] active:hover:after:scale-y-100",
  left: "after:top-1/2 after:right-full after:h-3 after:w-1.5 after:-translate-y-1/2 after:origin-right after:scale-x-0 after:[clip-path:polygon(0_0,100%_50%,0_100%)] active:hover:after:scale-x-100",
  right:
    "after:top-1/2 after:left-full after:h-3 after:w-1.5 after:-translate-y-1/2 after:origin-left after:scale-x-0 after:[clip-path:polygon(100%_0,100%_100%,0_50%)] active:hover:after:scale-x-100",
};

function PopoverTrigger({ className, onClick, ...props }: BasePopover.Trigger.Props) {
  const ctx = React.useContext(PopoverContext);
  const side = ctx?.side === "inline-start" ? "left" : ctx?.side === "inline-end" ? "right" : (ctx?.side ?? "bottom");
  return (
    <BasePopover.Trigger
      data-slot="popover-trigger"
      onClick={(event) => {
        ctx?.capture(event.currentTarget);
        onClick?.(event);
      }}
      className={(state) =>
        cn(
          "after:pointer-events-none after:absolute after:bg-border-strong after:transition-[scale] after:duration-(--etro-dur-press) after:ease-press reduced:after:transition-none",
          pressArrow[side],
          "data-popup-open:after:hidden",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  );
}

function PopoverClose(props: BasePopover.Close.Props) {
  return <BasePopover.Close data-slot="popover-close" {...props} />;
}

type PopoverContentProps = BasePopover.Popup.Props &
  Pick<
    BasePopover.Positioner.Props,
    "side" | "align" | "sideOffset" | "alignOffset" | "collisionPadding" | "anchor"
  > & {
    /** Renders an arrow that points at the trigger. */
    arrow?: boolean;
  };

function PopoverContent({
  className,
  children,
  side = "bottom",
  align = "center",
  sideOffset = 8,
  alignOffset,
  collisionPadding = 8,
  anchor,
  arrow = false,
  ref,
  ...props
}: PopoverContentProps) {
  const ctx = React.useContext(PopoverContext);
  const host = useWarmHost();
  const setSide = ctx?.setSide;
  React.useLayoutEffect(() => setSide?.(side), [setSide, side]);
  // Base UI positions the popup just after it mounts, so the opener's point is measured on the next frame: still
  // before the first paint, and before the entrance starts.
  const attach = ctx?.surfaceRef;
  const surfaceRef = React.useCallback(
    (popup: HTMLDivElement | null) => {
      if (!popup || !attach) return;
      let release: unknown;
      const frame = requestAnimationFrame(() => {
        release = attach(popup);
      });
      return () => {
        cancelAnimationFrame(frame);
        if (typeof release === "function") release();
      };
    },
    [attach],
  );
  return (
    <BasePopover.Portal keepMounted={ctx?.warm.keepMounted} container={host}>
      <BasePopover.Positioner
        className="z-50 outline-none"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        anchor={anchor}
      >
        <BasePopover.Popup
          data-slot="popover-content"
          className={cn(
            // A popover floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
            "relative w-72 max-w-(--available-width) rounded-xl border border-transparent bg-popover p-4 text-ui text-popover-foreground shadow-float outline-none dark:border-border hc:border-border",
            // Unfolds out of the opener on the unfold spring and folds back to it, accelerating, in 120ms. use-origin-rect
            // puts the transform origin on the opener's point, read live again at close. What it holds arrives a beat
            // behind, in reading order.
            "etro-unfold etro-cascade [--transform-origin:50%_50%]",
            className,
          )}
          {...props}
          ref={mergeRefs<HTMLDivElement>(surfaceRef, ctx?.warm.popupRef, ref)}
        >
          {arrow ? <PopoverArrow /> : null}
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}

function PopoverArrow({ className, ...props }: BasePopover.Arrow.Props) {
  return (
    <BasePopover.Arrow
      data-slot="popover-arrow"
      className={cn(
        "size-3 rotate-45 border-transparent bg-popover dark:border-border hc:border-border",
        "data-[side=bottom]:-top-1.5 data-[side=bottom]:border-t data-[side=bottom]:border-l",
        "data-[side=top]:-bottom-1.5 data-[side=top]:border-r data-[side=top]:border-b",
        "data-[side=left]:-right-1.5 data-[side=left]:border-t data-[side=left]:border-r",
        "data-[side=right]:-left-1.5 data-[side=right]:border-b data-[side=right]:border-l",
        className,
      )}
      {...props}
    />
  );
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="popover-header" className={cn("mb-3 flex flex-col gap-1", className)} {...props} />;
}

function PopoverTitle({ className, ...props }: BasePopover.Title.Props) {
  return (
    <BasePopover.Title
      data-slot="popover-title"
      className={cn("text-title", className)}
      {...props}
    />
  );
}

function PopoverDescription({ className, ...props }: BasePopover.Description.Props) {
  return (
    <BasePopover.Description
      data-slot="popover-description"
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

/**
 * The popover the idle warm-up opens once per page, out of sight and inert, so the first real open runs on compiled
 * code and styles. It is never shown, focused or announced.
 */
function PopoverTwin() {
  const t = useEtroMessages(i18n);
  return (
    <Popover open modal={false}>
      <PopoverTrigger>{t("Share")}</PopoverTrigger>
      <PopoverContent arrow initialFocus={false} finalFocus={false}>
        <PopoverHeader>
          <PopoverTitle>{t("Share")}</PopoverTitle>
          <PopoverDescription>{t("Anyone with the link can view.")}</PopoverDescription>
        </PopoverHeader>
      </PopoverContent>
    </Popover>
  );
}

export {
  Popover,
  PopoverArrow,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
