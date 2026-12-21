/**
 * The code editor (CodeMirror 6) in Etro's tokens: compose YAML, Dockerfiles, TOML, TypeScript, JSON, .env. Its colours
 * are the theme's own CSS variables, so they change with it (light and dark follow the `dark` class on <html>);
 * ${{ secrets.VARIABLES }} are marked so interpolation reads at a glance. `CodeDiff` shows a text against another (the
 * deployed file) side by side.
 *
 * Only the editor itself is in this chunk: each language is its own (loaded when an editor shows it, then kept), the
 * merge view is loaded only where a diff is drawn, and the completion list only by an editor that offers completions
 * (the action editor), so a page loads the language it shows and nothing more.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { EditorState, Compartment, Annotation, Transaction, type Extension } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  Decoration,
  MatchDecorator,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  syntaxHighlighting,
  HighlightStyle,
  indentOnInput,
  bracketMatching,
  foldGutter,
  StreamLanguage,
  type StreamParser,
} from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import type { CompletionSource } from '@codemirror/autocomplete';
import { tags as it } from '@lezer/highlight';
import { cn } from '@/etro/lib/utils';
import { t } from '../i18n';

export type Lang = 'yaml' | 'json' | 'ts' | 'toml' | 'dockerfile' | 'env' | 'shell' | 'text';

const stream = <T,>(mode: Promise<StreamParser<T>>) => mode.then((m) => StreamLanguage.define(m) as Extension);
/** each language in its own chunk, imported the first time an editor shows it */
const LOADERS: Record<Lang, () => Promise<Extension>> = {
  yaml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  ts: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true })),
  toml: () => stream(import('@codemirror/legacy-modes/mode/toml').then((m) => m.toml)),
  dockerfile: () => stream(import('@codemirror/legacy-modes/mode/dockerfile').then((m) => m.dockerFile)),
  env: () => stream(import('@codemirror/legacy-modes/mode/properties').then((m) => m.properties)),
  shell: () => stream(import('@codemirror/legacy-modes/mode/shell').then((m) => m.shell)),
  text: () => Promise.resolve([]),
};
const loaded = new Map<Lang, Extension>();
const loading = new Map<Lang, Promise<Extension>>();
/** a language once loaded (at once, so an editor opened again is highlighted from its first frame) */
const langNow = (l: Lang): Extension | undefined => (l === 'text' ? [] : loaded.get(l));
/** a language, loaded once and kept; one that fails to load is plain text (the editor still edits) */
function langOf(l: Lang): Promise<Extension> {
  const now = langNow(l);
  if (now) return Promise.resolve(now);
  let p = loading.get(l);
  if (!p) {
    p = LOADERS[l]().then(
      (ext) => (loaded.set(l, ext), ext),
      () => (loading.delete(l), [] as Extension),
    );
    loading.set(l, p);
  }
  return p;
}

// ---------------------------------------------------------------- the look: Etro's tokens as CSS variables

// the token colours Etro's own code items use (ui/code-editor CODE_TOKEN_CLASSES), each held at 4.5:1 on its grounds:
// keywords and literals the info ink, strings the success ink, types the warning ink, the rest the text's own
const highlight = HighlightStyle.define([
  { tag: [it.keyword, it.controlKeyword, it.definitionKeyword, it.moduleKeyword], color: 'var(--info-text)' },
  { tag: [it.propertyName, it.attributeName, it.definition(it.propertyName)], color: 'var(--foreground)', fontWeight: '500' },
  { tag: [it.string, it.special(it.string)], color: 'var(--success-text)' },
  { tag: [it.number, it.bool, it.null, it.atom], color: 'var(--info-text)' },
  { tag: [it.comment, it.lineComment, it.blockComment], color: 'var(--muted-foreground)' },
  { tag: [it.variableName, it.name], color: 'var(--foreground)' },
  { tag: [it.typeName, it.className], color: 'var(--warning-text)' },
  { tag: [it.operator, it.punctuation, it.separator, it.bracket], color: 'var(--muted-foreground)' },
  { tag: [it.meta, it.labelName], color: 'var(--muted-foreground)' },
  { tag: it.invalid, color: 'var(--destructive-text)' },
]);

