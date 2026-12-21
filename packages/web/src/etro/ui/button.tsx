"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Button as BaseButton } from "@base-ui/react/button";
import { animate } from "motion/react";
import { cva, type VariantProps } from "class-variance-authority";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { springFor, useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { Spinner } from "@/etro/ui/roll";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** button's words in German, keyed by the English it writes. */
const i18n = defineMessages("button", {
  de: {
    "Loading": "Wird geladen",
  },
});

const buttonVariants = cva(
  [
    "group/button group/icon relative isolate inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-ui font-medium whitespace-nowrap select-none [--etro-r:6px]",
    // A button drawn by the component traces its own ring; anything else styled as a button keeps the outline.
    "outline-none not-data-ring:focus-visible:focus-ring",
    // Strike: a press snaps down toward the contact and springs back, passing rest once. Colour fades in 150ms.
    "etro-press",
    "data-disabled:cursor-not-allowed data-disabled:opacity-50 data-[loading]:cursor-progress data-[loading]:opacity-100 data-[working]:cursor-progress",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        // Ink fills the one action in a view. Pointed at, the ink takes a little lavender; pressed, a little more.
        default:
          "bg-primary text-primary-foreground hover:bg-[color-mix(in_oklab,var(--primary),var(--mark)_14%)] data-press:bg-[color-mix(in_oklab,var(--primary),var(--mark)_22%)] [--etro-rim-color:color-mix(in_oklab,var(--mark)_60%,var(--primary-foreground))]",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklab,var(--secondary),var(--foreground)_6%)] data-press:bg-[color-mix(in_oklab,var(--secondary),var(--mark)_14%)]",
        // On the page: a line, and no shadow. The edge shifts toward lavender under the pointer and takes it on a press.
        outline:
          "border border-input bg-card text-foreground [--etro-bw:1px] hover:border-mark-edge data-popup-open:border-mark-edge data-press:border-mark data-press:bg-[color-mix(in_oklab,var(--card),var(--mark)_8%)]",
        ghost: "text-foreground hover:bg-accent data-popup-open:bg-accent data-press:bg-mark-wash",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-[color-mix(in_oklab,var(--destructive),var(--foreground)_10%)] data-press:bg-[color-mix(in_oklab,var(--destructive),var(--foreground)_16%)] [--etro-rim-color:color-mix(in_oklab,var(--destructive-foreground)_60%,var(--destructive))]",
        // A link keeps its size's height, so it lines up with the buttons beside it and stays a 24px target.
        link: "text-mark underline-offset-4 hover:underline",
      },
      size: {
        xs: "h-6 gap-1 px-2 text-meta [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-7 px-3 [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-8 px-3",
        lg: "h-9 px-4",
        icon: "size-8",
        "icon-sm": "size-7 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-9",
      },
    },
    compoundVariants: [{ variant: "link", className: "px-0" }],
    defaultVariants: { variant: "default", size: "default" },
  },
);

export type ButtonProps = BaseButton.Props &
  VariantProps<typeof buttonVariants> & {
    /** Shows a spinner in place of the label while a teal line laps the edge. The button keeps its width and stays focusable. */
    loading?: boolean;
    /** Announced by screen readers while loading. */
    loadingLabel?: string;
    /** Work is running and the label says so itself: the teal line laps the edge, and the label stays. */
    working?: boolean;
    /** The outcome of the work just finished: a line closes round the edge, green when done, red when it failed, then lets go. */
    seal?: "done" | "failed" | null;
    /** Springs the width to the label on the morph spring whenever the label changes size. */
    morph?: boolean;
    /** The part this button is, such as a trigger's own slot. Kept as given; "button" when none is passed. */
    "data-slot"?: string;
  };

/**
 * A button in Kinetic hairline. Pointed at, its tone or edge shifts toward lavender and a 1px hairline follows the
 * pointer along its edge; a press snaps it down toward the contact and lets it spring back; focus draws a ring round
 * it from the top both ways. Work laps a teal line round the edge, and the outcome closes a line round it.
 */
