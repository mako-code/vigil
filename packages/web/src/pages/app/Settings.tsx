/**
 * An app's Settings tab (AppPage.tsx): an index of its sections at the top, then the sections people change (where it
 * runs, its source, how it deploys, when, its secrets, image updates, webhooks, alerts) open, and the rows few need (the
 * compose project's name, extra arguments, services left out, commands before and after a deploy, a command wrapper,
 * secrets left as written) in one Advanced section, closed until opened, its trigger saying how many of them are set.
 * Its environment files are the Environment tab's. Read-only for someone who may only view it (ConfigForm's sections
 * and save bar say so); the save bar counts the changes, keeps a conflict with a save made elsewhere, and saves on
 * Cmd/Ctrl-S.
 */
import { useState, type ReactNode } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { buttonVariants } from '@/etro/ui/button';
import { DownloadIcon } from '@/etro/ui/icons';
import type { MaintenanceWindow } from '@vigil/shared';
import { MaintenanceEditor } from '../../components/MaintenanceEditor';
import { cn } from '@/etro/lib/utils';
import { SecretTextRow } from '../../components/SecretsLock';
import { WebhookUrls } from '../../components/WebhookUrls';
import { ConfigFilesRow, filesHold, RegistryRows, WhereRows } from '../../components/AppFields';
import { ImageSettings } from '../../components/AppImage';
import {
  BoolRow,
  CodeRow,
  FormRow,
  FormSection,
  ListRow,
  LongTextRow,
  NumberRow,
  SaveBar,
  SelectRow,
  TextRow,
  useDraft,
} from '../../components/ConfigForm';
import { GitFields } from '../../components/GitFields';
import { ScanPolicyRows } from '../../components/ScanPolicyRows';
import { AfterDeployRows, CiRow, SchedulesLink, WhenToDeploy } from '../../components/DeploySafety';
import { ChecksEditor } from '../../components/Checks';
import { SecretsSettings } from '../../components/SecretsSection';
import { SectionIndex } from '../../components/SectionIndex';
import { useCanChange } from '../../lib/access';
import { useMediaQuery } from '../../lib/media';
import { t } from '../../i18n';

type Source = 'vigil' | 'git' | 'host' | 'image';

const WRAPPED = ['up', 'pull', 'build', 'down', 'start', 'stop', 'restart', 'run', 'logs', 'config', 'ps'];

/** args people add to `docker compose up` and `docker compose build` */
const UP_ARGS = [
  '--force-recreate',
  '--remove-orphans',
  '--no-deps',
  '--wait',
  '--quiet-pull',
  '--build',
  '--always-recreate-deps',
  '--renew-anon-volumes',
  '--pull always',
]; // i18n-ignore: code

const BUILD_ARGS = ['--no-cache', '--pull', '--parallel', '--quiet'];

/** One of the tab's sections, where the index lands (`data-section`). */
function Part({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div data-section={id} className="grid min-w-0 scroll-mt-4 gap-5">
      {children}
    </div>
  );
}