const SMALL_R = 'calc(var(--radius) * 0.5)';
/** the editor's chrome inside its frame: transparent on the frame's ground, the frame's mono type, quiet gutters */
const look = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'var(--foreground)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', fontSize: 'inherit', lineHeight: 'inherit' },
  '.cm-content': { padding: '0.5rem 0', caretColor: 'var(--mark)' },
  '.cm-content:focus-visible': { boxShadow: 'none' },
  '.cm-gutters': { border: '0', backgroundColor: 'transparent', color: 'var(--muted-foreground)' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 0.5rem 0 0.75rem' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in oklab, var(--foreground) 5%, transparent)' },
  // the line the cursor is on, only while there is a cursor: at rest (a read-only view nobody clicked) no line is marked
  '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--foreground)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--mark)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'color-mix(in oklab, var(--mark) 24%, transparent)',
  },
  '.cm-placeholder': { color: 'var(--muted-foreground)' },
  // the bracket that matches the one at the cursor, only while there is a cursor (as the active line)
  '.cm-matchingBracket, .cm-nonmatchingBracket': { backgroundColor: 'transparent', color: 'inherit' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'color-mix(in oklab, var(--mark) 16%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--mark-wash)' },
  '.cm-foldGutter span': { color: 'var(--muted-foreground)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--muted)', border: '0', color: 'var(--muted-foreground)' },
  '.cm-panels': { backgroundColor: 'var(--popover)', color: 'var(--popover-foreground)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-searchMatch': { backgroundColor: 'var(--mark-wash)', outline: '1px solid var(--mark-line)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in oklab, var(--mark) 30%, transparent)' },
  // `${{ secrets.NAME }}`: the mark's ink on its wash, whatever colour the language gave the words inside it
  '.cm-vigil-var': { padding: '0 1px', borderRadius: SMALL_R, backgroundColor: 'var(--mark-wash)' },
  '.cm-line .cm-vigil-var, .cm-line .cm-vigil-var *': { color: 'var(--mark) !important' },
  // completions (the action editor's client calls): a menu on the popover's surface, never CodeMirror's own
  '.cm-tooltip': {
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius)',
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
  },
  '.cm-tooltip.cm-vigil-complete': { overflow: 'hidden', boxShadow: 'var(--shadow-float, none)' },
  '.cm-tooltip.cm-vigil-complete > ul': { maxHeight: '280px', padding: '0.25rem 0', fontFamily: 'var(--etro-font-mono)' },
  '.cm-tooltip.cm-vigil-complete > ul > li': { padding: '0.125rem 0.75rem' },
  '.cm-tooltip.cm-vigil-complete > ul > li[aria-selected]': { backgroundColor: 'var(--selected)', color: 'var(--foreground)' },
  '.cm-completionMatchedText': { color: 'var(--mark)', fontWeight: '700', textDecoration: 'none' },
  '.cm-completionDetail': { marginLeft: '0.5rem', color: 'var(--muted-foreground)', fontStyle: 'normal' },
  '.cm-tooltip.cm-completionInfo': {
    maxWidth: '340px',
    padding: '0.5rem 0.75rem',
    color: 'var(--muted-foreground)',
    fontFamily: 'var(--font-sans, inherit)',
  },
  '.cm-vigil-info b': { color: 'var(--foreground)', fontFamily: 'var(--etro-font-mono)', fontWeight: '700' },
  '.cm-vigil-info p': { margin: '0.25rem 0 0' },
  '.cm-vigil-info ul': { margin: '0.5rem 0 0', padding: '0', listStyle: 'none' },
  '.cm-vigil-info li + li': { marginTop: '0.25rem' },
  '.cm-vigil-info code': { color: 'var(--foreground)', fontFamily: 'var(--etro-font-mono)' },
  // a diff marks what changed and nothing else: a changed line takes a tint, the words that changed in it the same
  // tint once more (the success ink as added, the destructive as removed; no stronger, or a highlighted number on it
  // falls under 4.5:1), never CodeMirror's own underlines
  '&.cm-merge-b .cm-changedLine': { backgroundColor: 'color-mix(in oklab, var(--success) 10%, transparent)' },
  '&.cm-merge-a .cm-changedLine, .cm-deletedChunk': { backgroundColor: 'color-mix(in oklab, var(--destructive) 10%, transparent)' },
  '&.cm-merge-b .cm-changedText': { borderRadius: SMALL_R, background: 'color-mix(in oklab, var(--success) 10%, transparent)' },
  '&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText': {
    borderRadius: SMALL_R,
    background: 'color-mix(in oklab, var(--destructive) 10%, transparent)',
  },
  '&.cm-merge-b .cm-changedLineGutter': { backgroundColor: 'var(--success)' },
  '&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter': { backgroundColor: 'var(--destructive)' },
  '.cm-collapsedLines': { background: 'var(--muted)', color: 'var(--muted-foreground)' },
});