function Button({
  className,
  variant,
  size,
  loading = false,
  loadingLabel: loadingLabelProp,
  working = false,
  seal,
  morph = false,
  disabled,
  children,
  ref,
  ...props
}: ButtonProps) {
  const t = useEtroMessages(i18n);
  const loadingLabel = loadingLabelProp === undefined ? t("Loading") : loadingLabelProp;
  const surface = useSurface<HTMLElement>({ keys: [" ", "Enter"] });
  const face = React.useRef<HTMLSpanElement>(null);
  const host = React.useRef<HTMLElement>(null);
  useWidthMorph(morph ? face : null, host);
  const busy = loading || working;
  return (
    <BaseButton
      data-loading={loading || undefined}
      data-working={working || undefined}
      data-seal={seal ?? undefined}
      data-ring=""
      aria-busy={busy || undefined}
      disabled={disabled || loading}
      focusableWhenDisabled={loading || props.focusableWhenDisabled}
      className={cn(buttonVariants({ variant, size }), "etro-host", className)}
      {...props}
      ref={mergeRefs(surface, host, ref) as React.Ref<HTMLButtonElement>}
      // A passed slot is kept, whether given here or by the part that renders the button, such as a trigger.
      data-slot={props["data-slot"] ?? "button"}
      data-variant={variant ?? "default"}
      data-size={size ?? "default"}
    >
      <Trace rim={variant !== "link"} />
      {busy ? <span aria-hidden="true" data-slot="button-lap" className="etro-lap" /> : null}
      <span aria-hidden="true" className="etro-seal" />
      <span
        ref={face}
        // The label is a row that fills the button. It takes the button's own gap and justify-content, whatever size
        // or className set them, so a wide button can push its last child to the end with flex-1 on the first.
        // Loading rolls it up and away as the spinner rolls in from below.
        style={{ gap: "inherit", justifyContent: "inherit", ...(morph ? { flex: "none" } : null) }}
        className="inline-flex min-w-0 grow items-center [transition:opacity_var(--etro-dur-fade)_ease-out,translate_var(--etro-dur-roll)_var(--etro-spring-roll)] group-data-[loading]/button:-translate-y-[calc(70%*var(--etro-reach))] group-data-[loading]/button:opacity-0"
      >
        {children}
      </span>
      {/* The spinner waits below the face, clipped to the button, so nothing it holds ever spills past the button. */}
      <span aria-hidden={!loading} className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
        <span className="grid size-full translate-y-[calc(70%*var(--etro-reach))] place-items-center opacity-0 [transition:opacity_var(--etro-dur-fade)_ease-out,translate_var(--etro-dur-roll)_var(--etro-spring-roll)] group-data-[loading]/button:translate-y-0 group-data-[loading]/button:opacity-100">
          <Spinner spinning={loading} />
        </span>
        {loading ? <span className="sr-only">{loadingLabel}</span> : null}
      </span>
    </BaseButton>
  );
}

/** Springs a host's width to its face's natural width on the morph spring, from wherever it is. */
function useWidthMorph(face: React.RefObject<HTMLElement | null> | null, host: React.RefObject<HTMLElement | null>) {
  const paradigm = useParadigm();
  React.useLayoutEffect(() => {
    const f = face?.current;
    const h = host.current;
    if (!f || !h || typeof ResizeObserver === "undefined") return;
    let first = true;
    let run: ReturnType<typeof animate> | null = null;
    const measure = () => {
      const cs = getComputedStyle(h);
      const chrome = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
      const target = Math.ceil(f.scrollWidth + chrome);
      run?.stop();
      if (first || paradigm === "reduced") {
        first = false;
        h.style.width = `${target}px`;
        return;
      }
      run = animate(h, { width: target }, springFor(paradigm, "morph"));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(f);
    return () => {
      observer.disconnect();
      run?.stop();
      h.style.width = "";
    };
  }, [face, host, paradigm]);
}

export { Button, buttonVariants };
