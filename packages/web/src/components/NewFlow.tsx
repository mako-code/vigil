/**
 * The creation flows, every one from one kit: Deploy an app, Connect a server, New
 * sandbox, New build, New workflow, New blueprint, New channel, New container, a volume's backup. The page is as wide as
 * the list it comes from; the steps are the main column (Etro's step-form: one page whose finished steps fold into a
 * line you can change), "The new …" stands beside them, held in view while the steps scroll (one under the other under
 * 1080 px). The last step's button names the outcome ("Create and deploy") and is never disabled: pressed with
 * something missing, it opens the step that wants it and says what is missing there.
 *
 *   <FlowPage type="App" title={t('apps.deployAnApp')} sub={…} morphKey={NEW_APP_MORPH} phase={run.phase}
 *       dirty={entered} side={<Summary type="App" flow={run} name={…} rows={…} needs={…} />}>
 *     {run.phase === 'form'
 *       ? <FlowSteps label={…} steps={[{ id: 'source', title, ask, done, body, why }, …]} step={n} onStep={setN}
 *           finish={t('apps.createAndDeploy')} onFinish={() => run.work(create, (id) => ({ name: 'DeployApp', params: { app: id } }))} />
 *       : <RunView run={run} type="App" doing={…} done={…} failed={…} />}
 *   </FlowPage>
 *
 *   FlowPage        the page: the header (the new thing's icon, the title, a line; how the making goes once under way),
 *                   the steps beside "The new …"; `dirty`: leaving asks first (something was entered), until the flow
 *                   has made its thing
 *   FlowSteps       the steps, folding as they are done (Etro's StepForm with Vigil's words); a step's `why` is what it
 *                   still needs, as a sentence: Continue (or the last step's button, for an earlier step) refuses with it
 *   Part            a part of a step, under a hairline: its title, a line, what stands at its end
 *   FlowMore        what a step can leave at its default, folded
 *   Choices/Choice  choice cards, one value per group (a source, a template, a kind): an icon tile, a name, a line, a
 *                   ring the group's one dot glides to; `why` makes a card unavailable, with its reason
 *   Tiles           a choice among a few kinds, as choice cards from a table of options
 *   Summary         "The new …": its head (the new thing as it will be; it grows into the new page once made), each
 *                   choice as label beside value (each opens its step), the command or file it comes to, what is still
 *                   needed (each opens its step)
 *   useFlowRun      create → run → follow → open: makes the thing once (another go after a failed run runs it again),
 *                   runs it if asked, follows the run to its end, then opens the new page from the summary's head
 *   RunView         the run in place of the steps: the new thing, what it is doing in words, its log as it streams
 *   FlowResult      a result in place of the steps, for a flow that makes without a run (or reports its own)
 *   FlowGate        the page for who may use it: someone who may not make the thing gets the reason at once
 *   ServerChoice    servers where the user can attach an app, with their current load
 *   nameFrom, nameProblem, nameNeed, useName, NameField      a new thing's name, filled from what was chosen, checked
 *   zoneOf, scheduleProblem, ScheduleField                    a schedule in words or cron, read back as it is typed
 *   parseRepoAddress, RepoRow, useGitSource, GitSourceView    a git repository (the GitHub App, an account, a search of
 *                   public GitHub, or any address) and its branch, read with InspectGitRepo
 */
import { focusWhenScrollable } from '../lib/scroll-focus';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { looksLikeGitAddress, nextRuns, resourceNameProblem, type ResourceType } from '@vigil/shared';
import type { Coded } from '@vigil/shared/i18n/core';
import { StepForm, type StepFormStep } from '@/etro/ui/step-form';
import { Switch } from '@/etro/ui/switch';
import { RadioGroup, RadioGroupItem } from '@/etro/ui/radio-group';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { Progress } from '@/etro/ui/progress';
import { Button } from '@/etro/ui/button';
import { Badge } from '@/etro/ui/badge';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { SearchInput } from '@/etro/ui/search-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Spinner } from '@/etro/ui/spinner';
import {
  EmptyState,
  EmptyStateActions,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateMedia,
  EmptyStateTitle,
} from '@/etro/ui/empty-state';
import {
  AlertCircleIcon,
  BranchIcon,
  CalendarClockIcon,
  CircleIcon,
  CloudUploadIcon,
  CodeIcon,
  CommitIcon,
  ContainerIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  HammerIcon,
  HardDriveIcon,
  HistoryIcon,
  LayersIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  RepeatIcon,
  ServerIcon,
  SitemapIcon,
  SlidersIcon,
  SyncIcon,
  TagIcon,
  TemplateIcon,
  TerminalIcon,
  UserIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { type ReadResult, execute, read, type Execution } from '../lib/api';
import { TYPE_ICON, type Icon } from '../lib/icons';
import { dockerOff, mayAttach } from '../lib/destinations';
import { mayCreate, store, useList, useUser, type ListItem } from '../lib/store';
import { useMakeRefusal } from '../lib/attach';
import { signal, useValue } from '../lib/signal';
import { useRead, type Read } from '../lib/reads';
import { go, prefersReducedMotion, query } from '../lib/router';
import { useTrackDraft } from '../lib/drafts';
import { SLUG } from '../lib/paths';
import { ago, num, opWords, pct, tick } from '../lib/format';
import { cronWords } from '../lib/schedule-words';
import { UpdateLog } from './RunBrowser';
import { isCancelled, waitForRun } from './run';
import { FaultNotice } from './FaultNotice';
import { Columns, Page, ResourceHeader } from './page';
import { Msg, fmt, locale, t, tk } from '../i18n';

/** the words of an error, plainly (Core's are in the reader's language already: lib/api) */
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A create's refusal waiting for the steps to be drawn again: a page that shows the run in place of the steps while
 * it makes the thing (RunView, FlowResult) draws the steps anew when the create is refused, and they say why at once.
 * One flow page at a time; it is dropped when the flow that made it leaves, and after a while.
 */
let held: { text: string; at: number; owner: object | null } | null = null;
/** read through a call: an await between two reads may have changed it */
const heldNow = () => held;
const heldText = () => (held && Date.now() - held.at < 15_000 ? held.text : '');

/** the flow on the page has made its thing: what was entered is no longer a draft (opening the new page asks nothing) */
const flowMade = signal(false);

/** a type's icon tile, or another's: the head of the summary, the run, the result */
function Tile({ icon: I, tone, size = 'md' }: { icon: Icon; tone?: 'mark' | 'fail'; size?: 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      data-share="icon"
      className={cn(
        'grid shrink-0 place-items-center rounded-lg border transition-[border-color,background-color,color] duration-(--etro-dur-moderate) ease-settle',
        size === 'lg' ? 'size-10' : 'size-9',
        tone === 'mark'
          ? 'border-mark-line bg-mark-wash text-mark'
          : tone === 'fail'
            ? 'border-destructive/40 bg-destructive/10 text-destructive-text'
            : 'border-border bg-muted text-muted-foreground',
      )}
    >
      <I className={size === 'lg' ? 'size-5' : 'size-4.5'} />
    </span>
  );
}

// ---------------------------------------------------------------- the page

/** how the making goes: the form, then the new thing being created, its first run, and how that ended */
export type FlowPhase = 'form' | 'creating' | 'running' | 'done' | 'failed';

export interface FlowPageProps {
  /** what it makes: the header's icon, "The new …", the list it comes from */
  type: ResourceType;
  /** the page's name ("Deploy an app") */
  title: string;
  /** a line under the title */
  sub?: ReactNode;
  /** what flies into the header (the sidebar's "Deploy an app": NEW_APP_MORPH) */
  morphKey?: string;
  /** once under way, the header says how the making goes */
  phase?: FlowPhase;
  /** something was entered: leaving the page asks first */
  dirty?: boolean;
  /** "The new …" (a Summary), beside the steps */
  side?: ReactNode;
  /** the steps (FlowSteps), or the run in their place (RunView, FlowResult) */
  children?: ReactNode;
}

const PHASE_MARK: Record<FlowPhase, MarkStatus | null> = {
  form: null,
  creating: 'running',
  running: 'running',
  done: 'success',
  failed: 'failed',
};
const phaseWord = (ph: FlowPhase) => (ph === 'failed' ? t('parts.didNotFinish') : ph === 'done' ? t('parts.done2') : t('parts.underWay'));
/** what "The new …" is, beside its title: a preview, being made, made (a run that failed after it was made: made) */
const sideWord = (ph: FlowPhase) =>
  ph === 'form' ? t('parts.asItWillBeMade') : ph === 'creating' || ph === 'running' ? t('parts.beingMade') : t('parts.made');

/** The page every creation flow is. */
export function FlowPage(p: FlowPageProps): ReactNode {
  const phase = p.phase ?? 'form';
  const made = useValue(flowMade);
  useTrackDraft(!!p.dirty && !made);
  const sideId = useId();
  const mark = PHASE_MARK[phase];
  return (
    <Page kind="flow">
      <ResourceHeader
        morphKey={p.morphKey}
        type={p.type}
        title={p.title}
        facts={p.sub}
        chips={mark ? <StatusMark status={mark} variant="chip" showLabel labels={{ [mark]: phaseWord(phase) }} /> : undefined}
      />
      <div data-page-part="1" data-flow-state={phase} className="min-w-0 px-5 pt-5">
        <Columns
          main={
            // beside the summary, the steps start under a line as tall as its heading line (a text-ui line, 1.25rem,
            // and the gap-2 under it: pt-7), so the step card and the summary card start level and both keep the
            // body's space under the header's rule
            <div className={cn('grid min-w-0 content-start gap-5', p.side && 'min-[1080px]:pt-7')}>{p.children}</div>
          }
          side={
            p.side ? (
              <aside aria-labelledby={sideId} className="grid min-w-0 content-start gap-2 min-[1080px]:sticky min-[1080px]:top-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-1">
                  <h2 id={sideId} className="text-ui font-medium text-foreground">
                    {t('parts.theNewOneWord', { type: p.type })}
                  </h2>
                  <span className="text-meta text-muted-foreground">{sideWord(phase)}</span>
                </div>
                {p.side}
              </aside>
            ) : undefined
          }
        />
      </div>
    </Page>
  );
}

/**
 * A flow's page for who may use it: someone who may not make the thing gets the reason at once, in place of a form Core
 * would refuse at its last step (or that says there is nothing to choose from). `title` and `why` are the page's own
 * words for it, where "create" is not what it does.
 */
export function FlowGate(p: {
  type: ResourceType;
  page: Pick<FlowPageProps, 'title' | 'sub' | 'morphKey'>;
  title?: string;
  why?: string;
  children: ReactNode;
}): ReactNode {
  const refused = useMakeRefusal(p.type);
  if (!refused) return p.children;
  const I = TYPE_ICON[p.type];
  return (
    <FlowPage type={p.type} {...p.page}>
      <EmptyState data-flow-refused={refused}>
        <EmptyStateHeader>
          <EmptyStateMedia>
            <I aria-hidden="true" />
          </EmptyStateMedia>
          <EmptyStateTitle>
            {refused === 'attach' ? t('parts.noServerYouMayUse') : (p.title ?? t('parts.mayNotCreate', { type: p.type }))}
          </EmptyStateTitle>
          <EmptyStateDescription>
            {refused === 'attach' ? t('apps.youNeedAttachOnA') : (p.why ?? t('parts.mayNotCreateWhy', { type: p.type }))}
          </EmptyStateDescription>
        </EmptyStateHeader>
      </EmptyState>
    </FlowPage>
  );
}

// ---------------------------------------------------------------- the steps

/** One step of a flow. */
export interface FlowStep {
  id: string;
  /** its name ("Source"): it heads the step open and folded */
  title: string;
  /** one line under the title while it is open */
  ask?: ReactNode;
  /** the folded line: what it settled */
  done?: ReactNode;
  /** its fields */
  body: ReactNode;
  /** what it still needs, as a sentence ("Choose a repository."): Continue refuses with it; undefined when it is ready */
  why?: string;
  /** its `why` is already said under one of its fields (a name that is taken): Continue refuses without saying it twice */
  whyShown?: boolean;
  /**
   * what it waits for that the person has nothing more to do about, as a sentence ("Waiting for web-1 …"): said at the
   * step in a calm line with a live mark, its button disabled until the wait ends; never a refusal (red and "Try
   * again" are for what failed). A `why` wins over it.
   */
  waiting?: string;
}

export interface FlowStepsProps {
  /** the steps' name to a screen reader ("Deploy an app") */
  label: string;
  steps: FlowStep[];
  /** the open step, from 0 (steps.length: every step done) */
  step: number;
  onStep: (n: number) => void;
  /** the last step's button: names the outcome ("Create and deploy") */
  finish: string;
  /** what the last step's button does once no step wants anything: makes the thing (throws with Core's words) */
  onFinish: () => Promise<unknown>;
  /** under the folded steps once every one is done */
  complete?: ReactNode;
}

/**
 * The steps, each folding into a line you can change once it is done (Etro's StepForm). Continue runs the open step's
 * check: its `why` refuses, said under the step in the step-form's own words. A step that only waits (`waiting`: an
 * agent still to connect) says so in a calm line with a live mark, its button drawn disabled beside it (unavailable
 * just now, its reason that line): never a red "Try again". The last step's button first opens an earlier step that
 * still wants something (its why said there, as long as it holds), then runs `onFinish`; a throw is said under the
 * step, and a create refused while the run's view stood in the steps' place is said when they return.
 */
export function FlowSteps(p: FlowStepsProps): ReactNode {
  const total = p.steps.length;
  const open = Math.max(0, Math.min(p.step, total));
  const latest = useRef(p);
  latest.current = p;
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    held = null;
    return () => {
      alive.current = false;
    };
  }, []);
  // a refusal from before the steps were drawn again, said at the step that was open then
  const [carried, setCarried] = useState(() => ({ at: open, text: heldText() }));
  // the earlier step the last step's button opened: its why is said there while it holds
  const [sentTo, setSentTo] = useState('');

  // a step opened from elsewhere (the summary, the last step's button) comes into view
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    const frame = requestAnimationFrame(() => {
      const li = box.current?.querySelector<HTMLElement>('[data-slot=step-form-step][aria-current=step], [data-slot=step-form-complete]');
      if (!li) return;
      // Continue unmounts the focused button. Keep keyboard navigation in the newly opened step.
      if (document.activeElement === document.body) {
        const group = li.querySelector<HTMLElement>('[data-slot=step-form-body]');
        if (group) {
          group.tabIndex = -1;
          group.focus({ preventScroll: true });
        }
      }
      const r = li.getBoundingClientRect();
      if (r.top >= 56 && r.top <= window.innerHeight - 96) return;
      li.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const submit = async (id: string) => {
    const { steps: now, onStep, onFinish } = latest.current;
    setCarried({ at: -1, text: '' });
    setSentTo('');
    const i = now.findIndex((x) => x.id === id);
    const s = now[i];
    if (!s) return;
    // said under its field already: refused all the same, in no second line of red
    if (s.why) {
      // The step stays open. Take keyboard users to the first field that explains the refusal.
      box.current?.querySelector<HTMLElement>('[aria-current=step] input[aria-invalid=true]')?.focus();
      throw new Error(s.whyShown ? '' : s.why);
    }
    if (i < now.length - 1) return;
    // the last step: an earlier step that still wants something, or still waits, opens, and says why there (this
    // step's body leaves with the throw, so nothing is said in red here)
    const k = now.findIndex((x) => x.why || x.waiting);
    if (k >= 0) {
      setSentTo(now[k]!.id);
      onStep(k);
      throw new Error(now[k]!.why && now[k]!.whyShown ? '' : (now[k]!.why ?? now[k]!.waiting));
    }
    held = null;
    try {
      await onFinish();
    } catch (e) {
      const text = said(e);
      // drawn: the step-form says it; swapped out for the run's view: said when the steps come back
      if (alive.current) held = null;
      else held = { text, at: Date.now(), owner: heldNow()?.owner ?? null };
      throw new Error(text);
    }
    // a create refused under `begin` (which keeps the reason rather than throwing it): said here all the same
    const kept = heldNow();
    if (kept && alive.current) {
      held = null;
      throw new Error(kept.text);
    }
  };

  const waitLine = useId();
  const steps: StepFormStep[] = p.steps.map((s, i) => {
    const waits = i === open && !!s.waiting && !s.why;
    const say = i !== open || waits ? '' : sentTo === s.id && s.why ? s.why : carried.at === i ? carried.text : '';
    return {
      id: s.id,
      title: s.title,
      ask: s.ask,
      summary: () => s.done,
      fields: (
        <>
          {s.body}
          {say ? (
            <p role="alert" data-slot="flow-step-why" className="text-meta text-destructive-text">
              {say}
            </p>
          ) : null}
          {waits ? (
            // the step-form's own buttons give way to these while the step waits (styles/app.css), and Enter in a
            // field does nothing (the capture below): its button would turn a wait into a red "Try again"
            <div data-flow-waiting="" className="grid gap-3">
              <p
                id={waitLine}
                role="status"
                data-slot="flow-step-waiting"
                className="flex items-start gap-2 text-meta text-muted-foreground"
              >
                {/* on the first line when the sentence wraps; only drawn (the sentence says it, and the mark's own
                    status inside this one would be announced twice) */}
                <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
                  <StatusMark status="running" size="sm" />
                </span>
                {s.waiting}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled focusableWhenDisabled aria-describedby={waitLine}>
                  {i === total - 1 ? p.finish : t('parts.continue')}
                </Button>
                {i > 0 ? (
                  <Button size="sm" variant="ghost" onClick={() => latest.current.onStep(i - 1)}>
                    {t('parts.back')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ),
      submit: () => submit(s.id),
    };
  });

  return (
    <div
      ref={box}
      className="min-w-0"
      onSubmitCapture={(e) => {
        // Enter in a waiting step's field: nothing to continue to yet, and the step-form's button would refuse in red
        if (!(e.target instanceof HTMLElement) || !e.target.querySelector('[data-flow-waiting]')) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {/* Moving step headings must not extend the page and shift Continue between press and release. */}
      <StepForm
        aria-label={p.label}
        className="max-w-none overflow-y-clip"
        steps={steps}
        step={open}
        onStepChange={(n) => {
          // a run that ended after the steps gave way to the run's view moves nothing
          if (!alive.current) return;
          setCarried({ at: -1, text: '' });
          latest.current.onStep(n);
        }}
        complete={p.complete}
        words={{
          continue: t('parts.continue'),
          finish: p.finish,
          working: t('parts.underWay'),
          done: t('parts.done2'),
          failed: t('parts.tryAgain'),
          back: t('parts.back'),
          change: t('parts.change'),
          changeLabel: (title) => t('parts.changeStep', { title }),
          stepOf: (n, total) => t('parts.stepOf', { n, total }),
        }}
      />
    </div>
  );
}

/** A part of a step, under a hairline. */
export function Part(p: { title: string; line?: ReactNode; aside?: ReactNode; children?: ReactNode }): ReactNode {
  return (
    <div data-slot="flow-part" className="grid min-w-0 gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-ui font-medium text-foreground">{p.title}</h3>
        {p.line ? <span className="min-w-0 text-ui text-pretty text-muted-foreground">{p.line}</span> : null}
        {p.aside ? <div className="ms-auto flex items-center gap-2">{p.aside}</div> : null}
      </div>
      {p.children}
    </div>
  );
}

/** What a step can leave at its default, folded. */
export function FlowMore(p: { title: ReactNode; line?: ReactNode; defaultOpen?: boolean; children?: ReactNode }): ReactNode {
  return (
    <Collapsible defaultOpen={p.defaultOpen} data-slot="flow-more" className="min-w-0 rounded-lg border border-border">
      <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent focus-visible:focus-ring">
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-ui font-medium text-foreground">{p.title}</span>
          {p.line ? <span className="text-meta text-pretty text-muted-foreground">{p.line}</span> : null}
        </span>
        <CollapsibleIcon />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="border-t border-border p-3">{p.children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

// ---------------------------------------------------------------- choice cards

/** A group of choice cards with one value; `min`: a card's narrowest width in px; `fit`: a few share the whole row. */
export function Choices(p: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: number;
  fit?: boolean;
  className?: string;
  children?: ReactNode;
}): ReactNode {
  const min = p.min ?? 240;
  return (
    <RadioGroup
      aria-label={p.label}
      value={p.value}
      onValueChange={(v) => p.onChange(String(v))}
      data-slot="flow-choices"
      className={cn('grid min-w-0 gap-3', p.className)}
      style={{ gridTemplateColumns: `repeat(${p.fit ? 'auto-fit' : 'auto-fill'}, minmax(min(100%, ${min}px), 1fr))` }}
    >
      {p.children}
    </RadioGroup>
  );
}

/** One choice card: an icon tile (or `lead`), a name, a line; `why`: unavailable, for that reason. */
export function Choice(p: {
  value: string;
  title: ReactNode;
  line?: ReactNode;
  /** quiet words beside the name */
  aside?: ReactNode;
  icon?: Icon;
  /** in place of the icon's tile */
  lead?: ReactNode;
  /** unavailable, and why */
  why?: string;
  /** under the words (a server's load) */
  children?: ReactNode;
  /** its name to a screen reader, when the title is not plain text */
  label?: string;
}): ReactNode {
  const id = useId();
  const I = p.icon;
  const off = !!p.why;
  const described = [p.line ? `${id}-l` : '', off ? `${id}-w` : ''].filter(Boolean).join(' ') || undefined;
  return (
    // the whole card is the radio's label: a press anywhere on it chooses (Etro's radio row)
    <label
      data-slot="flow-choice"
      data-value={p.value}
      data-off={off || undefined}
      className={cn(
        'group/choice relative flex min-w-0 items-start gap-3 rounded-xl border border-input bg-card p-3 pe-10 text-left text-ui',
        'transition-[border-color,background-color] duration-(--etro-dur-moderate) ease-settle',
        'has-[[data-checked]]:border-mark-line has-[[data-checked]]:bg-selected',
        off ? 'cursor-not-allowed' : 'cursor-pointer hover:border-mark-edge',
      )}
    >
      {p.lead ??
        (I ? (
          <span
            aria-hidden="true"
            className={cn(
              'grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-muted-foreground',
              'transition-[border-color,background-color,color] duration-(--etro-dur-moderate) ease-settle',
              'group-has-[[data-checked]]/choice:border-mark-line group-has-[[data-checked]]/choice:bg-mark-wash group-has-[[data-checked]]/choice:text-mark',
              off && 'opacity-60',
            )}
          >
            <I className="size-4.5" />
          </span>
        ) : null)}
      <span className="grid min-w-0 flex-1 content-start gap-0.5">
        {/* the aside (a step count, a schedule) stays on its name's line while both fit; when they do not, it drops under
            the name whole, never squeezing the name onto two lines */}
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span
            id={`${id}-t`}
            className={cn('min-w-0 font-medium [overflow-wrap:anywhere]', off ? 'text-muted-foreground' : 'text-foreground')}
          >
            {p.title}
          </span>
          {p.aside ? <span className="shrink-0 text-meta whitespace-nowrap text-muted-foreground">{p.aside}</span> : null}
        </span>
        {p.line ? (
          <span id={`${id}-l`} className="min-w-0 text-pretty text-muted-foreground [overflow-wrap:anywhere]">
            {p.line}
          </span>
        ) : null}
        {off ? (
          <span id={`${id}-w`} className="text-meta text-pretty text-warning-text">
            {p.why}
          </span>
        ) : null}
        {p.children ? <span className="mt-2 grid min-w-0 gap-1.5">{p.children}</span> : null}
      </span>
      <RadioGroupItem
        value={p.value}
        disabled={off}
        aria-label={p.label}
        aria-labelledby={p.label ? undefined : `${id}-t`}
        aria-describedby={described}
        className="absolute end-2.5 top-2.5"
      />
    </label>
  );
}

export interface TileOption<T extends string> {
  value: T;
  title: string;
  line?: string;
  icon: Icon;
  aside?: string;
  why?: string;
}

/** A choice among a few kinds, as choice cards. */
export function Tiles<T extends string>(p: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: TileOption<T>[];
  min?: number;
}): ReactNode {
  return (
    <Choices label={p.label} value={p.value} onChange={(v) => p.onChange(v as T)} min={p.min ?? 220} fit>
      {p.options.map((o) => (
        <Choice key={o.value} value={o.value} title={o.title} line={o.line} aside={o.aside} icon={o.icon} why={o.why} />
      ))}
    </Choices>
  );
}

// ---------------------------------------------------------------- "The new …"

export interface SummaryRow {
  key: string;
  label: string;
  value: ReactNode;
  /** the step it was chosen in: the row opens it */
  step?: string;
  icon?: Icon;
  /** a problem still to settle (amber) */
  warn?: boolean;
  /** a choice still to come: the row is quiet, says what it will be, and names its step under its label */
  later?: string;
}

/** Something the new thing still needs: said in a few words in the summary, each opening the step that settles it. */
export interface Need {
  key: string;
  /** a few words, in lower case ("a repository", "a name", "port 8080") */
  what: string;
  /** the step it is settled in */
  step: string;
}

export interface SummaryProps {
  type: ResourceType;
  /** in place of the type's icon */
  icon?: Icon;
  name: string;
  /** what the head says before there is a name */
  unnamed?: string;
  sub?: ReactNode;
  /** the flow's run: once made, the head carries the new thing's id and grows into its page */
  flow?: FlowRun;
  rows: SummaryRow[];
  needs: Need[];
  /** the command it comes to */
  preview?: string;
  previewLabel?: string;
  /** the file it comes to, folded: its first lines */
  file?: { label: string; text: string; lines?: number; facts?: string };
  /** what it does, in order, under the rows */
  body?: ReactNode;
  /** a row's or a need's step opened (FlowSteps' onStep by the step's id) */
  goStep?: (step: string) => void;
  /** actions under the card (a flow whose create is not its last step's button) */
  children?: ReactNode;
}

/** a row's icon by its key, when it names none */
const ROW_ICON: Record<string, Icon> = {
  image: LayersIcon,
  build: HammerIcon,
  account: UserIcon,
  server: ServerIcon,
  swarm: TYPE_ICON.Swarm,
  ports: PlugIcon,
  env: SlidersIcon,
  volumes: HardDriveIcon,
  restart: RepeatIcon,
  network: SitemapIcon,
  command: TerminalIcon,
  commands: TerminalIcon,
  args: CodeIcon,
  repo: BranchIcon,
  branch: BranchIcon,
  source: BranchIcon,
  dockerfile: FileTextIcon,
  file: FileTextIcon,
  context: FolderIcon,
  path: FolderIcon,
  folder: FolderOpenIcon,
  builder: HammerIcon,
  push: CloudUploadIcon,
  version: HistoryIcon,
  tags: TagIcon,
  clone: DownloadIcon,
  pull: SyncIcon,
  when: CalendarClockIcon,
  from: TemplateIcon,
  template: TemplateIcon,
  name: PencilIcon,
  services: ContainerIcon,
};

/** a command in the parts it may break between: a flag with its value, a last flag or word with the part before it ("up -d") */
function commandParts(cmd: string): string[] {
  const it = cmd.split(' ').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < it.length; i++) {
    const w = it[i]!;
    const flag = w.startsWith('-');
    if (flag && i + 1 < it.length && !it[i + 1]!.startsWith('-')) out.push(`${w} ${it[++i]}`);
    else if (flag && i === it.length - 1 && out.length) out[out.length - 1] += ` ${w}`;
    else out.push(w);
  }
  // a last lone word (a build's context ".", an app's name) stays with the part before it
  if (out.length > 1 && !out[out.length - 1]!.includes(' ')) out[out.length - 2] += ` ${out.pop()}`;
  return out;
}

/** the needs in one line: "Something to run, a name" (each said once) */
function stillNeeded(needs: Need[]): string {
  const line = fmt().list([...new Set(needs.map((n) => n.what))]);
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** "The new …": the new thing as it will be. */
export function Summary(p: SummaryProps): ReactNode {
  const I = p.icon ?? TYPE_ICON[p.type];
  const open = p.goStep;
  const madeId = p.flow?.made?.id;
  const file = p.file && p.file.text.trim() ? p.file : undefined;
  return (
    <section aria-label={t('parts.summary')} data-slot="flow-summary" className="grid min-w-0 gap-3">
      <div className="grid min-w-0 rounded-xl border border-border bg-card text-ui text-card-foreground">
        <div ref={p.flow?.head} data-morph-key={madeId} className="flex min-w-0 items-center gap-3 border-b border-border p-4">
          <Tile icon={I} tone={p.needs.length ? undefined : 'mark'} size="lg" />
          <div className="grid min-w-0 flex-1 gap-0.5">
            <div
              data-share="title"
              title={p.name || undefined}
              className={cn('truncate text-title', p.name ? 'text-foreground' : 'text-muted-foreground')}
            >
              {p.name || p.unnamed || t('parts.notNamedYet')}
            </div>
            {p.sub ? <div className="text-meta text-pretty text-muted-foreground">{p.sub}</div> : null}
          </div>
        </div>
        {p.rows.length ? (
          <ul className="grid min-w-0 gap-0.5 p-2">
            {p.rows.map((r) => {
              const RI = r.icon ?? ROW_ICON[r.key] ?? CircleIcon;
              const inner = (
                <>
                  <RI aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="grid min-w-0 content-start [overflow-wrap:anywhere] hyphens-auto">
                    <span className="text-muted-foreground">{r.label}</span>
                    {r.later ? <span className="text-meta text-muted-foreground">{r.later}</span> : null}
                  </span>
                  <span
                    className={cn(
                      'min-w-0 [overflow-wrap:anywhere]',
                      r.warn ? 'text-warning-text' : r.later ? 'text-muted-foreground' : 'text-foreground',
                    )}
                  >
                    {r.value}
                  </span>
                </>
              );
              const grid =
                'grid w-full min-w-0 grid-cols-[1rem_minmax(5rem,2fr)_minmax(0,3fr)] items-start gap-x-2.5 rounded-md px-2 py-1.5 text-left';
              return (
                <li key={r.key} data-key={r.key} className="min-w-0">
                  {r.step && open ? (
                    <button
                      type="button"
                      className={cn(grid, 'outline-none hover:bg-accent focus-visible:focus-ring')}
                      onClick={() => open(r.step!)}
                    >
                      {inner}
                    </button>
                  ) : (
                    <div className={grid}>{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        {p.body ? <div className="min-w-0 border-t border-border p-4">{p.body}</div> : null}
        {file ? (
          <div className="min-w-0 border-t border-border p-2">
            <Collapsible>
              <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:focus-ring">
                <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-foreground">{file.label}</span>
                {file.facts ? <span className="shrink-0 text-meta text-muted-foreground">{file.facts}</span> : null}
                <CollapsibleIcon />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="px-2 pt-1 pb-1">
                  <SummaryFile text={file.text} lines={file.lines} />
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        ) : null}
        {p.preview ? (
          <div className="grid min-w-0 gap-1 border-t border-border p-4">
            <span className="text-meta text-muted-foreground">{p.previewLabel ?? t('parts.runsAs')}</span>
            <code className="min-w-0 font-mono text-meta break-words text-foreground">
              {/* each part whole: a command breaks between its parts (a flag with its value), never inside one */}
              {commandParts(p.preview).map((w, i) => (
                <span key={i}>
                  {i ? ' ' : ''}
                  <span className="whitespace-nowrap">{w}</span>
                </span>
              ))}
            </code>
          </div>
        ) : null}
        <div aria-live="polite" className="min-w-0 empty:hidden">
          {p.needs.length ? (
            <div className="border-t border-border p-2">
              {open ? (
                <button
                  type="button"
                  data-slot="flow-needs"
                  className="grid w-full min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:focus-ring"
                  onClick={() => open(p.needs[0]!.step)}
                >
                  <NeedsWords needs={p.needs} />
                </button>
              ) : (
                <div data-slot="flow-needs" className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2.5 px-2 py-1.5">
                  <NeedsWords needs={p.needs} />
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
      {p.children ? <div className="flex flex-wrap items-center gap-2">{p.children}</div> : null}
    </section>
  );
}

function NeedsWords({ needs }: { needs: Need[] }) {
  return (
    <>
      <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning-text" />
      <span className="grid min-w-0">
        <span className="font-medium text-foreground">{t('parts.stillNeeded')}</span>
        <span className="text-pretty text-muted-foreground">{stillNeeded(needs)}</span>
      </span>
    </>
  );
}

/** The file a flow comes to (a workflow's or a blueprint's YAML): its first lines with their numbers, and the rest one press away. */
function SummaryFile({ text, lines = 14 }: { text: string; lines?: number }) {
  const all = text.replace(/\n+$/, '').split('\n');
  const [whole, setWhole] = useState(false);
  const shown = whole ? all : all.slice(0, lines);
  const more = all.length - shown.length;
  return (
    <div className="grid min-w-0 gap-1">
      <pre
        ref={focusWhenScrollable}
        className="focus-visible:focus-ring-inset min-w-0 overflow-x-auto rounded-md bg-muted/50 py-2 font-mono text-meta leading-5 [scrollbar-width:thin]"
      >
        {shown.map((l, i) => (
          <span key={i} className="flex">
            <span aria-hidden="true" className="w-9 shrink-0 pe-3 text-end text-muted-foreground tabular-nums select-none">
              {i + 1}
            </span>
            <span className="pe-3 whitespace-pre">{l || ' '}</span>
          </span>
        ))}
      </pre>
      {more > 0 ? (
        <Button variant="ghost" size="xs" className="justify-self-start" onClick={() => setWhole(true)}>
          {t('parts.nMoreLines', { n: more })}
        </Button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- create, run, follow, open

interface Made {
  id: string;
  name: string;
}

export interface FlowRun {
  /** what was made (null until it is) */
  made: Made | null;
  /** the first run's id ('' until it starts) */
  update: string;
  phase: FlowPhase;
  /** why it did not go, in Core's words or the failing step's */
  error: string;
  /** make it (once), run it when `run` is given, follow the run to its end; throws with the reason */
  work: (create: () => Promise<Made>, run?: (id: string) => Execution) => Promise<Made>;
  /** work, then open the new thing's page (a failure is kept in `error`) */
  begin: (create: () => Promise<Made>, run?: (id: string) => Execution) => Promise<void>;
  /** open the new thing's page, growing from the summary's head */
  open: () => void;
  /** the summary's head (Summary sets it): the morph's origin */
  head: RefObject<HTMLDivElement | null>;
}

/**
 * The flow's work: make the thing, run it, follow it, open it. `work` makes the thing once (a second go after a failed
 * run runs it again, never makes another), then, with `run`, starts that execution and follows the run to its end; the
 * phase says where it is (creating, running, done, failed; a refused create goes back to the form) and `error` why it
 * did not go. Without a run it resolves with what was made and opens nothing: `open()` (or `begin`) does.
 */
export function useFlowRun(type: ResourceType): FlowRun {
  const [made, setMade] = useState<Made | null>(null);
  const [update, setUpdate] = useState('');
  const [phase, setPhase] = useState<FlowPhase>('form');
  const [error, setError] = useState('');
  const head = useRef<HTMLDivElement | null>(null);
  // what was made, at once (a second `work` before the page draws again finds it)
  const mine = useRef<Made | null>(null);
  const alive = useRef(false);
  const owner = useMemo(() => ({}), []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (mine.current) flowMade.set(false);
      if (held?.owner === owner) held = null;
    };
  }, [owner]);

  const open = useCallback(() => {
    const m = mine.current;
    if (m) go(`/${SLUG[type]}/${m.id}`, { from: head.current });
  }, [type]);

  const work = useCallback(
    async (create: () => Promise<Made>, run?: (id: string) => Execution): Promise<Made> => {
      setError('');
      let m = mine.current;
      if (!m) {
        setPhase('creating');
        try {
          m = await create();
        } catch (e) {
          const text = said(e);
          held = { text, at: Date.now(), owner };
          setError(text);
          setPhase('form');
          throw new Error(text);
        }
        mine.current = m;
        const it = m;
        // drawn at once: the head carries the new id, and what was entered stops counting as a draft before the
        // caller opens the new page
        flushSync(() => {
          setMade(it);
          flowMade.set(true);
        });
        await store.refreshType(type);
      }
      if (!run) {
        setPhase('done');
        return m;
      }
      const x = run(m.id);
      setPhase('running');
      let u: { id: string };
      try {
        u = await execute(x.name, x.params as never);
      } catch (e) {
        const text = said(e);
        setError(text);
        setPhase('failed');
        throw new Error(text);
      }
      setUpdate(u.id);
      try {
        await waitForRun(u.id);
      } catch (e) {
        const text = isCancelled(e) ? t('parts.opwordsCancelled', { opWords: opWords(x.name) }) : said(e);
        setError(text);
        setPhase('failed');
        throw new Error(text);
      }
      setPhase('done');
      return m;
    },
    [type, owner],
  );

  const begin = useCallback(
    async (create: () => Promise<Made>, run?: (id: string) => Execution) => {
      try {
        await work(create, run);
      } catch {
        // kept in `error` (and a refused create is said at the steps)
        return;
      }
      // a beat for the outcome to be seen, then the summary's head grows into the new page
      await new Promise((done) => setTimeout(done, run ? 700 : 260));
      if (alive.current) open();
    },
    [work, open],
  );

  return { made, update, phase, error, work, begin, open, head };
}

/** the outcome's mark: under way, done, failed */
const OUTCOME_MARK = { working: 'running', done: 'success', failed: 'failed' } as const satisfies Record<string, MarkStatus>;

/** The run in place of the steps: the new thing, what it is doing in words, the progress, its log as it streams. */
export function RunView(p: {
  run: FlowRun;
  type: ResourceType;
  doing: string;
  done: string;
  failed: string;
  actions?: ReactNode;
}): ReactNode {
  useValue(tick);
  const updates = useValue(store.updates);
  const running = useValue(store.running);
  const u = p.run.update ? (running[p.run.update] ?? updates.find((x) => x.id === p.run.update)) : undefined;
  const state = p.run.phase === 'failed' ? 'failed' : p.run.phase === 'done' ? 'done' : 'working';
  const mark = OUTCOME_MARK[state];
  const words = state === 'failed' ? p.failed : state === 'done' ? p.done : p.doing;
  return (
    <section
      data-slot="flow-run"
      data-state={state}
      className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4 text-ui text-card-foreground"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-3">
        <Tile icon={TYPE_ICON[p.type]} tone={state === 'failed' ? 'fail' : 'mark'} size="lg" />
        <div className="grid min-w-0 flex-1 gap-0.5 sm:basis-64">
          <h2 className="truncate text-title text-foreground">{p.run.made?.name ?? '…'}</h2>
          <StatusMark status={mark} size="sm" showLabel labels={{ [mark]: words }} className="min-w-0" />
        </div>
        {u?.start_ts ? (
          <span className="text-meta text-muted-foreground tabular-nums">{t('parts.startedAgo', { ago: ago(u.start_ts) })}</span>
        ) : null}
        {p.actions ? <div className="flex flex-wrap items-center gap-2">{p.actions}</div> : null}
      </header>
      {state === 'working' ? <Progress value={null} aria-label={t('parts.underWay')} /> : null}
      {p.run.update ? <UpdateLog id={p.run.update} open /> : null}
      {p.run.error && state === 'failed' ? (
        <p role="alert" className="text-ui text-pretty text-destructive-text">
          {p.run.error}
        </p>
      ) : null}
    </section>
  );
}

/** A result in place of the steps: the new thing, how it went in words, its actions; it grows into its page. */
export function FlowResult(p: {
  type: ResourceType;
  icon?: Icon;
  /** the new thing's id: the morph key */
  id?: string;
  head?: RefObject<HTMLDivElement | null>;
  title: string;
  state: 'working' | 'done' | 'failed';
  line: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}): ReactNode {
  const mark = OUTCOME_MARK[p.state];
  const word = p.state === 'failed' ? t('parts.failed2') : p.state === 'done' ? t('parts.done2') : t('parts.underWay');
  return (
    <section
      data-slot="flow-result"
      data-state={p.state}
      className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4 text-ui text-card-foreground"
    >
      <div ref={p.head} data-morph-key={p.id} className="flex min-w-0 flex-wrap items-center gap-3">
        <Tile icon={p.icon ?? TYPE_ICON[p.type]} tone={p.state === 'failed' ? 'fail' : 'mark'} size="lg" />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 data-share="title" className="truncate text-title text-foreground">
            {p.title}
          </h2>
          <div aria-live="polite" className="flex min-w-0 items-start gap-2 text-muted-foreground">
            <StatusMark status={mark} size="sm" labels={{ [mark]: word }} className="mt-0.5 shrink-0" />
            <span className="min-w-0 text-pretty">{p.line}</span>
          </div>
        </div>
        {p.actions ? <div className="flex flex-wrap items-center gap-2">{p.actions}</div> : null}
      </div>
      {p.state === 'working' ? <Progress value={null} aria-label={t('parts.underWay')} /> : null}
      {p.children}
    </section>
  );
}

// ---------------------------------------------------------------- servers

/** one figure of a server's load: its name, a line, the share (amber from 85 %, red from 95 %) */
function Meter({ label, value }: { label: string; value: number | undefined }) {
  const v = Math.max(0, Math.min(100, value ?? 0));
  return (
    <span className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)_3rem] items-center gap-2 text-meta text-muted-foreground">
      <span className="truncate">{label}</span>
      <Progress value={v} aria-label={label} className="gap-0" />
      <span className={cn('text-end tabular-nums', v >= 95 ? 'text-destructive-text' : v >= 85 ? 'text-warning-text' : undefined)}>
        {pct(value ?? 0)}
      </span>
    </span>
  );
}

/** One server as a choice card: what runs there and its load; for work that needs Docker, one with Docker off says so. */
function ServerCard({ s, allowDraft }: { s: ListItem; allowDraft?: boolean }) {
  const off = dockerOff(s);
  const ok = s.state === 'Ok' && !off;
  return (
    <Choice
      value={s.id}
      title={s.name}
      icon={TYPE_ICON.Server}
      line={
        ok
          ? t('parts.containersRunningOfTRunning', {
              containers_running: num(s.info.containers_running ?? 0),
              t: t('count.container', { n: s.info.containers ?? 0 }),
            })
          : allowDraft && !off
            ? t('apps.saveOffline')
            : undefined
      }
      why={off ? t('parts.dockerIsOffHere') : ok || allowDraft ? undefined : t('parts.notConnected')}
    >
      {ok ? (
        <>
          <Meter label="CPU" value={s.info.cpu_perc} />
          <Meter label={t('parts.memory')} value={s.info.mem_perc} />
        </>
      ) : null}
    </Choice>
  );
}

export function ServerChoice(p: { allowDraft?: boolean; value: string; onChange: (id: string) => void }): ReactNode {
  useUser();
  const all = useList('Server').filter((s) => s.state !== 'Disabled');
  const servers = all.filter(mayAttach);
  // a list with none in it says there are none only to someone who would see them, or who can connect the first
  const none = !all.length && mayCreate('Server');
  if (!servers.length)
    return (
      <EmptyState className="items-start rounded-lg border border-dashed border-border p-5 text-start md:p-6">
        <EmptyStateHeader className="items-start">
          <Tile icon={TYPE_ICON.Server} />
          <EmptyStateTitle className="text-title">{none ? t('parts.noServersYet') : t('parts.noServerYouMayUse')}</EmptyStateTitle>
          <EmptyStateDescription className="text-ui">
            {none ? t('parts.connectOneFirstVigilS') : t('apps.youNeedAttachOnA')}
          </EmptyStateDescription>
        </EmptyStateHeader>
        {none ? (
          <EmptyStateActions>
            <Button
              variant="outline"
              size="sm"
              nativeButton={!p.allowDraft}
              render={p.allowDraft ? <a href="/servers/new" target="_blank" rel="noopener noreferrer" /> : undefined}
              onClick={p.allowDraft ? undefined : (e) => go('/servers/new', { from: e.currentTarget })}
            >
              <PlusIcon aria-hidden="true" />
              {t('parts.connectAServer')}
            </Button>
          </EmptyStateActions>
        ) : null}
      </EmptyState>
    );
  return (
    <Choices label={t('parts.server')} value={p.value} onChange={p.onChange} min={300} fit>
      {servers.map((s) => (
        <ServerCard key={s.id} s={s} allowDraft={p.allowDraft} />
      ))}
    </Choices>
  );
}

// ---------------------------------------------------------------- names

/** a name from a source (an image, a repository), unique among the type's names: `nginx`, `nginx-2` */
export function nameFrom(type: ResourceType, source: string, fallback: string): string {
  const base =
    source
      .toLowerCase()
      .replace(/@.*$/, '')
      .replace(/:[^/]*$/, '')
      .split('/')
      .pop()
      ?.replace(/\.git$/, '')
      .replace(/[^a-z0-9_.-]+/g, '-')
      .replace(/^[^a-z0-9]+|-+$/g, '') || fallback;
  const taken = new Set(store.lists()[type].map((r) => r.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** what a name problem still needs, in a few words (a Need's `what`) */
const nameNeed = (name: string): string => (name.trim() ? t('parts.needAnotherName') : t('parts.needAName'));

export interface NameState {
  name: string;
  setName: (v: string) => void;
  /** what it will be called: what was typed, else the suggestion */
  final: string;
  suggested: string;
  /** what is wrong with it, as a sentence */
  problem?: string;
  /** the flow made it with this id: its own name is no longer taken */
  setMade: (id: string) => void;
  need: string;
}

/** A name filled from what was chosen (editable), checked against the type's names. */
export function useName(type: ResourceType, suggested: string): NameState {
  const [name, setName] = useState('');
  const [made, setMade] = useState('');
  const list = useList(type);
  const final = name.trim() || suggested.trim();
  const problem = !final
    ? t('parts.giveItAName')
    : final.length > 100
      ? t('parts.keepTheNameUnder100')
      : // the rest of the rule Core holds a name to (shared/text.ts), said here in the reader's language
        resourceNameProblem(final)
        ? t('parts.nameControlChars')
        : list.some((r) => r.name === final && r.id !== made)
          ? t('parts.aVNamedNExists', { type, n: final })
          : undefined;
  return { name, setName, final, suggested, problem, setMade, need: nameNeed(final) };
}

/** The name's field; `alone` on a step named for it (the step's title is its label). */
export function NameField(p: { n: NameState; description?: ReactNode; alone?: boolean }): ReactNode {
  // a problem is said under the field once something was typed (the suggestion's own is the step's why)
  const error = p.n.name.trim() ? p.n.problem : undefined;
  return (
    <Field invalid={!!error} className="max-w-md">
      {p.alone ? null : <FieldLabel>{t('parts.name')}</FieldLabel>}
      <Input
        value={p.n.name}
        onValueChange={(v) => p.n.setName(String(v))}
        placeholder={p.n.suggested || t('parts.somethingYouWillRecognise')}
        aria-label={p.alone ? t('parts.name') : undefined}
        spellCheck={false}
        autoComplete="off"
      />
      {error ? (
        <FieldError match>{error}</FieldError>
      ) : (
        <FieldDescription>{p.description ?? t('parts.filledInFromWhatYou')}</FieldDescription>
      )}
    </Field>
  );
}

// ---------------------------------------------------------------- schedules

/** Core's time zone, or the browser's */
export const zoneOf = (tz = ''): string =>
  tz || (store.core() as { timezone?: string } | null)?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;

/** why `nextRuns` gives none, in the person's language */
export const unreadWords = (r: { error?: string; said?: Coded }) => (r.said ? tk(r.said.code, r.said.params, r.error) : r.error);

/** what is wrong with a schedule, in words (undefined: it reads, or it is empty) */
export function scheduleProblem(format: 'English' | 'Cron', text: string): string | undefined {
  if (!text.trim()) return undefined;
  const error = unreadWords(nextRuns(format, text.trim(), zoneOf(), 1));
  return error ? t('parts.vigilCannotReadThisError', { error }) : undefined;
}

/** "every day at 03:00" or cron, read back in words with its next runs while it is typed. */
export function ScheduleField(p: {
  format: 'English' | 'Cron';
  onFormat: (f: 'English' | 'Cron') => void;
  value: string;
  onInput: (v: string) => void;
}): ReactNode {
  useValue(store.core);
  const zone = zoneOf();
  const text = p.value.trim();
  const preview = useMemo(() => (text ? nextRuns(p.format, text, zone, 3) : null), [p.format, text, zone]);
  const error = preview?.error;
  const when = useMemo(
    () =>
      new Intl.DateTimeFormat(locale(), {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: zone,
      }),
    // the language worn is read as it draws
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [zone, locale()],
  );
  return (
    <div data-slot="flow-schedule" className="grid min-w-0 gap-3">
      <SegmentedControl<'English' | 'Cron'>
        aria-label={t('parts.scheduleFormat')}
        size="sm"
        value={p.format}
        onValueChange={p.onFormat}
        className="justify-self-start"
      >
        <SegmentedControlItem value="English">{t('parts.inWords')}</SegmentedControlItem>
        <SegmentedControlItem value="Cron">{t('parts.cron')}</SegmentedControlItem>
      </SegmentedControl>
      <Field invalid={!!error} className="max-w-md">
        <FieldLabel>{t('parts.schedule')}</FieldLabel>
        <Input
          value={p.value}
          onValueChange={(v) => p.onInput(String(v))}
          placeholder={p.format === 'Cron' ? '0 0 3 * * *' : t('parts.everyDayAt0300')}
          className={cn(p.format === 'Cron' && 'font-mono')}
          spellCheck={false}
          autoComplete="off"
        />
        {error ? (
          <FieldError match>{t('parts.vigilCannotReadThisError', { error })}</FieldError>
        ) : (
          <FieldDescription>
            {p.format === 'Cron' ? t('parts.sixFieldsWithSecondsSecond') : t('parts.forExampleEveryDayAt')}
          </FieldDescription>
        )}
      </Field>
      {preview && !error && preview.cron ? (
        <div aria-live="polite" className="flex min-w-0 items-start gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <Tile icon={CalendarClockIcon} tone="mark" />
          <span className="grid min-w-0 gap-0.5">
            <span className="text-ui font-medium text-foreground">{cronWords(preview.cron)}</span>
            <span className="text-meta text-pretty text-muted-foreground">
              {t('parts.nextJoinZoneof', { join: fmt().list(preview.runs.map((d) => when.format(d))), zoneOf: zone })}
            </span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- a git repository

export type RepoHit = ReadResult<'ListGitRepos'>[number];

export interface RepoPick {
  provider: string;
  repo: string;
  /** unset: as the host's own setting says (Core's config, a stored account), else https */
  https?: boolean;
}

/** a repository from what a person pastes: a URL (http or https), an SSH remote, host/owner/name or owner/name */
export function parseRepoAddress(s: string, host = 'github.com', https?: boolean): RepoPick | null {
  const it = s
    .trim()
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  if (!it) return null;
  let m = it.match(/^(https?):\/\/([^/\s]+)\/([^\s]+\/[^\s]+)$/);
  if (m) return { provider: m[2]!, repo: m[3]!.replace(/\/(tree|blob)\/.*$/, ''), https: m[1] === 'https' };
  m = it.match(/^git@([^:\s]+):([^\s]+\/[^\s]+)$/);
  if (m) return { provider: m[1]!, repo: m[2]!, https: true };
  m = it.match(/^((?:[\w-]+\.)+[a-z]{2,}(?::\d+)?|localhost(?::\d+)?|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?)\/([\w.-]+(?:\/[\w.-]+)+)$/i);
  if (m) return { provider: m[1]!, repo: m[2]!, https };
  if (/^[\w.-]+\/[\w.-]+$/.test(it)) return { provider: host, repo: it, https };
  return null;
}

/** a repository's icon: a branch for GitHub (and the GitHub App), a commit for any other host */
const repoIcon = (provider?: string, via?: 'app'): Icon =>
  via === 'app' || (provider ?? 'github.com') === 'github.com' ? BranchIcon : CommitIcon;

/** A repository found or listed, as a row: its tile, its name, its line, when it was pushed. */
export function RepoRow(p: {
  r: Pick<RepoHit, 'repo' | 'description' | 'private' | 'pushed_at'> & Partial<RepoHit>;
  chosen?: boolean;
  onChoose: () => void;
}): ReactNode {
  const { r } = p;
  const I = repoIcon(r.provider, r.via);
  // its facts follow its line (never at the far end of a wide row)
  const facts = [
    r.description || (r.provider && r.provider !== 'github.com' ? r.provider : ''),
    r.language ?? '',
    r.stars ? `★ ${num(r.stars)}` : '',
    r.pushed_at ? t('parts.pushedAgo', { ago: ago(r.pushed_at) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      data-slot="flow-repo"
      aria-pressed={p.chosen ?? false}
      onClick={p.onChoose}
      className={cn(
        'flex w-full min-w-0 items-center gap-3 rounded-md px-3 py-2 text-left text-ui outline-none hover:bg-accent focus-visible:focus-ring',
        p.chosen && 'bg-selected',
      )}
    >
      <Tile icon={I} tone={p.chosen ? 'mark' : undefined} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-foreground">{r.repo}</span>
          {r.private ? (
            <Badge variant="outline" className="shrink-0">
              {t('parts.private')}
            </Badge>
          ) : null}
        </span>
        {facts ? <span className="truncate text-meta text-muted-foreground">{facts}</span> : null}
      </span>
    </button>
  );
}

/** what InspectGitRepo said about the chosen repository */
type Inspection = ReadResult<'InspectGitRepo'>;

export interface GitSource {
  pick: RepoPick | null;
  choose: (x: RepoPick | null) => void;
  branch: string;
  setBranch: (b: string) => void;
  /** the repository as read (undefined while it is read, or when it could not be) */
  inspection?: Inspection;
  loading: boolean;
  inspectError?: string;
  /** the config fields it comes to: git_provider, git_https, git_account, repo, branch */
  git: () => { git_provider: string; git_https: boolean; git_account: string; repo: string; branch: string };
  /** what it still needs, as a sentence ('' when ready) */
  why: string;
  /** the same in a few words (a Need's `what`) */
  need: string;
  /** host/owner/name ("owner/name" on GitHub) */
  where: string;
}

type Account = ReadResult<'ListGitAccounts'>[number];

/** what the chooser draws that the flow does not need to know (GitSourceView reads it) */
const VIEW = Symbol('git source view');
interface GitView {
  admin: boolean;
  accounts: Account[];
  account: string;
  setAccount: (id: string) => void;
  acct?: Account;
  appOn: boolean;
  appLoading: boolean;
  q: string;
  setQ: (q: string) => void;
  found: RepoHit[];
  repos: Read<RepoHit[]>;
  searching: boolean;
  typed: RepoPick | null;
  /** the repository as last read, kept while another branch of it is read */
  shown?: Inspection;
  reread: () => void;
}
type GitSourceInner = GitSource & { [VIEW]: GitView };

/** Choosing a repository and its branch. */
export function useGitSource(): GitSource {
  const user = useUser();
  const admin = !!user?.admin;
  const accounts = useRead(() => read('ListGitAccounts'), [], { fallback: [] });
  const ghApp = useRead(() => read('GetGithubApp'), admin ? [] : null);
  const appOn = !!ghApp.value?.configured && (ghApp.value?.installations ?? 0) > 0;
  const [account, setAccount] = useState('');
  const acct = (accounts.value ?? []).find((a) => a.id === account);
  const onGithub = !acct || acct.domain === 'github.com';
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q), 280);
    return () => clearTimeout(timer);
  }, [q]);
  // ?repo= (and ?provider=, ?branch=): the repository the page was opened for
  const [pick, setPick] = useState<RepoPick | null>(() => {
    const r = query().get('repo');
    return r ? parseRepoAddress(r, query().get('provider') || 'github.com') : null;
  });
  const [branch, setBranch] = useState(() => query().get('branch') ?? '');
  const choose = useCallback((x: RepoPick | null) => {
    setPick(x);
    setBranch('');
  }, []);

  // what the search lists: the chosen account's repositories, the GitHub App's, or public GitHub's (an address is
  // chosen with Use, never sent to GitHub's search)
  const searching = !pick && onGithub && !looksLikeGitAddress(debounced) && (!!acct || appOn || debounced.trim().length > 1);
  const repos = useRead(
    () =>
      read('ListGitRepos', {
        provider: 'github.com',
        account: acct?.username || undefined,
        query: debounced || undefined,
      }),
    searching ? [acct?.username ?? '', debounced, appOn] : null,
    { fallback: [] },
  );
  const found = searching ? (repos.value ?? []) : [];

  // the chosen repository as read: its branches (and Dockerfiles), again when the branch changes; each answer carries
  // what it was read for, so one for another choice never stands for this one
  const inspectAccount = acct && pick && acct.domain === pick.provider ? acct.username : '';
  const repoKey = pick ? `${pick.https === false ? 'http:' : ''}${pick.provider}/${pick.repo}` : '';
  const readKey = `${repoKey}@${inspectAccount}#${branch}`;
  const inspection = useRead(
    () =>
      read('InspectGitRepo', {
        repo: pick!.repo,
        provider: pick!.provider,
        https: pick!.https,
        account: inspectAccount || undefined,
        branch: branch || undefined,
      }).then(
        (it) => ({ key: readKey, repo: repoKey, it, error: '' }),
        (e: unknown) => ({ key: readKey, repo: repoKey, it: undefined, error: said(e) }),
      ),
    pick ? [readKey] : null,
  );
  const current = inspection.value?.key === readKey ? inspection.value : undefined;
  const ok = current?.it;
  const inspectError = pick && current?.error ? current.error : undefined;
  const loading = !!pick && !current;
  const shown = inspection.value?.repo === repoKey ? inspection.value.it : undefined;
  const effectiveBranch = branch || ok?.branch || shown?.branch || '';

  // what typed text would choose: an address, or owner/name on the chosen account's host
  const typed = parseRepoAddress(q, acct?.domain ?? 'github.com', acct?.https == null ? undefined : Boolean(acct.https));
  const git = () => {
    if (!pick) return { git_provider: '', git_https: true, git_account: '', repo: '', branch: '' };
    return {
      git_provider: ok?.provider ?? pick.provider,
      git_https: ok?.https ?? pick.https ?? true,
      git_account: inspectAccount,
      repo: ok?.repo ?? pick.repo,
      branch: branch || ok?.branch || 'main',
    };
  };
  const why = !pick
    ? t('parts.chooseARepository')
    : inspectError
      ? t('parts.theRepositoryCouldNotBe')
      : loading
        ? t('parts.readingTheRepository')
        : '';
  const need = !pick
    ? t('parts.needARepository')
    : inspectError
      ? t('parts.aRepositoryThatReads')
      : loading
        ? t('parts.theRepositoryBeingRead')
        : '';
  const where = pick ? `${pick.provider === 'github.com' ? '' : `${pick.provider}/`}${pick.repo}` : '';

  const g: GitSourceInner = {
    pick,
    choose,
    branch: effectiveBranch,
    // the branch the repository reads as already: no new read
    setBranch: (b: string) => setBranch(!branch && b === (ok?.branch ?? shown?.branch) ? '' : b),
    inspection: ok,
    loading,
    inspectError,
    git,
    why,
    need,
    where,
    [VIEW]: {
      admin,
      accounts: accounts.value ?? [],
      account,
      setAccount,
      acct,
      appOn,
      appLoading: ghApp.loading,
      q,
      setQ,
      found,
      repos,
      searching,
      typed,
      shown,
      reread: inspection.refetch,
    },
  };
  return g;
}

/** The chooser: the account, the search or an address, the repositories found; once chosen, it and its branch. */
export function GitSourceView(p: { g: GitSource }): ReactNode {
  const v = (p.g as Partial<GitSourceInner>)[VIEW];
  if (!v) return null;
  const { g } = p;
  if (!g.pick) return <GitSearch g={g} v={v} />;
  const x = g.pick;
  const it = g.inspection ?? v.shown;
  const I = repoIcon(x.provider, it?.via);
  return (
    <div data-slot="flow-git" className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Tile icon={I} tone="mark" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <b className="truncate text-ui font-medium text-foreground">{it?.repo ?? x.repo}</b>
          <span className="truncate text-meta text-muted-foreground">
            {(it?.https ?? x.https) === false ? `${t('parts.http')} ` : ''}
            {x.provider}
            {it?.private ? ` ${t('parts.private2')}` : ''}
            {it?.via === 'app' ? ` ${t('parts.throughTheGithubApp')}` : ''}
          </span>
        </span>
        {g.loading ? <Spinner label={t('parts.readingTheRepository')} /> : null}
        <Button variant="ghost" size="sm" onClick={v.reread}>
          <RefreshIcon aria-hidden="true" />
          {t('parts.readAgain')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            g.choose(null);
            v.setQ('');
          }}
        >
          {t('parts.chooseAnother')}
        </Button>
      </div>
      {it?.description ? <p className="text-ui text-pretty text-muted-foreground">{it.description}</p> : null}
      {/* the branch, under the repository it belongs to */}
      {it?.branches.length && !g.inspectError ? (
        <Select<string>
          items={it.branches.map((b) => ({ value: b, label: b }))}
          value={g.branch || it.branch}
          onValueChange={(b) => b !== null && g.setBranch(b)}
        >
          <SelectTrigger aria-label={t('parts.branch')} className="w-64 max-w-full">
            <BranchIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {it.branches.map((b) => (
              <SelectItem key={b} value={b}>
                {b}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {g.inspectError ? (
        <div role="alert" className="grid gap-1 rounded-md border border-destructive/40 bg-destructive/8 p-3 text-ui">
          <b className="font-medium text-foreground">{t('parts.theRepositoryCouldNotBe')}</b>
          <span className="font-mono text-meta break-words whitespace-pre-wrap text-muted-foreground">{g.inspectError}</span>
        </div>
      ) : null}
    </div>
  );
}

/** Before a repository is chosen: the account, the search or an address, what it finds. */
function GitSearch({ g, v }: { g: GitSource; v: GitView }) {
  const accountItems = [
    { value: '', label: v.appOn ? t('parts.githubApp') : t('parts.publicRepositories') },
    ...v.accounts.map((a) => ({ value: a.id, label: t('parts.usernameOnV', { username: a.username, v: a.domain }) })),
  ];
  const typed = v.typed;
  const typedWords = typed
    ? typed.provider === 'github.com'
      ? typed.repo
      : `${typed.https === false ? 'http://' : ''}${typed.provider}/${typed.repo}`
    : '';
  // ?source=git (the empty list's "any address"): the address field takes the focus
  const [focus] = useState(() => query().get('source') === 'git');
  return (
    <div data-slot="flow-git" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select<string> items={accountItems} value={v.account} onValueChange={(id) => id !== null && v.setAccount(id)}>
          <SelectTrigger aria-label={t('parts.account')} className="w-56 max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {accountItems.map((a) => (
              <SelectItem key={a.value} value={a.value}>
                {a.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <SearchInput
          size="sm"
          shortcut={null}
          autoFocus={focus}
          // room for its placeholder (German's is the longest): beside the account where the step is wide, else under
          // it at the step's width; on a phone's narrower field the placeholder ends in an ellipsis, not cut off
          className="min-w-0 flex-[1_1_28rem] [&_input]:text-ellipsis"
          aria-label={t('parts.repository')}
          value={v.q}
          onValueChange={(x) => v.setQ(String(x))}
          onClear={() => v.setQ('')}
          placeholder={
            v.acct && v.acct.domain !== 'github.com'
              ? t('parts.ownerNameOnDomainOr', { domain: v.acct.domain })
              : v.account || v.appOn
                ? t('parts.filterYourRepositoriesOrPaste')
                : t('parts.searchGithubOrPasteAn')
          }
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            // Enter chooses a pasted address; it never continues the step
            e.preventDefault();
            if (typed) g.choose(typed);
          }}
        />
        {v.searching && v.repos.loading ? <Spinner /> : null}
      </div>
      {typed && !v.found.some((r) => r.repo === typed.repo) ? (
        <Button variant="outline" size="sm" className="max-w-full justify-self-start" onClick={() => g.choose(typed)}>
          <CommitIcon aria-hidden="true" />
          <span className="min-w-0 truncate">
            <Msg k="parts.useTypedwords" values={{ typedWords, b: (inner) => <b className="font-mono font-medium">{inner}</b> }} />
          </span>
        </Button>
      ) : null}
      {v.searching && v.repos.fault ? <FaultNotice of={v.repos} inline /> : null}
      {v.found.length ? (
        <ul aria-label={t('parts.repositories')} className="grid min-w-0 gap-0.5 rounded-lg border border-border p-1">
          {v.found.slice(0, 10).map((r) => (
            <li key={`${r.provider ?? ''}/${r.repo}`} className="min-w-0">
              <RepoRow r={r} onChoose={() => g.choose({ provider: r.provider || 'github.com', repo: r.repo, https: true })} />
            </li>
          ))}
        </ul>
      ) : null}
      {!v.q && !v.account && !v.appOn && !v.appLoading ? (
        <p className="text-ui text-pretty text-muted-foreground">{t('parts.pasteAnyAddressOrApp', { admin: v.admin ? 'yes' : 'no' })}</p>
      ) : null}
    </div>
  );
}

/** A switch beside its label and the line under it, in a flow's step. */
export function SwitchRow({
  label,
  line,
  checked,
  onChange,
}: {
  label: string;
  line: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="grid gap-0.5">
        <span className="text-ui font-medium text-foreground">{label}</span>
        <span className="text-ui text-muted-foreground">{line}</span>
      </span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
