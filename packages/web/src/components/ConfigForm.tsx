/**
 * Editing a resource's config: a draft over the saved config, what changed (only that is sent), and a save bar at the
 * foot of the page that says whether there is something to save, and what Core said if a save was refused. Every
 * resource page's Settings tab is built from this and the field helpers below.
 *
 *   const d = useDraft(r.full?.config)
 *   <FormSection title={t('…')} description={t('…')}>
 *     <TextRow d={d} k="branch" label={t('…')} mono />
 *     <BoolRow d={d} k="auto_pull" label={t('…')} line={t('…')} />
 *   </FormSection>
 *   <SaveBar dirty={d.dirty} count={Object.keys(d.changes).length} onSave={() => r.save(d.changes)} onReset={d.reset}
 *     conflict={d.conflictBar} />
 *
 * On a page whose resource the person may only read (lib/access `useCanChange()` false), every row shows its setting as a
 * value (View sees everything, read-only), the code editors are read-only, a page's own
 * controls inside a section are fenced (disabled), and the save bar is one quiet line: they learn it before they type.
 * A control unavailable just now for a reason (a switch that does not apply yet, Save with nothing to save) stays
 * focusable, aria-disabled, with its reason on hover and focus (components/why.tsx).
 */
import { createPortal } from 'react-dom';
import { CardHead, hasBody, useShellApi } from './page';
import { focusWhenScrollable } from '../lib/scroll-focus';
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { Button } from '@/etro/ui/button';
import { Input } from '@/etro/ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/etro/ui/input-group';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { TagInput } from '@/etro/ui/tag-input';
import { Textarea } from '@/etro/ui/textarea';
import { EyeIcon, EyeOffIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { ApprovalWaits } from '../lib/api';
import { saveRefusal, useSaveKey } from '../lib/saved';
import { useCanChange } from '../lib/access';
import { saving, stableText, takeIn, useOnSend, useTrackDraft, type DraftState } from '../lib/drafts';
import { send } from '../lib/draft-state';
import type { Lang } from './CodeEditor';
import { LazyCodeEditor } from './LazyCodeEditor';
import { useWork } from './use-work';
import { Why } from './why';
import { t, lower, fmt, locale } from '../i18n';

// ---------------------------------------------------------------- the draft

const same = (a: unknown, b: unknown) => stableText(a) === stableText(b);
const clone = <T,>(v: T): T => (v === undefined ? v : structuredClone(v));

/** What the save bar shows when the saved record changed under a draft: the fields, and the two ways out. */
export type DraftConflict = { fields?: string[]; keep: () => void; take: () => void };

export interface Draft<T extends Record<string, any> = Record<string, any>> {
  /** what the person has now */
  draft: T;
  set: <K extends keyof T>(k: K, v: T[K]) => void;
  /** the fields that differ from the saved config (only these are sent) */
  changes: Partial<T>;
  dirty: boolean;
  /** back to the saved config (Discard, and Take theirs) */
  reset: () => void;
  setDraft: (next: T | ((prev: T) => T)) => void;
  /** the fields saved elsewhere that the draft also changed (while it is unsaved) */
  conflict: string[];
  /** the conflict as the save bar takes it (`<SaveBar conflict={d.conflictBar}>`) */
  conflictBar: DraftConflict | undefined;
}

/**
 * A draft over a saved config that is read again every few seconds. The draft is the person's until they save or
 * discard it: a read of the same config changes nothing; a change saved elsewhere to a field they did not touch is
 * taken in; a change to a field they did touch keeps their words and sets `conflict` (the fields), which the save bar
 * shows with "Keep mine" and "Take theirs" (pass `conflict={d.conflictBar}`). It counts as an unsaved draft for the
 * leave guard (lib/drafts) while it lives. `saved` is compared by value: a new object with the same config is no change.
 */
export function useDraft<T extends Record<string, any>>(saved: T | undefined): Draft<T> {
  const key = saved === undefined ? undefined : stableText(saved);
  const [st, setSt] = useState<DraftState<T>>(() =>
    saved === undefined
      ? { key: undefined, base: undefined, draft: {} as T, conflict: [] }
      : takeIn({ key: undefined, base: undefined, draft: {} as T, conflict: [] }, saved, key!),
  );
  // a new read of the saved config, taken in before this draw shows anything (React draws again at once)
  let now = st;
  if (saved !== undefined && key !== st.key) {
    now = takeIn(st, saved, key!);
    setSt(now);
  }
  const changes: Partial<T> = {};
  if (saved !== undefined)
    for (const k of Object.keys(now.draft))
      if (!same(now.draft[k], saved[k])) (changes as Record<string, unknown>)[k] = clone(now.draft[k]);
  const dirty = Object.keys(changes).length > 0;
  useTrackDraft(dirty, () =>
    Object.entries(changes)
      .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`)
      .join('\n\n'),
  );
  useOnSend(() => setSt(send));
  const reset = () =>
    setSt((s) =>
      saved === undefined
        ? { ...s, conflict: [] }
        : { key, base: clone(saved) as Record<string, unknown>, draft: clone(saved), conflict: [] },
    );
  const conflict = dirty ? now.conflict.filter((k) => k in changes) : [];
  return {
    draft: now.draft,
    set: (k, v) => setSt((s) => ({ ...s, draft: { ...s.draft, [k]: v } })),
    changes,
    dirty,
    reset,
    setDraft: (next) => setSt((s) => ({ ...s, draft: typeof next === 'function' ? (next as (p: T) => T)(s.draft) : next })),
    conflict,
    conflictBar: conflict.length ? { fields: conflict, keep: () => setSt((s) => ({ ...s, conflict: [] })), take: reset } : undefined,
  };
}

// ---------------------------------------------------------------- the save bar

function conflictWords(fields?: string[]) {
  const n = fields?.length ?? 0;
  if (!n) return t('parts.savedElsewhereWhileYouEdited');
  return n === 1 ? t('parts.aFieldYouChangedWas') : t('parts.nFieldsYouChangedWere', { n });
}

function DraftDock({ active = true, children }: { active?: boolean; children: ReactNode }) {
  const host = useShellApi()?.draftHost;
  return active && host ? createPortal(children, host) : children;
}

export function DraftBar({
  kind,
  clean,
  active = true,
  children,
}: {
  kind: 'save' | 'commit';
  clean?: boolean;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <DraftDock active={active}>
      <div
        data-slot={kind === 'save' ? 'save-bar' : 'commit-bar'}
        data-clean={clean ? '' : undefined}
        className={cn(
          'mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-1 rounded-xl border p-1.5',
          active ? 'shadow-float' : 'mt-4',
          'transition-[background-color,border-color] duration-(--etro-dur-fade) ease-out',
          clean ? 'border-border bg-popover' : 'border-mark-line bg-[color-mix(in_oklab,var(--popover),var(--mark)_10%)]',
        )}
      >
        {children}
      </div>
    </DraftDock>
  );
}

/**
 * A form's save bar stays at the end of the form until the first edit, then follows the draft while it saves.
 * "No changes" and an unavailable Save while the draft is the saved record, the count and Discard once it is not, "Keep my
 * version" and "Take the other" when the record changed under it. On a page whose resource the person may only read, it
 * is one quiet line in its place instead. Save and Cmd/Ctrl-S share the same action. A refusal stays on the
 * bar until the next try. An `onSave` that ends with nothing saved (a review the person cancelled) resolves to
 * `NOTHING_DONE` (components/use-work): Save goes back to rest, with no done ring and no "Saved".
 */
export function SaveBar(p: {
  dirty: boolean;
  onSave: () => Promise<unknown>;
  onReset: () => void;
  count: number;
  label?: string;
  /** Details of pending changes, available beside the count before saving. */
  review?: ReactNode;
  conflict?: DraftConflict;
  /** why what is here cannot be saved yet (said at its field too): it stands on the bar, and Save waits */
  hold?: string;
}) {
  const canChange = useCanChange();
  // every save bar's draft is one the leave guard asks about
  useTrackDraft(p.dirty && canChange);
  /** what Core said when it refused the last save (cleared by the next try, or once nothing is left to save) */
  const [refused, setRefused] = useState('');
  const work = useWork();
  if (!p.dirty && refused) setRefused('');
  const save = async () => {
    if (work.working || p.hold) return;
    setRefused('');
    const r = await work.run(
      () => saving(p.onSave),
      (e) => e instanceof ApprovalWaits,
    );
    if (r.ok) return;
    setRefused(saveRefusal(r.error));
  };
  useSaveKey(
    () => p.dirty && canChange && !p.conflict,
    () => void save(),
  );
  if (!canChange)
    return (
      <DraftDock>
        <div role="note" className="mx-auto w-fit rounded-md bg-muted px-3 py-1.5 text-ui text-muted-foreground">
          {t('parts.youCanReadThisNot')}
        </div>
      </DraftDock>
    );
  const words = 'min-w-0 px-2 text-ui font-medium [overflow-wrap:anywhere]';
  return (
    <DraftBar kind="save" clean={!p.dirty} active={p.dirty || work.working || work.status === 'done'}>
      {!p.dirty ? (
        <span className={cn(words, 'text-muted-foreground')}>{t('parts.noChanges')}</span>
      ) : p.conflict ? (
        <>
          <span role="alert" className={cn(words, 'text-warning-text')}>
            {conflictWords(p.conflict.fields)}
          </span>
          <Button variant="ghost" size="sm" onClick={p.conflict.take}>
            {t('parts.takeTheirs')}
          </Button>
          <Button variant="outline" size="sm" onClick={p.conflict.keep}>
            {t('parts.keepMine')}
          </Button>
        </>
      ) : (
        <>
          <span
            ref={refused ? focusWhenScrollable : undefined}
            role={refused ? 'alert' : undefined}
            className={cn(
              words,
              p.hold
                ? 'text-warning-text'
                : refused
                  ? 'max-h-[min(6rem,20dvh)] max-w-[56ch] overflow-y-auto rounded-sm text-destructive-text focus-visible:focus-ring-inset'
                  : 'text-foreground',
            )}
          >
            {p.hold ?? (refused ? t('parts.notSavedWhy', { why: refused }) : t('parts.changesNotSaved', { n: p.count }))}
          </span>
          {p.review}
          <Button variant="ghost" size="sm" onClick={p.onReset}>
            {t('parts.discard')}
          </Button>
        </>
      )}
      {/* with a conflict, the person first keeps their words or takes the other; then Save */}
      {/* nothing to save: Save stays in the tab order, unavailable, and says so */}
      {!p.dirty || !p.conflict ? (
        <Why why={work.working ? undefined : !p.dirty ? t('parts.noChanges') : p.hold}>
          {/* nothing to save: a quiet button in the bar's muted words, whole (not faded to half, which left a filled
              Save unreadable in the dark theme); the accent fill once there is something to save */}
          <Button
            size="sm"
            variant={p.dirty || work.working ? 'default' : 'secondary'}
            className={p.dirty || work.working ? undefined : 'data-disabled:text-muted-foreground data-disabled:opacity-100'}
            working={work.working}
            seal={work.seal}
            onClick={() => void save()}
          >
            {work.working ? t('work.saving') : !p.dirty && work.status === 'done' ? t('parts.saved') : (p.label ?? t('parts.save'))}
          </Button>
        </Why>
      ) : null}
    </DraftBar>
  );
}

// ---------------------------------------------------------------- sections and rows

/** the fence round controls on a page the person may only read (`data-readonly` on it: `in-data-readonly:hidden`
 * hides what only edits: an Add, a ×, a grip) */
function Fence({ children }: { children?: ReactNode }) {
  const canChange = useCanChange();
  if (canChange) return <>{children}</>;
  return <Fenced>{children}</Fenced>;
}

/** what Etro draws as a span with a role: a disabled fieldset does not reach it */
const DRAWN = ':is([role=switch], [role=checkbox], [role=radio], [role=slider]):not(input, button)';
/**
 * A disabled fieldset for the native controls; the drawn ones are marked aria-disabled (they keep their place in the tab
 * order, so their state is still read out), and a press or a key that would change one stops here.
 */
function Fenced({ children }: { children?: ReactNode }) {
  const host = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const el = host.current!;
    const mark = () => {
      for (const x of el.querySelectorAll(`${DRAWN}:not([aria-disabled=true])`)) x.setAttribute('aria-disabled', 'true');
    };
    mark();
    const seen = new MutationObserver(mark);
    seen.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-disabled'] });
    return () => seen.disconnect();
  }, []);
  const stop = (e: SyntheticEvent) => {
    if (!(e.target as Element).closest(DRAWN)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <fieldset
      ref={host}
      disabled
      data-readonly=""
      className="contents [&_[aria-disabled=true]]:cursor-not-allowed [&_[role=switch]]:opacity-50"
      onPointerDownCapture={stop}
      onClickCapture={stop}
      onKeyDownCapture={(e) => {
        if (e.key === ' ' || e.key === 'Enter' || /^(Arrow|Page|Home|End)/.test(e.key)) stop(e);
      }}
    >
      {children}
    </fieldset>
  );
}

/**
 * A form section: a card with its title and a line under it, its rows divided by hairlines. Its head is a Section's
 * (page.tsx `CardHead`: the same offsets, its rule edge to edge), and the hairlines between its rows run edge to edge
 * too, as a table's rows do in a Section. A body that draws nothing just now (a closed Collapsible's content, which
 * Etro unmounts) leaves the head alone, unruled (styles/app.css, `data-form-body`), so a collapsed section is never a
 * rule over nothing; it needs nothing from the page. On a page the person may only read, the rows here show
 * values, and a page's own controls inside it are disabled, the native ones and those Etro draws (`Fence`).
 */
export function FormSection(p: {
  title?: ReactNode;
  description?: ReactNode;
  /** quiet words at the head's end */
  aside?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  id?: string;
}) {
  const body = hasBody(p.children);
  const end =
    p.aside || p.actions ? (
      <>
        {p.aside ? <span className="text-ui text-muted-foreground">{p.aside}</span> : null}
        {p.actions}
      </>
    ) : undefined;
  return (
    <section
      id={p.id}
      data-slot="form-section"
      className={cn('@container min-w-0 rounded-xl border border-border bg-card text-card-foreground', p.className)}
    >
      {p.title || p.description || end ? <CardHead title={p.title} description={p.description} actions={end} ruled={body} heading /> : null}
      {body ? (
        <div
          data-form-body=""
          className="grid pb-1 [&>*+*]:border-t [&>*+*]:border-border [&>fieldset>*+*]:border-t [&>fieldset>*+*]:border-border"
        >
          <Fence>{p.children}</Fence>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The same fence round an editor that is not a form section (a workflow's steps, an app's env): on a page the person
 * may only read, its controls are disabled (and what only edits can hide itself with `in-data-readonly:hidden`).
 */
export function ReadOnlyFence(p: { children?: ReactNode }) {
  return <Fence>{p.children}</Fence>;
}

/** the row's control's id, for its label (each row's own) */
const RowId = createContext<string | undefined>(undefined);
const useRowId = () => useContext(RowId);

/**
 * One setting: its label and help in the left third, its control in the right two thirds (one column of controls, never
 * a ragged right edge); under 700 px of card the label over its control. Every control in the column stops at one cap
 * (`max-w-2xl`, Tailwind's container token), whatever the row's layout: a field, a select, a code editor, a list of
 * tags and a block of fields end on the same edge, a narrower control (a switch) before it. `stack` gives each of its
 * parts a line of its own, as wide as the cap (a code editor, a long list, a block of fields); `dependent` steps in
 * under the row it hangs off: its label steps in beside a rule, its control stays in the column with the others
 * (stacked under 700 px, the whole row steps in). A label hyphenates in German alone (a long compound in a narrow
 * column); help text breaks at spaces in every language, and a long token in it breaks without a hyphen.
 */
export function FormRow(p: {
  label: ReactNode;
  description?: ReactNode;
  layout?: 'row' | 'stack';
  dependent?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <div
      data-slot="form-row"
      data-layout={p.layout ?? 'row'}
      data-dependent={p.dependent ? '' : undefined}
      className={cn(
        'grid min-w-0 gap-x-8 gap-y-2 px-5 py-3 @[700px]:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]',
        p.dependent && '@max-[700px]:ps-10',
        p.className,
      )}
    >
      {/* a long German label breaks at a syllable; help text at spaces (a hyphen inside a name, a command or a
          placeholder would read as another one); a token too long for the column breaks without a hyphen, never
          past it */}
      <div
        className={cn(
          'grid min-w-0 content-start gap-0.5 hyphens-manual wrap-break-word @[700px]:pt-1.5',
          p.dependent && 'border-s-2 border-border ps-3',
        )}
      >
        <label
          id={`${id}-label`}
          htmlFor={id}
          className="text-ui font-medium text-foreground [&:lang(de)]:hyphens-auto [&_:is(code,.font-mono)]:hyphens-manual"
        >
          {p.label}
        </label>
        {p.description ? <div className="max-w-[60ch] text-ui text-muted-foreground">{p.description}</div> : null}
      </div>
      {/* loose words in the column (a value, a Mono) are the form's size, as a field's are */}
      <div
        className={cn(
          'flex min-h-8 min-w-0 flex-wrap items-center gap-2 text-ui [&>*]:max-w-2xl',
          p.layout === 'stack' && 'flex-col items-stretch',
        )}
      >
        <RowId.Provider value={id}>{p.children}</RowId.Provider>
      </div>
    </div>
  );
}

type AnyDraft = { draft: Record<string, any>; set: (k: any, v: any) => void };

/**
 * A setting as its value, for someone who may only view it (View sees everything, its
 * settings shown as values, never as fields they cannot use). Nothing set says so.
 */
function Value({ children, mono, multiline }: { children?: ReactNode; mono?: boolean; multiline?: boolean }) {
  const set = children !== undefined && children !== null && children !== '';
  return (
    <span
      id={useRowId()}
      data-slot="form-value"
      className={cn(
        'min-w-0 py-1.5 text-ui break-words [overflow-wrap:anywhere]',
        set ? 'text-foreground' : 'text-muted-foreground',
        set && mono && 'font-mono',
        multiline && 'whitespace-pre-wrap',
      )}
    >
      {set ? children : t('forms.notSet')}
    </span>
  );
}

/**
 * A switch. `disabled` with `why`: unavailable just now, for that reason (it stays focusable, its reason said on hover
 * and focus, components/why.tsx); for someone who may only view it, its value in words.
 */
export function BoolRow(p: {
  d: AnyDraft;
  k: string;
  label: string;
  line?: ReactNode;
  disabled?: boolean;
  /** why it is unavailable now, when `disabled` */
  why?: string;
  dependent?: boolean;
}) {
  const canChange = useCanChange();
  const on = !!p.d.draft[p.k];
  return (
    <FormRow label={p.label} description={p.line} dependent={p.dependent}>
      {canChange ? (
        <RowSwitch checked={on} onChange={(v) => p.d.set(p.k, v)} disabled={p.disabled} why={p.why} />
      ) : (
        <Value>{on ? t('forms.on') : t('forms.off')}</Value>
      )}
    </FormRow>
  );
}
function RowSwitch(p: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; why?: string }) {
  const id = useRowId();
  // the row's label names it (Base UI's switch is a span: a label's `for` does not reach it)
  const named = id ? `${id}-label` : undefined;
  if (!p.disabled) return <Switch id={id} aria-labelledby={named} checked={p.checked} onCheckedChange={p.onChange} />;
  // unavailable now: read-only (focusable, unchanged by a press) and marked aria-disabled, with its reason
  return (
    <Why why={p.why} mode="readOnly">
      <Switch id={id} aria-labelledby={named} checked={p.checked} readOnly aria-disabled className="cursor-not-allowed opacity-50" />
    </Why>
  );
}

/**
 * A secret field's one reveal control: the eye at the field's end. `shown` is whether the field shows its text, `can`
 * whether the eye is drawn at all, `toggle(eye)` what a press does (it may ask for something first: the eye is the
 * origin of what it opens). A secret field takes `reveal={r}` (TextRow, RevealTextField) instead of `type="password"`:
 * never both an eye of the field's own and a control beside it.
 */
export type FieldReveal = { shown: boolean; can: boolean; toggle: (eye: HTMLElement) => void };

/** A text field (Etro's Input), the one every row and dialog here draws. */
export interface TextFieldProps {
  value: string;
  onInput: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  ariaLabel?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  autoComplete?: string;
  type?: 'text' | 'password' | 'url';
  /** Enter in the field (a dialog's main action) */
  onEnter?: () => void;
  maxLength?: number;
  autoFocus?: boolean;
  invalid?: boolean;
}

export function TextField(p: TextFieldProps) {
  const rowId = useRowId();
  return (
    <Input
      id={p.id ?? rowId}
      type={p.type ?? 'text'}
      value={p.value}
      onValueChange={(v) => p.onInput(String(v))}
      placeholder={p.placeholder}
      aria-label={p.ariaLabel}
      aria-invalid={p.invalid || undefined}
      disabled={p.disabled}
      autoComplete={p.autoComplete}
      maxLength={p.maxLength}
      autoFocus={p.autoFocus}
      spellCheck={p.mono ? false : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && p.onEnter) {
          e.preventDefault();
          p.onEnter();
        }
      }}
      className={cn(p.mono && 'font-mono', p.className)}
    />
  );
}

/**
 * A text field with `reveal` in place of a password field's own toggle (which only unmasks what is loaded, a stored
 * secret's ********): the input's type follows `reveal.shown`, and the eye is a button at the field's end, named
 * "Reveal …" / "Hide …".
 */
export function RevealTextField(p: TextFieldProps & { reveal: FieldReveal; what: string }) {
  const rowId = useRowId();
  const { reveal } = p;
  return (
    <InputGroup disabled={p.disabled} className={p.className}>
      <InputGroupInput
        id={p.id ?? rowId}
        type={reveal.shown ? 'text' : 'password'}
        value={p.value}
        onValueChange={(v) => p.onInput(String(v))}
        placeholder={p.placeholder}
        aria-label={p.ariaLabel}
        disabled={p.disabled}
        autoComplete={p.autoComplete}
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && p.onEnter) {
            e.preventDefault();
            p.onEnter();
          }
        }}
        className={cn(p.mono && 'font-mono')}
      />
      {reveal.can ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={t(reveal.shown ? 'parts.hideWhat' : 'parts.revealWhat', { what: p.what })}
            title={t(reveal.shown ? 'parts.hideWhat' : 'parts.revealWhat', { what: p.what })}
            disabled={p.disabled}
            onClick={(e) => reveal.toggle(e.currentTarget)}
          >
            {reveal.shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
          </InputGroupButton>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

export function TextRow(p: {
  d: AnyDraft;
  k: string;
  label: string;
  line?: ReactNode;
  placeholder?: string;
  mono?: boolean;
  type?: 'text' | 'password' | 'url';
  dependent?: boolean;
  wide?: boolean;
  reveal?: FieldReveal;
}) {
  const canChange = useCanChange();
  const value: string = p.d.draft[p.k] ?? '';
  const common = {
    value,
    onInput: (v: string) => p.d.set(p.k, v),
    placeholder: p.placeholder,
    mono: p.mono,
  };
  return (
    <FormRow label={p.label} description={p.line} layout={p.wide ? 'stack' : 'row'} dependent={p.dependent}>
      {canChange ? (
        p.reveal ? (
          <RevealTextField {...common} reveal={p.reveal} what={lower(p.label)} />
        ) : (
          <TextField {...common} type={p.type} />
        )
      ) : (
        <SecretValue
          value={value}
          mono={p.mono}
          masked={p.reveal ? !p.reveal.shown : p.type === 'password'}
          reveal={p.reveal}
          what={lower(p.label)}
        />
      )}
    </FormRow>
  );
}

/** a value someone may only view; a secret one masked, with its eye where they may look at it */
function SecretValue(p: { value: string; mono?: boolean; masked: boolean; reveal?: FieldReveal; what: string }) {
  const words = p.reveal ? t(p.reveal.shown ? 'parts.hideWhat' : 'parts.revealWhat', { what: p.what }) : '';
  return (
    <span className="flex min-w-0 items-center gap-1">
      <Value mono={p.mono}>{p.value && p.masked ? '••••••••' : p.value}</Value>
      {p.reveal?.can && p.value ? (
        // a span with the button's role and keys: the read-only fence's disabled fieldset reaches every <button> in it,
        // and looking at a secret is allowed to someone who may only view
        <Button
          variant="ghost"
          size="icon-sm"
          nativeButton={false}
          render={<span />}
          aria-label={words}
          title={words}
          onClick={(e) => p.reveal!.toggle(e.currentTarget)}
        >
          {p.reveal.shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
        </Button>
      ) : null}
    </span>
  );
}

export function NumberRow(p: {
  d: AnyDraft;
  k: string;
  label: string;
  line?: ReactNode;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  dependent?: boolean;
}) {
  const canChange = useCanChange();
  const value: number | undefined = p.d.draft[p.k];
  return (
    <FormRow label={p.label} description={p.line} dependent={p.dependent}>
      {canChange ? (
        <>
          <RowNumber value={value ?? 0} onChange={(v) => p.d.set(p.k, v ?? 0)} min={p.min} max={p.max} step={p.step} />
          {p.suffix ? <span className="text-ui text-muted-foreground">{p.suffix}</span> : null}
        </>
      ) : (
        <Value>
          {value === undefined || value === null ? undefined : (
            <>
              <span className="tabular-nums">{fmt().number(value)}</span> {p.suffix}
            </>
          )}
        </Value>
      )}
    </FormRow>
  );
}
function RowNumber(p: { value: number; onChange: (v: number | null) => void; min?: number; max?: number; step?: number }) {
  return (
    // in the person's language ("4.096" in German), not the browser's
    <NumberField
      id={useRowId()}
      locale={locale()}
      value={p.value}
      onValueChange={p.onChange}
      min={p.min}
      max={p.max}
      step={p.step}
      className="w-40"
    >
      <NumberFieldGroup>
        <NumberFieldDecrement />
        <NumberFieldInput />
        <NumberFieldIncrement />
      </NumberFieldGroup>
    </NumberField>
  );
}

export function SelectRow<T extends string>(p: {
  d: AnyDraft;
  k: string;
  label: string;
  line?: ReactNode;
  options: { value: T; label: string }[];
  dependent?: boolean;
}) {
  const canChange = useCanChange();
  const value = p.d.draft[p.k] as T;
  return (
    <FormRow label={p.label} description={p.line} dependent={p.dependent}>
      {canChange ? (
        <RowSelect value={value} onChange={(v) => p.d.set(p.k, v)} options={p.options} />
      ) : (
        <Value>{p.options.find((o) => o.value === value)?.label ?? value}</Value>
      )}
    </FormRow>
  );
}
function RowSelect<T extends string>(p: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  const id = useRowId();
  return (
    <Select<T> items={p.options} value={p.value ?? null} onValueChange={(v) => v !== null && p.onChange(v)}>
      <SelectTrigger id={id} className="w-full min-w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {p.options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A list of short values as chips (links, arguments, mounts); `suggestions` are offered under it, a press adds one. */
export function ListRow(p: {
  d: AnyDraft;
  k: string;
  label: string;
  line?: ReactNode;
  placeholder?: string;
  suggestions?: string[];
  dependent?: boolean;
}) {
  const canChange = useCanChange();
  const value: string[] = p.d.draft[p.k] ?? [];
  const offer = (p.suggestions ?? []).filter((s) => !value.includes(s));
  if (!canChange)
    return (
      <FormRow label={p.label} description={p.line} dependent={p.dependent}>
        {value.length ? (
          <ul className="flex min-w-0 flex-wrap gap-1 py-1">
            {value.map((x, i) => (
              <li key={`${i}:${x}`} className="max-w-full rounded-sm bg-muted px-1.5 font-mono text-ui break-all text-foreground">
                {x}
              </li>
            ))}
          </ul>
        ) : (
          <Value />
        )}
      </FormRow>
    );
  return (
    <FormRow label={p.label} description={p.line} dependent={p.dependent}>
      <div className="grid w-full gap-1.5">
        <RowTags value={value} onChange={(v) => p.d.set(p.k, v)} placeholder={p.placeholder ?? t('parts.addOne')} label={p.label} />
        {offer.length ? (
          <div className="flex flex-wrap gap-1">
            {offer.map((s) => (
              <Button key={s} variant="ghost" size="xs" className="font-mono" onClick={() => p.d.set(p.k, [...value, s])}>
                + {s}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </FormRow>
  );
}
function RowTags(p: { value: string[]; onChange: (v: string[]) => void; placeholder: string; label: string }) {
  return <TagInput id={useRowId()} value={p.value} onValueChange={p.onChange} placeholder={p.placeholder} aria-label={p.label} />;
}

/** A setting written as code (a command, a file): the editor takes the row's whole width; `path` edits a field inside
 * an object setting (`k="healthcheck" path={['test']}`). */
export function CodeRow(p: {
  d: AnyDraft;
  k: string;
  label: string;
  line?: ReactNode;
  lang: Lang;
  placeholder?: string;
  minHeight?: number;
  path?: string[];
}) {
  const canChange = useCanChange();
  const get = () => ((p.path ? p.path.reduce((o: any, x) => o?.[x], p.d.draft[p.k]) : p.d.draft[p.k]) ?? '') as string;
  const put = (v: string) => {
    if (!p.path) return p.d.set(p.k, v);
    const cur = clone(p.d.draft[p.k] ?? {});
    let o = cur;
    for (const x of p.path.slice(0, -1)) o = o[x] ??= {};
    o[p.path[p.path.length - 1]!] = v;
    p.d.set(p.k, cur);
  };
  return (
    <FormRow label={p.label} description={p.line} layout="stack">
      <LazyCodeEditor
        label={p.label}
        lang={p.lang}
        value={get()}
        onChange={put}
        placeholder={p.placeholder}
        minHeight={p.minHeight ?? 96}
        readOnly={!canChange}
        className="w-full"
      />
    </FormRow>
  );
}

export function LongTextRow(p: { d: AnyDraft; k: string; label: string; line?: ReactNode; placeholder?: string }) {
  const canChange = useCanChange();
  const value: string = p.d.draft[p.k] ?? '';
  return (
    <FormRow label={p.label} description={p.line}>
      {canChange ? (
        <RowText value={value} onChange={(v) => p.d.set(p.k, v)} placeholder={p.placeholder} />
      ) : (
        <Value mono multiline>
          {value}
        </Value>
      )}
    </FormRow>
  );
}
function RowText(p: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <Textarea
      id={useRowId()}
      value={p.value}
      onValueChange={(v) => p.onChange(String(v))}
      placeholder={p.placeholder}
      minRows={2}
      maxRows={8}
      spellCheck={false}
      className="font-mono"
    />
  );
}
