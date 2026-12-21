"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@/etro/lib/utils";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";

export type CardProps = useRender.ComponentProps<"div"> & {
  /**
   * The whole card is one target, such as a card rendered as a link. Pointed at, its edge shifts toward lavender
   * and a hairline follows the pointer round its rim; a press snaps it to 99% toward the contact and springs back;
   * focus on it, or on the link inside it, draws the ring round the whole card. Leave it off for cards that only
   * hold content, so they never suggest a click.
   */
  interactive?: boolean;
};

/** A card in Kinetic hairline. At rest it is a line, white on pearl, and no shadow. */
function Card({ className, interactive = false, render, children, ref, ...props }: CardProps) {
  const surface = useSurface<HTMLElement>({ trace: interactive, strike: interactive });
  return useRender({
    defaultTagName: "div",
    render,
    ref: [ref as React.Ref<HTMLElement>, surface],
    props: {
      "data-slot": "card",
      "data-interactive": interactive || undefined,
      "data-ring-within": interactive ? "" : undefined,
      className: cn(
        // A card rests on the page: a line, white on pearl, and no shadow.
        "group/card relative isolate flex flex-col gap-4 rounded-xl border border-border bg-card py-5 text-ui text-card-foreground",
        interactive && [
          "etro-host etro-press cursor-pointer outline-none [--etro-bw:1px] [--etro-press-scale:var(--etro-press-card)] [--etro-r:10px] [--etro-rim-size:180px]",
          "data-hover:border-mark-edge",
        ],
        className,
      ),
      children: (
        <>
          {interactive ? <Trace /> : null}
          {children}
        </>
      ),
      ...props,
    },
  });
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-x-4 gap-y-0.5 px-5 has-data-[slot=card-action]:grid-cols-[1fr_auto]",
        // A divider under the header stops at the text margin.
        "[.border-b]:mx-5 [.border-b]:px-0 [.border-b]:pb-4",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-title" className={cn("text-title", className)} {...props} />;
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-description" className={cn("text-ui text-muted-foreground", className)} {...props} />;
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("px-5", className)} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  // A divider over the footer stops at the text margin.
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center px-5 [.border-t]:mx-5 [.border-t]:px-0 [.border-t]:pt-4", className)}
      {...props}
    />
  );
}

export { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle };
