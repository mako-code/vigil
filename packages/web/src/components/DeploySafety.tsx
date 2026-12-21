/**
 * Deploy safety in the UI: when a resource deploys (pushes, tags, releases, by hand) said in a sentence, the "After
 * deploy" settings (verify, health URL, roll back), the mark a run that rolled back wears in a resource's runs, and the
 * deployed ref ("v1.4.2 · abc1234").
 */
import type { ReactNode } from 'react';
import { effectiveTriggers, exampleTag, isPattern, type DeployOn } from '@vigil/shared';
import { CalendarClockIcon, ChevronRightIcon, WebhookIcon } from '@/etro/ui/icons';
import { buttonVariants } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import { A } from '../lib/router';
import { BoolRow, FormSection, ListRow, NumberRow, TextRow } from './ConfigForm';
import { t, fmt } from '../i18n';

type Draft = { draft: Record<string, any>; set: (k: any, v: any) => void };

export type Kind = 'app' | 'build' | 'workflow' | 'blueprint';

/**
 * The triggers in a sentence, in the person's language ("Deploys when a tag like v1.2.3 is pushed, and on every push
 * to main."): the shared describeTriggers' sentence (Core's, English) said through messages. `name` leads it when given
 * ("web deploys …"); `ci` adds the signed request from CI.
 */
export function describeIn(tr: DeployOn, kind: Kind, o: { name?: string; ci?: boolean } = {}): string {
  const name = o.name || 'none';
  if (tr.manual) return t('parts.trigManual', { name, kind });
  const or = (xs: string[]) => fmt().list(xs, 'or');
  const parts: string[] = [];
  if (tr.tags.length) {
    const exact = tr.tags.filter((x) => !isPattern(x));
    const pats = tr.tags.filter(isPattern);
    if (pats.length) parts.push(t('parts.trigTagLike', { tags: or(pats.map(exampleTag)) }));
    if (exact.length) parts.push(t('parts.trigTag', { tags: or(exact) }));
  }
  if (tr.releases) parts.push(tr.prereleases ? t('parts.trigPrerelease') : t('parts.trigRelease'));
  if (tr.push.length) {
    const exact = tr.push.filter((x) => !isPattern(x));
    const pats = tr.push.filter(isPattern);
    if (exact.length) parts.push(t('parts.trigPush', { branches: or(exact) }));
    if (pats.length) parts.push(t('parts.trigPushLike', { branches: or(pats) }));
  }
  if (!parts.length) return t('parts.trigNone', { name, kind });
  const from = tr.github_app ? (kind === 'blueprint' ? 'blueprint' : 'app') : 'none';
  return t('parts.trigSentence', { name, kind, parts: fmt().list(parts), from, ci: tr.ci ? 'yes' : 'no' });
}

/** The triggers a saved or drafted config is under, in a sentence. */
export function triggerSentence(config: { deploy_on?: Partial<DeployOn>; branch?: string } | undefined, kind: Kind): string {
  return describeIn(effectiveTriggers(config?.deploy_on, config?.branch || 'main'), kind);
}

const TITLE: Record<Kind, () => string> = {
  app: () => t('parts.whenToDeploy'),
  build: () => t('parts.whenToBuild'),
  blueprint: () => t('parts.whenToSync'),
  workflow: () => t('parts.whenToRun'),
};

/**
 * "When to deploy": pushes to branches, tags, releases, or only by hand, with the result in one sentence. The
 * schedules and the image auto update sit beside it (linked, not repeated). The switches and lists edit the draft's
 * `deploy_on` through a draft of their own over it, so they are the form's rows (read-only for View as every row is).
 */
