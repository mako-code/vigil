"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useWarmPortal, type WarmPortal } from "@/etro/lib/warm-portal";

/** True inside a TooltipProvider, so a lone Tooltip knows whether it needs its own delay group. */
const GroupContext = React.createContext(false);

type TooltipProviderProps = BaseTooltip.Provider.Props;

/**
 * A delay group. Once one tooltip in the group has opened, the next one opens with no delay
 * if the pointer reaches it within `timeout` ms. Wrap toolbars and icon rows in one provider.
 */
function TooltipProvider({ delay = 420, closeDelay = 0, timeout = 400, ...props }: TooltipProviderProps) {
  return (
    <GroupContext.Provider value={true}>
      <BaseTooltip.Provider delay={delay} closeDelay={closeDelay} timeout={timeout} {...props} />
    </GroupContext.Provider>
  );
}

/** The root's idle warm-up, for its content. */
const WarmContext = React.createContext<WarmPortal | null>(null);

/** A tooltip. Outside a TooltipProvider it makes its own group, so it works on its own too. */
function Tooltip(props: BaseTooltip.Root.Props) {
  const grouped = React.useContext(GroupContext);
  const warm = useWarmPortal("tooltip");
  // Base UI keeps the popup hoverable by default (WCAG 1.4.13); Etro never turns that off.
  const root = (
    <WarmContext.Provider value={warm}>
      <BaseTooltip.Root {...props} disableHoverablePopup={false} />
    </WarmContext.Provider>
  );
  return grouped ? root : <TooltipProvider>{root}</TooltipProvider>;
}

function TooltipTrigger(props: BaseTooltip.Trigger.Props) {
  return <BaseTooltip.Trigger data-slot="tooltip-trigger" {...props} />;
}

type TooltipContentProps = BaseTooltip.Popup.Props &
  Pick<BaseTooltip.Positioner.Props, "side" | "align" | "sideOffset" | "alignOffset" | "collisionPadding">;

function TooltipContent({
  className,
  children,
  side = "top",
  align = "center",
  sideOffset = 6,
  alignOffset,
  collisionPadding = 8,
  ref,
  ...props
}: TooltipContentProps) {
  const warm = React.useContext(WarmContext);
  return (
    <BaseTooltip.Portal keepMounted={warm?.keepMounted}>
      <BaseTooltip.Positioner
        className="z-50"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
      >
        <BaseTooltip.Popup
          data-slot="tooltip-content"
          className={cn(
            "relative max-w-64 rounded-md bg-foreground px-2 py-1 text-meta font-medium text-balance text-background shadow-float",
            // A small ink label: it unfolds a step off its control on the unfold spring and folds back in 120ms.
            "etro-unfold",
            // A second tooltip in the group swaps in with no entrance; a dismissed one still folds from where it is.
            "data-[instant=delay]:transition-none",
            className,
          )}
          {...props}
          ref={mergeRefs<HTMLDivElement>(warm?.popupRef, ref)}
        >
          {children}
        </BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