/** whether <html> wears `dark` now: CodeMirror's own defaults (and its `&dark` rules) follow it */
const darkNow = () => document.documentElement.classList.contains('dark');
function onDarkChange(l: () => void) {
  const mo = new MutationObserver(l);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => mo.disconnect();
}
const useDark = () => useSyncExternalStore(onDarkChange, darkNow, () => false);

// `${{ secrets.NAME }}` (or `${{ secrets['/path/NAME'] }}`) uses a secret or plain value; `${VAR}` is compose's own
const varMark = Decoration.mark({ class: 'cm-vigil-var' });
const varMatcher = new MatchDecorator({
  regexp:
    /\$\{\{\s*secrets\s*(?:\.\s*[A-Za-z_][A-Za-z0-9_]*|\[\s*(['"])[A-Za-z0-9_.\/-]+\1\s*\])\s*\}\}|\$\{[A-Za-z_][A-Za-z0-9_]*(?::?[-?][^}]*)?\}/g,
  decoration: () => varMark,
});
const vars = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = varMatcher.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.decorations = varMatcher.updateDeco(u, this.decorations);
    }
  },
  { decorations: (v) => v.decorations },
);

/** marks a change that came from the page's value, not from typing */
const fromPage = Annotation.define<boolean>();

/** completions from a source, or from a module that gives one (loaded with the list: the action editor's) */
export type Completions = CompletionSource | { load: () => Promise<CompletionSource> };
/**
 * Completions from `source`, beside the language's own (TypeScript's locals and keywords stay): the source is added
 * to the editor's language data, never as an override.
 */
const completions = (c: Completions): Promise<Extension> =>
  Promise.all([import('@codemirror/autocomplete'), typeof c === 'function' ? c : c.load()]).then(
    ([{ autocompletion, completionKeymap }, source]) => [
      EditorState.languageData.of(() => [{ autocomplete: source }]),
      autocompletion({ icons: false, activateOnTyping: true, maxRenderedOptions: 80, tooltipClass: () => 'cm-vigil-complete' }),
      keymap.of(completionKeymap),
    ],
  );

interface BaseOptions {
  readOnly?: boolean;
  /** the latest onChange (a ref: the editor is made once, the page's handler changes every draw) */
  onChange?: { current: ((v: string) => void) | undefined };
  minHeight?: number;
}
/** the words an empty editor shows (a compartment of its own: they follow a switch of language) */
const placeholderOf = (words: string | undefined): Extension => (words ? cmPlaceholder(words) : []);
const base = (o: BaseOptions): Extension[] => [
  lineNumbers(),
  foldGutter(),
  highlightActiveLineGutter(),
  history(),
  drawSelection(),
  indentOnInput(),
  bracketMatching(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  syntaxHighlighting(highlight),
  vars,
  look,
  EditorView.lineWrapping,
  keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
  EditorView.updateListener.of((u) => {
    // only what the person typed: a new value from the page (fromPage) is not echoed back as an edit
    if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromPage))) o.onChange?.current?.(u.state.doc.toString());
  }),
  EditorView.theme({ '&': { minHeight: `${o.minHeight ?? 160}px` }, '.cm-scroller': { minHeight: `${o.minHeight ?? 160}px` } }),
];
const editable = (readOnly: boolean | undefined): Extension => [EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)];

/** the frame round an editor: Etro's field (a line that takes lavender under focus), the well's ground, mono type */
const frame = cn(
  'min-w-0 overflow-hidden rounded-md border border-input bg-background font-mono text-meta leading-5 transition-[border-color] duration-(--etro-dur-fade) ease-out',
);

export function CodeEditor(p: {
  value: string;
  onChange?: (v: string) => void;
  lang: Lang;
  readOnly?: boolean;
  placeholder?: string;
  minHeight?: number;
  label: string;
  className?: string;
  /** completions beside the language's own (the action editor's client calls), or a module to load them from */
  complete?: Completions;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChange = useRef(p.onChange);
  onChange.current = p.onChange;
  const parts = useRef<{
    lang: Compartment;
    complete: Compartment;
    editable: Compartment;
    dark: Compartment;
    placeholder: Compartment;
  } | null>(null);
  const dark = useDark();
  // the language worn: at once when it is loaded, else plain until its chunk arrives (the last asked for wins)
  const asked = useRef<Lang | undefined>(undefined);
  const wearLang = (l: Lang) => {
    asked.current = l;
    void langOf(l).then((ext) => {
      if (!view.current || asked.current !== l) return;
      view.current.dispatch({ effects: parts.current!.lang.reconfigure(ext) });
      view.current.contentDOM.dataset.language = l;
    });
  };

  // made once: what changes later reaches it through its compartments and the effects below
  useEffect(() => {
    const c = {
      lang: new Compartment(),
      complete: new Compartment(),
      editable: new Compartment(),
      dark: new Compartment(),
      placeholder: new Compartment(),
    };
    parts.current = c;
    const now = langNow(p.lang);
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: p.value,
        extensions: [
          c.complete.of([]),
          ...base({ onChange, minHeight: p.minHeight }),
          c.placeholder.of(placeholderOf(p.placeholder)),
          c.editable.of(editable(p.readOnly)),
          c.dark.of(EditorView.darkTheme.of(darkNow())),
          c.lang.of(now ?? []),
        ],
      }),
    });
    v.contentDOM.setAttribute('aria-label', p.label);
    // the language worn, on the content (`data-language`, once it is on: e2e/editor-check.mjs reads it)
    if (now) v.contentDOM.dataset.language = p.lang;
    view.current = v;
    if (!now) wearLang(p.lang);
    // the completion list in its own chunk; first in the editor's extensions, so its keys come first
    if (p.complete) void completions(p.complete).then((ext) => view.current?.dispatch({ effects: c.complete.reconfigure(ext) }));
    return () => {
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a new value from the page is not an edit: not echoed back, and not something undo takes back
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (p.value !== cur)
      v.dispatch({
        changes: { from: 0, to: cur.length, insert: p.value },
        annotations: [fromPage.of(true), Transaction.addToHistory.of(false)],
      });
  }, [p.value]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    wearLang(p.lang);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.lang]);
  useEffect(() => {
    view.current?.dispatch({ effects: parts.current!.editable.reconfigure(editable(p.readOnly)) });
  }, [p.readOnly]);
  useEffect(() => {
    view.current?.dispatch({ effects: parts.current!.dark.reconfigure(EditorView.darkTheme.of(dark)) });
  }, [dark]);
  useEffect(() => {
    view.current?.contentDOM.setAttribute('aria-label', p.label);
  }, [p.label]);
  const placeholderWas = useRef(p.placeholder);
  useEffect(() => {
    if (placeholderWas.current === p.placeholder) return;
    placeholderWas.current = p.placeholder;
    view.current?.dispatch({ effects: parts.current!.placeholder.reconfigure(placeholderOf(p.placeholder)) });
  }, [p.placeholder]);

  return (
    <div
      ref={host}
      data-slot="code-editor"
      data-readonly={p.readOnly ? '' : undefined}
      className={cn(frame, 'hover:border-mark-edge focus-within:border-mark data-readonly:hover:border-input', p.className)}
    />
  );
}

