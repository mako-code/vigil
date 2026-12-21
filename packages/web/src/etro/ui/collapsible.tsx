"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { chevron } from "@/etro/ui/icons-navigation";
import type { IconElement } from "@/etro/ui/icon";
import { MorphIcon, type MorphIconProps } from "@/etro/ui/morph-icon";

function Collapsible(props: BaseCollapsible.Root.Props) {
  return <BaseCollapsible.Root data-slot="collapsible" {...props} />;
}

function CollapsibleTrigger({ className, ...props }: BaseCollapsible.Trigger.Props) {
  return <BaseCollapsible.Trigger data-slot="collapsible-trigger" className={cn("group/collapsible-trigger", className)} {...props} />;
}

/** Follows the open state of the nearest Collapsible, which Base UI keeps on its trigger. */
function useOpenOf(ref: React.RefObject<IconElement | null>) {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const trigger = ref.current?.closest("[data-slot=collapsible-trigger]");
    if (!trigger) return;
    const read = () => setOpen(trigger.hasAttribute("data-panel-open"));
    read();
    const observer = new MutationObserver(read);
    observer.observe(trigger, { attributes: true, attributeFilter: ["data-panel-open"] });
    return () => observer.disconnect();
  }, [ref]);
  return open;
}

export type CollapsibleIconProps = Omit<MorphIconProps<"down" | "up">, "forms" | "state"> & {
  /** Overrides the state read from the trigger. */
  open?: boolean;
};

/**
 * Etro's chevron, which turns the short way between down and up as the panel opens and closes; from the keyboard,
 * or under reduced motion, it lands at once. Place it inside CollapsibleTrigger.
 */
function CollapsibleIcon({ className, open: openProp, size = 16, ref: outerRef, ...props }: CollapsibleIconProps) {
  const ref = React.useRef<IconElement>(null);
  const read = useOpenOf(ref);
  const open = openProp ?? read;
  return (
    <MorphIcon
      ref={mergeRefs(ref, outerRef)}
      forms={chevron}
      state={open ? "up" : "down"}
      size={size}
      data-slot="collapsible-icon"
      className={cn("shrink-0 text-muted-foreground", className)}
      {...props}
    />
  );
}

/**
 * Grows to Base UI's measured --collapsible-panel-height on the settle spring, so the content below moves instead of
 * jumping. The content inside fades up a few pixels as the panel opens.
 */
function CollapsibleContent({ className, children, ...props }: BaseCollapsible.Panel.Props) {
  return (
    <BaseCollapsible.Panel
      data-slot="collapsible-content"
      className={cn(
        "group/collapsible-content h-(--collapsible-panel-height) overflow-hidden [&[hidden]:not([hidden='until-found'])]:hidden",
        "transition-[height] duration-(--etro-dur-settle) ease-settle",
        "data-starting-style:h-0 data-ending-style:h-0",
        "data-ending-style:duration-(--etro-dur-base) data-ending-style:ease-[cubic-bezier(0.3,0,0.8,0.15)]",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "transition-[opacity,translate] duration-(--etro-dur-moderate) ease-out",
          "group-data-starting-style/collapsible-content:translate-y-(--etro-travel-sm) group-data-starting-style/collapsible-content:opacity-0",
          "group-data-ending-style/collapsible-content:opacity-0 group-data-ending-style/collapsible-content:duration-(--etro-dur-fast)",
        )}
      >
        {children}
      </div>
    </BaseCollapsible.Panel>
  );
}

export { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger };
