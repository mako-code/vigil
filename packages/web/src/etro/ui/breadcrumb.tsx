"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Menu } from "@base-ui/react/menu";
import { useRender } from "@base-ui/react/use-render";
import { ChevronRightIcon } from "@/etro/ui/icons-navigation";
import { CornerDownRightIcon } from "@/etro/ui/icons-direction";
import { MoreIcon } from "@/etro/ui/icons-actions";
import { cn } from "@/etro/lib/utils";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** breadcrumb's words in German, keyed by the English it writes. English lists only its plural forms. */
const i18n = defineMessages("breadcrumb", {
  en: {
    "Show {count} hidden pages": { one: "Show {count} hidden page", other: "Show {count} hidden pages" },
  },
  de: {
    "Breadcrumb": "Brotkrümelnavigation",
    "Show {count} hidden pages": { one: "{count} ausgeblendete Seite anzeigen", other: "{count} ausgeblendete Seiten anzeigen" },
  },
});

export type BreadcrumbEntry = {
  label: string;
  /** Omit on the last entry, which is the current page. */
  href?: string;
  icon?: React.ReactNode;
};

export type CollapseOptions = {
  /** The most entries shown before the middle collapses into a menu. */
  maxItems?: number;
  /** Entries kept at the start when collapsed. */
  itemsBeforeCollapse?: number;
  /** Entries kept at the end when collapsed, including the current page. */
  itemsAfterCollapse?: number;
};

/** Splits a trail into the entries shown before the menu, the entries inside it, and the entries after it. */
export function collapseTrail<T>(
  items: readonly T[],
  { maxItems = 4, itemsBeforeCollapse = 1, itemsAfterCollapse = 2 }: CollapseOptions = {},
): { before: T[]; hidden: T[]; after: T[] } {
  const keep = Math.max(1, itemsBeforeCollapse) + Math.max(1, itemsAfterCollapse);
  // Collapsing a single entry would swap one crumb for one button, which saves nothing.
  if (items.length <= Math.max(maxItems, keep + 1)) return { before: [...items], hidden: [], after: [] };
  const before = items.slice(0, Math.max(1, itemsBeforeCollapse));
  const after = items.slice(items.length - Math.max(1, itemsAfterCollapse));
  return { before, hidden: items.slice(before.length, items.length - after.length), after };
}

function Breadcrumb({ "aria-label": ariaLabel, ...props }: React.ComponentProps<"nav">) {
  const t = useEtroMessages(i18n);
  return <nav data-slot="breadcrumb" aria-label={ariaLabel ?? t("Breadcrumb")} {...props} />;
}

function BreadcrumbList({ className, ...props }: React.ComponentProps<"ol">) {
  return (
    <ol
      data-slot="breadcrumb-list"
      className={cn("flex flex-wrap items-center gap-1 text-ui break-words text-muted-foreground sm:gap-1.5", className)}
      {...props}
    />
  );
}

/**
 * Pointing at an ancestor shows how far back it takes you: every crumb up to it, separators included, steps up to
 * full ink, and the crumbs after it, the current page too, step down to the muted ink. Both inks hold 4.5:1.
 */
const KEPT_PATH =
  "transition-colors duration-(--etro-dur-fast) ease-out [&:has(~li_a:hover)]:text-foreground [&:has(~li_a:focus-visible)]:text-foreground reduced:transition-none";

function BreadcrumbItem({ className, ...props }: React.ComponentProps<"li">) {
  return <li data-slot="breadcrumb-item" className={cn("inline-flex min-w-0 items-center gap-1.5", KEPT_PATH, className)} {...props} />;
}

type BreadcrumbLinkProps = useRender.ComponentProps<"a">;

/** A crumb that links to an ancestor page. Pass `render` to use your router's link. */
function BreadcrumbLink({ className, render, ref, ...props }: BreadcrumbLinkProps) {
  return useRender({
    defaultTagName: "a",
    render,
    ref,
    props: {
      "data-slot": "breadcrumb-link",
      ...props,
      className: cn(
        // Pointed at, the step takes the foreground; pressed, it snaps down and takes the lavender.
        "inline-flex min-h-6 items-center gap-1.5 rounded-sm pressable outline-none hover:text-foreground focus-visible:text-foreground focus-visible:focus-ring active:text-mark",
        "[&_svg]:size-3.5 [&_svg]:shrink-0",
        className,
      ),
    },
  });
}

