/**
 * What changed, in Etro's recent-activity: the runs that change something (a deploy, an image update, a blueprint
 * applied, a build, a workflow with what it started) and the secret changes, newest first, about eight lines. Runs of
 * alike changes fold into one line that opens to show each (a schedule's repeats; "Added RS_TOKEN" in two
 * environments). Each line's mark and note say its state in words: done, failed, under way (its step and its time
 * ticking), a secret change applied or waiting for approval. While the pointer or the focus is in the card, or its top
 * is scrolled away, new changes wait behind "Show N new" (lib/held-new); otherwise they arrive at once. A line opens the
 * run, or the environment; a folded line, opened, lists its parts, each a link to its own run or environment. "Show N
 * new" floats over the top of the list, so its place takes no room while nothing waits and nothing moves when it comes.
 */
import { useEffect, useMemo, useState, type ComponentType, type RefObject } from 'react';
import { RecentActivity, foldActivity, type ActivityEvent, type ActivityKindSpec, type ActivityLine } from '@/etro/ui/recent-activity';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { buttonVariants } from '@/etro/ui/button';
import { KeyRoundIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { Section } from '../../components/page';
import { useHeldNew } from '../../lib/held-new';
import { A, go, useQuery } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { lineWords, type Change, type ChangeKind, type Words } from './model';
import { t } from '../../i18n';

/** about this many lines, folded */
const LINES = 8;

type KindIcon = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
/** a run's mark in its state's ink (done, failed, under way), as Etro's StatusMark draws it everywhere */
const runMark = (status: MarkStatus): KindIcon =>
  function RunMark() {
    return <StatusMark status={status} size="sm" aria-hidden="true" className="[--status-mark-size:0.875rem]" />;
  };
const keyMark = (ink: string): KindIcon =>
  function KeyMark({ className }) {
    return <KeyRoundIcon aria-hidden="true" className={cn(className, ink)} />;
  };
const ICON: Record<ChangeKind, KindIcon> = {
  done: runMark('success'),
  failed: runMark('failed'),
  working: runMark('running'),
  secret: keyMark('text-muted-foreground'),
  secretWaiting: keyMark('text-warning-text'),
};

type Event = ActivityEvent & Change;

/**
 * A part of a folded line, as a link to its own run or environment. Etro's recent-activity types a part's `detail` as
 * text, but draws it only as the child of the opened line's TimelineTitle (for these kinds it is read nowhere else:
 * their sentence and note are `say` and `note`), so an element is drawn as it is.
 */
const partLink = (c: Change, words: string) =>
  (
    <A href={c.href} morph={false} className="rounded-sm underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
      {words}
    </A>
  ) as unknown as string;

/**
 * Etro's "Show N new" holds a row of its own between the filters and the list (empty while nothing waits): here it takes
 * no room, and the button floats over the list's top when something waits.
 */
const PILL =
  '[&>:nth-child(2)]:relative [&>:nth-child(2)]:z-10 [&>:nth-child(2)]:-mt-3 [&>:nth-child(2)]:h-0 [&>:nth-child(2)]:min-h-0 [&>:nth-child(2)]:overflow-visible';

/** where a line leads: the run's page, or the environment's (the secrets' when the line folds several) */
const hrefOf = (events: Event[]) => {
  const first = events[0]!;
  if (!first.secret || events.every((e) => e.href === first.href)) return first.href;
  return '/secrets';
};

export function WhatChanged({ changes, words }: { changes: Change[]; words: Words }) {
  const filtered = !!useQuery().get('tags');
  const live = useValue(store.running);
  const held = useHeldNew(changes, { key: (c) => c.id, ts: (c) => c.at });
  // a second's tick while anything runs (its time on the note); the item keeps its own clock for "when"
  const working = changes.some((c) => c.kind === 'working');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!working) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [working]);

  const kinds = useMemo(() => {
    const spec = (kind: ChangeKind, filter?: string): ActivityKindSpec => {
      const said = (line: ActivityLine) =>
        lineWords(words, line.events as Event[], { now, live: kind === 'working' ? live[line.id] : undefined });
      return {
        icon: ICON[kind],
        filter,
        fold: true,
        parts: kind === 'secret' || kind === 'secretWaiting' ? t('dashboard.foldChanges') : t('dashboard.foldRuns'),
        say: (line) => said(line).sentence,
        note: (line) => said(line).note,
      };
    };
    return {
      failed: spec('failed', t('state.Failed')),
      secret: spec('secret', t('dashboard.secrets')),
      done: spec('done'),
      working: spec('working'),
      secretWaiting: spec('secretWaiting'),
    } satisfies Record<ChangeKind, ActivityKindSpec>;
  }, [words, now, live]);

  const event = (c: Change): Event => ({ ...c, detail: partLink(c, lineWords(words, [c], { now }).part(c)) });
  // about eight lines: the changes of the first lines once they are folded as the item folds them
  const lines = foldActivity(held.shown, undefined, () => true);
  const keep = new Set(lines.slice(0, LINES).flatMap((l) => l.events.map((e) => e.id)));
  const shown = held.shown.filter((c) => keep.has(c.id)).map(event);
  const running = changes.filter((c) => c.kind === 'working').length;

  return (
    <Section className="py-0">
      <div ref={held.top as RefObject<HTMLDivElement>} data-dash="changes" {...held.rows}>
        <RecentActivity
          label={t('dashboard.whatChanged')}
          events={shown}
          waiting={held.fresh.map(event)}
          onShowWaiting={held.release}
          kinds={kinds}
          onOpen={(line) => go(hrefOf(line.events as Event[]))}
          className={PILL}
        />
        {!changes.length ? (
          <p className="px-2 pb-2 text-ui text-muted-foreground">
            {filtered ? t('dashboard.noMatchingChanges') : t('dashboard.nothingChangedYet')}
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <span className="text-meta text-muted-foreground tabular-nums" role="status">
            {running ? t('dashboard.runningRunning', { running }) : null}
          </span>
          <A href="/activity" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
            {t('dashboard.allActivity')}
          </A>
        </div>
      </div>
    </Section>
  );
}