export function WhenToDeploy({ d, kind, links }: { d: Draft; kind: Kind; links?: ReactNode }) {
  const on: Partial<DeployOn> = d.draft.deploy_on ?? {};
  const put = (patch: Partial<DeployOn>) =>
    d.set('deploy_on', {
      push: [],
      tags: [],
      releases: false,
      prereleases: false,
      manual: false,
      github_app: false,
      ci: false,
      poll: false,
      poll_interval_s: 0,
      ...on,
      ...patch,
    });
  const od: Draft = { draft: on, set: (k: keyof DeployOn, v: unknown) => put({ [k]: v }) };
  const branch = d.draft.branch || 'main';
  const Mark = on.manual ? CalendarClockIcon : WebhookIcon;
  return (
    <FormSection title={TITLE[kind]()}>
      <p className="flex items-start gap-2 px-5 py-3 text-ui text-foreground" aria-live="polite">
        <Mark aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span>{triggerSentence(d.draft, kind)}</span>
      </p>
      <BoolRow d={od} k="manual" label={t('parts.onlyByHand')} line={t('parts.noPushTagOrRelease', { kind })} />
      {!on.manual ? (
        <>
          <ListRow
            d={od}
            k="push"
            label={t('parts.pushesTo')}
            line={t('parts.branchNamesOrPatternsMain', {
              v: on.tags?.length || on.releases ? t('parts.takesNoPushes') : t('parts.takesPushesToBranch', { branch }),
            })}
            placeholder={branch}
            dependent
          />
          <ListRow d={od} k="tags" label={t('parts.tags')} line={t('parts.tagPatternsVV0')} placeholder="v*" dependent />
          <BoolRow d={od} k="releases" label={t('parts.releases')} line={t('parts.whenAReleaseIsPublished')} dependent />
          {on.releases ? (
            <BoolRow d={od} k="prereleases" label={t('parts.preReleasesToo')} line={t('parts.otherwiseAPreReleaseIs')} dependent />
          ) : null}
          <BoolRow
            d={od}
            k="github_app"
            label={t('parts.fromTheGithubApp')}
            line={kind === 'blueprint' ? t('parts.pushesTheGithubAppHears') : t('parts.pushesAndReleasesTheGithub', { kind })}
          />
          {/* the third way a push arrives: Vigil asks the repository (a blueprint from git does on every poll already) */}
          {kind === 'app' || kind === 'build' ? <PollRows on={on} put={put} kind={kind} /> : null}
          {/* a CI body names no branch or tag, so it has a switch of its own (off: refused) */}
          {kind === 'app' ? <CiRow checked={!!on.ci} onChange={(v) => put({ ci: v })} /> : null}
        </>
      ) : null}
      {links ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">{links}</div> : null}
    </FormSection>
  );
}

/**
 * Check for new commits (`deploy_on.poll`), and how often (`poll_interval_s`, shown in minutes; 0 takes Core's
 * interval): for a Vigil the git host cannot reach.
 */
function PollRows({ on, put, kind }: { on: Partial<DeployOn>; put: (patch: Partial<DeployOn>) => void; kind: 'app' | 'build' }) {
  return (
    <>
      <BoolRow
        d={{ draft: { poll: !!on.poll }, set: (_k: string, v: boolean) => put({ poll: v }) }}
        k="poll"
        label={t('parts.checkForNewCommits')}
        line={t('parts.checkForNewCommitsLine', { kind })}
      />
      {on.poll ? (
        <NumberRow
          d={{
            draft: { m: Math.round((on.poll_interval_s ?? 0) / 60) },
            set: (_k: string, v: number) => put({ poll_interval_s: v > 0 ? Math.min(1440, Math.max(1, Math.round(v))) * 60 : 0 }),
          }}
          k="m"
          label={t('parts.checkEvery')}
          suffix={t('parts.min')}
          min={0}
          max={1440}
          line={t('parts.checkEveryLine')}
          dependent
        />
      ) : null}
    </>
  );
}

/** The switch for a signed request from CI (apps and deployments; off by default). */
export function CiRow({ checked, onChange, dependent }: { checked: boolean; onChange: (v: boolean) => void; dependent?: boolean }) {
  return (
    <BoolRow
      d={{ draft: { ci: checked }, set: (_k: string, v: boolean) => onChange(v) }}
      k="ci"
      label={t('parts.aSignedRequestFromCi')}
      line={t('parts.yourPipelineDeploysItWith')}
      dependent={dependent}
    />
  );
}

/** A link to the schedules, for the "When to deploy" group. */
export function SchedulesLink() {
  return (
    <A href="/workflows?tab=schedules" morph={false} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'gap-1.5')}>
      <CalendarClockIcon aria-hidden="true" />
      {t('workflow.onAScheduleAWorkflow')}
      <ChevronRightIcon aria-hidden="true" className="text-muted-foreground" />
    </A>
  );
}

/** The "After deploy" group of an app's or deployment's Settings. */
export function AfterDeployRows({ d, kind }: { d: Draft; kind: 'app' | 'deployment' }) {
  const app = kind === 'app';
  return (
    <FormSection title={t('parts.afterDeploy')} description={app ? t('parts.aDeployCountsOnceIts') : t('parts.aDeployCountsOnceThe')}>
      <NumberRow
        d={d}
        k="verify_s"
        label={t('parts.watchFor')}
        suffix={t('apps.seconds')}
        min={0}
        max={900}
        line={app ? t('parts.howLongToWatchThe') : t('parts.howLongToWatchThe2')}
      />
      {(d.draft.verify_s ?? 0) > 0 ? (
        <>
          <TextRow
            d={d}
            k="health_url"
            label={t('parts.healthUrl')}
            line={t('parts.askedFromTheServerIt')}
            placeholder="http://localhost:8080/health"
            type="url"
            mono
            dependent
          />
          {d.draft.health_url ? (
            <TextRow
              d={d}
              k="health_expect"
              label={t('parts.answersThatPass')}
              placeholder="200-399"
              line={t('parts.statusCodesAsRangesOr')}
              mono
              dependent
            />
          ) : null}
          <BoolRow
            d={d}
            k="rollback_on_failure"
            label={t('parts.rollBackWhenItFails')}
            line={app ? t('parts.deployTheLastReleaseThat') : t('parts.putThePreviousContainerBack')}
            dependent
          />
        </>
      ) : null}
    </FormSection>
  );
}

/** a service with no health check is done once it has run this long without a restart (the agent's rule, verify.go) */
const SETTLE_S = 5;

/** The After deploy settings in a few words, for an Overview: "Done once it has run 5 s without a restart (waits 20 s at most), rolls back…". */
export function afterDeployWords(config: { verify_s?: number; health_url?: string; rollback_on_failure?: boolean } | undefined): string {
  const s = config?.verify_s ?? 0;
  if (!s) return t('parts.notWatchedAfterItStarts');
  return [
    t('parts.doneOnceItRan', { settle: Math.min(SETTLE_S, s), s, longer: s > SETTLE_S ? 'yes' : 'no' }),
    config?.health_url ? t('parts.withAHealthUrl') : '',
    config?.rollback_on_failure ? t('parts.rollsBackWhenItFails') : '',
  ]
    .filter(Boolean)
    .join(', ');
}