function BreadcrumbPage({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="breadcrumb-page"
      aria-current="page"
      className={cn(
        "inline-flex min-h-6 items-center gap-1.5 font-medium text-foreground [&_svg]:size-3.5",
        "transition-colors duration-(--etro-dur-fast) ease-out reduced:transition-none",
        "[[data-slot=breadcrumb-list]:has(a:hover)_&]:text-muted-foreground [[data-slot=breadcrumb-list]:has(a:focus-visible)_&]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function BreadcrumbSeparator({ children, className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="breadcrumb-separator"
      role="presentation"
      aria-hidden="true"
      className={cn("inline-flex [&>svg]:size-3.5", KEPT_PATH, className)}
      {...props}
    >
      {children ?? <ChevronRightIcon />}
    </li>
  );
}

type BreadcrumbMenuProps = {
  /** The collapsed entries, in trail order. */
  items: readonly BreadcrumbEntry[];
  /** Your router's link element, used for each entry. */
  linkRender?: React.ReactElement;
  className?: string;
};

/**
 * The collapsed middle of a trail. The menu opens on the first frame, with no entrance motion, and fades
 * out when it closes.
 */
function BreadcrumbMenu({ items, linkRender, className }: BreadcrumbMenuProps) {
  const t = useEtroMessages(i18n);
  const count = items.length;
  return (
    <Menu.Root>
      <Menu.Trigger
        data-slot="breadcrumb-menu"
        aria-label={t("Show {count} hidden pages", { count })}
        className={cn(
          "inline-flex size-6 cursor-pointer items-center justify-center rounded-md outline-none pressable",
          "hover:bg-accent hover:text-foreground focus-visible:focus-ring data-popup-open:bg-accent data-popup-open:text-foreground",
          className,
        )}
      >
        <MoreIcon size={16} className="size-4" aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start" sideOffset={6} collisionPadding={12} className="z-50 outline-none">
          <Menu.Popup
            data-slot="breadcrumb-menu-content"
            className={cn(
              // A menu floats: a shadow and no line, with the line added on dark grounds and in high contrast.
              "min-w-48 origin-(--transform-origin) rounded-xl border border-transparent bg-popover p-1 text-ui text-popover-foreground shadow-float outline-none dark:border-border hc:border-border",
              "transition-opacity duration-(--etro-dur-fast) ease-exit data-ending-style:opacity-0",
            )}
          >
            {items.map((item, index) => (
              <Menu.LinkItem
                key={`${item.href ?? item.label}-${index}`}
                href={item.href}
                render={linkRender}
                className="flex min-h-7 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-foreground outline-none data-highlighted:bg-accent [&_svg]:size-3.5 [&_svg]:shrink-0"
                style={{ paddingInlineStart: `${0.5 + index * 0.75}rem` }}
              >
                {index > 0 ? <CornerDownRightIcon aria-hidden="true" className="text-muted-foreground" /> : item.icon}
                {item.label}
              </Menu.LinkItem>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

type BreadcrumbTrailProps = Omit<React.ComponentProps<"nav">, "children"> &
  CollapseOptions & {
    items: readonly BreadcrumbEntry[];
    /** Your router's link element, such as <Link />. Each entry's href is passed to it. */
    linkRender?: React.ReactElement;
  };

/** A whole trail from data. Long trails keep the first and last entries and fold the middle into a menu. */
function BreadcrumbTrail({ items, linkRender, maxItems, itemsBeforeCollapse, itemsAfterCollapse, ...props }: BreadcrumbTrailProps) {
  const { before, hidden, after } = collapseTrail(items, { maxItems, itemsBeforeCollapse, itemsAfterCollapse });
  const renderEntry = (entry: BreadcrumbEntry, isLast: boolean) => (
    <BreadcrumbItem key={`${entry.href ?? entry.label}`}>
      {isLast || !entry.href ? (
        <BreadcrumbPage>
          {entry.icon}
          {entry.label}
        </BreadcrumbPage>
      ) : (
        <BreadcrumbLink href={entry.href} render={linkRender}>
          {entry.icon}
          {entry.label}
        </BreadcrumbLink>
      )}
    </BreadcrumbItem>
  );
  const shown = [...before, ...after];
  return (
    <Breadcrumb {...props}>
      <BreadcrumbList>
        {before.map((entry, i) => (
          <React.Fragment key={`b-${i}`}>
            {renderEntry(entry, shown.length === i + 1 && hidden.length === 0)}
            {i < before.length - 1 || hidden.length > 0 || after.length > 0 ? <BreadcrumbSeparator /> : null}
          </React.Fragment>
        ))}
        {hidden.length > 0 ? (
          <>
            <BreadcrumbItem>
              <BreadcrumbMenu items={hidden} linkRender={linkRender} />
            </BreadcrumbItem>
            <BreadcrumbSeparator />
          </>
        ) : null}
        {after.map((entry, i) => (
          <React.Fragment key={`a-${i}`}>
            {renderEntry(entry, i === after.length - 1)}
            {i < after.length - 1 ? <BreadcrumbSeparator /> : null}
          </React.Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbMenu,
  BreadcrumbPage,
  BreadcrumbSeparator,
  BreadcrumbTrail,
};
