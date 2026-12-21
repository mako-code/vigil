/**
 * The pieces the pages of things that run share (workflows, builds, blueprints): a target's runs of some operations,
 * live; the webhook rows of its settings and the webhook card of its Overview; its last runs on the Overview; a time to
 * come in words ("in 7 h 41 min").
 *
 *   const { runs } = useRuns('Build', id, ['RunBuild'])     newest first, the live copy of a run wins
 *   <WebhookRows d={d} kind="workflow" id={id} verbs={[{ verb: 'main', label: t('…') }]} />   in a settings form
 *   <HookCard kind="blueprint" id={id} on={!!config.webhook_enabled} verbs={…} onTab={pick} />
 *   <LastRuns runs={runs} onTab={pick} />
 *   <Countdown to={next_run} />
 *
 * A draft that follows its saved value is ConfigForm's `useDraft` (it compares by value and counts its changes as they
 * are made).
 */
import { useMemo, type ReactNode } from 'react';
import { cn } from '@/etro/lib/utils';
import { store, type UpdateItem } from '../lib/store';
import { useValue } from '../lib/signal';
import { dateTime, now, tick } from '../lib/format';
import { useTargetRuns } from '../lib/target-runs';
import type { TargetType } from '@vigil/shared';
import { Section } from './page';
import { BoolRow, FormRow, FormSection } from './ConfigForm';
import { HookAddresses } from './WebhookUrls';
import { SecretTextRow } from './SecretsLock';
import { ChangeLink, RunRow, TabLink } from './AutomateKit';
import { fmt, t } from '../i18n';

/** Every run of these operations on a target, newest first, live; `read` once Core's kept runs are in. */
export function useRuns(type: TargetType, id: string | undefined, operations: string[]): { runs: UpdateItem[]; read: boolean } {
  const all = useTargetRuns(type, id);
  const ops = operations.join(',');
  const runs = useMemo(() => all.runs.filter((u) => operations.includes(u.operation)), [all.runs, ops]);
  return { runs, read: all.read };
}

/** A webhook address's last part and what it does there ("main": Run on a push to main). */
export interface HookVerb {
  verb: string;
  label: string;
}

/** where Core takes pushes: Settings › Core's webhook address, else this window's */
function useHookUrl(kind: 'workflow' | 'blueprint', id: string) {
  const core = useValue(store.core);
  const base = core?.webhook_base_url || `${location.origin}/listener`;
  return (verb: string) => `${base}/github/${kind}/${id}/${verb}`;
}

/** A workflow's or a blueprint's webhook in its settings: Listen for pushes, then its addresses and its own secret. */
export function WebhookRows(p: {
  d: { draft: Record<string, any>; set: (k: any, v: any) => void };
  kind: 'workflow' | 'blueprint';
  id: string;
  verbs: HookVerb[];
}) {
  const url = useHookUrl(p.kind, p.id);
  return (
    <FormSection
      title={t('workflow.webhooks')}
      description={p.kind === 'workflow' ? t('workflow.webhookLine') : t('workflow.webhookLineSync')}
    >
      <BoolRow d={p.d} k="webhook_enabled" label={t('workflow.listenForPushes')} />
      {p.d.draft.webhook_enabled ? (
        <>
          <FormRow label={p.verbs.length > 1 ? t('workflow.addresses') : t('workflow.address')} layout="stack" dependent>
            <HookAddresses rows={p.verbs.map((v) => ({ what: v.label, url: url(v.verb) }))} />
          </FormRow>
          <SecretTextRow
            d={p.d}
            k="webhook_secret"
            label={t('workflow.secret')}
            line={t('workflow.overridesCoreSWebhookSecret')}
            dependent
          />
        </>
      ) : null}
    </FormSection>
  );
}

/** A card's title with its quiet facts beside it. */
function TitleFacts({ title, facts }: { title: ReactNode; facts?: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
      {title}
      {facts ? <span className="text-ui font-normal text-muted-foreground">{facts}</span> : null}
    </span>
  );
}

/**
 * A webhook as a card on an Overview's side: listening or off in its head, its addresses to copy when it listens,
 * Change to the tab that sets it (`tab`, Settings by default; for someone who may change it).
 */
export function HookCard(p: {
  kind: 'workflow' | 'blueprint';
  id: string;
  on: boolean;
  verbs: HookVerb[];
  onTab: (tab: string) => void;
  tab?: string;
}) {
  const url = useHookUrl(p.kind, p.id);
  return (
    <Section
      title={<TitleFacts title={t('workflow.webhooks')} facts={p.on ? t('workflow.listening') : t('workflow.offWord')} />}
      actions={<ChangeLink tab={p.tab ?? 'settings'} onTab={p.onTab} />}
    >
      {p.on ? (
        <HookAddresses rows={p.verbs.map((v) => ({ what: v.label, url: url(v.verb) }))} />
      ) : (
        <p className="text-ui text-muted-foreground">
          {p.kind === 'workflow' ? t('workflow.listenForPushesInTriggers') : t('workflow.listenForPushesInSettings')}
        </p>
      )}
    </Section>
  );
}

/** An Overview's last runs: the run row each (five at most), All runs opening the Runs tab. */
export function LastRuns(p: { runs: UpdateItem[]; onTab: (tab: string) => void }) {
  return (
    <Section
      title={<TitleFacts title={t('workflow.lastRuns')} facts={p.runs.length ? undefined : t('parts.nothingHasRunHereYet')} />}
      actions={
        p.runs.length ? (
          <TabLink tab="runs" onTab={p.onTab}>
            {t('parts.allRuns')}
          </TabLink>
        ) : undefined
      }
      flush
    >
      {p.runs.length ? (
        <div className="grid divide-y divide-border py-1">
          {p.runs.slice(0, 5).map((u) => (
            <RunRow key={u.id} u={u} />
          ))}
        </div>
      ) : null}
    </Section>
  );
}

/**
 * The time to a moment to come, to the minute, in the reader's language: "in 2 d 4 h", "in 7 h 41 min", "in 12 min",
 * "now" once it is there. Still at rest: it follows the window's clock (every 15 s), never the second.
 */
export function Countdown(p: { to: number; className?: string }) {
  useValue(tick);
  const left = p.to - now();
  const words = left <= 0 ? t('parts.now') : t('parts.inSpanwords', { spanWords: fmt().span(left >= 60_000 ? left / 1000 : 60) });
  return (
    <time dateTime={new Date(p.to).toISOString()} title={dateTime(p.to)} className={cn('tabular-nums', p.className)}>
      {words}
    </time>
  );
}