export function Settings({ app, save }: { app: any; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft<Record<string, any>>(app.config);
  const canChange = useCanChange();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const source = (d.draft.source ?? 'vigil') as Source;
  // where the compose comes from: four choices in a row, a select on a phone (the row does not fit there)
  const wide = useMediaQuery('(min-width: 640px)');
  const sourceChoices: { value: Source; label: string }[] = [
    { value: 'vigil', label: t('apps.writtenHere') },
    { value: 'git', label: t('apps.gitRepo') },
    { value: 'host', label: t('apps.filesOnHost') },
    { value: 'image', label: t('apps.oneImage') },
  ];
  const setSource = (v: Source) =>
    d.setDraft((prev) => ({
      ...prev,
      source: v,
      ...(v === 'git' && !prev.repo ? { repo: app.config.repo || 'owner/repo' } : {}),
    }));
  // the services the files declare (else the ones deployed), for the config files' pickers
  const serviceNames = [
    ...new Set<string>(
      ((app.info?.latest_services?.length ? app.info.latest_services : app.info?.deployed_services) ?? []).map((x: any) => x.service_name),
    ),
  ];
  // how many of the advanced rows are set: said on the fold
  const advancedSet = [
    d.draft.project_name,
    d.draft.skip_secret_interp,
    d.draft.up_args?.length,
    d.draft.untracked_services?.length,
    d.draft.before_deploy?.command,
    d.draft.after_deploy?.command,
    d.draft.command_wrapper,
  ].filter(Boolean).length;
  const sections = [
    { id: 'where', label: t('apps.whereItRuns') },
    { id: 'source', label: t('apps.source') },
    ...(source === 'image' ? [{ id: 'image', label: t('apps.theImage') }] : []),
    { id: 'deploying', label: t('apps.deploying') },
    ...(source === 'git' ? [{ id: 'when', label: t('parts.whenToDeploy') }] : []),
    { id: 'secrets', label: t('secretuse.secrets') },
    { id: 'updates', label: t('apps.imageUpdatesTitle') },
    { id: 'webhooks', label: t('apps.webhooks') },
    { id: 'alerts', label: t('apps.alerts') },
    { id: 'advanced', label: t('apps.advanced') },
  ];
  // the form and its save bar together (the bar's own margin above it); the room after the bar is wider than that, so
  // the Protection card the page puts below reads as a card of its own, which saves itself
  return (
    <div className="grid min-w-0 pb-5">
      <div className="grid min-w-0 gap-5">
        <SectionIndex label={t('apps.settingsSections')} items={sections} />
        <Part id="where">
          <FormSection title={t('apps.whereItRuns')}>
            <WhereRows d={d} />
            <ListRow d={d} k="links" label={t('apps.links')} placeholder="https://app.example.com" line={t('apps.shownOnTheAppS')} />
          </FormSection>
        </Part>
        <Part id="source">
          <FormSection title={t('apps.source')}>
            <FormRow label={t('apps.composeComesFrom')} description={t('apps.writtenHereAGitRepo')}>
              {wide ? (
                <SegmentedControl<Source>
                  size="sm"
                  disabled={!canChange}
                  aria-label={t('apps.composeComesFrom')}
                  value={source}
                  onValueChange={setSource}
                >
                  {sourceChoices.map((c) => (
                    <SegmentedControlItem key={c.value} value={c.value}>
                      {c.label}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              ) : (
                <Select<Source>
                  items={sourceChoices}
                  value={source}
                  disabled={!canChange}
                  onValueChange={(v) => v !== null && setSource(v)}
                >
                  <SelectTrigger size="sm" aria-label={t('apps.composeComesFrom')} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sourceChoices.map((c) => (
                      <SelectItem key={c.value} value={c.value}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormRow>
            {source === 'git' ? (
              <>
                <GitFields d={d} dependent />
                <TextRow
                  d={d}
                  k="checkout_dir"
                  label={t('apps.clonePath')}
                  placeholder={t('apps.appsName', { name: app.name })}
                  line={t('apps.whereTheRepoIsChecked')}
                  dependent
                  mono
                />
                <BoolRow d={d} k="fresh_clone" label={t('apps.cloneFreshEveryDeploy')} line={t('apps.insteadOfPullingIntoThe')} dependent />
                <BoolRow
                  d={d}
                  k="scan_repo_for_secrets"
                  label={t('apps.scanTheRepoForSecrets')}
                  line={t('apps.scanTheRepoForSecretsLine')}
                  dependent
                />
              </>
            ) : null}
            {source === 'git' || source === 'host' ? (
              <>
                <TextRow
                  d={d}
                  k="directory"
                  label={t('apps.runDirectory')}
                  placeholder={source === 'host' ? t('apps.optAppsApp') : '.'}
                  line={source === 'host' ? t('apps.theFolderOnTheServer2') : t('apps.theFolderInsideTheRepo')}
                  mono
                />
                <ListRow d={d} k="files" label={t('apps.composeFiles')} placeholder="compose.yaml" line={t('apps.moreThanOneIsCombined')} />
              </>
            ) : null}
            {source !== 'image' ? <ConfigFilesRow d={d} services={serviceNames} /> : null}
          </FormSection>
        </Part>
        {source === 'image' ? (
          <Part id="image">
            <ImageSettings d={d} swarm={!!d.draft.swarm_id} />
          </Part>
        ) : null}
        <Part id="deploying">
          <FormSection title={t('apps.deploying')}>
            <BoolRow d={d} k="pull" label={t('apps.pullImagesFirst')} line={t('apps.dockerComposePullBeforeEvery')} />
            <BoolRow d={d} k="compose_build" label={t('apps.buildImages')} line={t('apps.dockerComposeBuildForServices')} />
            {d.draft.compose_build ? (
              <ListRow
                d={d}
                k="build_args"
                label={t('apps.buildArguments')}
                suggestions={BUILD_ARGS}
                line={t('apps.addedToDockerComposeBuild')}
                dependent
              />
            ) : null}
            <SelectRow
              d={d}
              k="recreate"
              label={t('apps.recreate')}
              line={t('apps.recreateLine')}
              options={[
                { value: 'changed', label: t('apps.recreateChanged') },
                { value: 'always', label: t('apps.recreateAlways') },
              ]}
            />
          </FormSection>
          <AfterDeployRows d={d} kind="app" />
          <ChecksEditor d={d} />
        </Part>
        {source === 'git' ? (
          <Part id="when">
            <WhenToDeploy
              d={d}
              kind="app"
              links={
                <>
                  <span className="inline-flex items-center gap-1.5 text-ui text-muted-foreground">
                    <DownloadIcon aria-hidden="true" className="size-4" />
                    {d.draft.auto_update ? t('apps.alsoWhenANewerImage') : t('apps.onANewerImageImage')}
                  </span>
                  <SchedulesLink />
                </>
              }
            />
          </Part>
        ) : null}
        <Part id="secrets">
          <SecretsSettings d={d} saved={app.config} />
        </Part>
        <Part id="updates">
          <FormSection title={t('apps.imageUpdatesTitle')}>
            <BoolRow d={d} k="check_updates" label={t('apps.checkForNewerImages')} line={t('apps.comparesEachRunningImageS')} />
            <LongTextRow
              d={d}
              k="follow_tags"
              label={t('apps.followNewerTags')}
              placeholder={t('apps.web1XStable')}
              line={t('apps.serviceRuleOneALine')}
            />
            {(d.draft.follow_tags ?? '').trim() ? (
              <BoolRow d={d} k="follow_prereleases" label={t('apps.prereleasesToo')} line={t('apps.tagsSuchAs20')} dependent />
            ) : null}
            <BoolRow d={d} k="auto_update" label={t('apps.updateAutomatically')} line={t('apps.redeployTheServicesWhoseImages')} />
            {d.draft.auto_update ? (
              <>
                <BoolRow
                  d={{
                    draft: { all: d.draft.auto_update_scope === 'all' },
                    set: (_k: string, v: boolean) => d.set('auto_update_scope', v ? 'all' : 'changed'),
                  }}
                  k="all"
                  label={t('apps.redeployEveryService')}
                  line={t('apps.notOnlyTheOnesWith')}
                  dependent
                />
                <ListRow d={d} k="auto_update_except" label={t('apps.neverAutoUpdate')} dependent />
                <NumberRow
                  d={d}
                  k="auto_update_delay_minutes"
                  label={t('apps.waitBeforeUpdating')}
                  suffix={t('apps.min')}
                  min={0}
                  line={t('apps.letAFreshImageSettle')}
                  dependent
                />
                {/* update only during these windows: outside them a newer image is found, shown and alerted on, and waits */}
                {/* the windows take the whole width, under their label (as a server's maintenance windows do) */}
                <FormRow
                  label={t('apps.updateOnlyDuring')}
                  description={t('apps.updateOnlyDuringLine')}
                  layout="stack"
                  dependent
                  className="@[700px]:grid-cols-1"
                >
                  <MaintenanceEditor
                    value={(d.draft.auto_update_windows ?? []) as MaintenanceWindow[]}
                    onChange={(ws) => d.set('auto_update_windows', ws)}
                    what={app.name}
                    empty={t('apps.noUpdateWindows')}
                    openIcon={DownloadIcon}
                  />
                </FormRow>
              </>
            ) : null}
          </FormSection>
          <FormSection title={t('apps.privateImages')}>
            <RegistryRows d={d} />
          </FormSection>
          <ScanPolicyRows d={d} />
        </Part>
        <Part id="webhooks">
          <FormSection title={t('apps.webhooks')} description={t('apps.yourGitHostTellsVigil')}>
            <BoolRow d={d} k="webhook_enabled" label={t('apps.listenToTheGitHost')} />
            {d.draft.webhook_enabled ? (
              <>
                {/* an app with no git source has no When to deploy: its CI switch sits here */}
                {source !== 'git' ? (
                  <CiRow
                    checked={!!d.draft.deploy_on?.ci}
                    onChange={(v) => d.set('deploy_on', { ...(d.draft.deploy_on ?? {}), ci: v })}
                    dependent
                  />
                ) : null}
                <FormRow label={t('apps.addresses')} layout="stack" dependent>
                  <WebhookUrls type="App" id={app.id} refresh={[app.config.webhook_secret, JSON.stringify(app.config.deploy_on)]} />
                </FormRow>
                <BoolRow
                  d={d}
                  k="push_always_deploys"
                  label={t('apps.deployEvenWhenNothingChanged')}
                  line={t('apps.aPushToTheBranch')}
                  dependent
                />
                <SecretTextRow
                  d={d}
                  k="webhook_secret"
                  label={t('apps.secretForThisApp')}
                  line={t('apps.overridesCoreSWebhookSecret')}
                  dependent
                />
              </>
            ) : null}
          </FormSection>
        </Part>
        <Part id="alerts">
          <FormSection title={t('apps.alerts')}>
            <BoolRow d={d} k="alerts_on" label={t('apps.alertWhenItsStateChanges')} />
          </FormSection>
        </Part>
        <Part id="advanced">
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <FormSection
              title={t('apps.advanced')}
              description={t('apps.advancedLine')}
              actions={
                <CollapsibleTrigger className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'gap-1.5')}>
                  {t('apps.showAdvanced')}
                  {advancedSet ? (
                    <span className="text-meta font-normal text-muted-foreground">{t('apps.advancedSet', { n: advancedSet })}</span>
                  ) : null}
                  <CollapsibleIcon />
                </CollapsibleTrigger>
              }
            >
              <CollapsibleContent>
                <div className="grid [&>*+*]:border-t [&>*+*]:border-border">
                  <TextRow
                    d={d}
                    k="project_name"
                    label={t('apps.projectName')}
                    placeholder={app.name}
                    line={d.draft.swarm_id ? t('apps.dockerAppDeployNamesThe') : t('apps.dockerComposePEmptyUses')}
                    mono
                  />
                  <ListRow
                    d={d}
                    k="up_args"
                    label={t('apps.extraUpArguments')}
                    suggestions={UP_ARGS}
                    line={d.draft.swarm_id ? t('apps.addedToDockerAppDeploy') : t('apps.addedToDockerComposeUp')}
                  />
                  <ListRow d={d} k="untracked_services" label={t('apps.ignoreServices')} line={t('apps.leftOutOfTheApp')} />
                  <CodeRow
                    d={d}
                    k="before_deploy"
                    path={['command']}
                    label={t('apps.commandBeforeDeploy')}
                    lang="shell"
                    placeholder={t('apps.runsInTheAppS')}
                  />
                  <CodeRow
                    d={d}
                    k="after_deploy"
                    path={['command']}
                    label={t('apps.commandAfterDeploy')}
                    lang="shell"
                    placeholder={t('apps.eGAMigrationDocker')}
                  />
                  <TextRow
                    d={d}
                    k="command_wrapper"
                    label={t('apps.composeCommandWrapper')}
                    placeholder={t('apps.sopsExecEnvEnvEnc')}
                    line={t('apps.composeCommandIsReplacedBy')}
                    mono
                  />
                  {d.draft.command_wrapper ? (
                    <ListRow
                      d={d}
                      k="command_wrapper_for"
                      label={t('apps.wrapOnly')}
                      suggestions={WRAPPED}
                      line={t('apps.theComposeSubcommandsThatGo')}
                      dependent
                    />
                  ) : null}
                  <BoolRow d={d} k="skip_secret_interp" label={t('apps.leaveNameAsWritten')} line={t('apps.variablesAndSecretsAreNot')} />
                </div>
              </CollapsibleContent>
            </FormSection>
          </Collapsible>
        </Part>
      </div>
      <SaveBar
        dirty={d.dirty}
        count={Object.keys(d.changes).length}
        onReset={d.reset}
        conflict={d.conflictBar}
        hold={filesHold(d.draft.watch_files)}
        onSave={() => save(d.changes)}
      />
    </div>
  );
}
