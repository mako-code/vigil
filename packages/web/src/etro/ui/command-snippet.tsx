"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { parse } from "sugar-high/core";
import { lang, languages } from "sugar-high/lang";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { CopyButton } from "@/etro/ui/copy-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/etro/ui/tabs";
import { defineMessages, useEtroMessages } from "@/etro/lib/etro-locale";

/** command-snippet's words in German, keyed by the English it writes. */
const i18n = defineMessages("command-snippet", {
  de: {
    "{label} command": "{label}-Befehl",
    "Copy {label} command": "{label}-Befehl kopieren",
    "{label}, package manager": "{label}, Paketmanager",
    "Copy {label} example": "{label}-Beispiel kopieren",
    "{label} example": "{label}-Beispiel",
    "Marked line.": "Markierte Zeile.",
  },
});

// ---------------------------------------------------------------- morph line

type Word = { id: string; text: string; at: number; fresh: boolean };

/** A line's words (or any pieces `pattern` matches), each with its column. */
export function wordsOf(line: string, pattern = /\S+/g): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  const re = new RegExp(pattern.source, "g");
  for (let m = re.exec(line); m; m = re.exec(line)) out.push({ text: m[0], at: m.index });
  return out;
}

/** The longest common subsequence of two word lists, as pairs of indexes: the words both lines keep. */
export function sharedWords(a: string[], b: string[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  const t = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

let wordSeq = 0;

/**
 * A line of monospace text that morphs into the next: words both lines share glide to their new column on the glide
 * spring, and the words that differ roll, the old out upward and the new in from below. Columns come from one
 * measured character, so no word is measured. Screen readers read the whole line once.
 */
export function MorphLine({ text, pattern, className }: { text: string; pattern?: RegExp; className?: string }) {
  const reduced = useParadigm() === "reduced";
  const [state, setState] = React.useState<{ words: Word[]; leaving: Word[]; text: string }>(() => ({
    words: wordsOf(text, pattern).map((w, i) => ({ ...w, id: `i${i}`, fresh: false })),
    leaving: [],
    text,
  }));
  if (state.text !== text) {
    const next = wordsOf(text, pattern);
    const pairs = sharedWords(
      state.words.map((w) => w.text),
      next.map((w) => w.text),
    );
    const keep = new Map(pairs.map(([i, j]) => [j, state.words[i]!]));
    const kept = new Set(pairs.map(([i]) => i));
    const words = next.map((w, j) => {
      const old = keep.get(j);
      return old ? { ...w, id: old.id, fresh: false } : { ...w, id: `w${wordSeq++}`, fresh: true };
    });
    const leaving = reduced ? [] : state.words.filter((_, i) => !kept.has(i)).map((w) => ({ ...w, id: `${w.id}-out`, fresh: false }));
    setState({ words, leaving, text });
  }
  React.useEffect(() => {
    if (!state.leaving.length) return;
    const t = setTimeout(() => setState((s) => ({ ...s, leaving: [] })), 320);
    return () => clearTimeout(t);
  }, [state.leaving]);
  const word = "absolute top-0 left-0 whitespace-pre";
  // Columns are measured from ten characters of the line's own face, so words keep their places under any letter
  // spacing a reader sets; the probe is read again whenever its size changes.
  const probe = React.useRef<HTMLSpanElement>(null);
  const host = React.useRef<HTMLSpanElement>(null);
  React.useLayoutEffect(() => {
    const el = probe.current;
    const target = host.current;
    if (!el || !target) return;
    let last = 0;
    const read = () => {
      const w = el.getBoundingClientRect().width / 10;
      if (w <= 0 || Math.abs(w - last) < 0.01) return;
      last = w;
      // Written directly, so a new reading never redraws the line.
      target.style.setProperty("--ml-cw", `${w}px`);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const col = (n: number) => `calc(${n} * var(--ml-cw, 1ch))`;
  return (
    <span ref={host} data-slot="morph-line" className={cn("relative inline-block h-[1lh] align-top whitespace-pre", className)} style={{ width: col(text.length) }}>
      <span ref={probe} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 whitespace-pre">
        0000000000
      </span>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {state.words.map((w) => (
          <span
            key={w.id}
            className={cn(
              word,
              "transition-[translate,opacity] duration-(--etro-dur-glide) ease-glide",
              w.fresh && "starting:translate-y-[calc(70%*var(--etro-reach))] starting:opacity-0",
            )}
            style={{ left: col(w.at) }}
          >
            {w.text}
          </span>
        ))}
        {state.leaving.map((w) => (
          <span
            key={w.id}
            className={cn(word, "-translate-y-[calc(70%*var(--etro-reach))] opacity-0 transition-[translate,opacity] duration-(--etro-dur-exit) ease-exit starting:translate-y-0 starting:opacity-100")}
            style={{ left: col(w.at) }}
          >
            {w.text}
          </span>
        ))}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------- command snippet

const STORE = "etro-package-manager";

export type CommandSnippetProps<T extends string> = {
  /** One command per tab, or several lines per tab. */
  commands: Record<T, string | string[]>;
  /** Names the snippet, such as "Install". */
  label: string;
  /** The tab labels, in order. Defaults to the keys. */
  tabs?: { value: T; label: string }[];
  /** The prompt mark. It is drawn, never copied. */
  prompt?: string;
  /** Remembers the chosen tab for this viewer. */
  remember?: boolean;
  className?: string;
};

/**
 * Command snippet. A command or a few, each behind a prompt mark that copying leaves out. Switching package manager
 * morphs the command: words both commands share glide to their new column while the words that differ roll. The
 * chosen manager is remembered for this viewer. Copy confirms only after the clipboard accepts.
 */
function CommandSnippet<T extends string>({ commands, label, tabs, prompt = "$", remember = true, className }: CommandSnippetProps<T>) {
  const tr = useEtroMessages(i18n);
  const keys = Object.keys(commands) as T[];
  const list = tabs ?? keys.map((k) => ({ value: k, label: k }));
  const [value, setValue] = React.useState<T>(list[0]!.value);
  React.useEffect(() => {
    if (!remember) return;
    try {
      const saved = localStorage.getItem(STORE) as T | null;
      if (saved && saved in commands) setValue(saved);
    } catch {
      // Storage can be off; the first tab stands.
    }
    // Read once, after mount, so the server and the first render agree.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const choose = (v: T) => {
    setValue(v);
    if (!remember) return;
    try {
      localStorage.setItem(STORE, v);
    } catch {
      // Not remembered, still chosen.
    }
  };
  const lines = [commands[value]].flat();
  const body = (
    <div data-slot="command-snippet-body" role="group" tabIndex={0} aria-label={tr("{label} command", { label })} className="grid gap-0.5 overflow-x-auto rounded-b-xl px-3 py-2 font-mono text-ui [font-variant-ligatures:none] outline-none [scrollbar-width:thin] focus-visible:focus-ring-inset">
      {lines.map((line, i) => (
        <div key={i} className="flex whitespace-pre">
          <span aria-hidden="true" className="flex-none text-muted-foreground select-none">
            {`${prompt} `}
          </span>
          <MorphLine text={line} className="text-foreground" />
        </div>
      ))}
    </div>
  );
  const copy = <CopyButton value={() => lines.join("\n")} aria-label={tr("Copy {label} command", { label: label.toLowerCase() })} className="flex-none" />;
  return (
    <figure data-slot="command-snippet" aria-label={label} className={cn("m-0 grid min-w-0 rounded-xl border border-border bg-card", className)}>
      {list.length > 1 ? (
        <Tabs value={value} onValueChange={(v) => choose(v as T)} className="gap-0">
          <div className="flex min-w-0 items-center gap-2 border-b border-border pt-1 pr-1 pl-1.5">
            <TabsList variant="underline" aria-label={tr("{label}, package manager", { label })} className="min-w-0 flex-1 border-b-0">
              {list.map((t) => (
                <TabsTrigger key={t.value} value={t.value}>
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {copy}
          </div>
          {/* One panel that follows the choice, so the command morphs rather than swapping panels. */}
          <TabsContent value={value} tabIndex={-1} className="rounded-none">
            {body}
          </TabsContent>
        </Tabs>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-2 border-b border-border py-1 pr-1 pl-3">
            <figcaption className="min-w-0 flex-1 text-meta text-muted-foreground">{label}</figcaption>
            {copy}
          </div>
          {body}
        </>
      )}
    </figure>
  );
}

// ---------------------------------------------------------------- code tabs

/** Token colours on Etro's text tokens, as the code editor draws them. */
const TOKEN: Record<string, string> = {
  keyword: "text-info-text",
  string: "text-success-text",
  class: "text-warning-text",
  property: "font-medium text-foreground",
  entity: "font-medium text-foreground",
  sign: "text-muted-foreground",
  comment: "text-muted-foreground",
};

/** Tokens per line from sugar-high, the library's one tokenizer. */
function highlight(code: string, language: string): { type: string; value: string }[][] {
  const id = lang(language) ?? "plaintext";
  const texts = code.split("\n");
  if (id === "plaintext") return texts.map((t) => [{ type: "identifier", value: t }]);
  const lines = parse(code, languages.find((l) => l.id === id)?.config).lines;
  return texts.map((_, i) => (lines[i]?.tokens ?? []).map((t) => ({ type: t.type, value: t.value })));
}

export type CodeExample<T extends string> = { value: T; label: string; language: string; code: string };

export type CodeTabsProps<T extends string> = {
  examples: CodeExample<T>[];
  value: T;
  onValueChange: (value: T) => void;
  /** Names the tabs, such as "Example language". */
  label: string;
  /** One-based lines to mark in the shown example. */
  marked?: number[];
  /** Receives the code's element, so a caller can find a line by `data-line`. */
  codeRef?: React.Ref<HTMLDivElement>;
  className?: string;
};

/**
 * Code tabs. One example in several languages. The tab's line glides, the code slides in from the tab's side, and
 * the lines a caller marks take a hairline that draws under them and a number in full ink.
 */
function CodeTabs<T extends string>({ examples, value, onValueChange, label, marked = [], codeRef, className }: CodeTabsProps<T>) {
  const t = useEtroMessages(i18n);
  const ex = examples.find((e) => e.value === value) ?? examples[0]!;
  const hot = new Set(marked);
  return (
    <Tabs value={value} onValueChange={(v) => onValueChange(v as T)} data-slot="code-tabs" className={cn("min-w-0 gap-0 rounded-xl border border-border bg-card", className)}>
      <div className="flex min-w-0 items-center gap-2 border-b border-border pt-1 pr-1 pl-1.5">
        <TabsList variant="underline" aria-label={label} className="min-w-0 flex-1 border-b-0">
          {examples.map((e) => (
            <TabsTrigger key={e.value} value={e.value}>
              {e.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <CopyButton value={() => ex.code} aria-label={t("Copy {label} example", { label: ex.label })} className="flex-none" />
      </div>
      {examples.map((e) => (
        <TabsContent key={e.value} value={e.value} tabIndex={-1} className="min-w-0 overflow-hidden rounded-t-none rounded-b-xl">
          <ExampleCode example={e} hot={e.value === value ? hot : EMPTY} codeRef={e.value === value ? codeRef : undefined} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

const EMPTY = new Set<number>();

function ExampleCode({ example, hot, codeRef }: { example: CodeExample<string>; hot: Set<number>; codeRef?: React.Ref<HTMLDivElement> }) {
  const tr = useEtroMessages(i18n);
  const lines = React.useMemo(() => highlight(example.code, example.language), [example.code, example.language]);
  return (
    <div ref={codeRef} role="group" tabIndex={0} aria-label={tr("{label} example", { label: example.label })} className="overflow-x-auto py-2 font-mono text-ui [font-variant-ligatures:none] outline-none [scrollbar-width:thin] focus-visible:focus-ring-inset">
      {lines.map((toks, i) => (
        <div key={i} data-line={i + 1} data-marked={hot.has(i + 1) || undefined} className="group/line relative flex w-max min-w-full whitespace-pre">
          <span aria-hidden="true" className="sticky left-0 z-1 w-10 flex-none bg-card pr-3 text-right text-meta leading-5 text-muted-foreground transition-colors duration-(--etro-dur-fade) group-data-marked/line:text-foreground">
            {i + 1}
          </span>
          <span className="pr-4">
            {toks.map((t, j) =>
              TOKEN[t.type] ? (
                <span key={j} className={TOKEN[t.type]}>
                  {t.value}
                </span>
              ) : (
                <React.Fragment key={j}>{t.value}</React.Fragment>
              ),
            )}
          </span>
          {/* A marked line: a hairline draws under it from the left. */}
          <span
            aria-hidden="true"
            className="absolute right-0 bottom-0 left-10 h-px origin-left scale-x-0 bg-mark opacity-0 transition-[scale,opacity] duration-(--etro-dur-glide) ease-glide group-data-marked/line:scale-x-100 group-data-marked/line:opacity-100"
          />
          {hot.has(i + 1) ? <span className="sr-only">{tr("Marked line.")}</span> : null}
        </div>
      ))}
    </div>
  );
}

export { CodeTabs, CommandSnippet };