/** Two texts side by side, changes marked; the right side may be edited. The merge view (and the language) are loaded
 * when a diff is first drawn; a new text from the page reaches its side the way a new value reaches an editor. */
export function CodeDiff(p: { a: string; b: string; lang: Lang; onChange?: (v: string) => void; aLabel?: string; bLabel?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const onChange = useRef(p.onChange);
  onChange.current = p.onChange;
  const sides = useRef<{ a: EditorView; b: EditorView } | null>(null);
  const scheme = useRef(new Compartment());
  const dark = useDark();
  const aLabel = p.aLabel ?? t('parts.before');
  const bLabel = p.bLabel ?? t('parts.after');
  // the latest texts and names, for a view made after they changed
  const texts = useRef({ a: p.a, b: p.b, aLabel, bLabel });
  texts.current = { a: p.a, b: p.b, aLabel, bLabel };
  // each side's text has the name its head shows (a screen reader meets two text boxes), in the language worn
  const name = (s: { a: EditorView; b: EditorView }) => {
    s.a.contentDOM.setAttribute('aria-label', texts.current.aLabel);
    s.b.contentDOM.setAttribute('aria-label', texts.current.bLabel);
  };
  useEffect(() => {
    if (sides.current) name(sides.current);
  }, [aLabel, bLabel]);
  useEffect(() => {
    let gone = false;
    let mv: { a: EditorView; b: EditorView; destroy(): void } | undefined;
    void Promise.all([import('@codemirror/merge'), langOf(p.lang)]).then(([{ MergeView }, ext]) => {
      if (gone || !host.current) return;
      const look = () => scheme.current.of(EditorView.darkTheme.of(darkNow()));
      mv = new MergeView({
        parent: host.current,
        a: { doc: texts.current.a, extensions: [...base({}), editable(true), look(), ext] },
        b: { doc: texts.current.b, extensions: [...base({ onChange }), editable(!onChange.current), look(), ext] },
        collapseUnchanged: { margin: 3, minSize: 6 },
        gutter: true,
      });
      sides.current = mv;
      for (const side of [mv.a, mv.b]) side.contentDOM.dataset.language = p.lang;
      name(mv);
    });
    return () => {
      gone = true;
      mv?.destroy();
      sides.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.lang]);
  useEffect(() => {
    const s = sides.current;
    if (!s) return;
    const sync = (v: EditorView, text: string) => {
      const cur = v.state.doc.toString();
      if (text !== cur)
        v.dispatch({
          changes: { from: 0, to: cur.length, insert: text },
          annotations: [fromPage.of(true), Transaction.addToHistory.of(false)],
        });
    };
    sync(s.a, p.a);
    sync(s.b, p.b);
  }, [p.a, p.b]);
  useEffect(() => {
    const s = sides.current;
    if (!s) return;
    for (const v of [s.a, s.b]) v.dispatch({ effects: scheme.current.reconfigure(EditorView.darkTheme.of(dark)) });
  }, [dark]);
  return (
    <div data-slot="code-diff" className={cn(frame, 'focus-within:border-mark')}>
      <div className="grid min-h-7 grid-cols-2 items-center border-b border-border bg-muted px-4 font-sans text-meta font-medium text-muted-foreground">
        <span>{aLabel}</span>
        <span>{bLabel}</span>
      </div>
      <div ref={host} />
    </div>
  );
}
