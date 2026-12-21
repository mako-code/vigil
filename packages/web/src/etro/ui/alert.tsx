"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/etro/lib/utils";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** alert's words in German, keyed by the English it writes. */
const i18n = defineMessages("alert", {
  de: {
    "Note": "Notiz",
    "Info": "Info",
    "Success": "Erfolg",
    "Warning": "Warnung",
    "Error": "Fehler",
  },
});

const CIRCLE = <circle cx="12" cy="12" r="10" />;

/**
 * Each status glyph in two parts, on lucide's grid: the outline, and the mark inside it (the check, the cross, the
 * stroke of the exclamation). The mark lands a beat after the alert does.
 */
const GLYPHS: Record<AlertVariant, { outline: React.ReactNode; mark: React.ReactNode }> = {
  default: {
    outline: <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />,
    mark: (
      <>
        <path d="M7 7h8" />
        <path d="M7 11h10" />
        <path d="M7 15h6" />
      </>
    ),
  },
  info: {
    outline: CIRCLE,
    mark: (
      <>
        <path d="M12 16v-4" />
        <path d="M12 8h.01" />
      </>
    ),
  },
  success: { outline: CIRCLE, mark: <path d="m16 9-5.5 5.5L8 12" /> },
  warning: {
    outline: <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />,
    mark: (
      <>
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </>
    ),
  },
  destructive: {
    outline: CIRCLE,
    mark: (
      <>
        <path d="m15 9-6 6" />
        <path d="m9 9 6 6" />
      </>
    ),
  },
};

/**
 * The status icon. When the alert appears its inner mark drops a few units into the outline and settles on the
 * press spring, a beat (180ms) after the surface has faded in: one small motion that pulls the eye once, then
 * holds still. Under reduced motion the icon is shown whole.
 */
function StatusIcon({ variant }: { variant: AlertVariant }) {
  const glyph = GLYPHS[variant];
  return (
    <svg
      data-slot="alert-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="lucide"
    >
      {glyph.outline}
      <g
        data-slot="alert-icon-mark"
        className="transition-[translate,opacity] delay-[calc(var(--etro-dur-base)+180ms)] duration-(--etro-dur-press) ease-press starting:-translate-y-1.5 starting:opacity-0 reduced:transition-none"
      >
        {glyph.mark}
      </g>
    </svg>
  );
}

/**
 * Each status is a white pane drawn with a line in its own colour, an icon in its *-text tone and a spoken label,
 * so colour never stands alone. An alert rests on the page: it has a line and no shadow.
 */
const STATUS: Record<AlertVariant, { label: string; role: "alert" | "status" }> = {
  default: { label: msg("Note"), role: "status" },
  info: { label: msg("Info"), role: "status" },
  success: { label: msg("Success"), role: "status" },
  warning: { label: msg("Warning"), role: "alert" },
  destructive: { label: msg("Error"), role: "alert" },
};

const alertVariants = cva(
  [
    "relative grid w-full grid-cols-[1rem_1fr] items-start gap-x-3 gap-y-0.5 rounded-xl border bg-card px-4 py-3 text-ui text-foreground",
    "[&>svg]:size-4 [&>svg]:translate-y-0.5",
    // New status fades in where it belongs, then holds still; its icon's mark lands a beat later.
    "transition-opacity duration-(--etro-dur-base) ease-out starting:opacity-0",
  ],
  {
    variants: {
      variant: {
        default: "border-border [&>svg]:text-muted-foreground",
        info: "border-info/40 [&>svg]:text-info-text",
        success: "border-success/40 [&>svg]:text-success-text",
        // Amber is light, so its line needs more of it to show on white.
        warning: "border-warning/75 dark:border-warning/50 [&>svg]:text-warning-text",
        destructive: "border-destructive/40 [&>svg]:text-destructive-text",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

type AlertVariant = NonNullable<VariantProps<typeof alertVariants>["variant"]>;

export type AlertProps = React.ComponentProps<"div"> &
  VariantProps<typeof alertVariants> & {
    /** Replaces the status icon. Pass false to hide it; the spoken status label stays. */
    icon?: React.ReactNode | false;
    /** Read before the content by screen readers, such as "Warning". Defaults to the variant's label. */
    statusLabel?: string;
  };

function Alert({ className, variant, icon, statusLabel, children, ...props }: AlertProps) {
  const t = useEtroMessages(i18n);
  const status = STATUS[variant ?? "default"];
  return (
    <div
      data-slot="alert"
      data-variant={variant ?? "default"}
      role={status.role}
      className={cn(alertVariants({ variant }), icon === false && "grid-cols-[0_1fr] gap-x-0", className)}
      {...props}
    >
      {icon === false ? <span /> : (icon ?? <StatusIcon variant={variant ?? "default"} />)}
      <span className="sr-only">{`${statusLabel ?? t(status.label)}: `}</span>
      {children}
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-title" className={cn("col-start-2 min-h-5 font-semibold", className)} {...props} />;
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn("col-start-2 grid justify-items-start gap-1 text-ui text-muted-foreground", className)}
      {...props}
    />
  );
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-action" className={cn("col-start-2 mt-2 flex flex-wrap gap-2", className)} {...props} />;
}

export { Alert, AlertAction, AlertDescription, AlertTitle, alertVariants };
