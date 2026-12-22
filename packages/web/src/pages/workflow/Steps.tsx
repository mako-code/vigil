/**
 * A workflow's steps, edited: each step a card in an ordered list (dragged by its grip, Space then the arrows on a step,
 * or Alt+↑ and Alt+↓ inside it), its kind, its name, May fail and Runs, and More (duplicate, remove); a call is a form
 * (what it runs, on one thing or every match of a pattern), a script the code editor with the client's completions, a
 * checkout a form with its commands, a group its own steps. Beside them its inputs and, with a script, what a script
 * can call. The save bar under them. "Last run" shows the latest run step by step instead (a run that starts takes the
 * stage); the editor stays mounted under it, so a run never costs unsaved edits.
 */
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { matchesPattern, type ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '@/etro/ui/combobox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { Kbd } from '@/etro/ui/kbd';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { ReorderItem, ReorderList } from '@/etro/ui/reorder-list';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { toast } from '@/etro/ui/toast';
import {
  BranchIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  HistoryIcon,
  MoreVerticalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
  WorkflowIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { useList, useUser, type UpdateItem } from '../../lib/store';
import { useRead } from '../../lib/reads';
import { useCanChange } from '../../lib/access';
import { ago, duration, opWords } from '../../lib/format';
import { kindName } from '../../lib/kinds';
import { Columns, Section } from '../../components/page';
import { FormRow, ReadOnlyFence, SaveBar, TextField, useDraft } from '../../components/ConfigForm';
import { CodeEditor } from '../../components/CodeEditor';
import { WorkflowRun } from '../../components/WorkflowRun';
import {
  blank,
  kindWords,
  leavesOf,
  META,
  STARTER,
  stepWords,
  type CallStep,
  type CheckoutStep,
  type Group,
  type Input,
  type Leaf,
  type ScriptStep,
  type Step,
  type StepKind,
  type WorkflowConfig,
} from './model';
import { StepTile } from './Overview';
import { locale, t } from '../../i18n';

// the client's completions with the editor's list, loaded when the editor shows (not with the page)
const vigilCompletions = { load: () => import('../../components/vigil-completions').then((m) => m.vigilCompletions) };

const KIND_ICON = { call: PlayIcon, script: CodeIcon, checkout: BranchIcon, parallel: WorkflowIcon } as const;

/** a draft's change to its steps */
type Edit<T> = (fn: (x: T) => T) => void;

export function StepsTab(p: { c: WorkflowConfig; runs: UpdateItem[]; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const latest = p.runs[0];
  const live = latest && latest.status !== 'Complete' ? latest : undefined;
  const [mode, setMode] = useState<'edit' | 'run'>(live ? 'run' : 'edit');
  // a run that starts takes the stage
  const [seenLive, setSeenLive] = useState(live?.id);
  if (live?.id !== seenLive) {
    setSeenLive(live?.id);
    if (live) setMode('run');
  }
  const showRun = mode === 'run' && !!latest;
  return (
    <div className="grid gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <SegmentedControl
          aria-label={t('workflow.show')}
          size="sm"
          value={showRun ? 'run' : 'edit'}
          onValueChange={(v) => setMode(v as 'edit' | 'run')}
        >
          <SegmentedControlItem value="edit">
            <PencilIcon aria-hidden="true" />
            {t('workflow.steps')}
          </SegmentedControlItem>
          <SegmentedControlItem value="run" disabled={!latest}>
            {live ? <PlayIcon aria-hidden="true" /> : <HistoryIcon aria-hidden="true" />}
            {live ? t('workflow.runningNow') : t('workflow.lastRun')}
          </SegmentedControlItem>
        </SegmentedControl>
        {showRun && latest ? (
          <span className="text-ui text-muted-foreground">
            {t('workflow.ranAgoBy', { live: live ? 'yes' : 'no', ago: ago(latest.start_ts), who: latest.operator_name ?? latest.operator })}
            {latest.status === 'Complete' && latest.end_ts
              ? ` ${t('workflow.tookDuration', { duration: duration(latest.end_ts - latest.start_ts) })}`
              : ''}
          </span>
        ) : null}
      </div>
      {/* the editor stays mounted under the run view: a run never costs unsaved edits */}
      <StepEditor c={p.c} save={p.save} hidden={showRun} />
      {showRun && latest ? (
        <Section title={live ? t('workflow.theRunUnderWay') : t('workflow.theLastRun')}>
          <WorkflowRun id={latest.id} />
        </Section>
      ) : null}
    </div>
  );
}

/** Stable keys for rows that move: one per row, kept through moves, adds and removals (never a row's index). */
function useRowKeys(n: number) {
  const keys = useRef<string[]>([]);
  const seq = useRef(0);
  const ks = keys.current;
  while (ks.length < n) ks.push(`r${++seq.current}`);
  if (ks.length > n) ks.length = n;
  return {
    keys: ks,
    fresh: () => `r${++seq.current}`,
    set: (next: string[]) => {
      keys.current = next;
    },
  };
}

function StepEditor(p: { c: WorkflowConfig; save: (c: Record<string, unknown>) => Promise<unknown>; hidden?: boolean }) {
  const d = useDraft<{ steps: Step[]; inputs: Input[] }>({ steps: p.c.steps ?? [], inputs: p.c.inputs ?? [] });
  const steps = d.draft.steps ?? [];
  const user = useUser();
  const admin = !!user?.admin;
  const canChange = useCanChange();
  const rk = useRowKeys(steps.length);
  const setSteps = (fn: (xs: Step[]) => Step[]) => d.setDraft((x) => ({ ...x, steps: fn(x.steps ?? []) }));
  const add = (kind: StepKind) => {
    rk.set([...rk.keys, rk.fresh()]);
    setSteps((xs) => [...xs, blank(kind)]);
  };
  const remove = (i: number) => {
    rk.set(rk.keys.filter((_, j) => j !== i));
    setSteps((xs) => xs.filter((_, j) => j !== i));
  };
  const duplicate = (i: number) => {
    const ks = [...rk.keys];
    ks.splice(i + 1, 0, rk.fresh());
    rk.set(ks);
    setSteps((xs) => {
      const out = [...xs];
      out.splice(i + 1, 0, structuredClone(xs[i]!));
      return out;
    });
  };
  /** the steps in the order of `next` (the keys as the list now has them) */
  const reorder = (next: string[]) => {
    const at = new Map(rk.keys.map((k, i) => [k, i]));
    rk.set(next);
    setSteps((xs) => next.map((k) => xs[at.get(k)!]!));
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= steps.length) return;
    const ks = [...rk.keys];
    const [k] = ks.splice(from, 1);
    ks.splice(to, 0, k!);
    reorder(ks);
  };
  const keyMove = (e: KeyboardEvent, i: number) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
  };
  const hasScript = leavesOf(steps).some((s) => s.kind === 'script');
  const card = (s: Step, i: number) => (
    <StepCard
      s={s}
      i={i}
      admin={admin}
      edit={(fn) => setSteps((xs) => xs.map((x, j) => (j === i ? fn(x) : x)))}
      onDuplicate={() => duplicate(i)}
      onRemove={() => remove(i)}
      onKey={(e) => keyMove(e, i)}
    />
  );
  return (
    <div hidden={p.hidden} className="grid gap-4">
      <Columns
        main={
          <ReadOnlyFence>
            {canChange ? (
              <ReorderList
                values={rk.keys}
                onReorder={reorder}
                getLabel={(k) => stepWords(steps[rk.keys.indexOf(k)] ?? blank('call'))}
                label={t('workflow.steps')}
                hint={steps.length > 1 ? t('workflow.dragAStep') : null}
              >
                {rk.keys.map((k, i) => (
                  // Move up and Move down stand in the card's top corner, beside the first line, which leaves them room: laid
                  // over the card's whole height, as Etro has them, they cover what a step's body has at its right edge
                  <ReorderItem
                    key={k}
                    value={k}
                    className="items-start [&>[data-slot=reorder-move]]:inset-y-auto [&>[data-slot=reorder-move]]:top-2.5"
                  >
                    {card(steps[i]!, i)}
                  </ReorderItem>
                ))}
              </ReorderList>
            ) : (
              <ol aria-label={t('workflow.steps')} className="grid gap-2">
                {steps.map((s, i) => (
                  <li key={rk.keys[i]} className="rounded-xl border border-border bg-card px-4 py-3">
                    {card(s, i)}
                  </li>
                ))}
              </ol>
            )}
            {!steps.length ? (
              <p className="rounded-xl border border-dashed border-border px-5 py-4 text-ui text-muted-foreground">
                {t('workflow.noStepsLine')}
              </p>
            ) : null}
            {canChange ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => add('call')}>
                  <PlusIcon aria-hidden="true" />
                  {t('workflow.addACall')}
                </Button>
                {admin ? (
                  <Button variant="outline" onClick={() => add('script')}>
                    <CodeIcon aria-hidden="true" />
                    {t('workflow.addAScript')}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => add('checkout')}>
                  <BranchIcon aria-hidden="true" />
                  {t('workflow.addACheckout')}
                </Button>
                <Button variant="outline" onClick={() => add('parallel')}>
                  <WorkflowIcon aria-hidden="true" />
                  {t('workflow.addAGroup')}
                </Button>
              </div>
            ) : null}
          </ReadOnlyFence>
        }
        side={
          <>
            <InputsCard inputs={d.draft.inputs ?? []} edit={(fn) => d.setDraft((x) => ({ ...x, inputs: fn(x.inputs ?? []) }))} />
            {hasScript ? <ClientReference /> : null}
          </>
        }
      />
      {/* outside the editor: unsaved steps stay in sight while the run view shows */}
      <SaveBar
        dirty={d.dirty}
        count={Object.keys(d.changes).length}
        onReset={d.reset}
        conflict={d.conflictBar}
        onSave={() => p.save(d.changes)}
      />
    </div>
  );
}

/** A step's switch with its words beside it. */
function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-ui">
      <span className="text-muted-foreground">{label}</span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
    </span>
  );
}

/** One step as a card: its place, its kind, its name, May fail and Runs, More; then what it is told. */
function StepCard(p: {
  s: Step;
  i: number;
  admin: boolean;
  edit: Edit<Step>;
  onDuplicate: () => void;
  onRemove: () => void;
  onKey: (e: KeyboardEvent) => void;
}) {
  const { s } = p;
  const I = KIND_ICON[s.kind];
  const put = (patch: Partial<Step>) => p.edit((x) => ({ ...x, ...patch }) as Step);
  return (
    <section
      aria-label={t('workflow.stepNName', { n: p.i + 1, name: stepWords(s) })}
      data-kind={s.kind}
      onKeyDown={p.onKey}
      className={cn('grid min-w-0 gap-3', !s.enabled && 'opacity-70')}
    >
      {/* on a phone: its place, its kind and More on the first line, before Move up and Move down; the name, then May
          fail and Runs, each a line under it */}
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 sm:pe-14">
        <span className="grid size-6 shrink-0 place-items-center rounded-md border border-border font-mono text-meta tabular-nums">
          {p.i + 1}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-ui text-muted-foreground">
          <I aria-hidden="true" className="size-4" />
          {kindWords(s.kind)}
        </span>
        <TextField
          ariaLabel={t('workflow.stepName')}
          value={s.name}
          onInput={(v) => put({ name: v })}
          placeholder={stepWords({ ...s, name: '' })}
          className="h-8 min-w-40 flex-1 max-sm:order-2 max-sm:basis-full"
        />
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2 max-sm:order-3">
          <Toggle label={t('workflow.mayFail')} checked={s.continue_on_error} onChange={(v) => put({ continue_on_error: v })} />
          <Toggle label={t('workflow.stepOnShort')} checked={s.enabled} onChange={(v) => put({ enabled: v })} />
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('workflow.moreForStep', { name: stepWords(s) })}
                className="in-data-readonly:hidden max-sm:order-1 max-sm:ms-auto max-sm:me-13"
              />
            }
          >
            <MoreVerticalIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={p.onDuplicate}>
              <CopyIcon aria-hidden="true" />
              {t('workflow.duplicateStep')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={p.onRemove}>
              <TrashIcon aria-hidden="true" />
              {t('workflow.removeStep')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      {s.kind === 'parallel' ? (
        <GroupBody g={s} admin={p.admin} edit={p.edit as Edit<Group>} />
      ) : (
        <LeafBody s={s} edit={p.edit as Edit<Leaf>} />
      )}
    </section>
  );
}

