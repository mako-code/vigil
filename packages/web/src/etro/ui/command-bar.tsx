"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Command as Cmdk } from "cmdk";
import { motion, useTransform, type MotionValue } from "motion/react";
import { SearchIcon } from "@/etro/ui/icons-navigation";
import { useHotkeyGlyphs } from "@/etro/hooks/use-hotkeys";
import { useSleight } from "@/etro/hooks/use-sleight";
import { share } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { Button, type ButtonProps } from "@/etro/ui/button";
import { Command, CommandGroup, CommandItem, CommandList, CommandShortcut } from "@/etro/ui/command";
import { boxOf, Glide, useGlide } from "@/etro/ui/glide";
import { Roll } from "@/etro/ui/roll";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** command-bar's words in German, keyed by the English it writes. */
const i18n = defineMessages("command-bar", {
  de: {
    "From the server": "Vom Server",
    "Search, or type > for actions": "Suchen oder > für Aktionen eingeben",
    "Command bar": "Befehlsleiste",
    "Searching the server": "Server wird durchsucht",
    "Couldn’t reach the server. Showing what’s here.": "Server nicht erreichbar. Es wird angezeigt, was hier ist.",
    "Nothing matches “{query}”.": "Nichts passt zu „{query}“.",
    "to move": "zum Bewegen",
    "Enter": "Eingabe",
    "to open": "zum Öffnen",
    "Search": "Suchen",
  },
});

export type CommandBarCommand = {
  id: string;
  label: string;
  /** The group it is listed under, such as "Recent", "Go to" or "Actions". */
  group: string;
  icon?: React.ReactNode;
  /** A short note at the row's end, such as "to Staging" or "6 min ago". */
  hint?: React.ReactNode;
  /** A shortcut shown at the row's end, such as "g then d". */
  shortcut?: string;
  /** Extra words the local search matches. */
  keywords?: string[];
};

export type CommandBarSearch = (query: string, ctx: { signal: AbortSignal; report: (p: number) => void }) => Promise<CommandBarCommand[]>;

export type CommandBarProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The control it grows out of and goes back into, usually the top bar's search field. */
  origin?: React.RefObject<HTMLElement | null>;
  /** What the client already holds. It answers in the frame of each key. */
  commands: CommandBarCommand[];
  /** The order of the local groups. Groups not named follow in the order they first appear. */
  groups?: string[];
  /** The group a leading `>` scopes the search to. */
  actionsGroup?: string;
  /** What only the server knows. Runs as a Sleight once the query has two characters. A failure keeps the local results. */
  search?: CommandBarSearch;
  /** The heading over the server's results. */
  serverLabel?: string;
  /** How long the server usually takes, in ms. */
  pace?: number;
  onChoose: (command: CommandBarCommand) => void;
  placeholder?: string;
  /** Names the dialog. */
  label?: string;
  className?: string;
};

type Remote = { query: string; items: CommandBarCommand[] };

const GHOSTS = 3;
/** A pause before asking the server, so a fast typist sends one request, not one per key. */
const DEBOUNCE = 160;

const matches = (c: CommandBarCommand, needle: string) =>
  !needle || c.label.toLowerCase().includes(needle) || (c.keywords ?? []).some((k) => k.toLowerCase().includes(needle));

/**
 * The command bar. It grows out of the field that opened it and goes back into it. What the client holds answers in
 * the frame of each key. What only the server knows is a Sleight: a teal line runs along the field's foot and three
 * ghost rows draw their rules where the server's finds will land; the line closes as they arrive. A failure turns the
 * line red, says so, and keeps the local results. One lavender wash glides from row to row.
 */
