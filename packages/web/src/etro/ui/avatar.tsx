"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Avatar as BaseAvatar } from "@base-ui/react/avatar";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/etro/lib/utils";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** avatar's words in German, keyed by the English it writes. */
const i18n = defineMessages("avatar", {
  de: {
    "Online": "Online",
    "Away": "Abwesend",
    "Do not disturb": "Nicht stören",
    "Offline": "Offline",
  },
});

const avatarVariants = cva("group/avatar relative inline-flex shrink-0 items-center justify-center rounded-full bg-secondary align-middle select-none", {
  variants: {
    size: {
      sm: "size-6 text-meta",
      default: "size-8 text-meta",
      lg: "size-10 text-body",
      xl: "size-14 text-xl",
    },
  },
  defaultVariants: { size: "default" },
});

export type AvatarProps = BaseAvatar.Root.Props &
  VariantProps<typeof avatarVariants> & {
    /** Draws the person's presence at the corner, as AvatarStatus does, with its spoken label. */
    presence?: Presence;
  };

/** The root marks how its photo is loading, so the initials can make way for it when it arrives. */
function Avatar({ className, size, presence, children, ...props }: AvatarProps) {
  return (
    <BaseAvatar.Root
      data-slot="avatar"
      data-size={size ?? "default"}
      className={cn(avatarVariants({ size }), className)}
      render={(rootProps, state) => <span {...rootProps} data-image={state.imageLoadingStatus} />}
      {...props}
    >
      {children}
      {presence ? <AvatarStatus status={presence} /> : null}
    </BaseAvatar.Root>
  );
}

/** The photo fades in on the reveal spring between the parting initials, so the swap never flashes. */
function AvatarImage({ className, ...props }: BaseAvatar.Image.Props) {
  return (
    <BaseAvatar.Image
      data-slot="avatar-image"
      className={cn(
        "absolute inset-0 size-full rounded-full object-cover",
        "transition-[opacity,scale] duration-(--etro-dur-reveal) ease-reveal data-starting-style:scale-[1.04] data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

const TONES = {
  neutral: "bg-secondary text-secondary-foreground",
  sky: "bg-[color-mix(in_oklab,var(--chart-1)_22%,var(--card))] text-foreground",
  dusk: "bg-[color-mix(in_oklab,var(--chart-2)_20%,var(--card))] text-foreground",
  amber: "bg-[color-mix(in_oklab,var(--chart-3)_24%,var(--card))] text-foreground",
  jade: "bg-[color-mix(in_oklab,var(--chart-4)_22%,var(--card))] text-foreground",
  ember: "bg-[color-mix(in_oklab,var(--chart-5)_20%,var(--card))] text-foreground",
} as const;

export type AvatarTone = keyof typeof TONES;

/** Picks a stable tone from a name, so the same person always gets the same color. */
function toneFor(name: string): AvatarTone {
  const tones = Object.keys(TONES) as AvatarTone[];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return tones[1 + (h % (tones.length - 1))]!;
}

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase();
}

export type AvatarFallbackProps = React.ComponentProps<"span"> & {
  tone?: AvatarTone;
  /** Waits this many ms before showing the initials, so a photo that loads quickly never flashes them first. */
  delay?: number;
};

const part = "inline-block transition-[translate,opacity] duration-(--etro-dur-reveal) ease-reveal group-data-[image=loaded]/avatar:opacity-0";

/**
 * The initials, or any content, shown until the photo arrives. It stays mounted when the photo loads: two
 * initials part, one to each side, and thin out as the face comes through between them.
 */
function AvatarFallback({ className, tone = "neutral", delay = 0, children, ...props }: AvatarFallbackProps) {
  const [shown, setShown] = React.useState(delay === 0);
  React.useEffect(() => {
    if (delay === 0) return;
    const timer = window.setTimeout(() => setShown(true), delay);
    return () => window.clearTimeout(timer);
  }, [delay]);
  const pair = typeof children === "string" && children.length === 2;
  return (
    <span
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-full font-medium",
        // Once the photo is in and the initials have parted, they are hidden, from assistive technology too: the
        // photo's alt text names the person.
        "[transition:visibility_0s_linear_var(--etro-dur-reveal)] group-data-[image=loaded]/avatar:invisible",
        !shown && "invisible",
        TONES[tone],
        className,
      )}
      {...props}
    >
      {pair ? (
        <>
          <span className={cn(part, "group-data-[image=loaded]/avatar:-translate-x-(--etro-travel-sm)")}>{children[0]}</span>
          <span className={cn(part, "group-data-[image=loaded]/avatar:translate-x-(--etro-travel-sm)")}>{children[1]}</span>
        </>
      ) : (
        <span className={part}>{children}</span>
      )}
    </span>
  );
}

const PRESENCE = {
  online: { label: msg("Online"), shape: <circle cx="5" cy="5" r="5" className="fill-success-text" /> },
  away: {
    label: msg("Away"),
    shape: (
      <>
        <circle cx="5" cy="5" r="5" className="fill-warning-text" />
        <circle cx="2.6" cy="2.6" r="3.2" className="fill-background" />
      </>
    ),
  },
  busy: {
    label: msg("Do not disturb"),
    shape: (
      <>
        <circle cx="5" cy="5" r="5" className="fill-destructive-text" />
        <rect x="2" y="4" width="6" height="2" rx="1" className="fill-background" />
      </>
    ),
  },
  offline: { label: msg("Offline"), shape: <circle cx="5" cy="5" r="3.75" className="fill-none stroke-muted-foreground" strokeWidth="2.5" /> },
} as const;

export type Presence = keyof typeof PRESENCE;

/** Presence in shape and words as well as color: a dot, a crescent, a bar or a ring, with a spoken label. */
function AvatarStatus({ status, label, className, ...props }: React.ComponentProps<"span"> & { status: Presence; label?: string }) {
  const t = useEtroMessages(i18n);
  const p = PRESENCE[status];
  return (
    <span
      data-slot="avatar-status"
      data-status={status}
      className={cn(
        "absolute -end-0.5 -bottom-0.5 grid size-3 place-items-center rounded-full bg-background group-data-[size=lg]/avatar:size-3.5 group-data-[size=xl]/avatar:size-4 group-data-[size=sm]/avatar:size-2.5",
        className,
      )}
      {...props}
    >
      <svg viewBox="0 0 10 10" aria-hidden="true" className="size-[70%]">
        {p.shape}
      </svg>
      <span className="sr-only">{label ?? t(p.label)}</span>
    </span>
  );
}

export { Avatar, AvatarFallback, AvatarImage, AvatarStatus, avatarVariants, initialsOf, toneFor };