/** A group's steps, each a compact card, and the way to add one. */
function GroupBody({ g, admin, edit }: { g: Group; admin: boolean; edit: Edit<Group> }) {
  const editKid =
    (j: number): Edit<Leaf> =>
    (fn) =>
      edit((x) => ({ ...x, steps: x.steps.map((c, k) => (k === j ? fn(c) : c)) }));
  const add = (kind: Leaf['kind']) => edit((x) => ({ ...x, steps: [...x.steps, blank(kind) as Leaf] }));
  return (
    <div className="grid gap-2">
      <p className="text-meta text-muted-foreground">{t('workflow.groupLine')}</p>
      {g.steps.map((c, j) => {
        const I = KIND_ICON[c.kind];
        const put = (patch: Partial<Leaf>) => editKid(j)((x) => ({ ...x, ...patch }) as Leaf);
        return (
          <div key={j} className={cn('grid gap-3 rounded-lg border border-border bg-background px-3 py-3', !c.enabled && 'opacity-70')}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-ui text-muted-foreground">
                <I aria-hidden="true" className="size-4" />
                {kindWords(c.kind)}
              </span>
              <TextField
                ariaLabel={t('workflow.stepName')}
                value={c.name}
                onInput={(v) => put({ name: v })}
                placeholder={stepWords({ ...c, name: '' })}
                className="h-8 min-w-40 flex-1"
              />
              <Toggle label={t('workflow.mayFail')} checked={c.continue_on_error} onChange={(v) => put({ continue_on_error: v })} />
              <Toggle label={t('workflow.stepOnShort')} checked={c.enabled} onChange={(v) => put({ enabled: v })} />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('workflow.removeStep')}
                className="in-data-readonly:hidden"
                onClick={() => edit((x) => ({ ...x, steps: x.steps.filter((_, k) => k !== j) }))}
              >
                <CloseIcon aria-hidden="true" />
              </Button>
            </div>
            <LeafBody s={c} edit={editKid(j)} />
          </div>
        );
      })}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="w-fit in-data-readonly:hidden" />}>
          <PlusIcon aria-hidden="true" />
          {t('workflow.addToTheGroup')}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={() => add('call')}>
            <PlayIcon aria-hidden="true" />
            {t('workflow.kindCall')}
          </DropdownMenuItem>
          {admin ? (
            <DropdownMenuItem onClick={() => add('script')}>
              <CodeIcon aria-hidden="true" />
              {t('workflow.kindScript')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => add('checkout')}>
            <BranchIcon aria-hidden="true" />
            {t('workflow.kindCheckout')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** What a call, a script or a checkout is told: a form, or the code editor. */
function LeafBody({ s, edit }: { s: Leaf; edit: Edit<Leaf> }) {
  if (s.kind === 'call') return <CallBody s={s} edit={edit as Edit<CallStep>} />;
  if (s.kind === 'script') return <ScriptBody s={s} edit={edit as Edit<ScriptStep>} />;
  return <CheckoutBody s={s} edit={edit as Edit<CheckoutStep>} />;
}

type Opt = { value: string; label: string; hint?: string };

/** A choice from many, found by typing (an execution, a server, an app). */
function Pick({
  items,
  value,
  onChange,
  label,
  placeholder,
  className,
}: {
  items: Opt[];
  value: string | undefined;
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  const chosen = items.find((o) => o.value === value) ?? null;
  return (
    <Combobox<Opt>
      items={items}
      value={chosen}
      onValueChange={(v) => v && onChange((v as Opt).value)}
      itemToStringLabel={(o: Opt) => o.label}
    >
      <ComboboxInput aria-label={label} placeholder={placeholder} showClear={false} className={cn('min-w-48', className)} />
      <ComboboxContent>
        <ComboboxEmpty>{t('workflow.nothingByThatName')}</ComboboxEmpty>
        <ComboboxList>
          {(o: Opt) => (
            <ComboboxItem key={o.value} value={o}>
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.hint ? <span className="ms-auto me-5 font-mono text-meta text-muted-foreground">{o.hint}</span> : null}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/** A number with its unit after it. */
function Num({
  label,
  value,
  onChange,
  step,
  unit,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  unit: string;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <NumberField locale={locale()} value={value} onValueChange={(v) => onChange(v ?? 0)} min={0} step={step} className="w-40">
        <NumberFieldGroup>
          <NumberFieldDecrement />
          <NumberFieldInput aria-label={label} />
          <NumberFieldIncrement />
        </NumberFieldGroup>
      </NumberField>
      <span className="text-ui text-muted-foreground">{unit}</span>
    </span>
  );
}

const GROUP_ORDER = ['App', 'Build', 'Workflow', 'Blueprint', 'Server', 'Swarm', 'NotificationChannel', 'Sandbox', 'System'];

/** every execution a call can run, by what it acts on ("App: Deploy"), the ones only an admin may run for admins */
function useExecOptions(admin: boolean): Opt[] {
  return useMemo(
    () =>
      Object.entries(META)
        .filter(([, m]) => !m.admin || admin)
        .map(([name, m]) => ({ name, m }))
        .sort((a, b) => GROUP_ORDER.indexOf(a.m.target) - GROUP_ORDER.indexOf(b.m.target))
        .map(({ name, m }) => ({
          value: name,
          // "Deploy" alone is ambiguous in the field: say what it acts on
          label: m.target === 'System' ? opWords(name) : `${kindName(m.target)}: ${opWords(name)}`,
          hint: name,
        })),
    [admin],
  );
}

/** "3 match: web, api, db…" for a pattern, or that nothing matches yet */
const matchWords = (names: string[]) =>
  names.length
    ? t('workflow.matchList', { n: names.length, names: names.slice(0, 4).join(', '), more: names.length > 4 ? '…' : '' })
    : t('workflow.nothingMatchesYet');

function CallBody({ s, edit }: { s: CallStep; edit: Edit<CallStep> }) {
  const user = useUser();
  const options = useExecOptions(!!user?.admin);
  const meta = META[s.call];
  const target = meta && meta.target !== 'System' ? (meta.target as ResourceType) : undefined;
  const list = useList(target ?? 'App');
  const many = typeof s.targets === 'string' && s.targets !== '';
  const setParam = (k: string, v: unknown) => edit((x) => ({ ...x, params: { ...x.params, [k]: v } }));
  const setCall = (call: string) =>
    edit((x) => ({ ...x, call, params: call === 'Sleep' ? { duration_ms: 1000 } : META[call]?.batch ? { pattern: '' } : {}, targets: '' }));
  const pat = String(s.targets || (meta?.batch ? (s.params?.pattern ?? '') : ''));
  const matches = !target || !pat.trim() || pat.includes('${{') ? [] : list.filter((r) => matchesPattern(r.name, pat)).map((r) => r.name);
  const ref = meta?.key ? String(s.params?.[meta.key] ?? '') : '';
  const one = ref ? (list.find((r) => r.id === ref || r.name === ref)?.id ?? ref) : undefined;
  const pick = !!(target && meta?.key && !meta.batch);
  let where: ReactNode;
  if (s.call === 'Sleep')
    where =
      typeof s.params?.duration_ms === 'string' ? (
        <label className="grid gap-1">
          <TextField
            ariaLabel={t('workflow.wait')}
            value={String(s.params.duration_ms)}
            onInput={(v) => setParam('duration_ms', /^\d+$/.test(v) ? Number(v) : v)}
            mono
          />
          <span className="text-meta text-muted-foreground">{t('workflow.fromAnInput')}</span>
        </label>
      ) : (
        <Num
          label={t('workflow.wait')}
          value={Number(s.params?.duration_ms ?? 0)}
          onChange={(v) => setParam('duration_ms', v)}
          step={500}
          unit="ms"
        />
      );
  else if (meta?.batch)
    where = (
      <span className="grid min-w-0 gap-1">
        <TextField
          ariaLabel={t('workflow.namesToMatch')}
          value={String(s.params?.pattern ?? '')}
          onInput={(v) => setParam('pattern', v)}
          placeholder={t('workflow.patternExample')}
          mono
        />
        <span className="text-meta text-muted-foreground">{matchWords(matches)}</span>
      </span>
    );
  else if (pick && target)
    where = (
      <span className="grid min-w-0 gap-2">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label={t('workflow.runsOn')}
            size="sm"
            value={many ? 'many' : 'one'}
            onValueChange={(v) => edit((x) => ({ ...x, targets: v === 'many' ? x.targets || '*' : '' }))}
          >
            <SegmentedControlItem value="one">{kindName(target)}</SegmentedControlItem>
            <SegmentedControlItem value="many">{t('workflow.everyMatch')}</SegmentedControlItem>
          </SegmentedControl>
          {many ? null : (
            <Pick
              items={list.map((r) => ({ value: r.id, label: r.name }))}
              value={one}
              onChange={(v) => setParam(meta!.key!, v)}
              label={kindName(target)}
              placeholder={t('workflow.pickA', { type: target })}
              className="flex-1"
            />
          )}
        </span>
        {many ? (
          <span className="grid min-w-0 gap-1">
            <TextField
              ariaLabel={t('workflow.namesToMatch')}
              value={s.targets}
              onInput={(v) => edit((x) => ({ ...x, targets: v }))}
              placeholder={t('workflow.patternExample')}
              mono
            />
            <span className="text-meta text-muted-foreground">
              {s.targets.includes('${{') ? t('workflow.fromAnInput') : matchWords(matches)}
            </span>
          </span>
        ) : null}
        {meta?.container ? (
          <TextField
            ariaLabel={t('workflow.container')}
            value={String(s.params?.container ?? '')}
            onInput={(v) => setParam('container', v)}
            placeholder={t('workflow.container')}
            mono
          />
        ) : null}
        {/* an app's deploy: every time, or only when its files, environment or images changed since the last */}
        {s.call === 'DeployApp' ? (
          <Toggle
            label={t('workflow.onlyIfChanged')}
            checked={!!s.params?.only_if_changed}
            onChange={(v) => setParam('only_if_changed', v || undefined)}
          />
        ) : null}
      </span>
    );
  else where = <span className="text-ui text-muted-foreground">{meta?.target === 'System' ? t('workflow.coreWide') : ''}</span>;
  return (
    // on a phone the tile beside what it runs (never a line of its own), what it is told under both
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-3 sm:grid-cols-[auto_minmax(12rem,18rem)_minmax(0,1fr)]">
      <StepTile s={s} />
      <Pick
        items={options}
        value={s.call}
        onChange={setCall}
        label={t('workflow.whatItRuns')}
        placeholder={t('workflow.pickAnExecution')}
      />
      <div className="col-span-2 min-w-0 sm:col-span-1">{where}</div>
    </div>
  );
}

function ScriptBody({ s, edit }: { s: ScriptStep; edit: Edit<ScriptStep> }) {
  const canChange = useCanChange();
  return (
    <div className="grid min-w-0 gap-2">
      <CodeEditor
        label={t('workflow.theScript')}
        lang="ts"
        value={s.source ?? ''}
        onChange={(v) => edit((x) => ({ ...x, source: v }))}
        readOnly={!canChange}
        placeholder={STARTER}
        minHeight={120}
        complete={vigilCompletions}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[70ch] text-meta text-muted-foreground">{t('workflow.scriptLine')}</p>
        <span className="inline-flex items-center gap-2 text-ui">
          <span className="text-muted-foreground">{t('workflow.stopAfter')}</span>
          <Num
            label={t('workflow.stopAfter')}
            value={Number(s.timeout_s ?? 3600)}
            onChange={(v) => edit((x) => ({ ...x, timeout_s: v }))}
            step={60}
            unit="s"
          />
        </span>
      </div>
    </div>
  );
}

function CheckoutBody({ s, edit }: { s: CheckoutStep; edit: Edit<CheckoutStep> }) {
  const servers = useList('Server');
  const canChange = useCanChange();
  const put = (patch: Partial<CheckoutStep>) => edit((x) => ({ ...x, ...patch }));
  const server = servers.find((x) => x.id === s.server || x.name === s.server)?.id ?? (s.server || undefined);
  return (
    <div className="@container grid min-w-0 rounded-lg border border-border [&>*+*]:border-t [&>*+*]:border-border">
      <FormRow label={t('workflow.server')}>
        <Pick
          items={servers.map((x) => ({ value: x.id, label: x.name }))}
          value={server}
          onChange={(v) => put({ server: v })}
          label={t('workflow.server')}
          placeholder={t('workflow.pickAServer')}
          className="w-full"
        />
      </FormRow>
      <FormRow label={t('workflow.repository')} description={t('workflow.repositoryLine')}>
        <TextField
          ariaLabel={t('workflow.repository')}
          value={s.repo ?? ''}
          onInput={(v) => put({ repo: v })}
          placeholder="owner/name"
          mono
        />
      </FormRow>
      <FormRow label={t('workflow.branch')}>
        <TextField ariaLabel={t('workflow.branch')} value={s.branch ?? 'main'} onInput={(v) => put({ branch: v })} mono />
      </FormRow>
      <FormRow label={t('workflow.gitHost')}>
        <TextField
          ariaLabel={t('workflow.gitHost')}
          value={s.git_provider ?? 'github.com'}
          onInput={(v) => put({ git_provider: v })}
          mono
        />
      </FormRow>
      <FormRow label={t('workflow.commands')} description={t('workflow.commandsLine')} layout="stack">
        <CodeEditor
          label={t('workflow.commands')}
          lang="shell"
          value={s.commands ?? ''}
          onChange={(v) => put({ commands: v })}
          readOnly={!canChange}
          placeholder={t('workflow.commandsExample')}
          minHeight={72}
          className="w-full"
        />
      </FormRow>
    </div>
  );
}

/** The inputs a run is given: each its name, its default and what it is for. */
function InputsCard({ inputs, edit }: { inputs: Input[]; edit: Edit<Input[]> }) {
  const bad = (n: string) => !!n && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n);
  const set = (i: number, k: keyof Input, v: string) => edit((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return (
    <Section
      title={t('workflow.inputs')}
      description={inputs.length ? t('workflow.nInputs', { n: inputs.length }) : t('workflow.inputsNone')}
    >
      <ReadOnlyFence>
        <div className="grid gap-3">
          <p className="text-meta text-muted-foreground">{t('workflow.inputsLine', { ref: '${{ inputs.NAME }}' })}</p>
          {inputs.map((it, i) => (
            <div key={i} className="grid gap-1.5 rounded-lg border border-border p-2.5">
              <div className="flex items-center gap-2">
                <TextField
                  ariaLabel={t('workflow.inputName')}
                  value={it.name}
                  onInput={(v) => set(i, 'name', v)}
                  placeholder={t('workflow.inputNameExample')}
                  mono
                  invalid={bad(it.name)}
                  className="h-8 flex-1"
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('workflow.removeInput', { name: it.name })}
                  className="in-data-readonly:hidden"
                  onClick={() => edit((xs) => xs.filter((_, j) => j !== i))}
                >
                  <CloseIcon aria-hidden="true" />
                </Button>
              </div>
              {bad(it.name) ? <span className="text-meta text-warning-text">{t('workflow.inputNameRule')}</span> : null}
              <TextField
                ariaLabel={t('workflow.inputDefault')}
                value={it.default}
                onInput={(v) => set(i, 'default', v)}
                placeholder={t('workflow.inputDefault')}
                mono
                className="h-8"
              />
              <TextField
                ariaLabel={t('workflow.inputDescription')}
                value={it.description}
                onInput={(v) => set(i, 'description', v)}
                placeholder={t('workflow.inputDescription')}
                className="h-8"
              />
            </div>
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="w-fit in-data-readonly:hidden"
            onClick={() => edit((xs) => [...xs, { name: '', default: '', description: '' }])}
          >
            <PlusIcon aria-hidden="true" />
            {t('workflow.addAnInput')}
          </Button>
        </div>
      </ReadOnlyFence>
    </Section>
  );
}

/** What every script has: its globals, by name and what each does. */
const SURFACE = () =>
  [
    ['vigil.read(name, params)', t('workflow.refRead')],
    ['vigil.write(name, params)', t('workflow.refWrite')],
    ['vigil.execute(name, params)', t('workflow.refExecute')],
    ['vigil.executeAndWait(name, params)', t('workflow.refExecuteAndWait')],
    ['inputs.NAME', t('workflow.refInputs')],
    ['trigger.kind', t('workflow.refTrigger')],
    [t('workflow.refYamlSig'), t('workflow.refYaml')],
    [t('workflow.refLogSig'), t('workflow.refLog')],
  ] as const;

type CallKind = 'execute' | 'read' | 'write';

/** the editor's completion key is Command on a Mac, Control elsewhere */
const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** What a script can use: its globals, then every read, write and execution by name (a press copies a line). */
function ClientReference() {
  const ref = useRead(() => read('GetScriptReference'), [], {
    fallback: { reads: [], writes: [], executes: [] },
  });
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<CallKind>('execute');
  const r = ref.value;
  const list = !r ? [] : kind === 'read' ? r.reads : kind === 'write' ? r.writes : r.executes;
  const it = q.trim().toLowerCase();
  const names = it ? list.filter((n) => n.toLowerCase().includes(it)) : list;
  const count = (k: CallKind) => r?.[`${k}s` as 'reads'].length ?? 0;
  const copy = async (name: string) => {
    const line = `await vigil.${kind}('${name}', {});`;
    await navigator.clipboard.writeText(line);
    toast(t('workflow.copied'), { description: line });
  };
  return (
    <>
      <Section
        title={
          <span className="inline-flex items-baseline gap-2">
            {t('workflow.inEveryScript')}
            <span className="text-ui font-normal text-muted-foreground">{t('workflow.inEveryScriptFacts')}</span>
          </span>
        }
        flush
      >
        <dl className="grid divide-y divide-border py-1">
          {SURFACE().map(([sig, line]) => (
            <div key={sig} className="grid gap-0.5 px-4 py-2">
              <dt className="font-mono text-meta text-foreground">{sig}</dt>
              <dd className="text-meta text-muted-foreground">{line}</dd>
            </div>
          ))}
        </dl>
        <p className="flex items-center gap-2 border-t border-border px-4 py-2.5 text-meta text-muted-foreground">
          <Kbd>{t('workflow.completeKey', { mac: isMac() ? 'yes' : 'no' })}</Kbd>
          {t('workflow.completes')}
        </p>
      </Section>
      <Section
        title={
          <span className="inline-flex items-baseline gap-2">
            {t('workflow.everyCall')}
            <span className="text-ui font-normal text-muted-foreground">
              {r ? t('workflow.callsOfKind', { n: count(kind), kind }) : t('workflow.reading')}
            </span>
          </span>
        }
      >
        <div className="grid gap-3">
          <SegmentedControl aria-label={t('workflow.calls')} size="sm" value={kind} onValueChange={(v) => setKind(v as CallKind)}>
            <SegmentedControlItem value="execute">{t('workflow.kindExecute')}</SegmentedControlItem>
            <SegmentedControlItem value="read">{t('workflow.kindRead')}</SegmentedControlItem>
            <SegmentedControlItem value="write">{t('workflow.kindWrite')}</SegmentedControlItem>
          </SegmentedControl>
          <TextField ariaLabel={t('workflow.findACall')} value={q} onInput={setQ} placeholder={t('workflow.findACall')} />
          <div className="grid max-h-80 overflow-auto rounded-lg border border-border">
            {names.length ? (
              names.map((n) => (
                <button
                  key={n}
                  type="button"
                  title={t('workflow.copyLine', { kind, n })}
                  onClick={() => void copy(n)}
                  className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-1.5 text-left font-mono text-meta last:border-b-0 hover:bg-accent focus-visible:focus-ring-inset"
                >
                  <span className="min-w-0 flex-1 truncate">{n}</span>
                  <CopyIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              ))
            ) : (
              <p className="px-3 py-2 text-ui text-muted-foreground">{t('workflow.nothingByThatName')}</p>
            )}
          </div>
        </div>
      </Section>
    </>
  );
}