function CommandBar({
  open,
  onOpenChange,
  origin,
  commands,
  groups: order = [],
  actionsGroup = "Actions",
  search,
  serverLabel: serverLabelProp,
  pace = 700,
  onChoose,
  placeholder: placeholderProp,
  label: labelProp,
  className,
}: CommandBarProps) {
  const t = useEtroMessages(i18n);
  const serverLabel = serverLabelProp === undefined ? t("From the server") : serverLabelProp;
  const placeholder = placeholderProp === undefined ? t("Search, or type > for actions") : placeholderProp;
  const label = labelProp === undefined ? t("Command bar") : labelProp;
  const popup = React.useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = React.useState("");
  const [value, setValue] = React.useState("");
  const [remote, setRemote] = React.useState<Remote>({ query: "", items: [] });
  const sleight = useSleight({ pace, ceiling: 0.88, failure: "halt" }, { name: "Command bar search" });
  const { run, reset } = sleight;

  // Where it comes from and goes back to: the origin's top edge, at the origin's width. The popup's own box is known
  // from its classes (centred, min(36rem, 100vw - 24px) wide, its top at 12dvh, or 12px on a phone), so nothing waits
  // for it to lay out: the first frame already starts at the field.
  const aim = React.useCallback(
    (el: HTMLElement) => {
      const from = origin?.current?.getBoundingClientRect();
      if (!from || typeof window === "undefined") return;
      const vw = window.innerWidth;
      const width = Math.min(576, vw - 24);
      const top = vw < 640 ? 12 : window.innerHeight * 0.12;
      el.style.setProperty("--cb-x", `${(from.left + from.width / 2 - vw / 2).toFixed(1)}px`);
      el.style.setProperty("--cb-y", `${(from.top - top).toFixed(1)}px`);
      el.style.setProperty("--cb-s", Math.min(0.95, Math.max(0.3, from.width / width)).toFixed(3));
    },
    [origin],
  );
  const popupRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      popup.current = el;
      if (el) aim(el);
    },
    [aim],
  );
  // It goes back the way it came, measured when it opened: a popup closed mid-entrance is still scaled, so measuring
  // it again would move the target under its own transition.
  const change = (next: boolean) => onOpenChange(next);

  // Each opening starts empty.
  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setRemote({ query: "", items: [] });
    reset();
  }, [open, reset]);

  const q = query.trim().toLowerCase();
  const scoped = q.startsWith(">");
  const needle = scoped ? q.slice(1).trim() : q;
  const local = commands.filter((c) => (!scoped || c.group === actionsGroup) && matches(c, needle));

  // The server's finds: a Sleight, asked once typing pauses.
  React.useEffect(() => {
    if (!search || scoped || needle.length < 2) {
      reset();
      setRemote({ query: "", items: [] });
      return;
    }
    const timer = setTimeout(() => {
      void run(({ signal, report }) => search(needle, { signal, report })).then((r) => {
        if (r.ok) setRemote({ query: needle, items: r.value });
        else if (!r.superseded) setRemote({ query: needle, items: [] });
      });
    }, DEBOUNCE);
    return () => clearTimeout(timer);
  }, [needle, scoped, search, run, reset]);

  const named = [...order, ...commands.map((c) => c.group).filter((g, i, all) => !order.includes(g) && all.indexOf(g) === i)];
  const sections = named.map((g) => ({ label: g, items: local.filter((c) => c.group === g) })).filter((s) => s.items.length);
  const found = remote.query === needle ? remote.items : [];
  const flat = [...sections.flatMap((s) => s.items), ...found];
  const status = sleight.status;
  const asking = status === "working";
  const failed = status === "failed" && needle.length >= 2;

  // The wash follows cmdk's selection, from the keys or the pointer. The first one lands in place.
  const inner = React.useRef<HTMLDivElement>(null);
  const glide = useGlide();
  const selected = flat.some((c) => c.id === value) ? value : (flat[0]?.id ?? "");
  React.useLayoutEffect(() => {
    const root = inner.current;
    const row = root?.querySelector<HTMLElement>(`[data-value="${CSS.escape(selected)}"]`);
    glide.to(root && row ? boxOf(row, {}, root) : null);
  }, [selected, glide, flat.length, open]);

  const words = asking ? t("Searching the server") : failed ? t("Couldn’t reach the server. Showing what’s here.") : `${flat.length} ${flat.length === 1 ? "result" : "results"}`;

  return (
    <Dialog.Root open={open} onOpenChange={change}>
      <Dialog.Portal>
        <Dialog.Backdrop
          data-slot="command-bar-backdrop"
          className="fixed inset-0 z-50 bg-[color-mix(in_oklab,var(--background)_calc(var(--etro-glass-tint)*55%),transparent)] transition-opacity duration-(--etro-dur-fade) ease-out data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-[color-mix(in_oklab,black_calc(var(--etro-glass-tint)*60%),transparent)]"
        />
        <Dialog.Popup
          ref={popupRef}
          data-slot="command-bar"
          aria-label={label}
          className={cn(
            "fixed inset-x-0 top-[12dvh] z-50 mx-auto flex origin-top max-h-[min(30rem,calc(100dvh-24px))] w-[min(36rem,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-transparent bg-popover text-popover-foreground shadow-modal outline-none max-sm:top-3 dark:border-border hc:border-border",
            // It grows out of its origin at the origin's width, and goes back the same way.
            "[transition:opacity_var(--etro-dur-fade)_ease-out,scale_var(--etro-dur-present)_var(--etro-spring-present),translate_var(--etro-dur-present)_var(--etro-spring-present)]",
            "data-starting-style:opacity-0 data-ending-style:opacity-0",
            "data-starting-style:[translate:calc(var(--cb-x,0px)*var(--etro-reach))_calc(var(--cb-y,-16px)*var(--etro-reach))] data-ending-style:[translate:calc(var(--cb-x,0px)*var(--etro-reach))_calc(var(--cb-y,-16px)*var(--etro-reach))]",
            "data-starting-style:[scale:calc(1-(1-var(--cb-s,0.9))*var(--etro-reach))] data-ending-style:[scale:calc(1-(1-var(--cb-s,0.9))*var(--etro-reach))]",
            // It returns to its opener the way a dialog does, in the dismiss time, accelerating.
            "data-ending-style:[transition:opacity_var(--etro-dur-dismiss)_cubic-bezier(0.3,0,0.8,0.15),scale_var(--etro-dur-dismiss)_cubic-bezier(0.3,0,0.8,0.15),translate_var(--etro-dur-dismiss)_cubic-bezier(0.3,0,0.8,0.15)]",
            className,
          )}
        >
          <Command shouldFilter={false} loop value={selected} onValueChange={setValue} label={label} className="min-h-0 flex-1 rounded-none bg-transparent">
            <div data-slot="command-bar-field" data-status={failed ? "failed" : asking ? "working" : "idle"} className="relative flex h-13 shrink-0 items-center gap-2 border-b border-border pr-3 pl-4 text-muted-foreground">
              <SearchIcon size={16} aria-hidden="true" className="size-4" />
              {scoped ? (
                <span data-slot="command-bar-scope" className="shrink-0 rounded-sm bg-mark-wash px-1.5 text-meta font-medium text-foreground">
                  <Roll k={actionsGroup} nowrap>
                    {actionsGroup}
                  </Roll>
                </span>
              ) : null}
              <CommandBarInput value={query} onValueChange={setQuery} placeholder={placeholder} />
              <kbd aria-hidden="true" className="hidden h-5 items-center rounded-sm border border-border px-1 font-mono text-meta pointer-fine:inline-flex">
                Esc
              </kbd>
              <FieldLine value={sleight.value} status={failed ? "failed" : asking ? "working" : status === "done" ? "done" : "idle"} />
            </div>
            <CommandList className="max-h-none min-h-0 flex-1 p-1">
              <div ref={inner} className="relative">
                <Glide glide={glide} kind="row" slot="command-bar-wash" />
                {sections.map((s) => (
                  <CommandGroup key={s.label} heading={s.label}>
                    {s.items.map((c) => (
                      <Row key={c.id} command={c} onSelect={() => (onChoose(c), change(false))} />
                    ))}
                  </CommandGroup>
                ))}
                {asking && !sleight.still ? <Ghosts value={sleight.value} label={serverLabel} /> : null}
                {found.length ? (
                  <CommandGroup heading={serverLabel} data-slot="command-bar-server">
                    {found.map((c, i) => (
                      <Row key={c.id} command={c} arriving={i} onSelect={() => (onChoose(c), change(false))} />
                    ))}
                  </CommandGroup>
                ) : null}
                {!flat.length && !asking ? (
                  <p data-slot="command-bar-empty" className="px-3 py-6 text-center text-ui text-muted-foreground">
                    {t("Nothing matches “{query}”.", { query: query.trim() })}
                  </p>
                ) : null}
              </div>
            </CommandList>
            <div data-slot="command-bar-foot" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-meta text-muted-foreground">
              <span className="hidden items-center gap-1 pointer-fine:inline-flex">
                <Key>↑</Key>
                <Key>↓</Key>{" "}{t("to move")}
              </span>
              <span className="hidden items-center gap-1 pointer-fine:inline-flex">
                <Key>{t("Enter")}</Key>{" "}{t("to open")}
              </span>
              <span data-slot="command-bar-status" aria-hidden="true" className={cn("ml-auto", failed && "text-destructive-text")}>
                {asking || failed ? words : null}
              </span>
            </div>
            <span className="sr-only" role="status" aria-live="polite">
              {words}
            </span>
          </Command>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** cmdk's input, kept bare so the field can hold the scope chip and the line along its foot. */
function CommandBarInput(props: { value: string; onValueChange: (v: string) => void; placeholder: string }) {
  return (
    <Cmdk.Input
      autoFocus
      spellCheck={false}
      aria-label={props.placeholder}
      data-slot="command-bar-input"
      className="h-8 min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:text-base"
      {...props}
    />
  );
}

function Row({ command: c, arriving, onSelect }: { command: CommandBarCommand; arriving?: number; onSelect: () => void }) {
  return (
    <CommandItem
      value={c.id}
      onSelect={onSelect}
      data-arriving={arriving !== undefined ? "" : undefined}
      style={arriving !== undefined ? ({ transitionDelay: `${arriving * 40}ms` } as React.CSSProperties) : undefined}
      className={cn(
        "z-[1] min-h-9 gap-2 px-2 data-[selected=true]:bg-transparent [&>[data-slot=command-enter]]:hidden",
        // The server's finds arrive in order: a short rise and a fade, as each lands in its row.
        arriving !== undefined && "[transition:opacity_var(--etro-dur-fade)_ease-out,translate_var(--etro-dur-roll)_var(--etro-spring-roll)] starting:translate-y-[calc(6px*var(--etro-reach))] starting:opacity-0",
      )}
    >
      <span aria-hidden="true" className="grid size-4 place-items-center text-muted-foreground transition-colors duration-(--etro-dur-fade) group-data-[selected=true]/command-item:text-mark [&_svg]:size-4 [&_svg]:text-inherit!">
        {c.icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{c.label}</span>
      {c.hint ? <span className="shrink-0 text-meta text-muted-foreground">{c.hint}</span> : null}
      {c.shortcut ? <CommandShortcut keys={c.shortcut} className="ml-0" /> : null}
    </CommandItem>
  );
}

/** Three ghost rows whose two rules draw in turn, where the server's rows will land. The last is still drawing when it answers. */
function Ghosts({ value, label }: { value: MotionValue<number>; label: string }) {
  return (
    <div aria-hidden="true" data-slot="command-bar-ghosts" className="pb-1">
      <p className="px-2 pt-2 pb-1 text-meta font-medium text-muted-foreground">{label}</p>
      {Array.from({ length: GHOSTS }, (_, i) => (
        <Ghost key={i} value={value} index={i} />
      ))}
    </div>
  );
}

function Ghost({ value, index }: { value: MotionValue<number>; index: number }) {
  const k = useTransform(value, (v) => share(v, index, GHOSTS));
  const title = useTransform(k, (x) => Math.min(1, x / 0.7));
  const meta = useTransform(k, (x) => Math.max(0, (x - 0.55) / 0.45));
  return (
    <span className="flex h-9 items-center gap-2 px-2">
      <span className="size-4 rounded-sm border border-dashed border-border" />
      <motion.span className="h-px flex-1 origin-left bg-border-strong" style={{ scaleX: title }} />
      <motion.span className="h-px w-12 origin-left bg-border" style={{ scaleX: meta }} />
    </span>
  );
}

/** The Sleight on the field's foot: teal while the server looks, closed when it answers, red where it stopped. */
function FieldLine({ value, status }: { value: MotionValue<number>; status: "idle" | "working" | "done" | "failed" }) {
  return (
    <span
      aria-hidden="true"
      aria-busy={status === "working" || undefined}
      data-slot="command-bar-line"
      data-status={status}
      className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden opacity-0 transition-opacity duration-(--etro-dur-fade) ease-out data-[status=failed]:opacity-100 data-[status=working]:opacity-100 data-[status=done]:delay-(--etro-dur-roll)"
    >
      <motion.span className="block h-full origin-left bg-signal in-data-[status=failed]:bg-destructive" style={{ scaleX: value }} />
    </span>
  );
}

function Key({ children }: { children: React.ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border px-1 font-sans text-meta leading-none">{children}</kbd>;
}

export type CommandBarFieldProps = Omit<ButtonProps, "children" | "variant"> & {
  /** The shortcut that opens the bar, such as "mod+k". `mod` is ⌘ on macOS and Ctrl elsewhere. */
  shortcut?: string;
  /** Only the search icon, for a narrow bar. */
  compact?: boolean;
  /** The words in the field. */
  children?: React.ReactNode;
};

/**
 * The field the command bar grows out of. It is a button shaped like a search field, so the bar opens from where you
 * pressed. Compact, it is an icon button named Search.
 */
function CommandBarField({ shortcut = "mod+k", compact = false, className, children = "Search or jump to", ...props }: CommandBarFieldProps) {
  const t = useEtroMessages(i18n);
  const glyphs = useHotkeyGlyphs(shortcut);
  const keys = glyphs[0] ?? [];
  const aria = shortcut.replace(/mod/i, keys[0] === "⌘" ? "Meta" : "Control").replace(/\+(\w)$/, (_m, k: string) => `+${k.toUpperCase()}`);
  if (compact)
    return (
      <Button variant="ghost" size="icon" aria-label={t("Search")} aria-keyshortcuts={aria} data-slot="command-bar-field" className={className} {...props}>
        <SearchIcon aria-hidden="true" />
      </Button>
    );
  return (
    <Button
      variant="outline"
      aria-keyshortcuts={aria}
      data-slot="command-bar-field"
      className={cn("w-60 justify-start gap-2 pr-1.5 pl-3 font-normal text-muted-foreground max-md:w-44", className)}
      {...props}
    >
      <SearchIcon aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-left">{children}</span>
      <kbd aria-hidden="true" className="inline-flex h-5 items-center gap-0.5 rounded-sm border border-border px-1 font-sans text-meta">
        {keys.map((k) => (
          <span key={k}>{k}</span>
        ))}
      </kbd>
    </Button>
  );
}

export { CommandBar, CommandBarField };
