"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Gate } from "@/etro/lib/gate";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";

/** The address the credit links to. */
export const ETRO_URL = "https://etro.mako-code.dev";

const creditVariants = cva(
  [
    "group/credit relative isolate inline-flex shrink-0 cursor-pointer whitespace-nowrap text-muted-foreground select-none",
    "outline-none not-data-ring:focus-visible:focus-ring",
    // Strike: a press lands where it touched and springs back.
    "etro-press",
  ],
  {
    variants: {
      variant: {
        // A line of small words for the foot of a page: no edge, no ground. It inks in under the pointer. Its box
        // reaches 4px past its line above and below, so the target is 24px tall and the row keeps its rhythm.
        footer: "-my-1 items-baseline rounded-sm py-1 hover:text-foreground [--etro-press-scale:0.97]",
        // A resting surface: a line and no shadow. The edge shifts toward lavender under the pointer.
        pill: "items-center rounded-full border border-border bg-card [--etro-bw:1px] [--gate-sky:var(--card)] hover:border-mark-edge data-press:border-mark",
        // Words and the mark alone at a control's height, for a row of controls.
        plain: "items-center rounded-sm",
      },
      size: {
        sm: "h-6 gap-1.5 text-meta [--etro-r:12px]",
        default: "h-7 gap-2 text-ui [--etro-r:14px]",
        lg: "h-8 gap-2 text-ui [--etro-r:16px]",
      },
      mark: { true: "", false: "" },
    },
    compoundVariants: [
      // The footer line sits in a row of text: its height is its line, its words the meta size, or the ui size at lg.
      { variant: "footer", size: "sm", className: "h-auto gap-1 text-meta" },
      { variant: "footer", size: "default", className: "h-auto gap-1 text-meta" },
      { variant: "footer", size: "lg", className: "h-auto gap-1.5 text-ui" },
      // The mark sits concentric in the pill: as far from the start as from the top and bottom.
      { variant: "pill", size: "sm", className: "ps-1 pe-3" },
      { variant: "pill", size: "default", className: "ps-1.5 pe-3" },
      { variant: "pill", size: "lg", className: "ps-1.5 pe-4" },
      // Without the mark the words sit in the middle of the pill.
      { variant: "pill", mark: false, size: "sm", className: "px-3" },
      { variant: "pill", mark: false, size: "default", className: "px-3" },
      { variant: "pill", mark: false, size: "lg", className: "px-4" },
    ],
    defaultVariants: { variant: "pill", size: "default", mark: true },
  },
);

/** The mark is set on whole, even pixels: 16 beside small words, 20 beside the large ones. */
const MARK = { sm: "size-4", default: "size-4", lg: "size-5" } as const;
/** In the footer line the mark is the words' own size: 12px beside the meta size, 14px beside the ui size. */
const FOOTER_MARK = { sm: "size-3", default: "size-3", lg: "size-3.5" } as const;

export type BuiltWithEtroProps = Omit<React.ComponentProps<"a">, "href" | "children"> & VariantProps<typeof creditVariants>;

/**
 * The "Built with Etro" credit: Etro's Gate and the words, linking to Etro's site. The footer form is a quiet line of
 * small muted words for the foot of a page, beside its copyright line; it inks in under the pointer and has no edge.
 * The pill has a hairline edge, for an about screen or a credits page: pointed at, a 1px lavender hairline follows the
 * pointer along its edge. A press lands where it touched. The mark stays still, as the logo does.
 */
function BuiltWithEtro({ variant, size, mark, className, ref, ...props }: BuiltWithEtroProps) {
  const footer = variant === "footer";
  const surface = useSurface<HTMLAnchorElement>({ keys: ["Enter"], trace: !footer });
  const s = size ?? "default";
  const v = variant ?? "pill";
  return (
    <a
      data-slot="built-with-etro"
      data-variant={v}
      // The footer line draws the theme's plain focus ring; the pill and the plain credit draw Trace's.
      data-ring={footer ? undefined : ""}
      className={cn(creditVariants({ variant, size, mark }), !footer && "etro-host", className)}
      {...props}
      // After the spread: the credit always links to Etro's site.
      href={ETRO_URL}
      ref={mergeRefs(surface, ref)}
    >
      {footer ? null : <Trace rim={v !== "plain"} />}
      {mark === false ? null : <Gate level={1} className={footer ? cn(FOOTER_MARK[s], "self-center") : cn(MARK[s], "text-foreground")} />}
      <span>
        Built with <span className={footer ? "font-medium" : "font-medium text-foreground"}>Etro</span>
      </span>
    </a>
  );
}

export type BuiltWithEtroFooterProps = Omit<React.ComponentProps<"footer">, "children"> & {
  /** Your own words for the other side of the bar, such as the copyright line and a few links. */
  children?: React.ReactNode;
  /** Where the credit sits: at the end, with your words at the start, or in the centre after them. */
  align?: "end" | "center";
  /** Draws Etro's Gate before the words. */
  mark?: boolean;
};

/**
 * A footer bar for an app that has none: a hairline across the top, your words at the start and the credit's footer
 * line at the end, or both in the centre. On a narrow screen the credit wraps under your words.
 */
function BuiltWithEtroFooter({ align = "end", mark = true, className, children, ...props }: BuiltWithEtroFooterProps) {
  const own = children !== undefined && children !== null && children !== false;
  return (
    <footer
      data-slot="built-with-etro-footer"
      data-align={align}
      className={cn(
        "flex w-full flex-wrap items-baseline gap-x-6 gap-y-2 border-t border-border px-4 py-4 text-meta text-muted-foreground",
        align === "center" ? "justify-center text-center" : own ? "justify-between" : "justify-end",
        className,
      )}
      {...props}
    >
      {own ? (
        <div data-slot="built-with-etro-footer-text" className={cn("flex min-w-0 flex-wrap items-baseline gap-x-6 gap-y-2", align === "center" && "justify-center")}>
          {children}
        </div>
      ) : null}
      <BuiltWithEtro variant="footer" mark={mark} />
    </footer>
  );
}

export { BuiltWithEtro, BuiltWithEtroFooter, creditVariants };
